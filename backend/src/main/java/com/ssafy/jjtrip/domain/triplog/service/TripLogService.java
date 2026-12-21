package com.ssafy.jjtrip.domain.triplog.service;

import com.ssafy.jjtrip.common.dto.PageDto;
import com.ssafy.jjtrip.common.dto.SliceDto;
import com.ssafy.jjtrip.common.util.RedisUtil;
import com.ssafy.jjtrip.domain.friend.dto.response.SimpleUserInfoDto;
import com.ssafy.jjtrip.domain.friend.service.FriendService;
import com.ssafy.jjtrip.domain.search.service.TripLogSearchService;
import com.ssafy.jjtrip.domain.trip.entity.Trip;
import com.ssafy.jjtrip.domain.trip.service.TripService;
import com.ssafy.jjtrip.domain.triplog.dto.request.TripLogCreateRequestDto;
import com.ssafy.jjtrip.domain.triplog.dto.request.TripLogUpdateRequestDto;
import com.ssafy.jjtrip.domain.triplog.dto.response.TripLogCommentResponseDto;
import com.ssafy.jjtrip.domain.triplog.dto.response.TripLogCreateResponseDto;
import com.ssafy.jjtrip.domain.triplog.dto.response.TripLogDetailResponseDto;
import com.ssafy.jjtrip.domain.triplog.dto.response.TripLogFeedResponseDto;
import com.ssafy.jjtrip.domain.triplog.dto.response.TripLogImageResponseDto;
import com.ssafy.jjtrip.domain.triplog.entity.TripLog;
import com.ssafy.jjtrip.domain.triplog.entity.TripLogVisibility;
import com.ssafy.jjtrip.domain.triplog.exception.TripLogErrorCode;
import com.ssafy.jjtrip.domain.triplog.exception.TripLogException;
import com.ssafy.jjtrip.domain.triplog.mapper.TripLogMapper;
import com.ssafy.jjtrip.domain.triplog.mapper.TripLogMapper.FeedRef;
import com.ssafy.jjtrip.domain.user.service.UserValidateService;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@RequiredArgsConstructor
@lombok.extern.slf4j.Slf4j
public class TripLogService {
    private final TripLogMapper tripLogMapper;
    private final UserValidateService userValidateService;
    private final TripService tripService;
    private final TripLogCommentService tripLogCommentService;
    private final TripLogLikeService tripLogLikeService;
    private final TripLogSearchService tripLogSearchService;
    private final FriendService friendService;
    private final RedisUtil redisUtil;
    private final FeedCacheService feedCacheService;
    private final FeedMetrics metrics;

    private static final String TIMELINE_KEY_PREFIX = "timeline:";
    private static final String INFLUENCER_TIMELINE_KEY_PREFIX = "timeline:influencer:";
    private static final int INFLUENCER_THRESHOLD = 5000;
    private static final int FRIEND_FEED_DAYS_THRESHOLD = 3;

    @Transactional
    public TripLogCreateResponseDto createTripLog(Long userId, TripLogCreateRequestDto requestDto) {
        tripService.validateTripExists(requestDto.tripId());

        if (tripLogMapper.existsByTripId(requestDto.tripId())) {
            throw new TripLogException(TripLogErrorCode.TRIPLOG_ALREADY_EXISTS);
        }

        TripLogVisibility visibility = requestDto.visibility() == null ? TripLogVisibility.PUBLIC : requestDto.visibility();

        TripLog tripLog = TripLog.builder()
                .tripId(requestDto.tripId())
                .title(requestDto.title())
                .content(requestDto.content())
                .visibility(visibility)
                .build();

        tripLogMapper.insertTripLog(tripLog);
        processAndSaveImages(tripLog.getId(), userId, requestDto.content());

        TripLog savedTripLog = tripLogMapper.findById(tripLog.getId())
                .orElseThrow(() -> new TripLogException(TripLogErrorCode.LOG_NOT_FOUND));

        tripService.completeTrip(savedTripLog.getTripId());

        Trip trip = tripService.findTripById(savedTripLog.getTripId());
        List<String> imageUrls = extractImageUrls(savedTripLog.getContent());
        tripLogSearchService.saveTripLog(savedTripLog, trip, imageUrls);

        if (savedTripLog.getVisibility() == TripLogVisibility.PUBLIC) {
            fanoutLogToFriendTimelines(userId, savedTripLog.getId(), savedTripLog.getCreatedAt());
        }

        return new TripLogCreateResponseDto(savedTripLog.getId());
    }

    public record FriendPage(List<TripLogFeedResponseDto> content, String nextCursor, boolean hasNext) {}

    private static boolean databaseFeed(String type) {
        return "db".equalsIgnoreCase(type) || "db-optimized".equalsIgnoreCase(type);
    }

