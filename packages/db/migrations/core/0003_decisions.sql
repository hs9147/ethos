-- Core DB: 결정 도메인
-- 설계 근거: docs/ethos-data-model.md "결정 도메인"

CREATE TABLE decision_cases (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  sensitivity_class sensitivity_class NOT NULL DEFAULT 'sensitive',
  retention_until   timestamptz,
  provenance        text NOT NULL DEFAULT 'user_input',
  created_by        uuid NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  title_enc         bytea NOT NULL,
  statement_enc     bytea,
  decider_enc       bytea,
  deadline          date,
  status            decision_status NOT NULL DEFAULT 'framing',
  retention_mode    retention_mode NOT NULL DEFAULT 'standard'
);
CREATE INDEX decision_cases_tenant ON decision_cases(tenant_id, status) WHERE deleted_at IS NULL;

CREATE TABLE options (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id       uuid NOT NULL REFERENCES decision_cases(id) ON DELETE CASCADE,
  label_enc     bytea NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('action', 'no_action', 'partial', 'defer')),
  reversibility text CHECK (reversibility IN ('reversible', 'costly', 'irreversible')),
  sort_order    int NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz
);

CREATE TABLE assumptions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id     uuid NOT NULL REFERENCES decision_cases(id) ON DELETE CASCADE,
  text_enc    bytea NOT NULL,
  status      text NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified', 'verified', 'refuted')),
  confidence  smallint CHECK (confidence BETWEEN 0 AND 100),
  verified_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);

CREATE TABLE evidence (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id    uuid NOT NULL REFERENCES decision_cases(id) ON DELETE CASCADE,
  text_enc   bytea NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('fact', 'interpretation', 'opinion')),
  source_enc bytea,
  checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE stakeholders (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id    uuid NOT NULL REFERENCES decision_cases(id) ON DELETE CASCADE,
  label_enc  bytea NOT NULL,
  impact     smallint CHECK (impact BETWEEN 1 AND 5),
  voice      smallint CHECK (voice BETWEEN 1 AND 5),
  visibility text NOT NULL DEFAULT 'private',
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

-- 회고는 결과가 아니라 이 불변 기록과 비교한다 (결과편향 방지).
CREATE TABLE decision_snapshots (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id     uuid NOT NULL REFERENCES decision_cases(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('checkpoint', 'card', 'commit')),
  payload_enc bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE action_commitments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id     uuid NOT NULL REFERENCES decision_cases(id) ON DELETE CASCADE,
  action_enc  bytea NOT NULL,
  owner_enc   bytea,
  due_date    date,
  review_date date NOT NULL,
  reminded_at timestamptz[] NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE INDEX action_review_due ON action_commitments(review_date) WHERE deleted_at IS NULL;

CREATE TABLE outcome_reviews (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id        uuid NOT NULL REFERENCES decision_cases(id) ON DELETE CASCADE,
  snapshot_id    uuid NOT NULL REFERENCES decision_snapshots(id),
  kind           text NOT NULL DEFAULT 'light' CHECK (kind IN ('light', 'deep')),
  went_well_enc  bytea,
  differed_enc   bytea,
  next_check_enc bytea,
  detail_enc     bytea,
  reviewed_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
