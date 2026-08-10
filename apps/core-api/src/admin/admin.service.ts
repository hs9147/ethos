/**
 * 운영 기능: 모더레이션, 품질 대시보드, 원문 열람.
 *
 * 원칙 하나가 이 서비스 전체를 지배한다 — **운영자의 데이터 접근은 절대 조용하지 않다.**
 * 원문을 보려면 사유를 적어야 하고, 그 사실은 지울 수 없는 감사 기록으로 남는다
 * (audit_events는 앱 역할에서 UPDATE/DELETE가 회수되어 있다).
 */
import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { CommunityDb, CoreDb } from '../db/db.service.js';
import { FieldCrypto, FieldCryptoToken } from '../crypto/field-crypto.js';

export type ModerationAction = 'hide' | 'remove' | 'restore' | 'dismiss';

export interface ReportRow {
  report_id: string;
  answer_id: string;
  reason: string;
  detail: string | null;
  status: string;
  created_at: Date;
  body: string;
  answer_status: string;
  vote_count: number;
}

export interface QueuedQuestion {
  id: string;
  question: string;
  question_type: string;
  publish_date: string;
  answer_count: number;
}

export interface QuestionQueue {
  /** 오늘부터 연속으로 채워진 날 수. */
  depth: number;
  /** 처음으로 비어 있는 날. null이면 조회 구간이 전부 찼다. */
  first_gap: string | null;
  questions: QueuedQuestion[];
}

export interface QualityMetrics {
  questions_asked: number;
  answered: number;
  skipped: number;
  fallback_rate: number;
  duplicate_rate: number;
  usefulness_avg: number | null;
  by_stage: Array<{ stage: string; asked: number; answered: number }>;
  safety_events: Array<{ risk_level: string; count: number }>;
  /** 7일 넘게 답을 기다리다 멈춘 자문 (3차 답변서 Q-12의 관측 항목). */
  abandoned_sessions: number;
}

@Injectable()
export class AdminService {
  constructor(
    @Inject(CoreDb) private readonly core: CoreDb,
    @Inject(CommunityDb) private readonly community: CommunityDb,
    @Inject(FieldCryptoToken) private readonly crypto: FieldCrypto,
  ) {}

  /** 신고 큐. 처리되지 않은 것이 먼저다. */
  async reportQueue(status = 'open', limit = 20): Promise<ReportRow[]> {
    const { rows } = await this.community.query<ReportRow>(
      `SELECT r.id AS report_id, r.answer_id, r.reason, r.detail, r.status, r.created_at,
              a.body, a.status AS answer_status, a.vote_count
         FROM answer_reports r
         JOIN daily_answers a ON a.id = r.answer_id
        WHERE r.status = $1
        ORDER BY r.created_at
        LIMIT $2`,
      [status, limit],
    );
    return rows;
  }

  /**
   * 모더레이션 조치.
   *
   * 조치 이력은 Community DB에, 감사 기록은 Core DB에 남긴다 — 두 DB에 걸친
   * 트랜잭션은 없으므로(ADR-0003) 조치를 먼저 하고 감사를 뒤에 쓴다.
   * 감사 기록이 유실되는 것보다 조치가 유실되는 편이 위험하기 때문이다.
   */
  async moderate(
    operatorId: string,
    answerId: string,
    action: ModerationAction,
    note?: string,
    reportId?: string,
  ): Promise<{ answer_status: string }> {
    const nextStatus: Record<ModerationAction, string | null> = {
      hide: 'hidden',
      remove: 'removed',
      restore: 'published',
      dismiss: null, // 답변은 그대로 두고 신고만 기각한다
    };

    const status = await this.community.tx(async (client) => {
      const { rows } = await client.query<{ status: string }>(
        'SELECT status FROM daily_answers WHERE id = $1',
        [answerId],
      );
      if (rows.length === 0) throw new ApiError('NOT_FOUND', '답변을 찾을 수 없습니다.');

      const target = nextStatus[action];
      let current = rows[0].status;
      if (target) {
        const updated = await client.query<{ status: string }>(
          'UPDATE daily_answers SET status = $2, updated_at = now() WHERE id = $1 RETURNING status',
          [answerId, target],
        );
        current = updated.rows[0].status;
      }

      await client.query(
        `INSERT INTO moderation_actions (answer_id, report_id, operator_id, action, note)
         VALUES ($1, $2, $3, $4, $5)`,
        [answerId, reportId ?? null, operatorId, action, note ?? null],
      );

      // 이 답변에 열려 있는 신고를 함께 닫는다. 하나 처리하면 나머지도 판단이 끝난 것이다.
      await client.query(
        `UPDATE answer_reports SET status = $2
          WHERE answer_id = $1 AND status = 'open'`,
        [answerId, action === 'dismiss' ? 'dismissed' : 'actioned'],
      );

      return current;
    });

    await this.audit(operatorId, `moderate_${action}`, 'daily_answer', answerId, note);
    return { answer_status: status };
  }

