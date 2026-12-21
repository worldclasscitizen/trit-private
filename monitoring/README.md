# TRIT 피드 부하 관측

Windows 단일 부하 발생기와 호스트에서 실행하는 Spring Boot를 기준으로 한다. 5초마다 Prometheus가 백엔드, 세 exporter, Windows를 수집한다. k6는 실행 ID별로 5초마다 [Prometheus remote write](https://grafana.com/docs/k6/latest/results-output/real-time/prometheus-remote-write/)를 전송한다. 15일 보관 후 오래된 시계열은 삭제되므로 실행별 결과 파일을 별도 보존한다.

## 준비 순서

1. 격리된 가상 데이터 환경에서 백엔드의 MySQL, Redis, Memcached가 같은 Docker 네트워크에 연결되어 있는지 확인한다. 저장소 루트에서 아래 조회를 실행한다. 기본값은 `backend_trit-net`이다. 다르면 PowerShell에서 `$env:TRIT_NETWORK`에 실제 이름을 설정한다.

```powershell
docker inspect trit-mysql --format '{{json .NetworkSettings.Networks}}'
docker inspect trit-redis --format '{{json .NetworkSettings.Networks}}'
docker inspect trit-memcached --format '{{json .NetworkSettings.Networks}}'
```

2. 호스트의 Spring Boot는 8080 포트에서 실행하고 `/actuator/prometheus`를 확인한다. Tomcat 패널을 사용하려면 실행 환경에 `SERVER_TOMCAT_MBEANREGISTRY_ENABLED=true`를 지정한다. 이 구성은 Docker Desktop에서 접근 가능한 로컬 테스트 환경 전용이다. 인터넷에 Actuator나 exporter를 열지 않는다.
3. Git에서 제외되는 `monitoring/secrets/`에 아래 세 파일을 UTF-8 BOM 없이 만든다. 애플리케이션의 실제 암호나 JWT를 문서나 명령 기록에 복사하지 않는다.

| 파일 | 형식 |
|---|---|
| mysql.cnf | [mysqld_exporter](https://github.com/prometheus/mysqld_exporter/tree/v0.16.0) 전용 읽기 계정. 아래 형식 사용 |
| redis.json | [redis_exporter 비밀번호 파일](https://github.com/oliver006/redis_exporter/blob/v1.66.0/contrib/sample-pwd-file.json) 형식으로 `{"redis://redis:6379":"<테스트 Redis 암호>"}` |
| grafana-password | Grafana admin 계정 초기 비밀번호 한 줄 |

```ini
[client]
user=<모니터링 계정>
password=<모니터링 계정 암호>
```

4. Windows에 [windows_exporter v0.30.8](https://github.com/prometheus-community/windows_exporter/releases/tag/v0.30.8)을 준비한다. 9182 포트는 Docker Desktop에서만 접근할 수 있도록 방화벽을 확인한다. 이미 서비스로 실행 중이면 중복 실행하지 않는다. 두 PowerShell 창에서 각각 다음 실행 파일과 Node 스크립트를 유지한다. 두 명령은 같은 기존 textfile 폴더를 사용해야 한다.

```powershell
windows_exporter.exe --collectors.enabled=cpu,cs,memory,process,textfile --collector.process.include="k6.*" --collector.textfile.directories="C:\trit-metrics"
```

```powershell
node monitoring/container-stats.mjs C:\trit-metrics
```

Node 수집기는 호스트에서 `docker stats --no-stream`으로 지정한 세 컨테이너만 읽는다. 출력 파일 `trit-containers.prom`은 매회 교체한다. 마지막 갱신 후 30초가 지나면 CPU와 메모리 패널은 과거 값을 숨긴다. Docker 소켓을 수집 컨테이너에 공유하지 않는다. 종료 시 두 프로세스 모두 Ctrl+C로 중지한다.

5. 아래 첫 명령은 설정만 확인한다. 두 번째 명령은 exporter 3개와 Prometheus, Grafana를 시작하고 측정용 볼륨을 만든다. 마지막 명령은 상태 조회다.

```powershell
docker compose -f monitoring/docker-compose.monitoring.yml config --quiet
docker compose -f monitoring/docker-compose.monitoring.yml up -d
docker compose -f monitoring/docker-compose.monitoring.yml ps
```

[Prometheus Targets](http://127.0.0.1:9090/targets)에서 다섯 대상이 모두 UP인지 확인한다. exporter 자체가 정상이어도 외부 서비스 연결이 실패할 수 있어 `mysql_up`, `redis_up`, `memcached_up`도 1이어야 한다. [Grafana](http://127.0.0.1:3000)에서 TRIT을 검색한다. 중지할 때는 같은 Compose 파일에 `stop`을 사용한다.

## 실험과 해석

[Windows 실행 절차](../load-tests/README.md)를 따른다. 모니터링을 켜면 8080이 필수다. 시계를 동기화하고 동일 호스트에서 여러 실험을 겹쳐 실행하지 않는다. 실행 ID 필터는 k6에 적용된다. 서버와 호스트는 별도 실행 태그가 없으므로 manifest의 시작·종료 시각으로 대시보드 시간 범위도 맞춘다.

| 보드 | 해석 |
|---|---|
| 01 부하와 응답 시간 | 전체 요청과 응답 검사 통과 건의 지연, 단계별 요청률, 활성 VU, 연결 오류를 구분한다. native histogram 기반 최근 30초 근사 p95를 평균내지 않는다. 공식 전체 유지 구간 수치는 k6 summary의 phase:hold를 사용한다. |
| 02 MySQL과 커넥션 풀 | 매퍼 타이머는 애플리케이션에서 측정한 경과 시간이다. 커넥션 획득, 네트워크, 매핑을 포함할 수 있다. MySQL Questions와 InnoDB 읽은 행은 전체 서버 기준이다. 쿼리별 검사 행은 실행 계획을 따로 남긴다. |
| 03 캐시와 시스템 자원 | body_and_counts는 본문과 두 카운터가 모두 존재한 글의 비율이다. first_batch_page는 그 세 키가 모든 후보에 적중한 페이지 비율이다. 프로필·좋아요 집합은 각각 따로 집계한다. 컨테이너 CPU는 코어당 100%다. |
| 04 피드 응답과 정합성 관측 | visibility는 최초 공개 검사에서 빠진 후보, miss_recheck는 미스 후 사라지거나 버전이 달라진 후보 수다. 이 값은 사용자에게 잘못 반환된 횟수를 의미하지 않는다. 빈 페이지와 중복을 별도로 표시한다. 실제 공개 전환 후 노출 및 구버전 반환은 후속 동시성 시나리오로 검증한다. |

실행별 `metrics.json`은 5초 간격으로 조회한 주요 시계열 일부다. 전체 원본 보관을 대체하지 않는다. k6 활성 VU 확인은 첫 hold 표본부터 종료 경계 10초 전까지 수행한다. 관측 표본에서 1,500 미달, 30초 초과 분량 표본 부족, 수집 지연, 대상 장애 또는 필수 지표 누락 시 manifest를 확인하고 공식 비교에서 제외한다. 5초 사이의 모든 순간까지 보장하지 않는다.

## 로컬 검증

`promtool` 2.51.0을 PATH에 두고 저장소 루트에서 `node monitoring/validate.mjs`로 수집 설정, 대시보드와 실행기 PromQL을 확인한다. 이 검사는 실제 표본이 존재하는지 검증하지 않는다. Windows 첫 실행에서는 의도한 미스와 오류가 각 보드에 나타나는지 확인하고 k6 요청 건수와 해당 시계열도 대조한다.

## 수집 경로와 시나리오별 확인

Exporter는 대상 시스템에서 통계를 읽고 Prometheus가 수집할 수 있는 형태로 제공하는 프로그램이다. 예를 들어 Prometheus가 5초마다 mysql-exporter에 접속할 수 있으면 해당 대상의 `up`은 1이다. exporter에서 MySQL 연결이 실패하면 `mysql_up`은 0일 수 있다. 실행기는 두 신호를 모두 확인한다. Spring Boot는 Actuator로 직접 제공하며 k6는 remote write로 전송한다.

04 대시보드에서 홈 첫 글까지 p95, 표시 글 수, 3페이지 완료, 반복 시작 누락, 변경 후 검증 횟수와 실패 횟수, 본문 제외 설정과 실제 제외량을 본다. 검증은 단계별로 분모를 확인한다. 중단 직전 표본이 도착하지 않을 수 있어 k6 종료 상태와 오류도 확인한다. 미스 실험에서는 서버 설정과 `trit_feed_cache_total`의 body_and_counts 미스 비율을 나란히 본다. 서버 지표는 실행 ID로 격리되지 않아 대상 서버를 단독 사용한다.
