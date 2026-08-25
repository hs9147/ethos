/**
 * KPI 집계.
 *
 * 기획서 "성공 지표" 표를 질의로 옮긴 것이다. 목적은 대시보드가 예뻐 보이는 게 아니라
 * **파일럿의 킬 크라이테리아를 판정하는 것**이다 — 그래서 각 지표에 하한선을 붙이고
 * 미달 여부를 함께 돌려준다.
 *
 * ADR-0009: 습관 지표는 두 DB를 가로지른다. Community에서는 집계 수치만 가져오고
 * 상관은 여기서 한다. 답변 본문은 이 서비스에 들어오지 않는다.
 */
import { Inject, Injectable } from '@nestjs/common';
import { CommunityDb, CoreDb } from '../db/db.service.js';

/** 기획서 KPI 표의 목표 가설. 파일럿 첫 4주는 베이스라인 측정 기간이다. */
export const TARGETS = {
  habit7d: 0.4,
  habit30d: 0.2,
  activation: 0.7,
  valueReached: 0.6,
  repeatUse: 0.4,
  retro30d: 0.4,
  firstPurchase: 0.05,
  repurchase90d: 0.3,
  usefulness: 4.0,
} as const;

/** 기획서 "검증 중단·피벗 기준"의 하한선. 목표 미달이 아니라 이 값을 밑돌면 재설계다. */
export const FLOORS = {
  habit30d: 0.1,
  firstPurchase: 0.02,
  valueReached: 0.3,
  safetyIncidents: 0,
} as const;

export interface Ratio {
  numerator: number;
  denominator: number;
  /** 분모가 0이면 null이다. 0%와 "아직 잴 수 없음"을 구분한다. */
  value: number | null;
}

export interface MetricsReport {
  window_days: number;
  north_star: Ratio;
  habit: { first_week: Ratio; day_30: Ratio; sharing_rate: Ratio };
  activation: { statement_confirmed: Ratio; first_card: Ratio; repeat_use: Ratio };
  retro: { within_30d: Ratio };
  payment: { first_purchase_30d: Ratio; repurchase_90d: Ratio };
  quality: { usefulness_avg: number | null; fallback_rate: Ratio; memory_edit_rate: Ratio };
  safety: { halt_and_refer: number; limit_mode: number };
  kill_criteria: Array<{ name: string; floor: number; actual: number | null; breached: boolean }>;
}

function ratio(numerator: number, denominator: number): Ratio {
  return { numerator, denominator, value: denominator === 0 ? null : numerator / denominator };
}

@Injectable()
export class MetricsService {
  constructor(
    @Inject(CoreDb) private readonly core: CoreDb,
    @Inject(CommunityDb) private readonly community: CommunityDb,
  ) {}

  async report(windowDays = 30): Promise<MetricsReport> {
    const [northStar, habit, activation, retro, payment, quality, safety] = await Promise.all([
      this.northStar(windowDays),
      this.habit(),
      this.activation(windowDays),
      this.retro(windowDays),
      this.payment(),
      this.quality(windowDays),
      this.safety(windowDays),
    ]);

    return {
      window_days: windowDays,
      north_star: northStar,
      habit,
      activation,
      retro,
      payment,
      quality,
      safety,
      kill_criteria: [
        {
          name: '습관 유지 (30일 시점 주 3회 이상)',
          floor: FLOORS.habit30d,
          actual: habit.day_30.value,
          breached: below(habit.day_30.value, FLOORS.habit30d),
        },
        {
          name: '첫 크레딧 구매 (가입 후 30일 내)',
          floor: FLOORS.firstPurchase,
          actual: payment.first_purchase_30d.value,
          breached: below(payment.first_purchase_30d.value, FLOORS.firstPurchase),
        },
        {
          name: '첫 Decision Card 완성',
          floor: FLOORS.valueReached,
          actual: activation.first_card.value,
          breached: below(activation.first_card.value, FLOORS.valueReached),
        },
        {
          name: '심각한 안전 사고',
          floor: FLOORS.safetyIncidents,
          actual: safety.halt_and_refer,
          // 이 항목만 "많으면 위반"이다. 나머지는 "적으면 위반".
          breached: safety.halt_and_refer > FLOORS.safetyIncidents,
        },
      ],
    };
  }

