# TRIT 성능 측정 및 모니터링 가이드

[Redis 연결 재사용 관측](../docs/redis-connection-pool.md)에는 누적 신규 접속, 앱의 목적지별 포트 점유, 풀 대기와 HTTP 오류를 함께 기록한다.

## 실행 방법

```bash
docker compose -f monitoring/docker-compose.monitoring.yml up -d
```

## 서비스 접속 주소
- Prometheus: http://localhost:9090
- Grafana: http://localhost:3000 (ID: admin / PW: admin)

## Grafana 추천 공식 대시보드
Grafana 접속 후 `Dashboards` -> `New` -> `Import` 메뉴에서 아래 ID를 입력하여 가져옵니다:
- JVM 및 Spring Boot 모니터링: `4701` (JVM (Micrometer))
- HikariCP 커넥션 풀 모니터링: `6083` (HikariCP)
