/**
 * 승인형 기억.
 *
 * 기획서 개인화 원칙: AI가 몰래 분석하는 것이 아니라, 사용자가 확인하고 수정할 수 있는
 * 프로파일이어야 한다. 그래서 이 서비스의 중심은 저장이 아니라 **승인**이다.
 *
 * 불변식(ADR-0005): 승인되지 않은 기억은 어떤 경로로도 질문 생성에 쓰이지 않는다.
 * 이 규칙은 서비스 코드가 아니라 search_memories() 함수가 강제한다 —
 * 애플리케이션 버그로도 뚫리지 않게 하기 위해서다.
 */
import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { CoreDb } from '../db/db.service.js';
import { FieldCrypto, FieldCryptoToken } from '../crypto/field-crypto.js';
import { LocalHashEmbedder, toVectorLiteral, type Embedder } from './embedder.js';

/** 적용 범위. 기획서의 저장 승인 UI 선택지와 1:1 대응한다. */
export type MemoryScope = 'all' | 'family_business' | 'this_case';
export type MemoryKind = 'profile' | 'value' | 'principle' | 'episode' | 'inference';

/** 승인되지 않은 후보의 수명. 지나면 파기 배치가 지운다. */
export const CANDIDATE_TTL_DAYS = 30;

export interface MemoryItem {
  id: string;
  kind: MemoryKind;
  summary: string;
  scope: MemoryScope;
  status: string;
  source: string;
  confidence: number | null;
  used_count: number;
  approved_at: Date | null;
  /**
   * 유효기간. 지나면 search_memories()가 걸러내므로 질문에 쓰이지 않는다.
   *
   * 응답에 넣는 이유: 만료는 조용히 일어난다. 목록에 없으면 사용자는 자기가 걸어 둔
   * 기한도, 그 기억이 이미 쓰이지 않고 있다는 사실도 알 수 없다.
   */
  expires_at: Date | null;
  created_at: Date;
}

export interface RecalledMemory {
  id: string;
  summary: string;
  kind: string;
  scope: string;
  distance: number;
}

@Injectable()
export class MemoryService {
  constructor(
    @Inject(CoreDb) private readonly db: CoreDb,
    @Inject(FieldCryptoToken) private readonly crypto: FieldCrypto,
    private readonly embedder: Embedder = new LocalHashEmbedder(),
  ) {}

  /**
   * 기억 후보 제안. 대화에서 나온 원칙이든 사용자가 직접 적은 것이든 여기로 들어온다.
   * 승인 전까지는 후보일 뿐이며, 30일이 지나면 스스로 사라진다.
   */
  async propose(
    userId: string,
    input: {
      kind: MemoryKind;
      summary: string;
      source: 'user_input' | 'conversation' | 'inference';
      sourceSession?: string;
      confidence?: number;
    },
  ): Promise<MemoryItem> {
    const { rows } = await this.db.query<MemoryItem>(
      `INSERT INTO memory_items
         (user_id, kind, summary_enc, source, source_session, confidence, status, retention_until)
       VALUES ($1, $2, $3, $4, $5, $6, 'candidate', now() + ($7 || ' days')::interval)
       RETURNING id, kind, status::text, source, scope, confidence, used_count,
                 approved_at, expires_at, created_at`,
      [
        userId,
        input.kind,
        this.crypto.encrypt(input.summary),
        input.source,
        input.sourceSession ?? null,
        input.confidence ?? null,
        CANDIDATE_TTL_DAYS,
      ],
    );
    return { ...rows[0], summary: input.summary };
  }

  /**
   * 승인. 이 순간에만 임베딩이 만들어진다 —
   * 후보 단계에서 임베딩을 만들어 두면 실수로 검색될 여지가 생긴다.
   */
  async approve(userId: string, memoryId: string, scope: MemoryScope = 'all'): Promise<MemoryItem> {
    const item = await this.owned(userId, memoryId);
    if (item.status === 'approved') return item;

    const embedding = await this.embedder.embed(item.summary);

    return this.db.tx(async (client) => {
      const { rows } = await client.query<MemoryItem>(
        `UPDATE memory_items
            SET status = 'approved', approved_at = now(), scope = $3, retention_until = NULL
          WHERE id = $1 AND user_id = $2
          RETURNING id, kind, status::text, source, scope, confidence, used_count,
                    approved_at, expires_at, created_at`,
        [memoryId, userId, scope],
      );
      await client.query(
        `INSERT INTO memory_embeddings (memory_id, embedding, model_id)
         VALUES ($1, $2::vector, $3)
         ON CONFLICT (memory_id) DO UPDATE SET embedding = EXCLUDED.embedding,
                                               model_id = EXCLUDED.model_id`,
        [memoryId, toVectorLiteral(embedding), this.embedder.modelId],
      );
      return { ...rows[0], summary: item.summary };
    });
  }

