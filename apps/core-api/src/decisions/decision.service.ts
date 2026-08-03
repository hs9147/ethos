/**
 * 결정 케이스.
 *
 * MVP 범위에서는 케이스 생성·조회와 회고까지 다룬다. 질문 생성(FSM·LLM)은
 * AI 서비스 몫이며 M3 범위다 (ADR-0004).
 */
import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { CoreDb } from '../db/db.service.js';
import { FieldCrypto, FieldCryptoToken } from '../crypto/field-crypto.js';

export type RetentionMode = 'standard' | 'ephemeral';

export interface DecisionCase {
  id: string;
  status: string;
  retention_mode: RetentionMode;
  created_at: Date;
}

@Injectable()
export class DecisionService {
  constructor(
    @Inject(CoreDb) private readonly db: CoreDb,
    @Inject(FieldCryptoToken) private readonly crypto: FieldCrypto,
  ) {}

  async create(
    userId: string,
    tenantId: string,
    title: string,
    retentionMode: RetentionMode = 'standard',
  ): Promise<DecisionCase> {
    const { rows } = await this.db.query<DecisionCase>(
      `INSERT INTO decision_cases (tenant_id, created_by, title_enc, retention_mode)
       VALUES ($1, $2, $3, $4)
       RETURNING id, status::text, retention_mode::text, created_at`,
      [tenantId, userId, this.crypto.encrypt(title), retentionMode],
    );
    return rows[0];
  }

  /**
   * Decision Card 확정.
   * statement는 사용자 자신의 언어로 받는다 — "Ethos가 결정했다"가 아니라
   * "사용자가 선택했다"로 기록하기 위해서다 (기획서 윤리 규칙).
   */
  async commit(
    caseId: string,
    userId: string,
    input: { statement: string; payload: unknown; reviewDate: string },
  ): Promise<{ card_id: string; review_date: string }> {
    return this.db.tx(async (client) => {
      const { rowCount } = await client.query(
        `UPDATE decision_cases SET status = 'committed', statement_enc = $3
          WHERE id = $1 AND created_by = $2 AND deleted_at IS NULL`,
        [caseId, userId, this.crypto.encrypt(input.statement)],
      );
      if (!rowCount) throw new ApiError('NOT_FOUND', '결정을 찾을 수 없습니다.');

      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO decision_snapshots (case_id, kind, payload_enc)
         VALUES ($1, 'card', $2) RETURNING id`,
        [caseId, this.crypto.encrypt(JSON.stringify(input.payload))],
      );
      await client.query(
        `INSERT INTO action_commitments (case_id, action_enc, review_date)
         VALUES ($1, $2, $3::date)`,
        [caseId, this.crypto.encrypt(input.statement), input.reviewDate],
      );
      return { card_id: rows[0].id, review_date: input.reviewDate };
    });
  }

  /**
   * 회고. 크레딧을 소비하지 않는다 (ADR-0002).
   * 어느 시점 기록과 비교했는지 남겨 결과편향을 막는다.
   */
  async review(
    caseId: string,
    userId: string,
    input: { kind?: 'light' | 'deep'; wentWell?: string; differed?: string; nextCheck?: string },
  ): Promise<{ review_id: string; snapshot_compared: string }> {
    const { rows: snapshots } = await this.db.query<{ id: string }>(
      `SELECT s.id FROM decision_snapshots s
         JOIN decision_cases c ON c.id = s.case_id
        WHERE s.case_id = $1 AND c.created_by = $2 AND s.kind = 'card'
        ORDER BY s.created_at DESC LIMIT 1`,
      [caseId, userId],
    );
    if (snapshots.length === 0) {
      throw new ApiError('INVALID_STATE', '확정된 Decision Card가 없어 회고할 수 없습니다.');
    }

    const enc = (v?: string) => this.crypto.encryptNullable(v);
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO outcome_reviews
         (case_id, snapshot_id, kind, went_well_enc, differed_enc, next_check_enc)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [
        caseId,
        snapshots[0].id,
        input.kind ?? 'light',
        enc(input.wentWell),
        enc(input.differed),
        enc(input.nextCheck),
      ],
    );
    await this.db.query(`UPDATE decision_cases SET status = 'reviewed' WHERE id = $1`, [caseId]);
    return { review_id: rows[0].id, snapshot_compared: snapshots[0].id };
  }

  /** 회고일이 도래한 약속. 리마인드 배치가 사용한다. */
  async dueForReview(on = new Date()): Promise<Array<{ case_id: string; user_id: string }>> {
    const { rows } = await this.db.query<{ case_id: string; user_id: string }>(
      `SELECT a.case_id, c.created_by AS user_id
         FROM action_commitments a
         JOIN decision_cases c ON c.id = a.case_id
        WHERE a.review_date <= $1::date
          AND a.deleted_at IS NULL
          AND c.status = 'committed'
          AND NOT EXISTS (SELECT 1 FROM outcome_reviews r WHERE r.case_id = a.case_id)`,
      [on.toISOString().slice(0, 10)],
    );
    return rows;
  }
}
