/**
 * 화면 어휘 (E-12).
 *
 * **매핑 정본은 [용어 구분 §3.1](https://cho-fam.web.app/ans/vocabulary)이고 여기는 그
 * 구현이다.** 낱말을 여기서 짓지 않는다 — 새 화면 이름이 필요하면 정본을 먼저
 * 고친다(`V-3`).
 *
 * **계약값(`StageId`)은 개명하지 않는다**(`V-1`). `conversation_sessions.fsm_state`와
 * `question_events.stage`가 그 값을 들고 있어서, 개명하면 브랜딩 변경이 FSM·DB·시험
 * 변경이 된다. 여기서 하는 일은 **계약값이 화면에 그대로 나가지 않게 하는 것**이다(`V-2`).
 *
 * **일대일이 아니다.** `options`·`premortem`·`reversibility`·`commit` 넷이 `修身`
 * 하나로 묶인다 — `V-2`가 요구하는 것은 대응이 아니다.
 */

/** 단계 → 화면 이름. 정본에 없는 단계는 여기에도 없다. */
const BY_STAGE: Record<string, string> = {
  framing: '誠意',
  fact_separation: '格物',
  values: '誠意',
  stakeholders: '齊家',
  options: '修身',
  assumption_check: '致知',
  premortem: '修身',
  reversibility: '修身',
  commit: '修身',
};

/**
 * 유형 → 화면 이름. **유형이 단계를 이긴다.**
 *
 * 감정 점검은 **어느 단계에 있든 `正心`으로 묶인다**(E-12). 계약상 새 단계를 만들지
 * 않기로 했으므로, 화면에서 묶어 주는 자리가 여기다.
 */
const BY_TYPE: Record<string, string> = {
  emotion: '正心',
};

/**
 * 이 질문을 화면에서 뭐라고 부르는가. **모르면 아무것도 부르지 않는다.**
 *
 * 없는 경우가 둘이다.
 *
 * - `safety_check` — **설계된 부재다.** 안전 선별은 모든 절차에 앞서는 관문이지
 *   여덟 중 하나가 아니다. 이름을 붙이면 한 칸으로 보인다.
 * - `coherence` — **정본에 아직 없다.** 지어내지 않고 비워 둔다.
 */
export function screenName(stage?: string, questionType?: string): string | null {
  if (questionType && BY_TYPE[questionType]) return BY_TYPE[questionType];
  if (stage && BY_STAGE[stage]) return BY_STAGE[stage];
  return null;
}
