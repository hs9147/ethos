# Ethos 데이터 모델 상세

아키텍처 설계(`ethos-architecture.md`)의 저장소 구성을 전제로 한 DDL 수준 스키마다. Core DB와 Community DB는 물리적으로 분리된 PostgreSQL 인스턴스이며, 서로 FK를 걸 수 없다. 모든 DDL은 PostgreSQL 16 기준이다.

표기 원칙.

- PK는 전부 `uuid` (`gen_random_uuid()`), 시간은 전부 `timestamptz`.
- 공통 컬럼 `tenant_id`, `sensitivity_class`, `retention_until`, `provenance`, `created_by`, `created_at`, `deleted_at`은 본문에서 `-- 공통`으로 축약한다.
- 암호화 표시 `enc`: 애플리케이션에서 AES-256-GCM으로 암호화한 `bytea`. 평문 컬럼은 존재하지 않는다.
  형식은 `버전(1) || IV(12) || 태그(16) || 암호문`이며, 데이터 키는 시작할 때 한 번 풀린다 (ADR-0012).
  **DB 안에서 `convert_from(..._enc, 'UTF8')`으로 읽을 수 없다** — 복호는 애플리케이션에서 한다.
- 소프트 삭제(`deleted_at`)가 기본이고, 물리 파기는 보존 배치가 수행한다.

## 공통 타입

```sql
CREATE TYPE sensitivity_class AS ENUM ('normal', 'sensitive', 'restricted');
-- sensitive: 가족·재무·건강·신념이 포함될 수 있는 대화 데이터
-- restricted: 안전 이벤트, 운영자 열람 사유 등 최소 인원만 접근

CREATE TYPE tenant_kind AS ENUM ('personal', 'family', 'business');
CREATE TYPE memory_status AS ENUM ('candidate', 'approved', 'rejected', 'expired', 'deleted');
CREATE TYPE decision_status AS ENUM ('framing', 'exploring', 'deciding', 'committed', 'reviewed', 'archived');
CREATE TYPE session_mode AS ENUM ('quick', 'deep', 'family');
CREATE TYPE retention_mode AS ENUM ('standard', 'ephemeral');  -- ephemeral = 비기억 모드
```

## Core DB — 계정·동의·테넌트

```sql
CREATE TABLE users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_hash      text UNIQUE NOT NULL,        -- 로그인 조회용 해시. 원문 이메일은 email_enc
  email_enc       bytea NOT NULL,
  locale          text NOT NULL DEFAULT 'ko-KR',
  timezone        text NOT NULL DEFAULT 'Asia/Seoul',
  age_verified_at timestamptz,                 -- 성인 확인 시각
  auth_provider   text NOT NULL,               -- 'email' | 'kakao' | 'google' | ...
  mfa_enabled     boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  purge_after     timestamptz                  -- 탈퇴 시 now()+30일. 파기 배치 기준
);

CREATE TABLE tenants (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       tenant_kind NOT NULL,
  name_enc   bytea,                            -- 가족·기업 테넌트명
  kms_key_id text NOT NULL,                    -- 테넌트별 데이터 키 (봉투 암호화)
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
-- 개인 사용자도 가입 시 personal 테넌트를 1개 자동 생성한다.
-- 모든 도메인 데이터는 예외 없이 tenant_id 아래에 존재한다.

CREATE TABLE tenant_members (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  role       text NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  joined_at  timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  PRIMARY KEY (tenant_id, user_id)
);

CREATE TABLE consents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id),
  purpose      text NOT NULL,                  -- 'service' | 'long_term_memory' | 'model_improvement'
  data_scope   text[] NOT NULL,                -- 동의가 커버하는 데이터 범주
  granted_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  version      text NOT NULL                   -- 동의 문서 버전
);
CREATE UNIQUE INDEX consents_active ON consents(user_id, purpose) WHERE revoked_at IS NULL;
-- 목적별 동의를 행으로 분리한다. 'service' 없이는 계정이 동작하지 않지만
-- 'long_term_memory'와 'model_improvement'는 거부해도 핵심 기능을 막지 않는다(기획서 최소 수집 원칙).
```

