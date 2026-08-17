/**
 * 크레딧 원장.
 *
 * ADR-0002: 크레딧은 구매로만 취득하는 유료 재화이며, 원장은 추가 전용이다.
 * 잔액(credit_wallets)은 파생 캐시이고 진실은 언제나 원장 합산이다.
 *
 * 원장 유형의 의미
 *   purchase : 결제 승인으로 크레딧이 생긴다. 이 행이 곧 소진 단위(lot)이며 12개월 후 만료된다.
 *   consume  : 결정 세션 시작으로 차감된다. 어느 lot에서 빠졌는지 lot_id에 남긴다.
 *   refund   : 세션이 안전 게이트로 중단되어 크레딧을 되돌려준다 (돈이 아니라 크레딧의 환원).
 *   expire   : 유효기간이 지난 lot의 잔여분을 소멸시킨다.
 *   adjust   : 결제 취소(환불)로 크레딧을 회수하거나, 운영자가 보정한다. 부호 제약이 없다.
 */
import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import { ApiError } from '../common/errors.js';
import { CoreDb } from '../db/db.service.js';

/**
 * 세션 모드의 **어휘**. 가격표에서 파생하지 않는다 (IR-3 `X-2` ㉠).
 *
 * 어휘를 아는 것과 값을 아는 것은 다른 일이다 — **요청을 검증하는 쪽은 계속 ethos**이고,
 * 값을 아는 쪽은 원장이다. 원장이 society로 가도 이 목록은 남는다.
 */
export const SESSION_MODES = ['quick', 'deep', 'family'] as const;
export type SessionMode = (typeof SESSION_MODES)[number];

/**
 * 세션 모드별 크레딧 소비량. 기획서 "크레딧 소비" 표.
 *
 * **내보내지 않는다.** 가격을 아는 곳은 **차감하는 곳 하나**여야 한다 — 밖에서 읽으면
 * 차감하지 않은 쪽이 차감액을 답하게 되고, 두 값이 갈려도 아무 말이 없다(IR-3 `X-2`).
 * 원장이 society로 가면 이 표도 함께 가고, 그때 `consume`이 원격 호출로 바뀔 뿐
 * **부르는 자리는 그대로다.**
 */
const SESSION_COST: Record<SessionMode, number> = { quick: 1, deep: 5, family: 20 };

/** 구매 크레딧의 유효기간. 기획서 권고값. */
export const CREDIT_VALIDITY = '12 months';

/**
 * `키:번호` 행을 고르는 조건. **`LIKE`를 쓰지 않는다.**
 *
 * 멱등 키는 **클라이언트가 만든다** — `Idempotency-Key` 헤더이고 A2A에서는
 * `message.messageId`다. 그것을 `LIKE '키:%'` 패턴에 그대로 넣으면 `_`와 `%`가
 * 와일드카드로 산다.
 *
 * - `msg_123`은 흔한 모양이고, 이 키는 **다른 키 `msgX123`의 차감을 자기 것으로 본다.**
 *   그러면 새 세션을 열려던 요청이 **이전 세션을 재생으로 돌려받고**, 방금 만든 결정은
 *   대화가 붙지 않은 채 남는다. 사용자는 답한 적 없는 대화의 한복판을 보게 된다.
 * - `%` 하나면 그 사용자의 **아무 차감이나** 걸린다.
 *
 * 접미사가 숫자인 것까지 본다. 접두만 보면 키 `abc`가 키 `abc:0`의 행(`abc:0:0`)까지
 * 자기 것으로 본다 — 같은 종류의 모호함이다.
 */
const SAME_KEY = `left(idempotency_key, length($KEY) + 1) = $KEY || ':'
                  AND substring(idempotency_key from length($KEY) + 2) ~ '^[0-9]+$'`;

interface Lot {
  id: string;
  remaining: number;
}

export interface LedgerEntry {
  id: string;
  kind: string;
  amount: number;
  reason: string;
  created_at: Date;
}

@Injectable()
export class CreditService {
  constructor(@Inject(CoreDb) private readonly db: CoreDb) {}

