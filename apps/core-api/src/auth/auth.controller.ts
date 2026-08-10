/**
 * 인증 API.
 *
 * 세션 쿠키는 HttpOnly·SameSite=Lax로 내린다. 프로덕션에서는 Secure가 붙는다.
 */
import { Body, Controller, Get, Inject, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { ApiError } from '../common/errors.js';
import { AuthService, REAUTH_WINDOW_MS, SESSION_TTL_MS } from './auth.service.js';
import { Auth, AuthedRequest, Public, SESSION_COOKIE, type AuthContext } from './auth.guard.js';
import { DevIdentityProvider, type IdentityProvider } from './identity-provider.js';
import { OidcIdentityProvider } from './oidc.provider.js';
import { LIMITS, RateLimit } from '../common/rate-limit.guard.js';

const loginSchema = z.object({ code: z.string().min(1) });

@Controller('v1/auth')
export class AuthController {
  private readonly provider: IdentityProvider;

  constructor(@Inject(AuthService) private readonly auth: AuthService) {
    // 발급자 설정이 있으면 Dex로, 없으면 로컬 공급자로 붙는다 (ADR-0007이 열어 둔 이음매).
    // `DevIdentityProvider`는 production에서 생성 자체가 거부되므로, 설정을 빠뜨린 채
    // 운영에 올라가면 **조용히 개발용 로그인으로 도는 대신 기동이 멈춘다.**
    const issuer = process.env.OIDC_ISSUER;
    const clientId = process.env.OIDC_CLIENT_ID;
    const clientSecret = process.env.OIDC_CLIENT_SECRET;
    const redirectUri = process.env.OIDC_REDIRECT_URI;

    this.provider =
      issuer && clientId && clientSecret && redirectUri
        ? new OidcIdentityProvider({ issuer, clientId, clientSecret, redirectUri })
        : new DevIdentityProvider();
  }

  @Public()
  @RateLimit(LIMITS.login)
  @Post('login')
  async login(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) throw new ApiError('VALIDATION_FAILED', '로그인 요청이 올바르지 않습니다.');

    const { token, context } = await this.auth.login(this.provider, parsed.data.code);
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: SESSION_TTL_MS,
      path: '/',
    });
    return { user_id: context.userId, tenant_id: context.tenantId };
  }

  /**
   * 재인증. 내보내기·삭제 앞의 `REAUTH_REQUIRED` 벽을 여는 유일한 문이다.
   *
   * 이 문이 없으면 세션 수명(14일)과 재인증 창(10분)의 차이만큼, 즉 세션 대부분의
   * 시간 동안 사용자는 자기 데이터를 내보내지도 계정을 지우지도 못한다.
   */
  @RateLimit(LIMITS.reauth)
  @Post('reauth')
  async reauth(@Auth() auth: AuthContext, @Body() body: unknown) {
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) throw new ApiError('VALIDATION_FAILED', '재인증 요청이 올바르지 않습니다.');

    const reauthAt = await this.auth.reauthenticate(this.provider, auth, parsed.data.code);
    return { valid_until: new Date(reauthAt.getTime() + REAUTH_WINDOW_MS).toISOString() };
  }

  @Get('me')
  async me(@Auth() auth: AuthContext) {
    return {
      user_id: auth.userId,
      tenant_id: auth.tenantId,
      reauth_required_for_sensitive: !this.isFresh(auth),
    };
  }

  @Post('logout')
  async logout(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    const cookie = req.headers.cookie ?? '';
    const token = cookie
      .split(';')
      .map((p) => p.trim())
      .find((p) => p.startsWith(`${SESSION_COOKIE}=`))
      ?.slice(SESSION_COOKIE.length + 1);
    if (token) await this.auth.logout(decodeURIComponent(token));
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return { status: 'logged_out' };
  }

  private isFresh(auth: AuthContext): boolean {
    try {
      this.auth.assertFreshAuth(auth);
      return true;
    } catch {
      return false;
    }
  }
}