  /** 거절. 후보를 즉시 파기 대기로 돌린다. */
  async reject(userId: string, memoryId: string): Promise<void> {
    const { rowCount } = await this.db.query(
      `UPDATE memory_items SET status = 'rejected', retention_until = now()
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [memoryId, userId],
    );
    if (!rowCount) throw new ApiError('NOT_FOUND', '기억을 찾을 수 없습니다.');
  }

  /** 수정. 문장이 바뀌면 임베딩을 다시 만든다. */
  async update(
    userId: string,
    memoryId: string,
    changes: { summary?: string; scope?: MemoryScope; expiresAt?: string | null },
  ): Promise<MemoryItem> {
    const item = await this.owned(userId, memoryId);
    const summary = changes.summary ?? item.summary;

    return this.db.tx(async (client) => {
      const { rows } = await client.query<MemoryItem>(
        `UPDATE memory_items
            SET summary_enc = $3,
                scope = COALESCE($4, scope),
                expires_at = CASE WHEN $5::text IS NULL THEN expires_at
                                  WHEN $5 = '' THEN NULL
                                  ELSE $5::timestamptz END
          WHERE id = $1 AND user_id = $2
          RETURNING id, kind, status::text, source, scope, confidence, used_count,
                    approved_at, expires_at, created_at`,
        [
          memoryId,
          userId,
          this.crypto.encrypt(summary),
          changes.scope ?? null,
          changes.expiresAt === undefined ? null : (changes.expiresAt ?? ''),
        ],
      );

      if (changes.summary !== undefined && item.status === 'approved') {
        const embedding = await this.embedder.embed(summary);
        await client.query(
          `UPDATE memory_embeddings SET embedding = $2::vector, model_id = $3 WHERE memory_id = $1`,
          [memoryId, toVectorLiteral(embedding), this.embedder.modelId],
        );
      }
      return { ...rows[0], summary };
    });
  }

  /**
   * 삭제. 임베딩은 FK CASCADE로 같은 트랜잭션에서 사라진다 —
   * "삭제했는데 검색에 남는" 상황이 구조적으로 불가능하다 (ADR-0005).
   */
  async remove(userId: string, memoryId: string): Promise<void> {
    const { rowCount } = await this.db.query(
      'DELETE FROM memory_items WHERE id = $1 AND user_id = $2',
      [memoryId, userId],
    );
    if (!rowCount) throw new ApiError('NOT_FOUND', '기억을 찾을 수 없습니다.');
  }

  /** 목록. 출처·작성일·적용 범위·사용 이력을 모두 노출한다 (기획서 요구). */
  async list(userId: string, status?: string): Promise<MemoryItem[]> {
    const { rows } = await this.db.query<MemoryItem & { summary_enc: Buffer }>(
      `SELECT id, kind, summary_enc, status::text, source, scope, confidence,
              used_count, approved_at, expires_at, created_at
         FROM memory_items
        WHERE user_id = $1 AND deleted_at IS NULL
          AND ($2::text IS NULL OR status::text = $2)
        ORDER BY created_at DESC`,
      [userId, status ?? null],
    );
    return rows.map(({ summary_enc, ...rest }) => ({
      ...rest,
      summary: this.crypto.decrypt(summary_enc),
    }));
  }

  /**
   * 질문 생성에 쓸 기억을 불러온다.
   * search_memories()만 통과하므로 미승인·삭제·만료된 기억은 나올 수 없다.
   */
  async recall(
    userId: string,
    query: string,
    opts: { scopes?: MemoryScope[]; limit?: number } = {},
  ): Promise<RecalledMemory[]> {
    const embedding = await this.embedder.embed(query);
    const { rows } = await this.db.query<{
      memory_id: string;
      summary_enc: Buffer;
      kind: string;
      scope: string;
      distance: number;
    }>('SELECT * FROM search_memories($1, $2::vector, $3, $4)', [
      userId,
      toVectorLiteral(embedding),
      opts.scopes ?? ['all'],
      opts.limit ?? 5,
    ]);

    return rows.map((r) => ({
      id: r.memory_id,
      summary: this.crypto.decrypt(r.summary_enc),
      kind: r.kind,
      scope: r.scope,
      distance: r.distance,
    }));
  }

  /** 사용 이력. 사용자가 "이 기억이 언제 쓰였는지" 볼 수 있어야 한다. */
  async markUsed(memoryIds: readonly string[]): Promise<void> {
    if (memoryIds.length === 0) return;
    await this.db.query(
      `UPDATE memory_items SET used_count = used_count + 1, last_used_at = now()
        WHERE id = ANY($1::uuid[])`,
      [memoryIds],
    );
  }

  /** 파기 배치. 승인받지 못한 후보는 스스로 사라진다. */
  async purgeExpiredCandidates(): Promise<number> {
    const { rowCount } = await this.db.query(
      `DELETE FROM memory_items
        WHERE status IN ('candidate', 'rejected')
          AND retention_until IS NOT NULL AND retention_until <= now()`,
    );
    return rowCount ?? 0;
  }

  private async owned(userId: string, memoryId: string): Promise<MemoryItem> {
    const { rows } = await this.db.query<MemoryItem & { summary_enc: Buffer }>(
      `SELECT id, kind, summary_enc, status::text, source, scope, confidence,
              used_count, approved_at, expires_at, created_at
         FROM memory_items WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
      [memoryId, userId],
    );
    if (rows.length === 0) throw new ApiError('NOT_FOUND', '기억을 찾을 수 없습니다.');
    const { summary_enc, ...rest } = rows[0];
    return { ...rest, summary: this.crypto.decrypt(summary_enc) };
  }
}
