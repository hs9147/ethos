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
import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { CoreDb } from '../db/db.service.js';
import { CreditService, SESSION_COST, type SessionMode } from '../credits/credit.service.js';
import { EphemeralBuffer } from './ephemeral.buffer.js';

/** FSM의 시작 단계. 안전 확인이 언제나 첫 관문이다 (ADR-0004). */
export const INITIAL_STAGE = 'safety_check';

export interface StartedSession {
  session_id: string;
  mode: SessionMode;
  fsm_state: string;
  credits_consumed: number;
  wallet_balance: number;
}

@Injectable()
export class SessionService {
  constructor(
    @Inject(CoreDb) private readonly db: CoreDb,
    @Inject(CreditService) private readonly credits: CreditService,
    @Inject(EphemeralBuffer) private readonly ephemeral: EphemeralBuffer,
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
  ): Promise<StartedSession> {
    const { rows: cases } = await this.db.query<{ tenant_id: string; retention_mode: string }>(
      `SELECT tenant_id, retention_mode FROM decision_cases
        WHERE id = $1 AND created_by = $2 AND deleted_at IS NULL`,
      [caseId, userId],
    );
    if (cases.length === 0) throw new ApiError('NOT_FOUND', '결정을 찾을 수 없습니다.');

    const sessionId = randomUUID();
    const cost = SESSION_COST[mode];
    const { balance } = await this.credits.consume(userId, cost, {
      reason: `session start (${mode})`,
      sessionId,
      idempotencyKey,
    });

    try {
      await this.db.query(
        `INSERT INTO conversation_sessions
           (id, case_id, tenant_id, user_id, mode, retention_mode, fsm_state)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          sessionId,
          caseId,
          cases[0].tenant_id,
          userId,
          mode,
          cases[0].retention_mode,
          INITIAL_STAGE,
        ],
      );
    } catch (err) {
      // 세션을 못 만들었으면 차감이 남아서는 안 된다.
      await this.credits
        .refundSession(userId, sessionId, 'session creation failed')
        .catch(() => undefined);
      throw err;
    }

    return {
      session_id: sessionId,
      mode,
      fsm_state: INITIAL_STAGE,
      credits_consumed: cost,
      wallet_balance: balance,
    };
  }

  /**
   * 안전 게이트 발동. 성찰 대화를 중단하고 차감분을 환원한다.
   * API 명세상 422 SAFETY_LIMITED로 이어지는 서버 측 처리다.
   */
  async haltForSafety(
    sessionId: string,
    userId: string,
    riskKind: string,
    riskLevel: 'limit_mode' | 'halt_and_refer',
  ): Promise<{ refunded_balance: number }> {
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
    await this.ephemeral.purge(sessionId);
    const balance = await this.credits.refundSession(userId, sessionId, 'safety halt refund');
    return { refunded_balance: balance };
  }

  /** 세션 종료. 비기억 세션이면 이 시점에 버퍼를 비운다. */
  async end(sessionId: string): Promise<{ ephemeral_purged: boolean }> {
    const { rows } = await this.db.query<{ retention_mode: string }>(
      `UPDATE conversation_sessions
          SET ended_at = now(), end_reason = coalesce(end_reason, 'completed')
        WHERE id = $1 RETURNING retention_mode`,
      [sessionId],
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
    sender: 'user' | 'ethos' | 'system',
    content: string,
  ): Promise<void> {
    const { rows } = await this.db.query<{ retention_mode: string }>(
      'SELECT retention_mode FROM conversation_sessions WHERE id = $1',
      [sessionId],
    );
    if (rows.length === 0) throw new ApiError('NOT_FOUND', '세션을 찾을 수 없습니다.');

    if (rows[0].retention_mode === 'ephemeral') {
      await this.ephemeral.append(sessionId, sender, content);
      return;
    }

    await this.db.query(
      `INSERT INTO messages (session_id, sender, content_enc, seq)
       VALUES ($1, $2, $3,
         (SELECT coalesce(max(seq), 0) + 1 FROM messages WHERE session_id = $1))`,
      [sessionId, sender, Buffer.from(content, 'utf8')],
    );
  }

  async transcript(sessionId: string): Promise<Array<{ sender: string; content: string }>> {
    const { rows } = await this.db.query<{ retention_mode: string }>(
      'SELECT retention_mode FROM conversation_sessions WHERE id = $1',
      [sessionId],
    );
    if (rows.length === 0) throw new ApiError('NOT_FOUND', '세션을 찾을 수 없습니다.');

    if (rows[0].retention_mode === 'ephemeral') {
      return this.ephemeral.read(sessionId);
    }
    const { rows: messages } = await this.db.query<{ sender: string; content_enc: Buffer }>(
      'SELECT sender, content_enc FROM messages WHERE session_id = $1 ORDER BY seq',
      [sessionId],
    );
    return messages.map((m) => ({ sender: m.sender, content: m.content_enc.toString('utf8') }));
  }
}
