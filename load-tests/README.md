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
4. 저장소 루트에서 아래 명령 중 필요한 하나를 실행한다. 인자는 작업명, 전략, 유지 시간(분), 변경안, 데이터셋 식별자, 포트(기본 8080), 좋아요 글 ID(기본 1) 순서다. 서버는 Windows 루프백 주소로 제한한다. 기본 경로 비교에도 `hybrid-memcached`를 명시한다. 유지 구간에 해당 서버 전략 카운터가 증가했는지 확인한다.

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
| home | 로그인한 홈의 loadMore를 최대 3회 실행. 친구 요청에서 type을 생략해 기본 hybrid-memcached를 확인 |
| guest | 비로그인 홈. 공개 피드만 Authorization 없이 호출. 실행 전 계정 검사는 공통으로 수행 |
| public | 로그인한 공개 피드만 10개씩 3페이지 |
| rate | 친구 피드 초당 150세션 시작, 세션당 3페이지. VU는 최대 1,500까지 가변 |
| miss | 테스트 서버에만 적용하는 본문 제외 실험. 친구 피드 3페이지 |
| consistency | 새 여행과 게시글을 생성하는 전환 담당 15명, 일반 조회 1,485명 |

## 시나리오 선택과 실행 순서

Windows의 격리된 테스트 서버에서 아래 명령을 **한 번에 하나씩** 실행한다. 스모크와 단계별 탐색은 성능 비교에 넣지 않는다. TRIT_PROFILE을 해제하면 steady로 돌아온다. rate와 consistency는 steady만 지원한다.

```powershell
$env:TRIT_PROFILE = 'smoke'
node load-tests/run.mjs home hybrid-memcached 15 A seed01
node load-tests/run.mjs guest none 15 A seed01
$env:TRIT_PROFILE = 'steps'
node load-tests/run.mjs public none 15 A seed01
Remove-Item Env:TRIT_PROFILE
node load-tests/run.mjs home hybrid-memcached 15 A seed01
node load-tests/run.mjs rate hybrid-memcached 15 A seed01
```

1. smoke는 10초간 10 VU까지 올린 후 30초 유지한다. steps는 100·500·1,000·1,500 VU까지 각각 30초간 올린 후 2분씩 유지한다. 짧은 실행도 사전 검증은 전부 수행한다.
2. home은 화면과 같은 순서로 빈 친구 페이지를 넘기고 마지막 친구 페이지에서 공개 피드까지 이어 읽는다. 한 번의 loadMore에 최대 3번 시도하고 두 출처의 중복을 제거한다. 첫 글이 포함된 호출이 끝날 때까지의 경과 시간을 기록한다. 화면 렌더링은 제외한다. 첫 글이 끝내 없으면 검사를 실패시킨다.
3. read·pipeline·public·rate·miss는 계정별로 3페이지의 서로 다른 글 30개를 사전에 검사한다. [고정 데이터 생성기](../scripts/README.md)를 사용할 수 있다. 사전 조회는 최대 4,500회이며 캐시가 예열된다. 유지 중에도 페이지 크기와 중복을 검사한다. 사전 순서 해시는 실행 내내 내용이 같았다는 보장은 제공하지 않는다.
4. rate는 2분 증가 후 초당 150세션, 1초 간격으로 페이지 3개를 요청한다. 목표는 초당 450요청 상당이다. 15분이면 유지 구간에 시작해 완료한 세션 135,000개 이상과 예약 누락 0을 요구한다. 요청 시작과 세션 시작의 경계가 다르며 실제 RPS는 별도 기록한다.
5. 정합성은 폐기 가능한 데이터에서만 `$env:TRIT_ALLOW_FIXTURES = '1'` 지정 후 `node load-tests/run.mjs consistency none 15 A seed01`을 실행하고 변수를 해제한다. 작성자별 새 공개 글을 먼저 확인하고 본문 수정 → 여행 비공개 → 재공개 → 글 비공개 → 재공개 순서로 진행한다. 각 응답 후 다음 변경 전에 비로그인 공개 피드에서 cursor=글 ID+1로 선두 글을 검사한다. 실패 시 단계·ID·반복 번호를 남기고 중단한다. 종료 때 생성한 글을 삭제하고 노출 여부를 검사한 뒤 여행을 지운다. 중단 시 잔여 데이터가 있을 수 있어 스냅샷을 복구한다. 경쟁 조회는 분모에서 제외한다. 이 검사는 공개 경로에 한정된다. 지연된 구버전 저장 순서는 FriendFeedTest로 별도 재현한다.
6. miss는 [실험 서버](../backend/README.md)와 실행기 양쪽에 동일하게 `$env:TRIT_MISS_PERCENT = '10'` 등을 지정하고 `node load-tests/run.mjs miss hybrid-memcached 15 A seed01`을 실행한다. 서버 설정과 실제 제외량을 Prometheus로 확인한다. 0·10·50·100은 ID 선택 비율이며 자연 미스나 카운터 미스에 따라 관측 비율은 달라진다. 캐시 장애나 콜드 시작 비용으로 해석하지 않는다. 실험 후 변수를 해제하고 원래 서버를 사용한다.

