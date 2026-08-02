-- Core DB: 확장과 공통 타입
-- 설계 근거: docs/ethos-data-model.md "공통 타입"

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TYPE sensitivity_class AS ENUM ('normal', 'sensitive', 'restricted');
CREATE TYPE tenant_kind AS ENUM ('personal', 'family', 'business');
CREATE TYPE memory_status AS ENUM ('candidate', 'approved', 'rejected', 'expired', 'deleted');
CREATE TYPE decision_status AS ENUM ('framing', 'exploring', 'deciding', 'committed', 'reviewed', 'archived');
CREATE TYPE session_mode AS ENUM ('quick', 'deep', 'family');
CREATE TYPE retention_mode AS ENUM ('standard', 'ephemeral');

-- 애플리케이션이 사용하는 DB 역할. 원장 권한 회수(0006)의 대상이다.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ethos_app') THEN
    CREATE ROLE ethos_app;
  END IF;
END
$$;
