/**
 * 세션과 비기억 경로 검증. ADR-0006과 "크레딧 소비 지점은 세션 시작 하나" 계약을 확인한다.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { CreditService } from '../src/credits/credit.service.js';
import { DecisionService } from '../src/decisions/decision.service.js';
import { EphemeralBuffer } from '../src/decisions/ephemeral.buffer.js';
import { SessionService } from '../src/decisions/session.service.js';
import { QuestionService } from '../src/questions/question.service.js';
import { MemoryService } from '../src/memory/memory.service.js';
import { closeAll, core, createOrder, createUser, crypto } from './helpers.js';

const credits = new CreditService(core);
const decisions = new DecisionService(core, crypto);
const buffer = new EphemeralBuffer();
const sessions = new SessionService(core, credits, buffer, new QuestionService(), new MemoryService(core, crypto), crypto);

async function fundedUser(amount = 10) {
  const { userId, tenantId } = await createUser();
  const orderId = await createOrder(userId);
  await credits.recordPurchase(userId, orderId, amount, `buy-${randomUUID()}`);
  return { userId, tenantId };
}

afterAll(closeAll);

describe('결정 세션', () => {
  it('깊은 결정 세션을 시작하면 5크레딧이 차감된다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '동생에게 대표를 넘길지');

    const started = await sessions.start(userId, decision.id, 'deep', `s-${randomUUID()}`);

    expect(started.credits_consumed).toBe(5);
    expect(started.wallet_balance).toBe(5);
    expect(started.fsm_state).toBe('safety_check');
  });

  /**
   * 멱등의 뜻은 "두 번 청구하지 않는다"가 아니라 **"두 번 불러도 같은 것이 나온다"**다.
   *
   * 원장만 지키고 세션을 새로 만들면 한 번 결제한 뒤 헤더만 재전송해서 세션을 무한히
   * 얻을 수 있다. 원장은 멀쩡해 보이고 잔액도 맞으므로 대사 배치도 잡지 못한다.
   */
  it('같은 멱등 키로 다시 부르면 새 세션이 아니라 원래 세션이 돌아온다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '가격을 올릴지');
    const key = `s-${randomUUID()}`;

    const first = await sessions.start(userId, decision.id, 'quick', key);
    const again = await sessions.start(userId, decision.id, 'quick', key);

    expect(again.session_id).toBe(first.session_id);
    expect(again.wallet_balance).toBe(first.wallet_balance);

    const { rowCount } = await core.query(
      'SELECT 1 FROM conversation_sessions WHERE user_id = $1',
      [userId],
    );
    expect(rowCount).toBe(1);
  });

  /**
   * **차감액의 출처는 차감 그 자체다** (IR-3 `X-2` ㉡).
   *
   * `credits_consumed`는 한동안 ethos 상수에서 만들어졌다 — **차감하지 않은 쪽이
   * 차감액을 답하고 있었다.** 두 값이 같은 동안에는 아무 일도 일어나지 않으므로,
   * **원장과 가격표가 다른 상태를 만들어** 어느 쪽을 답하는지 본다. 같은 값으로
   * 확인하면 상수를 읽어도 시험이 통과한다 — 그것이 이 결함이 살아남은 방식이다.
   */
  it('재요청은 지금 가격표가 아니라 그때 낸 값을 답한다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '어느 쪽이 낫나');
    const key = `s-${randomUUID()}`;

    const first = await sessions.start(userId, decision.id, 'deep', key);
    expect(first.credits_consumed).toBe(5);

    // "그때 낸 값과 지금 가격표가 다르다"를 만든다. 추가 전용 원장을 이렇게 고치는 것은
    // 시험에서만 하는 일이고, 확인하려는 것은 금액이 아니라 **값의 출처**다.
    const { rowCount } = await core.query(
      `UPDATE credit_transactions SET amount = -4 WHERE session_id = $1 AND kind = 'consume'`,
      [first.session_id],
    );
    expect(rowCount).toBe(1); // 한 lot에서 빠졌다는 전제가 깨지면 아래 단언이 흐려진다

    const again = await sessions.start(userId, decision.id, 'deep', key);

    expect(again.credits_consumed).toBe(4); // 상수를 읽었다면 5다
  });

  /**
   * **멱등 키는 클라이언트가 만든다.**
   *
   * 한동안 그 값이 `LIKE '키:%'` 패턴에 그대로 들어갔다. `msg_123`은 흔한 모양이고
   * 거기서 `_`는 와일드카드라 **`msgX123`의 차감을 자기 것으로 봤다** — 새 세션을
   * 열려던 요청이 남의 세션을 재생으로 돌려받고, 방금 만든 결정은 대화가 붙지 않은 채
   * 남았다. 사용자는 **답한 적 없는 대화의 한복판**을 보게 된다.
   *
   * 두 키가 실제로 갈리는지만 본다. 값이 아니라 **갈림**이 확인 대상이다.
   */
  it('밑줄이 든 멱등 키가 다른 키의 차감을 재생으로 보지 않는다', async () => {
    const { userId, tenantId } = await fundedUser();
    const first = await decisions.create(userId, tenantId, '첫 결정');
    const second = await decisions.create(userId, tenantId, '둘째 결정');

    const a = await sessions.start(userId, first.id, 'quick', 'msgX123');
    const b = await sessions.start(userId, second.id, 'quick', 'msg_123');

    expect(b.session_id).not.toBe(a.session_id);
    expect(b.replayed).toBe(false);
  });

  /** `%` 하나면 그 사용자의 아무 차감이나 걸렸다. 키가 아니라 패턴이었기 때문이다. */
  it('와일드카드만 든 키는 아무 세션도 찾지 못한다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '어떤 결정');
    await sessions.start(userId, decision.id, 'quick', `s-${randomUUID()}`);

    expect(await sessions.startedWith(userId, '%')).toBeNull();
    expect(await sessions.startedWith(userId, '_')).toBeNull();
  });

  /** 재요청은 대개 응답을 놓친 쪽이 보낸다. 이어서 무엇을 할지 알려면 지금 단계가 필요하다. */
  it('재요청은 시작 단계가 아니라 지금 단계를 돌려준다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '적자 지점을 닫을지');
    const key = `s-${randomUUID()}`;

    const first = await sessions.start(userId, decision.id, 'quick', key);
    await sessions.openingQuestion(first.session_id, userId);
    await sessions.answer(first.session_id, userId, '급한 위험은 없습니다.');

    const again = await sessions.start(userId, decision.id, 'quick', key);

    expect(again.session_id).toBe(first.session_id);
    expect(again.fsm_state).not.toBe('safety_check');
  });

  it('크레딧이 모자라면 세션이 생성되지 않는다', async () => {
    const { userId, tenantId } = await fundedUser(3);
    const decision = await decisions.create(userId, tenantId, '가격 인상 여부');

    await expect(
      sessions.start(userId, decision.id, 'deep', `s-${randomUUID()}`),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_CREDITS' });

    const { rows } = await core.query('SELECT 1 FROM conversation_sessions WHERE user_id = $1', [
      userId,
    ]);
    expect(rows).toHaveLength(0);
    expect(await credits.getBalance(userId)).toBe(3);
  });

  it('안전 게이트로 중단되면 차감분이 환원된다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '건강과 사업 우선순위');
    const started = await sessions.start(userId, decision.id, 'deep', `s-${randomUUID()}`);
    expect(started.wallet_balance).toBe(5);

    const halted = await sessions.haltForSafety(
      started.session_id,
      userId,
      'self_harm',
      'halt_and_refer',
    );

    expect(halted.refunded_balance).toBe(10);
    const { rows } = await core.query<{ end_reason: string }>(
      'SELECT end_reason FROM conversation_sessions WHERE id = $1',
      [started.session_id],
    );
    expect(rows[0].end_reason).toBe('safety_halt');
  });

  it('제한 모드는 환원 대상이 아니다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '투자 유치 검토');
    const started = await sessions.start(userId, decision.id, 'deep', `s-${randomUUID()}`);

    const limited = await sessions.haltForSafety(started.session_id, userId, 'legal', 'limit_mode');

    expect(limited.refunded_balance).toBe(5);
  });
});

