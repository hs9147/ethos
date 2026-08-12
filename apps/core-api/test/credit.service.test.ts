/**
 * 크레딧 원장 검증. ADR-0002가 약속한 성질이 실제로 성립하는지 확인한다.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CreditService } from '../src/credits/credit.service.js';
import { closeAll, core, createOrder, createUser } from './helpers.js';

const credits = new CreditService(core);

afterAll(closeAll);

describe('크레딧 원장', () => {
  it('구매하면 잔액이 늘고 원장에 purchase 행이 남는다', async () => {
    const { userId } = await createUser();
    const orderId = await createOrder(userId);

    const result = await credits.recordPurchase(userId, orderId, 10, `buy-${randomUUID()}`);

    expect(result.balance).toBe(10);
    expect(result.replayed).toBe(false);
    const history = await credits.history(userId);
    expect(history).toHaveLength(1);
    expect(history[0].kind).toBe('purchase');
    expect(history[0].amount).toBe(10);
  });

  it('같은 멱등 키의 구매는 두 번 반영되지 않는다 (웹훅 재전송)', async () => {
    const { userId } = await createUser();
    const orderId = await createOrder(userId);
    const key = `buy-${randomUUID()}`;

    await credits.recordPurchase(userId, orderId, 10, key);
    const replay = await credits.recordPurchase(userId, orderId, 10, key);

    expect(replay.replayed).toBe(true);
    expect(replay.balance).toBe(10);
    expect(await credits.history(userId)).toHaveLength(1);
  });

  it('차감은 만료가 임박한 lot부터 FIFO로 소진한다', async () => {
    const { userId } = await createUser();
    const oldOrder = await createOrder(userId, 'starter_3');
    const newOrder = await createOrder(userId, 'pack_10');

    // 먼저 산 3크레딧이 더 빨리 만료된다.
    await credits.recordPurchase(userId, oldOrder, 3, `old-${randomUUID()}`);
    await core.query(
      `UPDATE credit_transactions SET expires_at = now() + interval '1 day'
        WHERE order_id = $1`,
      [oldOrder],
    );
    await credits.recordPurchase(userId, newOrder, 10, `new-${randomUUID()}`);

    // deep(5)을 쓰면 오래된 lot 3 + 새 lot 2로 나뉘어야 한다.
    await credits.consume(userId, 'deep', { reason: 'deep session', idempotencyKey: `c-${randomUUID()}` });

    const { rows } = await core.query<{ lot_order: string; used: number }>(
      `SELECT p.order_id AS lot_order, -SUM(c.amount)::int AS used
         FROM credit_transactions c
         JOIN credit_transactions p ON p.id = c.lot_id
        WHERE c.user_id = $1 AND c.kind = 'consume'
        GROUP BY p.order_id`,
      [userId],
    );
    const byOrder = Object.fromEntries(rows.map((r) => [r.lot_order, r.used]));
    expect(byOrder[oldOrder]).toBe(3);
    expect(byOrder[newOrder]).toBe(2);
    expect(await credits.getBalance(userId)).toBe(8);
  });

  it('잔액이 모자라면 402로 거절하고 원장을 건드리지 않는다', async () => {
    const { userId } = await createUser();
    const orderId = await createOrder(userId, 'starter_3');
    await credits.recordPurchase(userId, orderId, 3, `buy-${randomUUID()}`);

    await expect(
      credits.consume(userId, 'deep', { reason: 'deep session', idempotencyKey: `c-${randomUUID()}` }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_CREDITS' });

    expect(await credits.getBalance(userId)).toBe(3);
    expect(await credits.history(userId)).toHaveLength(1);
  });

  it('세션 환원은 빠져나간 lot 그대로 되돌린다', async () => {
    const { userId } = await createUser();
    const orderId = await createOrder(userId);
    await credits.recordPurchase(userId, orderId, 10, `buy-${randomUUID()}`);

    const sessionId = randomUUID();
    await credits.consume(userId, 'deep', {
      reason: 'deep session',
      sessionId,
      idempotencyKey: `c-${randomUUID()}`,
    });
    expect(await credits.getBalance(userId)).toBe(5);

    const balance = await credits.refundSession(userId, sessionId, 'safety halt refund');
    expect(balance).toBe(10);

    // 환원을 두 번 호출해도 한 번만 반영된다.
    expect(await credits.refundSession(userId, sessionId, 'safety halt refund')).toBe(10);
  });

  it('만료 배치는 유효기간이 지난 잔여분만 소멸시킨다', async () => {
    const { userId } = await createUser();
    const expiring = await createOrder(userId, 'starter_3');
    const fresh = await createOrder(userId, 'pack_10');
    await credits.recordPurchase(userId, expiring, 3, `exp-${randomUUID()}`);
    await credits.recordPurchase(userId, fresh, 10, `ok-${randomUUID()}`);
    await core.query(
      `UPDATE credit_transactions SET expires_at = now() - interval '1 day' WHERE order_id = $1`,
      [expiring],
    );

    const first = await credits.expireLots();
    expect(first.credits).toBeGreaterThanOrEqual(3);
    expect(await credits.getBalance(userId)).toBe(10);

    // 같은 배치를 다시 돌려도 중복 만료되지 않는다.
    await credits.expireLots();
    expect(await credits.getBalance(userId)).toBe(10);
  });

  it('지갑 캐시와 원장 합산이 일치한다', async () => {
    const { userId } = await createUser();
    const orderId = await createOrder(userId);
    await credits.recordPurchase(userId, orderId, 10, `buy-${randomUUID()}`);
    await credits.consume(userId, 'deep', { reason: 'deep', idempotencyKey: `c-${randomUUID()}` });

    const mismatches = await credits.reconcile();
    expect(mismatches.find((m) => m.user_id === userId)).toBeUndefined();
  });

  it('원장 행은 수정·삭제할 수 없다 (추가 전용)', async () => {
    const { userId } = await createUser();
    const orderId = await createOrder(userId);
    await credits.recordPurchase(userId, orderId, 10, `buy-${randomUUID()}`);

    // ethos_app 역할에는 UPDATE/DELETE 권한이 없다.
    // 첫 오류가 트랜잭션을 중단시키므로 문장마다 별도 트랜잭션으로 확인한다.
    const attempt = async (sql: string): Promise<string> =>
      core
        .tx(async (client) => {
          await client.query('SET LOCAL ROLE ethos_app');
          await client.query(sql, [userId]);
          return 'allowed';
        })
        .catch((err: Error) => err.message);

    const denied = [
      await attempt('UPDATE credit_transactions SET amount = 999 WHERE user_id = $1'),
      await attempt('DELETE FROM credit_transactions WHERE user_id = $1'),
    ];

    expect(denied).toHaveLength(2);
    expect(denied.every((m) => /permission denied/i.test(m))).toBe(true);
    expect(await credits.getBalance(userId)).toBe(10);
  });
});

/**
 * `L-1` — **크레딧 차감 지점은 세션 시작 하나다.**
 *
 * 이것이 계약이 된 것은 원장이 society로 옮겨 가기로 확정되었기 때문이다
 * ([IR-2 ①-3 회신 확정](../../../docs/implementation-order.md) §4.3). 차감이 원격
 * 호출이 되면 **차감 지점의 수가 곧 society 장애가 끊는 대화의 범위**가 된다.
 * 지금 하나뿐이라서 "새 대화만 열리지 않고 진행 중 대화는 계속 돈다"가 성립한다.
 *
 * 지점이 하나 더 생기는 것은 **조용한 변경**이다 — 새 호출이 추가돼도 기존 시험은
 * 전부 통과한다. 그래서 호출 자리 자체를 센다.
 */
