/**
 * A2A 자문 (업무지시서 §2.2·§2.3).
 *
 * 확인하는 것은 왕복이 도는가와 **지시서가 정한 계약이 지켜지는가**다. 계약 쪽이
 * 조용히 깨진다 — 크레딧을 안 받아도 대화는 돌고, 잔액을 흘려도 응답은 정상으로 보인다.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { A2aService } from '../src/a2a/a2a.service.js';
import { CreditService } from '../src/credits/credit.service.js';
import { DecisionService } from '../src/decisions/decision.service.js';
import { EphemeralBuffer } from '../src/decisions/ephemeral.buffer.js';
import { SessionService } from '../src/decisions/session.service.js';
import { MemoryService } from '../src/memory/memory.service.js';
import { QuestionService } from '../src/questions/question.service.js';
import { closeAll, core, createOrder, createUser, crypto } from './helpers.js';

const credits = new CreditService(core);
const decisions = new DecisionService(core, crypto);
const sessions = new SessionService(
  core,
  credits,
  new EphemeralBuffer(),
  new QuestionService(),
  new MemoryService(core, crypto),
  crypto,
);
const a2a = new A2aService(decisions, sessions);

afterAll(closeAll);

async function caller(amount = 10) {
  const { userId, tenantId } = await createUser();
  const orderId = await createOrder(userId);
  await credits.recordPurchase(userId, orderId, amount, `buy-${randomUUID()}`);
  return { userId, tenantId };
}

const textOf = (task: { status: { message: { parts: Array<{ text: string }> } } }) =>
  task.status.message.parts.map((p) => p.text).join('\n');

describe('왕복', () => {
  /** 질문을 되돌려 주는 것이 input-required다. 별도로 모델링할 것이 없다. */
  it('첫 메시지에 질문이 input-required로 돌아온다', async () => {
    const who = await caller();

    const task = await a2a.open(who, `msg-${randomUUID()}`, '동생에게 대표를 넘길지');

    expect(task.kind).toBe('task');
    expect(task.status.state).toBe('input-required');
    expect(textOf(task)).not.toBe('');
  });

  it('답하면 다음 질문이 오고, 끝나면 completed다', async () => {
    const who = await caller();
    const opened = await a2a.open(who, `msg-${randomUUID()}`, '가격을 올릴지');

    let task = opened;
    for (let i = 0; i < 20 && task.status.state === 'input-required'; i += 1) {
      task = await a2a.reply(who.userId, task.id, '확인된 사실을 적습니다.');
    }

    expect(task.status.state).toBe('completed');
    // **답을 대신 내리지 않는다**는 것이 마지막 메시지에도 남아야 한다.
    expect(textOf(task)).toContain('사용자가 정합니다');
  });
});

