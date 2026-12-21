package bench;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.util.Map;
import net.rubyeye.xmemcached.MemcachedClient;
import org.junit.jupiter.api.Test;

class FeedMissServerTest {
    @Test
    void masksOnlySelectedBodiesAcrossVersions() throws Exception {
        var client = mock(MemcachedClient.class);
        var data = Map.of("post:entity:109:v1", "old", "post:entity:109:v2", "new",
                "post:entity:110:v1", "other", "post:like:109", "count");
        when(client.<String>get(data.keySet())).thenReturn(data);
        var registry = new SimpleMeterRegistry();
        var server = new FeedMissServer();
        var cache = server.benchmarkCache(client, registry, 10);
        assertEquals(Map.of("post:entity:110:v1", "other", "post:like:109", "count"), cache.getMulti(data.keySet()));
        assertEquals(2, registry.get("trit.bench.masked").counter().count());
        assertEquals(10, registry.get("trit.bench.miss.percent").gauge().value());
        assertEquals(data, server.benchmarkCache(client, new SimpleMeterRegistry(), 0).getMulti(data.keySet()));
        assertThrows(IllegalArgumentException.class, () -> server.benchmarkCache(client, registry, 11));
    }
}
