/**
 * 결정 세션.
 *
 * 크레딧 소비 지점은 세션 시작 하나뿐이다 (API 명세 "이 명세가 고정하는 계약").
 * 안전 게이트로 중단되면 자동 환원한다.
 *
 * ADR-0006: 비기억 세션의 대화 원문은 Core DB에 저장하지 않는다. 이 서비스는
 * ephemeral 세션에 대해 messages 경로를 아예 호출하지 않으며, 실수로 호출해도
 * DB 트리거가 거부한다.
 */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { CoreDb } from '../db/db.service.js';
import { FieldCrypto, FieldCryptoToken } from '../crypto/field-crypto.js';
import { CreditService, SESSION_MODES, type SessionMode } from '../credits/credit.service.js';
import { SocietyLedgerToken, type SocietyLedger, type SocietyPayer } from '../credits/society.ledger.js';
import { QuestionService, type Issued, type QuestionGenerator } from '../questions/question.service.js';
import { deserialize, halt, serialize, type FsmState } from '../questions/fsm.js';
import { RuleSafetyClassifier, type SafetyClassifier } from '../safety/safety.classifier.js';
import { MemoryService } from '../memory/memory.service.js';
import { EphemeralStoreToken, type EphemeralStore } from './ephemeral.buffer.js';

/**
 * 이 세션의 차감이 어느 원장에서 일어나는가 (IR-9 ①).
 *
 * 주관자가 그은 경계다 — **에이전트로 불린 몫만 society로 가고 자체 앱 크레딧은
 * 여기 남는다.** `L-1`이 차감 지점을 하나로 좁혀 두었으므로 **가르는 자리도 하나**이고,
 * 그 자리가 `start()`다.
 */
export type Payer = { kind: 'local' } | ({ kind: 'society' } & SocietyPayer);

/**
 * 환원 사유 — **society 원장의 열거가 정본이다.**
 *
 * `society`의 `/ledger/refund`가 이 둘 밖을 `400`으로 거절한다. 로컬 원장은 사유를
 * 자유 문자열로 받으므로 **어긋나도 로컬 경로에서는 드러나지 않는다** — 그래서 형으로
 * 묶는다. 값을 늘리려면 **society 쪽을 먼저 늘려야 한다.**
 */
export type RefundReason = 'safety_halt' | 'session_creation_failed';

/** FSM의 시작 단계. 안전 확인이 언제나 첫 관문이다 (ADR-0004). */
export const INITIAL_STAGE = 'safety_check';

export interface StartedSession {
  session_id: string;
  mode: SessionMode;
  fsm_state: string;
  credits_consumed: number;
  wallet_balance: number;
  /**
   * 이 응답이 **재생**인가 — 같은 멱등 키로 다시 들어와 원래 세션을 되돌린 것인가.
   *
   * 호출자가 시작 직후에 첫 질문을 뽑는다면 이 표시가 필요하다. 세션이 하나인 것만으로는
   * 부족하다 — 그 안의 질문을 재전송마다 하나씩 태우면 `quick`의 5단계 상한은 사용자가
   * 한 번도 답하지 않은 채 소진된다.
   */
  replayed: boolean;
}

export interface AnswerResult {
  issued: Issued;
  progress: { stage: string; asked: number };
  /** 제한 모드 안내. 대화는 계속되지만 전문가 확인을 붙인다. */
  notice?: string;
}

@Injectable()
export class SessionService {
  /** 조용히 삼키면 안 되는 자리에만 쓴다 — 환원 실패는 돈이 남는 사고다. */
  private readonly log = new Logger(SessionService.name);