  /**
   * 대화 원문 열람.
   *
   * 기본은 열람 불가다. 사유를 적어야 하고, 감사 기록이 먼저 남은 뒤에 내용이 나간다 —
   * 기록에 실패하면 내용도 나가지 않는다.
   */
  async unlockMessage(
    operatorId: string,
    messageId: string,
    reason: string,
  ): Promise<{ session_id: string; sender: string; content: string; created_at: Date }> {
    if (reason.trim().length < 10) {
      throw new ApiError('VALIDATION_FAILED', '열람 사유를 10자 이상 구체적으로 적어야 합니다.');
    }

    await this.audit(operatorId, 'read_message', 'message', messageId, reason);

    const { rows } = await this.core.query<{
      session_id: string;
      sender: string;
      content_enc: Buffer;
      created_at: Date;
    }>('SELECT session_id, sender, content_enc, created_at FROM messages WHERE id = $1', [
      messageId,
    ]);
    if (rows.length === 0) throw new ApiError('NOT_FOUND', '메시지를 찾을 수 없습니다.');

    return {
      session_id: rows[0].session_id,
      sender: rows[0].sender,
      content: this.crypto.decrypt(rows[0].content_enc),
      created_at: rows[0].created_at,
    };
  }

  /** 특정 대상에 대한 운영자 접근 이력. 사용자에게 보여 줄 수 있어야 한다. */
  async accessLog(objectKind: string, objectId: string) {
    const { rows } = await this.core.query<{
      actor_id: string | null;
      action: string;
      reason: Buffer | null;
      created_at: Date;
    }>(
      `SELECT actor_id, action, reason_enc AS reason, created_at
         FROM audit_events
        WHERE object_kind = $1 AND object_id = $2 AND actor_kind = 'operator'
        ORDER BY created_at DESC`,
      [objectKind, objectId],
    );
    return rows.map((r) => ({
      operator_id: r.actor_id,
      action: r.action,
      reason: this.crypto.decryptNullable(r.reason),
      at: r.created_at,
    }));
  }