## Core DB — 결정 도메인

```sql
CREATE TABLE decision_cases (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 공통 (tenant_id, sensitivity_class, retention_until, created_by, created_at, deleted_at)
  title_enc      bytea NOT NULL,               -- 결정 주제
  statement_enc  bytea,                        -- 확정된 결정문 (무엇을·언제까지·누가)
  decider_enc    bytea,                        -- 결정권자
  deadline       date,
  status         decision_status NOT NULL DEFAULT 'framing',
  retention_mode retention_mode NOT NULL DEFAULT 'standard'
);
CREATE INDEX decision_cases_tenant ON decision_cases(tenant_id, status) WHERE deleted_at IS NULL;

CREATE TABLE options (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id       uuid NOT NULL REFERENCES decision_cases(id),
  label_enc     bytea NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('action', 'no_action', 'partial', 'defer')),
  reversibility text CHECK (reversibility IN ('reversible', 'costly', 'irreversible')),
  sort_order    int NOT NULL DEFAULT 0
  -- 공통
);

CREATE TABLE assumptions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id     uuid NOT NULL REFERENCES decision_cases(id),
  text_enc    bytea NOT NULL,
  status      text NOT NULL DEFAULT 'unverified'
              CHECK (status IN ('unverified', 'verified', 'refuted')),
  confidence  smallint CHECK (confidence BETWEEN 0 AND 100),
  verified_at timestamptz
  -- 공통
);

CREATE TABLE evidence (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id    uuid NOT NULL REFERENCES decision_cases(id),
  text_enc   bytea NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('fact', 'interpretation', 'opinion')),
  source_enc bytea,                            -- 출처 설명
  checked_at timestamptz
  -- 공통
);
-- 사실·해석 분리는 kind 컬럼이 담당한다. AI는 kind를 제안만 하고 확정은 사용자가 한다.

CREATE TABLE stakeholders (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id    uuid NOT NULL REFERENCES decision_cases(id),
  label_enc  bytea NOT NULL,                   -- 역할명 권장 ("동생", "재무 담당")
  impact     smallint CHECK (impact BETWEEN 1 AND 5),
  voice      smallint CHECK (voice BETWEEN 1 AND 5),  -- 발언권. impact 대비 낮으면 공정성 질문 트리거
  visibility text NOT NULL DEFAULT 'private'
  -- 공통
);

CREATE TABLE decision_snapshots (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id     uuid NOT NULL REFERENCES decision_cases(id),
  kind        text NOT NULL CHECK (kind IN ('checkpoint', 'card', 'commit')),
  payload_enc bytea NOT NULL,                  -- 당시 결정문·가치·가정·선택지의 불변 JSON
  created_at  timestamptz NOT NULL DEFAULT now()
);
-- Decision Card는 kind='card' 스냅샷이다. 회고는 결과가 아니라 이 불변 기록과 비교한다(결과편향 방지).

CREATE TABLE action_commitments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id      uuid NOT NULL REFERENCES decision_cases(id),
  action_enc   bytea NOT NULL,
  owner_enc    bytea,
  due_date     date,
  review_date  date NOT NULL,                  -- 회고 예정일. 리마인드 배치의 기준
  reminded_at  timestamptz[]                   -- 발송 이력
  -- 공통
);

CREATE TABLE outcome_reviews (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id         uuid NOT NULL REFERENCES decision_cases(id),
  snapshot_id     uuid NOT NULL REFERENCES decision_snapshots(id),  -- 어떤 시점 기록에 대한 회고인가
  kind            text NOT NULL DEFAULT 'light' CHECK (kind IN ('light', 'deep')),
  went_well_enc   bytea,                       -- 1분 경량 회고 3문항
  differed_enc    bytea,
  next_check_enc  bytea,
  detail_enc      bytea,                       -- 깊은 회고 본문 (선택)
  reviewed_at     timestamptz NOT NULL DEFAULT now()
  -- 공통
);
```

