package com.ssafy.jjtrip.domain.triplog.service;

import com.github.benmanes.caffeine.cache.Caffeine;
import io.micrometer.prometheusmetrics.PrometheusConfig;
import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class FeedMetricsTest {
    @Test
    void exportsBoundedLabelsAndSeparatesCallsFromCacheKeys() {
        var registry = new PrometheusMeterRegistry(PrometheusConfig.DEFAULT);
        try {
            var metrics = new FeedMetrics(registry);
            metrics.friendRequest("HYBRID-MEMCACHED");
            metrics.friendRequest("arbitrary-client-input");
            metrics.cache("body_and_counts", 10, 2);
            metrics.filtered("miss_recheck", 1);
            var cache = Caffeine.newBuilder().recordStats().build();
            metrics.bindInfluencers(cache);
            cache.get(5L, key -> 1);
            cache.getIfPresent(5L);
            assertEquals("result", metrics.query("friend_visibility", () -> "result"));
            assertThrows(IllegalStateException.class, () -> metrics.query("miss_recheck", () -> {
                throw new IllegalStateException();
            }));
            String text = registry.scrape();
            assertFalse(text.contains("arbitrary-client-input"));
            assertTrue(text.contains("trit_feed_requests_total{strategy=\"hybrid-memcached\"} 1"));
            assertTrue(text.contains("trit_feed_requests_total{strategy=\"redis\"} 1"));
            assertTrue(text.contains("trit_feed_cache_total{layer=\"body_and_counts\",result=\"hit\"} 8"));
            assertTrue(text.contains("trit_feed_cache_total{layer=\"body_and_counts\",result=\"miss\"} 2"));
            assertTrue(text.contains("trit_feed_filtered_total{stage=\"miss_recheck\"} 1"));
            assertTrue(text.contains("trit_feed_mapper_seconds_count{operation=\"friend_visibility\"} 1"));
            assertTrue(text.contains("trit_feed_mapper_seconds_count{operation=\"miss_recheck\"} 1"));
            assertTrue(text.contains("cache_gets_total{cache=\"influencerFriends\",result=\"hit\"} 1"));
        } finally {
            registry.close();
        }
    }
}
