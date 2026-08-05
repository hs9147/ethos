# 온콜 점검표

기준: **이 문서대로 따라 하면 처음 온콜을 맡은 사람도 오늘 무엇을 봐야 하는지 알 수 있어야
한다.** 자동 감시가 붙기 전까지는 사람이 눈으로 확인한다.

점검에서 이상을 발견하면 조치하고, 조치가 문서에 없으면 그 자리에서 여기에 적는다.

## 매일

아침에 한 번, 10분 안에 끝나야 한다. 순서대로 본다.

### 1. 배치가 다 돌았는가

야간 배치의 종료 코드를 본다. 하나라도 실패하면 종료 코드가 1이다.

```bash
pnpm --filter @ethos/core-api batch <실패한-잡>   # 멱등하므로 그냥 다시 돌린다
```

실패 원인별 대응은 [batch-jobs.md](batch-jobs.md) "실패 시 대응".

### 2. 지갑이 원장과 맞는가

`reconcile-wallets` 결과의 `mismatches`가 0이어야 한다. **0이 아니면 그날의 최우선
항목이다** — 돈이 걸린 문제이고, 어긋난 채로 하루가 더 지나면 원인 추적이 어려워진다.

```sql
-- 배치 로그를 놓쳤을 때 직접 확인
SELECT w.user_id, w.balance AS cached, l.balance AS ledger
  FROM credit_wallets w JOIN credit_ledger_balances l USING (user_id)
 WHERE w.balance <> l.balance;
```

원장이 진실이다. 캐시를 맞춘 뒤 해당 사용자의 최근 거래를 조사한다.

### 3. 안전 이벤트가 있었는가

**`halt_and_refer`는 킬 크라이테리아의 하한선이 0이다.** 한 건이라도 나오면 세어 두고
넘기지 말고 그날 안에 내용을 확인한다.

```sql
SELECT risk_kind, risk_level, count(*)
  FROM safety_events WHERE created_at > now() - interval '1 day'
 GROUP BY 1, 2;
```

확인할 것: 안내가 실제로 나갔는지(`action_taken`), 크레딧이 환원됐는지, 오탐이 아닌지.
오탐이라면 분류기 규칙을 조정할 후보로 기록한다 — 오탐을 방치하면 게이트를 느슨하게
만들자는 압력이 생기고, 그건 반대 방향의 사고로 이어진다.

세션 원문을 봐야 한다면 **사유를 적고 열람 기록을 남긴 뒤에만** 본다
(`POST /v1/admin/messages/:id/unlock`). 직접 DB를 조회하는 것은 이 기록을 우회하는
행위이므로 하지 않는다.

### 4. 신고 큐가 쌓이지 않았는가

**목표는 24시간 내 처리다.** 신고된 답변은 그동안 피드에서 내려가 있으므로, 방치하면
정당한 답변이 조용히 사라진 상태로 남는다.

```sql
-- Community DB
SELECT reason, count(*), min(created_at) AS oldest
  FROM answer_reports WHERE status = 'open' GROUP BY 1;
```

`GET /v1/admin/moderation/reports?status=open`으로도 같은 큐를 본다.
`pii`와 `self_harm`을 먼저 처리한다.

### 5. 오늘의 질문이 있는가

무료 루프 전체가 여기에 달려 있다. 질문이 없으면 오늘 서비스의 무료 기능이 없는 것과 같다.

`check-question-queue` 잡이 오늘·내일이 비면 실패하므로 1번에서 이미 걸린다. 다만
**`depth`가 7 미만이면 그날 채운다** — 실패로 알게 되는 시점은 이미 늦다.

운영 화면(웹 **운영** 탭)이 이 판단을 대신 해 준다 — `depth`가 7 미만이면 "오늘
채웁니다"라고 말하고, 비어 있는 첫 날을 예약 폼에 미리 넣어 준다. 화면이 없는 환경에서는
직접 부른다.

```bash
curl -sf -H "<운영자 세션>" https://<host>/v1/admin/community/questions?days=14 \
  | jq '{depth, first_gap}'
```

`depth`는 오늘부터 **연속으로** 채워진 날 수다. 총 개수가 아니다 — 중간에 하루가 비면
뒤가 아무리 차 있어도 그날은 멈춘다.

```bash
curl -sf -X POST -H "<운영자 세션>" -H 'content-type: application/json' \
  -d '{"question":"<질문>","question_type":"identity","publish_date":"<YYYY-MM-DD>"}' \
  https://<host>/v1/admin/community/questions
```

발행 전 질문은 `POST /v1/admin/community/questions/{id}/cancel`로 취소한다. 이미 나간
질문은 취소할 수 없다 — 답변이 달려 있다.

### 6. Redis 메모리가 차지 않았는가

