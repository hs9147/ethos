-- Core DB: 대화 세션·메시지·질문 이벤트
-- 설계 근거: docs/ethos-data-model.md "대화", ADR-0006 (비기억 모드는 별도 저장 경로)

CREATE TABLE conversation_sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id        uuid REFERENCES decision_cases(id) ON DELETE CASCADE,
  tenant_id      uuid NOT NULL REFERENCES tenants(id),
  user_id        uuid NOT NULL REFERENCES users(id),
  mode           session_mode NOT NULL,
  retention_mode retention_mode NOT NULL,
  model_route    jsonb NOT NULL DEFAULT '{}',
  fsm_state      text NOT NULL,
  credit_txn_id  uuid,
  started_at     timestamptz NOT NULL DEFAULT now(),
  ended_at       timestamptz,
  end_reason     text CHECK (end_reason IN ('completed', 'abandoned', 'safety_halt'))
);
CREATE INDEX sessions_user ON conversation_sessions(user_id, started_at DESC);

CREATE TABLE messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id      uuid NOT NULL REFERENCES conversation_sessions(id) ON DELETE CASCADE,
  sender          text NOT NULL CHECK (sender IN ('user', 'ethos', 'system')),
  content_enc     bytea NOT NULL,
  seq             int NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  retention_until timestamptz NOT NULL DEFAULT (now() + interval '90 days')
);
CREATE UNIQUE INDEX messages_seq ON messages(session_id, seq);
CREATE INDEX messages_retention ON messages(retention_until);

-- ADR-0006 이중 방어: 비기억 세션의 원문은 이 테이블에 INSERT될 수 없다.
-- 애플리케이션 버그가 있어도 DB가 거부한다.
CREATE FUNCTION reject_ephemeral_message() RETURNS trigger AS $$
BEGIN
  IF (SELECT retention_mode FROM conversation_sessions WHERE id = NEW.session_id) = 'ephemeral' THEN
    RAISE EXCEPTION 'ephemeral session messages must not be persisted (session %)', NEW.session_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER messages_reject_ephemeral
  BEFORE INSERT ON messages
  FOR EACH ROW EXECUTE FUNCTION reject_ephemeral_message();

-- 설명 패널과 질문 품질 KPI의 원천. 질문 텍스트는 messages에 있고 여기는 메타데이터만.
CREATE TABLE question_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id    uuid NOT NULL REFERENCES conversation_sessions(id) ON DELETE CASCADE,
  stage         text NOT NULL,
  question_type text NOT NULL,
  reason_enc    bytea NOT NULL,
  memory_used   uuid[] NOT NULL DEFAULT '{}',
  policy_rule   text NOT NULL,
  model_id      text NOT NULL,
  confidence    numeric(3,2),
  answered      boolean,
  skipped       boolean NOT NULL DEFAULT false,
  usefulness    smallint CHECK (usefulness BETWEEN 1 AND 5),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX question_events_session ON question_events(session_id, created_at);
