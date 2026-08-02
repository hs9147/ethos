-- Core DB: 운영자 권한
-- 설계 근거: docs/ethos-architecture.md "인증·인가·보안"
--   RBAC(사용자·조직 관리자·운영자). 운영자도 Message 원문을 기본 열람할 수 없고,
--   열람 시 사유 입력과 AuditEvent가 필수다.
--
-- 운영자를 users의 컬럼이 아니라 별도 테이블로 두는 이유: 권한 부여·회수가
-- 계정 수정이 아니라 명시적인 행 추가·삭제여야 감사에서 눈에 띄기 때문이다.

CREATE TABLE operators (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('moderator', 'admin')),
  granted_by uuid REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE INDEX operators_active ON operators(user_id) WHERE revoked_at IS NULL;
