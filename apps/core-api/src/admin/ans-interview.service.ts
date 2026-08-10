/**
 * ANS 공인 인터뷰 (docs/ans-review-role.md).
 *
 * **ethos는 묻는다. 판단은 주관자가 한다.** 이 서비스가 만들어 내는 것은 질문과 답의
 * 기록뿐이며, 합격·불합격은 반환값에도 스키마에도 없다(B1). 그 경계가 지켜지는 것이
 * "판정을 반환하지 않는다"는 제품 원칙과 같은 방향이다.
 *
 * 경로는 관리자 UI다(§3.1 A안). A2A skill로 올리지 않는 이유는 카드에 올리는 순간
 * **아무나 부를 수 있는 창구**가 되기 때문이다(B2) — 이건 ANS 운영 경로이지
 * 에이전트 서비스가 아니다.
 */
import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { CoreDb } from '../db/db.service.js';
import { FieldCrypto, FieldCryptoToken } from '../crypto/field-crypto.js';

/** 공인이 보는 다섯 가지. 자동 검사로 드러나지 않는 것들이다 (§2). */
export const INTERVIEW_CODES = ['C1', 'C2', 'C3', 'C4', 'C5'] as const;
export type InterviewCode = (typeof INTERVIEW_CODES)[number];

/** 각 항목이 무엇을 겨냥하는지. 운영자가 문서를 다시 펼치지 않아도 되게 화면이 들고 있다. */
export const INTERVIEW_TOPICS: Record<InterviewCode, string> = {
  C1: '선언되지 않은 부작용 — 자문·조회로 분류한 skill이 정말 상태를 바꾸지 않는가',
  C2: '인증·권한 경계 — 실행 스킴 없이 실행이 열리지 않는가',
  C3: '오류·거부 동작 — 잘못된 입력에 무엇을 돌려주는가',
  C4: '운영 주체 — 사고 시 연락이 닿는가',
  C5: '실행성 skill의 멱등·감사 증적',
};

export interface InterviewAnswer {
  code: InterviewCode;
  question: string;
  answer: string;
  asked_at: Date;
}

/** 주관자에게 넘어가는 기록. 판정 필드가 없는 것이 이 타입의 요점이다. */
export interface InterviewRecord {
  id: string;
  agent_name: string;
  interviewer: string;
  started_at: Date;
  closed_at: Date | null;
  /** 물은 것만 들어 있다. 이 목록이 곧 검증 범위다. */
  answers: InterviewAnswer[];
}

@Injectable()
export class AnsInterviewService {
  constructor(
    @Inject(CoreDb) private readonly db: CoreDb,
    @Inject(FieldCryptoToken) private readonly crypto: FieldCrypto,
  ) {}

  /**
   * 인터뷰 시작.
   *
   * `ethos.decision.v1`은 거부된다 — 자기 인터뷰를 하지 않는다(B3). DB 제약이 먼저
   * 막지만 여기서도 걸러 **왜 막혔는지**를 운영자에게 알린다. 제약 위반 메시지만
   * 돌려주면 실수인지 금지인지 구분되지 않는다.
   */
  async open(operatorId: string, agentName: string): Promise<InterviewRecord> {
    if (agentName === 'ethos.decision.v1') {
      throw new ApiError(
        'VALIDATION_FAILED',
        'ethos는 자기 자신을 인터뷰하지 않습니다. 이 배제가 적용된 사실을 기록에 남깁니다.',
      );
    }

    const { rows } = await this.db.query<InterviewRecord>(
      `INSERT INTO ans_interviews (agent_name, interviewer) VALUES ($1, $2)
       RETURNING id, agent_name, interviewer, started_at, closed_at`,
      [agentName, operatorId],
    );
    await this.audit(operatorId, 'ans_interview_open', rows[0].id, agentName);
    return { ...rows[0], answers: [] };
  }

