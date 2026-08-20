-- 세션의 차감 원장이 어디인가 (IR-9 ①).
--
-- 주관자가 경계를 그었다 — **에이전트로 불린 몫만 society 원장으로 가고, 자체 앱
-- 크레딧은 여기 남는다.** 그래서 같은 표에 두 원장을 쓰는 세션이 섞인다.
--
-- **이 열이 없으면 환원이 엉뚱한 원장으로 간다.** 차감은 요청이 어느 경로로
-- 들어왔는지 알지만, 환원은 나중에 배치나 안전 게이트가 부른다 — 그때는 경로가
-- 남아 있지 않다. 세션에 적어 두는 것이 그 사실을 지키는 유일한 자리다.
--
-- 기존 행은 전부 자체 앱 경로였다. `DEFAULT 'local'`이 그 사실 그대로다.

ALTER TABLE conversation_sessions
  ADD COLUMN payer text NOT NULL DEFAULT 'local'
    CONSTRAINT conversation_sessions_payer CHECK (payer IN ('local', 'society'));

COMMENT ON COLUMN conversation_sessions.payer IS
  'local = 자체 앱 크레딧, society = society 원장 (IR-9 ①). 환원이 이 값을 따라간다.';
