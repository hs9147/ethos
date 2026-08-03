/**
 * Redis 저장소 검증.
 *
 * 실제 Redis에 붙는다. `REDIS_URL`이 없으면 건너뛴다 — 개발자에게 Redis를 강제하지
 * 않되, CI에서는 항상 돌게 해 둔다.
 *
 * 확인할 성질은 하나로 모인다: **프로세스가 달라도 같은 상태를 본다.** 인메모리
 * 구현이 무너지는 지점이 정확히 여기이므로, 두 개의 저장소 인스턴스를 만들어
 * 서로의 쓰기를 읽는지 본다.
 */
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RedisRateLimitStore } from '../src/common/rate-limit.store.js';
import { RedisEphemeralBuffer } from '../src/decisions/ephemeral.buffer.js';

const url = process.env.REDIS_URL;
const suite = url ? describe : describe.skip;

let redis: Redis;

beforeAll(() => {
  if (url) redis = new Redis(url);
});

afterAll(async () => {
  if (redis) await redis.quit();
});

suite('Redis 속도 제한', () => {
  it('한도까지 허용하고 넘으면 막는다', async () => {
    const store = new RedisRateLimitStore(redis, `t:${randomUUID()}:`);

    const first = await store.hit('user-1', 3, 60);
    await store.hit('user-1', 3, 60);
    const third = await store.hit('user-1', 3, 60);
    const fourth = await store.hit('user-1', 3, 60);

    expect(first.allowed).toBe(true);
    expect(first.remaining).toBe(2);
    expect(third.allowed).toBe(true);
    expect(third.remaining).toBe(0);
    expect(fourth.allowed).toBe(false);
  });

  it('다른 인스턴스가 센 것도 함께 센다', async () => {
    // 인메모리 구현이 무너지는 바로 그 지점이다.
    const prefix = `t:${randomUUID()}:`;
    const instanceA = new RedisRateLimitStore(redis, prefix);
    const instanceB = new RedisRateLimitStore(redis, prefix);

    await instanceA.hit('shared', 2, 60);
    await instanceB.hit('shared', 2, 60);
    const third = await instanceA.hit('shared', 2, 60);

    expect(third.allowed).toBe(false);
  });

  it('키마다 창이 따로 돈다', async () => {
    const store = new RedisRateLimitStore(redis, `t:${randomUUID()}:`);

    await store.hit('a', 1, 60);
    const other = await store.hit('b', 1, 60);

    expect(other.allowed).toBe(true);
  });

  it('창에 TTL이 걸려 있다', async () => {
    // TTL이 없으면 카운터가 영원히 남아 사용자가 영구히 막힌다.
    const prefix = `t:${randomUUID()}:`;
    const store = new RedisRateLimitStore(redis, prefix);

    const hit = await store.hit('ttl', 5, 30);

    expect(hit.resetInSec).toBeGreaterThan(0);
    expect(hit.resetInSec).toBeLessThanOrEqual(30);
    expect(await redis.ttl(`${prefix}ttl`)).toBeGreaterThan(0);
  });

  it('창이 지나면 다시 허용된다', async () => {
    const store = new RedisRateLimitStore(redis, `t:${randomUUID()}:`);

    await store.hit('short', 1, 1);
    const blocked = await store.hit('short', 1, 1);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const afterWindow = await store.hit('short', 1, 1);

    expect(blocked.allowed).toBe(false);
    expect(afterWindow.allowed).toBe(true);
  });
});

suite('Redis 비기억 버퍼', () => {
  it('쌓고 순서대로 읽는다', async () => {
    const buffer = new RedisEphemeralBuffer(redis, 60_000, `t:${randomUUID()}:`);
    const session = randomUUID();

    await buffer.append(session, 'assistant', '무엇을 확인하고 싶으신가요?');
    await buffer.append(session, 'user', '가족에게 말할지 고민입니다');

    expect(await buffer.read(session)).toEqual([
      { sender: 'assistant', content: '무엇을 확인하고 싶으신가요?' },
      { sender: 'user', content: '가족에게 말할지 고민입니다' },
    ]);
  });

  it('다른 인스턴스가 쌓은 것을 읽는다', async () => {
    const prefix = `t:${randomUUID()}:`;
    const instanceA = new RedisEphemeralBuffer(redis, 60_000, prefix);
    const instanceB = new RedisEphemeralBuffer(redis, 60_000, prefix);
    const session = randomUUID();

    await instanceA.append(session, 'user', '1번 인스턴스에서 쓴 말');

    expect(await instanceB.read(session)).toHaveLength(1);
  });

  it('세션을 지우면 즉시 사라진다', async () => {
    const buffer = new RedisEphemeralBuffer(redis, 60_000, `t:${randomUUID()}:`);
    const session = randomUUID();
    await buffer.append(session, 'user', '지워질 내용');

    await buffer.purge(session);

    expect(await buffer.read(session)).toEqual([]);
  });

  it('TTL이 걸려 있고 대화가 이어지면 미뤄진다', async () => {
    // 종료 호출이 유실돼도 하루 안에 사라져야 하고(ADR-0006),
    // 대화 중에 사라지면 안 된다.
    const prefix = `t:${randomUUID()}:`;
    const buffer = new RedisEphemeralBuffer(redis, 5_000, prefix);
    const session = randomUUID();

    await buffer.append(session, 'user', '첫 메시지');
    const firstTtl = await redis.pttl(`${prefix}${session}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await buffer.append(session, 'user', '두 번째 메시지');
    const secondTtl = await redis.pttl(`${prefix}${session}`);

    expect(firstTtl).toBeGreaterThan(0);
    expect(secondTtl).toBeGreaterThan(firstTtl - 300);
  });

  it('TTL이 지나면 사라진다', async () => {
    const buffer = new RedisEphemeralBuffer(redis, 500, `t:${randomUUID()}:`);
    const session = randomUUID();
    await buffer.append(session, 'user', '곧 사라질 내용');

    await new Promise((resolve) => setTimeout(resolve, 800));

    expect(await buffer.read(session)).toEqual([]);
  });

  it('없는 세션은 빈 배열이다', async () => {
    const buffer = new RedisEphemeralBuffer(redis, 60_000, `t:${randomUUID()}:`);
    expect(await buffer.read(randomUUID())).toEqual([]);
  });
});
