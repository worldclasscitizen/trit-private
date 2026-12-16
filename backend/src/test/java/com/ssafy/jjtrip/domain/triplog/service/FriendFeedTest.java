package com.ssafy.jjtrip.domain.triplog.service;

import com.ssafy.jjtrip.common.util.MemcachedUtil;
import com.ssafy.jjtrip.common.util.RedisUtil;
import com.ssafy.jjtrip.domain.friend.service.FriendService;
import com.ssafy.jjtrip.domain.triplog.controller.TripLogController;
import com.ssafy.jjtrip.domain.triplog.dto.response.TripLogFeedResponseDto;
import com.ssafy.jjtrip.domain.triplog.mapper.TripLogMapper;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.ZSetOperations.TypedTuple;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class FriendFeedTest {
    private final RedisUtil redis = mock(RedisUtil.class);
    private final FriendService friends = mock(FriendService.class);
    private final TripLogMapper mapper = mock(TripLogMapper.class);
    private final FeedCacheService cache = mock(FeedCacheService.class);
    private final TripLogService service = new TripLogService(mapper, null, null, null, null, null, friends, redis, cache);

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
        var stale = mock(TripLogFeedResponseDto.class);
        when(stale.logId()).thenReturn(5L);
        when(cache.hydrateFeedLogs(List.of(5L), 7L)).thenReturn(List.of(stale));
        when(mapper.findVisibleLogIds(List.of(5L))).thenReturn(List.of());
        var page = service.getFriendTripLogFeed(7L, null, 1, "hybrid-memcached");
        assertTrue(page.content().isEmpty());
        assertTrue(page.hasNext());
        assertEquals((long) time + ".5", page.nextCursor());
        verify(mapper).findVisibleLogIds(List.of(5L));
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
    void evictsOnlyBodyAfterCommit() {
        var memcached = mock(MemcachedUtil.class);
        var feed = new FeedCacheService(memcached, redis, mapper, null);
        TransactionSynchronizationManager.initSynchronization();
        try {
            feed.evictBodyAfterCommit(5L);
            verifyNoInteractions(memcached);
            TransactionSynchronizationManager.getSynchronizations().forEach(sync -> sync.afterCommit());
            verify(memcached).delete("post:entity:5");
            verifyNoMoreInteractions(memcached, redis);
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
    }
}