## Core DB — 대화

```sql
CREATE TABLE conversation_sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id        uuid REFERENCES decision_cases(id),   -- 비기억 모드는 NULL 가능
  mode           session_mode NOT NULL,
  retention_mode retention_mode NOT NULL,
  model_route    jsonb NOT NULL DEFAULT '{}',  -- 사용 모델·버전 기록
  fsm_state      text NOT NULL,                -- 현재 단계. 재접속 복원용
  credit_txn_id  uuid,                         -- 소비 원장 행. 환원 시 참조
  started_at     timestamptz NOT NULL DEFAULT now(),
  ended_at       timestamptz
  -- 공통
);

CREATE TABLE messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id  uuid NOT NULL REFERENCES conversation_sessions(id),
  sender      text NOT NULL CHECK (sender IN ('user', 'ethos', 'system')),
  content_enc bytea NOT NULL,
  seq         int NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  retention_until timestamptz NOT NULL         -- 기본 now()+90일. 사용자 설정으로 단축
);
CREATE UNIQUE INDEX messages_seq ON messages(session_id, seq);
-- 비기억 모드 세션의 메시지는 이 테이블에 INSERT되지 않는다 (Redis 경로).
-- 애플리케이션이 아니라 DB 트리거로도 이중 방어한다:
--   retention_mode='ephemeral'인 세션에 대한 messages INSERT를 거부.

CREATE TABLE question_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id    uuid NOT NULL REFERENCES conversation_sessions(id),
  stage         text NOT NULL,                 -- FSM 단계
  question_type text NOT NULL,                 -- 질문 유형 라이브러리 키
  reason_enc    bytea NOT NULL,                -- "왜 이 질문인가"
  memory_used   uuid[],                        -- 참조한 memory_items.id
  policy_rule   text NOT NULL,                 -- 이 질문을 선택한 정책 규칙 식별자
  model_id      text NOT NULL,
  confidence    numeric(3,2),
  answered      boolean,
  skipped       boolean NOT NULL DEFAULT false,
  usefulness    smallint CHECK (usefulness BETWEEN 1 AND 5),  -- 사용자 평점
  created_at    timestamptz NOT NULL DEFAULT now()
);
-- 설명 패널과 질문 품질 KPI의 원천. 질문 텍스트 자체는 messages에 있고 여기는 메타데이터만.
```

## Core DB — 가치·원칙·기억·그래프

