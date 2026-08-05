/**
 * 인증 검증. 세션 발급·해소·재인증 게이트와 가입 시 계정 준비를 확인한다.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { AuthService, REAUTH_WINDOW_MS } from '../src/auth/auth.service.js';
import { DevIdentityProvider } from '../src/auth/identity-provider.js';
import { closeAll, core, crypto } from './helpers.js';

const auth = new AuthService(core, crypto);
const provider = new DevIdentityProvider();
const email = () => `u-${randomUUID()}@example.com`;

afterAll(closeAll);

describe('로그인과 계정 준비', () => {
  it('첫 로그인에 계정·개인 테넌트·동의·커뮤니티 매핑이 함께 생긴다', async () => {
    const { context } = await auth.login(provider, email());

    expect(context.userId).toBeTruthy();
    expect(context.tenantId).toBeTruthy();
    expect(context.communityMemberId).toBeTruthy();

    const { rows: consents } = await core.query(
      `SELECT 1 FROM consents WHERE user_id = $1 AND purpose = 'service' AND revoked_at IS NULL`,
      [context.userId],
    );
    expect(consents).toHaveLength(1);

    const { rows: tenants } = await core.query<{ kind: string }>(
      `SELECT kind::text FROM tenants WHERE id = $1`,
      [context.tenantId],
    );
    expect(tenants[0].kind).toBe('personal');
  });

  it('같은 신원으로 다시 로그인해도 계정은 하나다', async () => {
    const address = email();
    const first = await auth.login(provider, address);
    const second = await auth.login(provider, address);

    expect(second.context.userId).toBe(first.context.userId);
    expect(second.context.tenantId).toBe(first.context.tenantId);
    expect(second.token).not.toBe(first.token);

    const { rows } = await core.query('SELECT 1 FROM tenant_members WHERE user_id = $1', [
      first.context.userId,
    ]);
    expect(rows).toHaveLength(1);
  });

  it('커뮤니티 식별자는 user_id와 다른 값이다 (ADR-0003)', async () => {
    const { context } = await auth.login(provider, email());
    expect(context.communityMemberId).not.toBe(context.userId);
  });

  it('로그인은 감사 로그를 남긴다', async () => {
    const { context } = await auth.login(provider, email());
    const { rows } = await core.query(
      `SELECT 1 FROM audit_events WHERE actor_id = $1 AND action = 'login'`,
      [context.userId],
    );
    expect(rows).toHaveLength(1);
  });
});

describe('세션', () => {
  it('토큰으로 컨텍스트를 되찾는다', async () => {
    const { token, context } = await auth.login(provider, email());

    const resolved = await auth.resolve(token);

    expect(resolved.userId).toBe(context.userId);
    expect(resolved.sessionId).toBe(context.sessionId);
  });

  it('토큰 원문은 저장되지 않는다', async () => {
    const { token, context } = await auth.login(provider, email());

    const { rows } = await core.query<{ token_hash: string }>(
      'SELECT token_hash FROM auth_sessions WHERE id = $1',
      [context.sessionId],
    );
    expect(rows[0].token_hash).not.toBe(token);
    expect(rows[0].token_hash).toHaveLength(64);
  });

  it('로그아웃한 세션은 통하지 않는다', async () => {
    const { token } = await auth.login(provider, email());
    await auth.logout(token);

    await expect(auth.resolve(token)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('만료된 세션은 통하지 않는다', async () => {
    const { token, context } = await auth.login(provider, email());
    await core.query(`UPDATE auth_sessions SET expires_at = now() - interval '1 hour' WHERE id = $1`, [
      context.sessionId,
    ]);

    await expect(auth.resolve(token)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('알 수 없는 토큰은 거절한다', async () => {
    await expect(auth.resolve('not-a-real-token')).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });
});

describe('재인증 게이트', () => {
  it('방금 로그인한 세션은 민감 작업을 통과한다', async () => {
    const { context } = await auth.login(provider, email());
    expect(() => auth.assertFreshAuth(context)).not.toThrow();
  });

  it('재인증 창이 지나면 REAUTH_REQUIRED', async () => {
    const { context } = await auth.login(provider, email());
    const later = new Date(Date.now() + REAUTH_WINDOW_MS + 1000);

    expect(() => auth.assertFreshAuth(context, later)).toThrowError(
      expect.objectContaining({ code: 'REAUTH_REQUIRED' }),
    );
  });

  it('재인증하면 다시 통과한다', async () => {
    const { token, context } = await auth.login(provider, email());
    await core.query('UPDATE auth_sessions SET reauth_at = now() - interval \'1 hour\' WHERE id = $1', [
      context.sessionId,
    ]);
    const stale = await auth.resolve(token);
    expect(() => auth.assertFreshAuth(stale)).toThrow();

    await auth.markReauthenticated(context.sessionId);
    const fresh = await auth.resolve(token);
    expect(() => auth.assertFreshAuth(fresh)).not.toThrow();
  });
});

/**
 * 재인증 경로.
 *
 * 명세는 내보내기·삭제 앞에 `REAUTH_REQUIRED` 벽을 세운다. 이 문이 없으면
 * 세션 수명(14일)과 재인증 창(10분)의 차이만큼 사용자는 자기 데이터를 내보내지도
 * 계정을 지우지도 못한다.
 */