  async getBalance(userId: string): Promise<number> {
    const { rows } = await this.db.query<{ balance: number }>(
      'SELECT balance FROM credit_wallets WHERE user_id = $1',
      [userId],
    );
    return rows[0]?.balance ?? 0;
  }

  /**
   * 결제 승인 반영. PG 웹훅에서 호출한다.
   * 같은 idempotency_key의 재요청은 원장을 두 번 쓰지 않는다 (웹훅 재전송 대비).
   */
  async recordPurchase(
    userId: string,
    orderId: string,
    credits: number,
    idempotencyKey: string,
  ): Promise<{ balance: number; replayed: boolean }> {
    return this.db.tx(async (client) => {
      const existing = await client.query('SELECT 1 FROM credit_transactions WHERE idempotency_key = $1', [
        idempotencyKey,
      ]);
      if (existing.rowCount) {
        return { balance: await this.balanceIn(client, userId), replayed: true };
      }

      await client.query(
        `INSERT INTO credit_transactions
           (user_id, kind, amount, order_id, idempotency_key, reason, expires_at)
         VALUES ($1, 'purchase', $2, $3, $4, 'credit pack purchase', now() + interval '${CREDIT_VALIDITY}')`,
        [userId, credits, orderId, idempotencyKey],
      );
      const balance = await this.applyToWallet(client, userId, credits);
      return { balance, replayed: false };
    });
  }

  /**
   * 세션 차감. 만료가 임박한 lot부터 FIFO로 소진한다.
   * 잔액이 모자라면 402 INSUFFICIENT_CREDITS.
   *
   * **금액이 아니라 모드를 받는다** (IR-3 `X-2`). 부르는 쪽이 금액을 정하면 차감하지
   * 않은 쪽이 가격을 아는 것이 되고, 두 벌의 가격표가 갈려도 아무 말이 없다.
   * 실제로 빠진 금액은 `charged`로 돌려준다 — **응답에 실릴 값의 출처는 차감 그 자체다.**
   */
  async consume(
    userId: string,
    mode: SessionMode,
    opts: { reason: string; sessionId?: string; idempotencyKey: string },
  ): Promise<{ charged: number; balance: number; replayed: boolean; sessionId: string | null }> {
    const amount = SESSION_COST[mode];
    // 어휘 검증을 통과하지 못한 값이 여기까지 오면 DB 제약에서야 걸린다. 그 전에 끊는다.
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new ApiError('VALIDATION_FAILED', '알 수 없는 대화 모드입니다.');
    }

