# Ethos API 명세 (v1)

아키텍처(`ethos-architecture.md`)와 데이터 모델(`ethos-data-model.md`)을 전제로 한 Core API의 REST 명세다. 클라이언트는 Next.js PWA 하나이며, 외부 공개 API가 아니므로 하위 호환보다 명료함을 우선한다. 경로 접두어는 `/v1`.

## 공통 규약

**인증.** OIDC 로그인 후 서버 세션 + HttpOnly 쿠키. 모든 엔드포인트는 인증 필수이며, 예외는 `GET /v1/community/today`(비로그인 열람 허용)뿐이다. 민감 작업(내보내기·삭제·결제)은 10분 이내 재인증을 요구하고, 미충족 시 `401 REAUTH_REQUIRED`.

**A2A 대리 호출은 세션이 아니라 토큰으로 선다.** 발급자(Dex)가 낸 JWT를 매 요청에 싣고, 서명·발급자·대상·만료를 확인한 뒤 `(iss, sub)`를 `identity_links`로 풀어 사용자를 찾는다. **계정을 만들지 않고 세션도 만들지 않는다** — 처음 보는 신원은 가입이 아니라 가입한 적 없는 사람의 세션을 열려는 것이고, 우리 세션을 만들면 발급자의 토큰 수명과 따로 논다. 허용 서명 알고리즘은 `RS256` 하나다(`none`만 막으면 공개키를 HMAC 비밀로 쓰는 혼동 공격이 남는다). 실패 사유는 응답에서 구분하지 않는다.

**메일 주소는 로그인 때마다 맞춘다.** 발급자 클레임은 로그인 시점에만 오고 이후 요청에는 실리지 않는다. 발급자에서 주소를 바꿨는데 우리가 갱신하지 않으면 회고 리마인드가 옛 주소로 가고(ADR-0014), 사용자는 알림이 오지 않는 것만 알 뿐 이유를 알 수 없다. 다만 **다른 계정이 이미 그 주소를 쓰고 있으면 갱신하지 않는다** — `email_hash`는 UNIQUE라 덮어쓰면 로그인 자체가 실패하고, 계정 병합은 로그인 경로가 조용히 처리할 일이 아니다. 옛 주소를 남긴 채 로그인은 통과시킨다.

**멱등성.** 부작용이 있는 POST는 `Idempotency-Key` 헤더를 받는다. 결제·크레딧·세션 시작에서는 필수, 그 외는 권장.

같은 키의 재요청은 **같은 자원을 가리키는 응답을 반환하며, 자원을 새로 만들지도 두 번 청구하지도 않는다.** 청구가 한 번인 것만으로는 부족하다 — 세션 시작이 재요청마다 새 세션을 만들면 원장은 멀쩡한 채로 한 번 결제한 세션이 무한해진다. **판정 기준은 "두 번 청구하지 않는다"가 아니라 "두 번 불러도 같은 것이 나온다"이다.**

응답 본문을 저장해 두었다가 그대로 재생하지는 않는다. 자원의 정체(`session_id`·`mode`·`credits_consumed`)는 최초 응답과 같고 — **`credits_consumed`는 가격표가 아니라 그때 실제로 빠진 금액에서 온다**(IR-3 `X-2`). 가격이 바뀌어도 재요청은 **그때 낸 값**을 답한다 — 성질상 현재값인 것(`fsm_state`·`wallet_balance`)은 지금 값을 준다 — 재요청은 대개 응답을 놓친 쪽이 보내므로 이어서 무엇을 할지 알려면 현재 상태가 더 쓸모 있다.

최초 요청에서 차감은 됐는데 자원 생성이 실패해 환원까지 간 경우, 그 키는 이미 쓰였고 가리킬 자원이 없다. 이때는 `409 INVALID_STATE`로 **새 키로 다시 시도할 것을 알린다** — 조용히 새로 만들면 위의 구멍이 그대로 열린다.

**오류 형식.**

```json
{
  "error": {
    "code": "INSUFFICIENT_CREDITS",
    "message": "크레딧이 부족합니다. 깊은 결정에는 5크레딧이 필요합니다.",
    "detail": { "required": 5, "balance": 2 }
  }
}
```

