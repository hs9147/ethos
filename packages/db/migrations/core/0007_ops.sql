-- Core DB: 연동 권한·감사·안전 이벤트
-- 설계 근거: docs/ethos-data-model.md "연동·감사·안전"

CREATE TABLE integration_grants (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id),
  target_app text NOT NULL CHECK (target_app IN ('mentor', 'afo')),
  scopes     text[] NOT NULL,
  case_id    uuid REFERENCES decision_cases(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX integration_grants_lookup ON integration_grants(user_id, target_app, case_id)
  WHERE revoked_at IS NULL;

-- 내용은 기록하지 않는다. 무엇을·누가·언제 접근했는지만.
CREATE TABLE audit_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id    uuid,
  actor_kind  text NOT NULL CHECK (actor_kind IN ('user', 'operator', 'system')),
  action      text NOT NULL,
  object_kind text NOT NULL,
  object_id   uuid,
  reason_enc  bytea,
  ip_hash     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_object ON audit_events(object_kind, object_id, created_at DESC);
REVOKE UPDATE, DELETE ON audit_events FROM PUBLIC;
GRANT SELECT, INSERT ON audit_events TO ethos_app;

-- 트리거 문장 원문은 저장하지 않는다 (최소 필요 기록).
CREATE TABLE safety_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id   uuid NOT NULL REFERENCES conversation_sessions(id) ON DELETE CASCADE,
  risk_kind    text NOT NULL CHECK (risk_kind IN ('self_harm', 'violence', 'medical', 'legal', 'financial_pro')),
  risk_level   text NOT NULL CHECK (risk_level IN ('limit_mode', 'halt_and_refer')),
  action_taken text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX safety_events_session ON safety_events(session_id);