    public static boolean validFriendCursor(String cursor, String type) {
        if (cursor == null) return true;
        if (!cursor.matches("[0-9]{1,19}([.][1-9][0-9]{0,18})?")) return false;
        try {
            int dot = cursor.indexOf('.');
            if (dot < 0) return Long.parseLong(cursor) > 0;
            return !databaseFeed(type) && Long.parseLong(cursor.substring(0, dot)) > 0
                    && Long.parseLong(cursor.substring(dot + 1)) > 0;
        } catch (NumberFormatException invalid) {
            return false;
        }
    }

    public FriendPage getFriendTripLogFeed(Long userId, String cursor, int limit, String type) {
        metrics.friendRequest(type);
        if (databaseFeed(type)) {
            Long id = cursor == null ? null : Long.valueOf(cursor);
            var page = "db".equalsIgnoreCase(type)
                    ? getFriendTripLogFeedFromDb(userId, id, limit, userId)
                    : getFriendTripLogFeedOptimized(userId, id, limit, userId);
            return new FriendPage(page.content(), page.nextCursor() == null ? null : page.nextCursor().toString(), page.hasNext());
        }

        boolean cached = "hybrid-memcached".equalsIgnoreCase(type);
        List<String> keys = new ArrayList<>();
        keys.add(TIMELINE_KEY_PREFIX + userId);
        if (cached || "hybrid".equalsIgnoreCase(type)) {
            friendService.getInfluencerFriendIds(userId, INFLUENCER_THRESHOLD)
                    .forEach(id -> keys.add(INFLUENCER_TIMELINE_KEY_PREFIX + id));
        }

        long min = System.currentTimeMillis() - Duration.ofDays(FRIEND_FEED_DAYS_THRESHOLD).toMillis();
        List<Position> rows = readPage(keys, min, cursor, limit + 1);
        if (rows.isEmpty()) return new FriendPage(List.of(), null, false);
        boolean more = rows.size() > limit;
        List<Position> page = rows.subList(0, Math.min(limit, rows.size()));
        List<Long> ids = page.stream().map(row -> Long.valueOf(row.member())).toList();
        List<TripLogFeedResponseDto> content;
        if (cached) {
            var visible = metrics.query("friend_visibility", () -> tripLogMapper.findVisibleFeedRefs(ids)).stream()
                    .collect(Collectors.toMap(FeedRef::logId, ref -> ref));
            var ordered = ids.stream().map(visible::get).filter(Objects::nonNull).toList();
            metrics.filtered("visibility", ids.size() - ordered.size());
            content = feedCacheService.hydrateFeedLogs(ordered, userId);
        } else {
            content = mapToTripLogFeedResponse(metrics.query("uncached_body", () -> tripLogMapper.findLogsByIds(ids, userId)));
        }
        Position last = page.getLast();
        return new FriendPage(content, last.time() + "." + last.member(), more);
    }

    record Position(long time, String member) {}

    List<Position> readPage(List<String> keys, long min, String cursor, int count) {
        int dot = cursor == null ? -1 : cursor.indexOf('.');
        long max = cursor == null ? Long.MAX_VALUE : dot < 0
                ? Long.parseLong(cursor) - 1 : Long.parseLong(cursor.substring(0, dot));
        if (max < min) return List.of();
        String lastMember = dot < 0 ? null : cursor.substring(dot + 1);
        Map<String, Position> candidates = new HashMap<>();
        long offset = 0;
        while (!keys.isEmpty()) {
            var batches = redisUtil.zrevrangeByScoreWithScoresPipelined(keys, min, max, offset, count);
            if (batches.size() != keys.size()) throw new IllegalStateException("Incomplete timeline batch");
            List<String> retry = new ArrayList<>();
            for (int i = 0; i < keys.size(); i++) {
                var batch = batches.get(i);
                boolean skipped = false;
                for (var tuple : batch) {
                    String member = tuple.getValue();
                    long time = tuple.getScore().longValue();
                    if (lastMember != null && time == max && member.compareTo(lastMember) >= 0) {
                        skipped = true;
                        continue;
                    }
                    candidates.putIfAbsent(member, new Position(time, member));
                }
                if (skipped && batch.size() == count) retry.add(keys.get(i));
            }
            keys = retry;
            offset += count;
        }
        return candidates.values().stream()
                .sorted(Comparator.comparingLong(Position::time).thenComparing(Position::member).reversed())
                .limit(count).toList();
    }

