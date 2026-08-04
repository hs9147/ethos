/**
 * 승인형 기억 검증.
 * 핵심은 하나다 — 승인되지 않은 기억은 어떤 경로로도 회상되지 않는다 (ADR-0005).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryService } from '../src/memory/memory.service.js';
import { closeAll, core, createUser, crypto } from './helpers.js';

const memories = new MemoryService(core, crypto);
const PRINCIPLE = '가족 관계를 보존하되 역할 책임은 분명히 한다';

afterAll(closeAll);

describe('승인 게이트', () => {
  it('후보 상태의 기억은 회상되지 않는다', async () => {
    const { userId } = await createUser();
    await memories.propose(userId, { kind: 'principle', summary: PRINCIPLE, source: 'inference' });

    expect(await memories.recall(userId, PRINCIPLE)).toHaveLength(0);
  });

  it('승인해야 회상된다', async () => {
    const { userId } = await createUser();
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'conversation',
    });

    await memories.approve(userId, candidate.id);

    const recalled = await memories.recall(userId, PRINCIPLE);
    expect(recalled).toHaveLength(1);
    expect(recalled[0].summary).toBe(PRINCIPLE);
  });

  it('거절한 기억은 회상되지 않는다', async () => {
    const { userId } = await createUser();
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'inference',
    });
    await memories.approve(userId, candidate.id);
    await memories.reject(userId, candidate.id);

    expect(await memories.recall(userId, PRINCIPLE)).toHaveLength(0);
  });

  it('다른 사용자의 기억은 회상되지 않는다', async () => {
    const { userId: owner } = await createUser();
    const { userId: stranger } = await createUser();
    const candidate = await memories.propose(owner, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'user_input',
    });
    await memories.approve(owner, candidate.id);

    expect(await memories.recall(stranger, PRINCIPLE)).toHaveLength(0);
  });

  it('승인 전에는 임베딩이 만들어지지 않는다', async () => {
    const { userId } = await createUser();
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'inference',
    });

    const { rows } = await core.query('SELECT 1 FROM memory_embeddings WHERE memory_id = $1', [
      candidate.id,
    ]);
    expect(rows).toHaveLength(0);
  });
});

describe('적용 범위', () => {
  it('범위가 다르면 회상되지 않는다', async () => {
    const { userId } = await createUser();
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'user_input',
    });
    await memories.approve(userId, candidate.id, 'family_business');

    expect(await memories.recall(userId, PRINCIPLE, { scopes: ['all'] })).toHaveLength(0);
    expect(
      await memories.recall(userId, PRINCIPLE, { scopes: ['all', 'family_business'] }),
    ).toHaveLength(1);
  });

  it('범위는 나중에 바꿀 수 있다', async () => {
    const { userId } = await createUser();
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'user_input',
    });
    await memories.approve(userId, candidate.id, 'family_business');

    await memories.update(userId, candidate.id, { scope: 'all' });

    expect(await memories.recall(userId, PRINCIPLE, { scopes: ['all'] })).toHaveLength(1);
  });
});

describe('수정과 삭제', () => {
  it('문장을 고치면 회상 결과도 바뀐다', async () => {
    const { userId } = await createUser();
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'user_input',
    });
    await memories.approve(userId, candidate.id);

    const revised = '가족 관계보다 사업의 지속 가능성을 우선한다';
    await memories.update(userId, candidate.id, { summary: revised });

    const recalled = await memories.recall(userId, revised);
    expect(recalled[0].summary).toBe(revised);
  });

  it('삭제하면 임베딩도 함께 사라진다', async () => {
    const { userId } = await createUser();
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'user_input',
    });
    await memories.approve(userId, candidate.id);

    await memories.remove(userId, candidate.id);

    const { rows } = await core.query('SELECT 1 FROM memory_embeddings WHERE memory_id = $1', [
      candidate.id,
    ]);
    expect(rows).toHaveLength(0);
    expect(await memories.recall(userId, PRINCIPLE)).toHaveLength(0);
  });

  it('남의 기억은 지울 수 없다', async () => {
    const { userId: owner } = await createUser();
    const { userId: stranger } = await createUser();
    const candidate = await memories.propose(owner, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'user_input',
    });

    await expect(memories.remove(stranger, candidate.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('만료와 파기', () => {
  it('승인받지 못한 후보는 파기 배치가 지운다', async () => {
    const { userId } = await createUser();
    const candidate = await memories.propose(userId, {
      kind: 'inference',
      summary: `안정성보다 자율성을 반복 선택 ${randomUUID()}`,
      source: 'inference',
    });
    await core.query('UPDATE memory_items SET retention_until = now() - interval \'1 day\' WHERE id = $1', [
      candidate.id,
    ]);

    await memories.purgeExpiredCandidates();

    const { rows } = await core.query('SELECT 1 FROM memory_items WHERE id = $1', [candidate.id]);
    expect(rows).toHaveLength(0);
  });

  it('승인된 기억은 파기 배치가 건드리지 않는다', async () => {
    const { userId } = await createUser();
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'user_input',
    });
    await memories.approve(userId, candidate.id);

    await memories.purgeExpiredCandidates();

    expect(await memories.recall(userId, PRINCIPLE)).toHaveLength(1);
  });

  it('유효기간이 지난 기억은 회상되지 않는다', async () => {
    const { userId } = await createUser();
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'user_input',
    });
    await memories.approve(userId, candidate.id);
    await core.query('UPDATE memory_items SET expires_at = now() - interval \'1 day\' WHERE id = $1', [
      candidate.id,
    ]);

    expect(await memories.recall(userId, PRINCIPLE)).toHaveLength(0);
  });

  /**
   * 만료는 조용히 일어난다 — 기한이 지나면 회상에서 빠질 뿐 아무 통보도 없다.
   * 그래서 걸어 둔 기한이 목록에 보여야 한다. 보이지 않으면 사용자는 자기 기억이
   * 이미 쓰이지 않고 있다는 것을 알 방법이 없다.
   */
  it('걸어 둔 유효기간은 목록에서 보이고, 해제할 수 있다', async () => {
    const { userId } = await createUser();
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'user_input',
    });
    await memories.approve(userId, candidate.id);
    expect(candidate.expires_at).toBeNull();

    await memories.update(userId, candidate.id, { expiresAt: '2030-01-01T00:00:00Z' });
    const [withExpiry] = await memories.list(userId);
    expect(withExpiry.expires_at?.toISOString()).toBe('2030-01-01T00:00:00.000Z');

    await memories.update(userId, candidate.id, { expiresAt: '' });
    const [cleared] = await memories.list(userId);
    expect(cleared.expires_at).toBeNull();
  });
});

describe('사용 이력', () => {
  it('사용할 때마다 횟수와 시각이 남는다', async () => {
    const { userId } = await createUser();
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'user_input',
    });
    await memories.approve(userId, candidate.id);

    await memories.markUsed([candidate.id]);
    await memories.markUsed([candidate.id]);

    const [item] = await memories.list(userId, 'approved');
    expect(item.used_count).toBe(2);
  });

  it('목록은 출처와 승인 시각을 함께 보여 준다', async () => {
    const { userId } = await createUser();
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary: PRINCIPLE,
      source: 'conversation',
    });
    await memories.approve(userId, candidate.id);

    const [item] = await memories.list(userId);
    expect(item.source).toBe('conversation');
    expect(item.approved_at).not.toBeNull();
    expect(item.summary).toBe(PRINCIPLE);
  });
});
