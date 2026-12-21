package bench;

import com.ssafy.jjtrip.JjtripApplication;
import com.ssafy.jjtrip.common.util.MemcachedUtil;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import net.rubyeye.xmemcached.MemcachedClient;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.SpringApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Primary;

@Configuration(proxyBeanMethods = false)
public class FeedMissServer {
    public static void main(String[] args) {
        SpringApplication.run(new Class<?>[]{JjtripApplication.class, FeedMissServer.class}, args);
    }

    @Bean
    @Primary
    MemcachedUtil benchmarkCache(MemcachedClient client, MeterRegistry registry,
                                 @Value("${TRIT_MISS_PERCENT}") int percent) {
        if (!Set.of(0, 10, 50, 100).contains(percent)) {
            throw new IllegalArgumentException("Unsupported miss percentage");
        }
        Gauge.builder("trit.bench.miss.percent", () -> percent).register(registry);
        Counter masked = registry.counter("trit.bench.masked");
        return new MemcachedUtil(client) {
            @Override
            public <T> Map<String, T> getMulti(Collection<String> keys) {
                Map<String, T> values = new HashMap<>(super.getMulti(keys));
                int size = values.size();
                values.keySet().removeIf(key -> mask(key, percent));
                masked.increment(size - values.size());
                return values;
            }
        };
    }

    private static boolean mask(String key, int percent) {
        String prefix = "post:entity:";
        if (!key.startsWith(prefix)) return false;
        int end = key.indexOf(':', prefix.length());
        long id = Long.parseLong(key, prefix.length(), end < 0 ? key.length() : end, 10);
        return id % 100 < percent;
    }
}