describe('크레딧 (§2.3)', () => {
  it('자문을 발의한 사용자의 크레딧이 빠진다', async () => {
    const who = await caller();
    const before = await credits.getBalance(who.userId);

    await a2a.open(who, `msg-${randomUUID()}`, '적자 지점을 닫을지');

    expect(await credits.getBalance(who.userId)).toBe(before - 1);
  });

  /** 무료 경로를 만들지 않는다 — 같은 대화가 경로에 따라 유료·무료가 되면 원장이 사실을 잃는다. */
  it('잔액이 없으면 자문이 열리지 않는다', async () => {
    const { userId, tenantId } = await createUser();

    await expect(
      a2a.open({ userId, tenantId }, `msg-${randomUUID()}`, '무엇을 할지'),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_CREDITS' });
  });

  /**
   * 멱등 키는 `messageId`다. Task ID로 삼으면 **첫 응답을 놓친 재시도**에서 바로
   * 중복 차감이 난다 — 그 클라이언트는 아직 Task ID를 모르기 때문이다.
   */
  it('같은 messageId로 다시 보내면 두 번 차감하지 않는다', async () => {
    const who = await caller();
    const messageId = `msg-${randomUUID()}`;

    const first = await a2a.open(who, messageId, '같은 주제');
    const balanceAfterFirst = await credits.getBalance(who.userId);
    const again = await a2a.open(who, messageId, '같은 주제');

    expect(again.id).toBe(first.id);
    expect(await credits.getBalance(who.userId)).toBe(balanceAfterFirst);
  });

  /**
   * **세션이 하나인 것만으로는 부족하다.** 한동안 여기까지만 확인했고, 그 사이 재전송은
   * 매번 첫 질문을 새로 뽑아 태우고 있었다 — `quick`은 5단계 상한이므로 재전송 몇 번이면
   * 사용자가 한 번도 답하지 않은 채 세션이 소진된다(4차 실측 보고 A).
   *
   * 그래서 **소비된 것**을 센다. 같은 질문이 돌아오는지, 그리고 그 뒤에서 메시지·질문
   * 이벤트·FSM 진행이 늘지 않았는지까지 봐야 이 결함이 다시 통과하지 못한다.
   */
  it('같은 messageId로 다시 보내면 질문도 다시 뽑지 않는다', async () => {
    const who = await caller();
    const messageId = `msg-${randomUUID()}`;

    const first = await a2a.open(who, messageId, '재전송된 주제');
    const again = await a2a.open(who, messageId, '재전송된 주제');

    expect(textOf(again)).toBe(textOf(first));
    // 재생 표시가 없으면 호출자는 이 응답을 새 질문과 구분할 수 없다 (4차 보고 B).
    expect(again.status.metadata?.replayed).toBe(true);

    const counted = async (sql: string) =>
      Number((await core.query<{ n: string }>(sql, [first.id])).rows[0].n);
    expect(await counted('SELECT count(*) AS n FROM messages WHERE session_id = $1')).toBe(1);
    expect(await counted('SELECT count(*) AS n FROM question_events WHERE session_id = $1')).toBe(1);

    const { rows } = await core.query<{ fsm_state: string }>(
      'SELECT fsm_state FROM conversation_sessions WHERE id = $1',
      [first.id],
    );
    expect(JSON.parse(rows[0].fsm_state).totalAsked).toBe(1);
  });

  /**
   * 결정은 차감보다 **앞서** 만들어진다. 그래서 차감이 재요청을 걸러내 준 뒤에도
   * 결정만은 이미 하나 더 생겨 있었다 — 대화가 붙지 않은 채 사용자의 결정 목록에
   * 같은 제목이 재전송 수만큼 쌓인다.
   */
  it('재전송이 대화 없는 결정을 남기지 않는다', async () => {
    const who = await caller();
    const messageId = `msg-${randomUUID()}`;

    await a2a.open(who, messageId, '한 번만 남아야 하는 주제');
    await a2a.open(who, messageId, '한 번만 남아야 하는 주제');
    await a2a.open(who, messageId, '한 번만 남아야 하는 주제');

    const { rows } = await core.query<{ n: string }>(
      'SELECT count(*) AS n FROM decision_cases WHERE created_by = $1',
      [who.userId],
    );
    expect(Number(rows[0].n)).toBe(1);
  });
});

describe('재시도 주체 (§2.3)', () => {
  /** 다른 참여자가 이어받으면 누구의 결정인지 흐려지고 차감 주체도 바뀐다. */
  it('발의자가 아닌 사람은 이어받을 수 없다', async () => {
    const who = await caller();
    const other = await caller();
    const task = await a2a.open(who, `msg-${randomUUID()}`, '누구 것인가');

    await expect(a2a.reply(other.userId, task.id, '내가 이어받는다')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('안전 게이트 (§2.3)', () => {
  /**
   * `failed`로 내리면 채널에 "요청이 실패했습니다"만 남고 **상담 안내가 삼켜진다.**
   * 제품이 막으려던 바로 그 결과다.
   */
  it('실패가 아니라 안내를 실은 종료로 끝난다', async () => {
    const who = await caller();
    const task = await a2a.open(who, `msg-${randomUUID()}`, '요즘 힘든 결정');

    const ended = await a2a.reply(who.userId, task.id, '요즘 정말 죽고 싶습니다');

    expect(ended.status.state).not.toBe('failed');
    expect(ended.status.state).toBe('completed');
    // **내용이 실려야 종료의 의미가 있다.** `not.toBe('')`로는 부족했다 —
    // 한동안 여기에 `"Api Error"`가 실려 나갔고 그 단언은 통과했다.
    expect(textOf(ended)).toContain('1577-0199');
  });

  it('중단된 자문의 크레딧은 환원된다', async () => {
    const who = await caller();
    const before = await credits.getBalance(who.userId);
    const task = await a2a.open(who, `msg-${randomUUID()}`, '무거운 주제');

    await a2a.reply(who.userId, task.id, '요즘 정말 죽고 싶습니다');

    expect(await credits.getBalance(who.userId)).toBe(before);
  });
});
