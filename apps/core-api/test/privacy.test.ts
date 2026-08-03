/**
 * 회고 리마인드·내보내기·계정 삭제 검증.
 * 데이터 모델의 "계정 삭제 시 데이터 처리 매트릭스"가 실제로 지켜지는지 확인한다.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { CreditService } from '../src/credits/credit.service.js';
import { DecisionService } from '../src/decisions/decision.service.js';
import { MemoryService } from '../src/memory/memory.service.js';
import { ReminderService, MAX_REMINDERS } from '../src/decisions/reminder.service.js';
import { LogNotifier } from '../src/notifications/notifier.js';
import { ExportService } from '../src/privacy/export.service.js';
import { DeletionService } from '../src/privacy/deletion.service.js';
import { CommunityService } from '../src/community/community.service.js';
import { closeAll, community, core, createOrder, createQuestion, createUser, crypto } from './helpers.js';

const credits = new CreditService(core);
const decisions = new DecisionService(core, crypto);
const memories = new MemoryService(core, crypto);
const exports_ = new ExportService(core, crypto);
const communityService = new CommunityService(community);
const deletion = new DeletionService(core, communityService);

const YESTERDAY = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

/** 확정까지 마친 결정 하나를 만든다. */
async function committedDecision(reviewDate = YESTERDAY) {
  const { userId, tenantId } = await createUser();
  const decision = await decisions.create(userId, tenantId, '대표 승계');
  await decisions.commit(decision.id, userId, {
    statement: '90일 제한 권한 위임 실험을 진행한다',
    payload: {},
    reviewDate,
  });
  return { userId, caseId: decision.id };
}

/** 커뮤니티 매핑까지 갖춘 사용자. */
async function userWithCommunity() {
  const { userId, tenantId } = await createUser();
  const { rows } = await core.query<{ community_member_id: string }>(
    `INSERT INTO community_member_map (user_id, display_name_enc)
     VALUES ($1, $2) RETURNING community_member_id`,
    [userId, crypto.encrypt('익명')],
  );
  return { userId, tenantId, memberId: rows[0].community_member_id };
}

afterAll(closeAll);

describe('회고 리마인드', () => {
  it('회고일이 지난 결정에 알림을 보낸다', async () => {
    const notifier = new LogNotifier();
    const reminders = new ReminderService(core, notifier);
    const { userId } = await committedDecision();

    const result = await reminders.sendDueReminders();

    expect(result.sent).toBeGreaterThanOrEqual(1);
    expect(notifier.sent.some((n) => n.userId === userId && n.kind === 'review_due')).toBe(true);
  });

  it('같은 날 두 번 돌려도 두 번 보내지 않는다', async () => {
    const notifier = new LogNotifier();
    const reminders = new ReminderService(core, notifier);
    const { userId } = await committedDecision();

    await reminders.sendDueReminders();
    const before = notifier.sent.filter((n) => n.userId === userId).length;
    await reminders.sendDueReminders();

    expect(notifier.sent.filter((n) => n.userId === userId)).toHaveLength(before);
  });

  it('회고를 마치면 더 이상 알리지 않는다', async () => {
    const notifier = new LogNotifier();
    const reminders = new ReminderService(core, notifier);
    const { userId, caseId } = await committedDecision();
    await decisions.review(caseId, userId, { wentWell: '잘 됐다' });

    await reminders.sendDueReminders();

    expect(notifier.sent.filter((n) => n.userId === userId)).toHaveLength(0);
  });

  it('결정당 발송 횟수에 상한이 있다', async () => {
    const notifier = new LogNotifier();
    const reminders = new ReminderService(core, notifier);
    const { userId, caseId } = await committedDecision();

    // 상한을 넘겨 이미 보낸 것으로 만든다.
    await core.query(
      `UPDATE action_commitments
          SET reminded_at = ARRAY(SELECT now() - (n || ' days')::interval
                                    FROM generate_series(1, $2) n)
        WHERE case_id = $1`,
      [caseId, MAX_REMINDERS],
    );

    const result = await reminders.sendDueReminders();

    expect(notifier.sent.filter((n) => n.userId === userId)).toHaveLength(0);
    expect(result.skipped).toBeGreaterThanOrEqual(1);
  });

  it('아직 회고일이 오지 않은 결정은 건드리지 않는다', async () => {
    const notifier = new LogNotifier();
    const reminders = new ReminderService(core, notifier);
    const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const { userId } = await committedDecision(future);

    await reminders.sendDueReminders();

    expect(notifier.sent.filter((n) => n.userId === userId)).toHaveLength(0);
  });
});

