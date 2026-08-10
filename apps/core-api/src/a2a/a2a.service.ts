/**
 * A2A 자문 (업무지시서 §2.2·§2.3).
 *
 * **질문 FSM이 A2A Task 상태와 그대로 맞물린다.** 질문을 되돌려 주는 것이
 * `input-required`이고, 대화가 끝나면 `completed`다. 별도로 모델링할 것이 없어
 * **Task를 따로 저장하지 않는다** — `taskId`가 곧 세션 id다. 표를 하나 더 두면
 * 세션과 Task의 상태가 어긋날 자리가 생긴다.
 *
 * 지시서가 정한 것을 그대로 지킨다.
 *
 * - **크레딧은 자문을 발의한 사용자가 낸다.** 무료 경로를 만들지 않는다
 * - **잔액 상세는 채널로 나가지 않는다.** 채널은 여러 사람이 보는 곳이고 잔액 부족은
 *   개인의 재무 상태다 — 중단 사실만 남긴다
 * - **재시도는 최초 발의자만.** 세션 소유자 확인이 그대로 이 규칙이 된다
 * - **안전 게이트는 실패가 아니다.** 전문가 연결 정보가 최종 메시지에 실려야 한다
 */
import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { DecisionService } from '../decisions/decision.service.js';
import { SessionService } from '../decisions/session.service.js';

/** A2A Task 상태 중 이 표면이 내는 것. */
export type TaskState = 'input-required' | 'completed' | 'failed';

export interface TaskResult {
  id: string;
  kind: 'task';
  status: {
    state: TaskState;
    message: { role: 'agent'; parts: Array<{ kind: 'text'; text: string }> };
  };
}

/** 결정 세션은 `quick`으로 연다. 자문 한 번에 깊은 결정 비용을 물릴 수 없다. */
const A2A_MODE = 'quick' as const;

@Injectable()
export class A2aService {
  constructor(
    @Inject(DecisionService) private readonly decisions: DecisionService,
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {}

  /**
   * 첫 메시지. 주제를 받아 결정을 만들고 세션을 열어 첫 질문을 되돌린다.
   *
   * 멱등 키로 **`messageId`를 쓴다.** Task ID가 아니다 — 첫 호출의 응답을 놓친
   * 클라이언트는 Task ID를 모르므로, Task ID를 키로 삼으면 바로 그 재시도에서
   * 중복 차감이 난다. `messageId`는 A2A에서 클라이언트가 만들므로 첫 호출부터 있다.
   */
  async open(
    caller: { userId: string; tenantId: string },
    messageId: string,
    topic: string,
  ): Promise<TaskResult> {
    const decision = await this.decisions.create(caller.userId, caller.tenantId, topic);
    const started = await this.sessions.start(caller.userId, decision.id, A2A_MODE, messageId);
    const turn = await this.sessions.openingQuestion(started.session_id, caller.userId);
    return this.taskFor(started.session_id, turn);
  }

  /**
   * 이어지는 답변.
   *
   * 세션 소유자만 통과한다 — 그것이 **"재시도는 최초 발의자만"**이다. 다른 참여자가
   * 이어받으면 그 사람의 크레딧으로 새 Task가 열리게 되고, 다자 방에서는 누구의
   * 결정인지도 흐려진다.
   */
  async reply(callerId: string, taskId: string, text: string): Promise<TaskResult> {
    try {
      const turn = await this.sessions.answer(taskId, callerId, text);
      return this.taskFor(taskId, turn);
    } catch (err) {
      // 안전 게이트는 오류가 아니라 **내용이 반드시 닿아야 하는 종료**다.
      // `failed`로 내리면 채널에 "요청이 실패했습니다"만 남고 상담 안내가 삼켜진다.
      if (err instanceof ApiError && err.code === 'SAFETY_LIMITED') {
        return task(taskId, 'completed', err.message);
      }
      throw err;
    }
  }

  private taskFor(
    sessionId: string,
    turn: { issued: { kind: string; text?: string }; notice?: string },
  ): TaskResult {
    if (turn.issued.kind === 'question') {
      const text = turn.notice ? `${turn.issued.text}\n\n${turn.notice}` : (turn.issued.text ?? '');
      return task(sessionId, 'input-required', text);
    }
    if (turn.issued.kind === 'interim_summary') {
      // 요약도 사용자에게 되돌린다. 답을 대신 정리해 주고 넘어가지 않는다.
      return task(sessionId, 'input-required', '지금까지 드러난 것을 한 번 정리하고 갑니다.');
    }
    return task(
      sessionId,
      'completed',
      '기준과 가정을 정리했습니다. 무엇을 하기로 할지는 사용자가 정합니다.',
    );
  }
}

function task(id: string, state: TaskState, text: string): TaskResult {
  return {
    id,
    kind: 'task',
    status: { state, message: { role: 'agent', parts: [{ kind: 'text', text }] } },
  };
}
