# 업무지시서 — ethos

> **인프라 I-2 단계를 ethos가 막고 있다.** compose가 배포용이 아니라고 스스로 선언하고 있어, 그 정리가 자체 서버 기동의 선행 조건이다.
> **기준일:** 2026-08-05
> **근거:** [생태계 연동](ecosystem-integration.md) · [chofam 통합 구현 계획](https://github.com/hs9147/chofam/blob/main/docs/implementation-plan-build.md)

---

## 0. 작업 요약

| # | 작업 | 착수 조건 | 완료 시점 | 차단하는 것 |
|---|---|---|---|---|
| ~~E-1~~ | ~~선언 개정~~ **완료**(커밋 `0e6b71e`). **배포용 분리로 확정** → E-2에 흡수 | — | — | **없음** |
| **E-2** | **배포용 compose 분리** — `expose` + 환경변수·비밀 주입 | 없음 | **`INFRA-2` 전** | **INFRA-2 → 전체 일정** |
| **E-3** | **Core·Community 백업 절차** | E-2 | **PITR 실증 전** | **데이터 축적** |
| E-4 | Agent Card + A2A 엔드포인트 | **LLM 실호출 성공** | **society M2 전** | **society S-7a** |
| E-5 | Dex 연동 — `identity-provider.ts` | 없음 | 인프라 Phase 2 | 계정 일원화 |
| E-6 | terra 집계 제공 여부 결정 | 없음 | T-M4 전 | terra T-8 |

---

## 1. 인프라 I-2 전 — E-1 · E-2 · E-3

### E-1 운영 선언이 사실과 다르다

`docker-compose.yml` 헤더:

> 운영은 AWS RDS다. 이 파일은 개발 편의용이며 배포에 쓰지 않는다.

**1차 운영은 자체 서버다.** 이 선언을 그대로 두면 실제 운영과 문서가 어긋난 채 진행된다.

**원칙 위반은 아니다.** [ADR-0003](adr/0003-separate-database-instances.md)이 요구하는 것은 *Core와 Community의 별도 인스턴스*이고, 컨테이너 2개는 그것을 만족한다. **문제는 형식이지 구조가 아니다.**

- → **완료:** 선언 개정 **또는** 배포용 compose 분리 중 하나가 선택되고 문서에 반영됨

### E-2 개발용 설정 정리

| 항목 | 현재 | 필요 |
|---|---|---|
| 비밀번호 | `POSTGRES_PASSWORD: dev` | **환경변수 주입** |
| Core DB 포트 | `55432` 호스트 노출 | 내부 전용(`expose`) |
| Community DB 포트 | `55433` 호스트 노출 | 내부 전용 |
| Redis 포트 | `56379` 호스트 노출 | 내부 전용 |

- → **완료: 배포용 구성으로 기동한 상태에서** `psql -h localhost -p 55432`가 **연결되지 않고** 앱은 정상 기동한다. **개발용 구성은 검사 대상이 아니다** — `README.md`·`.env.example`·`getting-started.md`·`apps/web/e2e`가 그 포트를 쓴다

### E-3 Core·Community 백업 절차

**PITR 복구 실증이 실사용자 데이터 투입의 게이트다.** mentor는 WAL 아카이빙이 이미 있으나 ethos는 없다.

> **Community DB도 범위다.** 오늘의 질문·답변·투표·신고는 **사용자가 직접 쓴 글이고 잃으면 복구할 원천이 없다.** 종전 지시서가 Core만 적은 것은 누락이다.

- → **완료 (세 항목 전부):**
  1. **빈 디렉터리에서 복구를 1회 실제로 수행**하고 **복호화된 평문이 나오는 것**을 확인 — 행 수·타임스탬프 일치로는 통과시키지 않는다. `FIELD_ENCRYPTION_KEY`가 없으면 **기준을 통과하면서 실제로는 아무것도 복구되지 않는다**([chofam 답변서 §4.2 K2](https://github.com/hs9147/chofam/blob/main/docs/work-orders-answer.md))
  2. **Core와 Community가 같은 시점으로 복구됨** — ADR-0003이 FK·조인을 금지하므로 DB가 정합성을 잡아 주지 않는다. 어긋나면 답변 소유권이 **오류 없이 조용히** 깨진다
  3. 키가 **DB 백업과 물리적으로 다른 기계**에 있고, 아카이브 사본이 **같은 기계 밖**에 있음

### Redis는 손대지 않는다

**ADR-0013**의 무영속 요구(`--save '' --appendonly no`, 볼륨 없음)는 자체 서버에서도 그대로다. **비기억 모드의 약속이 여기 달려 있다.**

- → **검증:** `redis-cli CONFIG GET save`가 **빈 값**이고 **`CONFIG GET appendonly`가 `no`** — AOF만 켜져 있어도 원문이 디스크에 남는다

---

## 2. society M2 전 — E-4 Agent Card + A2A

### 2.1 ethos의 원칙이 이미 구조로 지켜지고 있다 — 이 상태를 유지한다

society가 확정 시점에 ethos API를 점검하고 **판정을 반환하는 엔드포인트가 없음을 확인**했다.

| 엔드포인트 | 의미 |
|---|---|
| `POST /v1/sessions/:id/answers` | **사용자가** 답한다 |
| `GET /v1/sessions/:id/explanation` | 설명을 돌려준다 |
| `POST /v1/decision-cases/:id/commit` | **사용자가 자기 결정을 확정한다** |

society는 원래 Policy Gate의 가치 판정을 ethos에 위임하려 했으나 "답을 대신 내리지 않는다"와 충돌해, **판정 규칙을 society가 소유하고 ethos는 자문만** 하는 구조로 바뀌었다.

> **A2A 표면에도 판정 반환 skill을 만들지 않는다.** Policy Gate가 ethos를 호출할 방법이 없는 현재 상태를 유지하는 것이 ethos의 몫이다.

### 2.2 질문 FSM이 A2A Task 상태와 그대로 맞물린다

**별도로 모델링할 것이 없다.** ethos가 질문을 되돌려 주는 것이 A2A의 **`input-required`** 상태다.

```
society Agent Gateway ──message/send──> ethos
                      <──input-required(질문)──
                      ──message/send(답변)───>
                      <──completed(explanation)──
```

`questions/fsm.ts`·`stages.ts`의 단계형 상태 기계가 하나의 Task 안에서 왕복한다.

### 2.3 표면

| 항목 | 값 |
|---|---|
| ANS 이름(안) | `ethos.decision.v1` |
| Agent Card | `/.well-known/agent-card.json` (A2A **v1.0.1**) |
| skill | 결정 세션 자문 — 기준·가정 명료화 질문 |
| 전송 바인딩 | JSON-RPC 2.0 |
| **호출 신원** | **사용자 대리(on-behalf-of)** — Dex 토큰, 클레임은 `iss`·`sub`·`aud`·`exp`만(최초 로그인 시 `email` 예외) |
| **크레딧** | **자문을 발의한 사용자**의 크레딧 차감. 잔액 부족 시 `INSUFFICIENT_CREDITS`로 Task 실패. 무료 경로를 만들지 않는다 |
| **잔액 노출** | **상세는 발의자에게만.** 채널에는 **사유 없는 중단 표시**만 남긴다 — 채널은 여러 사람이 보는 곳이고 **잔액 부족은 개인의 재무 상태**다([society 2차 질의 Q2-5](https://github.com/hs9147/society-v26/blob/main/docs/work-order-inquiry-2.md)) |
| **재시도 주체** | **최초 발의자만.** 다른 참여자의 재시도는 신원 불일치로 거부한다 — Task를 새로 만들면 차감이 한 번 더 일어난다 |
| **멱등** | **A2A Task ID를 `idempotency-key`로 쓴다.** society가 재시도 시 Task ID를 유지해야 중복 차감이 없다 |
| **안전 게이트** | `422 SAFETY_LIMITED`를 **`failed`로 매핑하지 않는다.** 전문가 연결 정보가 최종 메시지에 실려 사용자에게 원문 그대로 닿아야 한다 |
| **속도 제한** | ethos가 **A2A 경로용 별도 한도**를 정한다. society는 인위적 왕복 간격을 두지 않는다 |

**mentor와 다르다.** mentor행은 무프로파일링 경계 때문에 서비스 신원이어야 하지만 ethos는 사용자의 결정 케이스를 다루므로 사용자 신원이 필요하다. **경로마다 다르다는 것이 D-11의 핵심이다.**

- → **완료: Task 왕복 성공** — 카드 게시가 아니다

---

## 3. Phase 2 — E-5 Dex 연동

생태계가 **독립 발급자(초기 Dex) + 각 제품이 `(issuer, sub)` → `user_id` 매핑 보유**로 확정했다. **어느 앱도 계정을 소유하지 않는다.**

`auth/identity-provider.ts` 심(seam)이 이미 있으므로 **그 자리에 Dex 검증을 끼우는 작업**이다. 자체 사용자 테이블을 없애는 것이 아니라, 외부 발급자의 `(iss, sub)`를 기존 `user_id`에 매핑하는 행이 하나 생긴다.

> **이 매핑이 전환 비용을 없앤다.** 발급자를 나중에 바꿔도 각 제품의 `user_id`는 그대로다. **사용자가 0일 때가 가장 싸다.**

- → **완료:** 같은 Dex 토큰으로 mentor·ethos·society에 각각 로그인하고, 매핑이 동일 `(iss, sub)`를 가리킴

---

## 4. T-M4 전 — E-6 terra 집계 제공

terra가 `metrics` 모듈을 후보 표면으로 식별했으나 **"terra에게 준다"고 합의된 적이 없다.** 표면이 있다는 것과 제공 계약이 있다는 것은 다르다.

**심사 기준은 terra P-3** — 원천 저장소의 기존 경계가 관측 요구보다 우선한다. ethos의 경계는 Core/Community 분리(ADR-0003)와 비기억 모드(ADR-0013·ADR-0006)다.

- → **완료:** 제공 여부와 범위가 결정되고 문서화됨. **거절도 유효한 결론이다**

---

## 5. 하지 말 것

| # | 금지 | 근거 |
|---|---|---|
| 1 | **판정을 반환하는 A2A skill을 만들지 않는다** | 제품 원칙 — 답을 대신 내리지 않는다 |
| 2 | **Redis에 영속화를 켜지 않는다** | **ADR-0013.** 비기억 모드의 약속 (ADR-0006은 저장 경로를 정한다) |
| 3 | **Core와 Community를 한 인스턴스에 두지 않는다** | ADR-0003 |
| 4 | **결정 데이터가 커뮤니티 피드로 흐르는 경로를 만들지 않는다** | 설계 원칙 1 — 코드가 아니라 구조 수준에서 존재하지 않아야 한다 |
| 5 | **terra에 개인 단위 데이터를 제공하지 않는다** | terra P-1 |

---

## 6. 결정 필요

| # | 항목 | 시점 |
|---|---|---|
| ~~E-1~~ | **배포용 분리로 확정** | — |
| **비밀 주입** | **파일 마운트 + 접근 제한.** 시크릿 매니저는 1차에 두지 않는다. 위치·소유자·권한을 `INFRA-3` 절차에 기록 | INFRA-2 전 |
| **ADC** | **주관자 소관, 미준비.** `INFRA-0`에 추가됨 | **E-4 착수 전** |
| E-6 | terra 집계 제공 여부·범위 | T-M4 전 |
| ~~D-11~~ | **닫혔다** — 사용자 대리 확정 | — |

---

## IR-2 업무지시 — 2026-08-11

> **근거:** [총괄 업무지시 §6](https://github.com/hs9147/chofam/blob/main/docs/work-orders.md) · [구현 지시서 §3~§5](implementation-order.md)

### 1. **이 라운드 착수 없음** — 그것이 지시다

**설계는 확정됐고 구현은 `B5` 뒤다.** ethos 판단을 총괄이 그대로 확정했다:

> *"상대 엔드포인트도 서비스 신원도 없는 상태에서 지금 `CreditService`를 원격 클라이언트로 바꾸면 **도는 것을 못 도는 것으로 바꾸고 검증도 못 한다.**"*

**다른 저장소를 기다리게 하지 않기 위해 명시한다**([조율 절차 §4-3](https://github.com/hs9147/chofam/blob/main/docs/coordination-protocol.md)).

### 2. 확정된 것 — 착수 시 그대로 쓴다

| # | |
|---|---|
| **`E①`** | **옮길 lot이 없다.** 크레딧을 살 수 있는 경로가 코드에 없었다 — **`E②`(이관/동결) 소멸** |
| **`E③`** | **결합 수용.** 멱등 키는 **하나만**(`:index`는 lot 분할의 일부라 넘기지 않는다) · `402` 유지 · **신원은 `B5`의 서비스 계정 축** |
| **`E④`** | **lot 단위 환원.** 사유 둘 — 안전 중단 · **세션 생성 실패 보상** |
| **`E⑤`** | `expireLots`는 **끄기만 한다**(옮길 lot이 없다). society 배치 시작과 같은 창에서 |
| **`㉮`** | **`SESSION_COST`가 society로 간다.** ethos는 `mode`만 보낸다 |
| **`㉱`** | **계정 삭제의 법정 보존 이관** — 같은 라운드 |
| **`L-1`** | **차감 지점은 세션 시작 하나.** **시험이 지킨다**(`credit.service.test.ts`) |
| **파기 순서** | **society `200`을 받은 뒤에만 `users`를 지운다** — 지우면 `identity_links` CASCADE로 `(issuer,subject)` 복원이 불가능하다 |
| **미완 환원** | **`conversation_sessions`에 열 하나.** `refund_pending_at`에 **최초 실패 시각**만 — 알림이 필요한 것은 *몇 번*이 아니라 *얼마나 오래*다. 성공하면 `null` |

### 3. 착수 조건

| # | 조건 | 주체 |
|---|---|---|
| **`B5`** | Dex — **사용자 발급자 + 서비스 계정 축** | **주관자** |
| `B3` | `A2A_BASE_URL`·`OIDC_ISSUER` | 주관자(`B-1` 뒤) |
| `B4` | LLM 실 자격증명(ADC) — `E-4` 착수 조건 | 주관자. **BYOK 제거로 여기로 되돌아왔다** |

### 4. 완료 기준 (착수 후)

> **ethos 세션 시작이 society 원장에서 차감되고 파티 잔고가 `SESSION_COST`만큼 준다. 안전 중단이 lot 단위로 환원된다. 파기 통지가 `200`을 받은 뒤에만 `users`가 지워진다. 그리고 ethos에 남은 잔고 컬럼이 없다.**

### 5. 닫힌 것

**재생 결함**(`d94a163`) — 총괄 보고의 표를 전 칸 통과했고 **총괄 제안보다 한 칸 낫다**(*"질문이 아직 하나도 나가지 않았으면 그때는 뽑는다"*). → **society `S-7a` 완료 기준의 마지막 미충족분이 닫혔다.**

---

## IR-3 업무지시 — 2026-08-12

**이 라운드에 ethos가 할 일은 하나다.** 그리고 그것은 정리가 아니라 **결함 제거**다.

### E-7 `X-2` — 가격표가 두 벌이다

society `7ff001a`가 `SESSION_COST = { quick: 1, deep: 5, family: 20 }`을 `src/ledger.ts`에 세웠다. 이는 [구현 지시서 §4 `㉮`](implementation-order.md)의 채택 결과다 — *"가격표를 society에 둔다. ethos는 `mode`만 보낸다."*

**그런데 ethos 상수가 그대로 있다.**

```
apps/core-api/src/credits/credit.service.ts:20
  export const SESSION_COST = { quick: 1, deep: 5, family: 20 } as const;
```

지금은 두 값이 같으므로 아무 일도 일어나지 않는다. **값이 갈리는 날에도 아무 말이 없다** — 원장은 society 값으로 차감하고 화면은 ethos 값을 보여 준다. `R8`이 걸리는 자리다.

#### 삭제에 딸려 오는 것 둘 — 단순 제거가 아니다

**㉠ `SessionMode`가 상수에서 파생된다.**

```
credit.service.ts:21
  export type SessionMode = keyof typeof SESSION_COST;
```

상수가 사라지면 타입도 사라진다. **모드 어휘 자체는 ethos가 계속 알아야 한다** — 요청을 검증하는 쪽이 ethos이기 때문이다. 따라서 **타입은 독립 선언으로 남기고 값만 보낸다.** 어휘가 셋이라는 것은 society가 시험으로 고정해 뒀다(`ledger.test.ts`).

**㉡ `credits_consumed`가 상수를 읽는다.**

```
session.service.ts:159
  credits_consumed: SESSION_COST[rows[0].mode],
```

이것은 **응답에 나가는 값**이고, 지금은 ethos가 자기 상수에서 만든다. **차감을 하지 않은 쪽이 차감액을 답하고 있다.** society `spend()`가 `charged`를 돌려주므로 **그 값을 그대로 싣는다.** 재요청 경로(`replayedStart`)도 같다 — 재요청은 원래의 차감액을 답해야 하고, 그 사실 역시 society가 갖고 있다.

`session.service.ts:83`의 `const cost = SESSION_COST[mode]`와 그 아래 `cost === undefined` 검사도 함께 없어진다. 모르는 모드는 **어휘 검증**에서 걸러야 할 것이지 가격표 조회 실패로 걸러질 것이 아니다.

#### 완료 기준

| # | 검증 |
|---|---|
| 1 | ethos 소스 어디에도 **크레딧 금액 리터럴이 없다** — `L-1`과 같은 방식의 소스 주사 시험 |
| 2 | `SessionMode`가 상수에서 파생되지 않고 독립 선언이다 |
| 3 | `credits_consumed`가 **society 응답의 `charged`**에서 온다. 최초 시작과 재요청 모두 |
| 4 | 기존 시험이 전부 통과한다 |

> **`L-1`을 하나 더 세우는 것이지 새 기계장치가 아니다.** `L-1`이 *"차감 지점은 세션 시작 하나"*를 지켰다면, 이번 것은 *"가격을 아는 곳은 ethos가 아니다"*를 지킨다.

### 대기 — 착수하지 않는다

`B5`(Dex)·`B3`·`B4`는 그대로 주관자 실행이다. `B2`(GCP 자격증명)는 해제됐으나 ethos 항목은 없다.

### 카드에 `chofam:scope/party`가 없다 — 지금 신청하면 등재되지 않는다 (2026-08-12)

**실측했다.** `apps/core-api/src/a2a/agent-card.controller.ts:76`의 skill이 `chofam:kind/*`만 달고 있다. 카드에 `chofam:scope/party`가 있는 곳은 **mentor·afo뿐이다.**

규격 v1.4 §2.3(`V8`)이 *"모든 skill은 `chofam:kind/*` 하나와 함께 `chofam:scope/party`를 갖는다"*로 정했고, **ANS 발급 검사기가 `R10`으로 본다**(`functions/src/services/agentCard.js`). 문서 반영은 됐는데 **카드 코드가 따라오지 않았다.**

| 할 것 | 완료 기준 |
|---|---|
| 모든 skill에 `chofam:scope/party` 추가 | **자가 점검 `V8`이 아니라 `checkCard`가 `ok: true`** — 자가 점검은 신청자의 기계에서 돌고 통과 여부가 ANS에 전달되지 않는다 |
| 카드 시험에 고정 | 빠뜨린 카드가 **등재 심사가 아니라 시험에서** 먼저 걸린다 |

**`V9`(고용료 단가)는 넣지 않는다.** 규격 v1.5부터 조건부이고, **`AP-4`(크레딧 판매 단가)가 정해지기 전에는 실을 값이 없다.** 호가가 없어도 등재되고 고용도 된다 — 카드 규격 v1.6 §4.2.

이것이 **`INFRA-11`(카드 게시·ANS 등재·왕복)을 막는다**([배포 가이드](https://github.com/hs9147/chofam/blob/main/docs/deployment-guide.md)).

---

## IR-4 업무지시 — 2026-08-12

### E-8 `X-2`를 확인했다 — 그리고 그 위층이 나왔다

**`X-2`는 닫혔다.** `SESSION_COST`의 `export`를 떼고 `SessionMode`를 독립 선언으로 세운 뒤 **소스 주사 시험**(`credit.service.test.ts:207`)으로 고정한 처리를 확인했다. 지시서 완료 기준 ①은 *"리터럴의 부재"*를 요구했으나 **기준이 실제로 요구한 것은 두 벌이 갈리는 자리의 제거**이고, 이 방식이 그것을 지킨다. **수용한다.**

**그리고 ethos가 붙인 주석이 이 라운드의 지시가 됐다.**

> *"**원장이 society로 가면 이 표도 함께 가고**, 그때 `consume`이 원격 호출로 바뀔 뿐 부르는 자리는 그대로다."*

### E-9 `X-4` — 잔고가 두 축으로 둘이다

```sql
ethos    credit_wallets ( user_id  uuid primary key, balance int )   -- 사람 단위
society  credit_lot     ( party_id uuid not null,    amount  int )   -- 파티 단위
```

**`P-2`를 정면으로 어긴다** — *"파티가 유일한 크레딧 잔고 소유자이자 소비 주체."* **가격표 두 벌은 결과였고 원인은 이것이다.**

**결정은 이미 났다.** [구현 지시서 §4](implementation-order.md)가 `㉮`~`㉱` 넷을 채택했고, **society는 받을 쪽을 다 지었다** — `credit_lot`·`credit_entry`·`spend`·`refund`(`restored`/`unusable`)·`SESSION_COST` 셋. **두 쪽이 각자 다 짓고 이어지지 않았다.**

#### 지금인 이유

**배포 전이라 아직 아무도 잃지 않았다.** 배포 뒤에 고치려면 두 잔고를 합쳐야 하는데 **원장은 추가 전용이라 합칠 수 없다.**

> **`INFRA-2`(ethos 기동)와 `INFRA-7`(society 기동) 사이에 서지 않으면 Phase 1이 두 지갑을 데리고 출발한다**([배포 가이드](https://github.com/hs9147/chofam/blob/main/docs/deployment-guide.md)).

#### 할 것 — society의 API가 선 뒤

| # | | 비고 |
|---|---|---|
| ① | **`consume`을 원격 호출로 바꾼다** | `mode`만 보낸다. **멱등 키는 ethos가 만든다** — 세션 시작이 그 키의 주인이다 |
| ② | **환원을 `refund(sessionId)`로** | `㉯` — **금액만 받는 API를 만들지 않는다.** 응답의 `unusable`을 화면까지 나르는 것은 ethos 몫이다 |
| ③ | **`SESSION_COST`·`credit_wallets`·`credit_transactions` 제거** | 소스 주사 시험은 **남긴다** — 지키는 대상이 *"두 벌이 아님"*에서 *"금액을 모름"*으로 바뀐다 |
| ④ | **`㉱` 법정 보존 이관을 같은 라운드에** | `deletion.service.ts`가 `legal_hold`로 가명화 이관하는데 **원장이 가면 그 의무도 간다.** *"나중에 붙이면 그 사이 기간이 미준수"* |
| ⑤ | **`L-1` 유지** | 차감 지점은 **세션 시작 하나**. 원격이 되어도 그대로다 — 지점이 늘면 society 장애가 대화를 끊는다 |

**호출자 신원(`②`)은 society가 정한다.** ethos 세션은 society 채널 밖이라 `resolveBearingParty` ①이 성립하지 않는다 — **총괄의 후보는 *"그 사람의 솔로 파티"***이고, 확정되면 ethos는 그 값을 실어 보내면 된다.

#### 완료 기준

| # | |
|---|---|
| 1 | ethos가 **금액을 모른 채** 차감이 일어난다 |
| 2 | 같은 멱등 키 재전송이 두 번 차감하지 않는다 |
| 3 | 환원이 **원래 lot으로** 돌아가고 만료분이 사용자에게 드러난다 |
| 4 | **ethos에 잔고 테이블이 남아 있지 않다** |
| 5 | `L-1` 시험이 그대로 통과한다 |

### E-10 카드에 `chofam:scope/party`가 없다 — 별건으로 이미 지시했다

`apps/core-api/src/a2a/agent-card.controller.ts:76`. **`INFRA-11`을 막는다.** 완료 기준은 자가 점검 `V8`이 아니라 `checkCard`가 `ok: true`.

### 대기

`INFRA-2` 기동은 `IB-2`(배포 위치) 뒤다. **배포 가이드에 이 컨테이너에서 겪은 것 둘을 적어 뒀다** — **Redis가 없으면 11건, 마이그레이션(`pnpm db:migrate`)이 없으면 7건이 떨어진다.** 둘 다 채우면 400/400이고, **기동 실패로 오해하기 쉬운 자리다.**

### E-9 정정 — `X-4`의 결론은 그대로, **근거가 틀렸다** (2026-08-12)

> **주관자:** *"사용자는 크레딧 구입하고 잔고를 둔다. 보유한 크레딧을 파티에 적립해서 고용한 에이전트에게 지급한다."*

```
구입 ──▶ [개인 잔고] ──적립──▶ [파티 잔고] ──지급──▶ 에이전트
```

**개인 잔고는 정당하다.** `E-9`가 *"`credit_wallets.user_id`가 사람 단위라 `P-2`를 어긴다"*고 쓴 것은 **틀렸다** — 총괄이 `P-2`를 *"파티가 유일한 잔고 소유자"*로 잘못 요약해 왔고, **주관자 원문은 소비 주체만 파티로 못박았다.**

| | |
|---|---|
| **문제가 아닌 것** | ethos에 개인 잔고가 있다는 사실 |
| **문제인 것** | **ethos가 거기서 차감한다는 것** |

**결정 세션은 `ethos.decision.v1` 에이전트를 쓰는 것이고, `P-4`가 *"mentor, ethos, afo 포함 에이전트 고용료는 크레딧으로 지불"*이라 했다.** 그 비용은 **파티가 낸다.** 개인 잔고에서 빠지면 **적립을 건너뛴다.**

**그리고 잔고가 두 저장소에 있으면 적립이 저장소를 건너는 이동이 된다** — 그래서 개인 잔고도 society 한 곳에 있어야 한다. **`X-4`의 할 일 다섯은 그대로다.**

#### 순서가 하나 바뀐다 — society `accrue`가 먼저다

society에 **적립 연산이 없다**(`credit_entry.kind`가 `consume`·`refund` 둘뿐). 지금은 발행 통지가 솔로 파티에 lot을 달 뿐이다.

**`accrue` 없이 ethos를 원격으로 바꾸면 다인 파티가 세션을 시작하지 못한다** — 그 파티에 크레딧이 들어갈 길이 없기 때문이다. 솔로 파티는 발행 통지로 채워지므로 돌지만, **다인 파티에서 조용히 402가 난다.**

| 순서 | |
|---|---|
| 1 | society `accrue` (적립) |
| 2 | society 크레딧 API (`consume`·`refund`·잔고) |
| 3 | **ethos 원격 전환** + `㉱` 법정 보존 이관 |

**ethos는 `2`까지 기다린다.** 그 사이 `E-10`(카드 `chofam:scope/party`)을 먼저 처리하면 `INFRA-11`이 풀린다.

### E-11 `正心` — 감정을 직접 묻는 질문 유형이 없다 (2026-08-12)

**주관자가 성리학 절차를 결정 세션의 화면 어휘로 채택했다.** [검토서](https://github.com/hs9147/chofam/blob/main/docs/neo-confucian-flow-review.md)의 세 층 중 **①(프레임)·②(이 항목)만 반영한다. ③(理 축적)은 하지 않는다.**

#### 대조 결과 — 여덟 중 일곱이 이미 있다

`stages.ts`의 11단계·14유형에 8절차를 붙여 보면 **格物`fact_separation` · 致知`assumption_check` · 誠意`framing`/`values` · 修身`options`/`commit` · 齊家`stakeholders` · 治國·平天下`fairness`/`legacy`가 이미 선다.**

**`正心`만 없다.** 14개 유형 중 **감정을 직접 묻는 것이 하나도 없다.** `counterfactual`(*"하루 뒤라면 달라질까요"*)과 `reversibility`가 스치지만 **판단을 움직이는 감정을 이름 붙여 묻지 않는다.**

#### 할 것

| # | |
|---|---|
| ① | **감정 점검 유형 하나를 더한다.** 이름·문항·어느 단계의 `required`/`optional`에 넣을지는 **ethos가 정한다** — `ADR-0004`가 이 표를 ethos 소유로 두었고 총괄이 문항을 짓지 않는다 |
| ② | **폴백 문항**을 함께 둔다. `stages.ts`의 다른 유형과 같은 규칙 |
| ③ | **모드별 적용**을 정한다. `quick`(1cr)에도 넣을지, `deep`·`family`에만 둘지 |

**`FSM` 구조는 바뀌지 않는다.** 유형 하나와 폴백과 시험이다.

#### 하지 말 것 — 점수화

> **제안이 스스로 경계한 자리이고 이 생태계가 세 번 반복한 원칙이다.**
>
> `측은지심 +8 / 분노 -4` 같은 도덕 점수를 만들지 않는다. terra `MINIMUM_DISCLOSURE`(소규모 집계는 역추적 통로) · `D-20`(*"감추는 것은 판단을 대신하는 것"*) · afo(*"표준단가로 메우면 그 수치가 근거처럼 보인다"*)와 같은 종류다.
>
> **사단(측은·수오·사양·시비)과 칠정(희·노·애·구·애·오·욕)은 *렌즈*로 쓰되 *값*으로 만들지 않는다.** 문항 설계의 재료이지 저장할 필드가 아니다.

### E-12 화면 어휘 — `StageId`를 개명하지 않는다

**성리학 어휘는 화면의 말이다.** 매핑 정본은 [용어 구분 §3.1](https://cho-fam.com/ans/vocabulary)이고 **ethos가 그것을 구현한다.**

| | |
|---|---|
| **계약** | `stages.ts`의 `StageId` — `fact_separation`·`values`·`commit` **그대로** |
| **화면** | 格物 · 誠意 · 修身 |

**개명하면 브랜딩 변경이 FSM·DB·시험 변경이 된다**(`V-1`). `fsm_state` 컬럼과 `question_log.stage`가 그 값을 들고 있다.

**주의 셋:**

| | |
|---|---|
| **일대일이 아니다** | `options`·`reversibility`·`premortem`·`commit` **넷이 修身 하나**로 묶인다. `V-2`가 요구하는 것은 대응이 아니라 **계약의 값이 그대로 나가지 않는 것**이다 |
| **`safety_check`은 화면 이름이 없다** | 안전 선별은 **모든 절차에 앞서는 관문**이지 여덟 중 하나가 아니다. 성리학 이름을 붙이면 한 칸으로 보인다 |
| **`正心`의 자리** | 유형을 어느 단계에 넣든 **화면에서는 `正心`으로 묶인다.** 계약상 새 단계를 만들 필요는 없다 |

#### `V-4` 정밀화 — ethos가 자기 표면을 변환한다

`V-4`가 *"변환은 society가 낸다"*로만 적혀 **ethos `apps/web`을 다루지 못했다.** 총괄이 정정했다 — **가르는 기준은 *"그 사실을 누가 소유하는가"*다.** 세션 단계는 ethos 것이므로 **ethos가 변환한다.**

**다만 낱말을 짓지 않는다** — 새 화면 이름이 필요하면 **용어 구분 문서를 먼저 고친다**(`V-3`).

### 범위 밖 — `理` 축적은 하지 않는다

*"과거에는 자율을 중시한다고 판단하셨는데 이번 선택은 통제 방향입니다"* 같은 **세션 횡단 원칙 그래프는 이번 범위가 아니다.**

**세션 *안에서* 원칙을 묻는 것은 `E-11`에 포함된다** — `values`·`coherence`가 이미 그 자리다. **하지 않는 것은 세션을 가로질러 잇는 것이다.** `MemoryService`가 회상하는 것은 그 세션의 요약이지 원칙의 누적이 아니고, **그 선을 넘지 않는다.**

> **폐기가 아니라 열린 안건이다.** 다시 열리면 필요한 것은 **기본값(`retention_mode`)과 지적 빈도**이지 새 기반이 아니다.

### E-12 개정 — 화면 어휘는 canon 중립이다 (`V-5`, 2026-08-12)

> **주관자:** *"canon을 분리하고 ethos의 용어에 영향을 주지 않도록 함."*

**E-12가 구현하라던 성리학 화면 어휘(格物·誠意·修身)가 철회됐다.** canon이 병렬 렌즈로 서는 구조에서 **엔진의 화면이 한 전통의 언어를 입으면 그 전통이 선택지이자 인터페이스가 된다** — [용어 구분 §3.1](https://cho-fam.com/ans/vocabulary) `V-5`.

**아직 아무것도 구현하지 않았다면 할 일이 줄었고, 시작했다면 걷어낸다.** `StageId`는 애초에 대상이 아니었으므로 코드 영향은 0이어야 한다.

#### 바뀐 것 · 안 바뀐 것

| | |
|---|---|
| **`E-11` 감정 점검 유형** | **실질 불변.** 그 유형이 메우는 공백(14유형 중 감정을 직접 묻는 것이 없다)은 전통과 무관하게 실재한다. **다만 유형명·화면명 모두 중립으로** — `正心`이라는 이름은 쓰지 않는다. 사단·칠정 렌즈를 문항 설계의 *재료*로 쓰는 것은 여전히 ethos 몫이나, **낱말이 화면에 나오면 `V-5` 위반이다** |
| **화면 어휘** | **ethos가 canon 중립 안을 낸다** — 11단계를 화면에서 몇 그룹으로 묶고 무엇이라 부를지. 파티 9상태와 같은 규칙이다(society가 안을 내고 총괄이 용어 구분에 올린다). `safety_check`은 화면 이름을 갖지 않는다는 판정은 유지된다 |
| **`L-2` 다섯 금지** | 그대로다 — canon 분리가 확정되면서 오히려 근거가 강해졌다 |
| **`Canon` 추상화(①)** | 그대로다 — canon은 에이전트이고 ethos는 하나도 소유하지 않는다 |

**요컨대 ethos 코드에서 canon과 관련해 특정 전통의 낱말이 있어야 할 곳은 한 곳도 없다** — 계약에도(`V-1`), 화면에도(`V-5`), 문항 폴백에도. 전통의 어휘는 canon 에이전트의 *응답*에만, 출처가 붙은 채로 나타난다.

---

## IR-6 업무지시 — 2026-08-18

**이 라운드가 막는 것은 하나다 — `G-1`.** 나머지는 게이트 밖이므로 **완료 조건에 넣지 않는다.**

> **`INFRA-3`에 두 항목만 남았다** — ethos `G-1`과 terra `G-2`. **둘 다 닫혀야** 원칙 ③(*"실사용자 데이터는 `INFRA-3` 뒤에. 이 계획에서 가장 중요한 한 줄이다"*)이 해제된다. **둘은 서로를 기다리지 않는다.**

### 1. `G-1` — `FIELD_ENCRYPTION_KEY` 복구 확인. **막던 것이 없어졌다**

`E-KMS`가 서면서(Cloud KMS로 감싼 데이터 키를 풀고 production 첫 기동 성공) **`G-1`을 막던 것이 사라졌다. 지금 할 수 있다.**

#### 완료 기준 — **둘 다 봐야 한다**

| # | |
|---|---|
| ① | DB 백업 + `FIELD_KEY_WRAPPED`로 복구했을 때 **평문이 나온다** |
| ② | **KMS 키를 못 쓰면 안 나온다** |

> **②를 빠뜨리지 말 것.** *"평문이 나온다"*만 보면 **감싼 키가 실제로 감싸져 있는지 증명되지 않는다** — `ADR-0012`가 `_enc` 컬럼에서 겪은 것과 같은 종류다. 고정 문자열에서 파생한 키로도 ①은 통과한다.

#### 총괄이 코드를 읽고 확인한 것 — **모양은 이미 있다. 축이 다르다**

**새로 지을 구조가 아니다.** `scripts/pitr-drill.sh`가 판정 뒤에 무작위 키로 한 번 더 돌려 *"다른 키로도 통과했다 — 판정이 키를 검사하지 않는다. 이 리허설은 무효다"*로 끊는다. **②의 모양은 이미 서 있다.**

**바꿀 것은 무엇을 떼느냐다.**

| | 지금 리허설 | `G-1`이 요구하는 것 |
|---|---|---|
| 무엇을 바꿔 실패시키나 | `FIELD_ENCRYPTION_KEY` — **`LocalKeyProvider` 경로** | **KMS 접근** — `KMS_KEY_NAME`·`FIELD_KEY_WRAPPED` 경로 |
| 그래서 무엇이 증명되나 | **판정 스크립트가 키를 실제로 본다** | **감싼 키가 실제로 KMS에 감싸져 있다** |
| 어디서 돌았나 | 로컬 | **운영 백업본** |

`docs/runbook/backup.md`의 *"아직 없는 것"* 첫 줄이 이미 이 공백을 적어 두었다 — *"운영 백업본으로는 아직 돌리지 않았다. 그것이 E-3의 완료 조건이고, 통과 전에는 실사용자 데이터를 넣지 않는다."* **`G-1`은 그 줄을 지우는 일이다.**

**같은 문서 §복구 절차 1번(*"키를 먼저 확보한다"*)이 ②의 반대 방향이라는 점도 적어 둔다** — 절차는 키가 있는 경우를 적었고, `G-1` ②는 **키를 뗀 경우가 실패로 끝나는 것**을 본다. 두 줄이 한 문서에 함께 있어야 한다.

#### 보고

**통과 결과를 날짜와 함께 기록한다.** 총괄은 그 줄을 관측으로 받는다 — *"돌렸다"*는 회신이 아니라.

> **기록 자리를 `docs/runbook/backup.md`의 *실증 이력*으로 정한다.** 리허설 스크립트는 마지막 줄에서 `releases.md`를 가리키고 있었으나, **그 문서는 배포 기록이다** — 환경·리비전·마이그레이션·배포자 열을 가진 표라 리허설 결과가 들어갈 자리가 없다. **스크립트 쪽 문구를 고쳤다.**

#### `G-1` 처리 — **닫혔다** (2026-08-18)

> **산출물:** [`docs/runbook/backup.md` §실증 이력](runbook/backup.md) · `scripts/pitr-drill.sh`(KMS 경로로 갱신) · `apps/core-api/scripts/pitr-encrypt.ts`·`pitr-verify.ts`

**두 기준을 두 가지 다른 방식으로 실측했다.**

| 무엇을 돌렸나 | ① 평문이 나온다 | ② KMS 없이는 안 나온다 |
|---|---|---|
| `pitr-drill.sh` — 격리된 클러스터, `postgres:18` | 목표 시각 이후 행 없음 · `KMS_KEY_NAME`+`FIELD_KEY_WRAPPED`로 복호화 확인 | **감싼 값을 깨면 판정이 실패한다** — KMS가 자기가 감싸지 않은 값을 거절한다 |
| 실제 배포 컨테이너(`ethos-core-db`) — `pg_dump`/`pg_restore`로 완전 파괴 후 복구 | 복구 후 평문 일치 | **KMS 키 버전을 실제로 비활성화하니 `is not enabled`로 복호화 실패**, 재활성화 후 복구 |

**뒤의 것이 ②의 정확한 형태다.** 앞의 것은 *"판정이 KMS를 거치는가"*를 보고, 뒤의 것은 *"KMS 권한이 없으면 못 푸는가"*를 본다.

#### 지시서가 몰랐던 것 — **드릴이 죽은 경로를 검증하고 있었다**

`pitr-encrypt.ts`·`pitr-verify.ts`가 `LocalKeyProvider`를 계속 쓰고 있었다. **그 공급자는 `E-KMS` 이후 `NODE_ENV=production`에서 생성 자체가 거부된다**(`ADR-0012`) — 리허설이 **운영에서 존재할 수 없는 경로**를 확인하고 있었다는 뜻이다. 지시서는 *"어느 키를 떼느냐"*만 짚었고, **떼기 전에 이미 다른 키를 쓰고 있었다**는 것은 보지 못했다.

`KmsKeyProvider`로 바꾸고, 자기 검사도 `FIELD_ENCRYPTION_KEY` 무작위 교체 → **`FIELD_KEY_WRAPPED`를 깨뜨리는 방식**으로 옮겼다.

> **드릴이 이제 KMS·ADC 없이는 돌지 않는다**(`:?`로 두 환경변수를 요구한다). **의도한 것이다** — `G-1`이 검증하는 것이 KMS 경로이므로 로컬 키로 도는 통과는 의미가 없다. 다만 `PG-1`에서 *"판을 고정하면서 도커 없는 환경에서 못 돌게 됐다"*와 같은 종류의 대가이므로 적어 둔다.

**`INFRA-3`에서 ethos 몫은 이것으로 끝났다.**

### 2. 게이트 밖 — 이월분 셋. **`INFRA-3` 다음이다**

**총괄이 이 라운드에 코드를 읽고 확인했다. 셋 다 종전 그대로다.**

| # | 무엇 | 실측 | 성격 |
|---|---|---|---|
| **`X-5`** | 무학습 제공자 허용 목록 | `model-router.ts` 머리말에 *"애초에 모든 제공자가 무학습 정책을 만족해야 하기 때문이다"* **주석 한 줄뿐이다.** 검사 코드가 없다 | **실결함** — *"확인하지 않는다"* |
| **`E-15`** | `model_route` | `packages/db/migrations/core/0004_conversations.sql`에 컬럼은 있다. **읽거나 쓰는 TS 코드가 하나도 없다** | *"기록하지 않는다"* |
| **`E-16`** | `LlmClient`에 `provider` | `apps/core-api/src/llm/llm.client.ts:36` — `modelId`와 `complete` 둘뿐이다. **`provider`가 없다** | *"기록하지 않는다"* |

**셋은 한 덩어리로 읽힌다.** `X-5`가 *"이 제공자를 써도 되는가"*를 묻고, `E-16`이 **그 물음에 답할 필드**이며, `E-15`가 **어느 호출이 어디로 갔는지 남는 자리**다. `E-16` 없이 `X-5`를 검사하려면 `modelId` 문자열을 파싱해야 하는데, 그것은 제공자 어댑터를 갈아 끼울 때마다 깨진다 — **인터페이스 뒤에 둔 이유가 그것이었다**(`llm.client.ts` 머리말).

> **다만 `INFRA-3` 다음이다.** `G-1`과 섞지 않는다.

#### `X-5`·`E-16` 처리 — **닫혔다** (2026-08-18)

> **산출물:** `apps/core-api/src/llm/no-train.ts` · `LlmClient.provider` · `ModelRouter` 생성자 검사 · 시험 넷

**`INFRA-3`이 닫혀 순서 조건이 풀렸다.** 위 표가 *"셋은 한 덩어리"*라고 적은 그대로, **`E-16`을 먼저 세우고 그 필드로 `X-5`를 검사한다.**

| # | 무엇을 했나 |
|---|---|
| **`E-16`** | `LlmClient`에 **`provider: LlmProvider`**. `Mock`·`Failing`은 `'mock'`, `Vertex`는 `'vertex'` |
| **`X-5`** | `no-train.ts`에 허용 목록. **`ModelRouter` 생성자가 두 클라이언트의 `provider`를 검사하고, 목록에 없으면 던진다** |

#### 검사 자리를 생성자로 둔 이유

**호출부마다 부르는 검사는 새 호출부가 생기면 빠지고, 빠진 것을 아무도 알아채지 못한다.** LLM 호출은 전부 라우터를 지나므로, **생성자에 서면 *"목록에 없는 제공자는 애초에 닿지 못한다"*가 구조로 성립한다** — 총괄 §9.28이 LiteLLM에 기대한 성질을, 그 게이트웨이가 서기 전에 코드 안에서 먼저 얻는다.

**타입이 있는데도 실행 시점 검사를 두는 이유** — 타입은 우리 코드 안에서만 강제된다. 어댑터가 밖에서 오거나 `as`로 뚫리면 타입은 아무것도 막지 못하고, **그 경우가 정확히 `X-5`가 걱정하는 경우다.** 시험이 `as unknown as LlmProvider`로 그 상황을 만들어 확인한다.

#### 목록에는 근거를 함께 적는다

| 제공자 | 근거 |
|---|---|
| `vertex` | Google Cloud 생성형 AI 서비스 약관 — 고객 데이터를 모델 학습에 쓰지 않는 것이 기본값. **계약으로 재확인하는 것은 `runbook/security-checklist.md`의 항목이고 그것은 그대로 남는다** |
| `mock` | **제공자가 아니다** — 프로세스를 떠나지 않으므로 학습에 쓰일 입력 자체가 없다. 운영에서 `ETHOS_LLM=mock`은 별도로 금지된다 |

**이름만 있는 줄을 만들지 않는다.** 근거가 없으면 다음 사람이 같은 기준으로 다른 제공자를 넣을 수 없고, 넣거나 말거나가 된다 — **시험이 항목마다 근거 길이를 확인한다.**

#### 범위 — **`X-5`는 텍스트 축 하나다**

총괄 §9.29가 미디어 축을 **`X-6`으로 갈라 보류**했다. 여기서 묻는 것은 *"우리 입력을 학습에 쓰지 않는가"* 하나뿐이다.

#### `E-15`는 **하지 않았다**

`model_route`를 채우려면 `session.service.ts`의 `conversation_sessions` 삽입 경로에 라우터 사용량을 실어야 한다 — **LLM 배선이 아니라 세션 저장 경로의 일이고, 성격도 *"기록하지 않는다"*이지 실결함이 아니다.** 함께 묶으면 `X-5`의 diff가 세션 서비스까지 번진다.

**남은 것은 `E-15` 하나다.** `ModelRouter.usage`가 이미 `{task, tier, modelId, inputTokens, outputTokens, latencyMs}`를 모으고 있으므로, **재료는 다 있고 옮겨 싣는 일만 남았다.**

**시험 405건 통과**(11 skip). 새로 넷 — 목록 밖 제공자가 라우터를 만들지 못한다 · 사유가 고칠 곳을 말한다 · 항목마다 근거가 있다 · 배선된 둘은 통과한다.

#### `E-15` 처리 — **바로 이어서 닫았다** (2026-08-18)

> **산출물:** `IssuedQuestion.provider` · `SessionService.advance()` · 시험 둘
>
> **위 절의 *"하지 않았다"*는 그대로 둔다** — 분리해서 낸 판단은 맞았고, `X-5` diff가 세션 서비스로 번지지 않았다. **다음 걸음으로 옮겼을 뿐이다.**

**`ModelRouter.usage`를 쓰지 않았다.** 그 배열은 **라우터 인스턴스 하나에 전역으로 쌓인다** — 모듈 초기화 때 만들어져 모든 세션이 공유하므로, 거기서 읽으면 **다른 세션의 호출이 이 세션의 기록으로 들어간다.** `E-16`이 세운 `provider`가 이미 `IssuedQuestion`까지 따라오므로 **그 값을 쓰는 쪽이 맞다.**

| | |
|---|---|
| **모양** | `{ "vertex/gemini-2.5-pro": { "issued": 3, "fallback": 1 } }` — **`제공자/모델`별 누계** |
| `issued` | 그 모델이 만든 문장이 나갔다 |
| `fallback` | 생성이 실패해 검수된 폴백이 나갔다. **입력은 이미 그 제공자에 닿았으므로 `X-5` 감사에서는 이쪽도 접촉으로 센다** |
| 생성기 없음 | `none/fallback` — **문장이 밖으로 나간 적이 없다** |

**누계를 SQL에서 더한다.** 읽어서 더한 뒤 쓰면 같은 세션에 두 요청이 겹칠 때 한쪽이 사라진다.

#### 세 호출부를 한 자리로 모았다

답변·중간 요약 확정·첫 질문 셋이 **같은 `UPDATE ... SET fsm_state`를 각자 쓰고 있었다.** 경로 기록을 세 곳에 각각 붙이면 **한 곳이 빠지는 날 그 세션만 기록이 비고, 빈 것과 안 지나간 것이 구분되지 않는다.** `advance()` 하나로 모았다.

#### 시험을 쓰다 드러난 것

처음 쓴 시험의 생성기가 **번호만 바꾼 문장**을 냈다. 두 번째 호출이 `violations: ["duplicate"]`로 폴백됐다 — **중복 검증이 번호 차이를 같은 문장으로 본다.** 시험이 재려던 것은 경로 기록인데 중복 검증을 재고 있었으므로, 충분히 다른 문장 셋으로 바꿨다.

**시험 407건 통과**(11 skip). 새로 둘 — 질문마다 누계가 쌓인다 · 생성기가 없으면 `none/fallback`으로 남는다.

**이월 셋이 전부 닫혔다.**

### 3. 이 라운드에 ethos에서 닫힌 것

| | |
|---|---|
| **`E-KMS`** | Cloud KMS 구현 + **실측 통과**. **아홉 저장소 중 첫 production 기동** |
| **`INFRA-2`** | OIDC 배선 누락까지 잡고 배포 실행 |
| **`PG-1`** | PITR 드릴 판본 고정 완화 · pg18 마운트 경로 |

### 4. 결정 필요 — ethos가 정하지 않는다

| # | 무엇 | 주체 |
|---|---|---|
| **`B5`** | Dex/Keycloak 발급자 표면. **서명 백엔드는 이미 Cloud KMS로 섰으므로 급하지 않다** | 주관자 |
| **`A-6`** | 인건비 | ethos → afo 회신 (종전 대기 그대로) |

**`B5`는 `G-1`을 막지 않는다.**

---

## IR-8 업무지시 — 2026-08-20

> **총괄:** chofam · **정본:** [업무지시서 §42·§43](https://github.com/hs9147/chofam/blob/main/docs/work-orders.md) · [배포 가이드 `INFRA-14`](https://github.com/hs9147/chofam/blob/main/docs/deployment-guide.md)

### 순서가 있다 — ①이 ④를 막는다

`INFRA-11` 리허설이 ethos에서 결함 셋을 드러냈다(chofam §41.3 ④⑤⑥). 그중 **⑥이 절차의 구멍**이고, 그것을 메우지 않으면 `INFRA-14`는 반드시 그 자리에서 멈춘다.

| # | | 완료 기준 |
|---|---|---|
| **①** | **`deploy/README.md`에 `ethos_app` 비밀번호 설정 단계를 넣는다.** 마이그레이션 단계(28행) 바로 뒤 | **빈 DB에서 `deploy/README.md`만 따라가 앱이 `ethos_app`으로 붙는다** |
| **②** | **`docs/getting-started.md:273`의 사실 오류 정정** | 실제 파일과 문장이 일치한다 |
| ③ | **`rehearsal-issuer`의 production 가드를 서명 모드로 좁힌다** | 가드가 서명하는 경로에만 걸린다 |
| **④** | **`INFRA-14` 빈 상태 재구축** — ①이 들어간 뒤 | 문서 밖 명령 **0개**로 `INFRA-2`의 검증 통과 |

### ① — 값은 있는데 넣는 단계가 없다

```
deploy/docker-compose.yml:36   postgres://ethos_app:${APP_DB_PASSWORD}@core-db:5432/…
deploy/.env.deploy.example:16  APP_DB_PASSWORD=
마이그레이션 전체                 PASSWORD를 주는 줄이 없다
```

컨테이너 PG는 `scram-sha-256`이다. **`LOGIN`이 있어도 비밀번호가 없으면 붙지 못한다.** 리허설에서는 손으로 `ALTER ROLE`을 넣어 풀었고 **그것이 절차가 되지 못했다.**

**쓸 것은 이미 있다** — `docs/getting-started.md:277-281`의 두 줄과 같은 것이되 값은 `$APP_DB_PASSWORD`다.

### 마이그레이션 비대칭은 고치지 않는다

**총괄이 두 파일을 다 열어 확인했다. 갈린 것은 순서와 배치뿐이고 결과는 같다.**

| | core | community |
|---|---|---|
| 역할 생성 | `0001_types.sql` | `0002_app_role.sql` |
| **`LOGIN`** | **`0013_app_role.sql:10`** | `0002` |
| 함수 실행 | `0013` 일괄 | **`0003`에서 함수별로** — `PUBLIC` 회수 후 직접 |
| 비밀번호 | 없음 | 없음 |

**`LOGIN`은 양쪽 다 준다.** 함수 권한도 갈리지 않는다(`0003:51-54`).

> **적용된 마이그레이션은 이력이므로 고쳐 쓰지 않는다.** 표기를 맞추려고 `0001`·`0013`을 다시 쓰면 이미 돈 데이터베이스와 파일이 어긋난다. **비대칭은 그대로 둔다** — 대신 그 때문에 문서가 틀렸으니 ②로 문서를 고친다.

### ② — 틀린 문장

`docs/getting-started.md:273`이 *"마지막 마이그레이션(0013)이 `ethos_app` 역할을 만든다"*고 적었다. **만드는 것은 `0001`(core)·`0002`(community)이고 `0013`은 권한을 준다.**

### ③ — ethos가 정한다

`rehearsal-issuer`의 production 가드가 `EXTERNAL_ISSUER` 모드까지 막아 리허설이 일회성 컨테이너에서 `NODE_ENV`를 내려 돌았다(chofam §41.4). **가드의 이유는 *"이 프로세스가 서명한 토큰으로 운영 API가 열리면 인증이 없는 것과 같다"*인데, `EXTERNAL_ISSUER`는 서명하지 않는다** — 서버를 띄우지 않고 신원만 연결한다.

**가드를 좁히는 것이 맞아 보이지만 판단은 ethos 몫이다.** 좁히지 않기로 하면 그 이유를 적는다.

---

## IR-9 업무지시 — 경계와 메일 (2026-08-20)

> **총괄:** chofam · **정본:** [society 10차 회신](https://github.com/hs9147/chofam/blob/main/docs/society-answer-10.md) · [관계도 §5](https://github.com/hs9147/chofam/blob/main/docs/ecosystem-map.md)

### 주관자 확정 둘

> *"mentor, afo, ethos, terra는 society를 통한 계약을 통해 사용자에게 과금, 메일 수행."*

**ethos는 자체 사용자 앱을 가진 제품이면서 동시에 에이전트다**(`apps/web`). 그래서 *"사용자"*가 둘이라 총괄이 물었고, 답이 왔다.

| # | 확정 |
|---|---|
| **①** | **경계를 긋는다** — 에이전트로 불린 몫만 society 원장으로. **자체 앱 크레딧은 남는다** |
| **②** | **메일은 chofam `/api/mail`로 통일** — 자체 SMTP를 걷어낸다 |

### 할 것 셋

| # | | 완료 기준 | 언제 |
|---|---|---|---|
| **①** | **A2A 경로의 차감을 society `/ledger/consume`으로 돌린다.** 자체 앱 경로는 그대로 | 같은 사용자가 **앱으로 쓰면 로컬 크레딧이, society가 부르면 society 원장이** 줄어든다 | **society IR-9 ①이 선 뒤** |
| **②** | **`SESSION_COST` 상수를 지운다** | ethos 코드에 가격이 없다 | ① 뒤 |
| **③** | **자체 SMTP를 걷어내고 chofam `/api/mail`로 보낸다** | `SMTP_URL` 경로가 사라진다 | **지금 할 수 있다** |

### ①②는 ethos가 이미 그 자리를 표시해 두었다

> `credit.service.ts:33` — *"원장이 society로 가면 이 표도 함께 가고, **그때 `consume`이 원격 호출로 바뀔 뿐**."*

**그 문장대로다.** 다만 **바뀌는 것은 `consume`만이 아니다** — A2A로 들어온 것과 앱에서 들어온 것을 **가르는 자리**가 필요하다. 지금은 `a2a.service.ts`가 `SessionService`를 그대로 부르고, `SessionService`가 `credits.consume`을 부른다(`session.service.ts:88`). **그 사이에 갈림이 없다.**

**어디서 가를지는 ethos가 정한다.** 총괄이 요구하는 것은 결과 하나다 — **같은 세션이 두 원장에서 빠지지 않는다.**

### 지금 이중으로 빠지고 있지는 않다

**확인했다.** ethos `consume`은 자기 DB만 건드리고 **society `/ledger/consume`을 부르는 곳이 없다.** 문제는 이중 과금이 아니라 **같은 가격표가 두 곳에 있는 것**이다(society `ledger.ts:21`이 *"ethos `credit.service.ts`의 `SESSION_COST`를 그대로 옮긴 값"*이라고 적어 두었다).

> **복제를 허용하는 기준은 "중요한가"가 아니라 "어긋나면 드러나는가"다.** society가 기각 사유에 적은 그대로다 — *"가격은 어긋나도 조용하고 돈이 잘못 빠진다."* **②가 그것을 닫는다.**

### ③은 지금 된다

**mentor가 이미 쓰는 경로다** — `bootstrap.ts:220-222`가 `CHOFAM_MAIL_URL`(기본 `https://cho-fam.com/api/mail`)로 보낸다. **ethos만 `notifications/notifier.ts:51`에서 자체 SMTP로 갈라져 있다.**

> **`SMTP_URL`이 없으면 `LogNotifier`로 떨어지는 지금 구조는 유지할지 ethos가 정한다** — 개발에서 메일 서버를 강제하지 않으려던 것이고, 그 이유는 chofam 메일 API로 바꿔도 그대로 성립한다.

### 순서

**③ → (society ①) → ① → ②.** ③만 지금 독립이다.

### IR-9 보충 — 앱의 모양이 정해졌다 (2026-08-20)

> **주관자 확정:** *"society 앱은 메신저인 society, guild, mentor, afo, ethos를 메뉴로 갖는다. 각 메뉴는 사용자 개인으로 접근하고, 파티는 society를 통해 mentor, afo, ethos, terra와 협업한다."*
> **정본:** [업무지시서 §44](https://github.com/hs9147/chofam/blob/main/docs/work-orders.md)

**IR-9에 더할 일은 없다.** 다만 `apps/web`의 앞날이 정해졌으므로 적어 둔다.

| | |
|---|---|
| **`apps/web`** | **메뉴 하나가 된다.** 그리는 것은 slime이고(`I-1`), 껍데기는 `ADR-1`·`B5`가 서야 생긴다 — **둘 다 주관자 미결이다.** 그 전까지 지우지 않는다 |
| **파티 경로** | society가 `delegated`로 부른다(`gateway.ts:63`) — **지금 그대로다** |
| **개인 경로** | `apps/web` 사용자. **크레딧은 여기 남는다**([10차 회신](https://github.com/hs9147/chofam/blob/main/docs/society-answer-10.md)의 경계) |

### `MyData`를 총괄이 표시해 둔다

[사용자 경로 검토 §3.1](https://github.com/hs9147/chofam/blob/main/docs/user-path-review.md)이 적은 것이다.

> *"`MyData`가 특히 걸린다 — 내 데이터를 열람·내려받는 자리는 **행위가 아니라 권리**다."*

**slime이 메뉴를 어떻게 표현할지 정하면**(slime IR-10 ②) **`MyData`가 그 안에 담기는지 ethos가 확인한다.** 담기지 않으면 그 사실을 적는다 — **권리를 제공하는 자리가 껍데기 바깥에 남는 것은 결함이 아니라 결정이어야 한다.**

**지금 할 것은 없다.** slime이 정하기 전이다.

### IR-9 추가 — 발급자 확정. **ethos가 본이다** (2026-08-20)

> **주관자 확정:** *"최적안 진행"* — `B5` = **Identity Platform** · `ADR-1` 축 가 = **안 A**
> **정본:** [업무지시서 §47](https://github.com/hs9147/chofam/blob/main/docs/work-orders.md)

### ethos에 요구되는 작업이 없다 — 그리고 그 이유가 값이다

**총괄이 검증자 넷을 실측했다. ethos만 표준이다.**

```
apps/core-api/src/auth/oidc.verifier.ts:136-144
  발급자 URL만 알고 시작 → /.well-known/openid-configuration → jwks_uri → 키
```

| 저장소 | 어떻게 찾나 | |
|---|---|---|
| **ethos** | **디스커버리 → `jwks_uri`** | ✅ **본으로 지정됐다** |
| a_guild | `OIDC_JWKS_URL` 설정 + `jose` | 🟡 된다 (값을 손으로 맞춘다) |
| society | `${issuer}/keys` — 경로를 지어냄 | ⛔ **깨진다** |
| afo | 정적 JWKS | ⛔ **낡는다** |

**society·afo 지시가 ethos `oidc.verifier.ts`를 본으로 지목했다** — 디스커버리 1회, `jwks_uri` 캐시, 키 캐시와 재조회 간격이 따로.

> **`INFRA-11` §4에서 ethos가 `UPSTREAM_UNAVAILABLE`로 떨어졌던 그 자리가 이것의 반대편이었다** — 발급자에 표지가 없어 **표준 검증자가 길을 잃었다.** ethos가 표준이었기 때문에 **발급자의 결함이 드러났다.** 지어낸 경로를 썼으면 그때 통과하고 지금 깨졌을 것이다.

### 확인만 한다

| # | | |
|---|---|---|
| ① | **Identity Platform의 디스커버리 문서를 실제로 읽는지 `INFRA-5`에서 확인** | 코드는 바뀌지 않는다. **되는지 보는 것이 전부다** |

### 안 A 확정 — ethos에 미치는 것

**society가 slime `core`를 안는다.** ethos는 **파티 경로에서 지금 그대로 `delegated`로 불린다**(`gateway.ts:63`). **바뀌는 것이 없다.**

**IR-9의 나머지도 그대로다** — `(에이전트, mode)` 표(society) 뒤에 A2A 차감 이관, 그리고 메일 통일(지금 가능).

### IR-9 갱신 — **①이 열렸다.** society 표가 섰다 (2026-08-20)

> **총괄이 society를 열어 확인했다.** IR-9 ①의 선행이 끝났다.

```
society/migrations/023_agent_price.sql          (에이전트, mode) 가격표
society/src/ledger.ts:197·209                   consume이 agentRef를 받는다
```

**IR-9 ①(A2A 경로의 차감을 society `/ledger/consume`으로)을 막던 것이 없어졌다.**

| # | | 상태 | 완료 기준 |
|---|---|---|---|
| **①** | **A2A 경로 차감을 society로.** 자체 앱 경로는 그대로 | 🟢 **열렸다** | 같은 사용자가 **앱으로 쓰면 로컬 크레딧이, society가 부르면 society 원장이** 줄어든다 |
| ② | **`SESSION_COST` 상수를 지운다** | ① 뒤 | ethos 코드에 가격이 없다 |
| **③** | **자체 SMTP → chofam `/api/mail`** | ⬜ **아직이다** | `SMTP_URL` 경로가 사라진다 |

### ①에 `agentRef`를 함께 넘긴다

**society가 `consume`에 `agentRef`를 받도록 열어 두었다**(`ledger.ts:209`). **그것을 넘기지 않으면 society가 어느 에이전트인지 모르고, 가격표가 서 있어도 값을 고를 수 없다.**

> **society가 `SESSION_COST`를 아직 지우지 않은 이유가 그것이다** — `ledger.ts:33`이 적었다: *"**지우는 시점은 ethos가 `agentRef`를 넘기기 시작한 뒤다.**"* **①이 society의 ②를 푼다.**

### ②는 ①과 같은 커밋이 아니어도 된다

**총괄 권고 — 나눠서 한다.** ①이 돌기 시작하고 **society 원장에서 차감이 실제로 찍히는 것을 본 뒤** ②를 한다. 같이 하면 **틀렸을 때 되돌릴 자리가 두 곳이 된다.**

### ③이 아직 남아 있다 — 지금 할 수 있다

```
apps/core-api/src/notifications/notifier.ts:51   const url = process.env.SMTP_URL
```

**mentor가 이미 쓰는 경로다**(`bootstrap.ts:220-222` → `CHOFAM_MAIL_URL`). **①②와 아무 순서 관계가 없으므로 먼저 해도 된다.**

> **`SMTP_URL`이 없을 때 `LogNotifier`로 떨어지는 구조를 유지할지는 ethos가 정한다** — 개발에서 메일 서버를 강제하지 않으려던 것이고, **그 이유는 chofam 메일 API로 바꿔도 그대로 성립한다.**

### 그 밖 — 바뀐 것이 없다

| | |
|---|---|
| **발급자 검증** | **바꿀 것이 없다.** `oidc.verifier.ts`가 표준 디스커버리이고, **society·afo가 ethos를 본으로 고쳤다** |
| §42 ①③ | 끝났다 |
| `INFRA-14` | ①(비밀번호 절차)이 들어갔으니 **이제 돌 수 있다** |

### IR-9 갱신 ② — 이름이 섰다. 남은 셋은 그대로 (2026-08-20)

> **`INFRA-11` 완료** — [§49](https://github.com/hs9147/chofam/blob/main/docs/work-orders.md)

| | |
|---|---|
| **`ethos.decision.v1`** | **`registered`** · `https://ethos.cho-fam.com/a2a` · `signals: []` |

**`signals`가 빈 배열이다** — 프로브와 발급 검사기가 같은 카드를 봤고 **지적이 없었다.**

> **`INFRA-11` §4 리허설에서 ethos 왕복이 `EXTERNAL_ISSUER` 우회로 돌았던 것을 기억해 둔다.** 그때 막았던 것이 `B5`였고, **`B5`가 Identity Platform으로 닫혔다** — 정상 로그인 왕복은 `INFRA-5`에서 처음 선다.

### 남은 셋 — 상태 그대로다

| # | | 상태 |
|---|---|---|
| **①** | A2A 차감을 society `/ledger/consume`으로 (**`agentRef` 함께**) | 🟢 **열렸다** — society `023` + `ledger.ts:209` |
| ② | `SESSION_COST` 상수 삭제 | ① 뒤 |
| **③** | 자체 SMTP → chofam `/api/mail` | 🟢 **지금** — `notifier.ts:51`이 그대로다 |
| ④ | `INFRA-14` | 🟢 §42 ①이 들어갔으니 돈다 |

**③이 가장 싸다.** ①②와 순서 관계가 없고 mentor가 이미 쓰는 경로다.

### society가 이름을 옮긴다 — ethos에 미치는 것

**society `IR-11`이 `*.chofam.ans` → 등재 이름으로 옮긴다.** ethos 쪽 코드는 그 이름을 읽지 않으므로 **바뀌는 것이 없다** — 다만 **①에서 `agentRef`를 넘길 때 어느 이름을 쓸지는 society가 정한 것을 따른다.**

> **지금 넘기기 시작하면 `*.chofam.ans`를, 옮긴 뒤면 `ethos.decision.v1`을 쓴다.** **society와 맞추는 것이 ①의 일부다** — 혼자 정하지 않는다.

---

## IR-9 ③ 정정 — 계약이 chofam의 것과 셋이 달랐다 (2026-08-20)

**자체 SMTP를 걷어낸 것은 맞다. 그런데 나가는 쪽이 chofam 메일 API가 받는 모양이 아니었다** — 그대로 두면 `SMTP_URL`은 사라지고 **메일은 한 통도 나가지 않는다.**

| | 보내던 것 | chofam이 받는 것 | 결과 |
|---|---|---|---|
| **경로** | `POST /api/mail` | `POST /api/mail/**send**` (`routes/mail.js:15`) | **404** |
| **인증** | `Authorization: Bearer` | **`x-api-key`** (`middleware/apiKeyAuth.js`가 읽는 헤더는 이것 하나) | **401** `invalid_api_key` |
| **본문** | `{ to, subject, text }` | `{ to, templateKey, location, dynamicData }` (`mailService.dispatch`) | **400** `templateKey_required` |

**셋 다 고쳤다.** 구조·시간제한·오류 처리(주소를 오류에 싣지 않는다)·production 기본값은 그대로 두었다.

### 시험이 통과하고 있었다 — 그것이 요점이다

**시험이 띄운 서버가 무엇이든 200으로 받았다.** 실제 HTTP 서버를 띄운 것은 옳았지만, **그 서버가 상대의 계약을 모르면 "우리가 보내는 모양을 우리가 확인"할 뿐이다.** 이제 경로·`x-api-key`·`templateKey`를 시험이 본다.

> **`§48`의 계열이다** — 코드에는 있는데 도달하지 않는 상태. 거기서는 옛 이미지였고, 여기서는 **상대가 받지 않는 모양**이었다.

### 문면이 chofam으로 옮겨간다

chofam 메일 API에 제목·본문을 실어 보내는 경로가 **없다.** 그래서 `MESSAGES`가 `TEMPLATE_KEYS`가 됐다.

| 알림 | `templateKey` | `dynamicData` |
|---|---|---|
| 회고 리마인드 | `ethos_review_due` | `{ link: {APP_BASE_URL}/decisions }` |
| 크레딧 만료 | `ethos_credit_expiring` | `{ link: …/credits }` |
| 내보내기 준비 | `ethos_export_ready` | `{ link: …/settings/data }` |

**ADR-0014의 *"본문에 결정 내용을 넣지 않는다"*가 이제 두 저장소가 함께 지키는 규칙이다** — ethos는 `ref`를 싣지 않는 것으로, chofam은 템플릿이 `link` 밖의 값을 요구하지 않는 것으로.

### 키를 production 필수로 올렸다

`CHOFAM_MAIL_TOKEN` → **`CHOFAM_MAIL_API_KEY`**, 그리고 **없으면 production 기동을 거부한다.**

**«설정을 잊을 수 있으면 안 된다»가 주소에만 걸려 있었다.** 알려진 주소로 나가더라도 키가 없으면 chofam이 전부 401로 거절한다 — 주소만 챙기고 키를 잊으면 그 원칙이 반만 지켜진다. **매 발송이 실패하는 것보다 기동에서 멈추는 편이 빨리 드러난다.**

### 검증

```
notifier.test.ts  12/12   경로·x-api-key·templateKey·link·탈퇴/부재·거절·주소 비노출·키 없는 production
core-api 전체    415/415   (redis 11 skip)
```

### 총괄에게 — chofam 쪽 등재가 남았다

**코드가 맞아도 템플릿 셋이 chofam `mail_templates`에 없으면 `mail_template_not_found`로 던진다.** [업무지시서 §49.2](https://github.com/hs9147/chofam/blob/main/docs/work-orders.md)에 몫으로 적혀 있다 — 템플릿 등재 + `MAIL_API_KEYS`에 ethos 키 발급.


### IR-9 확인 — **ethos는 고칠 것이 없다** (2026-08-20)

> **총괄이 society `/ledger/consume` 경로를 실제로 따라가 확인했다.**

**`agentRef()`가 정확했다** — `a2a.service.ts:145-152`의 주석이 처음부터 *"등재 이름을 쓴다"*로 적었고, `ANS_NAME = 'ethos.decision.v1'`을 보낸다.

**깨지는 쪽은 society였다.** `registerPrice`(운영자 등재 경로)는 `agentRef`를 `participant.id`(UUID)로 다루는데, `/ledger/consume`은 그 같은 함수(`registeredPrice`)로 **ethos가 보낸 ANS 이름 문자열**을 조회한다 — `agent_price.agent_ref`가 `uuid` 컬럼이라 형이 안 맞아 죽는다.

**지시가 society [IR-12](https://github.com/hs9147/society-v26/blob/main/docs/work-order.md)로 나갔다** — 조회를 `ans_name`으로 바꾸는 한 줄. **ethos 쪽 코드·시험은 그대로 둔다.**

> **`SOCIETY_AGENT_REF`를 임시로 바꿔 우회하지 않는다.** society의 조회가 고쳐지면 지금 코드가 그대로 맞는다 — 우회는 고친 뒤 되돌릴 것을 하나 더 만든다.
