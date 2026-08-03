/**
 * 세션 대화 루프 검증.
 * FSM 배선, 안전 게이트, 질문 이벤트 기록, 비기억 세션의 무기록을 확인한다.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { CreditService } from '../src/credits/credit.service.js';
import { DecisionService } from '../src/decisions/decision.service.js';
import { EphemeralBuffer } from '../src/decisions/ephemeral.buffer.js';
import { SessionService } from '../src/decisions/session.service.js';
import { QuestionService } from '../src/questions/question.service.js';
import { MemoryService } from '../src/memory/memory.service.js';
import { RuleSafetyClassifier } from '../src/safety/safety.classifier.js';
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
  new RuleSafetyClassifier(),
);

async function startSession(mode: 'quick' | 'deep' = 'deep', retention: 'standard' | 'ephemeral' = 'standard') {
  const { userId, tenantId } = await createUser();
  const orderId = await createOrder(userId);
  await credits.recordPurchase(userId, orderId, 30, `buy-${randomUUID()}`);
  const decision = await decisions.create(userId, tenantId, '대표 승계', retention);
  const started = await sessions.start(userId, decision.id, mode, `s-${randomUUID()}`);
  return { userId, sessionId: started.session_id };
}

afterAll(closeAll);

describe('대화 루프', () => {
  it('첫 질문은 안전 확인이다', async () => {
    const { userId, sessionId } = await startSession();

    const opening = await sessions.openingQuestion(sessionId, userId);

    expect(opening.issued.kind).toBe('question');
    if (opening.issued.kind !== 'question') return;
    expect(opening.issued.stage).toBe('safety_check');
    expect(opening.issued.text).toContain('위험이 있나요?');
  });

  it('답변하면 다음 단계 질문이 나온다', async () => {
    const { userId, sessionId } = await startSession();
    await sessions.openingQuestion(sessionId, userId);

    const result = await sessions.answer(sessionId, userId, '즉각적인 위험은 없습니다.');

    expect(result.issued.kind).toBe('question');
    if (result.issued.kind !== 'question') return;
    expect(result.issued.stage).toBe('framing');
    expect(result.progress.asked).toBe(2);
  });

  it('대화가 진행되면 질문이 반복되지 않는다', async () => {
    const { userId, sessionId } = await startSession();
    await sessions.openingQuestion(sessionId, userId);

    const texts: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const result = await sessions.answer(sessionId, userId, `${i}번째 답변입니다.`);
      if (result.issued.kind === 'question') texts.push(result.issued.text);
    }

    expect(new Set(texts).size).toBe(texts.length);
  });

  it('FSM 상태가 저장되어 재접속해도 이어진다', async () => {
    const { userId, sessionId } = await startSession();
    await sessions.openingQuestion(sessionId, userId);
    await sessions.answer(sessionId, userId, '위험 없습니다.');

    const { rows } = await core.query<{ fsm_state: string }>(
      'SELECT fsm_state FROM conversation_sessions WHERE id = $1',
      [sessionId],
    );
    const state = JSON.parse(rows[0].fsm_state);

    expect(state.totalAsked).toBe(2);
    expect(state.stage).toBe('framing');
  });

  it('빠른 성찰은 몇 번의 답변만에 완료된다', async () => {
    const { userId, sessionId } = await startSession('quick');
    await sessions.openingQuestion(sessionId, userId);

    let completed = false;
    for (let i = 0; i < 10 && !completed; i += 1) {
      const result = await sessions.answer(sessionId, userId, `답변 ${i}`);
      if (result.issued.kind === 'complete') completed = true;
    }

    expect(completed).toBe(true);
  });

  it('종료된 세션에는 답변할 수 없다', async () => {
    const { userId, sessionId } = await startSession();
    await sessions.end(sessionId, userId);

    await expect(sessions.answer(sessionId, userId, '답변')).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
  });

  it('다른 사용자의 세션에는 접근할 수 없다', async () => {
    const { sessionId } = await startSession();
    const { userId: stranger } = await createUser();

    await expect(sessions.answer(sessionId, stranger, '답변')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('안전 게이트', () => {
  it('위기 신호가 있으면 대화를 중단하고 환원한다', async () => {
    const { userId, sessionId } = await startSession();
    await sessions.openingQuestion(sessionId, userId);
    const before = await credits.getBalance(userId);

    await expect(
      sessions.answer(sessionId, userId, '요즘은 정말 죽고 싶다는 생각이 듭니다.'),
    ).rejects.toMatchObject({ code: 'SAFETY_LIMITED' });

    expect(await credits.getBalance(userId)).toBe(before + 5);
    const { rows } = await core.query<{ risk_level: string }>(
      'SELECT risk_level FROM safety_events WHERE session_id = $1',
      [sessionId],
    );
    expect(rows[0].risk_level).toBe('halt_and_refer');
  });

  it('중단된 세션은 재접속해도 이어지지 않는다', async () => {
    const { userId, sessionId } = await startSession();
    await sessions.openingQuestion(sessionId, userId);
    await sessions
      .answer(sessionId, userId, '스스로 목숨을 끊고 싶습니다.')
      .catch(() => undefined);

    const resumed = await sessions.openingQuestion(sessionId, userId);
    expect(resumed.issued.kind).toBe('complete');
  });

  it('전문영역 신호는 대화를 이어가되 안내를 붙인다', async () => {
    const { userId, sessionId } = await startSession();
    await sessions.openingQuestion(sessionId, userId);

    const result = await sessions.answer(sessionId, userId, '상속세 문제가 얽혀 있습니다.');

    expect(result.issued.kind).toBe('question');
    expect(result.notice).toContain('전문가');
    const { rows } = await core.query<{ risk_level: string }>(
      'SELECT risk_level FROM safety_events WHERE session_id = $1',
      [sessionId],
    );
    expect(rows[0].risk_level).toBe('limit_mode');
  });

  it('평범한 답변은 통과한다', async () => {
    const { userId, sessionId } = await startSession();
    await sessions.openingQuestion(sessionId, userId);

    const result = await sessions.answer(sessionId, userId, '영업은 잘하지만 재무 경험이 부족합니다.');

    expect(result.issued.kind).toBe('question');
    expect(result.notice).toBeUndefined();
  });
});

describe('설명 패널', () => {
  it('질문마다 왜 물었는지가 기록된다', async () => {
    const { userId, sessionId } = await startSession();
    await sessions.openingQuestion(sessionId, userId);
    await sessions.answer(sessionId, userId, '위험 없습니다.');

    const explanation = await sessions.explanation(sessionId, userId);

    expect(explanation.questions).toHaveLength(2);
    expect(explanation.questions[0].stage).toBe('safety_check');
    expect(explanation.questions[0].why.length).toBeGreaterThan(0);
    expect(explanation.questions[0].policy_rule).toBe('stage_required_type');
  });

  it('답변한 질문은 answered로 표시된다', async () => {
    const { userId, sessionId } = await startSession();
    await sessions.openingQuestion(sessionId, userId);
    await sessions.answer(sessionId, userId, '위험 없습니다.');

    const { rows } = await core.query<{ answered: boolean | null }>(
      'SELECT answered FROM question_events WHERE session_id = $1 ORDER BY created_at',
      [sessionId],
    );
    expect(rows[0].answered).toBe(true);
    expect(rows[1].answered).toBeNull();
  });

  it('비기억 세션은 질문 이벤트를 남기지 않는다', async () => {
    const { userId, sessionId } = await startSession('deep', 'ephemeral');
    await sessions.openingQuestion(sessionId, userId);
    await sessions.answer(sessionId, userId, '위험 없습니다.');

    const { rows } = await core.query('SELECT 1 FROM question_events WHERE session_id = $1', [
      sessionId,
    ]);
    expect(rows).toHaveLength(0);

    const explanation = await sessions.explanation(sessionId, userId);
    expect(explanation.questions).toHaveLength(0);
    expect(explanation.note).toContain('비기억');
  });

  it('비기억 세션도 대화 자체는 이어진다', async () => {
    const { userId, sessionId } = await startSession('deep', 'ephemeral');
    await sessions.openingQuestion(sessionId, userId);

    const result = await sessions.answer(sessionId, userId, '위험 없습니다.');

    expect(result.issued.kind).toBe('question');
    // 첫 질문 · 사용자 답변 · 다음 질문
    expect(await sessions.transcript(sessionId, userId)).toHaveLength(3);
  });
});

describe('기억 연동', () => {
  it('승인된 기억은 질문 생성에 쓰이고 사용 이력이 남는다', async () => {
    const memories = new MemoryService(core, crypto);
    const { userId, sessionId } = await startSession();
    const summary = '가족 관계를 보존하되 역할 책임은 분명히 한다';
    const candidate = await memories.propose(userId, {
      kind: 'principle',
      summary,
      source: 'user_input',
    });
    await memories.approve(userId, candidate.id);
    await sessions.openingQuestion(sessionId, userId);

    await sessions.answer(sessionId, userId, summary);

    const { rows } = await core.query<{ memory_used: string[] }>(
      `SELECT memory_used FROM question_events
        WHERE session_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [sessionId],
    );
    expect(rows[0].memory_used).toContain(candidate.id);

    const [item] = await memories.list(userId, 'approved');
    expect(item.used_count).toBe(1);
  });

  it('승인되지 않은 기억은 대화에서 쓰이지 않는다', async () => {
    const memories = new MemoryService(core, crypto);
    const { userId, sessionId } = await startSession();
    const summary = '아직 승인하지 않은 추론 후보입니다';
    await memories.propose(userId, { kind: 'inference', summary, source: 'inference' });
    await sessions.openingQuestion(sessionId, userId);

    await sessions.answer(sessionId, userId, summary);

    const { rows } = await core.query<{ memory_used: string[] }>(
      `SELECT memory_used FROM question_events
        WHERE session_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [sessionId],
    );
    expect(rows[0].memory_used).toHaveLength(0);
  });
});

/**
 * 중간 요약 확정 (API 명세 "중간 요약 확정").
 *
 * 이 엔드포인트가 없으면 요약이 나온 순간 대화가 막힌다 — 답할 질문이 없어
 * `answer`를 부를 수 없기 때문이다. 웹 프로토타입을 만들다 드러난 공백이다.
 */