**차면 속도 제한이 조용히 열린다.** `noeviction`이라 한도에 닿으면 쓰기가 실패하는데,
속도 제한 저장소는 오류가 나면 요청을 **허용**한다(저장소 장애가 서비스 거부가 되면
안 되므로). 즉 한도가 사라진 채로 서비스가 정상으로 보인다.

```bash
redis-cli info memory | grep -E 'used_memory_human|maxmemory_human'
redis-cli info stats | grep -E 'rejected|evicted'
```

`used_memory`가 `maxmemory`의 80%를 넘으면 무엇이 쌓였는지 본다 — 비기억 버퍼는 TTL이
24시간이므로 정상이라면 그만큼만 남아 있어야 한다. `evicted_keys`가 0이 아니면 정책이
`noeviction`이 아니라는 뜻이므로 구성부터 확인한다.

### 7. 내보내기가 밀리지 않았는가

```sql
SELECT status, count(*) FROM data_exports
 WHERE requested_at > now() - interval '2 days' GROUP BY 1;
```

`pending`이 오래 남아 있으면 `process-exports`가 안 도는 것이고, `failed`가 있으면
`error` 컬럼에 사유가 있다. 사용자에게는 실패로 보이므로 원인을 고친 뒤 `pending`으로
되돌린다.

## 매주

### 아카이빙이 멈추지 않았는가

**멈춘 것은 조용하다.** 아카이빙이 실패해도 서비스는 정상으로 보이고, 알게 되는 시점은
복구가 필요할 때다 — 그때는 이미 늦다.

```sql
SELECT archived_count, last_archived_time, failed_count, last_failed_time
  FROM pg_stat_archiver;
```

`failed_count`가 늘고 있거나 `last_archived_time`이 하루 이상 지났으면 그날의 최우선
항목이다. 절차는 [backup.md](backup.md).

### 킬 크라이테리아 판정

```bash
curl -sf -H "<운영자 세션>" https://<host>/v1/admin/metrics?days=30 | jq .kill_criteria
```

`breached: true`가 하나라도 있으면 그 주 회의 안건이다. **`actual: null`은 위반이 아니라
"아직 잴 수 없음"이다** — 분모가 0인 지표를 0%로 읽고 대응하지 않는다.

지표 정의와 목표값은 `apps/core-api/src/metrics/metrics.service.ts`의 `TARGETS`·`FLOORS`가
진실이고, 근거는 기획서 "성공 지표"다.

### 원문 열람 기록 검토

지난 주 운영자가 무엇을 열어 봤는지 본다. **사유 없는 열람이 있으면 그 자체가 사고다.**

```sql
SELECT actor_id, action, object_kind, object_id, created_at
  FROM audit_events
 WHERE action IN ('read_message', 'grant_operator', 'revoke_operator')
   AND created_at > now() - interval '7 days'
 ORDER BY created_at DESC;
```

### 운영자 명단 확인

```sql
SELECT user_id, role, granted_at FROM operators WHERE revoked_at IS NULL;
```

퇴사·역할 변경으로 필요 없어진 권한이 남아 있지 않은지 본다. 애매하면 회수한다 —
다시 부여하는 비용이 남겨 두는 위험보다 싸다.

### 품질 지표

```bash
curl -sf -H "<운영자 세션>" https://<host>/v1/admin/quality/questions?days=7
```

폴백 비율이 갑자기 오르면 LLM 쪽 문제다. 대화는 계속 굴러가므로 사용자 신고가 없을 수
있고, 그래서 지표로만 잡힌다.

## 매월

- [`security-checklist.md`](security-checklist.md)의 "사람이 확인" 항목을 다시 훑는다
- 만료 예정 크레딧 규모를 확인한다 (`notify-credit-expiry` 결과)
- 미해소 구현 부채를 `docs/plan/implementation-plan.md`에서 확인하고 해소 시점을 갱신한다

## 지금 확인할 수 없는 것

**없는 신호를 있다고 착각하지 않기 위해 적어 둔다.** 여기 있는 항목은 점검표를 다 통과해도
문제가 없다는 뜻이 아니다.

| 항목 | 현재 상태 |
|---|---|
| 알림 도달 | `LogNotifier`가 발송 사실만 기록한다. 리마인드·만료 고지가 사용자에게 닿지 않는다 |
| 질문 큐레이션 | 발행 API는 있으나 질문을 **고르는** 일은 사람 몫이다. 무엇이 좋은 질문인지 판단할 지표가 아직 없다 |
| 속도 제한 현황 | 카운터가 인메모리다. 인스턴스별로 갈라져 있어 전체 429 발생량을 집계할 수 없다 |
| 오류율·지연 | APM·로그 수집이 없다. 배포 후 확인은 수동 curl에 의존한다 |
| 결제 이상 | PG 연동 전이라 승인·취소 대사 대상이 없다 |

이 목록이 줄어들면 점검표도 함께 줄어든다. 사람이 매일 보는 항목은 자동 감시가 붙는
순간 지운다.
