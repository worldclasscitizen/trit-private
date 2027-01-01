package com.ssafy.jjtrip.common.config;

import java.io.IOException;
import java.time.Duration;

import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.autoconfigure.data.redis.RedisAutoConfiguration;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.core.io.ClassPathResource;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.connection.lettuce.LettucePoolingClientConfiguration;
import org.springframework.data.redis.core.StringRedisTemplate;

import static org.assertj.core.api.Assertions.assertThat;

class RedisPoolConfigurationTest {
    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withConfiguration(AutoConfigurations.of(RedisAutoConfiguration.class))
            .withUserConfiguration(RedisConfig.class)
            .withInitializer(context -> {
                var resource = new ClassPathResource("config/application.yml");
                try {
                    new YamlPropertySourceLoader().load("defaults", resource)
                            .forEach(context.getEnvironment().getPropertySources()::addLast);
                } catch (IOException e) {
                    throw new IllegalStateException(e);
                }
            });

    @Test
    void usesBoundedPoolByDefault() {
        runner.run(context -> {
            var factory = context.getBean(LettuceConnectionFactory.class);
            assertThat(context.getBean(StringRedisTemplate.class).getConnectionFactory()).isSameAs(factory);
            assertThat(factory.getClientConfiguration()).isInstanceOf(LettucePoolingClientConfiguration.class);
            var pool = ((LettucePoolingClientConfiguration) factory.getClientConfiguration()).getPoolConfig();
            assertThat(pool.getMaxTotal()).isEqualTo(32);
            assertThat(pool.getMaxIdle()).isEqualTo(32);
            assertThat(pool.getMinIdle()).isZero();
            assertThat(pool.getMaxWaitDuration()).isEqualTo(Duration.ofMillis(250));
        });
    }

    @Test
    void honorsDeploymentLimits() {
        runner.withPropertyValues("REDIS_POOL_MAX_ACTIVE=8", "REDIS_POOL_MAX_IDLE=4",
                "REDIS_POOL_MIN_IDLE=1", "REDIS_POOL_MAX_WAIT=90ms").run(context -> {
            var factory = context.getBean(LettuceConnectionFactory.class);
            var pool = ((LettucePoolingClientConfiguration) factory.getClientConfiguration()).getPoolConfig();
            assertThat(pool.getMaxTotal()).isEqualTo(8);
            assertThat(pool.getMaxIdle()).isEqualTo(4);
            assertThat(pool.getMinIdle()).isEqualTo(1);
            assertThat(pool.getMaxWaitDuration()).isEqualTo(Duration.ofMillis(90));
        });
    }

    @Test
    void allowsDisablingThePoolWithLibraryPresent() {
        runner.withPropertyValues("REDIS_POOL_ENABLED=false").run(context -> {
            var factory = context.getBean(LettuceConnectionFactory.class);
            assertThat(factory.getClientConfiguration()).isNotInstanceOf(LettucePoolingClientConfiguration.class);
        });
    }
}