```sql
CREATE TABLE role_profiles (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id),
  label_enc  bytea NOT NULL,                   -- '창업자', '부모'
  active_from date,
  active_to   date
  -- 공통
);

CREATE TABLE principles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  text_enc    bytea NOT NULL,                  -- 원칙 문장
  version     int NOT NULL DEFAULT 1,
  supersedes  uuid REFERENCES principles(id),  -- 개정 이력 체인
  scope       text NOT NULL DEFAULT 'all',     -- 'all' | 'family_business' | 'this_case' 등 적용 범위
  status      memory_status NOT NULL DEFAULT 'candidate',
  approved_at timestamptz,
  expires_at  timestamptz
  -- 공통
);
-- values(가치)는 principles와 구조가 같아 kind 컬럼을 가진 단일 테이블로 합칠 수도 있으나,
-- 그래프 노드 타입이 다르고 UI 수명주기도 달라 분리를 유지한다. 구조는 동일 패턴.

CREATE TABLE memory_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  kind        text NOT NULL CHECK (kind IN ('profile', 'value', 'principle', 'episode', 'inference')),
  ref_id      uuid,                            -- kind별 원본 행 (principles.id 등)
  summary_enc bytea NOT NULL,                  -- 임베딩 대상이 되는 승인된 요약문
  source      text NOT NULL,                   -- 'user_input' | 'conversation' | 'inference'
  source_session uuid,                         -- 어느 대화에서 나왔는가
  confidence  numeric(3,2),
  status      memory_status NOT NULL DEFAULT 'candidate',
  approved_at timestamptz,
  used_count  int NOT NULL DEFAULT 0,          -- 사용 이력 노출용
  last_used_at timestamptz
  -- 공통
);
CREATE INDEX memory_lookup ON memory_items(user_id, status, kind) WHERE deleted_at IS NULL;
-- kind='inference'(추론 후보)는 status='candidate'로 생성되고 retention_until now()+30일.
-- 승인 없이 만료되면 파기 배치가 지운다. 어떤 경로로도 candidate가 질문 생성에 쓰이지 않는다.

CREATE TABLE memory_embeddings (
  memory_id  uuid PRIMARY KEY REFERENCES memory_items(id) ON DELETE CASCADE,
  embedding  vector(1024) NOT NULL,            -- 승인된 summary만 임베딩. 원문 대화는 넣지 않음
  model_id   text NOT NULL
);
CREATE INDEX memory_embeddings_idx ON memory_embeddings
  USING hnsw (embedding vector_cosine_ops);
-- 검색은 SECURITY DEFINER 함수로만 수행한다. 애플리케이션은 이 테이블을 직접 조회하지 않는다.
--   search_memories(p_user uuid, p_query vector, p_scopes text[], p_limit int)
-- 함수 내부에서 user_id · status='approved' · deleted_at IS NULL · 유효기간 · 적용 범위를
-- 모두 강제한다. 범위 필터가 함수 안에 있는 이유: 바깥에서 거르면 LIMIT에 잘려 나간다 (0009).

CREATE TABLE graph_edges (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id),
  from_kind  text NOT NULL,  from_id uuid NOT NULL,
  to_kind    text NOT NULL,  to_id   uuid NOT NULL,
  relation   text NOT NULL,                    -- 'values' | 'refines' | 'applies_to' | 'conflicts' | 'revises'
  basis_enc  bytea,                            -- 생성 근거
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_to   timestamptz
  -- 공통
);
CREATE INDEX graph_edges_from ON graph_edges(user_id, from_kind, from_id);
-- 철학 그래프(P1)의 저장소. MVP에서는 쓰기만 하고 시각화는 베타에서.
```

## Core DB — 크레딧

```sql
CREATE TABLE credit_products (
  id          text PRIMARY KEY,                -- 'starter_3', 'pack_10', 'pack_30', 'pack_100', 'autorefill_12'
  credits     int NOT NULL,
  price_krw   int NOT NULL,
  active      boolean NOT NULL DEFAULT true
);

CREATE TABLE credit_orders (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id),
  product_id     text NOT NULL REFERENCES credit_products(id),
  amount_krw     int NOT NULL,
  pg_provider    text NOT NULL,
  pg_payment_key text UNIQUE,                  -- PG 결제 키. 웹훅 멱등의 기준
  status         text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'paid', 'failed', 'canceled', 'refunded', 'partial_refunded')),
  paid_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE credit_transactions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id),
  kind            text NOT NULL CHECK (kind IN ('purchase', 'consume', 'refund', 'expire', 'adjust')),
  amount          int NOT NULL,                -- purchase/refund 양수, consume/expire 음수. CHECK로 kind별 부호 강제
  order_id        uuid REFERENCES credit_orders(id),
  session_id      uuid,                        -- consume의 근거 세션
  lot_id          uuid,                        -- FIFO 소진용: 어느 구매분(purchase 행)에서 차감했는가
  idempotency_key text UNIQUE NOT NULL,
  reason          text NOT NULL,
  expires_at      timestamptz,                 -- purchase 행에만: paid_at + 12개월
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sign_check CHECK (
    (kind IN ('purchase','refund') AND amount > 0) OR
    (kind IN ('consume','expire') AND amount < 0) OR
    (kind = 'adjust')
  )
);
CREATE INDEX credit_txn_user ON credit_transactions(user_id, created_at);
REVOKE UPDATE, DELETE ON credit_transactions FROM app_role;
-- 추가 전용 원장. 앱 DB 역할에서 UPDATE/DELETE 권한 자체를 제거한다.

CREATE TABLE credit_wallets (
  user_id    uuid PRIMARY KEY REFERENCES users(id),
  balance    int NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- 파생 캐시. 원장 INSERT와 같은 트랜잭션에서 갱신하고,
-- 일일 배치가 SUM(amount)와 대사해 불일치 시 알림.
```

