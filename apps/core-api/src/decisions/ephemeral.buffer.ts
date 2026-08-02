/**
 * 비기억 세션의 대화 버퍼.
 *
 * ADR-0006: 비기억 모드는 "저장 후 삭제"가 아니라 "애초에 저장하지 않는" 경로다.
 * 원문은 TTL 버퍼에만 존재하고 세션 종료 시 즉시 사라진다.
 *
 * 인터페이스를 분리해 둔 이유: 운영에서는 Redis(영속화 제외 키스페이스)를 쓰고,
 * 테스트·로컬에서는 인메모리 구현을 쓴다. 어느 쪽이든 Core DB에는 닿지 않는다.
 */
import { Injectable } from '@nestjs/common';

export interface BufferedMessage {
  sender: string;
  content: string;
}

/** 기본 TTL 24시간. 세션 종료 호출이 유실돼도 하루 안에 사라진다. */
export const EPHEMERAL_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class EphemeralBuffer {
  private readonly store = new Map<string, { messages: BufferedMessage[]; expiresAt: number }>();

  constructor(private readonly ttlMs = EPHEMERAL_TTL_MS) {}

  async append(sessionId: string, sender: string, content: string): Promise<void> {
    const now = Date.now();
    const entry = this.live(sessionId, now) ?? { messages: [], expiresAt: now + this.ttlMs };
    entry.messages.push({ sender, content });
    entry.expiresAt = now + this.ttlMs;
    this.store.set(sessionId, entry);
  }

  async read(sessionId: string): Promise<BufferedMessage[]> {
    return this.live(sessionId, Date.now())?.messages ?? [];
  }

  async purge(sessionId: string): Promise<void> {
    this.store.delete(sessionId);
  }

  /** TTL이 지난 항목을 걷어낸다. 운영 환경에서는 Redis가 대신한다. */
  sweep(now = Date.now()): number {
    let removed = 0;
    for (const [id, entry] of this.store) {
      if (entry.expiresAt <= now) {
        this.store.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  private live(sessionId: string, now: number) {
    const entry = this.store.get(sessionId);
    if (!entry) return undefined;
    if (entry.expiresAt <= now) {
      this.store.delete(sessionId);
      return undefined;
    }
    return entry;
  }
}
