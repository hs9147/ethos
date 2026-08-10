/**
 * Bearer 토큰 검증 (Dex).
 *
 * A2A 호출은 **사용자 대리**로 들어온다 — 발급자가 낸 JWT를 그대로 싣고 오며,
 * 우리는 그것이 진짜인지, 우리에게 온 것인지, 아직 유효한지를 확인한다.
 *
 * 로그인 경로(`IdentityProvider.verify`)와 다른 인터페이스로 둔다. 로그인은 **인가 코드**를
 * 토큰으로 바꾸는 일이고 여기는 **이미 받은 토큰**을 검사하는 일이다. 한 메서드로
 * 합치면 호출자가 무엇을 넘기는지 타입으로 구분되지 않는다.
 *
 * **이메일을 돌려주지 않는다.** 대리 경로의 클레임은 `iss`·`sub`·`aud`·`exp`뿐이고
 * `email`은 로그인 시점에만 온다(생태계 §4.3). 반환 타입에 이메일이 없으면 없는 것을
 * 쓰려다 런타임에 발견하는 일이 생기지 않는다.
 *
 * 외부 라이브러리를 쓰지 않는다. 필요한 것은 JWKS 조회와 RS256 서명 검증뿐이고
 * 둘 다 Node 내장으로 된다 — 인증 코드에 의존성을 하나 늘리는 대가가 더 크다.
 */
import { createPublicKey, verify as verifySignature, type KeyObject } from 'node:crypto';
import { ApiError } from '../common/errors.js';

/** 대리 경로가 알 수 있는 전부. 이메일이 없는 것이 이 타입의 요점이다. */
export interface VerifiedSubject {
  /** 발급자(`iss`). `identity_links.provider`에 그대로 들어간다. */
  provider: string;
  /** 발급자 내부의 안정적 식별자(`sub`). */
  subject: string;
}

export interface BearerVerifier {
  verifyBearer(token: string): Promise<VerifiedSubject>;
}

/**
 * 허용 알고리즘은 RS256 하나다.
 *
 * `none`을 막는 것만으로는 부족하다 — HS256을 허용하면 공격자가 **공개키를 HMAC 비밀로
 * 써서** 서명을 위조할 수 있다(알고리즘 혼동). 목록으로 두지 않고 하나로 고정한다.
 */
const ALLOWED_ALG = 'RS256';

/** 시계 오차 허용. 이보다 크게 두면 만료된 토큰이 그만큼 더 산다. */
const CLOCK_SKEW_SEC = 60;

/** 키 교체 대응. 모르는 `kid`가 오면 다시 받되, 이 간격보다 자주는 받지 않는다. */
const JWKS_REFETCH_MIN_MS = 60_000;

interface Jwk {
  kid?: string;
  kty?: string;
  alg?: string;
  use?: string;
  [key: string]: unknown;
}

export interface OidcConfig {
  issuer: string;
  audience: string;
  /** 테스트 이음매. 주지 않으면 전역 fetch를 쓴다. */
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export class OidcBearerVerifier implements BearerVerifier {
  private keys = new Map<string, KeyObject>();
  private jwksUri: string | null = null;
  private lastFetchedAt = 0;

  constructor(private readonly config: OidcConfig) {}

  async verifyBearer(token: string): Promise<VerifiedSubject> {
    const parts = token.split('.');
    if (parts.length !== 3) throw invalid('토큰 형식이 올바르지 않습니다.');

    const header = decodeSegment<{ alg?: string; kid?: string }>(parts[0]);
    // 알고리즘을 먼저 본다. 서명 검증 전에 걸러야 혼동 공격이 성립하지 않는다.
    if (header.alg !== ALLOWED_ALG) throw invalid('허용되지 않는 서명 알고리즘입니다.');
    if (!header.kid) throw invalid('키 식별자가 없습니다.');

    const key = await this.keyFor(header.kid);
    const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = Buffer.from(parts[2], 'base64url');
    if (!verifySignature('sha256', signed, key, signature)) {
      throw invalid('서명이 일치하지 않습니다.');
    }

    const claims = decodeSegment<{
      iss?: string;
      sub?: string;
      aud?: string | string[];
      exp?: number;
      nbf?: number;
    }>(parts[1]);

    if (claims.iss !== this.config.issuer) throw invalid('발급자가 다릅니다.');

    // aud는 문자열일 수도 배열일 수도 있다. 우리를 가리키지 않는 토큰은 남의 것이다.
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(this.config.audience)) throw invalid('대상이 다릅니다.');

    const now = Math.floor((this.config.now?.() ?? Date.now()) / 1000);
    if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SEC < now) {
      throw invalid('토큰이 만료되었습니다.');
    }
    if (typeof claims.nbf === 'number' && claims.nbf - CLOCK_SKEW_SEC > now) {
      throw invalid('아직 사용할 수 없는 토큰입니다.');
    }
    if (!claims.sub) throw invalid('주체가 없습니다.');

