/**
 * Identity Platform 로그인 어댑터 (`B5`).
 *
 * `identity-provider.ts`의 이음매에 끼운다 — ADR-0007이 열어 둔 자리다.
 *
 * **종전(2026-08-20 이전)에는 Dex를 전제해 인가 코드(`authorization_code`)를
 * `token_endpoint`에서 ID 토큰으로 교환했다.** `B5`가 Identity Platform으로 확정된
 * 뒤 실측하니(`chofam/docs/work-orders.md` §74) **그 발급자에는 `token_endpoint`가
 * 없다** — `securetoken.google.com/<project>`의 디스커버리 문서가 내는
 * `response_types_supported`는 `id_token` 하나뿐이고, 인가 코드 흐름 자체가 없다.
 *
 * **Identity Platform은 로그인을 서버가 아니라 클라이언트가 한다.** 브라우저의
 * Firebase Auth SDK(`signInWithEmailAndPassword` 등)가 직접 로그인해 ID 토큰을
 * 받고, 여기 넘기는 것은 **그 ID 토큰 자체**다 — 더는 "인가 코드"가 아니다.
 * chofam 관리자 로그인(`functions/src/services/adminAuth.js`)이 이미 이 패턴이다.
 *
 * **그래서 여기서 하는 일이 준다.** 인가 코드 교환(`exchange`)이 없어지고, 받은
 * 토큰을 검증하는 일만 남는다 — 대리 호출 검증(`oidc.verifier.ts`)과 **같은 검증**이다.
 * 다른 것은 이메일 클레임을 더 본다는 것뿐이다: 대리 경로는 이메일이 없어도 되지만
 * (`VerifiedSubject`에 없다), 로그인은 계정 준비·회고 리마인드가 이메일을 쓰므로
 * 발급자가 주지 않으면 진행할 수 없다.
 *
 * **`clientSecret`·`redirectUri`가 없다.** 서버가 코드를 교환하지 않으므로 둘 다
 * 쓰이지 않는다 — `clientSecret`은 애초에 클라이언트에도 서버에도 있을 이유가
 * 없어진다(공개 클라이언트). 프런트엔드의 리다이렉트 설정은 이 파일이 아니라
 * Firebase 콘솔의 승인 도메인이 맡는다.
 */
import { OidcBearerVerifier } from './oidc.verifier.js';
import { ApiError } from '../common/errors.js';
import type { IdentityProvider, VerifiedIdentity } from './identity-provider.js';

export interface OidcProviderConfig {
  issuer: string;
  /** ID 토큰의 `aud`. Identity Platform에서는 프로젝트 ID다. */
  clientId: string;
  /** 테스트 이음매. 주지 않으면 전역 fetch를 쓴다. */
  fetchImpl?: typeof fetch;
}

export class OidcIdentityProvider implements IdentityProvider {
  readonly name: string;
  private readonly verifier: OidcBearerVerifier;

  constructor(config: OidcProviderConfig) {
    // 공급자 이름이 곧 `identity_links.provider`이고 그 값이 `iss`다.
    this.name = config.issuer;
    this.verifier = new OidcBearerVerifier({
      issuer: config.issuer,
      audience: config.clientId,
      fetchImpl: config.fetchImpl,
    });
  }

  /**
   * `code`라는 매개변수 이름은 `IdentityProvider` 인터페이스를 그대로 따른 것이고,
   * 실려 오는 값은 이제 인가 코드가 아니라 **클라이언트가 이미 받은 ID 토큰**이다.
   */
  async verify(code: string): Promise<VerifiedIdentity> {
    const { provider, subject } = await this.verifier.verifyBearer(code);

    // 이메일은 **로그인 시점에만** 온다(생태계 §4.3). 계정 준비와 회고 리마인드가
    // 이 값을 쓰므로, 발급자가 주지 않으면 로그인을 진행할 수 없다.
    const email = claimsOf(code).email;
    if (typeof email !== 'string' || email === '') {
      throw new ApiError('UNAUTHENTICATED', '발급자가 이메일을 주지 않았습니다.');
    }

    return { provider, subject, email };
  }
}

/** 서명 검증을 통과한 뒤에만 부른다. 여기서는 클레임을 꺼내기만 한다. */
function claimsOf(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}
