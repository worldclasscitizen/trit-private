# TRIT 피드 시스템 부하 테스트 가이드 (k6)

## 개요
이 디렉터리는 k6를 활용하여 피드 시스템의 5대 아키텍처 전략과 핵심 최적화 기법(Write-Behind 좋아요 버퍼링, Redis 청크 파이프라이닝, 복합 다중 시나리오 실전 부하)을 정량적으로 검증하기 위한 부하 테스트 스위트를 포함합니다.

단위 최적화 지표를 노이즈 없이 측정하는 **격리 단독 테스트**와, 프로덕션 자원 경합 상황을 모사하는 **종합 복합 동시 테스트**로 구분되어 구성되어 있습니다.

---

## 5대 피드 아키텍처 전략

1. **단방향 DB Pull (`FEED_TYPE=db`)**: OR 조인 기반 단방향 친구 관계 조회
2. **양방향 최적화 DB Pull (`FEED_TYPE=db-optimized`)**: 양방향 친구 관계 및 단일 복합 인덱스 스캔 조회
3. **순수 Redis Push (`FEED_TYPE=redis`)**: Pipelined ZADD 기반의 모든 친구 타임라인 전송
4. **인플루언서 하이브리드 (`FEED_TYPE=hybrid`)**: 친구 수 5,000명 미만 일반 사용자는 Redis Push, 5,000명 이상 인플루언서는 Redis Pull 격리 후 100개 단위 Redis Pipelining 일괄 조회 및 인메모리 병합
5. **Meta 스타일 하이브리드 + Memcached (`FEED_TYPE=hybrid-memcached`, 실서비스 기본값)**: 타임라인 인덱스는 100개 단위 Redis Pipelining 하이브리드(Push+Pull)로 조합하고, 게시물 본문·작성자 프로필·실시간 카운터는 정규화된 Memcached 멀티스레드 캐시(`MGET`) 및 Redis Set 파이프라인으로 조립(Hydration)하여 MySQL 조회 부하를 최소화 (`GET /trip-logs/feed/friends` 기본 전략이며, 친구 피드 소진 후 이어지는 전체 공개 피드 `GET /trip-logs/feed` 역시 동일한 `FeedCacheService` 수화 파이프라인 공유)

---

## 홈 피드 페이징과 측정 조건

- 두 홈 피드의 요청 크기는 서버에서 10개로 고정한다. 기존 스크립트의 `limit=10`은 결과에 영향을 주지 않는다.
- 친구 피드는 인증이 필요하다. Redis 계열 전략의 `nextCursor`는 작성 시각과 게시글 ID를 점으로 연결한 문자열이다. 숫자로 변환하지 말고 그대로 전달한다. DB 비교 전략은 ID 문자열을 사용하며 공개 피드는 기존 숫자 ID를 유지한다.
- 친구 피드가 비어도 `hasNext=true`이면 다음 커서를 따라간다. 동일 시각의 글은 Redis 멤버 문자열의 역순으로 정렬한다.
- 기본 친구 피드는 후보가 있으면 공개 상태와 버전을 한 번에 조회한다. 공개 피드는 후보 선정에 이 검사를 포함한다. 두 경로 모두 본문 또는 카운터 미스가 있으면 해당 ID만 한 번 더 일괄 검증한다. 비교할 때 공개 검사, 미스 조회와 재검증 횟수를 구분한다.

## Windows 전용 실행 절차

Mac에서는 Node 모의 테스트와 k6 inspect만 진행한다. 정식 실행은 Windows 단일 프로세스, Node 22 이상, k6 v1.6.1, Git 및 로컬 테스트 서버를 기준으로 한다. 운영 DB와 외부 서비스를 연결하지 않는다. 쓰기 시나리오는 실제 테스트 데이터를 변경한다.

