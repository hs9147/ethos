/**
 * 운영 기능 검증.
 * 핵심 성질은 하나다 — 운영자의 데이터 접근은 조용할 수 없다.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { AdminService } from '../src/admin/admin.service.js';
import { CommunityService } from '../src/community/community.service.js';
import { closeAll, community, core, createQuestion, createUser, crypto } from './helpers.js';

const admin = new AdminService(core, community, crypto);
const communityService = new CommunityService(community);

let day = 0;
function nextDate(): string {
  day += 1;
  return new Date(Date.UTC(2033, 0, day)).toISOString().slice(0, 10);
}

/** 신고까지 올라온 답변 하나. */
async function reportedAnswer() {
  const questionId = await createQuestion(nextDate());
  const author = randomUUID();
  const reporter = randomUUID();
  const answer = await communityService.writeAnswer({
    questionId,
    memberId: author,
    displayName: '익명',
    body: '신고 대상이 된 답변입니다',
    share: true,
  });
  await communityService.report(answer.id, reporter, 'harassment', '공격적입니다');
  return { questionId, answerId: answer.id };
}

async function operatorUser(role: 'moderator' | 'admin' = 'admin') {
  const { userId } = await createUser();
  await core.query(`INSERT INTO operators (user_id, role) VALUES ($1, $2)`, [userId, role]);
  return userId;
}

afterAll(closeAll);

