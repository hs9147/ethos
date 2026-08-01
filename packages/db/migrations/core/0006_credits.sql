-- Core DB: 크레딧 상품·주문·원장·지갑
-- 설계 근거: docs/ethos-data-model.md "크레딧", ADR-0002 (구매 전용 + 추가 전용 원장)

CREATE TABLE credit_products (
  id        text PRIMARY KEY,
  credits   int NOT NULL CHECK (credits > 0),
  price_krw int NOT NULL CHECK (price_krw > 0),
  active    boolean NOT NULL DEFAULT true
);

INSERT INTO credit_products (id, credits, price_krw) VALUES
  ('starter_3',  3,   3900),
  ('pack_10',    10,  9900),
  ('pack_30',    30,  24900),
  ('pack_100',   100, 69000);

CREATE TABLE credit_orders (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id),
  product_id     text NOT NULL REFERENCES credit_products(id),
  amount_krw     int NOT NULL,
  pg_provider    text NOT NULL,
  pg_payment_key text UNIQUE,
  status         text NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending', 'paid', 'failed', 'canceled', 'refunded', 'partial_refunded')),
  paid_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX credit_orders_user ON credit_orders(user_id, created_at DESC);

-- 추가 전용 원장. 잔액은 여기서 파생된다.
CREATE TABLE credit_transactions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id),
  kind            text NOT NULL CHECK (kind IN ('purchase', 'consume', 'refund', 'expire', 'adjust')),
  amount          int NOT NULL,
  order_id        uuid REFERENCES credit_orders(id),
  session_id      uuid,
  lot_id          uuid REFERENCES credit_transactions(id),
  idempotency_key text UNIQUE NOT NULL,
  reason          text NOT NULL,
  expires_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sign_check CHECK (
    (kind IN ('purchase', 'refund') AND amount > 0) OR
    (kind IN ('consume', 'expire')  AND amount < 0) OR
    (kind = 'adjust')
  ),
  -- purchase 행만 만료 대상(lot)이 된다.
  CONSTRAINT expiry_only_on_purchase CHECK (expires_at IS NULL OR kind = 'purchase')
);
CREATE INDEX credit_txn_user ON credit_transactions(user_id, created_at);
-- FIFO 소진 시 남은 lot을 찾는 질의용
CREATE INDEX credit_txn_lots ON credit_transactions(user_id, expires_at) WHERE kind = 'purchase';
CREATE INDEX credit_txn_by_lot ON credit_transactions(lot_id) WHERE lot_id IS NOT NULL;

-- ADR-0002: 원장은 수정·삭제가 불가능하다. 권한 수준에서 제거한다.
REVOKE UPDATE, DELETE, TRUNCATE ON credit_transactions FROM PUBLIC;
GRANT SELECT, INSERT ON credit_transactions TO ethos_app;

-- 원장에서 파생된 캐시. 일일 배치가 원장 합산과 대사한다.
CREATE TABLE credit_wallets (
  user_id    uuid PRIMARY KEY REFERENCES users(id),
  balance    int NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 대사 배치가 사용하는 원장 합산 뷰
CREATE VIEW credit_ledger_balances AS
  SELECT user_id, COALESCE(SUM(amount), 0)::int AS balance
  FROM credit_transactions
  GROUP BY user_id;