describe('차감 지점 (L-1)', () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return entry.name.endsWith('.ts') ? [full] : [];
    });

  const src = (): string[] =>
    walk(join(import.meta.dirname, '../src')).map((f) => f.replace(/.*\/src\//, 'src/'));

  const read = (file: string): string =>
    readFileSync(join(import.meta.dirname, '..', file), 'utf8');

  it('credits.consume을 부르는 곳은 세션 시작 하나뿐이다', () => {
    const callers = src().filter((file) => read(file).includes('.consume('));

    expect(callers).toEqual(['src/decisions/session.service.ts']);
  });

  /**
   * **가격을 아는 곳은 차감하는 곳 하나다** (IR-3 `X-2`).
   *
   * society가 자기 원장 옆에 같은 표를 세웠다. 두 벌이 갈려도 아무 말이 없는 것이
   * 결함이었다 — 원장은 society 값으로 차감하고 화면은 ethos 값을 보여 준다.
   * 응답에 실리는 값이 **차감 그 자체**에서 오면 그 어긋남이 생길 자리가 없어진다.
   *
   * 원장이 옮겨 가기 전까지 표 자체는 차감 모듈 안에 남는다 — 차감하려면 값을 알아야
   * 한다. 지킬 수 있는 것은 **그 밖에서는 아무도 모른다**는 것이고, 그것이 결함이
   * 생기던 자리다.
   */
  it('가격표를 읽는 곳은 차감 모듈 밖에 없다', () => {
    const readers = src().filter((file) => read(file).includes('SESSION_COST'));

    expect(readers).toEqual(['src/credits/credit.service.ts']);
  });
});
