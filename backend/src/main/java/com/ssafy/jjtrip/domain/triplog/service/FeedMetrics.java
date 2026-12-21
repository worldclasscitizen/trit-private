package com.ssafy.jjtrip.domain.triplog.service;

import com.github.benmanes.caffeine.cache.Cache;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.binder.cache.CaffeineCacheMetrics;
import java.util.Locale;
import java.util.Set;
import java.util.function.Supplier;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

@Component
@RequiredArgsConstructor
public class FeedMetrics {
    private static final Set<String> STRATEGIES = Set.of("db", "db-optimized", "redis", "hybrid", "hybrid-memcached");
    private final MeterRegistry registry;

    public void bindInfluencers(Cache<?, ?> cache) {
        CaffeineCacheMetrics.monitor(registry, cache, "influencerFriends");
    }

    public <T> T query(String operation, Supplier<T> query) {
        return registry.timer("trit.feed.mapper", "operation", operation).record(query);
    }

    public void cache(String layer, int attempts, int misses) {
        registry.counter("trit.feed.cache", "layer", layer, "result", "hit").increment(attempts - misses);
        registry.counter("trit.feed.cache", "layer", layer, "result", "miss").increment(misses);
    }

    void friendRequest(String type) {
        String strategy = type == null ? "" : type.toLowerCase(Locale.ROOT);
        request(STRATEGIES.contains(strategy) ? strategy : "redis");
    }

    void request(String strategy) {
        registry.counter("trit.feed.requests", "strategy", strategy).increment();
    }

    void filtered(String stage, int count) {
        registry.counter("trit.feed.filtered", "stage", stage).increment(count);
    }
}