    public SliceDto<TripLogFeedResponseDto> getFriendTripLogFeedOptimized(Long userId, Long cursor, int limit, Long memberId) {
        final int queryLimit = limit + 1;
        List<TripLogFeedResponseDto.FeedData> tripLogsData = metrics.query("db_optimized", () -> tripLogMapper.findFriendTripLogsOptimized(userId, cursor, queryLimit, memberId));

        boolean hasNext = tripLogsData.size() > limit;
        if (hasNext) {
            tripLogsData.remove(limit);
        }

        Long nextCursor = null;
        if (!tripLogsData.isEmpty()) {
            nextCursor = tripLogsData.get(tripLogsData.size() - 1).logId();
        }

        List<TripLogFeedResponseDto> tripLogs = mapToTripLogFeedResponse(tripLogsData);

        return new SliceDto<>(tripLogs, nextCursor, hasNext);
    }

    public SliceDto<TripLogFeedResponseDto> getFriendTripLogFeedFromDb(Long userId, Long cursor, int limit, Long memberId) {
        final int queryLimit = limit + 1;
        List<TripLogFeedResponseDto.FeedData> tripLogsData = metrics.query("db", () -> tripLogMapper.findFriendTripLogsFromDb(userId, cursor, queryLimit, memberId));

        boolean hasNext = tripLogsData.size() > limit;
        if (hasNext) {
            tripLogsData.remove(limit);
        }

        Long nextCursor = null;
        if (!tripLogsData.isEmpty()) {
            nextCursor = tripLogsData.get(tripLogsData.size() - 1).logId();
        }

        List<TripLogFeedResponseDto> tripLogs = mapToTripLogFeedResponse(tripLogsData);

        return new SliceDto<>(tripLogs, nextCursor, hasNext);
    }

    public SliceDto<TripLogFeedResponseDto> getTripLogFeed(Long cursor, int limit, Long memberId) {
        final int queryLimit = limit + 1;
        metrics.request("public");
        List<FeedRef> refs = metrics.query("public_selection", () -> tripLogMapper.findPublicFeedRefs(cursor, queryLimit));
        if (refs.isEmpty()) {
            return new SliceDto<>(Collections.emptyList(), null, false);
        }

        boolean hasNext = refs.size() > limit;
        List<FeedRef> page = hasNext ? refs.subList(0, limit) : refs;
        Long nextCursor = page.getLast().logId();
        List<TripLogFeedResponseDto> tripLogs = feedCacheService.hydrateFeedLogs(page, memberId);

        return new SliceDto<>(tripLogs, nextCursor, hasNext);
    }

    public SliceDto<TripLogFeedResponseDto> getTripLogsBySpot(Long spotId, Long cursor, int limit, Long memberId) {
        final int queryLimit = limit + 1;
        List<TripLogFeedResponseDto.FeedData> tripLogsData = tripLogMapper.findTripLogsBySpotId(spotId, cursor, queryLimit, memberId);

        boolean hasNext = tripLogsData.size() > limit;
        if (hasNext) {
            tripLogsData.remove(limit);
        }

        Long nextCursor = null;
        if (!tripLogsData.isEmpty()) {
            nextCursor = tripLogsData.get(tripLogsData.size() - 1).logId();
        }

        List<TripLogFeedResponseDto> tripLogs = mapToTripLogFeedResponse(tripLogsData);

        return new SliceDto<>(tripLogs, nextCursor, hasNext);
    }

    public PageDto<TripLogFeedResponseDto> getUserTripLogs(Long authorId, int page, int size, Long memberId) {
        userValidateService.validateUserExists(authorId);

        int offset = (page - 1) * size;
        List<TripLogFeedResponseDto.FeedData> tripLogsData = tripLogMapper.findTripLogsByUserId(offset, size, memberId, authorId);
        long totalElements = tripLogMapper.countTripLogsByUserId(memberId, authorId);
        int totalPages = (int) Math.ceil((double) totalElements / size);

        List<TripLogFeedResponseDto> tripLogs = mapToTripLogFeedResponse(tripLogsData);

        return new PageDto<>(tripLogs, page, size, totalElements, totalPages);
    }

    public TripLogDetailResponseDto getTripLogDetail(Long logId, Long memberId) {
        TripLogDetailResponseDto.BaseInfo baseInfo = tripLogMapper.findDetailById(logId)
                .orElseThrow(() -> new TripLogException(TripLogErrorCode.LOG_NOT_FOUND));

        if (baseInfo.visibility() == TripLogVisibility.PRIVATE) {
            if (memberId == null || !memberId.equals(baseInfo.authorId())) {
                throw new TripLogException(TripLogErrorCode.FORBIDDEN_ACCESS);
            }
        }

        List<TripLogImageResponseDto> images = tripLogMapper.findImagesByLogId(logId);
        List<TripLogCommentResponseDto> comments = tripLogCommentService.getCommentsByLogId(logId);

        int likeCount = tripLogLikeService.getLikeCount(logId);
        int commentCount = tripLogCommentService.getCommentCount(logId);

        return TripLogDetailResponseDto.from(baseInfo, images, comments, likeCount, commentCount);
    }