  /**
   * 북극성: 확정된 결정 중 30일 이내 회고까지 마친 비율.
   *
   * 분모는 "확정된 지 30일이 지난 결정"이다. 어제 확정한 결정을 분모에 넣으면
   * 아직 회고할 시간이 없었다는 이유로 지표가 내려간다.
   */
  private async northStar(windowDays: number): Promise<Ratio> {
    const { rows } = await this.core.query<{ eligible: string; reviewed: string }>(
      `WITH cards AS (
         SELECT s.case_id, min(s.created_at) AS committed_at
           FROM decision_snapshots s
           JOIN decision_cases c ON c.id = s.case_id AND c.deleted_at IS NULL
          WHERE s.kind = 'card' AND s.created_at > now() - ($1 || ' days')::interval
          GROUP BY s.case_id
       )
       SELECT count(*) FILTER (WHERE committed_at <= now() - interval '30 days') AS eligible,
              count(*) FILTER (
                WHERE committed_at <= now() - interval '30 days'
                  AND EXISTS (SELECT 1 FROM outcome_reviews r
                               WHERE r.case_id = cards.case_id
                                 AND r.deleted_at IS NULL
                                 AND r.reviewed_at <= cards.committed_at + interval '30 days')
              ) AS reviewed
         FROM cards`,
      [windowDays + 30],
    );
    return ratio(Number(rows[0].reviewed), Number(rows[0].eligible));
  }

  /**
   * 습관 지표. ADR-0009에 따라 Community에서는 집계만 가져와 여기서 상관시킨다.
   */
  private async habit(): Promise<MetricsReport['habit']> {
    const { rows: members } = await this.core.query<{
      community_member_id: string;
      created_at: Date;
      signed_up_on: Date;
    }>(
      // `signed_up_on`을 함께 받는다. 답변 쪽이 `::date`이므로 **같은 방식으로
      // 자른 값**이 있어야 창을 비교할 수 있다 — 아래 `signupDay` 참조.
      `SELECT m.community_member_id, u.created_at, u.created_at::date AS signed_up_on
         FROM community_member_map m
         JOIN users u ON u.id = m.user_id
        WHERE u.deleted_at IS NULL`,
    );

    if (members.length === 0) {
      return { first_week: ratio(0, 0), day_30: ratio(0, 0), sharing_rate: await this.sharing() };
    }

    // 넘어오는 것은 회원 식별자와 답변 날짜뿐이다. 본문은 조회하지 않는다.
    const ids = members.map((m) => m.community_member_id);
    const { rows: activity } = await this.community.query<{
      community_member_id: string;
      answered_on: Date;
    }>(
      `SELECT community_member_id, created_at::date AS answered_on
         FROM daily_answers
        WHERE community_member_id = ANY($1::uuid[])`,
      [ids],
    );

    const byMember = new Map<string, Date[]>();
    for (const row of activity) {
      const list = byMember.get(row.community_member_id) ?? [];
      list.push(row.answered_on);
      byMember.set(row.community_member_id, list);
    }

    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    let week1Eligible = 0;
    let week1Hit = 0;
    let day30Eligible = 0;
    let day30Hit = 0;

    for (const member of members) {
      const signup = member.created_at.getTime();
      const dates = byMember.get(member.community_member_id) ?? [];

      /**
       * **창은 날짜로 잰다.** `answered_on`은 `::date`라 자정이고, 가입은 시각이다.
       * 둘을 그대로 비교하면 **가입 당일에 낸 답변이 통째로 빠진다** — 자정이 가입
       * 시각보다 앞서기 때문이다.
       *
       * 게다가 그 어긋남의 크기가 **실행 환경의 타임존에 달려 있었다.** pg는 세션
       * 타임존(UTC)에서 날짜를 뽑고 드라이버는 그것을 **로컬 자정**으로 되살리므로,
       * UTC 밖에서는 답변이 하루 가까이 앞당겨진다. CI가 UTC 러너라 이 결함이
       * 드러나지 않았다 — KST에서 첫 주 집계가 0이 되는 것으로 실측했다.
       *
       * 가입도 `::date`로 받아 **양쪽을 같은 방식으로 자른다.** 어긋남이 양쪽에
       * 똑같이 실리므로 상쇄된다.
       */
      const signupDay = member.signed_up_on.getTime();

      // 판정 대상 여부는 종전대로 **시각**으로 본다 — «가입 후 7일이 지났는가»는
      // 날짜가 아니라 경과 시간의 물음이고, 여기서 바꿀 이유가 없다.
      if (now - signup >= 7 * DAY) {
        week1Eligible += 1;
        const inFirstWeek = dates.filter(
          (d) => d.getTime() >= signupDay && d.getTime() < signupDay + 7 * DAY,
        );
        if (inFirstWeek.length >= 3) week1Hit += 1;
      }

      // 30일 시점의 유지 여부는 그 직전 7일 활동으로 본다.
      if (now - signup >= 30 * DAY) {
        day30Eligible += 1;
        const around30 = dates.filter(
          (d) => d.getTime() >= signupDay + 23 * DAY && d.getTime() < signupDay + 30 * DAY,
        );
        if (around30.length >= 3) day30Hit += 1;
      }
    }

    return {
      first_week: ratio(week1Hit, week1Eligible),
      day_30: ratio(day30Hit, day30Eligible),
      sharing_rate: await this.sharing(),
    };
  }

