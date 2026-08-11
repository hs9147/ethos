# 원장이 society로 간 뒤의 ethos — 호출자 쪽 설계 초안

> **근거:** [IR-2 `①-3` 회신 확정](implementation-order.md) §4 — *"`E③`·`E④`·`E⑥`·삭제 이관이 같은 축(내부 REST + 서비스 신원)을 쓰므로 한 묶음으로 설계한다."*
> **범위:** **ethos가 부르는 쪽에서 보이는 것만.** society 내부 구현은 여기 적지 않는다.
> **상태:** 초안. **왕복 검증은 `B5`(Dex 서비스 계정 축) 뒤다.** 구현은 착수하지 않았다 — 상대 엔드포인트가 없는 상태에서 지금 코드를 바꾸면 검증할 수 없는 것을 도는 코드로 바꾸는 것이다.

---

## 1. ethos에서 사라지는 것

| 사라지는 것 | 지금 |
|---|---|
| `credit_wallets` · `credit_transactions` · `credit_orders` · `credit_products` | Core DB 4개 표 |
| `SESSION_COST = { quick: 1, deep: 5, family: 20 }` | `credit.service.ts` — **society로 간다**(§4.2 ㉮) |
| `expireLots` 배치 | `batch/jobs.ts` — **끄기만 한다**(`E⑤`, 옮길 lot이 없다) |
| `GET /v1/credits/wallet` · `/transactions` | 이관 뒤 society가 답한다 |
| `legal_hold.credit_orders` · `legal_hold.credit_transactions` 이관 | `deletion.service.ts` — **의무가 원장을 따라간다**(§4.2 ㉱) |
| `POST /v1/credits/orders` · 웹훅 | **만든 적이 없고 만들지 않는다**(`E⑥`) |

**남는 것은 부르는 자리 셋뿐이다.**

| 자리 | 지금 코드 |
|---|---|
| 세션 시작이 차감을 부른다 | `session.service.ts` `start()` — **유일한 차감 지점**(`L-1`) |
| 안전 중단·생성 실패가 환원을 부른다 | `haltForSafety()` · `start()`의 보상 경로 |
| 파기 배치가 원장 보존·파기를 통지한다 | `deletion.service.ts` `purgeOne()` |

---

## 2. 세 경로

### 2.1 차감 — 세션 시작

```
POST /internal/credits/consume
{ "issuer": "...", "subject": "...", "mode": "quick",
  "session_id": "<uuid>", "idempotency_key": "session:<uuid>" }

200 { "credits_consumed": 1, "balance": 9 }
402 { "error": { "code": "INSUFFICIENT_CREDITS" } }
```

**`party_id`를 싣지 않는다. ethos는 그것을 모른다.** 접합 키는 `(issuer, subject)`이고 파티로 푸는 것은 society 몫이다(§3.3). ethos가 파티를 알게 되면 소유 축이 두 곳에 생긴다.

**금액을 싣지 않는다. `mode`만 보낸다**(§4.2 ㉮). 부르는 쪽이 값을 정하면 원장이 자기가 모르는 금액을 찍게 된다.

**멱등 키는 하나다.** `:index` 접미사는 lot 분할의 일부이고, 그 분할은 이제 society 안의 일이다(§4.1 ㉠).

**402의 상세는 그대로 삼킨다** — A2A 응답에는 코드만 나간다. 채널은 여러 사람이 보는 곳이다.

### 2.2 환원 — 세션 단위, lot 단위

```
POST /internal/credits/refund
{ "session_id": "<uuid>", "reason": "safety_halt" | "session_creation_failed" }

200 { "balance": 10 }
```

**금액을 싣지 않는다.** society가 그 세션의 `consume` 행을 찾아 **빠져나간 lot 그대로** 되돌린다(§4.2 ㉯). 금액만 받는 API로는 만료일이 어긋나 사용자가 만료를 조용히 벌거나 잃는다.

**사유가 둘이라는 것이 계약의 일부다**(§4.2 ㉰). `session_creation_failed`는 지금 같은 트랜잭션 안의 보상이지만, 원격이 되면 **분산 보상**이 된다.

멱등 키는 `session_id`가 그대로 맡는다 — 한 세션의 차감은 한 번뿐이므로 환원도 한 번뿐이다.

### 2.3 파기 통지 — 계정 삭제

```
POST /internal/credits/purge
{ "issuer": "...", "subject": "..." }

200 { "archived": 3 }      // 보존 이관된 행 수
```

society가 자기 `legal_hold`로 가명화 이관한 뒤 파기한다. **ethos가 하던 것을 그대로 옮기는 것이지 새로 만드는 것이 아니다.**

---

## 3. 순서 하나가 절대적이다 — **신원을 먼저 지우면 안 된다**

```
지금:  ethos가 legal_hold 이관 → 원장 삭제 → users 삭제 (identity_links는 CASCADE)
```

`users`를 지우면 `identity_links`가 함께 사라진다. **그 행이 사라지면 `(issuer, subject)`를 복원할 방법이 없고, society는 그 원장이 누구 것인지 영영 모른다.**

> **파기 배치는 society의 `200`을 받은 뒤에만 `users`를 지운다.**

**그리고 실패하면 진행하지 않고 미룬다.** 여기서 남는 문제가 하나 있다 — **파기에는 법정 기한이 있다.** society가 오래 응답하지 않으면 미루기가 곧 기한 초과다. **미룬 사실이 알림으로 나가야 한다**(ADR-0014의 알림 경로를 쓴다).

---

## 4. 실패 모드 — 지금은 없던 상태가 생긴다

| 경로 | society 무응답 | 남는 상태 |
|---|---|---|
| 차감 | 세션이 열리지 않는다. `503` | **없다** — 원장도 세션도 그대로다 |
| 환원 | **차감은 됐는데 환원이 안 됐다** | **생긴다** — 재시도가 필요하다 |
| 파기 통지 | 파기를 미룬다 | **생긴다** — 기한이 흐른다 |

**차감 실패는 안전하다.** 아무것도 만들지 않았으므로 되돌릴 것이 없고, 사용자에게는 "지금 새 대화를 열 수 없다"가 정확한 사실이다.

**나머지 둘은 재시도가 필요하고, 둘 다 멱등이라 재시도 자체는 안전하다.** 남는 질문은 **미완을 어디에 적어 두는가**이다.

> **총괄에게 묻는다 — 미완 환원을 어디에 기록하는가.**
>
> ① `conversation_sessions`에 열 하나(`refund_pending_at`) ② 별도 아웃박스 표 ③ society가 자기 쪽에서 미수신을 감지
>
> **ethos의 기본 가정은 ①이다** — 표를 새로 만들 만한 양이 아니고, 되돌릴 대상이 언제나 **세션 하나**라 그 행이 자연스러운 자리다. 아웃박스는 보낼 것이 여러 종류일 때 값을 한다. **총괄이 다르게 정하면 그때 바꾼다.**

---

## 5. 지금 하지 않는 것

- **구현.** 상대 엔드포인트도 서비스 신원(`B5`)도 없다. 지금 `CreditService`를 원격 클라이언트로 바꾸면 **도는 것을 못 도는 것으로 바꾸고 검증도 못 한다.**
- **표 삭제.** 이관 합의가 실행 단계에 들어간 뒤다.
- **`expireLots` 정지.** `E⑤`대로 society 배치 시작과 같은 창에서 한다.

**지금 한 것은 하나다** — 차감 지점이 하나라는 것을 **시험이 지키게 했다**(`L-1`, `credit.service.test.ts`). 지점이 늘어나는 것은 조용한 변경이라 기존 시험이 전부 통과한다.
