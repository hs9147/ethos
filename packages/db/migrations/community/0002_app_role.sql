-- Community DB: 애플리케이션 역할.
--
-- Core와 같은 이름을 쓰지만 다른 인스턴스의 다른 역할이다 (ADR-0003).
-- 커뮤니티 쪽 앱 연결이 Core 테이블에 닿을 수 없다는 사실은 인스턴스 분리가 보장한다.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ethos_app') THEN
    CREATE ROLE ethos_app LOGIN;
  ELSE
    ALTER ROLE ethos_app LOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO ethos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ethos_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ethos_app;

-- 오늘의 질문은 운영이 발행한다. 앱이 마음대로 만들거나 지울 수 없다.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON daily_questions FROM ethos_app;

REVOKE ALL ON schema_migrations FROM ethos_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ethos_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO ethos_app;