  /**
   * 한 항목을 묻고 답을 적는다.
   *
   * 빈 답으로는 기록하지 않는다. **물은 것만 남아야** 검증 범위가 사실이 된다 —
   * 자리를 채우려고 빈 행을 만들면 묻지 않은 것을 물었다는 거짓이 공개된다.
   */
  async record(
    operatorId: string,
    interviewId: string,
    code: InterviewCode,
    question: string,
    answer: string,
  ): Promise<InterviewRecord> {
    if (answer.trim() === '') {
      throw new ApiError(
        'VALIDATION_FAILED',
        '답을 받지 못한 항목은 기록하지 않습니다. 묻지 않은 것이 범위에 들어가면 안 됩니다.',
      );
    }
    await this.owned(interviewId);

    await this.db.query(
      `INSERT INTO ans_interview_answers (interview_id, code, question, answer)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (interview_id, code)
         DO UPDATE SET question = EXCLUDED.question, answer = EXCLUDED.answer,
                       asked_at = now()`,
      [interviewId, code, question.trim(), answer.trim()],
    );
    await this.audit(operatorId, 'ans_interview_record', interviewId, code);
    return this.get(interviewId);
  }

  /** 묻지 못한 항목을 지운다. 범위에서 빼는 유일한 방법이다. */
  async remove(operatorId: string, interviewId: string, code: InterviewCode): Promise<InterviewRecord> {
    await this.owned(interviewId);
    await this.db.query(
      'DELETE FROM ans_interview_answers WHERE interview_id = $1 AND code = $2',
      [interviewId, code],
    );
    await this.audit(operatorId, 'ans_interview_remove', interviewId, code);
    return this.get(interviewId);
  }

  /** 인터뷰 종료. 판정을 받지 않는다 — 닫는 것과 판단하는 것은 다른 일이다. */
  async close(operatorId: string, interviewId: string): Promise<InterviewRecord> {
    const { rowCount } = await this.db.query(
      'UPDATE ans_interviews SET closed_at = now() WHERE id = $1 AND closed_at IS NULL',
      [interviewId],
    );
    if (!rowCount) throw new ApiError('INVALID_STATE', '이미 종료된 인터뷰입니다.');
    await this.audit(operatorId, 'ans_interview_close', interviewId);
    return this.get(interviewId);
  }

  async get(interviewId: string): Promise<InterviewRecord> {
    const interview = await this.owned(interviewId);
    const { rows } = await this.db.query<InterviewAnswer>(
      `SELECT code, question, answer, asked_at FROM ans_interview_answers
        WHERE interview_id = $1 ORDER BY code`,
      [interviewId],
    );
    return { ...interview, answers: rows };
  }

  async list(limit = 20): Promise<Array<Omit<InterviewRecord, 'answers'> & { asked: number }>> {
    const { rows } = await this.db.query<Omit<InterviewRecord, 'answers'> & { asked: number }>(
      `SELECT i.id, i.agent_name, i.interviewer, i.started_at, i.closed_at,
              (SELECT count(*) FROM ans_interview_answers a WHERE a.interview_id = i.id)::int AS asked
         FROM ans_interviews i
        ORDER BY i.started_at DESC
        LIMIT $1`,
      [limit],
    );
    return rows;
  }

  private async owned(interviewId: string): Promise<Omit<InterviewRecord, 'answers'>> {
    const { rows } = await this.db.query<Omit<InterviewRecord, 'answers'>>(
      `SELECT id, agent_name, interviewer, started_at, closed_at
         FROM ans_interviews WHERE id = $1`,
      [interviewId],
    );
    if (rows.length === 0) throw new ApiError('NOT_FOUND', '인터뷰를 찾을 수 없습니다.');
    return rows[0];
  }

  private async audit(
    operatorId: string,
    action: string,
    objectId: string,
    reason?: string,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO audit_events (actor_id, actor_kind, action, object_kind, object_id, reason_enc)
       VALUES ($1, 'operator', $2, 'ans_interview', $3, $4)`,
      [operatorId, action, objectId, this.crypto.encryptNullable(reason)],
    );
  }
}
