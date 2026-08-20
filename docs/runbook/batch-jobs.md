# 배치 잡

모든 잡은 멱등하다. 두 번 돌아도 결과가 같으므로 실패 시 그냥 다시 돌리면 된다.

## 실행

```bash
pnpm --filter @ethos/core-api batch                       # 전체
pnpm --filter @ethos/core-api batch expire-credits        # 지정한 잡만
pnpm --filter @ethos/core-api batch --list                # 목록과 설명
```

한 잡이 실패해도 나머지는 계속 돈다. 실패가 하나라도 있으면 종료 코드 1로 끝나므로
스케줄러가 알아챌 수 있다. 목록의 진실은 `apps/core-api/src/batch/jobs.ts`다.

## 목록과 권장 주기

| 잡 | 하는 일 | 주기 |
|---|---|---|
| `purge-expired-messages` | 보존 기한이 지난 대화 원문 파기 | 일 1회 |
| `purge-memory-candidates` | 승인받지 못한 기억 후보 파기 (30일) | 일 1회 |
| `purge-accounts` | 유예가 끝난 탈퇴 계정 파기, 결제 기록을 `legal_hold`로 이관 | 일 1회 |
| `expire-credits` | 유효기간이 지난 구매분의 잔여 크레딧 소멸 | 일 1회 |
| `notify-credit-expiry` | 30일 내 만료 예정 크레딧 사전 고지 | 일 1회 |
| `reconcile-wallets` | 지갑 캐시 vs 원장 합산 대사 | 일 1회 |
| `review-reminders` | 회고일이 지난 결정에 리마인드 (결정당 최대 3회, 7일 간격) | 일 1회 |
| `process-exports` | 대기 중인 내보내기 요청 처리 | 10분 |
| `purge-exports` | 만료된 내보내기 내용 비우기 | 일 1회 |
| `check-question-queue` | 오늘의 질문 큐 잔여 확인. 오늘·내일이 비면 실패 | 일 1회 |
| `sweep-sessions` | 오래 지난 만료 세션 행 정리 | 주 1회 |

## 실패 시 대응

**`reconcile-wallets`에서 `mismatches > 0`** — 지갑 캐시와 원장이 어긋났다는 뜻이다.
가장 흔한 원인은 지갑 갱신과 원장 기록이 같은 트랜잭션에 있지 않은 코드 경로다.
원장이 진실이므로 캐시를 원장 합산으로 맞춘 뒤, 어긋난 사용자의 최근 거래를 조사한다.
결과에 나온 `users` 목록을 그대로 쓴다.

```sql
UPDATE credit_wallets w SET balance = l.balance, updated_at = now()
  FROM credit_ledger_balances l
 WHERE l.user_id = w.user_id AND w.user_id = '<user_id>';
```

**`purge-accounts`가 FK 위반으로 실패** — 사용자를 참조하는 새 테이블에
`ON DELETE CASCADE`가 빠졌다는 신호다. 마이그레이션 0011의 형태를 따라 고친다.
크레딧 원장 두 테이블은 의도적으로 CASCADE가 없다 — 보존 이관을 건너뛰지 않기 위해서다.

**`process-exports`가 특정 요청에서 계속 실패** — 해당 행의 `error` 컬럼에 사유가 남는다.
사용자에게는 실패 상태로 보이므로, 원인을 고친 뒤 상태를 `pending`으로 되돌려 재처리한다.

**`review-reminders`의 `skipped`가 크다** — 대부분 정상이다. 상한(3회)에 닿았거나
재발송 간격(7일)이 안 지난 결정이다. `sent`가 0인데 회고 미완료 결정이 많다면
`action_commitments.reminded_at` 배열을 확인한다.

**`check-question-queue`가 실패** — 오늘 또는 내일의 오늘의 질문이 없다는 뜻이다.
경고가 아니라 실패로 만든 이유는, **운영자에게 알릴 채널이 없어** 종료 코드 말고는
알릴 방법이 없기 때문이다(사용자 알림은 이메일로 나가지만 그건 다른 경로다). `POST /v1/admin/community/questions`로 채운다. 큐가 비면 무료 기능 전체가
멈추므로 그날 안에 처리한다.

## 알림 채널

chofam `/api/mail`로 나간다(ADR-0014 · IR-9 ③). 개발에서 `CHOFAM_MAIL_URL`이 없는 환경에서는
발송 사실만 로그에 남고 **사용자에게 닿지 않는다** — 리마인드 잡이 "성공"으로 끝나도
회고 완료율에는 영향이 없다는 뜻이다. production에서는 기동 자체가 거부되므로
이 상태로 운영에 올라갈 수는 없다.

발송 실패는 잡 로그에만 남는다. 반송·스팸 처리는 아직 없다.
