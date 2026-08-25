/**
 * 신원 공급자 경계.
 *
 * API 명세는 OIDC 로그인을 전제한다. 공급자 선정은 아직 열려 있으므로(ADR-0007)
 * 이 인터페이스 뒤에 두고, 어댑터 교체로 붙일 수 있게 한다.
 *
 * 여기서 나오는 건 "누구인지"까지다. 세션 발급과 테넌트 준비는 AuthService 몫이다.
 */
export interface VerifiedIdentity {
  provider: string;
  /** 공급자 내부의 안정적 식별자. 이메일과 달리 바뀌지 않는다. */
  subject: string;
  email: string;
}

export interface IdentityProvider {
  readonly name: string;
  /**
   * 신원을 확정한다. `code`라는 이름은 남아 있지만, Identity Platform 공급자에서는
   * 인가 코드가 아니라 클라이언트가 이미 받은 ID 토큰이 온다 — `oidc.provider.ts` 참고.
   */
  verify(code: string): Promise<VerifiedIdentity>;
}

/**
 * 로컬·테스트용 공급자.
 *
 * 코드 문자열을 그대로 이메일로 받아들인다. 인증이 아니라 배선을 확인하기 위한 것이므로
 * production에서는 생성 자체가 거부된다.
 */
export class DevIdentityProvider implements IdentityProvider {
  readonly name = 'dev';

  constructor() {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('DevIdentityProvider must not be used in production');
    }
  }

  async verify(code: string): Promise<VerifiedIdentity> {
    const email = code.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      throw new Error('dev provider expects an email address as the code');
    }
    return { provider: this.name, subject: `dev:${email}`, email };
  }
}