describe('모더레이션', () => {
  it('신고 큐에 열린 신고가 보인다', async () => {
    const { answerId } = await reportedAnswer();

    const queue = await admin.reportQueue('open');

    expect(queue.some((r) => r.answer_id === answerId)).toBe(true);
  });

  it('숨김 조치를 하면 피드에서 사라진다', async () => {
    const operatorId = await operatorUser('moderator');
    const { questionId, answerId } = await reportedAnswer();

    const result = await admin.moderate(operatorId, answerId, 'hide', '커뮤니티 규칙 위반');

    expect(result.answer_status).toBe('hidden');
    expect(await communityService.feed(questionId)).toHaveLength(0);
  });

  it('복구하면 다시 노출된다', async () => {
    const operatorId = await operatorUser('moderator');
    const { questionId, answerId } = await reportedAnswer();
    await admin.moderate(operatorId, answerId, 'hide');

    await admin.moderate(operatorId, answerId, 'restore', '오탐이었습니다');

    expect(await communityService.feed(questionId)).toHaveLength(1);
  });

  it('기각하면 답변은 그대로 두고 신고만 닫는다', async () => {
    const operatorId = await operatorUser('moderator');
    const { questionId, answerId } = await reportedAnswer();

    await admin.moderate(operatorId, answerId, 'dismiss', '문제없음');

    const { rows } = await community.query<{ status: string }>(
      'SELECT status FROM answer_reports WHERE answer_id = $1',
      [answerId],
    );
    expect(rows[0].status).toBe('dismissed');
    // 신고 시 reported로 바뀐 상태는 그대로다. 피드 노출은 published만 대상이므로
    // 기각 후에도 노출되지 않는다 — 복구는 명시적 restore로만 한다.
    expect(await communityService.feed(questionId)).toHaveLength(0);
  });

  it('조치는 이력과 감사 기록을 남긴다', async () => {
    const operatorId = await operatorUser('moderator');
    const { answerId } = await reportedAnswer();

    await admin.moderate(operatorId, answerId, 'remove', '스팸');

    const actions = await community.query('SELECT 1 FROM moderation_actions WHERE answer_id = $1', [
      answerId,
    ]);
    const audits = await core.query(
      `SELECT 1 FROM audit_events WHERE actor_id = $1 AND action = 'moderate_remove'`,
      [operatorId],
    );
    expect(actions.rows).toHaveLength(1);
    expect(audits.rows).toHaveLength(1);
  });

  it('없는 답변에는 조치할 수 없다', async () => {
    const operatorId = await operatorUser('moderator');

    await expect(admin.moderate(operatorId, randomUUID(), 'hide')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('원문 열람', () => {
  /** 저장된 메시지 하나를 만든다. */
  async function storedMessage(): Promise<{ messageId: string }> {
    const { userId, tenantId } = await createUser();
    const { rows: cases } = await core.query<{ id: string }>(
      `INSERT INTO decision_cases (tenant_id, created_by, title_enc) VALUES ($1, $2, $3) RETURNING id`,
      [tenantId, userId, crypto.encrypt('열람 대상')],
    );
    const { rows: sessions } = await core.query<{ id: string }>(
      `INSERT INTO conversation_sessions (case_id, tenant_id, user_id, mode, retention_mode, fsm_state)
       VALUES ($1, $2, $3, 'deep', 'standard', '{}') RETURNING id`,
      [cases[0].id, tenantId, userId],
    );
    const { rows } = await core.query<{ id: string }>(
      `INSERT INTO messages (session_id, sender, content_enc, seq)
       VALUES ($1, 'user', $2, 1) RETURNING id`,
      [sessions[0].id, crypto.encrypt('민감한 가족 이야기')],
    );
    return { messageId: rows[0].id };
  }

  it('사유와 함께 열람하면 내용이 나오고 감사 기록이 남는다', async () => {
    const operatorId = await operatorUser('admin');
    const { messageId } = await storedMessage();

    const result = await admin.unlockMessage(
      operatorId,
      messageId,
      '사용자 신고 조사: 자해 위험 신호 확인 필요',
    );

    expect(result.content).toBe('민감한 가족 이야기');
    const log = await admin.accessLog('message', messageId);
    expect(log).toHaveLength(1);
    expect(log[0].reason).toContain('자해 위험');
    expect(log[0].operator_id).toBe(operatorId);
  });

  it('사유가 부실하면 열람할 수 없다', async () => {
    const operatorId = await operatorUser('admin');
    const { messageId } = await storedMessage();

    await expect(admin.unlockMessage(operatorId, messageId, '확인')).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });

    expect(await admin.accessLog('message', messageId)).toHaveLength(0);
  });

  it('감사 기록은 운영자도 지울 수 없다', async () => {
    const operatorId = await operatorUser('admin');
    const { messageId } = await storedMessage();
    await admin.unlockMessage(operatorId, messageId, '조사 목적으로 원문 확인이 필요합니다');

    const denied = await core
      .tx(async (client) => {
        await client.query('SET LOCAL ROLE ethos_app');
        await client.query(`DELETE FROM audit_events WHERE actor_id = $1`, [operatorId]);
        return 'allowed';
      })
      .catch((err: Error) => err.message);

    expect(denied).toMatch(/permission denied/i);
  });
});

describe('품질 대시보드', () => {
  /** 집계 대상을 이 파일 안에서 만든다. 다른 파일이 남긴 데이터에 기대면 실행 순서에 흔들린다. */
  async function askedQuestion(): Promise<void> {
    const { userId, tenantId } = await createUser();
    const { rows: cases } = await core.query<{ id: string }>(
      `INSERT INTO decision_cases (tenant_id, created_by, title_enc) VALUES ($1, $2, $3) RETURNING id`,
      [tenantId, userId, crypto.encrypt('집계 대상')],
    );
    const { rows: sessions } = await core.query<{ id: string }>(
      `INSERT INTO conversation_sessions (case_id, tenant_id, user_id, mode, retention_mode, fsm_state)
       VALUES ($1, $2, $3, 'deep', 'standard', '{}') RETURNING id`,
      [cases[0].id, tenantId, userId],
    );
    await core.query(
      `INSERT INTO question_events (session_id, stage, question_type, reason_enc, policy_rule, model_id, answered)
       VALUES ($1, 'framing', 'clarifying', $2, 'stage_order', 'mock', true)`,
      [sessions[0].id, crypto.encrypt('집계 확인용')],
    );
  }

  it('질문 수·응답률·폴백률을 집계한다', async () => {
    await askedQuestion();

    const metrics = await admin.qualityMetrics(365);

    expect(metrics.questions_asked).toBeGreaterThan(0);
    expect(metrics.fallback_rate).toBeGreaterThanOrEqual(0);
    expect(metrics.fallback_rate).toBeLessThanOrEqual(1);
    expect(Array.isArray(metrics.by_stage)).toBe(true);
  });

  it('안전 이벤트를 등급별로 센다', async () => {
    const metrics = await admin.qualityMetrics(365);
    expect(Array.isArray(metrics.safety_events)).toBe(true);
  });
});

describe('운영자 권한', () => {
  it('권한을 부여하고 회수할 수 있다', async () => {
    const adminId = await operatorUser('admin');
    const { userId } = await createUser();

    await admin.grantOperator(adminId, userId, 'moderator');
    const granted = await core.query(
      'SELECT 1 FROM operators WHERE user_id = $1 AND revoked_at IS NULL',
      [userId],
    );
    expect(granted.rows).toHaveLength(1);

    await admin.revokeOperator(adminId, userId);
    const revoked = await core.query(
      'SELECT 1 FROM operators WHERE user_id = $1 AND revoked_at IS NULL',
      [userId],
    );
    expect(revoked.rows).toHaveLength(0);
  });

  it('권한 변경도 감사 기록에 남는다', async () => {
    const adminId = await operatorUser('admin');
    const { userId } = await createUser();

    await admin.grantOperator(adminId, userId, 'moderator');

    const { rows } = await core.query(
      `SELECT 1 FROM audit_events WHERE actor_id = $1 AND action = 'grant_operator' AND object_id = $2`,
      [adminId, userId],
    );
    expect(rows).toHaveLength(1);
  });
});

/**
 * 오늘의 질문 큐.
 *
 * 이 기능의 요점은 발행 자체가 아니라 **비어 있음을 알아채는 것**이다.
 * 큐가 비면 무료 기능 전체가 조용히 멈추고, 알림 채널이 없는 지금은
 * 아무도 그 사실을 모른다.
 */
/**
 * 3차 답변서 Q-12가 "방치 Task를 그대로 둔다"를 확정하면서 관측 항목을 달았다 —
 * **관측할 방법이 없으면 그 약속은 비어 있다.**
 */
describe('방치 자문 관측', () => {
  it('오래 조용한 세션만 센다', async () => {
    const before = (await admin.qualityMetrics(30)).abandoned_sessions;
    const { userId, tenantId } = await createUser();
    const { rows } = await core.query<{ id: string }>(
      `INSERT INTO decision_cases (tenant_id, created_by, title_enc, retention_mode)
       VALUES ($1, $2, $3, 'standard') RETURNING id`,
      [tenantId, userId, crypto.encrypt('방치될 결정')],
    );

    // 방금 시작한 세션은 세지 않는다 — 결정 세션은 설계상 며칠에 걸칠 수 있다.
    await core.query(
      `INSERT INTO conversation_sessions (case_id, tenant_id, user_id, mode, retention_mode, fsm_state)
       VALUES ($1, $2, $3, 'quick', 'standard', 'safety_check')`,
      [rows[0].id, tenantId, userId],
    );
    expect((await admin.qualityMetrics(30)).abandoned_sessions).toBe(before);

    // 8일 전에 시작해 그 뒤로 아무 말도 없는 세션은 방치다.
    await core.query(
      `INSERT INTO conversation_sessions
         (case_id, tenant_id, user_id, mode, retention_mode, fsm_state, started_at)
       VALUES ($1, $2, $3, 'quick', 'standard', 'safety_check', now() - interval '8 days')`,
      [rows[0].id, tenantId, userId],
    );
    expect((await admin.qualityMetrics(30)).abandoned_sessions).toBe(before + 1);
  });
});

describe('오늘의 질문 큐', () => {
  /** 다른 테스트의 2033년 질문이 조회 구간에 들어오지 않도록 현재 구간만 비운다. */
  async function clearQueue() {
    await community.query(
      `DELETE FROM daily_questions
        WHERE publish_date BETWEEN current_date AND current_date + interval '30 days'`,
    );
  }

  function offsetDate(days: number): string {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  it('큐가 비어 있으면 depth 0이고 오늘이 빈 날로 나온다', async () => {
    await clearQueue();

    const queue = await admin.questionQueue(7);

    expect(queue.depth).toBe(0);
    expect(queue.first_gap).toBe(offsetDate(0));
  });

  it('연속으로 채워진 날만 depth로 센다', async () => {
    await clearQueue();
    const operator = await operatorUser('moderator');
    for (const offset of [0, 1, 3]) {
      await admin.scheduleQuestion(operator, {
        question: `${offset}일 뒤 질문입니다`,
        questionType: 'identity',
        publishDate: offsetDate(offset),
      });
    }

    const queue = await admin.questionQueue(7);

    // 3일 뒤가 채워져 있어도 2일 뒤가 비면 거기서 멈춘다.
    expect(queue.depth).toBe(2);
    expect(queue.first_gap).toBe(offsetDate(2));
    expect(queue.questions).toHaveLength(3);
  });

  it('같은 날짜에 두 번 예약할 수 없다', async () => {
    await clearQueue();
    const operator = await operatorUser('moderator');
    const date = offsetDate(5);
    await admin.scheduleQuestion(operator, {
      question: '먼저 예약된 질문입니다',
      questionType: 'identity',
      publishDate: date,
    });

    await expect(
      admin.scheduleQuestion(operator, {
        question: '나중에 예약하려는 질문입니다',
        questionType: 'tradeoff',
        publishDate: date,
      }),
    ).rejects.toMatchObject({ code: 'ALREADY_EXISTS' });
  });

  it('지난 날짜에는 예약할 수 없다', async () => {
    const operator = await operatorUser('moderator');

    await expect(
      admin.scheduleQuestion(operator, {
        question: '어제로 보내려는 질문입니다',
        questionType: 'identity',
        publishDate: offsetDate(-1),
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('발행 예약도 감사 기록에 남는다', async () => {
    await clearQueue();
    const operator = await operatorUser('moderator');

    const scheduled = await admin.scheduleQuestion(operator, {
      question: '감사 기록을 확인할 질문입니다',
      questionType: 'identity',
      publishDate: offsetDate(6),
    });

    const { rows } = await core.query(
      `SELECT 1 FROM audit_events
        WHERE actor_id = $1 AND action = 'schedule_question' AND object_id = $2`,
      [operator, scheduled.id],
    );
    expect(rows).toHaveLength(1);
  });

  it('아직 발행되지 않은 질문만 취소할 수 있다', async () => {
    await clearQueue();
    const operator = await operatorUser('moderator');
    const future = await admin.scheduleQuestion(operator, {
      question: '내일 나갈 예정인 질문입니다',
      questionType: 'identity',
      publishDate: offsetDate(1),
    });
    const today = await admin.scheduleQuestion(operator, {
      question: '오늘 이미 나간 질문입니다',
      questionType: 'identity',
      publishDate: offsetDate(0),
    });

    await admin.unscheduleQuestion(operator, future.id);
    await expect(admin.unscheduleQuestion(operator, today.id)).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
  });

  /**
   * 이 스위트는 소유자로 붙기 때문에 권한 경계를 그냥 지나친다. 실제 앱은
   * `ethos_app`으로 붙는데, 그 역할에는 daily_questions INSERT/DELETE 권한이 없다 —
   * 앱이 마음대로 질문을 만들거나 지울 수 없어야 하기 때문이다. 그래서 발행 경로는
   * SECURITY DEFINER 함수 하나뿐이고(community/0003), 그 사실을 여기서 못박는다.
   *
   * 이걸 확인하지 않았기 때문에 발행 엔드포인트가 `500 permission denied`인 채로
   * 테스트를 통과하고 있었다.
   */
  it('앱 역할은 직접 넣지 못하고 발행 함수로만 넣는다', async () => {
    const attempt = async (sql: string): Promise<string> =>
      community
        .tx(async (client) => {
          await client.query('SET LOCAL ROLE ethos_app');
          await client.query(sql);
          return 'allowed';
        })
        .catch((err: Error) => err.message);

    const direct = await attempt(
      `INSERT INTO daily_questions (question, question_type, publish_date)
       VALUES ('직접 넣은 질문입니다', 'identity', current_date + 40)`,
    );
    expect(direct).toMatch(/permission denied/i);

    const viaFunction = await attempt(
      `SELECT publish_daily_question('함수로 넣은 질문입니다', 'identity', current_date + 40)`,
    );
    expect(viaFunction).toBe('allowed');

    const removed = await attempt(
      `SELECT unpublish_daily_question(
         (SELECT id FROM daily_questions WHERE publish_date = current_date + 40))`,
    );
    expect(removed).toBe('allowed');
    const { rowCount } = await community.query(
      'SELECT 1 FROM daily_questions WHERE publish_date = current_date + 40',
    );
    expect(rowCount).toBe(0);
  });
});
