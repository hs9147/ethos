/**
 * 속도 제한 카운터 저장소.
 *
 * 고정 창(fixed window) 방식이다. 창 경계에서 최대 2배까지 몰릴 수 있지만,
 * 우리가 막으려는 것은 정밀한 유량 제어가 아니라 자동화된 남용이므로 충분하다.
 * 슬라이딩 로그는 키마다 타임스탬프 배열을 들고 있어야 해서 비용이 크다.
 *
 * 인메모리 구현은 프로세스마다 카운터가 따로 논다 — 인스턴스가 N개면 실효 한도가
 * N배가 된다. 그래서 운영에서는 Redis 구현을 쓴다.
 */
import type Redis from 'ioredis';

export interface RateLimitHit {
  allowed: boolean;
  remaining: number;
  /** 창이 리셋되기까지 남은 초. 429 응답의 Retry-After에 쓴다. */
  resetInSec: number;
}

export const RateLimitStoreToken = Symbol('RateLimitStore');

export interface RateLimitStore {
  hit(key: string, limit: number, windowSec: number, now?: number): Promise<RateLimitHit>;
}

export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly windows = new Map<string, { count: number; expiresAt: number }>();

  async hit(key: string, limit: number, windowSec: number, now = Date.now()): Promise<RateLimitHit> {
    const existing = this.windows.get(key);

    if (!existing || existing.expiresAt <= now) {
      const expiresAt = now + windowSec * 1000;
      this.windows.set(key, { count: 1, expiresAt });
      return { allowed: true, remaining: limit - 1, resetInSec: windowSec };
    }

    existing.count += 1;
    const resetInSec = Math.max(1, Math.ceil((existing.expiresAt - now) / 1000));
    return {
      allowed: existing.count <= limit,
      remaining: Math.max(0, limit - existing.count),
      resetInSec,
    };
  }

  /** 만료된 창을 걷어낸다. 두지 않으면 키가 무한히 쌓인다. */
  sweep(now = Date.now()): number {
    let removed = 0;
    for (const [key, window] of this.windows) {
      if (window.expiresAt <= now) {
        this.windows.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  get size(): number {
    return this.windows.size;
  }
}

/**
 * Redis 고정 창 카운터.
 *
 * `INCR`로 세고 첫 증가일 때만 `EXPIRE`를 건다. 두 명령을 파이프라인으로 한 번에 보내
 * 왕복을 줄이되, **원자성에 기대지 않는다** — 창의 첫 요청 둘이 겹쳐 EXPIRE가 두 번
 * 걸려도 결과는 같기 때문이다.
 *
 * TTL이 사라진 키(EXPIRE 직전에 프로세스가 죽은 경우)는 영원히 남을 수 있으므로,
 * `ttl < 0`이면 다시 건다.
 */
export class RedisRateLimitStore implements RateLimitStore {
  constructor(
    private readonly redis: Redis,
    private readonly prefix = 'rl:',
  ) {}

  async hit(key: string, limit: number, windowSec: number): Promise<RateLimitHit> {
    const redisKey = `${this.prefix}${key}`;
    const replies = await this.redis.multi().incr(redisKey).ttl(redisKey).exec();
    // exec()는 트랜잭션이 취소되면 null을 준다. 그 경우 이번 요청은 세지 않았으므로
    // 막지 않는다 — 속도 제한 저장소의 장애가 서비스 거부로 번지면 안 된다.
    if (!replies) return { allowed: true, remaining: limit - 1, resetInSec: windowSec };

    const count = Number(replies[0]?.[1] ?? 0);
    let ttl = Number(replies[1]?.[1] ?? -1);

    if (ttl < 0) {
      await this.redis.expire(redisKey, windowSec);
      ttl = windowSec;
    }

    return {
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      resetInSec: Math.max(1, ttl),
    };
  }
}