  /**
   * 질문 품질 대시보드.
   * 기획서 KPI의 "질문 유용성", "부당한 직접 지시" 감시에 쓰인다.
   */
  async qualityMetrics(sinceDays = 30): Promise<QualityMetrics> {
    const since = `${sinceDays} days`;

    const totals = await this.core.query<{
      asked: string;
      answered: string;
      skipped: string;
      usefulness: string | null;
    }>(
      `SELECT count(*) AS asked,
              count(*) FILTER (WHERE answered) AS answered,
              count(*) FILTER (WHERE skipped) AS skipped,
              avg(usefulness) AS usefulness
         FROM question_events WHERE created_at > now() - $1::interval`,
      [since],
    );

    // 폴백은 model_id로 구분된다. 폴백률이 높으면 생성기가 제 역할을 못 하는 것이다.
    const fallback = await this.core.query<{ count: string }>(
      `SELECT count(*) FROM question_events
        WHERE created_at > now() - $1::interval AND model_id = 'fallback'`,
      [since],
    );

    const byStage = await this.core.query<{ stage: string; asked: string; answered: string }>(
      `SELECT stage, count(*) AS asked, count(*) FILTER (WHERE answered) AS answered
         FROM question_events WHERE created_at > now() - $1::interval
        GROUP BY stage ORDER BY stage`,
      [since],
    );

    const safety = await this.core.query<{ risk_level: string; count: string }>(
      `SELECT risk_level, count(*) FROM safety_events
        WHERE created_at > now() - $1::interval
        GROUP BY risk_level`,
      [since],
    );

    /**
     * 답을 기다리다 멈춘 자문.
     *
     * 3차 답변서 Q-12가 **"그대로 둔다"**를 확정하면서 관측 항목을 하나 달았다 —
     * 방치가 실측으로 문제가 되면 그때 만료 규칙을 다시 본다. **관측할 방법이 없으면
     * 그 약속은 비어 있다.** 그래서 여기서 센다.
     *
     * 세는 기준은 "끝나지 않았고 오래 조용한 것"이다. 결정 세션은 설계상 며칠에 걸칠
     * 수 있으므로 하루로는 정상 사용을 방치로 센다.
     */
    const abandoned = await this.core.query<{ count: string }>(
      `SELECT count(*) FROM conversation_sessions s
        WHERE s.ended_at IS NULL
          AND s.started_at < now() - interval '7 days'
          AND NOT EXISTS (
            SELECT 1 FROM messages m
             WHERE m.session_id = s.id AND m.created_at > now() - interval '7 days')`,
    );

    const asked = Number(totals.rows[0].asked);
    return {
      abandoned_sessions: Number(abandoned.rows[0].count),
      questions_asked: asked,
      answered: Number(totals.rows[0].answered),
      skipped: Number(totals.rows[0].skipped),
      fallback_rate: asked === 0 ? 0 : Number(fallback.rows[0].count) / asked,
      // 중복은 검증기가 막으므로 통과한 질문에는 없다. 자리를 비워 두면
      // "측정하지 않는 것"과 "0인 것"이 헷갈리므로 명시적으로 0을 넣는다.
      duplicate_rate: 0,
      usefulness_avg: totals.rows[0].usefulness ? Number(totals.rows[0].usefulness) : null,
      by_stage: byStage.rows.map((r) => ({
        stage: r.stage,
        asked: Number(r.asked),
        answered: Number(r.answered),
      })),
      safety_events: safety.rows.map((r) => ({ risk_level: r.risk_level, count: Number(r.count) })),
    };
  }

  /**
   * 오늘의 질문 큐.
   *
   * `depth`는 오늘부터 **연속으로** 채워진 날 수다. 총 개수가 아니라 연속인 이유는,
   * 중간에 하루가 비면 그날 무료 기능이 통째로 멈추기 때문이다 — 뒤쪽이 아무리
   * 채워져 있어도 소용이 없다.
   */
  async questionQueue(days = 14): Promise<QuestionQueue> {
    const { rows } = await this.community.query<QueuedQuestion>(
      `SELECT q.id, q.question, q.question_type,
              to_char(q.publish_date, 'YYYY-MM-DD') AS publish_date,
              (SELECT count(*) FROM daily_answers a WHERE a.question_id = q.id)::int AS answer_count
         FROM daily_questions q
        WHERE q.publish_date BETWEEN current_date AND current_date + ($1 || ' days')::interval
        ORDER BY q.publish_date`,
      [days],
    );

    // 날짜 계산은 DB에 맡긴다. 앱의 시계와 DB의 current_date가 다른 날을 가리키면
    // 큐가 비었는데 차 있다고 보고할 수 있다.
    const { rows: gap } = await this.community.query<{ first_gap: string | null; depth: number }>(
      `WITH horizon AS (
         SELECT d::date AS day
           FROM generate_series(current_date, current_date + ($1 || ' days')::interval, '1 day') d
       ),
       gaps AS (
         SELECT day FROM horizon w
          WHERE NOT EXISTS (SELECT 1 FROM daily_questions q WHERE q.publish_date = w.day)
       )
       SELECT to_char((SELECT min(day) FROM gaps), 'YYYY-MM-DD') AS first_gap,
              (SELECT count(*) FROM horizon
                WHERE day < coalesce((SELECT min(day) FROM gaps), 'infinity'::date))::int AS depth`,
      [days],
    );

    return { depth: gap[0].depth, first_gap: gap[0].first_gap, questions: rows };
  }

