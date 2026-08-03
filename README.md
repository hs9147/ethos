# Ethos

의사결정 철학을 위한 질문형 AI. 답을 대신 내리지 않고, 사용자가 자신의 기준과 가정을
질문으로 명료화하고 결정 후 회고까지 완주하도록 돕는다.

## 문서

| 문서 | 내용 |
|---|---|
| [실행 방법](docs/getting-started.md) | 설치·기동·제품 흐름 따라가기 |
| [기획](docs/ethos-proposal.md) | 제품 전략, 크레딧 수익 모델, 오늘의 질문, KPI |
| [아키텍처](docs/ethos-architecture.md) | 시스템 구조와 핵심 구조 결정 |
| [데이터 모델](docs/ethos-data-model.md) | DDL 수준 스키마와 불변식 |
| [API 명세](docs/ethos-api-spec.md) | v1 REST 계약 |
| [개발 원칙](docs/dev-principles.md) | 문서·현황·ADR·런북 운영 규칙 |
| [구현 현황](docs/plan/implementation-plan.md) | 마일스톤과 작업 상태 |
| [ADR](docs/adr/README.md) | 의사결정 기록 |
| [런북](docs/runbook/README.md) | 배포·운영 매뉴얼 |
| [사용자 매뉴얼](docs/manual/README.md) | 결정 세션·크레딧·오늘의 질문·내 데이터 |

## 구조

```
apps/core-api      Core API (NestJS 모듈러 모놀리스)
packages/db        마이그레이션과 러너
```

AI 서비스(Python FastAPI)는 M3에서 추가된다 (ADR-0001).

## 시작하기

전체 절차와 제품 흐름 따라가기는 **[실행 방법](docs/getting-started.md)** 참조. 요약:

```bash
docker compose up -d                  # Core·Community DB (macOS·Linux 동일)
pnpm install

export CORE_DATABASE_URL="postgres://postgres:dev@127.0.0.1:55432/ethos_core"
export COMMUNITY_DATABASE_URL="postgres://postgres:dev@127.0.0.1:55433/ethos_community"
pnpm db:migrate                       # 소유자 권한

psql "$CORE_DATABASE_URL" -c "ALTER ROLE ethos_app WITH PASSWORD 'dev'"
psql "$COMMUNITY_DATABASE_URL" -c "ALTER ROLE ethos_app WITH PASSWORD 'dev'"
export CORE_APP_DATABASE_URL="postgres://ethos_app:dev@127.0.0.1:55432/ethos_core"
export COMMUNITY_APP_DATABASE_URL="postgres://ethos_app:dev@127.0.0.1:55433/ethos_community"

pnpm --filter @ethos/core-api seed    # 오늘의 질문 + 계정 + 크레딧 (개발용)
pnpm --filter @ethos/core-api dev
```

위 `export` 대신 저장소 루트의 `.env`로 줘도 된다. `cp .env.example .env` 후 값을 채운다.
이미 설정된 환경변수가 항상 우선한다.

macOS(Homebrew)·Windows(Docker Desktop)·Linux(apt)·ODROID(arm64) 설치 방법은
[실행 방법](docs/getting-started.md) 1단계 참조.

기본 실행에는 LLM 자격증명이 필요 없다 — 질문 생성기는 목업 어댑터로 동작한다.
실제 모델을 붙이려면 `ETHOS_LLM=vertex`와 ADC가 필요하다 ([환경](docs/runbook/environments.md#vertex-자격증명-adc)).

## 현재 구현된 것

- 스키마 전체 (Core 7개 + Community 1개 마이그레이션)
- 크레딧 원장: 구매·FIFO 차감·세션 환원·만료·대사 (구매 전용, 추가 전용)
- 결정 케이스: 생성·확정·회고, 세션 시작 시 크레딧 소비, 안전 게이트 환원
- 비기억 모드: Core DB를 거치지 않는 별도 저장 경로 + DB 트리거 방어
- 커뮤니티: 오늘의 질문, 답변 작성, 게시 전 민감정보 게이트, 추천 순위, 신고
- 인증: 서버 세션·전역 가드·테넌트 준비 (OIDC 어댑터는 미연결)
- 질문 엔진: FSM 기반 단계 진행, 출력 검증, 폴백, 안전 게이트, 설명 패널
- 승인형 기억: 제안·승인·적용 범위·수정·삭제·파기, 승인된 것만 대화에 사용
- LLM 배선: 작업별 모델 라우팅, 프롬프트 구성, 응답 파싱, Vertex AI(Gemini) 어댑터와 목업
- 데이터 권리: 내보내기, 계정 삭제(30일 유예·법정 보존 이관), 목적별 동의
- 필드 암호화(AES-256-GCM), Redis 공유 상태, 이메일 알림
- 웹 프로토타입(`apps/web`): 두 루프를 브라우저로 완주 (M2-01)
- 배치 11종: 파기·만료·대사·리마인드·내보내기·질문 큐 감시 ([런북](docs/runbook/batch-jobs.md))
- 운영: 운영자 RBAC, 신고 큐·모더레이션, 사유 필수 원문 열람, 품질 대시보드
- CI: 마이그레이션·타입·테스트·DB 역할 권한·배치 멱등성 검증
- 보안: 인가 경계·프롬프트 인젝션·정보 유출 회귀 39건, 속도 제한 ([점검표](docs/runbook/security-checklist.md))
- KPI: 북극성·습관·지불·품질·안전 집계와 파일럿 킬 크라이테리아 판정

## 아직 없는 것

OIDC 어댑터, 실제 임베딩 모델, 결제 PG 연동.
각 항목의 계획은 [구현 현황](docs/plan/implementation-plan.md) 참조.

Vertex 어댑터는 붙었지만 **이 저장소에서 실제 호출로 확인된 적은 없다** — 개발 환경에
ADC 자격증명이 없기 때문이다. 자격증명 없이 돌리면 질문 문장은 여전히 목업이나 검수된
폴백에서 나오며, 그 문장으로는 질문 품질을 평가할 수 없다. 확인된 것과 확인되지 않은 것의
구분은 ADR-0011에 있다.
