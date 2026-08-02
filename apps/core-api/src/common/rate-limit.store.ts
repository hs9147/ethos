/**
 * 속도 제한 카운터 저장소.
 *
 * 고정 창(fixed window) 방식이다. 창 경계에서 최대 2배까지 몰릴 수 있지만,
 * 우리가 막으려는 것은 정밀한 유량 제어가 아니라 자동화된 남용이므로 충분하다.
 * 슬라이딩 로그는 키마다 타임스탬프 배열을 들고 있어야 해서 비용이 크다.
 *
 * 인메모리 구현은 프로세스마다 카운터가 따로 논다 — 인스턴스가 N개면 실효 한도가
 * N배가 된다. 운영에서는 Redis 구현으로 교체해야 하며, 비기억 버퍼와 같은 제약이다.
 */

export interface RateLimitHit {
  allowed: boolean;
  remaining: number;
  /** 창이 리셋되기까지 남은 초. 429 응답의 Retry-After에 쓴다. */
  resetInSec: number;
}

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