| HTTP | 코드 예 |
|---|---|
| 400 | `VALIDATION_FAILED`, `PII_DETECTED` |
| 401 | `UNAUTHENTICATED`, `REAUTH_REQUIRED` |
| 402 | `INSUFFICIENT_CREDITS` |
| 403 | `FORBIDDEN`, `CONSENT_REQUIRED` |
| 404 | `NOT_FOUND` (권한 없는 리소스도 404로 응답해 존재를 노출하지 않음) |
| 409 | `ALREADY_EXISTS`, `INVALID_STATE`, `IDEMPOTENCY_CONFLICT` |
| 422 | `SAFETY_LIMITED` (안전 게이트로 기능 제한) |
| 429 | `RATE_LIMITED` |

**페이지네이션.** 커서 방식. `?limit=20&cursor=...` → 응답에 `next_cursor` (없으면 마지막 페이지).

**시간.** 모두 RFC3339 UTC. 클라이언트가 표시 시간대를 변환한다.

## 결정 케이스

### `POST /v1/decision-cases` — 결정 생성

```json
// 요청
{
  "title": "동생에게 대표를 넘길지",
  "retention_mode": "standard",          // "ephemeral" = 비기억 모드
  "tenant_id": "tn_..."                  // 생략 시 개인 테넌트
}
// 201 응답
{
  "id": "dc_...",
  "status": "framing",
  "retention_mode": "standard",
  "created_at": "2026-08-01T09:00:00Z"
}
```

### `GET /v1/decision-cases` — 목록

`?limit=50`. 응답 `{ "cases": [...] }`의 항목은 `id`, `title`, `status`, `created_at`,
`review_date`, `review_count`, `review_due`.

`review_due`는 **회고일이 지났는데 아직 회고가 없다**는 뜻이다. 회고 리마인드가 데려온
사용자가 목록에서 바로 무엇을 해야 하는지 알아야 하므로 서버가 계산해 준다.

### `GET /v1/decision-cases/{id}` — 상세

`id`, `title`, `statement`(확정 전이면 `null`), `status`, `created_at`, `review_date`,
그리고 `reviews[]`를 반환한다. 클라이언트 화면 단위와 일치시켜 N+1 호출을 피한다.

**확정 시점의 결정문과 지난 회고를 함께 준다.** 회고는 결과가 아니라 그때의 판단을
돌아보는 것이라, 그때의 기록이 눈앞에 없으면 지금의 결과로 과거를 재단하게 된다.

선택지·가정·증거·이해관계자는 아직 어떤 경로에서도 기록되지 않으므로 응답에 넣지 않는다.
대화가 이 값들을 채우게 되면 그때 추가한다.

## 대화 세션

### `POST /v1/decision-cases/{id}/sessions` — 세션 시작 (크레딧 소비 지점)

```json
// 요청  (Idempotency-Key 필수)
{ "mode": "deep" }                       // quick=1, deep=5, family=20 크레딧
// 201 응답
{
  "session_id": "cs_...",
  "mode": "deep",
  "fsm_state": "safety_check",
  "credits_consumed": 5,
  "wallet_balance": 7,
  "replayed": false                      // true면 재요청에 대한 응답이다
}
// 402 응답: INSUFFICIENT_CREDITS → 클라이언트는 크레딧 구매 시트로 유도
```

`replayed`는 **시작 직후에 자동으로 무언가를 하는 호출자**를 위한 것이다. 세션이 하나로 유지되는 것만으로는 부족하다 — 재요청마다 첫 질문을 새로 뽑으면 단계 상한이 사용자가 한 번도 답하지 않은 채 소진된다. 사람이 다음 행동을 고르는 클라이언트는 이 값을 무시해도 된다.

크레딧 차감과 세션 생성은 단일 트랜잭션이다. 안전 게이트로 세션이 조기 종료되면(`halt_and_refer`) 서버가 자동으로 `refund` 원장 행을 기록한다.

### `POST /v1/sessions/{id}/answers` — 답변 제출과 다음 질문