    return { provider: claims.iss, subject: claims.sub };
  }

  /**
   * `kid`에 해당하는 공개키.
   *
   * 캐시에 없으면 한 번 다시 받는다 — 발급자가 키를 교체하면 새 `kid`가 오기 때문이다.
   * 다만 모르는 `kid`마다 받아 오면 **아무 토큰이나 던져 JWKS 조회를 유발**할 수 있으므로
   * 최소 간격을 둔다.
   */
  private async keyFor(kid: string): Promise<KeyObject> {
    const cached = this.keys.get(kid);
    if (cached) return cached;

    const now = this.config.now?.() ?? Date.now();
    if (this.keys.size > 0 && now - this.lastFetchedAt < JWKS_REFETCH_MIN_MS) {
      throw invalid('알 수 없는 서명 키입니다.');
    }

    await this.refreshKeys();
    const key = this.keys.get(kid);
    if (!key) throw invalid('알 수 없는 서명 키입니다.');
    return key;
  }

  private async refreshKeys(): Promise<void> {
    const doFetch = this.config.fetchImpl ?? fetch;
    if (!this.jwksUri) {
      const discovery = await doFetch(
        `${this.config.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`,
      );
      if (!discovery.ok) throw unavailable('발급자 설정을 읽지 못했습니다.');
      const document = (await discovery.json()) as { jwks_uri?: string };
      if (!document.jwks_uri) throw unavailable('발급자 설정에 jwks_uri가 없습니다.');
      this.jwksUri = document.jwks_uri;
    }

    const response = await doFetch(this.jwksUri);
    if (!response.ok) throw unavailable('서명 키를 읽지 못했습니다.');
    const { keys } = (await response.json()) as { keys?: Jwk[] };

    this.lastFetchedAt = this.config.now?.() ?? Date.now();
    this.keys = new Map();
    for (const jwk of keys ?? []) {
      // 서명용 RSA 키만 받는다. 암호화용 키로 서명을 검증하려 들 이유가 없다.
      if (!jwk.kid || jwk.kty !== 'RSA' || (jwk.use && jwk.use !== 'sig')) continue;
      try {
        this.keys.set(jwk.kid, createPublicKey({ key: jwk as never, format: 'jwk' }));
      } catch {
        // 못 읽는 키 하나가 나머지를 막지 않는다.
      }
    }
  }
}

function decodeSegment<T>(segment: string): T {
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as T;
  } catch {
    throw invalid('토큰을 읽을 수 없습니다.');
  }
}

/**
 * 실패 사유를 나누지 않는다. "서명이 틀렸다"와 "대상이 다르다"를 구분해 주면
 * 어느 쪽을 고쳐야 하는지 알려 주는 셈이 된다. 로그에는 남기고 응답은 하나다.
 */
function invalid(reason: string): ApiError {
  return new ApiError('UNAUTHENTICATED', '인증에 실패했습니다.', { reason });
}

/** 발급자에 닿지 못한 것은 요청자의 잘못이 아니다. 인증 실패와 섞지 않는다. */
function unavailable(message: string): ApiError {
  return new ApiError('UPSTREAM_UNAVAILABLE', message);
}