describe('재인증', () => {
  /** 재인증 창을 지난 세션을 만든다. */
  async function stale() {
    const address = email();
    const { token, context } = await auth.login(provider, address);
    await core.query(
      "UPDATE auth_sessions SET reauth_at = now() - interval '1 hour' WHERE id = $1",
      [context.sessionId],
    );
    return { address, token, context: await auth.resolve(token) };
  }

  it('같은 신원으로 재인증하면 민감 작업이 다시 열린다', async () => {
    const { address, token, context } = await stale();
    expect(() => auth.assertFreshAuth(context)).toThrow();

    await auth.reauthenticate(provider, context, address);

    const fresh = await auth.resolve(token);
    expect(() => auth.assertFreshAuth(fresh)).not.toThrow();
  });

  /** 세션을 갈아엎으면 사용자는 하던 일을 잃는다. 올리는 것은 reauth_at 하나다. */
  it('새 세션을 만들지 않는다', async () => {
    const { address, context } = await stale();
    const { rows: before } = await core.query<{ count: string }>(
      'SELECT count(*) FROM auth_sessions WHERE user_id = $1',
      [context.userId],
    );

    await auth.reauthenticate(provider, context, address);

    const { rows: after } = await core.query<{ count: string }>(
      'SELECT count(*) FROM auth_sessions WHERE user_id = $1',
      [context.userId],
    );
    expect(after[0].count).toBe(before[0].count);
  });

  it('남의 자격증명으로는 내 세션이 열리지 않는다', async () => {
    const { context } = await stale();
    const stranger = email();
    await auth.login(provider, stranger);

    await expect(auth.reauthenticate(provider, context, stranger)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    expect(() => auth.assertFreshAuth(context)).toThrow();
  });

  /** 재인증은 있는 신원을 확인하는 것이지 새로 만드는 것이 아니다. */
  it('처음 보는 신원으로는 계정이 생기지 않는다', async () => {
    const { context } = await stale();
    const unknown = email();

    await expect(auth.reauthenticate(provider, context, unknown)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
    const { rows } = await core.query('SELECT 1 FROM identity_links WHERE subject = $1', [
      `dev:${unknown}`,
    ]);
    expect(rows).toHaveLength(0);
  });

  it('로그아웃한 세션은 재인증되지 않는다', async () => {
    const { address, token, context } = await stale();
    await auth.logout(token);

    await expect(auth.reauthenticate(provider, context, address)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });
});

/**
 * 재로그인 시 메일 주소 갱신.
 *
 * 클레임은 로그인 시점에만 온다(생태계 결정 §4.3). 발급자에서 주소를 바꿔도 우리가
 * 갱신하지 않으면 회고 리마인드가 옛 주소로 간다(ADR-0014) — 사용자는 알림이 오지
 * 않는 것만 알 뿐 이유를 알 수 없다.
 */
describe('메일 주소 갱신', () => {
  const subjectOf = (address: string) => `dev:${address}`;

  async function storedEmail(userId: string): Promise<string> {
    const { rows } = await core.query<{ email_enc: Buffer }>(
      'SELECT email_enc FROM users WHERE id = $1',
      [userId],
    );
    return crypto.decrypt(rows[0].email_enc);
  }

  it('같은 신원으로 다른 주소를 들고 오면 갱신된다', async () => {
    const first = email();
    const userId = await auth.provision('dev', subjectOf(first), first);

    const changed = email();
    const again = await auth.provision('dev', subjectOf(first), changed);

    expect(again).toBe(userId);
    expect(await storedEmail(userId)).toBe(changed);
  });

  it('주소가 그대로면 아무것도 바꾸지 않는다', async () => {
    const address = email();
    const userId = await auth.provision('dev', subjectOf(address), address);

    await auth.provision('dev', subjectOf(address), address);

    const { rows } = await core.query<{ count: string }>(
      `SELECT count(*) FROM audit_events WHERE object_id = $1 AND action = 'email_updated'`,
      [userId],
    );
    expect(rows[0].count).toBe('0');
  });

  /**
   * `email_hash`는 UNIQUE다. 덮어쓰면 제약 위반으로 **로그인 자체가 실패한다.**
   * 계정 병합은 로그인 경로가 조용히 처리할 일이 아니므로, 옛 주소를 남긴 채
   * 로그인은 통과시킨다.
   */
  it('다른 계정이 쓰는 주소로는 갱신하지 않고, 로그인은 통과시킨다', async () => {
    const mine = email();
    const theirs = email();
    const userId = await auth.provision('dev', subjectOf(mine), mine);
    await auth.provision('dev', subjectOf(theirs), theirs);

    const again = await auth.provision('dev', subjectOf(mine), theirs);

    expect(again).toBe(userId);
    expect(await storedEmail(userId)).toBe(mine);
  });
});
