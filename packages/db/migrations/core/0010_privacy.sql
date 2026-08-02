-- Core DB: 내보내기와 법정 보존 분리
-- 설계 근거: docs/ethos-data-model.md "계정 삭제 시 데이터 처리 매트릭스"

-- 내보내기는 비동기다. 요청·상태·만료를 남겨 사용자가 진행 상황을 볼 수 있게 한다.
CREATE TABLE data_exports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status       text NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'ready', 'failed', 'expired')),
  payload_enc  bytea,
  byte_size    int,
  error        text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  ready_at     timestamptz,
  -- 내보내기 파일은 오래 남기지 않는다. 생성 후 7일.
  expires_at   timestamptz NOT NULL DEFAULT (now() + interval '7 days')
);
CREATE INDEX data_exports_user ON data_exports(user_id, requested_at DESC);
CREATE INDEX data_exports_expiry ON data_exports(expires_at) WHERE status = 'ready';

-- 전자상거래법 보존 대상은 운영 데이터와 격리한다.
-- 사용자가 탈퇴해도 결제 기록은 남아야 하지만, 그 기록이 살아 있는 계정을
-- 가리켜서는 안 된다. 그래서 별도 스키마로 옮기고 식별자를 대체 키로 바꾼다.
CREATE SCHEMA IF NOT EXISTS legal_hold;

CREATE TABLE legal_hold.credit_orders (
  id            uuid PRIMARY KEY,
  subject_key   text NOT NULL,          -- user_id 대신 쓰는 비가역 대체 키
  product_id    text NOT NULL,
  amount_krw    int NOT NULL,
  pg_provider   text NOT NULL,
  status        text NOT NULL,
  paid_at       timestamptz,
  created_at    timestamptz NOT NULL,
  archived_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX legal_orders_subject ON legal_hold.credit_orders(subject_key);

CREATE TABLE legal_hold.credit_transactions (
  id          uuid PRIMARY KEY,
  subject_key text NOT NULL,
  kind        text NOT NULL,
  amount      int NOT NULL,
  order_id    uuid,
  reason      text NOT NULL,
  created_at  timestamptz NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX legal_txn_subject ON legal_hold.credit_transactions(subject_key);

-- 원장의 성질은 보존 스키마에서도 유지된다.
REVOKE UPDATE, DELETE ON legal_hold.credit_transactions FROM PUBLIC;
GRANT SELECT, INSERT ON legal_hold.credit_orders, legal_hold.credit_transactions TO ethos_app;
