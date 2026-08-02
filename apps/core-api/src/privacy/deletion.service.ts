/**
 * 계정 삭제.
 *
 * 데이터 모델의 "계정 삭제 시 데이터 처리 매트릭스"를 코드로 옮긴 것이다.
 * 논리 삭제 즉시 → 30일 유예 → 물리 파기. 유예를 두는 이유는 실수와 계정 탈취
 * 양쪽 때문이다. 유예 중에는 로그인이 막히고, 되돌리려면 지원을 거쳐야 한다.
 *
 * 결제 기록은 지우지 않고 legal_hold 스키마로 옮긴다. 다만 그 기록이 살아 있는
 * 계정을 가리켜서는 안 되므로 식별자를 비가역 대체 키로 바꾼다.
 */
import { createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { CoreDb } from '../db/db.service.js';
import { CommunityService } from '../community/community.service.js';

/** 물리 파기까지의 유예. */
export const PURGE_GRACE_DAYS = 30;

export type CommunityAnswerChoice = 'delete' | 'detach';

@Injectable()
export class DeletionService {
  constructor(
    @Inject(CoreDb) private readonly db: CoreDb,
    @Inject(CommunityService) private readonly community: CommunityService,
  ) {}

  /**
   * 삭제 요청. 논리 삭제와 세션 폐기는 즉시, 물리 파기는 유예 후 배치가 한다.
   * 커뮤니티 답변 처리는 사용자가 고른다 — 남긴 성찰이 자기 것이기 때문이다.
   */
  async requestDeletion(
    userId: string,
    communityAnswers: CommunityAnswerChoice,
  ): Promise<{ purge_after: Date; community_answers: number }> {
    const { rows: mapping } = await this.db.query<{ community_member_id: string }>(
      'SELECT community_member_id FROM community_member_map WHERE user_id = $1',
      [userId],
    );

    // 커뮤니티는 별도 DB라 같은 트랜잭션에 넣을 수 없다 (ADR-0003).
    // 먼저 처리하고, 실패하면 계정 삭제를 진행하지 않는다.
    let affected = 0;
    if (mapping.length > 0) {
      const memberId = mapping[0].community_member_id;
      affected =
        communityAnswers === 'delete'
          ? await this.community.deleteByAuthor(memberId)
          : await this.community.detachAuthor(memberId);
    }

    const purgeAfter = await this.db.tx(async (client) => {
      const { rows } = await client.query<{ purge_after: Date }>(
        `UPDATE users
            SET deleted_at = now(), purge_after = now() + ($2 || ' days')::interval
          WHERE id = $1 AND deleted_at IS NULL
          RETURNING purge_after`,
        [userId, PURGE_GRACE_DAYS],
      );
      if (rows.length === 0) throw new ApiError('INVALID_STATE', '이미 삭제 요청된 계정입니다.');

      // 진행 중인 세션은 즉시 끊는다.
      await client.query(
        'UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
        [userId],
      );
      // 신원 연결도 끊어 재로그인으로 되살아나지 않게 한다.
      await client.query('DELETE FROM identity_links WHERE user_id = $1', [userId]);
      // 매핑은 무조건 파기한다 — 익명 답변과 계정을 잇는 유일한 고리다.
      await client.query('DELETE FROM community_member_map WHERE user_id = $1', [userId]);

      await client.query(
        `INSERT INTO audit_events (actor_id, actor_kind, action, object_kind, object_id)
         VALUES ($1, 'user', 'request_deletion', 'user', $1)`,
        [userId],
      );
      return rows[0].purge_after;
    });

    return { purge_after: purgeAfter, community_answers: affected };
  }

  /**
   * 유예가 끝난 계정을 실제로 파기한다. 배치가 호출한다.
   * 결제 기록은 옮기고 나머지는 CASCADE로 사라진다.
   */
  async purgeDueAccounts(now = new Date()): Promise<{ purged: number; archived: number }> {
    const { rows } = await this.db.query<{ id: string }>(
      'SELECT id FROM users WHERE deleted_at IS NOT NULL AND purge_after <= $1',
      [now],
    );

    let archived = 0;
    for (const user of rows) {
      archived += await this.purgeOne(user.id);
    }
    return { purged: rows.length, archived };
  }

  private async purgeOne(userId: string): Promise<number> {
    return this.db.tx(async (client) => {
      const subjectKey = subjectKeyFor(userId);

      const orders = await client.query(
        `INSERT INTO legal_hold.credit_orders
           (id, subject_key, product_id, amount_krw, pg_provider, status, paid_at, created_at)
         SELECT id, $2, product_id, amount_krw, pg_provider, status, paid_at, created_at
           FROM credit_orders WHERE user_id = $1
         ON CONFLICT (id) DO NOTHING`,
        [userId, subjectKey],
      );

      await client.query(
        `INSERT INTO legal_hold.credit_transactions
           (id, subject_key, kind, amount, order_id, reason, created_at)
         SELECT id, $2, kind, amount, order_id, reason, created_at
           FROM credit_transactions WHERE user_id = $1
         ON CONFLICT (id) DO NOTHING`,
        [userId, subjectKey],
      );

      // 원장은 앱 역할에서 DELETE가 막혀 있다. 파기는 소유자 권한의 배치가 수행하며,
      // 보존 스키마에 사본이 남은 뒤에만 지운다.
      await client.query('DELETE FROM credit_transactions WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM credit_orders WHERE user_id = $1', [userId]);

      // 나머지는 users FK의 CASCADE로 함께 사라진다 (0011).
      await client.query('DELETE FROM users WHERE id = $1', [userId]);

      // 구성원이 없어진 개인 테넌트는 남겨 둘 이유가 없다.
      // 가족·기업 테넌트는 다른 구성원이 쓰므로 건드리지 않는다.
      await client.query(
        `DELETE FROM tenants t
          WHERE t.kind = 'personal'
            AND NOT EXISTS (SELECT 1 FROM tenant_members m WHERE m.tenant_id = t.id)`,
      );

      await client.query(
        `INSERT INTO audit_events (actor_kind, action, object_kind, object_id)
         VALUES ('system', 'purge_account', 'user', $1)`,
        [userId],
      );
      return orders.rowCount ?? 0;
    });
  }
}

/**
 * 비가역 대체 키. 같은 사용자의 기록끼리는 묶이되 user_id로 되돌릴 수는 없다.
 * 비밀이 바뀌면 과거 기록과의 연결이 끊어지므로 로테이션하지 않는다.
 */
function subjectKeyFor(userId: string): string {
  const secret = process.env.LEGAL_HOLD_SECRET ?? 'local-dev-legal-hold-secret';
  return createHmac('sha256', secret).update(userId).digest('hex');
}