describe('비기억 모드 (ADR-0006)', () => {
  it('일반 세션의 대화는 DB에 남는다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '채용 결정', 'standard');
    const started = await sessions.start(userId, decision.id, 'quick', `s-${randomUUID()}`);

    await sessions.appendMessage(started.session_id, userId, 'user', '지금 뽑아야 할지 모르겠습니다.');

    const { rows } = await core.query('SELECT 1 FROM messages WHERE session_id = $1', [
      started.session_id,
    ]);
    expect(rows).toHaveLength(1);
  });

  it('비기억 세션의 원문은 DB에 저장되지 않고 버퍼에만 있다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '민감한 가족 문제', 'ephemeral');
    const started = await sessions.start(userId, decision.id, 'quick', `s-${randomUUID()}`);

    await sessions.appendMessage(started.session_id, userId, 'user', '가족 갈등에 대한 이야기');

    const { rows } = await core.query('SELECT 1 FROM messages WHERE session_id = $1', [
      started.session_id,
    ]);
    expect(rows).toHaveLength(0);
    expect(await sessions.transcript(started.session_id, userId)).toHaveLength(1);
  });

  it('세션 종료 시 버퍼가 즉시 비워진다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '일시적 고민', 'ephemeral');
    const started = await sessions.start(userId, decision.id, 'quick', `s-${randomUUID()}`);
    await sessions.appendMessage(started.session_id, userId, 'user', '사라져야 할 내용');

    const ended = await sessions.end(started.session_id, userId);

    expect(ended.ephemeral_purged).toBe(true);
    expect(await sessions.transcript(started.session_id, userId)).toHaveLength(0);
  });

  it('애플리케이션이 우회해도 DB 트리거가 비기억 원문 저장을 거부한다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '우회 시도', 'ephemeral');
    const started = await sessions.start(userId, decision.id, 'quick', `s-${randomUUID()}`);

    await expect(
      core.query(
        `INSERT INTO messages (session_id, sender, content_enc, seq) VALUES ($1, 'user', $2, 1)`,
        [started.session_id, crypto.encrypt('직접 삽입 시도')],
      ),
    ).rejects.toThrow(/ephemeral session messages must not be persisted/);
  });

  it('TTL이 지난 버퍼는 sweep으로 사라진다', async () => {
    const shortLived = new EphemeralBuffer(50);
    await shortLived.append('session-x', 'user', '곧 사라질 내용');
    expect(await shortLived.read('session-x')).toHaveLength(1);

    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(shortLived.sweep()).toBe(1);
    expect(await shortLived.read('session-x')).toHaveLength(0);
  });
});

