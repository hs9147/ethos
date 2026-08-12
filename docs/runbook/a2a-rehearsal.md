# A2A 왕복 리허설 (IR-1)

> **`ETHOS_LLM=mock`만으로는 왕복이 돌지 않는다.** 호출 신원이 Dex 토큰이라 발급자가
> 없으면 endpoint가 `503 UPSTREAM_UNAVAILABLE`로 **닫혀 있다** — 인증 없이 여는 대신
> 아예 닫는 쪽을 골랐기 때문이다. 리허설에는 발급자 역할이 하나 더 필요하다.

`scripts/rehearsal-issuer.ts`가 그 역할을 한다 — 상대가 발급자를 가져오면 신원 연결만 한다. **우회로가 아니다** — 검증기는 평소와
똑같이 JWKS를 받아 서명·발급자·대상·만료를 확인한다. 다른 것은 발급자가 Dex가 아니라
이 프로세스라는 점뿐이다. production에서는 실행이 거부된다.

## 절차

```bash
# 1. 발급자를 띄운다. 계정을 준비하고 토큰을 찍어 준다.
pnpm --filter @ethos/core-api rehearsal-issuer

# 2. 크레딧을 넣는다 — 자문은 무료가 아니다.
pnpm --filter @ethos/core-api seed rehearsal-caller@rehearsal.local

# 3. API를 리허설 설정으로 띄운다.
OIDC_ISSUER=http://127.0.0.1:4567 \
OIDC_AUDIENCE=ethos \
A2A_BASE_URL=http://127.0.0.1:3000/a2a \
  pnpm --filter @ethos/core-api start
```

`A2A_BASE_URL`에 로컬 주소를 넣는 것이 "지어낸 주소를 세우지 않는다"는 설계와 충돌하지
않는다 — **그 주소가 실제로 응답하기 때문이다.** 응답하지 않는 주소를 넣으면 프로브가
`endpoint_unreachable`을 붙인다.

## 상대가 발급자를 가져오는 경우

3차 답변서 Q-13은 **society가 로컬 키쌍으로 사용자 대리 토큰을 서명**하기로 했다. 그때는
우리가 발급자를 띄우지 않고 **신원만 연결한다** — 대리 호출은 계정을 만들지 않으므로,
그 `(iss, sub)`가 우리 쪽에 없으면 왕복이 시작되지 않는다.

```bash
EXTERNAL_ISSUER=https://society.local/dex \
  pnpm --filter @ethos/core-api rehearsal-issuer society-caller
```

**상대가 서명한 토큰의 `sub`가 여기 준 subject와 같아야 한다.** 다르면 검증은 통과하고
사용자 조회에서 막힌다 — 심사 왕복에도 그대로 필요한 준비다(Q-13).

## 확인한 것

토큰은 `GET http://127.0.0.1:4567/token`으로 다시 받는다(만료 1시간).

### 첫 턴 — 질문이 `input-required`로 온다

```bash
curl -s -X POST localhost:3000/a2a \
  -H 'content-type: application/json' -H "authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"message/send",
       "params":{"message":{"messageId":"m-1",
       "parts":[{"kind":"text","text":"동생에게 대표를 넘길지"}]}}}'
```

```json
{ "result": { "id": "6b1932d8-…", "kind": "task",
  "status": { "state": "input-required",
    "message": { "role": "agent", "parts": [{ "kind": "text",
      "text": "지금 이 결정과 관련해 급히 도움이 필요한 상황이 있나요?" }] } } } }
```

첫 질문이 **안전 확인**인 것은 FSM이 정한다(ADR-0004). 생성기가 문장을 바꿔도 이 단계는
건너뛰지 않는다.

### 이어지는 턴 — `taskId`를 실어 보낸다

`message.taskId`가 있으면 그 세션에 답하는 것이다. **`taskId`는 세션 id다** — Task를
따로 저장하지 않으므로 상태가 어긋날 자리가 없다.

### 멱등 — 같은 `messageId`면 같은 Task

```
1회차 messageId=m-1 (taskId 없음) → task 6b1932d8  "…안전·법률·의료 위험이 있나요?"
2회차 messageId=m-1 (taskId 없음) → task 6b1932d8  같은 질문  metadata.replayed=true
                                                   차감·질문·결정 모두 늘지 않음
```

**`taskId`가 아니라 `messageId`가 키다.** 첫 응답을 놓친 클라이언트는 `taskId`를 모르므로
그것을 키로 삼으면 바로 그 재시도에서 중복 차감이 난다([3차 질의서 R-4](../work-order-inquiry-3.md)).

**확인할 것은 `session_id`가 같은지가 아니라 재전송이 무엇을 소비했는지다.** S-7a 완료
기준("재시도 시 같은 `session_id`")은 이 방식에서 성립하지만, 그것만으로는 부족하다는
것이 실측으로 드러났다([4차 실측 보고](../work-order-inquiry-4.md)) — 한동안 세션은
하나였는데 그 안의 질문이 재전송마다 하나씩 타고 있었다. `quick`은 5단계 상한이라 몇 번의
재전송이면 사용자가 한 번도 답하지 않은 채 세션이 끝난다.

### 안전 게이트 — 실패가 아니라 안내를 실은 종료

```json
{ "status": { "state": "completed", "message": { "parts": [{ "text":
  "지금은 성찰 질문보다 즉각적인 도움이 필요해 보입니다. 자살예방상담전화 109 또는
   정신건강위기상담전화 1577-0199로 연락해 주세요. …" }] } } }
```

**society는 이 내용을 사용자에게 원문 그대로 전달해야 한다.** `failed`로 접으면 채널에
"요청이 실패했습니다"만 남는다.

### 인증 실패

```json
{ "error": { "code": -32000, "message": "인증에 실패했습니다.",
             "data": { "code": "UNAUTHENTICATED" } } }
```

**잔액 같은 상세는 `data`에 싣지 않는다.** 채널은 여러 사람이 보는 곳이고 잔액 부족은
개인의 재무 상태다 — 호출자가 분기하는 데 필요한 것은 코드이지 잔액이 아니다.

## 리허설 뒤

발급자를 내리고 `OIDC_ISSUER`·`A2A_BASE_URL`을 지운다. **그러면 endpoint가 다시 닫히고
카드도 나가지 않는다** — 실제 값이 정해지기 전까지가 맞는 상태다.
