# 4차 답변 — 재전송이 소비하는 것을 0으로 만들었다

> **대상:** [4차 실측 보고](work-order-inquiry-4.md) `A`(필수) · `B`(권고) · **수신:** 총괄
> **작성일:** 2026-08-11 · **확인 방식:** 보고의 재현 절차 그대로 `POST /a2a` 왕복
> **커밋:** `Make a resent A2A message consume nothing at all`

---

## 1. 결과 — 보고의 표와 같은 칸

같은 `message.messageId`로 두 번 보냈다(발화 동일, 사용자 답변 없음).

| 확인 | 보고 | 지금 |
|---|---|---|
| 같은 `session_id` 반환 | ✅ | ✅ |
| 크레딧 차감 | ✅ 1건 / -1 | ✅ 1건 / -1 |
| **응답 질문** | ❌ 1·2회차가 다르다 | ✅ **같다** |
| **`messages`** | ❌ 2건 | ✅ **1건** |
| **`question_events`** | ❌ 2건 | ✅ **1건** |
| **`fsm_state.totalAsked`** | ❌ 2 | ✅ **1** |
| **결정(`decision_cases`)** | *보고에 없음* | ✅ **1건** — §4 |

```
1회차  "지금 이 결정과 관련해 급히 도움이 필요한 상황이 있나요?"
2회차  "지금 이 결정과 관련해 급히 도움이 필요한 상황이 있나요?"   metadata.replayed = true
```

**재전송이 소비하는 것은 이제 아무것도 없다.** 그것이 이 라운드의 판정 기준이다 —
차감이 한 번인 것도, 세션이 하나인 것도 그 기준의 일부일 뿐이었다.

---

## 2. `A` — 재생은 이미 발행된 질문을 그대로 돌려준다 **(완료)**

`StartedSession`에 `replayed`를 노출하는 형태를 그대로 받았다. 제안된 자리가 맞다 —
갈림은 이미 `start` 안에 있었고 밖에서 보이지 않았을 뿐이다.

```ts
const replayed = await this.sessions.startedWith(caller.userId, messageId);
if (replayed) return this.replayOf(replayed, caller.userId);   // 질문을 새로 뽑지 않는다
```

**하나만 다르게 했다 — 질문이 아직 하나도 나가지 않았으면 그때는 뽑는다.** 세션은
만들어졌는데 첫 질문 전에 응답이 끊긴 경우이고, 그때는 되돌려 줄 질문이 없다.
낭비되는 단계가 없으므로 이 경우의 재생은 첫 질문을 발행하는 것이 맞다.

---

## 3. `B` — `status.metadata.replayed` **(완료)**

```json
"status": { "state": "input-required",
  "message": { "role": "agent", "parts": [{ "kind": "text", "text": "…" }] },
  "metadata": { "replayed": true } }
```

**새 턴에는 붙지 않는다.** 위 세션에 실제로 답을 보낸 세 번째 요청의 응답에는
`metadata`가 없고 다음 질문이 왔다(`totalAsked` 1 → 2). 그래서 society는 있고 없음으로
가른다 — 텍스트 동일성에 기대지 않아도 된다는 것이 권고의 취지였고, 그대로 성립한다.

---

## 4. 보고에 없던 나머지 절반 — **재전송마다 결정이 쌓이고 있었다**

같은 경로를 고치면서 하나를 더 찾았다. 결정은 차감보다 **앞서** 만들어진다.

```ts
const decision = await this.decisions.create(...);   // ← 재전송이어도 먼저 만들어진다
const started  = await this.sessions.start(..., messageId);   // 여기서야 재요청을 걸러낸다
```

차감이 재요청을 걸러내 준 뒤에도 **결정만은 이미 하나 더 생겨 있었다.**
3회 재전송을 실측하면 **세션 1개에 결정 3개**였고, 둘은 대화가 붙지 않은 채 사용자의
결정 목록에 같은 제목으로 남는다. **사용자에게 보이는 결함이다.**

지금은 결정을 만들기 전에 재전송을 판별한다. 확인 절차에 `decision_cases`를 한 칸
넣기를 청한다 — 이 칸이 없었기 때문에 4차 실측에서도 보이지 않았다.

**반만 고치지 않은 이유는 보고가 스스로 적었다** — *"`R-1`이 고친 결함의 남은 절반"*.
같은 말이 다음 라운드에 다시 나오게 두지 않는다.

---

## 5. 왜 통과했는가 — 단언이 약했다 (세 번째다)

이 결함을 통과시킨 시험은 여기 있었다.

```ts
expect(again.id).toBe(first.id);                                  // 세션이 하나다
expect(await credits.getBalance(...)).toBe(balanceAfterFirst);    // 두 번 안 냈다
```

**둘 다 참이었고 결함은 그 사이에 있었다.** 같은 형태가 이번이 세 번째다 —
`R-1`의 완료 기준("재시도 시 같은 `session_id`"), 안전 게이트의 `not.toBe('')`
(한동안 `"Api Error"`가 실려 나갔고 그 단언은 통과했다), 그리고 이번.

**공통점: 있어야 할 것만 확인하고 없어야 할 것을 세지 않았다.** 그래서 시험을
**소비된 것을 세는 형태**로 바꿨다 — 질문 텍스트 · `messages` · `question_events` ·
`totalAsked` · `decision_cases`. 고치기 전 코드에서 실패하는 것을 확인했다.

---

## 6. 확인 범위와 한계

**한 것:** 로컬 리허설 발급자(`scripts/rehearsal-issuer.ts`)로 `POST /a2a` 왕복.
검증기는 평소와 똑같이 JWKS를 받아 RS256 서명·발급자·대상·만료를 확인한다 —
우회로가 아니고, 다른 것은 발급자가 Dex가 아니라 그 프로세스라는 점뿐이다.
DB 카운트는 Postgres에서 직접 셌다.

**하지 않은 것:** 실 Dex 왕복(`B5` 미해제). `OIDC_AUDIENCE`도 보고의 `chofam-family`가
아니라 `ethos`로 돌렸다 — 실 발급자와 대상이 확정되기 전의 값이다. **이 결과가 통합
환경의 왕복을 대체하지 않는다.** 다만 이번 결함은 인증 뒤의 코드에 있었고, 그 코드는
같은 것이 돈다.

---

## 7. `S-7a`

**`A`는 닫혔다.** society가 확인할 것은 하나다 — 같은 `messageId`로 다시 보내면
**같은 질문이 오고 `status.metadata.replayed`가 `true`다.** 그 응답은 사용자에게 새로
보내지 않아도 된다(이미 보낸 그 질문이다).
