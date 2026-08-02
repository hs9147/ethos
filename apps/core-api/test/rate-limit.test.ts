/**
 * 속도 제한 검증.
 *
 * 확인할 성질은 셋이다 — 한도까지는 통과하고, 넘으면 막고, 창이 지나면 풀린다.
 * 그리고 한 사용자의 남용이 다른 사용자를 막지 않아야 한다.
 */
import { describe, expect, it } from 'vitest';
import { InMemoryRateLimitStore } from '../src/common/rate-limit.store.js';
import { LIMITS } from '../src/common/rate-limit.guard.js';

describe('카운터 저장소', () => {
  it('한도까지는 통과시킨다', async () => {
    const store = new InMemoryRateLimitStore();

    for (let i = 0; i < 3; i += 1) {
      const hit = await store.hit('k', 3, 60);
      expect(hit.allowed).toBe(true);
    }
  });

  it('한도를 넘으면 막는다', async () => {
    const store = new InMemoryRateLimitStore();
    for (let i = 0; i < 3; i += 1) await store.hit('k', 3, 60);

    const blocked = await store.hit('k', 3, 60);

    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.resetInSec).toBeGreaterThan(0);
  });

  it('남은 횟수를 알려 준다', async () => {
    const store = new InMemoryRateLimitStore();

    expect((await store.hit('k', 3, 60)).remaining).toBe(2);
    expect((await store.hit('k', 3, 60)).remaining).toBe(1);
    expect((await store.hit('k', 3, 60)).remaining).toBe(0);
  });

  it('창이 지나면 다시 통과한다', async () => {
    const store = new InMemoryRateLimitStore();
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i += 1) await store.hit('k', 3, 60, t0);
    expect((await store.hit('k', 3, 60, t0)).allowed).toBe(false);

    const afterWindow = await store.hit('k', 3, 60, t0 + 61_000);

    expect(afterWindow.allowed).toBe(true);
    expect(afterWindow.remaining).toBe(2);
  });

  it('키가 다르면 서로 영향을 주지 않는다', async () => {
    const store = new InMemoryRateLimitStore();
    for (let i = 0; i < 5; i += 1) await store.hit('user-a', 3, 60);

    const other = await store.hit('user-b', 3, 60);

    expect(other.allowed).toBe(true);
  });

  it('만료된 창은 sweep으로 사라진다', async () => {
    const store = new InMemoryRateLimitStore();
    const t0 = 1_000_000;
    await store.hit('k1', 3, 60, t0);
    await store.hit('k2', 3, 60, t0);
    expect(store.size).toBe(2);

    expect(store.sweep(t0 + 61_000)).toBe(2);
    expect(store.size).toBe(0);
  });

  it('아직 유효한 창은 sweep이 건드리지 않는다', async () => {
    const store = new InMemoryRateLimitStore();
    const t0 = 1_000_000;
    await store.hit('k', 3, 60, t0);

    expect(store.sweep(t0 + 30_000)).toBe(0);
    expect(store.size).toBe(1);
  });
});

describe('기준값', () => {
  it('API 명세의 값과 일치한다', () => {
    expect(LIMITS.answerSubmit).toMatchObject({ limit: 10, windowSec: 60, scope: 'user' });
    expect(LIMITS.communityAnswer).toMatchObject({ limit: 5, windowSec: 86_400, scope: 'user' });
    expect(LIMITS.vote).toMatchObject({ limit: 30, windowSec: 60, scope: 'user' });
    expect(LIMITS.orderCreate).toMatchObject({ limit: 3, windowSec: 60, scope: 'user' });
  });

  it('로그인은 인증 전이므로 IP 기준이다', () => {
    expect(LIMITS.login.scope).toBe('ip');
  });

  it('사람의 정상 사용을 막지 않는다', () => {
    // 깊은 결정은 10~20 질문이다. 분당 10회면 한 세션을 쉬지 않고 진행해도 걸리지 않는다.
    expect(LIMITS.answerSubmit.limit).toBeGreaterThanOrEqual(10);
    // 오늘의 질문은 하루 하나다. 수정 여유를 포함해 5회.
    expect(LIMITS.communityAnswer.limit).toBeGreaterThan(1);
  });
});
