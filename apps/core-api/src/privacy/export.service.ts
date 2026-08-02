/**
 * 데이터 내보내기.
 *
 * 기획서 최소 수집 원칙의 짝: 사용자가 자기 데이터를 구조화된 형식으로 가져갈 수 있어야
 * 한다. 결정·원칙·회고가 Ethos 안에만 갇혀 있으면 그것도 잠금이다.
 *
 * 커뮤니티 답변은 포함하지 않는다 — ADR-0003의 경계를 내보내기가 뚫어서는 안 된다.
 * 답변은 커뮤니티 쪽에서 별도로 내려받게 한다.
 */
import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { CoreDb } from '../db/db.service.js';

export interface ExportRecord {
  id: string;
  status: string;
  requested_at: Date;
  ready_at: Date | null;
  expires_at: Date;
  byte_size: number | null;
}

@Injectable()
export class ExportService {
  constructor(@Inject(CoreDb) private readonly db: CoreDb) {}

  /** 내보내기 요청. 생성은 배치가 맡으므로 여기서는 자리만 만든다. */
  async request(userId: string): Promise<ExportRecord> {
    const { rows } = await this.db.query<ExportRecord>(
      `INSERT INTO data_exports (user_id) VALUES ($1)
       RETURNING id, status, requested_at, ready_at, expires_at, byte_size`,
      [userId],
    );
    return rows[0];
  }

  async get(userId: string, exportId: string): Promise<ExportRecord> {
    const { rows } = await this.db.query<ExportRecord>(
      `SELECT id, status, requested_at, ready_at, expires_at, byte_size
         FROM data_exports WHERE id = $1 AND user_id = $2`,
      [exportId, userId],
    );
    if (rows.length === 0) throw new ApiError('NOT_FOUND', '내보내기를 찾을 수 없습니다.');
    return rows[0];
  }

  /** 완성된 내보내기 내용. 만료됐으면 내려주지 않는다. */
  async download(userId: string, exportId: string): Promise<unknown> {
    const { rows } = await this.db.query<{ status: string; payload_enc: Buffer | null; expires_at: Date }>(
      'SELECT status, payload_enc, expires_at FROM data_exports WHERE id = $1 AND user_id = $2',
      [exportId, userId],
    );
    if (rows.length === 0) throw new ApiError('NOT_FOUND', '내보내기를 찾을 수 없습니다.');
    if (rows[0].status !== 'ready' || !rows[0].payload_enc) {
      throw new ApiError('INVALID_STATE', '아직 준비되지 않았습니다.');
    }
    if (rows[0].expires_at <= new Date()) {
      throw new ApiError('INVALID_STATE', '내보내기가 만료되었습니다. 다시 요청해 주세요.');
    }
    return JSON.parse(rows[0].payload_enc.toString('utf8'));
  }

  /** 대기 중인 요청을 처리한다. 배치가 호출한다. */
  async processPending(limit = 10): Promise<number> {
    const { rows } = await this.db.query<{ id: string; user_id: string }>(
      `SELECT id, user_id FROM data_exports WHERE status = 'pending'
        ORDER BY requested_at LIMIT $1`,
      [limit],
    );

    for (const row of rows) {
      try {
        const payload = await this.collect(row.user_id);
        const encoded = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
        await this.db.query(
          `UPDATE data_exports
              SET status = 'ready', payload_enc = $2, byte_size = $3, ready_at = now()
            WHERE id = $1`,
          [row.id, encoded, encoded.byteLength],
        );
      } catch (err) {
        await this.db.query(`UPDATE data_exports SET status = 'failed', error = $2 WHERE id = $1`, [
          row.id,
          (err as Error).message.slice(0, 500),
        ]);
      }
    }
    return rows.length;
  }

  /** 만료된 내보내기 파기. 오래 남겨 둘 이유가 없다. */
  async purgeExpired(): Promise<number> {
    const { rowCount } = await this.db.query(
      `UPDATE data_exports SET status = 'expired', payload_enc = NULL
        WHERE status = 'ready' AND expires_at <= now()`,
    );
    return rowCount ?? 0;
  }

  /**
   * 내보낼 내용을 모은다.
   *
   * 대화 원문을 포함하는 이유: 사용자 자신의 데이터이고, 요청한 사람에게 돌려주는
   * 것이므로 최소 수집 원칙과 충돌하지 않는다. 다만 비기억 세션은 애초에
   * 저장된 원문이 없어 자연히 빠진다 (ADR-0006).
   */
  private async collect(userId: string): Promise<Record<string, unknown>> {
    const decisions = await this.db.query<Record<string, unknown>>(
      `SELECT c.id,
              convert_from(c.title_enc, 'UTF8') AS title,
              convert_from(coalesce(c.statement_enc, ''::bytea), 'UTF8') AS statement,
              c.status::text, c.deadline, c.retention_mode::text, c.created_at
         FROM decision_cases c
        WHERE c.created_by = $1 AND c.deleted_at IS NULL
        ORDER BY c.created_at`,
      [userId],
    );

    const cards = await this.db.query<Record<string, unknown>>(
      `SELECT s.case_id, s.kind, convert_from(s.payload_enc, 'UTF8') AS payload, s.created_at
         FROM decision_snapshots s
         JOIN decision_cases c ON c.id = s.case_id
        WHERE c.created_by = $1 AND c.deleted_at IS NULL
        ORDER BY s.created_at`,
      [userId],
    );

    const reviews = await this.db.query<Record<string, unknown>>(
      `SELECT r.case_id, r.kind,
              convert_from(coalesce(r.went_well_enc, ''::bytea), 'UTF8') AS went_well,
              convert_from(coalesce(r.differed_enc, ''::bytea), 'UTF8') AS differed,
              convert_from(coalesce(r.next_check_enc, ''::bytea), 'UTF8') AS next_check,
              r.reviewed_at
         FROM outcome_reviews r
         JOIN decision_cases c ON c.id = r.case_id
        WHERE c.created_by = $1 AND r.deleted_at IS NULL
        ORDER BY r.reviewed_at`,
      [userId],
    );

    const memories = await this.db.query<Record<string, unknown>>(
      `SELECT id, kind, convert_from(summary_enc, 'UTF8') AS summary, scope,
              status::text, source, approved_at, used_count, created_at
         FROM memory_items WHERE user_id = $1 AND deleted_at IS NULL
        ORDER BY created_at`,
      [userId],
    );

    const messages = await this.db.query<Record<string, unknown>>(
      `SELECT m.session_id, m.sender, convert_from(m.content_enc, 'UTF8') AS content, m.created_at
         FROM messages m
         JOIN conversation_sessions s ON s.id = m.session_id
        WHERE s.user_id = $1
        ORDER BY m.session_id, m.seq`,
      [userId],
    );

    const credits = await this.db.query<Record<string, unknown>>(
      `SELECT kind, amount, reason, created_at FROM credit_transactions
        WHERE user_id = $1 ORDER BY created_at`,
      [userId],
    );

    const consents = await this.db.query<Record<string, unknown>>(
      `SELECT purpose, data_scope, granted_at, revoked_at, version FROM consents
        WHERE user_id = $1 ORDER BY granted_at`,
      [userId],
    );

    return {
      exported_at: new Date().toISOString(),
      format_version: 1,
      note: '커뮤니티 답변은 별도 저장소에 있어 이 파일에 포함되지 않습니다.',
      decisions: decisions.rows,
      decision_cards: cards.rows,
      reviews: reviews.rows,
      memories: memories.rows,
      conversations: messages.rows,
      credit_transactions: credits.rows,
      consents: consents.rows,
    };
  }
}