## 동일 조건 비교

실행 전 TRIT_SERVER_SHA에 서버 빌드의 Git SHA를, TRIT_ENV_HASH에 장비·OS·JVM·풀·서버 설정·공통 계측·초기 캐시 조건을 적은 동일 파일의 SHA-256 소문자 64자 값을 지정한다. 비교할 변수는 파일에서 분리한다. dataset에는 스냅샷 체크섬을 권장한다. 운영자 입력이므로 빌드 차이와 복원 로그도 보관한다.

각 실행 전 같은 데이터를 복원한다. 실행기 트리가 깨끗한 상태로 AB → BA → AB 순서로 실행한 결과 디렉터리 6개를 시간순으로 넘긴다.

```powershell
node load-tests/compare.mjs serverBuild A1 B1 B2 A2 A3 B3
```

serverBuild, strategy, percent 중 바꾼 항목 하나를 선택한다. 한쪽 설정이 바뀌거나 관측 누락, 조건 불일치, 실패가 있으면 비교를 중단한다. 정합성 검사는 별도 판정한다. 홈과 게스트는 첫 글까지, 나머지는 전체 HTTP의 유지 구간 p95(ms)를 실행별로 출력하고 중앙값과 범위를 표시한다. 범위가 겹치거나 방향이 달라지면 반복한다. 혼합은 역할별 요청량과 지연, 쓰기 성공 여부를 따로 확인한다. 난수로 선택되는 동작과 호출 횟수는 실행마다 달라질 수 있다. 이 출력만으로 단일 변경의 개선율을 확정하지 않는다.

## 측정과 결과 보관

일반 steady 실행은 0→1,500 VU 2분, 1,500 VU 유지 15분 또는 60분, 0으로 감소 30초다. 진행 중 반복의 종료 시간은 추가될 수 있다. 요청 시작 기준으로 warmup, hold, drain을 나눈다. 혼합의 VU 비율과 HTTP 요청 비율은 별도로 기록한다. 1,500 VU는 고정 RPS를 보장하지 않는다.

- 실행마다 `load-tests/results/<실행 ID>/manifest.json`에 작업 트리 SHA, 변경 여부, 스크립트 해시, 계정 순서 해시, k6 버전, 인자, 시간, 종료 상태를 기록한다. 서버가 별도 빌드라면 서버 SHA와 데이터 스냅샷 체크섬을 실험 일지에 별도로 남긴다.
- `summary.json`의 `http_req_duration{phase:hold}`를 기준으로 p95와 p99를 비교한다. 유지 구간 RPS는 해당 요청 수를 유지 초로 나눈다. 검사 통과 응답, 활성 VU 시계열과 매퍼·시스템 지표는 Grafana에서 확인한다. 실패한 응답이나 누락된 데이터는 성공 표본으로 해석하지 않는다.
- 잠정 기준은 유지 구간 HTTP 실패율 0.1% 이하, 응답 검사 100%, 전체 p95 500ms 이하다. read는 p95 250ms, p99 500ms 이하다. 혼합의 스크롤·헤비·좋아요 p95도 별도로 확인한다. 종료 상태와 함께 실제 반환량·오류와 자원 사용량을 검토한다.
- 정식 비교는 매번 데이터를 복구하고 동일한 계정 순서로 AB → BA → AB 순서로 반복한다. 개별 결과, 중앙값과 범위를 보관한다. 장시간 시험에서는 처음·중간·마지막 5분을 비교한다.
- 네트워크 없는 검사 명령은 `node --test load-tests/compare.test.mjs load-tests/contract.test.mjs load-tests/fixture.test.mjs load-tests/monitor.test.mjs load-tests/runtime.test.mjs`다.

## Grafana 관측과 실행 판정

[수집기 설정](../monitoring/README.md)을 먼저 완료한다. 실행기는 기본적으로 Prometheus와 5개 수집 대상, DB·캐시 연결, 컨테이너 통계의 최신 여부를 확인한다. 정식 실행은 로컬 8080 포트를 사용한다. 진단 전용으로 `TRIT_MONITOR=0`을 지정하면 수집 없이 실행되며 공식 비교에서 제외한다. 실험 후 이 환경변수를 해제한다.

모니터링을 켜면 `metrics.json`과 `manifest.json`의 telemetry, telemetryIssues를 확인한다. 인증 오류는 즉시 중단하며 동일 스크롤 내 중복된 게시글은 응답 검사 실패로 집계한다. 수집 장애와 응답 실패는 각각 원인을 확인한다. 전체 지연은 연결 오류도 포함할 수 있어 검사를 통과한 응답 분포와 같이 본다. 서버와 앱은 별도 빌드일 수 있으므로 각 SHA를 기록한다.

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