기획서의 `questions/next`를 답변 제출과 하나로 합쳤다. 클라이언트 관점에서 두 행위는 항상 함께 일어난다.

```json
// 요청
{
  "answer": "영업은 잘하지만 재무 경험은 부족합니다.",
  "skipped": false
}
// 200 응답
{
  "question": {
    "id": "qe_...",
    "stage": "assumption_check",
    "question_type": "disconfirming_evidence",
    "text": "어떤 사실이 확인되면 현재 생각을 바꾸겠습니까?",
    "why": "현재 선택을 지지하는 근거만 제시되어 반대 근거를 점검합니다.",
    "memory_used": [
      { "id": "mi_...", "summary": "가족의 자립 (2026년 5월 승인)" }
    ]
  },
  "progress": { "stage_index": 7, "stage_total": 11 },
  "interim_summary": null,               // 3~5개 질문마다 요약 객체가 옴
  "memory_candidate": null               // 기억 후보가 생기면 아래 형태로 옴
}
// memory_candidate 예
{
  "id": "mi_...",
  "summary": "가족 관계를 보존하되 역할 책임은 분명히 한다",
  "scope_options": ["all", "family_business", "this_case", "discard"]
}
```

안전 게이트 발동 시 `200`이 아니라 `422 SAFETY_LIMITED`와 안내 페이로드(전문가 연결 정보)를 반환하고 세션 상태를 종료로 전이한다.

### `POST /v1/sessions/{id}/checkpoint` — 중간 요약 확정

`{ "summary": "..." }` — 사용자가 확인·수정한 요약. 비우면 확인만 한 것으로 본다.
`decision_snapshots(kind='checkpoint')`로 고정하고 **다음 지시를 함께 돌려준다**
(응답 형태는 `/answers`와 같다).

요약이 나오면 답할 질문이 없어 `/answers`를 부를 수 없다. 이 호출이 그 자리를 맡는다.
**직전에 나간 것이 중간 요약일 때만 받는다** — 질문이 떠 있는데 부르면 그 질문을
건너뛰게 되고, 사용자는 답한 적 없는 질문이 지나간 것을 알 수 없다 (`409 INVALID_STATE`).

비기억 세션에서는 스냅샷을 남기지 않는다 (ADR-0006).

### `POST /v1/sessions/{id}/end` — 세션 종료

비기억 세션이면 이 호출(또는 24시간 TTL)로 Redis 버퍼가 삭제된다. 응답에 `ephemeral_purged: true`를 명시해 클라이언트가 사용자에게 확인시킨다.

## Decision Card·결심·회고

### `POST /v1/decision-cases/{id}/commit` — 결정 확정

```json
// 요청
{
  "chosen_option_id": "op_...",
  "statement": "90일 제한 권한 위임 실험을 진행한다",   // 사용자 자신의 언어로 작성 (AI 문구 승인이 아님)
  "actions": [
    { "action": "평가 기준 합의", "due_date": "2026-08-15" }
  ],
  "review_date": "2026-11-01"
}
// 201 응답: kind='card' 스냅샷 생성
{ "card_id": "ds_...", "review_date": "2026-11-01" }
```

`statement`는 필수이며 서버는 AI 생성 문구의 그대로 제출을 막지 않지만, UI는 직접 입력을 기본으로 한다(“사용자가 선택했다”로 기록하는 윤리 규칙).

### `GET /v1/decision-cases/{id}/card` — Decision Card 조회

### `POST /v1/decision-cases/{id}/reviews` — 회고 작성 (무료)

```json
// 요청 (경량 회고)
{
  "kind": "light",
  "went_well": "권한 위임 범위를 명확히 한 것",
  "differed": "재무 판단 속도가 예상보다 느림",
  "next_check": "월별 현금흐름 검토 지속 여부"
}
// 201 응답
{ "review_id": "or_...", "snapshot_compared": "ds_..." }
```

회고는 크레딧을 소비하지 않는다. 응답의 `snapshot_compared`는 회고가 어느 시점 기록과 비교되었는지 명시한다(결과편향 방지 설계).

## 설명 가능성

### `GET /v1/decision-cases/{id}/explanation`

