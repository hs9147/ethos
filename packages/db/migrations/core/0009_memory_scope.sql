-- Core DB: 기억 검색에 적용 범위 필터를 추가한다.
--
-- 배경: 사용자는 원칙을 저장할 때 적용 범위를 고른다 ("항상 참고" / "가족기업 결정에서만" /
-- "이번에만"). 범위를 검색 뒤에 걸러내면 LIMIT 때문에 관련 기억이 잘려 나가므로,
-- 필터를 함수 안으로 넣는다.

-- 원칙처럼 기억에도 유효기간을 둘 수 있어야 한다. 함수가 참조하므로 먼저 추가한다.
ALTER TABLE memory_items ADD COLUMN IF NOT EXISTS expires_at timestamptz;

-- 0005의 함수를 대체한다. 인자가 달라져 오버로드가 생기므로 먼저 지운다.
DROP FUNCTION IF EXISTS search_memories(uuid, vector, int);

CREATE FUNCTION search_memories(
  p_user   uuid,
  p_query  vector(1024),
  p_scopes text[] DEFAULT ARRAY['all'],
  p_limit  int DEFAULT 5
)
RETURNS TABLE (memory_id uuid, summary_enc bytea, kind text, scope text, distance float4)
LANGUAGE sql SECURITY DEFINER STABLE AS $$
  SELECT m.id, m.summary_enc, m.kind, m.scope, (e.embedding <=> p_query)::float4
  FROM memory_items m
  JOIN memory_embeddings e ON e.memory_id = m.id
  WHERE m.user_id = p_user
    AND m.status = 'approved'
    AND m.deleted_at IS NULL
    AND (m.expires_at IS NULL OR m.expires_at > now())
    AND m.scope = ANY (p_scopes)
  ORDER BY e.embedding <=> p_query
  LIMIT p_limit;
$$;
