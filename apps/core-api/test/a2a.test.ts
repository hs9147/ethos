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
import { SocietyLedger } from '../src/credits/society.ledger.js';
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

/**
 * 경계 (IR-9 ①).
 *
 * 주관자 확정 — **에이전트로 불린 몫만 society 원장으로 가고 자체 앱 크레딧은 남는다.**
 * 완료 기준이 *"같은 사용자가 앱으로 쓰면 로컬 크레딧이, society가 부르면 society
 * 원장이 줄어든다"*이므로 **같은 사용자로 두 경로를 다 태워** 확인한다.
 *
 * society는 여기 없다. **없는 것을 흉내 내지 않고 요청을 받아 적는 서버를 띄운다** —
 * 확인하려는 것은 society가 무엇을 하는가가 아니라 **어느 원장으로 갔고 무엇을
 * 실었는가**다.
 */
describe('원장 경계 (IR-9 ①)', () => {
  const asked: Array<Record<string, unknown>> = [];
  const ledger = new SocietyLedger({
    baseUrl: 'https://society.test',
    fetchImpl: (async (url: string, init: RequestInit) => {
      asked.push({ url, ...JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ charged: 1, balance: 41, replayed: false }));
    }) as unknown as typeof fetch,
  });

  const withLedger = () =>
    new A2aService(
      decisions,
      new SessionService(
        core,
        credits,
        new EphemeralBuffer(),
        new QuestionService(),
        new MemoryService(core, crypto),
        crypto,
        undefined,
        undefined,
        ledger,
      ),
    );

  it('society가 부르면 로컬 크레딧이 줄지 않는다', async () => {
    const who = await caller();
    const before = await credits.getBalance(who.userId);

    const task = await withLedger().open(
      { ...who, issuer: 'https://dex.test', subject: 'sub-1' },
      `msg-${randomUUID()}`,
      '대리로 열린 자문',
    );

    expect(await credits.getBalance(who.userId)).toBe(before);
    expect(asked.at(-1)).toMatchObject({
      url: 'https://society.test/ledger/consume',
      issuer: 'https://dex.test',
      subject: 'sub-1',
      agentRef: 'ethos.decision.v1',
      mode: 'quick',
    });
    // **금액을 싣지 않는다** — society가 (에이전트, mode) 표에서 고른다.
    expect(asked.at(-1)).not.toHaveProperty('amount');
    // `party_id`도 싣지 않는다. 접합 키는 (issuer, subject)이고 푸는 것은 society다.
    expect(asked.at(-1)).not.toHaveProperty('partyId');

    const { rows } = await core.query<{ payer: string }>(
      'SELECT payer FROM conversation_sessions WHERE id = $1',
      [task.id],
    );
    // **세션이 어느 원장인지 기억한다.** 환원은 나중에 불리고 그때 경로는 남아 있지 않다.
    expect(rows[0].payer).toBe('society');
  });

  /**
   * **이름은 혼자 정하지 않는다** (IR-9 갱신 ②). society가 `*.chofam.ans`에서 등재
   * 이름으로 옮기는 중이고 그 시점은 ethos가 정하지 않는다. 코드에 박아 두면
   * **맞추는 일이 배포가 되고**, 갈린 동안 society는 가격표에서 값을 찾지 못한다.
   */
  it('agentRef를 설정으로 맞출 수 있다', async () => {
    const previous = process.env.SOCIETY_AGENT_REF;
    process.env.SOCIETY_AGENT_REF = 'ethos.chofam.ans';
    try {
      const who = await caller();
      await withLedger().open(
        { ...who, issuer: 'https://dex.test', subject: 'sub-3' },
        `msg-${randomUUID()}`,
        '이름 이관 중',
      );
      expect(asked.at(-1)).toMatchObject({ agentRef: 'ethos.chofam.ans' });
    } finally {
      if (previous) process.env.SOCIETY_AGENT_REF = previous;
      else delete process.env.SOCIETY_AGENT_REF;
    }
  });

  it('앱 경로는 그대로 로컬 크레딧에서 빠진다', async () => {
    const { userId, tenantId } = await caller();
    const before = await credits.getBalance(userId);
    const decision = await decisions.create(userId, tenantId, '앱에서 연 결정');

    const started = await new SessionService(
      core,
      credits,
      new EphemeralBuffer(),
      new QuestionService(),
      new MemoryService(core, crypto),
      crypto,
      undefined,
      undefined,
      ledger,
    ).start(userId, decision.id, 'quick', `s-${randomUUID()}`);

    expect(await credits.getBalance(userId)).toBe(before - 1);
    const { rows } = await core.query<{ payer: string }>(
      'SELECT payer FROM conversation_sessions WHERE id = $1',
      [started.session_id],
    );
    expect(rows[0].payer).toBe('local');
  });

  /** 안전 중단은 **차감한 원장으로** 되돌아가야 한다. 경로는 그때 남아 있지 않다. */
  it('society 세션의 환원은 society로 간다', async () => {
    const who = await caller();
    const a2a2 = withLedger();
    const task = await a2a2.open(
      { ...who, issuer: 'https://dex.test', subject: 'sub-2' },
      `msg-${randomUUID()}`,
      '무거운 주제',
    );
    const beforeLocal = await credits.getBalance(who.userId);

    await a2a2.reply(who.userId, task.id, '요즘 정말 죽고 싶습니다');

    expect(asked.at(-1)).toMatchObject({
      url: 'https://society.test/ledger/refund',
      sessionId: task.id,
      // **사유의 정본은 society다.** `/ledger/refund`가 `safety_halt`·
      // `session_creation_failed` 밖을 400으로 거절한다. 이 단언이 없던 동안
      // ethos는 `'safety halt refund'`(공백·다른 낱말)를 보내고 있었고,
      // **로컬 원장은 자유 문자열이라 그 경로에서는 드러나지 않았다.**
      reason: 'safety_halt',
    });
    // 로컬은 건드리지 않는다 — 애초에 빠진 적이 없다.
    expect(await credits.getBalance(who.userId)).toBe(beforeLocal);
  });
});
