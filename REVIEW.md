# TRIT AI-Native Code Review Guide (`REVIEW.md`)

본 문서는 TRIT 저장소의 모든 PR 및 로컬 변경사항(`git diff`)을 리뷰할 때 AI 에이전트와 개발자가 공통으로 따르는 **표준 코드 리뷰 프로토콜**입니다.

---

## 1. 리뷰 실행 절차 (4-Stage Review Protocol)

리뷰 요청을 받으면 반드시 아래 4단계 순서로 결과를 출력합니다.

### Stage 1. 호출 흐름 기반 리뷰 지도 (Call-Flow Walkthrough)
- GitHub의 알파벳 순 diff 대신, **실제 실행 및 데이터 흐름 순서**(`Client/Vue → API → Controller → Service → Cache/Queue → Mapper/DB`)로 변경된 파일을 재배치합니다.
- 각 변경 지점을 1~2줄로 요약하여 개발자가 실제 `Files changed`를 읽을 때의 인지 부하를 최소화합니다.

### Stage 2. 3대 관점 분리 감사 (Multi-Perspective Audit)
아래 3가지 독립 관점에서 변경사항을 비판적으로 점검하고, 모든 지적 사항에는 심각도 태그(`P0`, `P1`, `P2`, `Nit`)와 정확한 파일·라인 링크를 표기합니다.

1. **정합성·동시성·엣지케이스 관점**
   - `null` / 빈 컬렉션 / 비로그인(`memberId == null`) / 커서 경계값(`cursor == null`, 마지막 페이지) 처리
   - 캐시 도입·변경 시 무효화(Eviction / Invalidation) 경로 누락 여부
   - 트랜잭션 경계, 중복 노출/유실, 상태 전이 엣지 케이스
2. **성능·인프라 병목 관점**
   - MySQL 인덱스 선두 컬럼(Leftmost Prefix) 준수 여부, `OR` 조인 및 `SELECT COUNT(*)` 상관 서브쿼리 금지
   - N+1 쿼리, 불필요한 DB 커넥션 점유(Connection Holding), 톰캣 스레드 블로킹
   - Redis 싱글 스레드 블로킹(대규모 루프 명령 금지, Pipelining 청크 처리 확인), Memcached/Caffeine 메모리 상한(Bound) 및 TTL 확인
3. **보안·권한·프론트엔드 규칙 관점**
   - IDOR(타인 리소스 조회/수정/삭제 권한 검증 누락), 인증/인가 우회, 민감정보 로깅
   - 프론트엔드: Vue 3 SFC(`<script setup lang="ts">`) 준수, 기존 라우팅·Pinia 스토어·페이지 레이아웃 비파괴 원칙

### Stage 3. TRIT 도메인 불변 규칙 체크리스트 (Project Invariants)
- [ ] `friendship` 양방향 2행 스키마에서 모든 조회·집계 쿼리가 `user_id_a = #{userId}` 선두 컬럼 단독 조건을 사용하는가?
- [ ] 인플루언서 분기 기준이 `INFLUENCER_THRESHOLD = 5000`으로 코드·문서·PR 전반에 일관되게 유지되는가?
- [ ] 피드 읽기 경로가 `FeedCacheService` 기반 Memcached + Redis 수화 파이프라인을 타며, MySQL 상관 서브쿼리를 유발하지 않는가?
- [ ] `AGENTS.md`의 문서 지도에 따라 변경 내용과 연관된 프로젝트 문서(`PERFORMANCE_TUNING_PORTFOLIO.md`, 각 디렉터리 `README.md` 등)가 PR 내 커밋으로 함께 갱신되었는가?
- [ ] 로컬 전용 미커밋 실험 파일(예: 임계치 스윕 벤치마크 코드)이 PR에 혼입되지 않았는가?
- [ ] 코드 및 응답에 불필요한 주석이 추가되지 않았는가?

- [ ] 빈 페이지에서도 커서가 진행되고 동일 시각 게시글이 누락되지 않는가?
- [ ] 캐시 적중 시에도 상위 여행과 게시글의 공개 상태를 확인하고 비로그인 홈이 공개 피드만 요청하는가?

### Stage 4. 시니어 아키텍트 반론 질문 (Devil's Advocate Questions)
- 단순 버그 지적을 넘어, **트래픽 10배 확장, 멀티 인스턴스 스케일아웃, 장애 전파, 대안과의 트레이드오프** 관점에서 개발자가 머지 전 스스로 답해볼 날카로운 질문 3~5개를 제시합니다.

---

## 2. 심각도 기준 (Severity Taxonomy)

| 등급 | 의미 | 머지 기준 |
| :--- | :--- | :--- |
| **P0 (Blocker)** | 데이터 오염, 보안 취약점(IDOR/인증 우회), 프로덕션 장애·컴파일 실패 | **머지 전 반드시 수정** |
| **P1 (Major)** | 엣지 케이스 오작동, 성능 병목 유발, 캐시 정합성 깨짐, 필수 문서 미갱신 | **수정 권장 (예외 시 사유 명시)** |
| **P2 (Minor)** | 잠재적 개선 포인트, 인덱스/쿼리 튜닝 여지, 방어 코드 보강 | **후속 이슈 또는 선택적 반영** |
| **Nit** | 가독성, 네이밍, 사소한 정리 | **개발자 재량** |

---

## 3. 사용 방법

로컬 에이전트에게 아래와 같이 요청하면 본 프로토콜에 따라 즉시 리뷰를 수행합니다.

- `"REVIEW.md 기준으로 PR #28 리뷰해 줘"`
- `"REVIEW.md 기준으로 현재 staged diff 사전 감사해 줘"`
