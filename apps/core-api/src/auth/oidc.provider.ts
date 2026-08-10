/**
 * Dex 로그인 어댑터 (E-5).
 *
 * `identity-provider.ts`의 이음매에 끼운다 — ADR-0007이 열어 둔 자리다.
 *
 * **자체 사용자 테이블을 없애는 것이 아니다.** 발급자는 신원만 확인하고 계정은 각
 * 제품이 갖는다. `identity_links(provider, subject)`가 이미 `(iss, sub)`이므로
 * 스키마 변경 없이 이 어댑터만 끼우면 된다. **그래야 발급자를 바꿔도 `user_id`가
 * 그대로다** — 사용자가 0일 때가 가장 싸다.
 *
 * 대리 호출 검증(`oidc.verifier.ts`)과 다른 일을 한다. 그쪽은 **이미 받은 토큰**을
 * 검사하고 여기는 **인가 코드**를 토큰으로 바꾼다. 바꿔 받은 `id_token`을 검증할 때는
 * 그쪽을 그대로 쓴다 — 검증 규칙을 두 벌 두면 한쪽만 고쳐지는 날이 온다.
 *
 * **`aud`가 다르다.** 대리 호출의 대상은 우리 서비스(`ethos`)이고, `id_token`의 대상은
 * **우리 클라이언트 등록(`client_id`)**이다. 같은 값으로 검사하면 남의 클라이언트에게
 * 발급된 토큰이 통과한다.
 */
import { OidcBearerVerifier } from './oidc.verifier.js';
import { ApiError } from '../common/errors.js';
import type { IdentityProvider, VerifiedIdentity } from './identity-provider.js';

export interface OidcProviderConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** 테스트 이음매. 주지 않으면 전역 fetch를 쓴다. */
  fetchImpl?: typeof fetch;
}

export class OidcIdentityProvider implements IdentityProvider {
  readonly name: string;
  private readonly verifier: OidcBearerVerifier;
  private tokenEndpoint: string | null = null;

  constructor(private readonly config: OidcProviderConfig) {
    // 공급자 이름이 곧 `identity_links.provider`이고 그 값이 `iss`다.
    this.name = config.issuer;
    this.verifier = new OidcBearerVerifier({
      issuer: config.issuer,
      audience: config.clientId,
      fetchImpl: config.fetchImpl,
    });
  }

  async verify(code: string): Promise<VerifiedIdentity> {
    const idToken = await this.exchange(code);
    const { provider, subject } = await this.verifier.verifyBearer(idToken);

    // 이메일은 **로그인 시점에만** 온다(생태계 §4.3). 계정 준비와 회고 리마인드가
    // 이 값을 쓰므로, 발급자가 주지 않으면 로그인을 진행할 수 없다.
    const email = claimsOf(idToken).email;
    if (typeof email !== 'string' || email === '') {
      throw new ApiError('UNAUTHENTICATED', '발급자가 이메일을 주지 않았습니다.');
    }

    return { provider, subject, email };
  }

  private async exchange(code: string): Promise<string> {
    const doFetch = this.config.fetchImpl ?? fetch;

    if (!this.tokenEndpoint) {
      const discovery = await doFetch(
        `${this.config.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`,
      );
      if (!discovery.ok) throw new ApiError('UPSTREAM_UNAVAILABLE', '발급자 설정을 읽지 못했습니다.');
      const document = (await discovery.json()) as { token_endpoint?: string };
      if (!document.token_endpoint) {
        throw new ApiError('UPSTREAM_UNAVAILABLE', '발급자 설정에 token_endpoint가 없습니다.');
      }
      this.tokenEndpoint = document.token_endpoint;
    }

    const response = await doFetch(this.tokenEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.config.redirectUri,
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
      }).toString(),
    });

    // 코드가 틀렸거나 이미 쓰인 경우다. 사유를 구분해 주지 않는다.
    if (!response.ok) throw new ApiError('UNAUTHENTICATED', '신원 확인에 실패했습니다.');

    const token = (await response.json()) as { id_token?: string };
    // `access_token`이 아니라 `id_token`을 본다 — 누구인지를 말하는 것은 이쪽이다.
    if (!token.id_token) throw new ApiError('UNAUTHENTICATED', '신원 확인에 실패했습니다.');
    return token.id_token;
  }
}

/** 서명 검증을 통과한 뒤에만 부른다. 여기서는 클레임을 꺼내기만 한다. */
function claimsOf(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}