케이스 전체에서 사용된 기억·규칙·모델을 반환한다.

```json
{
  "memories_used": [
    { "id": "mi_...", "summary": "...", "approved_at": "...", "times_used": 3 }
  ],
  "not_used": ["AFO 원시 계좌 내역", "비공개 가족 구성원 대화"],
  "models": [ { "id": "...", "role": "question_generation" } ],
  "policy_rules_fired": ["one_question_per_turn", "no_repeat_paraphrase"]
}
```

## 기억

| 메서드·경로 | 동작 |
|---|---|
| `GET /v1/memories?status=approved` | 목록 (출처·작성일·적용 범위·신뢰도·사용 이력 포함) |
| `POST /v1/memories` | 사용자가 직접 원칙을 기록. 후보로 들어간다 |
| `POST /v1/memories/{id}/approve` | 후보 승인. body `{ "scope": "family_business" }`. 임베딩은 이때 생성된다 |
| `POST /v1/memories/{id}/reject` | 후보 거절 (즉시 파기 대기) |
| `PATCH /v1/memories/{id}` | 요약문·적용 범위 수정 (재임베딩 트리거) |
| `DELETE /v1/memories/{id}` | 삭제. 임베딩 CASCADE, 감사 기록 |

## 크레딧·결제

> **주문 생성과 PG 웹훅은 ethos에 만들지 않는다** — [IR-2 `①-3` 회신 확정](implementation-order.md) §4.5가 **실화폐 수납은 chofam, 크레딧 발행은 society**로 갈랐다(`E⑥`). 아래 둘은 **설계 기록으로 남기고 구현하지 않는다.** 만들었다가 옮기면 PG 연동까지 옮겨야 하고, 그것이 이관 비용이 지금 가장 싼 이유다.
>
> **읽기 두 개(`wallet`·`transactions`)는 원장 이관 전까지 그대로 산다.** 이관 뒤에는 society가 답한다.

### `GET /v1/credits/products`

```json
{ "products": [
  { "id": "starter_3", "credits": 3, "price_krw": 3900 },
  { "id": "pack_10",   "credits": 10, "price_krw": 9900 }
] }
```

### `POST /v1/credits/orders` — 주문 생성

```json
// 요청 (Idempotency-Key 필수)
{ "product_id": "pack_10" }
// 201 응답: PG 위젯 구동에 필요한 파라미터
{ "order_id": "co_...", "amount_krw": 9900, "pg_client_key": "..." }
```

### `POST /v1/credits/orders/webhook` — PG 웹훅 (서버 간)

서명 검증 → `pg_payment_key` 기준 멱등 확인 → `credit_orders.status='paid'` + 원장 `purchase` 행 + 지갑 갱신을 단일 트랜잭션으로. 실패 시 5xx를 반환해 PG 재시도에 위임한다.

### `GET /v1/credits/wallet`

```json
{
  "balance": 12,
  "expiring": [ { "amount": 3, "expires_at": "2027-02-01T00:00:00Z" } ]
}
```

### `GET /v1/credits/transactions` — 원장 내역 (커서 페이지네이션)

## 커뮤니티 (오늘의 질문)

Community 모듈은 요청 컨텍스트에서 `community_member_id`만 받는다. 이 절의 어떤 응답에도 `user_id`는 나타나지 않는다.

### `GET /v1/community/today` — 오늘의 질문 (비로그인 허용)

```json
{
  "question": {
    "id": "dq_...",
    "text": "지금 피하고 있는 대가는 무엇인가요?",
    "date": "2026-08-01"
  },
  "my_answer": null,                     // 로그인 시 내 답변 포함
  "answer_count": 128
}
```

### `POST /v1/community/answers` — 답변 작성

```json
// 요청
{
  "question_id": "dq_...",
  "body": "확장을 미루면서 잃고 있는 기회비용을 외면하고 있었다.",
  "share": true                          // false면 개인 기록으로만 저장 (Core가 아니라 Community DB의 비공개 행)
}
// 400 응답 (게시 전 PII 검사 실패)
{
  "error": {
    "code": "PII_DETECTED",
    "message": "실명 또는 연락처로 보이는 내용이 있어 게시를 보류했습니다.",
    "detail": { "spans": [ { "start": 12, "end": 15, "kind": "person_name" } ] }
  }
}
```