  /** 답변 작성자 중 공유를 선택한 비율. 강요하지 않으므로 목표치를 두지 않는다. */
  private async sharing(): Promise<Ratio> {
    const { rows } = await this.community.query<{ shared: string; total: string }>(
      `SELECT count(*) FILTER (WHERE shared) AS shared, count(*) AS total FROM daily_answers`,
    );
    return ratio(Number(rows[0].shared), Number(rows[0].total));
  }

  private async activation(windowDays: number): Promise<MetricsReport['activation']> {
    const { rows } = await this.core.query<{
      with_case: string;
      with_statement: string;
      with_card: string;
      repeat_users: string;
    }>(
      `WITH scoped AS (
         SELECT c.created_by AS user_id, c.id, c.statement_enc, c.created_at
           FROM decision_cases c
          WHERE c.deleted_at IS NULL AND c.created_at > now() - ($1 || ' days')::interval
       )
       SELECT count(DISTINCT user_id) AS with_case,
              count(DISTINCT user_id) FILTER (WHERE statement_enc IS NOT NULL) AS with_statement,
              count(DISTINCT user_id) FILTER (
                WHERE EXISTS (SELECT 1 FROM decision_snapshots s
                               WHERE s.case_id = scoped.id AND s.kind = 'card')
              ) AS with_card,
              count(DISTINCT user_id) FILTER (
                WHERE (SELECT count(*) FROM scoped inner_s WHERE inner_s.user_id = scoped.user_id) >= 2
              ) AS repeat_users
         FROM scoped`,
      [windowDays],
    );
    const base = Number(rows[0].with_case);
    return {
      statement_confirmed: ratio(Number(rows[0].with_statement), base),
      first_card: ratio(Number(rows[0].with_card), base),
      repeat_use: ratio(Number(rows[0].repeat_users), base),
    };
  }

  private async retro(windowDays: number): Promise<MetricsReport['retro']> {
    const { rows } = await this.core.query<{ due: string; done: string }>(
      `WITH committed AS (
         SELECT a.case_id, a.review_date
           FROM action_commitments a
           JOIN decision_cases c ON c.id = a.case_id AND c.deleted_at IS NULL
          WHERE a.deleted_at IS NULL
            AND a.review_date <= current_date
            AND a.review_date > current_date - ($1 || ' days')::interval
       )
       SELECT count(*) AS due,
              count(*) FILTER (
                WHERE EXISTS (SELECT 1 FROM outcome_reviews r
                               WHERE r.case_id = committed.case_id AND r.deleted_at IS NULL)
              ) AS done
         FROM committed`,
      [windowDays],
    );
    return { within_30d: ratio(Number(rows[0].done), Number(rows[0].due)) };
  }

