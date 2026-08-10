/**
 * Bearer 토큰 검증.
 *
 * 여기서 확인할 것은 "맞는 토큰이 통과한다"가 아니라 **틀린 토큰이 통과하지 못한다**다.
 * 통과 경로 하나에 거절 경로가 여덟이며, 실제 사고는 전부 거절 쪽에서 난다.
 */
import { createSign, generateKeyPairSync, createHmac, type KeyObject } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { OidcBearerVerifier } from '../src/auth/oidc.verifier.js';
import { OidcIdentityProvider } from '../src/auth/oidc.provider.js';
import { AuthService } from '../src/auth/auth.service.js';
import { DevIdentityProvider } from '../src/auth/identity-provider.js';
import { closeAll, core, crypto as fieldCrypto } from './helpers.js';

const ISSUER = 'https://dex.example.com';
const AUDIENCE = 'ethos';
const KID = 'key-1';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function sign(
  claims: Record<string, unknown>,
  opts: { key?: KeyObject; header?: Record<string, unknown> } = {},
): string {
  const header = { alg: 'RS256', kid: KID, ...opts.header };
  const body = `${b64(header)}.${b64(claims)}`;
  const signer = createSign('sha256');
  signer.update(body);
  return `${body}.${signer.sign(opts.key ?? privateKey).toString('base64url')}`;
}

const valid = (overrides: Record<string, unknown> = {}) => ({
  iss: ISSUER,
  sub: 'dex-user-1',
  aud: AUDIENCE,
  exp: Math.floor(Date.now() / 1000) + 300,
  ...overrides,
});

/** JWKS를 서빙하는 가짜 발급자. 조회 횟수를 세어 캐시 동작까지 본다. */
function issuer(keys: Array<{ kid: string; key: KeyObject; use?: string }> = [
  { kid: KID, key: publicKey },
]) {
  let discoveryCalls = 0;
  let jwksCalls = 0;
  const fetchImpl = (async (url: string | URL) => {
    const target = url.toString();
    if (target.endsWith('/.well-known/openid-configuration')) {
      discoveryCalls += 1;
      return { ok: true, json: async () => ({ jwks_uri: `${ISSUER}/keys` }) };
    }
    if (target === `${ISSUER}/keys`) {
      jwksCalls += 1;
      return {
        ok: true,
        json: async () => ({
          keys: keys.map((k) => ({
            ...(k.key.export({ format: 'jwk' }) as Record<string, unknown>),
            kid: k.kid,
            use: k.use ?? 'sig',
          })),
        }),
      };
    }
    return { ok: false, json: async () => ({}) };
  }) as unknown as typeof fetch;

  return { fetchImpl, calls: () => ({ discoveryCalls, jwksCalls }) };
}

const verifierFor = (dex = issuer(), now?: () => number) =>
  new OidcBearerVerifier({ issuer: ISSUER, audience: AUDIENCE, fetchImpl: dex.fetchImpl, now });

afterAll(closeAll);

describe('통과', () => {
  it('발급자가 서명한 유효한 토큰은 주체를 돌려준다', async () => {
    const subject = await verifierFor().verifyBearer(sign(valid()));

    expect(subject).toEqual({ provider: ISSUER, subject: 'dex-user-1' });
  });

  /** 이메일은 로그인 시점에만 온다. 대리 경로가 알 수 있는 것은 iss·sub뿐이다. */
  it('이메일을 돌려주지 않는다', async () => {
    const subject = await verifierFor().verifyBearer(
      sign(valid({ email: 'someone@example.com' })),
    );

    expect(subject).not.toHaveProperty('email');
  });

  it('키를 한 번만 받아 재사용한다', async () => {
    const dex = issuer();
    const verifier = verifierFor(dex);

    await verifier.verifyBearer(sign(valid()));
    await verifier.verifyBearer(sign(valid({ sub: 'dex-user-2' })));

    expect(dex.calls().jwksCalls).toBe(1);
  });
});

