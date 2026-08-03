/**
 * Redis 연결.
 *
 * 인스턴스가 여러 개일 때 프로세스 밖에 있어야 하는 상태가 둘 있다 — 속도 제한 카운터와
 * 비기억 버퍼다. 둘 다 인메모리로 두면 인스턴스가 N개일 때 실효 한도가 N배가 되고,
 * 비기억 세션이 인스턴스마다 갈린다.
 *
 * `REDIS_URL`이 없으면 인메모리 구현을 쓴다. 개발과 테스트에서 Redis를 강제하지 않기
 * 위해서다. **production에서는 없으면 기동을 거부한다** — 조용히 인메모리로 떨어지면
 * 위 두 문제가 눈에 띄지 않은 채로 운영에 올라간다.
 */
import Redis from 'ioredis';

let shared: Redis | null | undefined;

export function redisClient(): Redis | null {
  if (shared !== undefined) return shared;

  const url = process.env.REDIS_URL;
  if (!url) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('REDIS_URL is required in production (인메모리 저장소는 다중 인스턴스에서 무너진다)');
    }
    shared = null;
    return shared;
  }

  shared = new Redis(url, {
    // 붙지 않으면 조용히 재시도만 하는 것보다 빨리 드러나는 편이 낫다.
    maxRetriesPerRequest: 2,
    lazyConnect: false,
  });
  return shared;
}

/** 테스트가 연결을 갈아 끼울 때 쓴다. */
export function resetRedisClient(): void {
  shared = undefined;
}

export async function closeRedis(): Promise<void> {
  if (shared) await shared.quit();
  shared = undefined;
}
