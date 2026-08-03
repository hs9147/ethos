/**
 * 회고 리마인드.
 *
 * 북극성 지표는 "회고까지 완료된 결정의 비율"이다. 회고는 결정 세션에 포함된 무료
 * 단계이므로, 완료율을 끌어올리는 장치는 보상이 아니라 **제때 알려 주는 것**이다.
 *
 * 같은 결정에 대해 무한히 알리지 않는다. 발송 이력을 남겨 상한을 지킨다 —
 * 성찰을 재촉하는 알림이 잔소리가 되면 앱을 지우게 된다.
 */
import { Inject, Injectable } from '@nestjs/common';
import { CoreDb } from '../db/db.service.js';
import { LogNotifier, NotifierToken, type Notifier } from '../notifications/notifier.js';

/** 한 결정에 대해 보낼 수 있는 리마인드의 최대 횟수. */
export const MAX_REMINDERS = 3;
/** 재발송 간격. 회고일이 지나도 안 하면 이 간격으로 다시 알린다. */
export const REMINDER_INTERVAL_DAYS = 7;

export interface ReminderResult {
  sent: number;
  skipped: number;
}

@Injectable()
export class ReminderService {
  constructor(
    @Inject(CoreDb) private readonly db: CoreDb,
    @Inject(NotifierToken) private readonly notifier: Notifier = new LogNotifier(),
  ) {}

  /**
   * 회고일이 도래했는데 아직 회고하지 않은 결정에 알림을 보낸다.
   * 발송 이력을 같은 트랜잭션에서 기록해 배치가 중복 실행돼도 두 번 가지 않는다.
   */
  async sendDueReminders(now = new Date()): Promise<ReminderResult> {
    const { rows } = await this.db.query<{
      commitment_id: string;
      case_id: string;
      user_id: string;
      reminded_count: number;
      last_reminded: Date | null;
    }>(
      `SELECT a.id AS commitment_id,
              a.case_id,
              c.created_by AS user_id,
              coalesce(array_length(a.reminded_at, 1), 0) AS reminded_count,
              a.reminded_at[array_upper(a.reminded_at, 1)] AS last_reminded
         FROM action_commitments a
         JOIN decision_cases c ON c.id = a.case_id
        WHERE a.review_date <= $1::date
          AND a.deleted_at IS NULL
          AND c.deleted_at IS NULL
          AND c.status = 'committed'
          AND NOT EXISTS (SELECT 1 FROM outcome_reviews r
                           WHERE r.case_id = a.case_id AND r.deleted_at IS NULL)`,
      [now.toISOString().slice(0, 10)],
    );

    let sent = 0;
    let skipped = 0;

    for (const row of rows) {
      if (row.reminded_count >= MAX_REMINDERS) {
        skipped += 1;
        continue;
      }
      if (row.last_reminded && !intervalElapsed(row.last_reminded, now)) {
        skipped += 1;
        continue;
      }

      // 기록을 먼저 남긴다. 발송이 실패해도 폭주하지 않는 쪽이 안전하다.
      const { rowCount } = await this.db.query(
        `UPDATE action_commitments
            SET reminded_at = array_append(reminded_at, $2::timestamptz)
          WHERE id = $1 AND coalesce(array_length(reminded_at, 1), 0) = $3`,
        [row.commitment_id, now, row.reminded_count],
      );
      if (!rowCount) {
        // 다른 실행이 먼저 잡았다.
        skipped += 1;
        continue;
      }

      await this.notifier.send({
        userId: row.user_id,
        kind: 'review_due',
        ref: row.case_id,
      });
      sent += 1;
    }

    return { sent, skipped };
  }

  /** 만료가 임박한 크레딧 예고. 기획서의 사전 고지(30일·7일 전) 요구. */
  async sendCreditExpiryNotices(now = new Date()): Promise<ReminderResult> {
    const { rows } = await this.db.query<{ user_id: string; remaining: number }>(
      `SELECT p.user_id, (p.amount + COALESCE(SUM(c.amount), 0))::int AS remaining
         FROM credit_transactions p
         LEFT JOIN credit_transactions c ON c.lot_id = p.id
        WHERE p.kind = 'purchase'
          AND p.expires_at IS NOT NULL
          AND p.expires_at > $1
          AND p.expires_at <= $1 + interval '30 days'
        GROUP BY p.id, p.user_id, p.amount
       HAVING (p.amount + COALESCE(SUM(c.amount), 0)) > 0`,
      [now],
    );

    const notified = new Set<string>();
    for (const row of rows) {
      if (notified.has(row.user_id)) continue;
      notified.add(row.user_id);
      await this.notifier.send({ userId: row.user_id, kind: 'credit_expiring' });
    }
    return { sent: notified.size, skipped: rows.length - notified.size };
  }
}

function intervalElapsed(last: Date, now: Date): boolean {
  const elapsedDays = (now.getTime() - last.getTime()) / (24 * 60 * 60 * 1000);
  return elapsedDays >= REMINDER_INTERVAL_DAYS;
}
