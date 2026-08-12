# Agent Card 규격 적용 — ethos

> 규격은 **chofam이 Phase 0에 낸다.** **규격은 git이 아니라 chofam이 서빙한다** — [ANS 규격](https://cho-fam.web.app/ans/spec) · [Agent Card 규격](https://cho-fam.web.app/ans/card-spec) · [규범적 어휘](https://cho-fam.web.app/ans/v1). 각 페이지에서 Markdown으로 내려받는다 (`/ans/ans-spec.md` · `/ans/agent-card-spec.md`). 이 문서는 **ethos에 적용되는 부분만** 적는다.
> **기준일:** 2026-08-05
> **대상 작업:** [업무지시서](work-order.md) **E-4** — Agent Card + A2A 엔드포인트

---

## 0. 지시서가 이미 정한 것

[업무지시서 §2.3](work-order.md)의 표면 표가 정본이다. 여기서 바꾸지 않는다 — 크레딧 차감, 잔액 노출 범위, 재시도 주체, 멱등(Task ID), 안전 게이트 매핑, 속도 제한은 전부 그쪽에 있다.

| 항목 | 값 |
|---|---|
| ANS 이름 | `ethos.decision.v1` |
| 전송 바인딩 | JSON-RPC 2.0 |
| **호출 신원** | **사용자 대리** — Dex 토큰, 클레임은 `iss`·`sub`·`aud`·`exp`만 |
| skill | 결정 세션 자문 — 기준·가정 명료화 질문 |
| 만들지 않는 것 | **판정 반환 skill** |

**A2A 버전은 지시서의 `v1.0.1`이 맞다.** chofam 규격 v1.0이 `0.3.0`으로 적었던 것은 [설계 §5의 v2.3 주의](https://github.com/hs9147/chofam/blob/main/docs/ans-a2a-design.md)를 못 보고 옮긴 오류이며 **규격 v1.2에서 정정됐다.** 전송 바인딩 선언도 0.x의 `preferredTransport`가 아니라 v1.0.1의 `supportedInterfaces[]`다.

---

## 1. 규격이 추가로 요구하는 것 — 셋

### 1.1 모든 skill에 분류 태그를 붙인다

**A2A는 skill의 성격을 표준 필드로 말해 주지 않는다.** 태그가 없으면 호출자는 설명문을 읽어 부작용 유무를 짐작해야 한다.

| 태그 | 뜻 | ethos |
|---|---|---|
| `chofam:kind/advisory` | 자문 — 판단 재료를 돌려준다. 부작용 없음 | **결정 세션** |
| `chofam:kind/query` | 조회 — 저장된 사실을 읽어 돌려준다 | 없음 |
| `chofam:kind/action` | 실행 — 상태를 바꾼다 | **없음** |

**ethos에는 실행성 skill이 없으므로 전용 요구(E1~E5)가 걸리지 않는다.**

> **분류가 §2.1의 원칙과 같은 방향이다.** 결정 세션이 `advisory`인 것은 **판단 재료를 돌려줄 뿐 답을 대신 내리지 않는다**는 뜻이고, 판정 반환 skill이 있었다면 그것은 `advisory`로 분류될 수 없었다. **분류가 원칙을 노출 표면의 사실로 만든다.**

### 1.2 ANS 이름을 `capabilities.extensions[]`에 담는다

**소유권 증명이 이 필드에 걸린다.** ANS 심사와 프로브가 카드를 읽어 `params.name`이 등록명과 같은지 본다.

```json
"capabilities": {
  "extensions": [
    { "uri": "https://cho-fam.web.app/ans/v1", "required": false,
      "params": { "name": "ethos.decision.v1" } },
      { "uri": "https://cho-fam.web.app/hire/v1", "required": false,
        "params": { "unitPrice": 0 } }
  ]
}
```

`uri`는 고정값이고 그 주소가 실제로 규범적 어휘를 서빙한다. `required: false` — ANS를 모르는 표준 클라이언트도 이 카드를 쓸 수 있어야 한다.

> **이름을 그만 쓰려면 카드에서 빼지 않는다.** 조용히 빼면 `card_mismatch` 신호만 붙고 호출자는 이유를 모른다. chofam에 tombstone을 요청한다.

### 1.3 카드는 **도메인 루트**에 있다

`https://<ethos 호스트>/.well-known/agent-card.json`

well-known URI는 오리진 기준으로 정의되므로(RFC 8615) **A2A endpoint 경로 아래가 아니다.** `url`이 `https://ethos.internal/a2a`여도 카드는 `https://ethos.internal/.well-known/agent-card.json`이다. **ANS 프로브는 이 자리만 본다.**

- 인증 없이 읽히게 한다 — **카드에는 크레딧·잔액이 담기지 않으므로 공개해도 무방하다**
- 프로브가 주기적으로 읽으므로 캐시 헤더를 길게 두지 않는다

---

## 2. 카드 템플릿

`url`과 skill 설명만 실제 값으로 바꾸면 된다.

```json
{
  "protocolVersion": "1.0.1",
  "name": "Ethos Decision",
  "description": "결정 세션을 진행해 기준과 가정을 명료화한다. 판정을 반환하지 않는다.",
  "url": "https://ethos.internal/a2a",
  "supportedInterfaces": [
    { "url": "https://ethos.internal/a2a", "protocolBinding": "JSONRPC" }
  ],
  "version": "1.0.0",
  "provider": { "organization": "CHOFAM", "url": "https://cho-fam.com" },
  "capabilities": {
    "extensions": [
      { "uri": "https://cho-fam.web.app/ans/v1", "required": false,
        "params": { "name": "ethos.decision.v1" } },
      { "uri": "https://cho-fam.web.app/hire/v1", "required": false,
        "params": { "unitPrice": 0 } }
    ]
  },
  "defaultInputModes": ["text/plain"],
  "defaultOutputModes": ["text/plain"],
  "securitySchemes": {
    "userBearer": { "type": "http", "scheme": "bearer", "bearerFormat": "JWT",
      "description": "Dex 발급 사용자 토큰. iss·sub·aud·exp만" }
  },
  "security": [{ "userBearer": [] }],
  "skills": [
    { "id": "decision-session", "name": "결정 세션 자문",
      "description": "기준·가정을 되묻고 정리한다. input-required로 질문을 되돌린다.",
      "tags": ["chofam:kind/advisory", "chofam:scope/party"] }
  ]
}
```

> **`input-required` 왕복은 카드에 선언할 것이 없다.** 지시서 §2.2대로 질문 FSM이 A2A Task 상태와 그대로 맞물리므로 **별도 필드가 필요 없다** — Task 상태 전이는 프로토콜이 이미 갖고 있다.

---

## 3. 자가 점검

```bash
curl -sO https://cho-fam.web.app/ans/verify-agent-card.sh
chmod +x verify-agent-card.sh
./verify-agent-card.sh https://ethos.internal ethos.decision.v1
```

첫 인자는 **오리진**(도메인 루트)이지 A2A endpoint 경로가 아니다.

---

## 4. 완료 기준

지시서 §2.3의 완료 기준이 정본이다 — **Task 왕복 성공.** 아래는 그중 카드에 해당하는 부분이다.

| | 확인 | 점검기가 보는가 |
|---|---|---|
| V1 | 인증 없이 `200`, 유효한 JSON | ✓ |
| V2 | 모든 skill이 `chofam:kind/*`를 정확히 하나 | ✓ |
| V3 | 노출 범위 | 분류만 보여 준다 — 판단은 ethos 몫 |
| V4 | 실행성 요구 | **해당 없음** |
| V5 | 확장이 `ethos.decision.v1`을 담는다 | ✓ |
| V6 | `securitySchemes` 선언됨 | ✓ |
| V7 | **Task 왕복 성공** | **아니오** — society가 부를 때 난다 |

**카드 게시는 완료가 아니다.** 자가 점검 통과는 *회신할 준비가 됐다*는 뜻이다.

**E-4의 착수 조건은 LLM 실호출 성공이다**(지시서 §0). 카드를 먼저 게시하고 내용을 나중에 채우지 않는다 — 그 판단은 이미 내려져 있다.

---

## 5. 회신할 것

| | |
|---|---|
| 오리진 | 카드가 있는 도메인 루트 |
| A2A endpoint | 카드의 `url` |
| 자가 점검 결과 | 통과 화면 |

**`apply`를 부르지 않는다.** ANS 등재는 chofam이 한다 — [공개 등록 절차](https://cho-fam.web.app/ans/)는 외부 등록자를 위한 것이다.

**1차에는 society가 배포 설정의 고정 목록으로 endpoint를 안다** — ANS는 GCP에 있고 1차는 자체 서버다. 그래도 **카드의 `url`은 정확히 유지한다**. 부정확하면 프로브가 `endpoint_unreachable`을 붙인다.

---

## 6. 등록과 공인

`ethos.decision.v1`은 **최초 공인 에이전트 6종 중 하나다**([설계 §12](https://github.com/hs9147/chofam/blob/main/docs/ans-a2a-design.md)).

### 6.1 등록 — 심사에 합격해야 이름이 선다

**심사가 보는 것은 주장대로 실제로 되는가다** — 이름 형식·카드 도달성·소유권에 더해, **카드에 적힌 skill이 실제로 그렇게 응답하는지**를 Task 왕복으로 확인한다. 불합격이면 이름이 서지 않는다.

`resolve`가 이름을 endpoint로 푸는 것이 위임의 시작점이므로, **거기 선 이름은 최소한 그 카드대로 동작한 적이 있어야 한다.**

> **ethos는 심사 왕복에서 `input-required`가 난다.** 결정 세션은 한 번에 `completed`로 끝나지 않으므로, 심사자가 질문을 받아 답해야 왕복이 완결된다. **그것이 카드가 주장한 대로다** — 심사가 확인하는 것이 정확히 그 점이다.

### 6.2 공인 — chofam family가 수행하는 유료 검증

| | 등록 `registered` | 공인 `certified` |
|---|---|---|
| 비용 | 무료 | **공인 수수료** |
| 검증 주체 | ANS 심사 | **chofam family** |
| 성격 | **자격** — 통과해야 이름이 선다 | **부가 서비스** — 없어도 이름은 선다 |
| 기간 | 무기한 | **기간제** — 만료하면 등록으로 내려온다 |

등록 심사가 **카드에 적힌 것이 되는지**를 본다면, 공인은 **카드에 적히지 않은 것이 없는지**까지 본다 — C1 선언되지 않은 부작용, C2 인증 경계, C3 오류 동작, C4 운영 주체, C5 멱등·감사 증적.

**C1이 핵심이다.** 분류 태그는 자기 신고이고 등록 심사는 신고한 대로 되는지만 본다. **신고하지 않은 부작용은 등록 심사가 잡지 못한다.**

**공인은 품질 보증이 아니다.** "chofam family가 이 범위를 이 시점에 검증했다"는 사실 진술이며, ANS는 여전히 "믿을 만한가"를 답하지 않는다. 유료 검증의 이해충돌은 방어 넷으로 막는다 — 범위·시점 공개, **신호는 등급과 무관**, 기간제, 불합격도 기록.

**최초 공인은 자기 검증이다 — 감추지 않는다.** 검증 주체가 내부임이 `resolve`의 `verifier`에 실리고, **패밀리에는 수수료를 받지 않는다.**

> **ethos의 원칙과 같은 성질이다.** ethos가 "답을 대신 내리지 않는다"로 판정 반환을 거부한 것처럼, ANS의 공인도 **판정이 아니라 무엇을 언제 봤는지의 진술**이다. 둘 다 판단을 상대에게 남긴다.

---

## 7. 규격 v1.4 — 태그 한 줄과 단가 한 줄

> **[Agent Card 규격 v1.4](https://cho-fam.web.app/ans/card-spec)가 요구 둘을 세웠다.** 둘 다 **없으면 등재 심사에서 떨어진다** — chofam 발급 검사기가 `R10`·`R11`로 기계 확인한다.
> **구조는 바뀌지 않는다.** 표준이 이미 가진 자리에 얹는다.

### 7.1 대상 선언 — `chofam:scope/party` (R10)

**모든 skill이 `chofam:kind/*` 하나와 함께 이 태그를 갖는다.**

```json
"tags": ["chofam:kind/advisory", "chofam:scope/party"]
```

*"모든 에이전트는 파티 대상"*은 **패밀리 안에서만 통하던 전제**다. 외부 에이전트는 그 합의를 공유하지 않고 **카드가 게시하는 전부**이므로, 개인 단위만 이해하는 상대가 파티 채널에 들어오면 **파티가 값을 치렀는데 산출은 개인에게 귀속된다.**

### 7.2 고용료 단가 — `hire/v1` 확장 (R11)

**ANS 이름과 같은 자리를 쓴다.** 새 기계장치가 없다.

```json
"capabilities": {
  "extensions": [
    { "uri": "https://cho-fam.web.app/ans/v1", "required": false,
      "params": { "name": "ethos.decision.v1" } },
    { "uri": "https://cho-fam.web.app/hire/v1", "required": false,
      "params": { "unitPrice": 0 } }
  ]
}
```

**`unitPrice`는 양의 정수이고 단위는 크레딧이다.** 실화폐를 싣지 않는다.

> **위의 `0`은 자리 표시이고 그대로 두면 떨어진다.** 값은 **ethos가 정한다** — 규격은 크기를 판정하지 않고, 비싼지 싼지는 고용하는 쪽이 본다. 어휘는 [`/hire/v1`](https://cho-fam.web.app/hire/v1)에 있다.

**카드는 제시가이지 계약이 아니다.**

| | 어디 | 누가 | 언제 바뀌나 |
|---|---|---|---|
| 제시가 | 카드의 이 확장 | **ethos 자신** | 언제든 |
| **정본** | **society 고용 계약** | society | **바뀌지 않는다** — 계약이 선 뒤에는 |

**계약이 선 뒤에 카드를 고쳐도 그 계약의 단가는 변하지 않는다** — 이 선이 없으면 고용 중에 단가를 올릴 수 있다.

### 7.3 확인

```bash
curl -sO https://cho-fam.web.app/ans/verify-agent-card.sh
chmod +x verify-agent-card.sh
./verify-agent-card.sh https://<오리진> ethos.decision.v1
```

**`V8`(대상 선언)과 `V9`(고용료 단가)가 새로 나온다.** 자가 점검과 발급 검사기의 판정은 같다 — 여기서 통과하면 등재에서도 통과한다.
