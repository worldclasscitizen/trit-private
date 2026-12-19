package com.ssafy.jjtrip.domain.triplog.service;

import com.ssafy.jjtrip.domain.triplog.entity.TripLog;
import com.ssafy.jjtrip.domain.triplog.entity.TripLogVisibility;
import com.ssafy.jjtrip.domain.triplog.mapper.TripLogMapper;
import com.ssafy.jjtrip.domain.triplog.mapper.TripLogMapper.FeedRef;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.apache.ibatis.datasource.unpooled.UnpooledDataSource;
import org.apache.ibatis.mapping.Environment;
import org.apache.ibatis.session.Configuration;
import org.apache.ibatis.session.SqlSessionFactoryBuilder;
import org.apache.ibatis.transaction.jdbc.JdbcTransactionFactory;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

class FeedVersionMapperTest {
    @Test
    void migratesExistingRowsAndRollsBackVersionsWithChanges() throws Exception {
        var dataSource = new UnpooledDataSource("org.h2.Driver", "jdbc:h2:mem:feed;MODE=MySQL", "sa", "");
        var config = new Configuration(new Environment("test", new JdbcTransactionFactory(), dataSource));
        config.addMapper(TripLogMapper.class);
        try (var session = new SqlSessionFactoryBuilder().build(config).openSession();
             var sql = session.getConnection().createStatement();
             var migration = getClass().getResourceAsStream("/migrations/028-trip-log-body-version.sql")) {
            assertNotNull(migration);
            sql.execute("CREATE TABLE trip(id BIGINT PRIMARY KEY, visibility VARCHAR(20))");
            sql.execute("CREATE TABLE trip_log(id BIGINT PRIMARY KEY, trip_id BIGINT, visibility VARCHAR(20), title VARCHAR(100), updated_at TIMESTAMP)");
            sql.execute("INSERT INTO trip VALUES (1, 'PUBLIC'), (2, 'PRIVATE')");
            sql.execute("INSERT INTO trip_log VALUES (5, 1, 'PUBLIC', 'old', NOW()), (6, 2, 'PUBLIC', 'hidden', NOW())");
            sql.execute(new String(migration.readAllBytes(), StandardCharsets.UTF_8));
            session.commit(true);
            var mapper = session.getMapper(TripLogMapper.class);
            var ids = List.of(5L, 6L);
            var initial = List.of(new FeedRef(5L, 1));
            assertEquals(initial, mapper.findVisibleFeedRefs(ids));
            assertEquals(initial, mapper.findPublicFeedRefs(null, 11));
            assertTrue(mapper.findPublicFeedRefs(5L, 11).isEmpty());
            mapper.updateTripLog(TripLog.builder().id(5L).title("first").build());
            mapper.updateTripLog(TripLog.builder().id(5L).title("second").build());
            mapper.advanceBodyVersionForTrip(1L);
            assertEquals(List.of(new FeedRef(5L, 4)), mapper.findVisibleFeedRefs(ids));
            session.rollback();
            assertEquals(initial, mapper.findPublicFeedRefs(null, 11));
            mapper.updateTripLog(TripLog.builder().id(5L).visibility(TripLogVisibility.PRIVATE).build());
            assertTrue(mapper.findVisibleFeedRefs(ids).isEmpty());
            assertTrue(mapper.findPublicFeedRefs(null, 11).isEmpty());
        }
    }
}
