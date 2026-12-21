package com.ssafy.jjtrip.domain.triplog.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.ssafy.jjtrip.common.util.MemcachedUtil;
import com.ssafy.jjtrip.common.util.RedisUtil;
import com.ssafy.jjtrip.domain.friend.service.FriendService;
import com.ssafy.jjtrip.domain.trip.entity.Trip;
import com.ssafy.jjtrip.domain.trip.mapper.TripMapper;
import com.ssafy.jjtrip.domain.trip.service.LocationSummaryService;
import com.ssafy.jjtrip.domain.triplog.exception.TripLogException;
import com.ssafy.jjtrip.domain.triplog.controller.TripLogController;
import com.ssafy.jjtrip.domain.triplog.dto.response.TripLogFeedResponseDto;
import com.ssafy.jjtrip.domain.triplog.mapper.TripLogMapper;
import com.ssafy.jjtrip.domain.triplog.mapper.TripLogMapper.FeedRef;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.ZSetOperations.TypedTuple;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class FriendFeedTest {
    private final FeedMetrics metrics = new FeedMetrics(new io.micrometer.core.instrument.simple.SimpleMeterRegistry());
    private final RedisUtil redis = mock(RedisUtil.class);
    private final FriendService friends = mock(FriendService.class);
    private final TripLogMapper mapper = mock(TripLogMapper.class);
    private final FeedCacheService cache = mock(FeedCacheService.class);
    private final TripLogService service = new TripLogService(mapper, null, null, null, null, null, friends, redis, cache, metrics);

    @Test
    void readsEveryTiedMemberAcrossTimelinesAndPages() {
        var ids = IntStream.rangeClosed(1, 36).mapToObj(String::valueOf).sorted(Comparator.reverseOrder()).toList();
        var data = Map.of("personal", ids, "author", List.of("9", "37", "10"));
        when(redis.zrevrangeByScoreWithScoresPipelined(anyList(), anyDouble(), anyDouble(), anyLong(), anyLong()))
                .thenAnswer(call -> {
                    List<String> keys = call.getArgument(0);
                    long offset = call.getArgument(3);
                    long count = call.getArgument(4);
                    return keys.stream().map(key -> {
                        Set<TypedTuple<String>> batch = new LinkedHashSet<>();
                        data.get(key).stream().skip(offset).limit(count)
                                .forEach(id -> batch.add(TypedTuple.of(id, 1000d)));
                        return batch;
                    }).toList();
                });
        List<String> seen = new ArrayList<>();
        String cursor = null;
        for (int i = 0; i < 4; i++) {
            var page = service.readPage(List.of("personal", "author"), 0, cursor, 11);
            var consumed = page.stream().limit(10).toList();
            consumed.forEach(row -> seen.add(row.member()));
            cursor = "1000." + consumed.getLast().member();
        }
        assertEquals(IntStream.rangeClosed(1, 37).mapToObj(String::valueOf).sorted(Comparator.reverseOrder()).toList(), seen);
    }

    @Test
    void hiddenCachedPageStillAdvances() {
        double time = System.currentTimeMillis();
        when(friends.getInfluencerFriendIds(7L, 5000)).thenReturn(List.of());
        when(redis.zrevrangeByScoreWithScoresPipelined(anyList(), anyDouble(), anyDouble(), anyLong(), anyLong()))
                .thenReturn(List.of(Set.of(TypedTuple.of("5", time), TypedTuple.of("4", time))));
        when(mapper.findVisibleFeedRefs(List.of(5L))).thenReturn(List.of());
        var page = service.getFriendTripLogFeed(7L, null, 1, "hybrid-memcached");
        assertTrue(page.content().isEmpty());
        assertTrue(page.hasNext());
        assertEquals((long) time + ".5", page.nextCursor());
        verify(cache).hydrateFeedLogs(List.of(), 7L);
    }

    @Test
    void invalidCursorAndAnonymousFriendRequestAreRejected() {
        var controller = new TripLogController(service, null, null, null);
        assertEquals(401, controller.getFriendTripLogFeed(null, "hybrid-memcached", null).getStatusCode().value());
        assertFalse(TripLogService.validFriendCursor("1.0", "redis"));
        assertFalse(TripLogService.validFriendCursor("1.23", "db"));
        assertTrue(TripLogService.validFriendCursor("1.23", "hybrid-memcached"));
        assertTrue(TripLogService.validFriendCursor("1000", "redis"));
    }

    @Test
    void preservesTimelineOrderWhenVisibilityQueryReturnsUnorderedRows() {
        double time = System.currentTimeMillis();
        when(redis.zrevrangeByScoreWithScoresPipelined(anyList(), anyDouble(), anyDouble(), anyLong(), anyLong()))
                .thenReturn(List.of(Set.of(TypedTuple.of("5", time), TypedTuple.of("4", time))));
        var first = new FeedRef(5L, 7);
        var second = new FeedRef(4L, 2);
        when(mapper.findVisibleFeedRefs(List.of(5L, 4L))).thenReturn(List.of(second, first));
        service.getFriendTripLogFeed(7L, null, 10, "hybrid-memcached");
        verify(cache).hydrateFeedLogs(List.of(first, second), 7L);
    }

    @Test
    void publicPageUsesVersionAndDoesNotHydrateLookahead() {
        var first = new FeedRef(5L, 3);
        when(mapper.findPublicFeedRefs(null, 2)).thenReturn(List.of(first, new FeedRef(4L, 8)));
        var result = service.getTripLogFeed(null, 1, null);
        verify(cache).hydrateFeedLogs(List.of(first), null);
        assertTrue(result.hasNext());
        assertEquals(5L, result.nextCursor());
    }

    @Test
    void lateOldFillCannotOverwriteNewBody() {
        var memcached = mock(MemcachedUtil.class);
        var feed = new FeedCacheService(memcached, redis, mapper, new ObjectMapper(), metrics);
        var store = new java.util.HashMap<String, Object>();
        var old = new FeedRef(5L, 1);
        var latest = new FeedRef(5L, 2);
        when(memcached.getMulti(anyCollection())).thenReturn(store);
        when(mapper.findLogsByIds(List.of(5L), null))
                .thenReturn(List.of(row("old"))).thenReturn(List.of(row("new")));
        when(mapper.findVisibleFeedRefs(List.of(5L))).thenReturn(List.of(old)).thenReturn(List.of(latest));
        doAnswer(call -> {
            String key = call.getArgument(0);
            if (key.equals("post:entity:5:v1")) {
                assertEquals("new", feed.hydrateFeedLogs(List.of(latest), null).getFirst().title());
            }
            store.put(key, call.getArgument(2));
            return null;
        }).when(memcached).set(anyString(), anyInt(), any());
        feed.hydrateFeedLogs(List.of(old), null);
        assertTrue(store.containsKey("post:entity:5:v1"));
        assertTrue(store.containsKey("post:entity:5:v2"));
        assertEquals("new", feed.hydrateFeedLogs(List.of(latest), null).getFirst().title());
        verify(mapper, times(2)).findLogsByIds(List.of(5L), null);
    }

    @Test
    void changedOrHiddenDuringMissCannotPopulateCache() {
        var memcached = mock(MemcachedUtil.class);
        var feed = new FeedCacheService(memcached, redis, mapper, new ObjectMapper(), metrics);
        when(mapper.findLogsByIds(List.of(5L), null)).thenReturn(List.of(row("old")));
        when(mapper.findVisibleFeedRefs(List.of(5L))).thenReturn(List.of(new FeedRef(5L, 2))).thenReturn(List.of());
        var refs = List.of(new FeedRef(5L, 1));
        assertTrue(feed.hydrateFeedLogs(refs, null).isEmpty());
        assertTrue(feed.hydrateFeedLogs(refs, null).isEmpty());
        verify(memcached, never()).set(anyString(), anyInt(), any());
    }

    @Test
    void clearingLocationSummaryAdvancesLinkedPostVersion() {
        var trips = mock(TripMapper.class);
        when(trips.selectById(3L)).thenReturn(Optional.of(new Trip()));
        new LocationSummaryService(trips, mapper).updateLocationSummary(3L);
        var order = inOrder(trips, mapper);
        order.verify(trips).updateLocationSummary(3L, "");
        order.verify(mapper).advanceBodyVersionForTrip(3L);
    }

    @Test
    void likeValidationCannotUseAnObsoleteBodyAsExistenceProof() {
        var memcached = mock(MemcachedUtil.class);
        var likes = new TripLogLikeService(mapper, redis, memcached);
        assertThrows(TripLogException.class, () -> likes.getLikeStatus(5L, 7L));
        verify(mapper).existsById(5L);
        verifyNoInteractions(memcached);
    }

    private TripLogFeedResponseDto.FeedData row(String title) {
        return new TripLogFeedResponseDto.FeedData(5L, 1L, "user", null, title, "body", "location", 0, 0, false, null);
    }
}