같은 질문에 답변은 1회(`409 ALREADY_EXISTS`), 수정은 `PATCH /v1/community/answers/{id}`(재검사 수행).

### `GET /v1/community/questions/{id}/answers?sort=top` — 답변 피드

`sort=top`(추천 랭킹 캐시) 또는 `sort=recent`. 응답 항목: `id`, `body`, `display_name`, `vote_count`, `my_vote`, `created_at`.

### `PUT /v1/community/answers/{id}/vote` · `DELETE .../vote` — 추천·취소

PUT 멱등(재호출해도 1표). 자기 답변에는 `403`.

### `POST /v1/community/answers/{id}/reports` — 신고

body `{ "reason": "pii", "detail": "..." }`. 동일 신고자 중복은 멱등 처리.

### 결정 유입 연결

답변 작성 응답에 `decision_prompt` 필드가 올 수 있다.

```json
{ "answer_id": "da_...", "decision_prompt": { "suggest": true } }
```

서버는 제안 여부만 보낸다. 답변 본문이 결정 케이스로 복사되는 일은 없으며, 클라이언트가 “이 주제로 결정을 시작할까요?” 화면으로 이동만 시킨다(데이터 비이동 원칙).

## 데이터 권리

| 메서드·경로 | 동작 |
|---|---|
| `POST /v1/exports` | 전체 데이터 내보내기 생성 (비동기). 재인증 필수 |
| `GET /v1/exports/{id}` | 상태 조회 → 완료 시 사전 서명 URL (24시간 유효) |
| `DELETE /v1/me` | 계정 삭제. body로 커뮤니티 답변 처리 선택 `{ "community_answers": "delete" \| "detach" }`. 재인증 필수, 30일 유예 고지 |
| `GET /v1/consents` · `PUT /v1/consents/{purpose}` | 목적별 동의 조회·변경 (`long_term_memory` 철회 시 기억 기능 즉시 비활성) |
| `POST /v1/auth/reauth` | 재인증. body `{ "code": "..." }` → `{ "valid_until": "..." }`. **지금 세션의 `reauth_at`만 올린다** — 새 세션을 만들지도, 없는 계정을 만들지도 않는다 |

재인증 문이 없으면 세션 수명(14일)과 재인증 창(10분)의 차이만큼, 즉 세션 대부분의 시간 동안
사용자는 자기 데이터를 내보내지도 계정을 지우지도 못한다. 확인한 신원이 지금 로그인한
사용자와 다르면 `401 UNAUTHENTICATED`이며, 실패 사유는 구분하지 않는다 — "코드가 틀렸다"와
"남의 코드다"를 나눠 주면 계정 존재 여부가 새어 나간다.

## 통합 (차기 단계 — 목업 계약)

### `POST /v1/integrations/{app}/requests`  (`app` = `mentor` | `afo`)

요청 본문은 기획서의 **Decision Envelope** 스키마만 허용한다. JSON Schema로 검증하며, 스키마 외 필드는 `400`으로 거부한다(원문 대화 등이 실수로 실릴 수 없음).

```json
// 요청
{
  "decision_case_id": "dc_...",
  "requested_scopes": { "afo": ["cashflow_scenario"] }
}
// 202 응답 (MVP 목업)
{ "request_id": "ir_...", "status": "mocked", "summary": { "...": "..." } }
```

호출 전제: 해당 케이스에 유효한 `integration_grant`가 있어야 하며(`403 CONSENT_REQUIRED`), 승인 UI에서 케이스 단위로 부여한다.

## 안전·운영 (Admin, 별도 권한)