describe('회고', () => {
  it('회고는 크레딧을 소비하지 않고 카드 스냅샷과 비교된다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '90일 권한 위임');
    await sessions.start(userId, decision.id, 'deep', `s-${randomUUID()}`);
    const balanceAfterStart = await credits.getBalance(userId);

    const card = await decisions.commit(decision.id, userId, {
      statement: '90일 제한 권한 위임 실험을 진행한다',
      payload: { principles: ['가족 신뢰'] },
      reviewDate: '2026-11-01',
    });
    const review = await decisions.review(decision.id, userId, {
      wentWell: '권한 범위를 명확히 한 것',
      differed: '재무 판단 속도',
      nextCheck: '월별 현금흐름',
    });

    expect(review.snapshot_compared).toBe(card.card_id);
    expect(await credits.getBalance(userId)).toBe(balanceAfterStart);
  });

  it('확정된 카드가 없으면 회고할 수 없다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '아직 미확정');

    await expect(decisions.review(decision.id, userId, {})).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
  });
});

/**
 * `E-15` — `model_route`가 `{}`로 남아 있었다. 컬럼은 처음부터 있었고 읽거나 쓰는
 * 코드가 하나도 없었다.
 */
describe('경로 기록 (E-15)', () => {
  // 매번 **충분히 다른** 문장을 낸다. 번호만 바꾼 문장은 중복 검증에 걸려 폴백이
  // 되고, 그러면 이 시험이 재는 것이 경로 기록이 아니라 중복 검증이 된다.
  const texts = [
    '지금 이 결정과 관련해 급히 도움이 필요한 상황이 있나요?',
    '무엇을 언제까지 누가 결정해야 하는 문제인가요?',
    '그 판단을 뒷받침하는 직접 확인된 사실은 무엇인가요?',
  ];
  let n = 0;
  const generator = {
    provider: 'test-provider',
    modelId: 'test-model-1',
    generate: async () => texts[n++ % texts.length]!,
  };
  const withGenerator = new SessionService(
    core,
    credits,
    buffer,
    new QuestionService(),
    new MemoryService(core, crypto),
    crypto,
    undefined,
    generator,
  );

  const routeOf = async (sessionId: string) =>
    (
      await core.query<{ model_route: Record<string, { issued: number; fallback: number }> }>(
        'SELECT model_route FROM conversation_sessions WHERE id = $1',
        [sessionId],
      )
    ).rows[0]!.model_route;

  it('질문이 나갈 때마다 제공자/모델별로 누계가 쌓인다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '지점을 닫을지');
    const { session_id } = await withGenerator.start(userId, decision.id, 'quick', `s-${randomUUID()}`);

    await withGenerator.openingQuestion(session_id, userId);
    const afterFirst = await routeOf(session_id);
    expect(afterFirst).toEqual({ 'test-provider/test-model-1': { issued: 1, fallback: 0 } });

    await withGenerator.answer(session_id, userId, '급한 위험은 없습니다.');
    const afterSecond = await routeOf(session_id);
    expect(afterSecond['test-provider/test-model-1']!.issued).toBe(2);
  });

  // 폴백이 나가도 입력은 이미 제공자에 닿았다. `X-5` 감사가 보는 축이 그것이다.
  it('생성기가 없으면 none/fallback으로 남는다 — 빈 채로 두지 않는다', async () => {
    const { userId, tenantId } = await fundedUser();
    const decision = await decisions.create(userId, tenantId, '가격을 올릴지');
    const { session_id } = await sessions.start(userId, decision.id, 'quick', `s-${randomUUID()}`);

    await sessions.openingQuestion(session_id, userId);

    expect(await routeOf(session_id)).toEqual({ 'none/fallback': { issued: 0, fallback: 1 } });
  });
});