## Core DB — 연동·감사·안전

```sql
CREATE TABLE integration_grants (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id),
  target_app text NOT NULL CHECK (target_app IN ('mentor', 'afo')),
  scopes     text[] NOT NULL,                  -- 'mentor:read_context' 등
  case_id    uuid REFERENCES decision_cases(id),  -- 케이스 단위 부여
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id    uuid,                            -- 사용자 또는 운영자
  actor_kind  text NOT NULL CHECK (actor_kind IN ('user', 'operator', 'system')),
  action      text NOT NULL,                   -- 'read_message', 'export', 'delete_memory', ...
  object_kind text NOT NULL,
  object_id   uuid,
  reason_enc  bytea,                           -- 운영자 열람 사유 (필수 입력)
  ip_hash     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
-- 내용은 기록하지 않는다. 무엇을·누가·언제 접근했는지만.
-- 보존 1년, 파티션 테이블(월 단위)로 운영.

CREATE TABLE safety_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id   uuid NOT NULL,
  risk_kind    text NOT NULL,                  -- 'self_harm' | 'violence' | 'medical' | 'legal' | 'financial_pro'
  risk_level   text NOT NULL CHECK (risk_level IN ('limit_mode', 'halt_and_refer')),
  action_taken text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
-- sensitivity_class='restricted'. 트리거 문장 원문은 저장하지 않는다(최소 필요 기록).
```

## Core DB — 커뮤니티 신원 매핑

```sql
CREATE TABLE community_member_map (
  user_id             uuid PRIMARY KEY REFERENCES users(id),
  community_member_id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  display_name_enc    bytea NOT NULL,          -- 익명 표시명
  created_at          timestamptz NOT NULL DEFAULT now()
);
-- Core DB에만 존재하는 일방향 매핑. Community DB에는 community_member_id만 넘어간다.
-- Community 모듈은 이 테이블에 SELECT 권한이 없고, 게시 요청 시 인증 계층이
-- community_member_id를 해석해 전달한다.
```

## Community DB (분리 인스턴스)

```sql
CREATE TABLE daily_questions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question      text NOT NULL,                 -- 공개 콘텐츠. 암호화 불필요
  question_type text NOT NULL,                 -- 질문 유형 라이브러리 키
  publish_date  date UNIQUE NOT NULL,          -- 하루 하나 제약
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE daily_answers (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id         uuid NOT NULL REFERENCES daily_questions(id),
  community_member_id uuid NOT NULL,           -- Core의 user_id와 직접 연결 불가
  body                text NOT NULL CHECK (char_length(body) <= 2000),
  display_name        text NOT NULL,           -- 게시 시점 복사 (표시명 변경이 과거 글에 소급되지 않음)
  status              text NOT NULL DEFAULT 'published'
                      CHECK (status IN ('published', 'reported', 'hidden', 'removed')),
  pii_check_version   text NOT NULL,           -- 게시 전 검사를 통과한 탐지 모델 버전
  vote_count          int NOT NULL DEFAULT 0,  -- 파생 캐시
  created_at          timestamptz NOT NULL DEFAULT now(),
  author_detached_at  timestamptz              -- 계정 삭제 시 연결 절단 시각
);
CREATE UNIQUE INDEX one_answer_per_member ON daily_answers(question_id, community_member_id);
CREATE INDEX answers_ranked ON daily_answers(question_id, status, vote_count DESC);

CREATE TABLE answer_votes (
  answer_id           uuid NOT NULL REFERENCES daily_answers(id),
  community_member_id uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (answer_id, community_member_id)  -- 답변당 1회
);

CREATE TABLE answer_reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  answer_id   uuid NOT NULL REFERENCES daily_answers(id),
  reporter_id uuid NOT NULL,                   -- community_member_id
  reason      text NOT NULL CHECK (reason IN ('pii', 'harassment', 'spam', 'self_harm', 'other')),
  detail      text,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE moderation_actions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  answer_id   uuid NOT NULL REFERENCES daily_answers(id),
  report_id   uuid REFERENCES answer_reports(id),
  operator_id uuid NOT NULL,                   -- Core 운영자 ID (감사는 Core audit_events에 이중 기록)
  action      text NOT NULL CHECK (action IN ('hide', 'remove', 'restore', 'dismiss')),
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
```