1. 같은 데이터 스냅샷과 캐시 초기 상태를 준비한다. 친구 단독 읽기는 계정마다 최근 3일 내 공개 게시글 30개 이상이 필요하다. 혼합은 대상 글 ID 1~10의 공개 상태와 접근 가능 여부를 확인한다.
2. 프로젝트 루트에서 Java 21로 `com.ssafy.jjtrip.common.util.LoadTestTokenGenerator`의 main을 실행한다. IDE 실행 구성에 로컬 읽기 전용 연결 정보 `TRIT_BENCH_DB_URL`, `TRIT_BENCH_DB_USER`, `TRIT_BENCH_DB_PASSWORD`와 테스트 서버의 `APP_JWT_SECRET`을 설정한다. 전용 환경의 동일한 Base64 키를 사용하고 값은 커밋하지 않는다. 기존 테스트 발급 기간 10일은 유지한다. 생성기는 MySQL 8 이상에서 테스트 계정 1,500개를 ID 순으로 고르고 인플루언서 친구 수와 ID 오름차순으로 정렬한다. 마지막 15명은 이 표본의 상대적 상위 그룹이다. 출력된 최소·최대 친구 수를 기록하고 분포가 구별되지 않으면 헤비 성능 주장을 보류한다.
3. `load-tests/tokens_1500.json`은 로컬 전용이다. 이전 커밋에 남은 파일은 별도로 관리한다. 만료·누락·중복 및 실행 도중 만료 가능성을 검사하고, k6 시작 전에 1,500명 모두의 `GET /api/users/me` 응답 ID를 대조한다. 이 사전 조회는 서버 캐시에 영향을 줄 수 있으므로 양쪽 동일하게 진행하고 측정 구간에서 제외한다. 다른 계정으로 대체하지 않는다.
4. 저장소 루트에서 아래 명령 중 필요한 하나를 실행한다. 인자는 작업명, 전략, 유지 시간(분), 변경안, 데이터셋 식별자, 포트(기본 8080), 좋아요 글 ID(기본 1) 순서다. 서버는 Windows 루프백 주소로 제한한다. 기본 경로 비교에도 `hybrid-memcached`를 명시한다. 서버의 실제 선택 분기는 추후 계측으로 확인한다.

```powershell
node load-tests/run.mjs read hybrid-memcached 15 A seed01
node load-tests/run.mjs read hybrid 15 B seed01
node load-tests/run.mjs mixed hybrid-memcached 15 A seed01
node load-tests/run.mjs likes none 15 A seed01 8080 1
node load-tests/run.mjs pipeline hybrid-memcached 15 A seed01
node load-tests/run.mjs realistic hybrid-memcached 15 A seed01
node load-tests/run.mjs realistic hybrid-memcached 60 A seed01
```

| 작업 | 구성 |
|---|---|
| read | 10초 주기 목표, 1초 간격으로 10개씩 3페이지. 부족한 페이지는 검증 실패 |
| mixed | 반복마다 읽기 80%, 여행 생성과 공개 전환 및 게시글 작성 20% |
| likes | 한 게시글에 좋아요 60%, 취소 40% |
| pipeline | 같은 3페이지 계약. 인플루언서 친구 분포를 별도로 준비해야 함 |
| realistic | 활성 1,500 VU에서 스크롤 1,050, 좋아요 225, 댓글 150, 작성 60, 헤비 조회 15. 역할마다 고정 계정 사용 |

## 측정과 결과 보관

0→1,500 VU 2분, 1,500 VU 유지 15분 또는 60분, 0으로 감소 30초다. 진행 중 반복의 종료 시간은 추가될 수 있다. 요청 시작 기준으로 warmup, hold, drain을 나눈다. 혼합의 VU 비율과 HTTP 요청 비율은 별도로 기록한다. 1,500 VU는 고정 RPS를 보장하지 않는다.

- 실행마다 `load-tests/results/<실행 ID>/manifest.json`에 작업 트리 SHA, 변경 여부, 스크립트 해시, 계정 순서 해시, k6 버전, 인자, 시간, 종료 상태를 기록한다. 서버가 별도 빌드라면 서버 SHA와 데이터 스냅샷 체크섬을 실험 일지에 별도로 남긴다.
- `summary.json`의 `http_req_duration{phase:hold}`를 기준으로 p95와 p99를 비교한다. 유지 구간 RPS는 해당 요청 수를 유지 초로 나눈다. 전체와 성공 응답 분리, 활성 VU 시계열과 SQL·시스템 지표는 모니터링 연동 후 확인한다. 실패한 응답이나 누락된 데이터는 성공 표본으로 해석하지 않는다.
- 잠정 기준은 유지 구간 HTTP 실패율 0.1% 이하, 응답 검사 100%, 전체 p95 500ms 이하다. read는 p95 250ms, p99 500ms 이하다. 혼합의 스크롤·헤비·좋아요 p95도 별도로 확인한다. 종료 상태와 함께 실제 반환량·오류와 자원 사용량을 검토한다.
- 정식 비교는 매번 데이터를 복구하고 동일한 계정 순서로 AB → BA → AB 순서로 반복한다. 개별 결과, 중앙값과 범위를 보관한다. 장시간 시험에서는 처음·중간·마지막 5분을 비교한다.
- 네트워크 없는 검사 명령은 `node --test load-tests/contract.test.mjs load-tests/runtime.test.mjs`다.

