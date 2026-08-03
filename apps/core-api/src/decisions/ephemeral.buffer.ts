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
import type Redis from 'ioredis';

export interface BufferedMessage {
  sender: string;
  content: string;
}

/**
 * 비기억 버퍼 경계.
 *
 * 인스턴스가 여러 개면 인메모리 Map으로는 세션이 갈린다 — 1번 인스턴스에 쌓인 대화를
 * 2번 인스턴스가 못 읽는다. 운영에서는 Redis 구현을 쓴다.
 */
export interface EphemeralStore {
  append(sessionId: string, sender: string, content: string): Promise<void>;
  read(sessionId: string): Promise<BufferedMessage[]>;
  purge(sessionId: string): Promise<void>;
}

export const EphemeralStoreToken = Symbol('EphemeralStore');

/** 기본 TTL 24시간. 세션 종료 호출이 유실돼도 하루 안에 사라진다. */
export const EPHEMERAL_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class EphemeralBuffer implements EphemeralStore {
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

/**
 * Redis 비기억 버퍼.
 *
 * 리스트 하나에 메시지를 밀어 넣고 매번 TTL을 다시 건다. **영속화가 켜진 인스턴스를
 * 쓰면 안 된다** — 비기억 모드의 약속은 원문이 디스크에 남지 않는 것이고, RDB/AOF가
 * 켜져 있으면 그 약속이 깨진다 (ADR-0006). 배포 시 `save ''`와 `appendonly no`를 확인한다.
 */
export class RedisEphemeralBuffer implements EphemeralStore {
  constructor(
    private readonly redis: Redis,
    private readonly ttlMs = EPHEMERAL_TTL_MS,
    private readonly prefix = 'eph:',
  ) {}

  async append(sessionId: string, sender: string, content: string): Promise<void> {
    const key = this.key(sessionId);
    // TTL은 마지막 메시지 기준으로 미뤄진다. 대화가 이어지는 동안 사라지면 안 된다.
    await this.redis
      .multi()
      .rpush(key, JSON.stringify({ sender, content }))
      .pexpire(key, this.ttlMs)
      .exec();
  }

  async read(sessionId: string): Promise<BufferedMessage[]> {
    const raw = await this.redis.lrange(this.key(sessionId), 0, -1);
    return raw.map((item) => JSON.parse(item) as BufferedMessage);
  }

  async purge(sessionId: string): Promise<void> {
    await this.redis.del(this.key(sessionId));
  }

  private key(sessionId: string): string {
    return `${this.prefix}${sessionId}`;
  }
}