## 계정 삭제 시 데이터 처리 매트릭스

| 데이터 | 처리 |
|---|---|
| `users` | `deleted_at` 즉시, `purge_after`=+30일, 파기 배치가 행 삭제 |
| 결정·대화·기억·그래프 | 소프트 삭제 즉시 → 30일 후 물리 파기. `users` 삭제 한 번으로 FK CASCADE가 전부 정리한다 (0011) |
| `credit_transactions`, `credit_orders` | 전자상거래법 보존 대상. `legal_hold` 스키마로 이관 후 `user_id`를 비가역 `subject_key`로 치환. **이 두 테이블에는 일부러 CASCADE를 걸지 않는다** — 걸면 보존 이관을 건너뛰고 사라질 수 있다 |
| `audit_events` | 1년 보존 유지 (내용 없음) |
| Community `daily_answers` | 탈퇴 플로우에서 사용자 선택: 전체 삭제 또는 `author_detached_at` 기록 후 익명 유지. 매핑(`community_member_map`)은 무조건 파기 |
| S3 내보내기 | 생성 후 7일 수명주기로 이미 소멸 |

## 보존 배치 잡

| 잡 | 주기 | 대상 |
|---|---|---|
| `purge-expired` | 일 1회 | `retention_until` 경과 행 물리 삭제 (messages 우선) |
| `purge-candidates` | 일 1회 | 30일 경과한 `memory_items` status='candidate' |
| `purge-accounts` | 일 1회 | `purge_after` 경과 계정의 전체 파기 파이프라인 |
| `expire-credits` | 일 1회 | 12개월 경과 구매분 `expire` 행 기록, 30일·7일 전 사전 알림 |
| `reconcile-wallets` | 일 1회 | 지갑 캐시 vs 원장 합산 대사 |
| `review-reminders` | 일 1회 | `action_commitments.review_date` 도래 리마인드 발송 |
| `rank-refresh` | 5분 | Community 랭킹 캐시 갱신 |

## 스키마가 강제하는 불변식 요약

1. 비기억 세션의 대화 원문은 Core DB에 INSERT될 수 없다 (트리거 + 애플리케이션 이중 방어).
2. 크레딧 원장은 수정·삭제가 불가능하다 (권한 수준에서 제거).
3. 승인되지 않은 기억(`candidate`)은 임베딩·질문 생성 어디에도 쓰일 수 없다 (검색 함수가 `approved`만 통과).
4. Community DB에는 Core의 `user_id`가 존재하지 않는다 (일방향 매핑).
5. 하루에 오늘의 질문은 하나다 (`publish_date UNIQUE`).
6. 사용자는 답변당 한 번만 추천할 수 있다 (복합 PK).
7. 모든 도메인 행은 테넌트에 속하고 보존 기한을 가진다 (공통 컬럼).
