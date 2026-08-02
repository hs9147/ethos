-- Core DB: 계정·테넌트·동의·커뮤니티 신원 매핑
-- 설계 근거: docs/ethos-data-model.md "계정·동의·테넌트", "커뮤니티 신원 매핑"

CREATE TABLE users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_hash      text UNIQUE NOT NULL,
  email_enc       bytea NOT NULL,
  locale          text NOT NULL DEFAULT 'ko-KR',
  timezone        text NOT NULL DEFAULT 'Asia/Seoul',
  age_verified_at timestamptz,
  auth_provider   text NOT NULL,
  mfa_enabled     boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  purge_after     timestamptz
);

CREATE TABLE tenants (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       tenant_kind NOT NULL,
  name_enc   bytea,
  kms_key_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE tenant_members (
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  role       text NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  joined_at  timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  PRIMARY KEY (tenant_id, user_id)
);

CREATE TABLE consents (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id),
  purpose    text NOT NULL CHECK (purpose IN ('service', 'long_term_memory', 'model_improvement')),
  data_scope text[] NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  version    text NOT NULL
);
CREATE UNIQUE INDEX consents_active ON consents(user_id, purpose) WHERE revoked_at IS NULL;

-- Core DB에만 존재하는 일방향 매핑. Community DB에는 community_member_id만 넘어간다.
CREATE TABLE community_member_map (
  user_id             uuid PRIMARY KEY REFERENCES users(id),
  community_member_id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  display_name_enc    bytea NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);