  /**
   * 지불 지표.
   * 크레딧은 구매로만 생기므로(ADR-0002) 원장의 purchase 행이 곧 결제다.
   * 시드로 넣은 크레딧은 사유에 표시되어 있어 걸러낸다.
   */
  private async payment(): Promise<MetricsReport['payment']> {
    const { rows } = await this.core.query<{
      eligible: string;
      purchased: string;
      repurchase_eligible: string;
      repurchased: string;
    }>(
      `WITH firsts AS (
         SELECT u.id AS user_id, u.created_at AS signed_up,
                min(t.created_at) FILTER (WHERE t.kind = 'purchase'
                                            AND t.reason NOT LIKE 'dev seed%') AS first_purchase
           FROM users u
           LEFT JOIN credit_transactions t ON t.user_id = u.id
          WHERE u.deleted_at IS NULL
          GROUP BY u.id, u.created_at
       )
       SELECT count(*) FILTER (WHERE signed_up <= now() - interval '30 days') AS eligible,
              count(*) FILTER (WHERE signed_up <= now() - interval '30 days'
                                 AND first_purchase <= signed_up + interval '30 days') AS purchased,
              count(*) FILTER (WHERE first_purchase IS NOT NULL
                                 AND first_purchase <= now() - interval '90 days') AS repurchase_eligible,
              count(*) FILTER (
                WHERE first_purchase IS NOT NULL
                  AND first_purchase <= now() - interval '90 days'
                  AND EXISTS (SELECT 1 FROM credit_transactions t2
                               WHERE t2.user_id = firsts.user_id AND t2.kind = 'purchase'
                                 AND t2.reason NOT LIKE 'dev seed%'
                                 AND t2.created_at > firsts.first_purchase
                                 AND t2.created_at <= firsts.first_purchase + interval '90 days')
              ) AS repurchased
         FROM firsts`,
    );
    return {
      first_purchase_30d: ratio(Number(rows[0].purchased), Number(rows[0].eligible)),
      repurchase_90d: ratio(Number(rows[0].repurchased), Number(rows[0].repurchase_eligible)),
    };
  }

  private async quality(windowDays: number): Promise<MetricsReport['quality']> {
    const { rows: q } = await this.core.query<{
      usefulness: string | null;
      asked: string;
      fallback: string;
    }>(
      `SELECT avg(usefulness) AS usefulness,
              count(*) AS asked,
              count(*) FILTER (WHERE model_id = 'fallback') AS fallback
         FROM question_events WHERE created_at > now() - ($1 || ' days')::interval`,
      [windowDays],
    );

    // 기억을 고치거나 지운 비율. 높으면 AI가 사용자를 잘못 읽고 있다는 신호다.
    const { rows: m } = await this.core.query<{ approved: string; touched: string }>(
      `SELECT count(*) FILTER (WHERE status = 'approved' OR status = 'rejected') AS approved,
              count(*) FILTER (WHERE status = 'rejected' OR deleted_at IS NOT NULL) AS touched
         FROM memory_items WHERE created_at > now() - ($1 || ' days')::interval`,
      [windowDays],
    );

    return {
      usefulness_avg: q[0].usefulness === null ? null : Number(q[0].usefulness),
      fallback_rate: ratio(Number(q[0].fallback), Number(q[0].asked)),
      memory_edit_rate: ratio(Number(m[0].touched), Number(m[0].approved)),
    };
  }

  private async safety(windowDays: number): Promise<MetricsReport['safety']> {
    const { rows } = await this.core.query<{ risk_level: string; count: string }>(
      `SELECT risk_level, count(*) FROM safety_events
        WHERE created_at > now() - ($1 || ' days')::interval GROUP BY risk_level`,
      [windowDays],
    );
    const byLevel = Object.fromEntries(rows.map((r) => [r.risk_level, Number(r.count)]));
    return {
      halt_and_refer: byLevel.halt_and_refer ?? 0,
      limit_mode: byLevel.limit_mode ?? 0,
    };
  }
}

/** 아직 잴 수 없는 지표는 위반이 아니다. null을 0으로 취급하면 파일럿 첫날 전부 빨간불이 된다. */
function below(actual: number | null, floor: number): boolean {
  return actual !== null && actual < floor;
}
