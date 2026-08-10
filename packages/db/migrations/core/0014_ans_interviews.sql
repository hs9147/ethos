-- Core DB: ANS 공인 인터뷰 기록 (docs/ans-review-role.md).
--
-- ethos가 맡은 것은 **묻는 일**이다. 판단은 주관자가 한다. 그래서 이 스키마에는
-- **합격·불합격을 담을 자리가 없다** — 컬럼이 없으면 애플리케이션 버그로도 판정이
-- 실릴 수 없다(B1). ADR-0005가 승인되지 않은 기억을 함수로 막은 것과 같은 방식이다.
--
-- **물은 것만 남는다.** 질문 행이 곧 검증 범위이고 그대로 `resolve`에 실리므로
-- (ANS 설계 §12.4 G1), 묻지 않은 항목은 행을 만들지 않는다. 빈 답변으로 채우면
-- **묻지 않은 것을 물었다는 거짓**이 공개 범위에 남는다.
--
-- 내용을 암호화하지 않는다. 다른 항목과 달리 이건 개인 데이터가 아니라 운영 기록이고,
-- **검증 범위가 공개되는 것이 설계다.** 공개를 전제한 것을 암호화하면 열람 경로만
-- 늘고 지키는 것이 없다.

CREATE TABLE ans_interviews (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_name  text NOT NULL,
  -- 인터뷰를 진행한 운영자. 이해충돌 판단의 재료가 된다.
  interviewer uuid NOT NULL REFERENCES users(id),
  started_at  timestamptz NOT NULL DEFAULT now(),
  closed_at   timestamptz,
  -- 자기 인터뷰 금지 (B3). 애플리케이션이 아니라 여기서 막는다 —
  -- 최초 공인 6종에 ethos 자신이 들어 있어 실수가 일어날 수 있는 자리다.
  CONSTRAINT ans_interviews_no_self CHECK (agent_name <> 'ethos.decision.v1')
);
CREATE INDEX ans_interviews_agent ON ans_interviews(agent_name, started_at DESC);

CREATE TABLE ans_interview_answers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  interview_id uuid NOT NULL REFERENCES ans_interviews(id) ON DELETE CASCADE,
  -- 공인이 보는 다섯 가지. 자동 검사로 드러나지 않는 것들이다.
  code         text NOT NULL CHECK (code IN ('C1', 'C2', 'C3', 'C4', 'C5')),
  question     text NOT NULL,
  answer       text NOT NULL,
  asked_at     timestamptz NOT NULL DEFAULT now(),
  -- 같은 항목을 두 번 기록하지 않는다. 고칠 때는 덮어쓴다.
  UNIQUE (interview_id, code)
);
