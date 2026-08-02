/**
 * 세션 쿠키를 AuthContext로 바꾸는 가드.
 *
 * 모든 엔드포인트는 인증이 기본이다. 예외는 @Public()을 붙인 것뿐이며,
 * 현재는 오늘의 질문 열람 하나다 (API 명세).
 */
import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ApiError } from '../common/errors.js';
import { AuthService, type AuthContext } from './auth.service.js';

export type { AuthContext };

export const SESSION_COOKIE = 'ethos_session';
const PUBLIC_KEY = 'ethos:public';

/** 비로그인 접근을 허용한다. 붙이는 순간이 곧 보안 결정이므로 신중하게 쓴다. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

export interface AuthedRequest extends Request {
  auth?: AuthContext;
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const token = readCookie(request.headers.cookie, SESSION_COOKIE);

    if (!token) {
      if (isPublic) return true;
      throw new ApiError('UNAUTHENTICATED', '인증이 필요합니다.');
    }

    try {
      request.auth = await this.auth.resolve(token);
    } catch (err) {
      // 공개 엔드포인트는 만료된 쿠키가 있어도 열람은 되어야 한다.
      if (isPublic) return true;
      throw err;
    }
    return true;
  }
}

/** 핸들러에서 인증 컨텍스트를 꺼낸다. */
export const Auth = createParamDecorator((_: unknown, context: ExecutionContext): AuthContext => {
  const request = context.switchToHttp().getRequest<AuthedRequest>();
  if (!request.auth) throw new ApiError('UNAUTHENTICATED', '인증이 필요합니다.');
  return request.auth;
});

/** 공개 엔드포인트에서 로그인 여부가 선택인 경우. */
export const OptionalAuth = createParamDecorator(
  (_: unknown, context: ExecutionContext): AuthContext | undefined =>
    context.switchToHttp().getRequest<AuthedRequest>().auth,
);

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}