    return this.db.tx(async (client) => {
      // 재요청 판정. 다중 lot 차감은 행이 여러 개이므로 키에 접미사를 붙인다.
      //
      // 원래 차감이 가리키던 세션과 **그때 실제로 빠진 금액**을 함께 돌려준다. 세션이
      // 없으면 호출자는 "이미 냈다"만 알고 "무엇에 냈는지"를 모르므로 재요청마다 결제
      // 없이 자원을 하나 더 만들게 된다. 금액이 없으면 재요청 응답이 **지금 가격표**로
      // 답하게 되는데, 재요청이 답해야 하는 것은 **그때 낸 값**이다.
      const replay = await client.query<{ session_id: string | null; charged: number }>(
        `SELECT session_id, (-sum(amount))::int AS charged
           FROM credit_transactions WHERE ${SAME_KEY.replaceAll('$KEY', '$1')}
          GROUP BY session_id LIMIT 1`,
        [opts.idempotencyKey],
      );
      if (replay.rowCount) {
        return {
          charged: replay.rows[0].charged,
          balance: await this.balanceIn(client, userId),
          replayed: true,
          sessionId: replay.rows[0].session_id,
        };
      }

      // 같은 사용자의 동시 차감을 직렬화한다.
      await client.query('SELECT 1 FROM credit_wallets WHERE user_id = $1 FOR UPDATE', [userId]);

      const lots = await this.openLots(client, userId);
      const available = lots.reduce((sum, lot) => sum + lot.remaining, 0);
      if (available < amount) {
        throw new ApiError('INSUFFICIENT_CREDITS', `크레딧이 부족합니다. ${amount}크레딧이 필요합니다.`, {
          required: amount,
          balance: available,
        });
      }

      let left = amount;
      let index = 0;
      for (const lot of lots) {
        if (left === 0) break;
        const take = Math.min(lot.remaining, left);
        await client.query(
          `INSERT INTO credit_transactions
             (user_id, kind, amount, session_id, lot_id, idempotency_key, reason)
           VALUES ($1, 'consume', $2, $3, $4, $5, $6)`,
          [userId, -take, opts.sessionId ?? null, lot.id, `${opts.idempotencyKey}:${index}`, opts.reason],
        );
        left -= take;
        index += 1;
      }

      const balance = await this.applyToWallet(client, userId, -amount);
      return { charged: amount, balance, replayed: false, sessionId: opts.sessionId ?? null };
    });
  }

  /**
   * 이 멱등 키가 이미 가리키는 세션. 없으면 `null`이다.
   *
   * `consume`은 재요청을 스스로 걸러내지만, **그 전에 만들어진 자원까지 되돌리지는
   * 못한다.** 차감보다 앞서 자원을 만드는 호출자는 차감에 닿기 전에 이것을 먼저 본다.
   */
  async sessionForKey(userId: string, idempotencyKey: string): Promise<string | null> {
    const { rows } = await this.db.query<{ session_id: string | null }>(
      `SELECT session_id FROM credit_transactions
        WHERE user_id = $1 AND ${SAME_KEY.replaceAll('$KEY', '$2')} LIMIT 1`,
      [userId, idempotencyKey],
    );
    return rows[0]?.session_id ?? null;
  }

  /**
   * 세션 차감분 환원. 안전 게이트로 중단된 세션에서 호출한다 (API 명세 422 SAFETY_LIMITED).
   * 빠져나간 lot 그대로 되돌려 lot별 잔여가 어긋나지 않게 한다.
   */
  async refundSession(userId: string, sessionId: string, reason: string): Promise<number> {
    return this.db.tx(async (client) => {
      const key = `refund:${sessionId}`;
      const replay = await client.query(
        `SELECT 1 FROM credit_transactions WHERE ${SAME_KEY.replaceAll('$KEY', '$1')}`,
        [key],
      );
      if (replay.rowCount) return this.balanceIn(client, userId);

      const { rows: consumed } = await client.query<{ lot_id: string; amount: number }>(
        `SELECT lot_id, SUM(amount)::int AS amount
           FROM credit_transactions
          WHERE session_id = $1 AND kind = 'consume'
          GROUP BY lot_id`,
        [sessionId],
      );
      if (consumed.length === 0) return this.balanceIn(client, userId);

      let total = 0;
      for (const [i, row] of consumed.entries()) {
        const give = -row.amount; // consume은 음수이므로 뒤집으면 환원액
        await client.query(
          `INSERT INTO credit_transactions
             (user_id, kind, amount, session_id, lot_id, idempotency_key, reason)
           VALUES ($1, 'refund', $2, $3, $4, $5, $6)`,
          [userId, give, sessionId, row.lot_id, `${key}:${i}`, reason],
        );
        total += give;
      }
      return this.applyToWallet(client, userId, total);
    });
  }

  /**
   * 만료 배치. 유효기간이 지난 lot의 잔여분을 소멸시킨다.
   * 멱등 키에 lot id를 넣어 같은 날 두 번 돌아도 중복 만료되지 않는다.
   */
  async expireLots(now = new Date()): Promise<{ expired: number; credits: number }> {
    return this.db.tx(async (client) => {
      const { rows } = await client.query<{ id: string; user_id: string; remaining: number }>(
        `SELECT p.id, p.user_id, (p.amount + COALESCE(SUM(c.amount), 0))::int AS remaining
           FROM credit_transactions p
           LEFT JOIN credit_transactions c ON c.lot_id = p.id
          WHERE p.kind = 'purchase' AND p.expires_at IS NOT NULL AND p.expires_at <= $1
          GROUP BY p.id, p.user_id, p.amount
         HAVING (p.amount + COALESCE(SUM(c.amount), 0)) > 0`,
        [now],
      );

      let credits = 0;
      for (const lot of rows) {
        await client.query(
          `INSERT INTO credit_transactions (user_id, kind, amount, lot_id, idempotency_key, reason)
           VALUES ($1, 'expire', $2, $3, $4, 'credit validity elapsed')
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [lot.user_id, -lot.remaining, lot.id, `expire:${lot.id}`],
        );
        await this.applyToWallet(client, lot.user_id, -lot.remaining);
        credits += lot.remaining;
      }
      return { expired: rows.length, credits };
    });
  }

  /** 대사 배치. 지갑 캐시와 원장 합산의 불일치를 찾는다. */
  async reconcile(): Promise<Array<{ user_id: string; wallet: number; ledger: number }>> {
    const { rows } = await this.db.query<{ user_id: string; wallet: number; ledger: number }>(
      `SELECT w.user_id, w.balance AS wallet, COALESCE(l.balance, 0) AS ledger
         FROM credit_wallets w
         LEFT JOIN credit_ledger_balances l ON l.user_id = w.user_id
        WHERE w.balance <> COALESCE(l.balance, 0)`,
    );
    return rows;
  }

  async history(userId: string, limit = 20): Promise<LedgerEntry[]> {
    const { rows } = await this.db.query<LedgerEntry>(
      `SELECT id, kind, amount, reason, created_at
         FROM credit_transactions WHERE user_id = $1
        ORDER BY created_at DESC, id LIMIT $2`,
      [userId, limit],
    );
    return rows;
  }

  /** 만료 예정 잔여분. 지갑 조회에 함께 노출한다 (사전 고지). */
  async expiringLots(userId: string): Promise<Array<{ amount: number; expires_at: Date }>> {
    const { rows } = await this.db.query<{ amount: number; expires_at: Date }>(
      `SELECT (p.amount + COALESCE(SUM(c.amount), 0))::int AS amount, p.expires_at
         FROM credit_transactions p
         LEFT JOIN credit_transactions c ON c.lot_id = p.id
        WHERE p.user_id = $1 AND p.kind = 'purchase'
          AND p.expires_at IS NOT NULL AND p.expires_at > now()
        GROUP BY p.id, p.amount, p.expires_at
       HAVING (p.amount + COALESCE(SUM(c.amount), 0)) > 0
        ORDER BY p.expires_at`,
      [userId],
    );
    return rows;
  }

  private async openLots(client: pg.PoolClient, userId: string): Promise<Lot[]> {
    const { rows } = await client.query<Lot>(
      `SELECT p.id, (p.amount + COALESCE(SUM(c.amount), 0))::int AS remaining
         FROM credit_transactions p
         LEFT JOIN credit_transactions c ON c.lot_id = p.id
        WHERE p.user_id = $1 AND p.kind = 'purchase'
          AND (p.expires_at IS NULL OR p.expires_at > now())
        GROUP BY p.id, p.amount, p.expires_at
       HAVING (p.amount + COALESCE(SUM(c.amount), 0)) > 0
        ORDER BY p.expires_at ASC NULLS LAST, p.created_at ASC`,
      [userId],
    );
    return rows;
  }

  private async applyToWallet(client: pg.PoolClient, userId: string, delta: number): Promise<number> {
    // INSERT ... ON CONFLICT DO UPDATE는 쓸 수 없다. PostgreSQL이 충돌을 감지하기 전에
    // 삽입 후보 행에 CHECK(balance >= 0)를 먼저 평가하므로, 음수 delta가 그대로 걸린다.
    // 지갑 행을 먼저 보장한 뒤 UPDATE로 증감한다.
    await client.query(
      'INSERT INTO credit_wallets (user_id, balance) VALUES ($1, 0) ON CONFLICT DO NOTHING',
      [userId],
    );
    const { rows } = await client.query<{ balance: number }>(
      `UPDATE credit_wallets SET balance = balance + $2, updated_at = now()
        WHERE user_id = $1 RETURNING balance`,
      [userId, delta],
    );
    return rows[0].balance;
  }

  private async balanceIn(client: pg.PoolClient, userId: string): Promise<number> {
    const { rows } = await client.query<{ balance: number }>(
      'SELECT balance FROM credit_wallets WHERE user_id = $1',
      [userId],
    );
    return rows[0]?.balance ?? 0;
  }
}