## Grafana 관측 및 핵심 병목 지표

부하 테스트 수행 중 Grafana 대시보드에서 반드시 관측해야 하는 4대 핵심 자원 메트릭입니다.

* **Redis 단일 스레드 이벤트 루프 & CPU 사용률**
  * 메트릭: `container_cpu_usage_seconds_total{name="redis"}`, Redis slowlog
  * 점검 사항: 좋아요 연타와 청크 파이프라인 동시 인입 시 Redis CPU 코어가 100%에 도달하여 Head-of-Line Blocking이 일어나는지 관측

* **Tomcat 워커 스레드 풀 점유율**
  * 메트릭: `tomcat_threads_busy_threads{name="http-nio-8080"}`, `tomcat_threads_current_threads{name="http-nio-8080"}`
  * 점검 사항: 헤비 팔로워 피드 조합 지연 시 톰캣 최대 500개 스레드가 고갈되어 일반 요청 큐잉 지연이 발생하는지 확인

* **HikariCP 커넥션 풀 경합**
  * 메트릭: `hikaricp_connections_active`, `hikaricp_connections_pending`
  * 최대 커넥션 수 50은 풀의 용량이다. 3초 주기 Write-Behind와 캐시 미스 구간에서 사용 중인 커넥션(active), 대기 스레드(pending), 획득 시간을 각각 확인한다.

* **Memcached 멀티스레드 캐시 적중률**
  * 메트릭: `memcached_commands_total{status="hit"}`, `memcached_commands_total{status="miss"}`
  * 점검 사항: 2-Pass MGET 하이드레이션 파이프라인의 캐시 적중률 및 MySQL 엔티티 조회 쿼리 방어율 확인

---

## 과거 벤치마크 기록 (재측정 전 인용 보류)

기존 단독 읽기·혼합의 기본 전략은 redis였고 계정을 공유했다. 각 실행의 전략 재지정 여부는 확인되지 않았다. 요청/루프가 DB 약 3회와 Redis 약 1회로 다르므로 완료 루프 증가율을 처리량 개선으로 인용하지 않는다. 아래는 구버전 기록이며 1,500 VU 유지 결과로 사용할 수 없다.

| 평가 지표 | 단방향 DB (`db`) | 양방향 DB (`db-optimized`) | 순수 Redis (`redis`) | 인플루언서 하이브리드 (`hybrid`) | Meta 하이브리드+Memcached (`hybrid-memcached`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 최대 처리량 (RPS / TPS) | **178.14 req/s** | **176.15 req/s** | **185.46 req/s** | 측정값 req/s | 측정값 req/s |
| 평균 응답 시간 (Avg Latency) | **29.50 ms** | **23.75 ms** (-19.5%) | **17.38 ms** (-41.1%) | 측정값 ms | 측정값 ms |
| 상위 90% 응답 시간 (p90) | **30.98 ms** | **24.92 ms** (-19.6%) | **19.99 ms** (-35.5%) | 측정값 ms | 측정값 ms |
| 상위 95% 응답 시간 (p95) | **58.35 ms** | **34.69 ms** (-40.5%) | **25.87 ms** (-55.7%) | 측정값 ms | 측정값 ms |
| 최대 응답 시간 (Max Latency) | **513.12 ms** | **492.24 ms** | **379.31 ms** (-26.1%) | 측정값 ms | 측정값 ms |
| 에러율 (HTTP 5xx / Fail Rate) | **0.00% (0 / 45,694)** | **0.00% (2건 소켓 오류 / 45,663)** | **0.00% (0 / 45,616)** | % | % |
| 사용자 체감 루프 완료 시간 (`iteration`) | **15.56초** | **15.57초** | **5.01초 (-67.8%)** | 측정값 s | 측정값 s |
| 총 완료 루프 횟수 (`iterations`) | **15,231 회** | **15,222 회** | **45,615 회 (+199.5%)** | 회 | 회 |
| 1,500 VUs 동시성 검증 | **성공 (Checks 100%)** | **성공 (Checks 99.99%)** | **성공 (Checks 100%)** | | |