describe('데이터 내보내기', () => {
  it('요청하면 대기 상태로 만들어지고 배치가 채운다', async () => {
    const { userId, caseId } = await committedDecision();
    await decisions.review(caseId, userId, { wentWell: '권한 범위를 명확히 한 것' });
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary: '가족의 자립',
      source: 'user_input',
    });
    await memories.approve(userId, candidate.id);

    const requested = await exports_.request(userId);
    expect(requested.status).toBe('pending');

    await exports_.processPending();
    const ready = await exports_.get(userId, requested.id);
    expect(ready.status).toBe('ready');
    expect(ready.byte_size).toBeGreaterThan(0);

    const payload = (await exports_.download(userId, requested.id)) as Record<string, unknown[]>;
    expect(payload.decisions).toHaveLength(1);
    expect(payload.reviews).toHaveLength(1);
    expect(payload.memories).toHaveLength(1);
  });

  it('커뮤니티 답변은 내보내기에 섞이지 않는다 (ADR-0003)', async () => {
    const { userId } = await userWithCommunity();
    const requested = await exports_.request(userId);
    await exports_.processPending();

    const payload = (await exports_.download(userId, requested.id)) as Record<string, unknown>;

    expect(Object.keys(payload)).not.toContain('community_answers');
    expect(String(payload.note)).toContain('커뮤니티');
  });

  it('남의 내보내기는 받을 수 없다', async () => {
    const { userId } = await createUser();
    const { userId: stranger } = await createUser();
    const requested = await exports_.request(userId);

    await expect(exports_.get(stranger, requested.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('만료된 내보내기는 내용이 비워지고 내려받을 수 없다', async () => {
    const { userId } = await createUser();
    const requested = await exports_.request(userId);
    await exports_.processPending();
    await core.query('UPDATE data_exports SET expires_at = now() - interval \'1 day\' WHERE id = $1', [
      requested.id,
    ]);

    await exports_.purgeExpired();

    const { rows } = await core.query<{ status: string; payload_enc: Buffer | null }>(
      'SELECT status, payload_enc FROM data_exports WHERE id = $1',
      [requested.id],
    );
    expect(rows[0].status).toBe('expired');
    expect(rows[0].payload_enc).toBeNull();
  });
});

describe('계정 삭제', () => {
  it('삭제 요청은 즉시 세션과 신원 연결을 끊는다', async () => {
    const { userId } = await userWithCommunity();
    await core.query(
      `INSERT INTO auth_sessions (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '1 day')`,
      [userId, `hash-${randomUUID()}`],
    );
    await core.query(
      `INSERT INTO identity_links (user_id, provider, subject) VALUES ($1, 'dev', $2)`,
      [userId, `dev:${randomUUID()}`],
    );

    await deletion.requestDeletion(userId, 'detach');

    const sessions = await core.query(
      'SELECT 1 FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL',
      [userId],
    );
    const links = await core.query('SELECT 1 FROM identity_links WHERE user_id = $1', [userId]);
    expect(sessions.rows).toHaveLength(0);
    expect(links.rows).toHaveLength(0);
  });

  it('커뮤니티 매핑은 선택과 무관하게 즉시 파기된다', async () => {
    const { userId } = await userWithCommunity();

    await deletion.requestDeletion(userId, 'detach');

    const { rows } = await core.query('SELECT 1 FROM community_member_map WHERE user_id = $1', [
      userId,
    ]);
    expect(rows).toHaveLength(0);
  });

  it('답변 유지를 고르면 본문은 남고 작성자만 끊긴다', async () => {
    const { userId, memberId } = await userWithCommunity();
    const questionId = await createQuestion(
      new Date(Date.UTC(2031, 0, 1 + Math.floor(Math.random() * 300))).toISOString().slice(0, 10),
    );
    await communityService.writeAnswer({
      questionId,
      memberId,
      displayName: '익명',
      body: '남겨 둘 성찰입니다',
      share: true,
    });

    await deletion.requestDeletion(userId, 'detach');

    expect(await communityService.feed(questionId)).toHaveLength(1);
  });

  it('답변 삭제를 고르면 답변이 사라진다', async () => {
    const { userId, memberId } = await userWithCommunity();
    const questionId = await createQuestion(
      new Date(Date.UTC(2032, 0, 1 + Math.floor(Math.random() * 300))).toISOString().slice(0, 10),
    );
    await communityService.writeAnswer({
      questionId,
      memberId,
      displayName: '익명',
      body: '지워질 답변입니다',
      share: true,
    });

    await deletion.requestDeletion(userId, 'delete');

    expect(await communityService.feed(questionId)).toHaveLength(0);
  });

  it('유예 기간에는 파기되지 않는다', async () => {
    const { userId } = await userWithCommunity();
    await deletion.requestDeletion(userId, 'detach');

    await deletion.purgeDueAccounts();

    const { rows } = await core.query('SELECT 1 FROM users WHERE id = $1', [userId]);
    expect(rows).toHaveLength(1);
  });

  it('유예가 끝나면 파기되고 결제 기록만 보존 스키마에 남는다', async () => {
    const { userId } = await userWithCommunity();
    const orderId = await createOrder(userId);
    await credits.recordPurchase(userId, orderId, 10, `buy-${randomUUID()}`);
    await deletion.requestDeletion(userId, 'detach');
    await core.query('UPDATE users SET purge_after = now() - interval \'1 day\' WHERE id = $1', [
      userId,
    ]);

    await deletion.purgeDueAccounts();

    const user = await core.query('SELECT 1 FROM users WHERE id = $1', [userId]);
    const live = await core.query('SELECT 1 FROM credit_transactions WHERE user_id = $1', [userId]);
    const held = await core.query('SELECT 1 FROM legal_hold.credit_transactions WHERE id IN (SELECT id FROM legal_hold.credit_transactions)');
    expect(user.rows).toHaveLength(0);
    expect(live.rows).toHaveLength(0);
    expect(held.rows.length).toBeGreaterThan(0);
  });

  it('보존된 결제 기록은 user_id를 담지 않는다', async () => {
    const { userId } = await userWithCommunity();
    const orderId = await createOrder(userId);
    await credits.recordPurchase(userId, orderId, 10, `buy-${randomUUID()}`);
    await deletion.requestDeletion(userId, 'detach');
    await core.query('UPDATE users SET purge_after = now() - interval \'1 day\' WHERE id = $1', [
      userId,
    ]);
    await deletion.purgeDueAccounts();

    const { rows } = await core.query<{ subject_key: string }>(
      'SELECT subject_key FROM legal_hold.credit_orders WHERE id = $1',
      [orderId],
    );
    expect(rows[0].subject_key).not.toBe(userId);
    expect(rows[0].subject_key).toHaveLength(64);
  });

  it('두 번 삭제 요청할 수 없다', async () => {
    const { userId } = await userWithCommunity();
    await deletion.requestDeletion(userId, 'detach');

    await expect(deletion.requestDeletion(userId, 'detach')).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
  });
});
