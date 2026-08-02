-- Core DB: 애플리케이션 역할에 실제로 필요한 권한만 준다.
--
-- 지금까지 애플리케이션은 소유자 권한으로 붙었다. 그래서 원장 추가 전용(ADR-0002)과
-- 감사 불변(0007)이 테스트에서 `SET LOCAL ROLE`로만 확인되고 런타임에는 강제되지 않았다.
-- 이 마이그레이션 이후 앱은 ethos_app으로 붙고, 그 순간부터 불변식이 진짜가 된다.
--
-- 마이그레이션과 배치는 계속 소유자 권한으로 돈다 — 스키마 변경과 법정 보존 이관 후의
-- 원장 삭제는 앱이 해서는 안 되는 일이기 때문이다.

ALTER ROLE ethos_app LOGIN;

GRANT USAGE ON SCHEMA public TO ethos_app;

-- 기본은 전체 CRUD. 예외는 아래에서 회수한다.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ethos_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ethos_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ethos_app;

-- 추가 전용 테이블. 쓴 것은 고칠 수도 지울 수도 없다.
REVOKE UPDATE, DELETE, TRUNCATE ON credit_transactions FROM ethos_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_events FROM ethos_app;

-- 기준 데이터. 가격을 앱이 바꿀 수 없어야 한다.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON credit_products FROM ethos_app;

-- 마이그레이션 이력은 앱의 관심사가 아니다.
REVOKE ALL ON schema_migrations FROM ethos_app;

-- 법정 보존 스키마는 배치(소유자)만 쓴다. 앱은 존재 자체를 몰라도 된다.
REVOKE ALL ON SCHEMA legal_hold FROM ethos_app;
REVOKE ALL ON ALL TABLES IN SCHEMA legal_hold FROM ethos_app;

-- 앞으로 추가될 테이블에도 같은 기본값이 적용되게 한다.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ethos_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO ethos_app;
