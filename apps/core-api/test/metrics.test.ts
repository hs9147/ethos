/**
 * KPI 집계 검증 (M6-02).
 *
 * 지표는 틀려도 조용하다 — 그래서 "숫자가 나온다"가 아니라 **분모가 무엇인지**를
 * 확인한다. 잘못된 분모는 잘못된 사업 판단으로 이어진다.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { MetricsService, FLOORS } from '../src/metrics/metrics.service.js';
import { CreditService } from '../src/credits/credit.service.js';
import { DecisionService } from '../src/decisions/decision.service.js';
import { closeAll, community, core, createOrder, createUser, crypto } from './helpers.js';

const metrics = new MetricsService(core, community);
const credits = new CreditService(core);
const decisions = new DecisionService(core, crypto);

/** 가입일을 과거로 돌린 사용자. 습관·지불 지표는 시간이 지나야 판정 대상이 된다. */
async function agedUser(daysAgo: number) {
  const { userId, tenantId } = await createUser();
  await core.query(
    `UPDATE users SET created_at = now() - ($2 || ' days')::interval WHERE id = $1`,
    [userId, daysAgo],
  );
  const { rows } = await core.query<{ community_member_id: string }>(
    `INSERT INTO community_member_map (user_id, display_name_enc) VALUES ($1, $2)
     RETURNING community_member_id`,
    [userId, crypto.encrypt('익명')],
  );
  return { userId, tenantId, memberId: rows[0].community_member_id };
}

/** 특정 날짜에 답변한 것으로 기록한다. 질문은 하루 하나이므로 날짜마다 새로 만든다. */
let seq = 0;
async function answerOn(memberId: string, daysAgo: number) {
  seq += 1;
  const { rows } = await community.query<{ id: string }>(
    `INSERT INTO daily_questions (question, question_type, publish_date)
     VALUES ($1, 'identity', current_date - ($2 || ' days')::interval)
     ON CONFLICT (publish_date) DO UPDATE SET question = daily_questions.question
     RETURNING id`,
    [`질문 ${seq}`, daysAgo],
  );
  await community.query(
    `INSERT INTO daily_answers
       (question_id, community_member_id, body, display_name, shared, pii_check_version, created_at)
     VALUES ($1, $2, $3, '익명', true, 'rules-1', now() - ($4 || ' days')::interval)`,
    [rows[0].id, memberId, `답변 ${seq}`, daysAgo],
  );
}

afterAll(closeAll);

describe('북극성', () => {
  it('확정한 지 30일이 안 된 결정은 분모에 넣지 않는다', async () => {
    const { userId, tenantId } = await createUser();
    const decision = await decisions.create(userId, tenantId, '최근 확정');
    await decisions.commit(decision.id, userId, {
      statement: '실험한다',
      payload: {},
      reviewDate: '2027-01-01',
    });

    const before = await metrics.report(60);

    // 방금 확정했으므로 회고할 시간이 없었다. 분모에서 빠져야 지표가 왜곡되지 않는다.
    const { rows } = await core.query<{ count: string }>(
      `SELECT count(*) FROM decision_snapshots WHERE case_id = $1 AND kind = 'card'`,
      [decision.id],
    );
    expect(Number(rows[0].count)).toBe(1);
    expect(before.north_star.denominator).toBe(0);
  });

  it('30일이 지나고 회고까지 마친 결정을 센다', async () => {
    const { userId, tenantId } = await createUser();
    const decision = await decisions.create(userId, tenantId, '오래된 확정');
    const card = await decisions.commit(decision.id, userId, {
      statement: '실험한다',
      payload: {},
      reviewDate: '2026-01-01',
    });
    // 40일 전에 확정하고 10일 뒤에 회고한 것으로 만든다.
    await core.query(
      `UPDATE decision_snapshots SET created_at = now() - interval '40 days' WHERE id = $1`,
      [card.card_id],
    );
    await decisions.review(decision.id, userId, { wentWell: '좋았다' });
    await core.query(
      `UPDATE outcome_reviews SET reviewed_at = now() - interval '30 days' WHERE case_id = $1`,
      [decision.id],
    );

    const report = await metrics.report(60);

    expect(report.north_star.denominator).toBeGreaterThanOrEqual(1);
    expect(report.north_star.numerator).toBeGreaterThanOrEqual(1);
  });
});

