-- Core DB: 서버 세션
-- 설계 근거: docs/ethos-api-spec.md "공통 규약 > 인증"
--   OIDC 로그인 후 서버 세션 + HttpOnly 쿠키. 민감 작업은 재인증을 요구한다.
--
-- 토큰 원문은 저장하지 않는다. 해시만 보관해 DB가 유출돼도 세션을 탈취할 수 없다.

CREATE TABLE auth_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   text UNIQUE NOT NULL,
  issued_at    timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  -- 재인증 시각. 내보내기·삭제·결제는 이 시각이 최근이어야 통과한다.
  reauth_at    timestamptz,
  revoked_at   timestamptz,
  ip_hash      text,
  user_agent_hash text
);
CREATE INDEX auth_sessions_user ON auth_sessions(user_id) WHERE revoked_at IS NULL;
CREATE INDEX auth_sessions_expiry ON auth_sessions(expires_at) WHERE revoked_at IS NULL;

-- 외부 신원 공급자와 사용자 계정의 연결.
-- 같은 사람이 여러 공급자로 로그인할 수 있으므로 users와 분리한다.
CREATE TABLE identity_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider    text NOT NULL,
  subject     text NOT NULL,
  linked_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, subject)
);
CREATE INDEX identity_links_user ON identity_links(user_id);