| 메서드·경로 | 동작 |
|---|---|
| `GET /v1/admin/quality/questions` | 질문 유용성 평점·폴백률·단계별 응답률·**방치 자문 수**(7일 넘게 답을 기다리는 세션) |
| `GET /v1/admin/metrics?days=30` | KPI 집계와 킬 크라이테리아 판정. 모든 비율이 분자·분모를 함께 담고, 분모가 0이면 값은 `null`이다 |
| `GET /v1/admin/moderation/reports` | 신고 큐 |
| `GET /v1/admin/community/questions?days=14` | 오늘의 질문 큐. `depth`는 오늘부터 **연속으로** 채워진 날 수이고, `first_gap`이 처음 비는 날이다 |
| `POST /v1/admin/community/questions` | `{ "question", "question_type", "publish_date" }`. 지난 날짜는 400, 날짜 중복은 409 |
| `POST /v1/admin/community/questions/{id}/cancel` | 아직 발행되지 않은 질문만 취소 가능 (409 `INVALID_STATE`) |
| `POST /v1/admin/moderation/answers/{id}` | `{ "action": "hide" \| "remove" \| "restore" }` |
| `POST /v1/admin/messages/{id}/unlock` | 원문 열람. `reason` 10자 이상 필수, 감사 기록이 **먼저** 남은 뒤 내용이 나간다. admin 역할 전용 |
| `GET /v1/admin/audit/{kind}/{id}` | 해당 대상에 대한 운영자 접근 이력 |
| `POST /v1/admin/operators` · `POST /v1/admin/operators/{id}/revoke` | 운영자 권한 부여·회수 (admin 전용) |

### ANS 공인 인터뷰 (admin 전용)

| 메서드·경로 | 동작 |
|---|---|
| `GET /v1/admin/ans-interviews/topics` | 물을 항목 C1~C5와 각 항목이 겨냥하는 것 |
| `GET /v1/admin/ans-interviews` · `POST /v1/admin/ans-interviews` | 목록 · 시작 `{ "agent_name" }`. `ethos.decision.v1`은 400 — **자기 인터뷰를 하지 않는다** |
| `GET /v1/admin/ans-interviews/{id}` | 기록. 물은 항목만 담긴다 |
| `POST /v1/admin/ans-interviews/{id}/answers` | `{ "code", "question", "answer" }`. 빈 답은 400 — 묻지 않은 것이 범위에 들어가면 안 된다 |
| `DELETE /v1/admin/ans-interviews/{id}/answers/{code}` | 범위에서 뺀다 |
| `POST /v1/admin/ans-interviews/{id}/close` | 종료 |

**합격·불합격을 받는 엔드포인트가 없고, 응답에도 그 필드가 없다.** ethos는 묻고
기록할 뿐이며 판단은 주관자가 한다(docs/ans-review-role.md B1). 스키마에도 자리를
두지 않아 애플리케이션 버그로도 판정이 실릴 수 없다.

**A2A skill로 올리지 않는다**(B2). 카드에 올리면 아무나 부를 수 있는 창구가 되는데,
이건 ANS 운영 경로이지 에이전트 서비스가 아니다.

운영자 API는 별도 RBAC 역할에서만 접근 가능하다. 권한은 요청마다 DB에서 확인해
회수가 즉시 반영된다. 권한이 없으면 403이 아니라 **404**로 응답해 운영 화면의 존재를
노출하지 않는다. MFA 강제는 인증 공급자 연결 후에 붙는다 (ADR-0007).

## A2A 자문 (E-4)

| 경로 | 동작 |
|---|---|
| `GET /.well-known/agent-card.json` | Agent Card. 인증 없이 읽힌다. **`A2A_BASE_URL`이 없으면 404** — 주소를 지어내 세워 두면 프로브가 `endpoint_unreachable`을 붙인다 |
| `POST /a2a` | JSON-RPC 2.0. method는 `message/send` 하나. **판정을 반환하는 method가 없다** |

`message.taskId`가 없으면 새 자문이다 — 본문이 주제가 되어 결정과 세션이 만들어지고 첫 질문이 `input-required`로 돌아온다. 있으면 그 세션에 답하는 것이다. **`taskId`는 세션 id다** — 질문 FSM이 Task 상태와 그대로 맞물리므로 Task를 따로 저장하지 않는다.

**멱등 키는 `messageId`다.** Task ID가 아니다 — 첫 호출의 응답을 놓친 클라이언트는 Task ID를 모르므로, Task ID를 키로 삼으면 바로 그 재시도에서 중복 차감이 난다. `messageId`는 A2A에서 클라이언트가 만들므로 첫 호출부터 있다.

