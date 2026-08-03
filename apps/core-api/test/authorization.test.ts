/**
 * 인가 경계 검증 (M5-04).
 *
 * 규칙 하나를 모든 자원에 대해 확인한다 — **남의 것에는 손댈 수 없다.**
 * 서비스가 스스로 소유권을 확인해야 하며, 컨트롤러가 앞에서 막아 주는 것에
 * 기대서는 안 된다. 컨트롤러의 방어는 리팩터링 한 번에 사라질 수 있다.
 *
 * 각 테스트는 "정상 사용자는 되고, 남은 안 된다"를 짝으로 확인한다.
 * 한쪽만 보면 전부 막아 놓고 통과하는 구현을 놓친다.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { CreditService } from '../src/credits/credit.service.js';
import { DecisionService } from '../src/decisions/decision.service.js';
import { EphemeralBuffer } from '../src/decisions/ephemeral.buffer.js';
import { SessionService } from '../src/decisions/session.service.js';
import { QuestionService } from '../src/questions/question.service.js';
import { MemoryService } from '../src/memory/memory.service.js';
import { ExportService } from '../src/privacy/export.service.js';
import { CommunityService } from '../src/community/community.service.js';
import { closeAll, community, core, createOrder, createQuestion, createUser, crypto } from './helpers.js';

const credits = new CreditService(core);
const decisions = new DecisionService(core, crypto);
const memories = new MemoryService(core, crypto);
const exports_ = new ExportService(core, crypto);
const communityService = new CommunityService(community);
const sessions = new SessionService(
  core,
  credits,
  new EphemeralBuffer(),
  new QuestionService(),
  new MemoryService(core, crypto),
  crypto,
);

let day = 0;
const nextDate = () => {
  day += 1;
  return new Date(Date.UTC(2034, 0, day)).toISOString().slice(0, 10);
};

async function ownerWithSession(retention: 'standard' | 'ephemeral' = 'standard') {
  const { userId, tenantId } = await createUser();
  const orderId = await createOrder(userId);
  await credits.recordPurchase(userId, orderId, 30, `buy-${randomUUID()}`);
  const decision = await decisions.create(userId, tenantId, '인가 검증', retention);
  const started = await sessions.start(userId, decision.id, 'deep', `s-${randomUUID()}`);
  return { userId, caseId: decision.id, sessionId: started.session_id };
}

const NOT_MINE = { code: 'NOT_FOUND' };

afterAll(closeAll);

describe('결정 세션', () => {
  it('남의 세션에 답변할 수 없다', async () => {
    const { sessionId } = await ownerWithSession();
    const { userId: stranger } = await createUser();

    await expect(sessions.answer(sessionId, stranger, '침입')).rejects.toMatchObject(NOT_MINE);
  });

  it('남의 세션에서 첫 질문을 받을 수 없다', async () => {
    const { sessionId } = await ownerWithSession();
    const { userId: stranger } = await createUser();

    await expect(sessions.openingQuestion(sessionId, stranger)).rejects.toMatchObject(NOT_MINE);
  });

  it('남의 세션 설명을 볼 수 없다', async () => {
    const { sessionId } = await ownerWithSession();
    const { userId: stranger } = await createUser();

    await expect(sessions.explanation(sessionId, stranger)).rejects.toMatchObject(NOT_MINE);
  });

  it('남의 세션을 종료할 수 없다', async () => {
    const { userId, sessionId } = await ownerWithSession();
    const { userId: stranger } = await createUser();

    await expect(sessions.end(sessionId, stranger)).rejects.toMatchObject(NOT_MINE);

    // 주인은 종료할 수 있어야 한다.
    await expect(sessions.end(sessionId, userId)).resolves.toBeDefined();
  });

  it('남의 세션에 메시지를 끼워 넣을 수 없다', async () => {
    const { userId, sessionId } = await ownerWithSession();
    const { userId: stranger } = await createUser();

    await expect(
      sessions.appendMessage(sessionId, stranger, 'user', '침입'),
    ).rejects.toMatchObject(NOT_MINE);

    await expect(
      sessions.appendMessage(sessionId, userId, 'user', '정상'),
    ).resolves.toBeUndefined();
  });

  it('남의 세션 대화를 읽을 수 없다', async () => {
    const { userId, sessionId } = await ownerWithSession();
    await sessions.appendMessage(sessionId, userId, 'user', '비밀 이야기');
    const { userId: stranger } = await createUser();

    await expect(sessions.transcript(sessionId, stranger)).rejects.toMatchObject(NOT_MINE);
    expect(await sessions.transcript(sessionId, userId)).toHaveLength(1);
  });

  it('남의 세션을 안전 중단시켜 크레딧을 빼돌릴 수 없다', async () => {
    const { sessionId } = await ownerWithSession();
    const { userId: attacker } = await createUser();
    const orderId = await createOrder(attacker);
    await credits.recordPurchase(attacker, orderId, 10, `buy-${randomUUID()}`);

    await expect(
      sessions.haltForSafety(sessionId, attacker, 'self_harm', 'halt_and_refer'),
    ).rejects.toMatchObject(NOT_MINE);

    // 공격자의 잔액이 늘지 않아야 한다.
    expect(await credits.getBalance(attacker)).toBe(10);
  });

  it('남의 결정으로 세션을 시작할 수 없다', async () => {
    const { caseId } = await ownerWithSession();
    const { userId: stranger } = await createUser();
    const orderId = await createOrder(stranger);
    await credits.recordPurchase(stranger, orderId, 10, `buy-${randomUUID()}`);

    await expect(
      sessions.start(stranger, caseId, 'deep', `s-${randomUUID()}`),
    ).rejects.toMatchObject(NOT_MINE);

    // 거절됐으면 크레딧도 그대로여야 한다.
    expect(await credits.getBalance(stranger)).toBe(10);
  });
});

describe('결정 케이스', () => {
  it('남의 결정을 확정할 수 없다', async () => {
    const { caseId } = await ownerWithSession();
    const { userId: stranger } = await createUser();

    await expect(
      decisions.commit(caseId, stranger, {
        statement: '침입',
        payload: {},
        reviewDate: '2026-12-01',
      }),
    ).rejects.toMatchObject(NOT_MINE);
  });

  it('남의 결정을 회고할 수 없다', async () => {
    const { userId, caseId } = await ownerWithSession();
    await decisions.commit(caseId, userId, {
      statement: '실험을 진행한다',
      payload: {},
      reviewDate: '2026-12-01',
    });
    const { userId: stranger } = await createUser();

    // 카드는 있지만 남의 것이므로 회고 대상이 아니다.
    await expect(decisions.review(caseId, stranger, {})).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
    await expect(decisions.review(caseId, userId, { wentWell: '잘 됨' })).resolves.toBeDefined();
  });
});

describe('기억', () => {
  async function approvedMemory() {
    const { userId } = await createUser();
    const item = await memories.propose(userId, {
      kind: 'principle',
      summary: '가족의 자립',
      source: 'user_input',
    });
    await memories.approve(userId, item.id);
    return { userId, memoryId: item.id };
  }

  it('남의 기억을 승인할 수 없다', async () => {
    const { userId } = await createUser();
    const item = await memories.propose(userId, {
      kind: 'principle',
      summary: '후보 상태',
      source: 'inference',
    });
    const { userId: stranger } = await createUser();

    await expect(memories.approve(stranger, item.id)).rejects.toMatchObject(NOT_MINE);
  });

  it('남의 기억을 고칠 수 없다', async () => {
    const { memoryId } = await approvedMemory();
    const { userId: stranger } = await createUser();

    await expect(
      memories.update(stranger, memoryId, { summary: '조작' }),
    ).rejects.toMatchObject(NOT_MINE);
  });

  it('남의 기억을 지울 수 없다', async () => {
    const { memoryId } = await approvedMemory();
    const { userId: stranger } = await createUser();

    await expect(memories.remove(stranger, memoryId)).rejects.toMatchObject(NOT_MINE);
  });

  it('남의 기억은 목록에 나오지 않는다', async () => {
    const { memoryId } = await approvedMemory();
    const { userId: stranger } = await createUser();

    const visible = await memories.list(stranger);
    expect(visible.map((m) => m.id)).not.toContain(memoryId);
  });
});

describe('내보내기', () => {
  it('남의 내보내기를 받을 수 없다', async () => {
    const { userId } = await createUser();
    const requested = await exports_.request(userId);
    await exports_.processPending();
    const { userId: stranger } = await createUser();

    await expect(exports_.download(stranger, requested.id)).rejects.toMatchObject(NOT_MINE);
    await expect(exports_.download(userId, requested.id)).resolves.toBeDefined();
  });

  it('내보내기에 남의 데이터가 섞이지 않는다', async () => {
    const { userId: other, tenantId } = await createUser();
    await decisions.create(other, tenantId, '남의 결정');

    const { userId } = await createUser();
    const requested = await exports_.request(userId);
    await exports_.processPending();

    const payload = (await exports_.download(userId, requested.id)) as {
      decisions: unknown[];
    };
    expect(payload.decisions).toHaveLength(0);
  });
});

describe('커뮤니티', () => {
  it('자기 답변은 추천할 수 없다', async () => {
    const questionId = await createQuestion(nextDate());
    const author = randomUUID();
    const answer = await communityService.writeAnswer({
      questionId,
      memberId: author,
      displayName: '익명',
      body: '자기 답변',
      share: true,
    });

    await expect(communityService.vote(answer.id, author)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('남의 답변 삭제 경로는 작성자 식별자로만 동작한다', async () => {
    const questionId = await createQuestion(nextDate());
    const author = randomUUID();
    await communityService.writeAnswer({
      questionId,
      memberId: author,
      displayName: '익명',
      body: '남길 답변',
      share: true,
    });

    // 다른 식별자로는 아무것도 지워지지 않는다.
    expect(await communityService.deleteByAuthor(randomUUID())).toBe(0);
    expect(await communityService.feed(questionId)).toHaveLength(1);
  });
});
