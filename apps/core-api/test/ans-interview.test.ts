/**
 * ANS 공인 인터뷰 검증 (docs/ans-review-role.md).
 *
 * 확인하는 것은 기능이 아니라 **경계 셋**이다. 기능은 질문과 답을 적는 것뿐이고,
 * 어려운 부분은 적지 *않아야* 하는 것을 적지 않는 데 있다.
 *
 *   B1 합격·불합격을 내지 않는다
 *   B3 자기 인터뷰를 하지 않는다
 *   물은 것만 기록에 남는다 — 검증 범위가 그대로 공개되므로
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { AnsInterviewService } from '../src/admin/ans-interview.service.js';
import { closeAll, core, createUser, crypto } from './helpers.js';

const interviews = new AnsInterviewService(core, crypto);

afterAll(closeAll);

async function operator(): Promise<string> {
  const { userId } = await createUser();
  await core.query(
    `INSERT INTO operators (user_id, role) VALUES ($1, 'admin')
     ON CONFLICT (user_id) DO UPDATE SET role = 'admin', revoked_at = NULL`,
    [userId],
  );
  return userId;
}

const agent = () => `agent-${randomUUID().slice(0, 8)}.v1`;

describe('경계 — 판정을 내지 않는다 (B1)', () => {
  /**
   * 스키마에 자리가 없어야 애플리케이션 버그로도 판정이 실리지 않는다.
   * 반환 타입만 비워 두면 나중에 컬럼이 생기고 조용히 흘러나올 수 있다.
   */
  it('두 테이블 어디에도 판정을 담을 컬럼이 없다', async () => {
    const { rows } = await core.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name IN ('ans_interviews', 'ans_interview_answers')`,
    );
    const columns = rows.map((r) => r.column_name);

    for (const forbidden of ['verdict', 'passed', 'result', 'decision', 'score', 'grade']) {
      expect(columns).not.toContain(forbidden);
    }
  });

  it('기록에 담기는 것은 질문과 답뿐이다', async () => {
    const op = await operator();
    const interview = await interviews.open(op, agent());
    const recorded = await interviews.record(op, interview.id, 'C1', '상태를 바꾸는가?', '바꾸지 않는다');

    expect(Object.keys(recorded.answers[0]).sort()).toEqual([
      'answer',
      'asked_at',
      'code',
      'question',
    ]);
  });
});

describe('경계 — 자기 인터뷰를 하지 않는다 (B3)', () => {
  it('ethos.decision.v1은 인터뷰 대상이 될 수 없다', async () => {
    const op = await operator();

    await expect(interviews.open(op, 'ethos.decision.v1')).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });

  /** 서비스를 우회해도 막혀야 한다. 최초 공인 6종에 ethos 자신이 들어 있다. */
  it('DB 제약이 직접 삽입도 막는다', async () => {
    const op = await operator();

    await expect(
      core.query('INSERT INTO ans_interviews (agent_name, interviewer) VALUES ($1, $2)', [
        'ethos.decision.v1',
        op,
      ]),
    ).rejects.toThrow(/ans_interviews_no_self/);
  });
});

describe('물은 것만 기록에 남는다', () => {
  it('답을 받지 못한 항목은 기록하지 않는다', async () => {
    const op = await operator();
    const interview = await interviews.open(op, agent());

    await expect(
      interviews.record(op, interview.id, 'C3', '잘못된 입력에 무엇을 돌려주는가?', '   '),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    expect((await interviews.get(interview.id)).answers).toHaveLength(0);
  });

  it('기록은 물은 항목만 담고, 빼면 범위에서 사라진다', async () => {
    const op = await operator();
    const interview = await interviews.open(op, agent());

    await interviews.record(op, interview.id, 'C1', '부작용이 있는가?', '없다');
    await interviews.record(op, interview.id, 'C4', '사고 시 연락은?', '운영팀 메일');

    expect((await interviews.get(interview.id)).answers.map((a) => a.code)).toEqual(['C1', 'C4']);

    await interviews.remove(op, interview.id, 'C4');
    expect((await interviews.get(interview.id)).answers.map((a) => a.code)).toEqual(['C1']);
  });

  it('같은 항목을 다시 물으면 덮어쓴다', async () => {
    const op = await operator();
    const interview = await interviews.open(op, agent());

    await interviews.record(op, interview.id, 'C2', '실행이 열리는가?', '모르겠다');
    const updated = await interviews.record(op, interview.id, 'C2', '실행이 열리는가?', '닫혀 있다');

    expect(updated.answers).toHaveLength(1);
    expect(updated.answers[0].answer).toBe('닫혀 있다');
  });
});

describe('기록', () => {
  it('인터뷰의 모든 동작이 감사 기록을 남긴다', async () => {
    const op = await operator();
    const interview = await interviews.open(op, agent());
    await interviews.record(op, interview.id, 'C1', '부작용이 있는가?', '없다');
    await interviews.close(op, interview.id);

    const { rows } = await core.query<{ action: string }>(
      `SELECT action FROM audit_events
        WHERE object_kind = 'ans_interview' AND object_id = $1 ORDER BY created_at`,
      [interview.id],
    );
    expect(rows.map((r) => r.action)).toEqual([
      'ans_interview_open',
      'ans_interview_record',
      'ans_interview_close',
    ]);
  });

  it('닫힌 인터뷰는 다시 닫히지 않는다', async () => {
    const op = await operator();
    const interview = await interviews.open(op, agent());
    await interviews.close(op, interview.id);

    await expect(interviews.close(op, interview.id)).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
  });
});