**같은 `messageId`의 재전송은 같은 Task와 같은 질문을 준다.** 응답에 `status.metadata.replayed = true`가 붙는다. 차감이 한 번인 것도 세션이 하나인 것도 충분조건이 아니다 — 재전송마다 질문을 새로 뽑으면 `quick`의 5단계 상한이 사용자가 한 번도 답하지 않은 채 소진되고, 결정을 먼저 만들면 대화 없는 결정이 사용자의 목록에 재전송 수만큼 쌓인다. **재전송이 소비하는 것은 아무것도 없다**가 판정 기준이다.

| 계약 | 지키는 방식 |
|---|---|
| 크레딧은 발의자 부담 | 세션 시작에서 차감. 잔액 부족이면 Task 실패. 무료 경로 없음 |
| **잔액 상세는 채널로 나가지 않는다** | JSON-RPC 오류에 `detail`을 싣지 않는다. 코드만 `data.code`로 준다 |
| 재시도는 최초 발의자만 | 세션 소유자 확인이 그대로 이 규칙이다. 다른 사람은 `NOT_FOUND` |
| 안전 게이트는 실패가 아니다 | `failed`가 아니라 **안내를 실은 종료**. `failed`로 내리면 채널에 "실패"만 남고 상담 안내가 삼켜진다 |
| 속도 제한 | 사용자당 분당 60회. 답변 제출(10회)은 **사람의 리듬**을 전제한 값이라 에이전트 왕복에 그대로 씌우면 깊은 대화가 걸린다 |

## 속도 제한 기준값 (초기 가설)

| 대상 | 제한 |
|---|---|
| 답변 제출 (`/sessions/*/answers`) | 사용자당 분당 10회 |
| 커뮤니티 답변 작성 | 사용자당 일 5회 (질문은 하루 1개지만 수정 포함) |
| 추천 | 사용자당 분당 30회 |
| 주문 생성 | 사용자당 분당 3회 |
| 로그인 | IP당 분당 10회 (인증 전이라 사용자로 셀 수 없다) |
| 재인증 (`/auth/reauth`) | 사용자당 분당 5회 (세션이 이미 있어 자동화된 시도가 더 싸다) |
| A2A `message/send` | 사용자당 분당 60회 (에이전트 왕복. 세션당 질문 수는 FSM이 이미 상한 짓는다) |
| 전체 API | IP당 분당 300회 (WAF — 인프라 계층, 미구현) |

초과 시 `429 RATE_LIMITED`와 `Retry-After` 헤더를 돌려주고, 모든 응답에
`X-RateLimit-Limit`·`X-RateLimit-Remaining`을 실어 클라이언트가 미리 조절할 수 있게 한다.
기준값의 진실은 `apps/core-api/src/common/rate-limit.guard.ts`의 `LIMITS`다.

## 이 명세가 고정하는 계약 요약

1. **크레딧 소비 지점은 세션 시작 하나뿐이고**(생태계 계약 `L-1`), 회고·기억 관리·커뮤니티는 과금이 없다. **지점의 수가 곧 society 장애가 끊는 대화의 범위다** — 원장이 옮겨 가면 차감이 원격 호출이 되고, 하나뿐이라서 *"새 대화만 열리지 않고 진행 중 대화는 계속 돈다"*가 성립한다. 늘리려면 `①-3` 결합 조건을 다시 연다. 호출 자리 자체를 세는 시험이 `credit.service.test.ts`에 있다.
2. 안전 게이트는 오류가 아니라 `422 SAFETY_LIMITED`라는 명시적 상태이며, 자동 환불을 동반한다.
3. 커뮤니티 API의 어떤 응답에도 `user_id`가 없고, 답변 본문이 결정 도메인으로 복사되는 엔드포인트는 존재하지 않는다.
4. Mentor·AFO로 나가는 유일한 페이로드는 JSON Schema로 검증되는 Decision Envelope다.
5. 파괴적 작업(내보내기·삭제·결제)은 재인증과 멱등 키를 요구한다.