describe('서명', () => {
  /**
   * `alg: none`만 막는 것으로는 부족하다. HS256을 허용하면 **공개키를 HMAC 비밀로 써서**
   * 서명을 위조할 수 있다 — 공개키는 이름 그대로 공개되어 있다.
   */
  it('알고리즘 혼동(HS256)을 거부한다', async () => {
    const header = { alg: 'HS256', kid: KID };
    const body = `${b64(header)}.${b64(valid())}`;
    const pem = publicKey.export({ type: 'spki', format: 'pem' }) as string;
    const forged = `${body}.${createHmac('sha256', pem).update(body).digest('base64url')}`;

    await expect(verifierFor().verifyBearer(forged)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('alg: none을 거부한다', async () => {
    const token = `${b64({ alg: 'none', kid: KID })}.${b64(valid())}.`;

    await expect(verifierFor().verifyBearer(token)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('다른 키로 서명한 토큰을 거부한다', async () => {
    const token = sign(valid(), { key: other.privateKey });

    await expect(verifierFor().verifyBearer(token)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('본문이 바뀐 토큰을 거부한다', async () => {
    const token = sign(valid());
    const [header, , signature] = token.split('.');
    const tampered = `${header}.${b64(valid({ sub: 'someone-else' }))}.${signature}`;

    await expect(verifierFor().verifyBearer(tampered)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });
});

describe('클레임', () => {
  it('만료된 토큰을 거부한다', async () => {
    const token = sign(valid({ exp: Math.floor(Date.now() / 1000) - 3600 }));

    await expect(verifierFor().verifyBearer(token)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  /** 남에게 발급된 토큰으로 우리 문을 열 수 없어야 한다. */
  it('대상이 다른 토큰을 거부한다', async () => {
    const token = sign(valid({ aud: 'mentor' }));

    await expect(verifierFor().verifyBearer(token)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('발급자가 다른 토큰을 거부한다', async () => {
    const token = sign(valid({ iss: 'https://evil.example.com' }));

    await expect(verifierFor().verifyBearer(token)).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('실패 사유를 응답 문구로 구분해 주지 않는다', async () => {
    const expired = await verifierFor()
      .verifyBearer(sign(valid({ exp: 1 })))
      .catch((err: Error) => err.message);
    const wrongAudience = await verifierFor()
      .verifyBearer(sign(valid({ aud: 'mentor' })))
      .catch((err: Error) => err.message);

    expect(expired).toBe(wrongAudience);
  });
});

describe('키 교체', () => {
  it('모르는 키가 오면 다시 받아 본다', async () => {
    const rotated = issuer([{ kid: 'key-2', key: publicKey }]);
    const verifier = verifierFor(rotated);

    const subject = await verifier.verifyBearer(sign(valid(), { header: { kid: 'key-2' } }));

    expect(subject.subject).toBe('dex-user-1');
  });

  /**
   * 모르는 `kid`마다 받아 오면 아무 토큰이나 던져 JWKS 조회를 유발할 수 있다.
   * 한 번 받은 뒤에는 간격을 두고서야 다시 받는다.
   */
  it('모르는 키마다 조회하지는 않는다', async () => {
    const dex = issuer();
    const verifier = verifierFor(dex);
    await verifier.verifyBearer(sign(valid()));

    for (const kid of ['x1', 'x2', 'x3']) {
      await verifier.verifyBearer(sign(valid(), { header: { kid } })).catch(() => undefined);
    }

    expect(dex.calls().jwksCalls).toBe(1);
  });
});

describe('사용자로 풀기', () => {
  const auth = new AuthService(core, fieldCrypto);
  const dev = new DevIdentityProvider();

  it('연결된 신원이면 사용자와 개인 테넌트를 돌려준다', async () => {
    const email = `oidc-${Date.now()}@example.com`;
    const userId = await auth.provision(ISSUER, 'dex-linked', email);

    const resolved = await auth.resolveBearer(verifierFor(), sign(valid({ sub: 'dex-linked' })));

    expect(resolved.userId).toBe(userId);
    expect(resolved.tenantId).toBeTruthy();
  });

  /**
   * 처음 보는 신원이 대리 호출로 들어왔다면 그건 가입이 아니라 **가입한 적 없는 사람의
   * 결정 세션을 열려는 것**이다. 계정이 조용히 생기면 크레딧도 기억도 없는 껍데기가 남는다.
   */
  it('처음 보는 신원으로는 계정이 생기지 않는다', async () => {
    const subject = `dex-unknown-${Date.now()}`;

    await expect(
      auth.resolveBearer(verifierFor(), sign(valid({ sub: subject }))),
    ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });

    const { rows } = await core.query('SELECT 1 FROM identity_links WHERE subject = $1', [subject]);
    expect(rows).toHaveLength(0);
  });

  it('대리 호출은 세션을 만들지 않는다', async () => {
    const email = `oidc-nosession-${Date.now()}@example.com`;
    const userId = await auth.provision(ISSUER, 'dex-nosession', email);
    await auth.login(dev, email);
    const before = await sessionCount(userId);

    await auth.resolveBearer(verifierFor(), sign(valid({ sub: 'dex-nosession' })));

    expect(await sessionCount(userId)).toBe(before);
  });

  async function sessionCount(userId: string): Promise<string> {
    const { rows } = await core.query<{ count: string }>(
      'SELECT count(*) FROM auth_sessions WHERE user_id = $1',
      [userId],
    );
    return rows[0].count;
  }
});

/**
 * 로그인 어댑터 (E-5).
 *
 * 대리 호출 검증과 다른 일을 한다 — 그쪽은 이미 받은 토큰을 검사하고 여기는
 * **인가 코드를 토큰으로 바꾼다.** 바꿔 받은 `id_token`은 같은 검증기를 그대로 탄다.
 */
describe('Dex 로그인 어댑터', () => {
  const CLIENT_ID = 'ethos-web';

  /** 토큰 엔드포인트까지 서빙하는 가짜 발급자. */
  function dex(idToken: string | null, opts: { tokenOk?: boolean } = {}) {
    const requests: Array<Record<string, string>> = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const target = url.toString();
      if (target.endsWith('/.well-known/openid-configuration')) {
        return {
          ok: true,
          json: async () => ({ jwks_uri: `${ISSUER}/keys`, token_endpoint: `${ISSUER}/token` }),
        };
      }
      if (target === `${ISSUER}/keys`) {
        return {
          ok: true,
          json: async () => ({
            keys: [
              {
                ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
                kid: KID,
                use: 'sig',
              },
            ],
          }),
        };
      }
      if (target === `${ISSUER}/token`) {
        requests.push(Object.fromEntries(new URLSearchParams(String(init?.body))));
        if (opts.tokenOk === false) return { ok: false, json: async () => ({}) };
        return { ok: true, json: async () => (idToken ? { id_token: idToken } : {}) };
      }
      return { ok: false, json: async () => ({}) };
    }) as unknown as typeof fetch;

    return { fetchImpl, requests };
  }

  const providerFor = (server: ReturnType<typeof dex>) =>
    new OidcIdentityProvider({
      issuer: ISSUER,
      clientId: CLIENT_ID,
      clientSecret: 'secret',
      redirectUri: 'https://ethos.internal/callback',
      fetchImpl: server.fetchImpl,
    });

  const idToken = (overrides: Record<string, unknown> = {}) =>
    sign(valid({ aud: CLIENT_ID, email: 'someone@example.com', ...overrides }));

  it('인가 코드를 신원으로 바꾼다', async () => {
    const server = dex(idToken());

    const identity = await providerFor(server).verify('auth-code-1');

    expect(identity).toEqual({
      provider: ISSUER,
      subject: 'dex-user-1',
      email: 'someone@example.com',
    });
    expect(server.requests[0]).toMatchObject({
      grant_type: 'authorization_code',
      code: 'auth-code-1',
      client_id: CLIENT_ID,
    });
  });

  /**
   * `id_token`의 대상은 **우리 클라이언트 등록**이고 대리 호출의 대상은 서비스다.
   * 같은 값으로 검사하면 남의 클라이언트에게 발급된 토큰이 통과한다.
   */
  it('다른 클라이언트에게 발급된 id_token을 거부한다', async () => {
    const server = dex(sign(valid({ aud: 'someone-elses-client', email: 'x@example.com' })));

    await expect(providerFor(server).verify('auth-code-1')).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('서명이 맞지 않는 id_token을 거부한다', async () => {
    const server = dex(sign(valid({ aud: CLIENT_ID, email: 'x@example.com' }), { key: other.privateKey }));

    await expect(providerFor(server).verify('auth-code-1')).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('코드 교환이 거절되면 실패한다', async () => {
    const server = dex(idToken(), { tokenOk: false });

    await expect(providerFor(server).verify('used-code')).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  /** 계정 준비와 회고 리마인드가 이메일을 쓴다. 없으면 로그인을 진행할 수 없다. */
  it('이메일이 없는 id_token으로는 로그인할 수 없다', async () => {
    const server = dex(sign(valid({ aud: CLIENT_ID })));

    await expect(providerFor(server).verify('auth-code-1')).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });
});
