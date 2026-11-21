# 4차 — 총괄이 ethos에 전달하는 결함 (실측)

> **성격:** 질의가 아니라 **실측 결과의 전달**이다. society 7차 질의(Q7-1)가 "G1을 실상대와 확인한 적이 없다"며 재실행을 청했고, 총괄이 통합 환경에서 실제 ethos를 상대로 돌려 아래를 확인했다.
> **작성일:** 2026-08-11 · **대상:** `apps/core-api/src/a2a/a2a.service.ts` · `decisions/session.service.ts`
> **관련:** [society 7차 답변 Q7-1·Q7-2](https://github.com/hs9147/society-v26/blob/main/docs/work-order-answer-7.md)

---

## 확인된 것 — 재전송이 크레딧은 아끼면서 세션을 전진시킨다

같은 `message.messageId`로 두 번 보냈다(발화 동일, 사용자 답변 없음).

| 확인 | 결과 |
|---|---|
| 같은 `session_id` 반환 | ✅ |
| 크레딧 차감 | ✅ **1건 / -1** |
| **응답 질문** | ❌ **1·2회차가 다르다** |
| **`messages`** | ❌ **2건** |
| **`question_events`** | ❌ **2건** |
| **`fsm_state.totalAsked`** | ❌ **2** — 사용자가 한 번도 답하지 않았는데 |

```
1회차: "지금 이 결정과 관련해 급히 도움이 필요한 상황이 있나요?"
2회차: "여기서 말하는 이전은 직함인가요, 실제 의사결정 권한인가요?"
```

**첫 질문은 답을 받지 못한 채 버려졌다.**

## 원인

`A2aService.open()`이 재생 여부를 알 수 없다.

```ts
const started = await this.sessions.start(...);      // 재생이면 기존 session_id
const turn = await this.sessions.openingQuestion(started.session_id, ...);  // ← 무조건 부른다
```

`sessions.start`는 내부에서 `charge.replayed`로 `replayedStart()`에 갈라지지만 **반환 타입 `StartedSession`에 `replayed`가 없다.** 그래서 `open()`이 새 세션과 재생을 구분하지 못하고 `openingQuestion()`을 다시 부르며, 그것이 메시지를 쓰고 `fsm_state`를 전진시킨다.

## 이것은 `R-1`이 고친 결함의 남은 절반이다

`R-1` 때는 *"원장은 지켜지고 자원은 지켜지지 않는다"* — 재생이 **새 세션**을 만들었다. 지금은 세션은 하나인데 **그 안의 질문이 낭비된다.** `quick`은 5단계 상한이 있으므로(E-4 속도 제한 근거로 인용된 그 상한) **재전송 몇 번이면 사용자가 답하지 않은 채 세션이 소진된다.**

## 요구

| # | | 성격 |
|---|---|---|
| **A** | **재생일 때 `openingQuestion()`을 부르지 않고 이미 발행된 마지막 질문을 그대로 돌려준다.** `StartedSession`에 `replayed`를 노출하는 것이 자연스러운 형태로 보이나 **구현 방식은 ethos가 정한다** | **필수** |
| **B** | A2A 응답에 재생 표시를 싣는다 — `result.status.metadata.replayed` 또는 동등한 자리 | **권고** |

**A의 근거는 ethos 자신의 주석이다** — *"멱등의 뜻은 '두 번 청구하지 않는다'가 아니라 '두 번 불러도 같은 것이 나온다'다."* 같은 응답이 나와야 멱등이 완성된다.

**B가 있으면 society가 재생을 명시적으로 걸러 채널 중복 게시를 스스로 닫는다.** A만 해도 응답이 같아져 텍스트 동일성으로 판별할 수는 있으나, 그것은 우연에 기대는 판별이다.

**society S-7a는 A 뒤에 닫는다.**

## 실행 절차 (재현)

```
OIDC_ISSUER=<로컬 발급자> OIDC_AUDIENCE=chofam-family A2A_BASE_URL=<자기 주소> pnpm start
# 같은 messageId로 POST /a2a 두 번, 발화 동일
# 확인: messages·question_events 각 1건이어야 하고 fsm_state.totalAsked가 늘지 않아야 한다
```

사전 프로비저닝이 필요하다(계정 · `identity_links` · 개인 테넌트 · **만료 있는 크레딧 구매 로트**) — [IR-1 결과 F6](https://github.com/hs9147/chofam/blob/main/docs/ir1-rehearsal-result.md) 그대로다.