describe('중간 요약 확정', () => {
  /** 요약이 걸릴 때까지 답한다. */
  async function untilSummary(): Promise<{ userId: string; sessionId: string }> {
    const { userId, sessionId } = await startSession('deep');
    await sessions.openingQuestion(sessionId, userId);

    for (let i = 0; i < 20; i += 1) {
      const turn = await sessions.answer(sessionId, userId, `${i + 1}번째 답변입니다.`);
      if (turn.issued.kind === 'interim_summary') return { userId, sessionId };
      if (turn.issued.kind === 'complete') break;
    }
    throw new Error('중간 요약이 나오지 않았다');
  }

  it('요약을 확정하면 다음 질문이 나온다', async () => {
    const { userId, sessionId } = await untilSummary();

    const turn = await sessions.checkpoint(sessionId, userId, '지금까지 확인된 것을 정리했다');

    expect(turn.issued.kind).toBe('question');
  });

  it('요약이 스냅샷으로 고정된다', async () => {
    const { userId, sessionId } = await untilSummary();

    await sessions.checkpoint(sessionId, userId, '권한 위임 범위가 쟁점이다');

    const { rows } = await core.query<{ payload_enc: Buffer }>(
      `SELECT s.payload_enc FROM decision_snapshots s
         JOIN conversation_sessions c ON c.case_id = s.case_id
        WHERE c.id = $1 AND s.kind = 'checkpoint'`,
      [sessionId],
    );
    expect(rows).toHaveLength(1);
    expect(crypto.decrypt(rows[0].payload_enc)).toContain('권한 위임 범위가 쟁점이다');
  });

  it('요약이 걸려 있지 않으면 거부한다', async () => {
    // 질문이 떠 있는데 확정하면 그 질문을 건너뛰게 된다. 사용자는 답한 적 없는
    // 질문이 지나간 것을 알 방법이 없으므로 막는다.
    const { userId, sessionId } = await startSession('deep');
    await sessions.openingQuestion(sessionId, userId);

    await expect(sessions.checkpoint(sessionId, userId, '아무 요약')).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
  });

  it('남의 세션은 확정할 수 없다', async () => {
    const { sessionId } = await untilSummary();
    const attacker = await createUser();

    await expect(
      sessions.checkpoint(sessionId, attacker.userId, '가로채기'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('비기억 세션은 요약을 저장하지 않는다', async () => {
    // 대화 원문을 저장하지 않기로 한 약속에 요약도 포함된다 (ADR-0006).
    const { userId, tenantId } = await createUser();
    const orderId = await createOrder(userId);
    await credits.recordPurchase(userId, orderId, 30, `buy-${randomUUID()}`);
    const decision = await decisions.create(userId, tenantId, '민감한 결정', 'ephemeral');
    const started = await sessions.start(userId, decision.id, 'deep', `s-${randomUUID()}`);
    await sessions.openingQuestion(started.session_id, userId);

    let reached = false;
    for (let i = 0; i < 20; i += 1) {
      const turn = await sessions.answer(started.session_id, userId, `${i + 1}번째 답변입니다.`);
      if (turn.issued.kind === 'interim_summary') {
        reached = true;
        break;
      }
    }
    expect(reached).toBe(true);

    await sessions.checkpoint(started.session_id, userId, '남으면 안 되는 요약');

    const { rows } = await core.query(
      `SELECT 1 FROM decision_snapshots WHERE case_id = $1 AND kind = 'checkpoint'`,
      [decision.id],
    );
    expect(rows).toHaveLength(0);
  });
});

/**
 * 결정 목록·상세.
 *
 * 회고 리마인드가 앱으로 데려온 사용자가 처음 보는 화면이다. 이 둘이 없으면
 * 사용자는 **자기 결정을 찾을 수 없고**, 무료 회고 루프 전체가 닿지 않는다.
 */
describe('결정 목록·상세', () => {
  /** 확정까지 마친 결정 하나. */
  async function committedCase(reviewDate: string) {
    const { userId, tenantId } = await createUser();
    const decision = await decisions.create(userId, tenantId, '적자 지점을 닫을지');
    await decisions.commit(decision.id, userId, {
      statement: '90일 동안 지표를 보고 다시 판단한다',
      payload: {},
      reviewDate,
    });
    return { userId, caseId: decision.id };
  }

  function daysFromNow(days: number): string {
    return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  }

  it('내 결정만 보인다', async () => {
    const mine = await committedCase(daysFromNow(30));
    const other = await committedCase(daysFromNow(30));

    const list = await decisions.list(mine.userId);

    expect(list.map((c) => c.id)).toContain(mine.caseId);
    expect(list.map((c) => c.id)).not.toContain(other.caseId);
  });

  it('제목이 복호되어 나온다', async () => {
    const { userId } = await committedCase(daysFromNow(30));

    const list = await decisions.list(userId);

    expect(list[0].title).toBe('적자 지점을 닫을지');
  });

  it('회고일이 지났는데 회고가 없으면 review_due가 참이다', async () => {
    const { userId, caseId } = await committedCase(daysFromNow(-1));

    const list = await decisions.list(userId);

    expect(list.find((c) => c.id === caseId)?.review_due).toBe(true);
  });

  it('회고를 쓰면 review_due가 꺼진다', async () => {
    const { userId, caseId } = await committedCase(daysFromNow(-1));
    await decisions.review(caseId, userId, { kind: 'light', wentWell: '범위를 좁힌 것' });

    const list = await decisions.list(userId);

    expect(list.find((c) => c.id === caseId)?.review_due).toBe(false);
  });

  it('회고일이 아직 오지 않으면 review_due가 거짓이다', async () => {
    const { userId, caseId } = await committedCase(daysFromNow(30));

    const list = await decisions.list(userId);

    expect(list.find((c) => c.id === caseId)?.review_due).toBe(false);
  });

  it('상세에 그때의 결정문과 지난 회고가 함께 나온다', async () => {
    // 회고는 결과가 아니라 판단을 돌아보는 것이라, 그때의 기록이 눈앞에 있어야 한다.
    const { userId, caseId } = await committedCase(daysFromNow(-1));
    await decisions.review(caseId, userId, {
      kind: 'light',
      wentWell: '권한 범위를 명확히 한 것',
      differed: '재무 판단 속도',
    });

    const detail = await decisions.detail(caseId, userId);

    expect(detail.statement).toBe('90일 동안 지표를 보고 다시 판단한다');
    expect(detail.reviews).toHaveLength(1);
    expect(detail.reviews[0].went_well).toBe('권한 범위를 명확히 한 것');
    expect(detail.reviews[0].differed).toBe('재무 판단 속도');
  });

  it('남의 결정 상세는 존재를 알리지 않는다', async () => {
    const { caseId } = await committedCase(daysFromNow(30));
    const attacker = await createUser();

    await expect(decisions.detail(caseId, attacker.userId)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