describe('습관 (ADR-0009 경계 넘기)', () => {
  it('가입 후 7일 내 3회 이상 답변하면 달성으로 센다', async () => {
    const { memberId } = await agedUser(10);
    for (const d of [9, 8, 7]) await answerOn(memberId, d);

    const report = await metrics.report(30);

    expect(report.habit.first_week.denominator).toBeGreaterThanOrEqual(1);
    expect(report.habit.first_week.numerator).toBeGreaterThanOrEqual(1);
  });

  it('가입 당일에 낸 답변도 첫 주에 든다 — 창을 날짜로 재기 때문이다', async () => {
    // 가입 시각과 **같은 날**에 낸 답변만으로 채운다. 종전에는 `answered_on`이
    // `::date`(자정)이고 가입은 시각이라, 자정이 가입 시각보다 앞서 **가입 당일이
    // 통째로 빠졌다.** 어긋남의 크기가 실행 환경의 타임존에 달려 있어 UTC 러너에서는
    // 드러나지 않았고, KST에서 첫 주 집계가 0이 되는 것으로 잡혔다.
    // **셋 중 하나가 가입 당일이다.** 같은 날에 여러 건을 넣을 수는 없다 —
    // `daily_questions`가 `publish_date`로 유일하고 답변도 질문당 하나다.
    // 그래서 «당일이 빠지면 2건이 되어 3건 문턱을 못 넘는다»로 격리한다.
    const before = await metrics.report(30);
    const { memberId } = await agedUser(10);
    for (const d of [10, 9, 8]) await answerOn(memberId, d);

    const after = await metrics.report(30);

    expect(after.habit.first_week.numerator).toBe(before.habit.first_week.numerator + 1);
  });

  it('가입한 지 7일이 안 된 사용자는 판정하지 않는다', async () => {
    const before = await metrics.report(30);
    await agedUser(2);

    const after = await metrics.report(30);

    // 분모가 늘지 않아야 한다 — 아직 7일이 지나지 않았다.
    expect(after.habit.first_week.denominator).toBe(before.habit.first_week.denominator);
  });

  it('답변이 없으면 분모에는 들어가고 분자에는 안 들어간다', async () => {
    const before = await metrics.report(30);
    await agedUser(10);

    const after = await metrics.report(30);

    expect(after.habit.first_week.denominator).toBe(before.habit.first_week.denominator + 1);
    expect(after.habit.first_week.numerator).toBe(before.habit.first_week.numerator);
  });

  it('공유 선택 비율을 집계한다', async () => {
    const report = await metrics.report(30);
    expect(report.habit.sharing_rate.denominator).toBeGreaterThan(0);
    expect(report.habit.sharing_rate.value).toBeGreaterThanOrEqual(0);
  });
});

describe('지불', () => {
  it('시드로 넣은 크레딧은 구매로 세지 않는다', async () => {
    const { userId } = await agedUser(40);
    const orderId = await createOrder(userId);
    await core.query(
      `INSERT INTO credit_transactions (user_id, kind, amount, order_id, idempotency_key, reason, expires_at)
       VALUES ($1, 'purchase', 30, $2, $3, 'dev seed (not a real payment)', now() + interval '12 months')`,
      [userId, orderId, `seed-${randomUUID()}`],
    );

    const report = await metrics.report(30);
    const purchasers = report.payment.first_purchase_30d.numerator;

    // 같은 사용자에게 실제 구매를 추가하면 그때 비로소 분자가 늘어난다.
    await credits.recordPurchase(userId, orderId, 10, `real-${randomUUID()}`);
    await core.query(
      `UPDATE credit_transactions SET created_at = (SELECT created_at FROM users WHERE id = $1) + interval '1 day'
        WHERE user_id = $1 AND reason = 'credit pack purchase'`,
      [userId],
    );
    const after = await metrics.report(30);
    expect(after.payment.first_purchase_30d.numerator).toBe(purchasers + 1);
  });

  it('가입한 지 30일이 안 된 사용자는 지불 판정 대상이 아니다', async () => {
    const before = await metrics.report(30);
    await agedUser(5);

    const after = await metrics.report(30);

    expect(after.payment.first_purchase_30d.denominator).toBe(
      before.payment.first_purchase_30d.denominator,
    );
  });
});

describe('킬 크라이테리아', () => {
  it('하한선과 실측을 함께 돌려준다', async () => {
    const report = await metrics.report(30);

    const names = report.kill_criteria.map((c) => c.name);
    expect(names).toHaveLength(4);
    expect(report.kill_criteria.every((c) => typeof c.floor === 'number')).toBe(true);
  });

  it('아직 잴 수 없는 지표는 위반으로 표시하지 않는다', async () => {
    const report = await metrics.report(30);

    for (const criterion of report.kill_criteria) {
      if (criterion.actual === null) expect(criterion.breached).toBe(false);
    }
  });

  it('안전 사고는 적을수록이 아니라 없을수록 좋다', async () => {
    const report = await metrics.report(30);
    const safety = report.kill_criteria.find((c) => c.name.includes('안전'));

    expect(safety?.floor).toBe(FLOORS.safetyIncidents);
    // 다른 항목과 부호가 반대다 — 실측이 하한선보다 크면 위반이다.
    expect(safety?.breached).toBe(report.safety.halt_and_refer > 0);
  });
});

describe('비율 표현', () => {
  it('분모가 0이면 값이 null이다', async () => {
    // 0%와 "아직 잴 수 없음"이 구분되지 않으면 파일럿 첫날 전부 빨간불이 된다.
    const report = await metrics.report(1);
    for (const r of [report.north_star, report.retro.within_30d]) {
      if (r.denominator === 0) expect(r.value).toBeNull();
    }
  });

  it('분자와 분모를 함께 노출한다', async () => {
    const report = await metrics.report(30);
    expect(report.habit.first_week).toHaveProperty('numerator');
    expect(report.habit.first_week).toHaveProperty('denominator');
  });
});