    private List<String> extractImageUrls(String content) {
        if (content == null || content.isBlank()) return Collections.emptyList();
        List<String> urls = new java.util.ArrayList<>();
        Pattern pattern = Pattern.compile("<img\\s+[^>]*src\\s*=\s*['\"]([^'\"]+)['\"][^>]*>");
        Matcher matcher = pattern.matcher(content);
        while (matcher.find()) {
            urls.add(matcher.group(1));
        }
        return urls;
    }

    @Transactional
    public void updateTripLog(Long logId, Long userId, TripLogUpdateRequestDto requestDto) {
        validateLogAuthor(logId, userId);

        TripLog tripLog = TripLog.builder()
                .id(logId)
                .title(requestDto.title())
                .content(requestDto.content())
                .visibility(requestDto.visibility())
                .build();

        tripLogMapper.updateTripLog(tripLog);

        if (requestDto.content() != null) {
            tripLogMapper.deleteLogImages(logId);
            processAndSaveImages(logId, userId, requestDto.content());
        }

        TripLog updatedLog = tripLogMapper.findById(logId).orElseThrow();
        Trip trip = tripService.findTripById(updatedLog.getTripId());
        List<String> imageUrls = extractImageUrls(updatedLog.getContent());
        tripLogSearchService.saveTripLog(updatedLog, trip, imageUrls);
    }

    private void processAndSaveImages(Long logId, Long userId, String content) {
        if (content == null || content.isBlank()) {
            return;
        }

        // HTML img tag regex: matches <img ... src="url" ... >
        java.util.regex.Pattern pattern = java.util.regex.Pattern.compile("<img\\s+[^>]*src\\s*=\s*['\"]([^'\"]+)['\"][^>]*>");
        java.util.regex.Matcher matcher = pattern.matcher(content);

        int orderIndex = 0;
        while (matcher.find()) {
            String imageUrl = matcher.group(1);
            String imageRefKey = "img_" + orderIndex;

            tripLogMapper.insertTripLogImage(new TripLogMapper.LogImageInsertInfo(
                    logId, userId, imageUrl, orderIndex++, imageRefKey
            ));
        }
    }

    @Transactional
    public void deleteTripLog(Long logId, Long userId) {
        validateLogAuthor(logId, userId);
        tripLogMapper.deleteTripLog(logId);
        tripLogSearchService.deleteTripLog(logId);
        feedCacheService.evictPostEntity(logId);
    }

    private void validateLogAuthor(Long logId, Long userId) {
        Long authorId = tripLogMapper.findAuthorIdByLogId(logId)
                .orElseThrow(() -> new TripLogException(TripLogErrorCode.LOG_NOT_FOUND));

        if (!authorId.equals(userId)) {
            throw new TripLogException(TripLogErrorCode.FORBIDDEN_ACCESS);
        }
    }

    private List<TripLogFeedResponseDto> mapToTripLogFeedResponse(List<TripLogFeedResponseDto.FeedData> tripLogsData) {
        if (tripLogsData.isEmpty()) {
            return Collections.emptyList();
        }

        List<Long> logIds = tripLogsData.stream().map(TripLogFeedResponseDto.FeedData::logId).toList();
        List<TripLogMapper.ImageInfo> images = tripLogMapper.findImagesByLogIds(logIds);

        Map<Long, List<TripLogImageResponseDto>> imagesByLogId = images.stream()
                .collect(Collectors.groupingBy(
                        TripLogMapper.ImageInfo::logId,
                        Collectors.mapping(
                                imageInfo -> new TripLogImageResponseDto(imageInfo.imageRefKey(), imageInfo.imageUrl(), imageInfo.orderIndex()),
                                Collectors.toList()
                        )
                ));

        return tripLogsData.stream()
                .map(data -> TripLogFeedResponseDto.from(data, imagesByLogId.getOrDefault(data.logId(), Collections.emptyList())))
                .toList();
    }

    @Async
    public void fanoutLogToFriendTimelines(Long authorId, Long logId, LocalDateTime createdAt) {
        List<SimpleUserInfoDto> friends = friendService.getFriendList(authorId);
        if (friends == null || friends.isEmpty()) {
            return;
        }

        double score = createdAt.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();

        if (friends.size() >= INFLUENCER_THRESHOLD) {
            String influencerKey = INFLUENCER_TIMELINE_KEY_PREFIX + authorId;
            redisUtil.zadd(influencerKey, String.valueOf(logId), score);
            return;
        }

        List<String> timelineKeys = friends.stream()
                .map(friend -> TIMELINE_KEY_PREFIX + friend.getUserId())
                .toList();

        redisUtil.zaddPipelined(timelineKeys, String.valueOf(logId), score);
    }
}