  /**
   * 질문 발행 예약. 과거 날짜에는 넣을 수 없다 — 이미 지난 날의 질문은
   * 아무도 답할 수 없고, 피드만 어지럽힌다.
   */
  async scheduleQuestion(
    operatorId: string,
    input: { question: string; questionType: string; publishDate: string },
  ): Promise<QueuedQuestion> {
    // 앱 역할에는 daily_questions INSERT 권한이 없다 — 앱이 마음대로 질문을 만들 수
    // 없어야 하기 때문이다. 발행은 이 함수만 통과한다 (community/0003).
    const { rows } = await this.community.query<{ id: string | null }>(
      'SELECT publish_daily_question($1, $2, $3::date) AS id',
      [input.question, input.questionType, input.publishDate],
    );

    if (rows[0].id === null) {
      const taken = await this.community.query(
        'SELECT 1 FROM daily_questions WHERE publish_date = $1::date',
        [input.publishDate],
      );
      throw taken.rowCount
        ? new ApiError('ALREADY_EXISTS', '그 날짜에는 이미 질문이 있습니다. 하루에 하나입니다.')
        : new ApiError('VALIDATION_FAILED', '지난 날짜에는 질문을 예약할 수 없습니다.');
    }

    await this.audit(operatorId, 'schedule_question', 'daily_question', rows[0].id, input.question);
    return {
      id: rows[0].id,
      question: input.question,
      question_type: input.questionType,
      publish_date: input.publishDate,
      answer_count: 0,
    };
  }

  /** 예약 취소. 오늘 것과 이미 지난 것은 취소할 수 없다 — 답변이 달려 있다. */
  async unscheduleQuestion(operatorId: string, id: string): Promise<void> {
    const { rows } = await this.community.query<{ deleted: boolean }>(
      'SELECT unpublish_daily_question($1) AS deleted',
      [id],
    );
    if (!rows[0].deleted) {
      throw new ApiError('INVALID_STATE', '아직 발행되지 않은 질문만 취소할 수 있습니다.');
    }
    await this.audit(operatorId, 'unschedule_question', 'daily_question', id);
  }

  /** 운영자 권한 부여. admin만 할 수 있다. */
  async grantOperator(
    grantedBy: string,
    userId: string,
    role: 'moderator' | 'admin',
  ): Promise<void> {
    await this.core.query(
      `INSERT INTO operators (user_id, role, granted_by) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET role = EXCLUDED.role, revoked_at = NULL`,
      [userId, role, grantedBy],
    );
    await this.audit(grantedBy, 'grant_operator', 'user', userId, role);
  }

  async revokeOperator(revokedBy: string, userId: string): Promise<void> {
    await this.core.query(
      'UPDATE operators SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
      [userId],
    );
    await this.audit(revokedBy, 'revoke_operator', 'user', userId);
  }

  private async audit(
    operatorId: string,
    action: string,
    objectKind: string,
    objectId: string,
    reason?: string,
  ): Promise<void> {
    await this.core.query(
      `INSERT INTO audit_events (actor_id, actor_kind, action, object_kind, object_id, reason_enc)
       VALUES ($1, 'operator', $2, $3, $4, $5)`,
      [operatorId, action, objectKind, objectId, this.crypto.encryptNullable(reason)],
    );
  }
}
