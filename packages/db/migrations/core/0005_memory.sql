-- Core DB: 역할·원칙·기억·임베딩·철학 그래프
-- 설계 근거: docs/ethos-data-model.md "가치·원칙·기억·그래프", ADR-0005 (pgvector)

CREATE TABLE role_profiles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  label_enc   bytea NOT NULL,
  active_from date,
  active_to   date,
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);

CREATE TABLE principles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  text_enc    bytea NOT NULL,
  version     int NOT NULL DEFAULT 1,
  supersedes  uuid REFERENCES principles(id),
  scope       text NOT NULL DEFAULT 'all',
  status      memory_status NOT NULL DEFAULT 'candidate',
  approved_at timestamptz,
  expires_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);

CREATE TABLE memory_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id),
  kind           text NOT NULL CHECK (kind IN ('profile', 'value', 'principle', 'episode', 'inference')),
  ref_id         uuid,
  summary_enc    bytea NOT NULL,
  source         text NOT NULL CHECK (source IN ('user_input', 'conversation', 'inference')),
  source_session uuid REFERENCES conversation_sessions(id) ON DELETE SET NULL,
  confidence     numeric(3,2),
  status         memory_status NOT NULL DEFAULT 'candidate',
  scope          text NOT NULL DEFAULT 'all',
  approved_at    timestamptz,
  used_count     int NOT NULL DEFAULT 0,
  last_used_at   timestamptz,
  retention_until timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE INDEX memory_lookup ON memory_items(user_id, status, kind) WHERE deleted_at IS NULL;

-- 승인된 요약문만 임베딩한다. 원문 대화는 넣지 않는다.
CREATE TABLE memory_embeddings (
  memory_id uuid PRIMARY KEY REFERENCES memory_items(id) ON DELETE CASCADE,
  embedding vector(1024) NOT NULL,
  model_id  text NOT NULL
);
CREATE INDEX memory_embeddings_idx ON memory_embeddings USING hnsw (embedding vector_cosine_ops);

-- 기억 검색의 유일한 통로. 사용자·승인 상태 필터를 함수가 강제한다 (ADR-0005).
-- 애플리케이션은 memory_embeddings를 직접 조회하지 않는다.
CREATE FUNCTION search_memories(p_user uuid, p_query vector(1024), p_limit int DEFAULT 5)
RETURNS TABLE (memory_id uuid, summary_enc bytea, kind text, distance float4)
LANGUAGE sql SECURITY DEFINER STABLE AS $$
  SELECT m.id, m.summary_enc, m.kind, (e.embedding <=> p_query)::float4
  FROM memory_items m
  JOIN memory_embeddings e ON e.memory_id = m.id
  WHERE m.user_id = p_user
    AND m.status = 'approved'
    AND m.deleted_at IS NULL
  ORDER BY e.embedding <=> p_query
  LIMIT p_limit;
$$;

CREATE TABLE graph_edges (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id),
  from_kind  text NOT NULL,
  from_id    uuid NOT NULL,
  to_kind    text NOT NULL,
  to_id      uuid NOT NULL,
  relation   text NOT NULL CHECK (relation IN ('values', 'refines', 'applies_to', 'conflicts', 'revises')),
  basis_enc  bytea,
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_to   timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX graph_edges_from ON graph_edges(user_id, from_kind, from_id);