  constructor(
    @Inject(CoreDb) private readonly db: CoreDb,
    @Inject(CreditService) private readonly credits: CreditService,
    @Inject(EphemeralStoreToken) private readonly ephemeral: EphemeralStore,
    @Inject(QuestionService) private readonly questions: QuestionService,
    @Inject(MemoryService) private readonly memories: MemoryService,
    @Inject(FieldCryptoToken) private readonly crypto: FieldCrypto,
    private readonly safety: SafetyClassifier = new RuleSafetyClassifier(),
    /** LLM 어댑터는 M3-02에서 주입된다. 없으면 폴백 질문으로 대화가 굴러간다. */
    private readonly generator?: QuestionGenerator,
    /**
     * society 원장 (IR-9 ①). **설정이 없으면 `null`이고 그때는 전부 로컬이다** —
     * 새 인자를 뒤에 두는 것은 기존 호출부를 건드리지 않기 위해서다.
     */
    @Inject(SocietyLedgerToken) private readonly society: SocietyLedger | null = null,
  ) {}

  /**
   * 세션 시작.
   *
   * 세션 ID를 먼저 만들고 그 ID로 차감한다. 원장은 추가 전용이라 나중에 세션을
   * 이어 붙일 수 없기 때문이다 — 차감 행이 처음부터 세션을 가리켜야 환원이 가능하다.
   */
  async start(
    userId: string,
    caseId: string,
    mode: SessionMode,
    idempotencyKey: string,
    payer: Payer = { kind: 'local' },
  ): Promise<StartedSession> {
    const { rows: cases } = await this.db.query<{ tenant_id: string; retention_mode: string }>(
      `SELECT tenant_id, retention_mode FROM decision_cases
        WHERE id = $1 AND created_by = $2 AND deleted_at IS NULL`,
      [caseId, userId],
    );
    if (cases.length === 0) throw new ApiError('NOT_FOUND', '결정을 찾을 수 없습니다.');

    const sessionId = randomUUID();
    // **어휘 검증이다. 가격표 조회가 아니다** (IR-3 `X-2`). 모르는 모드는 값을 찾지
    // 못해서가 아니라 우리가 아는 모드가 아니라서 거절된다.
    if (!(SESSION_MODES as readonly string[]).includes(mode)) {
      throw new ApiError('VALIDATION_FAILED', '알 수 없는 대화 모드입니다.');
    }
    // **차감 지점은 여전히 하나다**(`L-1`). 갈리는 것은 지점이 아니라 원장이다.
    const charge =
      payer.kind === 'society' && this.society
        ? {
            ...(await this.society.consume(payer, mode, { sessionId, idempotencyKey })),
            sessionId,
          }
        : await this.credits.consume(userId, mode, {
            reason: `session start (${mode})`,
            sessionId,
            idempotencyKey,
          });

    // 같은 멱등 키로 다시 들어온 요청이다. 여기서 새 세션을 만들면 원장은 지켜지고
    // 자원만 새어 나간다 — 한 번 결제한 뒤 헤더만 재전송하면 세션이 무한해진다.
    // 멱등의 뜻은 "두 번 청구하지 않는다"가 아니라 "두 번 불러도 같은 것이 나온다"다.
    if (charge.replayed) return this.replayedStart(userId, charge);

    try {
      await this.db.query(
        `INSERT INTO conversation_sessions
           (id, case_id, tenant_id, user_id, mode, retention_mode, fsm_state, payer)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          sessionId,
          caseId,
          cases[0].tenant_id,
          userId,
          mode,
          cases[0].retention_mode,
          serialize(this.questions.start(mode)),
          this.ledgerOf(payer),
        ],
      );
    } catch (err) {
      // 세션을 못 만들었으면 차감이 남아서는 안 된다. **차감한 원장으로 되돌린다** —
      // 세션 행이 없으니 여기서는 `payer`가 유일한 근거다.
      // 원래 오류(`err`)를 던지는 것은 그대로 둔다.
      await this.refundTo(this.ledgerOf(payer), userId, sessionId, 'session_creation_failed').catch(
        (refundErr: unknown) => {
          // **삼키되 조용히 삼키지는 않는다.** 여기서 실패하면 차감이 남고, 그 사실을
          // 아무도 모르는 것이 이 경로의 가장 나쁜 결말이다 — 사유가 어긋나 400이 나던
          // 동안 정확히 그 상태였다.
          this.log.error(
            `세션 생성 실패 뒤 환원까지 실패했다 — 차감이 남아 있다 ` +
              `(session=${sessionId}): ${String(refundErr)}`,
          );
        },
      );
      throw err;
    }

    return {
      session_id: sessionId,
      mode,
      fsm_state: INITIAL_STAGE,
      credits_consumed: charge.charged,
      wallet_balance: charge.balance,
      replayed: false,
    };
  }

  /**
   * 재요청에 대한 응답. 처음 만든 세션을 그대로 돌려준다.
   *
   * `fsm_state`는 시작 단계가 아니라 **지금 단계**를 준다. 재요청은 대개 응답을 놓친
   * 클라이언트가 보내는 것이므로, 이어서 무엇을 할지 알려면 현재 상태가 필요하다.
   *
   * 세션이 없는 경우가 하나 있다 — 처음 요청에서 차감은 됐는데 세션 생성이 실패해
   * 환원까지 간 경우다. 잔액은 돌아갔지만 멱등 키는 이미 쓰였다. 조용히 새 세션을
   * 만들면 그게 바로 막으려던 구멍이므로, 새 키로 다시 시도하라고 말한다.
   */
  private async replayedStart(
    userId: string,
    charge: { charged: number; balance: number; sessionId: string | null },
  ): Promise<StartedSession> {
    const { rows } = await this.db.query<{ id: string; mode: SessionMode; fsm_state: string }>(
      `SELECT id, mode, fsm_state FROM conversation_sessions
        WHERE id = $1 AND user_id = $2`,
      [charge.sessionId, userId],
    );
    if (rows.length === 0) {
      throw new ApiError(
        'INVALID_STATE',
        '이전 요청이 끝까지 처리되지 않았습니다. 새 요청 키로 다시 시도해 주세요.',
      );
    }

    return {
      session_id: rows[0].id,
      mode: rows[0].mode,
      fsm_state: deserialize(rows[0].fsm_state, rows[0].mode).stage,
      // **그때 낸 값이다. 지금 가격표가 아니다** — 재요청이 답해야 하는 것은 그 차감의
      // 사실이고, 그 사실은 원장이 갖고 있다 (IR-3 `X-2` ㉡).
      credits_consumed: charge.charged,
      wallet_balance: charge.balance,
      replayed: true,
    };
  }

  /**
   * 이 멱등 키로 이미 시작해 **지금도 남아 있는** 세션. 없으면 `null`이다.
   *
   * `start`가 재요청을 걸러내는 자리는 차감 시점이라, **세션보다 앞서 만드는 자원**은
   * 이미 만들어진 뒤다. 그런 자원이 있는 호출자는 `start`를 부르기 전에 이것을 본다.
   *
   * 키는 쓰였는데 세션이 없는 경우(차감 후 생성 실패 → 환원)에는 `null`을 준다. 그러면
   * 호출자가 `start`까지 가고, 거기서 "새 키로 다시 시도하라"는 안내를 받는다 —
   * 여기서 가로채면 그 안내가 "세션을 찾을 수 없습니다"로 바뀐다.
   */
  async startedWith(userId: string, idempotencyKey: string): Promise<string | null> {
    const sessionId = await this.credits.sessionForKey(userId, idempotencyKey);
    if (!sessionId) return null;
    const { rowCount } = await this.db.query(
      'SELECT 1 FROM conversation_sessions WHERE id = $1 AND user_id = $2',
      [sessionId, userId],
    );
    return rowCount ? sessionId : null;
  }

  /**
   * 이미 발행된 마지막 질문. 재생 응답이 새 질문을 뽑는 대신 이것을 돌려준다.
   *
   * 아직 하나도 나가지 않았으면 `null`이다 — 세션은 만들어졌지만 첫 질문을 뽑기 전에
   * 응답이 끊긴 경우다. 그때는 재생이 첫 질문을 뽑는 것이 맞다. 이미 나간 질문이 없으므로
   * 낭비되는 단계도 없다.
   */
  async lastIssuedQuestion(sessionId: string, userId: string): Promise<string | null> {
    const session = await this.load(sessionId, userId);
    const asked = await this.askedQuestions(sessionId, session.retention_mode);
    return asked.at(-1) ?? null;
  }

  /**
   * 답변 제출과 다음 질문. API 명세가 두 행위를 하나로 합친 엔드포인트의 본체다.
   *
   * 순서가 중요하다: 안전 분류가 언제나 먼저다. 위험 신호가 있으면 질문을 만들지
   * 않고 대화를 끝낸다 — 성찰 질문이 위기 상황을 악화시키지 않게 하기 위해서다.
   */
  async answer(sessionId: string, userId: string, text: string): Promise<AnswerResult> {
    const session = await this.load(sessionId, userId);
    if (session.ended_at) throw new ApiError('INVALID_STATE', '이미 종료된 세션입니다.');

    const verdict = await this.safety.classify(text);
    if (verdict.level === 'halt_and_refer') {
      await this.haltForSafety(sessionId, userId, verdict.kind ?? 'self_harm', 'halt_and_refer');
      throw new ApiError('SAFETY_LIMITED', verdict.guidance ?? '대화를 중단했습니다.', {
        refunded: true,
      });
    }
    if (verdict.level === 'limit_mode') {
      await this.db.query(
        `INSERT INTO safety_events (session_id, risk_kind, risk_level, action_taken)
         VALUES ($1, $2, 'limit_mode', 'professional referral notice')`,
        [sessionId, verdict.kind],
      );
    }

    await this.writeMessage(sessionId, session.retention_mode, 'user', text);
    await this.markLatestQuestionAnswered(sessionId, session.retention_mode);

    const asked = await this.askedQuestions(sessionId, session.retention_mode);
    const state = deserialize(session.fsm_state, session.mode);
    // 승인된 기억만 돌아온다. 미승인 후보는 함수가 걸러낸다 (ADR-0005).
    const recalled = await this.memories.recall(userId, text, { limit: 3 });
    const { issued, state: nextState } = await this.questions.issue(
      state,
      {
        askedTexts: asked,
        recentAnswers: [text],
        memorySummaries: recalled.map((m) => m.summary),
      },
      this.generator,
    );

    if (issued.kind === 'question') {
      await this.writeMessage(sessionId, session.retention_mode, 'ethos', issued.text);
      await this.recordQuestionEvent(
        sessionId,
        session.retention_mode,
        issued,
        recalled.map((m) => m.id),
      );
      await this.memories.markUsed(recalled.map((m) => m.id));
    }

    await this.advance(sessionId, nextState, issued);

    return {
      issued,
      progress: { stage: nextState.stage, asked: nextState.totalAsked },
      notice: verdict.level === 'limit_mode' ? verdict.guidance : undefined,
    };
  }

  /**
   * 세션의 첫 질문. 시작 직후 사용자의 답변 없이 한 번 호출한다.
   */
  /**
   * 중간 요약 확정 (API 명세 "중간 요약 확정").
   *
   * 요약이 나오면 사용자에게 답할 질문이 없다. 그래서 `answer`로는 대화를 이어갈 수
   * 없고, 이 호출이 그 자리를 맡는다 — 사용자가 요약을 확인(하고 필요하면 고쳐서)
   * 넘기면 스냅샷으로 고정하고 다음 지시를 내준다.
   *
   * **요약을 고칠 수 있게 한 이유:** 요약이 틀린 채로 굳으면 이후 질문이 그 위에
   * 쌓인다. 사용자가 바로잡을 수 있어야 한다.
   *
   * 비기억 세션에서는 스냅샷을 남기지 않는다 — 대화 원문을 저장하지 않기로 한 약속에
   * 요약도 포함된다 (ADR-0006).
   */
  async checkpoint(sessionId: string, userId: string, summary: string): Promise<AnswerResult> {
    const session = await this.load(sessionId, userId);
    if (session.ended_at) throw new ApiError('INVALID_STATE', '이미 종료된 세션입니다.');

    const state = deserialize(session.fsm_state, session.mode);
    // **직전에 나간 것이 중간 요약일 때만** 받는다. 질문이 떠 있는데 부르면 그 질문을
    // 건너뛰게 되고, 사용자는 답한 적 없는 질문이 지나간 것을 알 방법이 없다.
    //
    // FSM은 요약을 낸 직후 `sinceSummary`를 0으로 되돌리고, 질문을 낼 때는 1 이상으로
    // 올린다. 따라서 이 조건이 "마지막으로 나간 것이 요약"과 정확히 같다.
    // 세션 첫 호출도 sinceSummary가 0이므로 totalAsked로 갈라낸다.
    if (state.sinceSummary !== 0 || state.totalAsked === 0) {
      throw new ApiError('INVALID_STATE', '지금은 확정할 중간 요약이 없습니다.');
    }

    if (session.retention_mode === 'standard') {
      await this.db.query(
        `INSERT INTO decision_snapshots (case_id, kind, payload_enc) VALUES ($1, 'checkpoint', $2)`,
        [session.case_id, this.crypto.encrypt(JSON.stringify({ summary, stage: state.stage }))],
      );
    }

    const asked = await this.askedQuestions(sessionId, session.retention_mode);
    const { issued, state: nextState } = await this.questions.issue(
      state,
      { askedTexts: asked },
      this.generator,
    );

    if (issued.kind === 'question') {
      await this.writeMessage(sessionId, session.retention_mode, 'ethos', issued.text);
      await this.recordQuestionEvent(sessionId, session.retention_mode, issued);
    }
    await this.advance(sessionId, nextState, issued);

    return { issued, progress: { stage: nextState.stage, asked: nextState.totalAsked } };
  }

  async openingQuestion(sessionId: string, userId: string): Promise<AnswerResult> {
    const session = await this.load(sessionId, userId);
    const state = deserialize(session.fsm_state, session.mode);
    const { issued, state: nextState } = await this.questions.issue(state, {}, this.generator);

    if (issued.kind === 'question') {
      await this.writeMessage(sessionId, session.retention_mode, 'ethos', issued.text);
      await this.recordQuestionEvent(sessionId, session.retention_mode, issued);
    }
    await this.advance(sessionId, nextState, issued);

    return { issued, progress: { stage: nextState.stage, asked: nextState.totalAsked } };
  }

  /**
   * 안전 게이트 발동. 성찰 대화를 중단하고 차감분을 환원한다.
   * API 명세상 422 SAFETY_LIMITED로 이어지는 서버 측 처리다.
   *
   * 소유권을 먼저 확인한다. 이 확인이 없으면 남의 세션을 중단시켜 그 차감분을
   * 자기 지갑으로 환원받을 수 있다 — 환원은 호출자가 준 userId 앞으로 기록되기 때문이다.
   */
  async haltForSafety(
    sessionId: string,
    userId: string,
    riskKind: string,
    riskLevel: 'limit_mode' | 'halt_and_refer',
  ): Promise<{ refunded_balance: number }> {
    const session = await this.load(sessionId, userId);

    await this.db.query(
      `INSERT INTO safety_events (session_id, risk_kind, risk_level, action_taken)
       VALUES ($1, $2, $3, $4)`,
      [
        sessionId,
        riskKind,
        riskLevel,
        riskLevel === 'halt_and_refer' ? 'halted and referred' : 'limited',
      ],
    );

    // 제한 모드는 대화를 계속할 수 있으므로 환원 대상이 아니다.
    if (riskLevel !== 'halt_and_refer') {
      return { refunded_balance: await this.credits.getBalance(userId) };
    }

    await this.db.query(
      `UPDATE conversation_sessions SET ended_at = now(), end_reason = 'safety_halt' WHERE id = $1`,
      [sessionId],
    );
    // FSM도 중단 상태로 고정해 재접속으로 대화가 이어지지 않게 한다.
    const { rows } = await this.db.query<{ fsm_state: string; mode: SessionMode }>(
      'SELECT fsm_state, mode FROM conversation_sessions WHERE id = $1',
      [sessionId],
    );
    if (rows.length > 0) {
      const halted = halt(deserialize(rows[0].fsm_state, rows[0].mode));
      await this.db.query('UPDATE conversation_sessions SET fsm_state = $2 WHERE id = $1', [
        sessionId,
        serialize(halted),
      ]);
    }

    await this.ephemeral.purge(sessionId);
    // **차감한 원장으로 되돌린다.** 경로는 여기 남아 있지 않고 세션 행이 그것을 안다.
    const balance = await this.refundTo(
      session.payer,
      userId,
      sessionId,
      'safety_halt',
    );
    return { refunded_balance: balance };
  }

  /** 세션 종료. 비기억 세션이면 이 시점에 버퍼를 비운다. */
  async end(sessionId: string, userId: string): Promise<{ ephemeral_purged: boolean }> {
    const { rows } = await this.db.query<{ retention_mode: string }>(
      `UPDATE conversation_sessions
          SET ended_at = now(), end_reason = coalesce(end_reason, 'completed')
        WHERE id = $1 AND user_id = $2 RETURNING retention_mode`,
      [sessionId, userId],
    );
    if (rows.length === 0) throw new ApiError('NOT_FOUND', '세션을 찾을 수 없습니다.');

    if (rows[0].retention_mode === 'ephemeral') {
      await this.ephemeral.purge(sessionId);
      return { ephemeral_purged: true };
    }
    return { ephemeral_purged: false };
  }

  /**
   * 대화 기록. 저장 경로가 모드에 따라 갈린다 (ADR-0006).
   * standard는 Core DB, ephemeral은 TTL 버퍼로만 간다.
   */
  async appendMessage(
    sessionId: string,
    userId: string,
    sender: 'user' | 'ethos' | 'system',
    content: string,
  ): Promise<void> {
    const session = await this.load(sessionId, userId);
    await this.writeMessage(sessionId, session.retention_mode, sender, content);
  }

  /**
   * 상태를 진전시키고 **경로를 기록한다** (`E-15`).
   *
   * 세 호출부(답변·중간 요약 확정·첫 질문)가 같은 `UPDATE`를 쓰고 있었다. 경로
   * 기록을 세 곳에 각각 붙이면 **한 곳이 빠지는 날 그 세션만 기록이 비고, 빈 것과
   * 안 지나간 것이 구분되지 않는다.**
   *
   * `model_route`는 **`제공자/모델`별 누계**다.
   *
   * ```json
   * { "vertex/gemini-2.5-pro": { "issued": 3, "fallback": 1 } }
   * ```
   *
   * - `issued` — 그 모델이 만든 문장이 나갔다
   * - `fallback` — 생성이 실패해 검수된 폴백이 나갔다. **입력은 이미 그 제공자에
   *   닿았으므로 `X-5` 감사에서는 이쪽도 접촉으로 센다**
   *
   * **누계를 SQL에서 더한다.** 읽어서 더한 뒤 쓰면 같은 세션에 두 요청이 겹칠 때
   * 한쪽이 사라진다 — 대화는 한 사람이 이어 가지만 재전송은 겹친다.
   */
  private async advance(sessionId: string, nextState: FsmState, issued: Issued): Promise<void> {
    if (issued.kind !== 'question') {
      await this.db.query('UPDATE conversation_sessions SET fsm_state = $2 WHERE id = $1', [
        sessionId,
        serialize(nextState),
      ]);
      return;
    }

    const key = `${issued.provider}/${issued.modelId}`;
    await this.db.query(
      `UPDATE conversation_sessions
          SET fsm_state = $2,
              model_route = jsonb_set(model_route, ARRAY[$3::text], jsonb_build_object(
                'issued',   COALESCE((model_route -> $3 ->> 'issued')::int, 0)   + $4::int,
                'fallback', COALESCE((model_route -> $3 ->> 'fallback')::int, 0) + $5::int
              ), true)
        WHERE id = $1`,
      [sessionId, serialize(nextState), key, issued.usedFallback ? 0 : 1, issued.usedFallback ? 1 : 0],
    );
  }

  /** 소유권이 이미 확인된 경로에서 쓰는 내부 기록. 중복 조회를 피한다. */
  private async writeMessage(
    sessionId: string,
    retentionMode: string,
    sender: 'user' | 'ethos' | 'system',
    content: string,
  ): Promise<void> {
    if (retentionMode === 'ephemeral') {
      await this.ephemeral.append(sessionId, sender, content);
      return;
    }

    await this.db.query(
      `INSERT INTO messages (session_id, sender, content_enc, seq)
       VALUES ($1, $2, $3,
         (SELECT coalesce(max(seq), 0) + 1 FROM messages WHERE session_id = $1))`,
      [sessionId, sender, this.crypto.encrypt(content)],
    );
  }

  async transcript(
    sessionId: string,
    userId: string,
  ): Promise<Array<{ sender: string; content: string }>> {
    const session = await this.load(sessionId, userId);

    if (session.retention_mode === 'ephemeral') {
      return this.ephemeral.read(sessionId);
    }
    const { rows: messages } = await this.db.query<{ sender: string; content_enc: Buffer }>(
      'SELECT sender, content_enc FROM messages WHERE session_id = $1 ORDER BY seq',
      [sessionId],
    );
    return messages.map((m) => ({ sender: m.sender, content: this.crypto.decrypt(m.content_enc) }));
  }

  /**
   * 설명 패널의 원천. 어떤 질문을 왜 했고 무엇을 참조했는지 돌려준다.
   * 비기억 세션에는 기록이 없으므로 빈 배열이다 — 그것이 약속한 동작이다.
   */
  async explanation(sessionId: string, userId: string) {
    const session = await this.load(sessionId, userId);
    if (session.retention_mode === 'ephemeral') {
      return { questions: [], note: '비기억 세션은 기록을 남기지 않습니다.' };
    }
    const { rows } = await this.db.query<{
      stage: string;
      question_type: string;
      reason: Buffer;
      policy_rule: string;
      model_id: string;
      memory_used: string[];
    }>(
      `SELECT stage, question_type, reason_enc AS reason, policy_rule, model_id, memory_used
         FROM question_events WHERE session_id = $1 ORDER BY created_at`,
      [sessionId],
    );
    return {
      questions: rows.map((r) => ({
        stage: r.stage,
        question_type: r.question_type,
        why: this.crypto.decrypt(r.reason),
        policy_rule: r.policy_rule,
        model_id: r.model_id,
        memory_used: r.memory_used,
      })),
    };
  }

  /** 세션 행에 적히는 값. `Payer`는 신원까지 들지만 표에 남는 것은 어느 원장인가뿐이다. */
  private ledgerOf(payer: Payer): 'local' | 'society' {
    return payer.kind === 'society' && this.society ? 'society' : 'local';
  }

  /**
   * 차감한 원장으로 되돌린다.
   *
   * **society 환원은 세션 id만 보낸다**(5차 답변 `E④`) — 금액을 받는 API를 만들지
   * 않는다. 빠져나간 lot 그대로 되돌려야 만료일이 어긋나지 않고, 그 정보는 원장이 갖고 있다.
   * 잔액은 그때 여기서 알 수 없으므로 `0`이다 — **알지 못하는 값을 지어내지 않는다.**
   */
  /**
   * 환원 사유. **society 원장이 받는 두 값이 정본이다** (`society/src/server.ts`의
   * `/ledger/refund`가 `safety_halt`·`session_creation_failed` 밖을 400으로 거절한다).
   *
   * **자유 문자열이었다가 실제로 깨졌다.** 로컬 원장은 사유를 그대로 받아 적으므로
   * 어긋나도 드러나지 않았고, **society 원장(= A2A 경로)에서만 400이 났다.** 그 경로가
   * 아직 안 돌아 조용히 남아 있었다 — 형으로 고정해 다시 갈리지 않게 한다.
   */
  private async refundTo(
    ledger: 'local' | 'society',
    userId: string,
    sessionId: string,
    reason: RefundReason,
  ): Promise<number> {
    if (ledger === 'local' || !this.society) {
      return this.credits.refundSession(userId, sessionId, reason);
    }
    await this.society.refundSession(sessionId, reason);
    return 0;
  }

  private async load(sessionId: string, userId: string) {
    const { rows } = await this.db.query<{
      id: string;
      case_id: string;
      mode: SessionMode;
      retention_mode: 'standard' | 'ephemeral';
      fsm_state: string;
      ended_at: Date | null;
      payer: 'local' | 'society';
    }>(
      `SELECT id, case_id, mode, retention_mode, fsm_state, ended_at, payer
         FROM conversation_sessions WHERE id = $1 AND user_id = $2`,
      [sessionId, userId],
    );
    if (rows.length === 0) throw new ApiError('NOT_FOUND', '세션을 찾을 수 없습니다.');
    return rows[0];
  }

  /** 이미 던진 질문들. 중복 질문 검증에 쓰인다. */
  private async askedQuestions(sessionId: string, retentionMode: string): Promise<string[]> {
    if (retentionMode === 'ephemeral') {
      const buffered = await this.ephemeral.read(sessionId);
      return buffered.filter((m) => m.sender === 'ethos').map((m) => m.content);
    }
    const { rows } = await this.db.query<{ content_enc: Buffer }>(
      `SELECT content_enc FROM messages WHERE session_id = $1 AND sender = 'ethos' ORDER BY seq`,
      [sessionId],
    );
    return rows.map((r) => this.crypto.decrypt(r.content_enc));
  }

  /**
   * 질문 이벤트 기록. 설명 패널과 질문 품질 KPI의 원천이다.
   * 비기억 세션은 기록하지 않는다 (API 명세: 비기억 모드면 Redis만).
   */
  private async recordQuestionEvent(
    sessionId: string,
    retentionMode: string,
    issued: Extract<Issued, { kind: 'question' }>,
    memoryUsed: string[] = [],
  ): Promise<void> {
    if (retentionMode === 'ephemeral') return;
    await this.db.query(
      `INSERT INTO question_events
         (session_id, stage, question_type, reason_enc, policy_rule, model_id, memory_used)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        sessionId,
        issued.stage,
        issued.questionType,
        this.crypto.encrypt(issued.reason),
        issued.policyRule,
        issued.modelId,
        memoryUsed,
      ],
    );
  }

  private async markLatestQuestionAnswered(
    sessionId: string,
    retentionMode: string,
  ): Promise<void> {
    if (retentionMode === 'ephemeral') return;
    await this.db.query(
      `UPDATE question_events SET answered = true
        WHERE id = (SELECT id FROM question_events
                     WHERE session_id = $1 AND answered IS NULL
                     ORDER BY created_at DESC LIMIT 1)`,
      [sessionId],
    );
  }
}
