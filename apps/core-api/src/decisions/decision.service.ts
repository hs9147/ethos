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

export interface DecisionSummary {
  id: string;
  title: string;
  status: string;
  created_at: Date;
  review_date: string | null;
  review_count: number;
  /** 회고일이 지났는데 아직 회고가 없다. 목록에서 바로 보여야 한다. */
  review_due: boolean;
}

export interface DecisionDetail {
  id: string;
  title: string;
  /** 확정된 결정문. 아직 확정 전이면 null. */
  statement: string | null;
  status: string;
  created_at: Date;
  review_date: string | null;
  reviews: Array<{
    id: string;
    kind: string;
    went_well: string | null;
    differed: string | null;
    next_check: string | null;
    reviewed_at: Date;
  }>;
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
  /**
   * 내 결정 목록.
   *
   * 회고 리마인드가 앱으로 데려온 사용자가 처음 보는 화면이다. 그래서 **회고가
   * 필요한지**를 목록에서 바로 알 수 있어야 한다 — 회고일이 지났는데 아직 회고가
   * 없으면 `review_due`가 참이다.
   */
  async list(userId: string, limit = 50): Promise<DecisionSummary[]> {
    const { rows } = await this.db.query<{
      id: string;
      title_enc: Buffer;
      status: string;
      created_at: Date;
      review_date: string | null;
      review_count: number;
    }>(
      `SELECT c.id, c.title_enc, c.status::text, c.created_at,
              to_char(a.review_date, 'YYYY-MM-DD') AS review_date,
              (SELECT count(*) FROM outcome_reviews r
                WHERE r.case_id = c.id AND r.deleted_at IS NULL)::int AS review_count
         FROM decision_cases c
         LEFT JOIN LATERAL (
           SELECT review_date FROM action_commitments
            WHERE case_id = c.id ORDER BY review_date LIMIT 1
         ) a ON true
        WHERE c.created_by = $1 AND c.deleted_at IS NULL
        ORDER BY c.created_at DESC
        LIMIT $2`,
      [userId, limit],
    );

    const today = new Date().toISOString().slice(0, 10);
    return rows.map((row) => ({
      id: row.id,
      title: this.crypto.decrypt(row.title_enc),
      status: row.status,
      created_at: row.created_at,
      review_date: row.review_date,
      review_count: row.review_count,
      review_due: row.review_date !== null && row.review_date <= today && row.review_count === 0,
    }));
  }

  /**
   * 결정 상세. 회고 화면이 쓴다.
   *
   * **확정 시점의 결정문과 지난 회고를 함께 준다.** 회고는 "잘됐나"가 아니라
   * "그때 알 수 있던 것에 비추어 충분히 따져 봤나"를 묻는 것이라, 그때의 기록이
   * 눈앞에 있어야 한다.
   */
  async detail(caseId: string, userId: string): Promise<DecisionDetail> {
    const { rows } = await this.db.query<{
      id: string;
      title_enc: Buffer;
      statement_enc: Buffer | null;
      status: string;
      created_at: Date;
    }>(
      `SELECT id, title_enc, statement_enc, status::text, created_at
         FROM decision_cases
        WHERE id = $1 AND created_by = $2 AND deleted_at IS NULL`,
      [caseId, userId],
    );
    // 남의 결정은 존재 자체를 알리지 않는다.
    if (rows.length === 0) throw new ApiError('NOT_FOUND', '결정을 찾을 수 없습니다.');

    const reviews = await this.db.query<{
      id: string;
      kind: string;
      went_well_enc: Buffer | null;
      differed_enc: Buffer | null;
      next_check_enc: Buffer | null;
      reviewed_at: Date;
    }>(
      `SELECT id, kind, went_well_enc, differed_enc, next_check_enc, reviewed_at
         FROM outcome_reviews
        WHERE case_id = $1 AND deleted_at IS NULL
        ORDER BY reviewed_at DESC`,
      [caseId],
    );

    const { rows: commitments } = await this.db.query<{ review_date: string | null }>(
      `SELECT to_char(review_date, 'YYYY-MM-DD') AS review_date FROM action_commitments
        WHERE case_id = $1 ORDER BY review_date LIMIT 1`,
      [caseId],
    );

    return {
      id: rows[0].id,
      title: this.crypto.decrypt(rows[0].title_enc),
      statement: this.crypto.decryptNullable(rows[0].statement_enc),
      status: rows[0].status,
      created_at: rows[0].created_at,
      review_date: commitments[0]?.review_date ?? null,
      reviews: reviews.rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        went_well: this.crypto.decryptNullable(r.went_well_enc),
        differed: this.crypto.decryptNullable(r.differed_enc),
        next_check: this.crypto.decryptNullable(r.next_check_enc),
        reviewed_at: r.reviewed_at,
      })),
    };
  }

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
