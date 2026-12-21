# TRIT AI Agent Operating Guidelines (`AGENTS.md`)

본 문서는 TRIT 저장소에서 작업하는 모든 AI 에이전트(Antigravity, Codex 등)가 **사용자의 별도 지시가 없더라도 매 작업 및 PR 생성 시 자동으로 준수해야 하는 필수 운영 지침**입니다.

---

## 1. 문서 자동 동기화 원칙 (Mandatory Documentation Sync)

코드를 변경하거나 PR을 작성할 때는 사용자가 따로 요청하지 않아도 **아래 문서 지도를 전수 점검하여 관련 문서를 같은 PR 내 커밋(`docs: ...`)으로 반드시 함께 최신화**해야 합니다.

| 문서 경로 | 담당 범위 및 갱신 트리거 |
| :--- | :--- |
| `PERFORMANCE_TUNING_PORTFOLIO.md` | 피드·좋아요·캐시·쿼리·스레드/커넥션 풀 등 아키텍처 및 성능 최적화 로직이나 실측 수치가 추가·변경될 때 반드시 반영 |
| `README.md` | 서비스 핵심 기능 구성, 기술 스택, 아키텍처 다이어그램, 로컬 실행 방법이 변경될 때 반영 |
| `load-tests/README.md` | 피드 전략(기본값 포함), k6 부하 테스트 시나리오, 실행 명령어, 관측 지표 및 풀 설정값이 추가·변경될 때 반영 |
| `scripts/README.md` | 더미 데이터 생성 스크립트(`scripts/generate_benchmark_data.js`), 유저/인플루언서 분포, 실행 인자가 변경될 때 반영 |
| `monitoring/README.md` | Prometheus / Grafana 구성, 포트, 대시보드 프로비저닝이 변경될 때 반영 |
| `backend/README.md`, `frontend/README.md` | 백엔드/프론트엔드 주요 기능 요약이나 모듈 실행 방식이 변경될 때 반영 |
| `REVIEW.md` | 새로운 도메인 불변 규칙이나 아키텍처 제약 조건이 확립될 때 Stage 3 체크리스트에 추가 |

---

## 2. Git & Pull Request 워크플로우 규칙

1. **PR 담당자**: PR 생성 시 항상 Assignees에 `worldclasscitizen`을 추가하고 생성 후 지정 여부를 확인합니다.
2. **자동 머지 절대 금지**: PR은 생성 및 푸시까지만 수행하며, 사용자가 명시적으로 머지를 요청하기 전에는 절대 머지하지 않습니다.
3. **PR 본문 양식 및 UTF-8 인코딩 보호**:
   - 모든 PR 본문은 기존 컨벤션(`📌 Overview`, `🛠️ Key Changes`, `🔍 Architecture & Design Context`, `🧪 Verification & How to Test`, `💬 Review Points`, `🚀 Next Roadmap`)을 준수합니다.
   - Windows PowerShell 파이프 인코딩 깨짐을 방지하기 위해 PR 생성·수정 시 반드시 UTF-8(BOM 없음) JSON 파일을 생성한 뒤 `gh api --input <file>`로 전송하고 반영 결과를 재확인합니다.
4. **로컬 실험 파일 격리**: 작업 트리에 남아 있는 미커밋 실험용 파일(예: 임계치 스윕 테스트용 컨트롤러·스크립트 등)이 PR 브랜치에 혼입되지 않도록 커밋 대상을 엄격히 분리합니다.
5. **코드 리뷰 프로토콜 연동**: PR 리뷰 또는 변경분 사전 감사 시 `REVIEW.md`의 4단계 프로토콜(호출 흐름 지도 → 3대 관점 감사 → 도메인 불변 규칙 체크리스트 → 반론 질문)을 따릅니다.

---

## 3. TRIT 도메인 및 코드 불변 규칙 (Core Invariants)

- **양방향 친구 스키마**: `friendship` 테이블은 `(user_id_a, user_id_b)`, `(user_id_b, user_id_a)` 양방향 2행 저장 구조이므로 모든 조회·집계 쿼리는 복합 PK 선두 컬럼 단독 조건(`WHERE user_id_a = #{userId}`)만 사용합니다 (`OR` 조인 금지).
- **인플루언서 임계치 일관성**: 인플루언서 분기 기준은 친구 수 **5,000명 이상**(`INFLUENCER_THRESHOLD = 5000`)이며, 코드·스크립트·문서·PR 설명 전반에서 동일한 수치를 유지합니다.
- **홈 피드 수화**: 기본 친구 피드와 공개 피드는 공개된 ID 및 본문 버전을 MySQL에서 읽고 `FeedCacheService.hydrateFeedLogs`로 조립한다. 비교 전략은 별도 경로다. 미스 시 `findLogsByIds`의 COUNT·EXISTS를 유지하며 본문과 이미지 조회 후 버전을 일괄 재검증한다.
- **프론트엔드 불변 조건**: Vue 3 + TypeScript + Vite 기반 단일 파일 컴포넌트(`<script setup lang="ts">`)만 사용하며(React/JSX 금지), 기존 Vue Router 구조·Pinia 스토어 구조/타입·전체 페이지 레이아웃을 임의로 재구성하지 않습니다.
- **주석 금지**: 신규·수정 코드 및 응답에 주석을 추가하지 않습니다.
