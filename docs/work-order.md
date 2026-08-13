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
| **잔액 노출** | **상세는 발의자에게만.** 채널에는 **사유 없는 중단 표시**만 남긴다 — 채널은 여러 사람이 보는 곳이고 **잔액 부족은 개인의 재무 상태**다([society 2차 질의 Q2-5](https://github.com/hs9147/society/blob/main/docs/work-order-inquiry-2.md)) |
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
