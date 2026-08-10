/**
 * 속도 제한 가드.
 *
 * 기준값은 docs/ethos-api-spec.md "속도 제한 기준값"에서 왔다.
 * 여기서 막는 것은 자동화된 남용이지 사람의 빠른 조작이 아니므로, 한도는 넉넉하다.
 *
 * 인증 전 엔드포인트는 IP로, 인증 후는 사용자로 센다 — 사용자로 세면 로그인하지 않은
 * 공격자를 못 막고, IP로만 세면 같은 회사에서 접속한 여러 사용자가 서로를 막는다.
 */
import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { ApiError } from './errors.js';
import type { AuthedRequest } from '../auth/auth.guard.js';
import { InMemoryRateLimitStore, RateLimitStoreToken, type RateLimitStore } from './rate-limit.store.js';

const RATE_LIMIT_KEY = 'ethos:rate-limit';

export interface RateLimitSpec {
  limit: number;
  windowSec: number;
  /** user: 인증된 사용자 기준. ip: 원격 주소 기준(비로그인 포함). */
  scope: 'user' | 'ip';
}

export const RateLimit = (spec: RateLimitSpec) => SetMetadata(RATE_LIMIT_KEY, spec);

/** API 명세의 기준값. 한 곳에 모아 두어 명세와 대조하기 쉽게 한다. */
export const LIMITS = {
  answerSubmit: { limit: 10, windowSec: 60, scope: 'user' } as RateLimitSpec,
  communityAnswer: { limit: 5, windowSec: 86_400, scope: 'user' } as RateLimitSpec,
  vote: { limit: 30, windowSec: 60, scope: 'user' } as RateLimitSpec,
  orderCreate: { limit: 3, windowSec: 60, scope: 'user' } as RateLimitSpec,
  login: { limit: 10, windowSec: 60, scope: 'ip' } as RateLimitSpec,
  /** 로그인보다 빡빡하다 — 이미 세션이 있는 상태라 자동화된 시도가 더 싸다. */
  reauth: { limit: 5, windowSec: 60, scope: 'user' } as RateLimitSpec,
  /**
   * A2A 자문. 답변 제출(분당 10회)보다 넉넉하다 — 그 값은 **사람의 리듬**을 전제한
   * 것이고 에이전트 왕복에 그대로 씌우면 깊은 대화가 한도에 걸린다. 남용 방지는
   * 세션당 질문 수를 FSM이 이미 상한 지우는 쪽이 맡는다.
   *
   * 사용자 기준인 이유: 호출 신원이 **사용자 대리**다(D-11). IP로 세면 society
   * 게이트웨이 하나가 모든 사용자를 서로 막는다.
   */
  a2aMessage: { limit: 60, windowSec: 60, scope: 'user' } as RateLimitSpec,
} as const;

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(RateLimitStoreToken) private readonly store: RateLimitStore = new InMemoryRateLimitStore(),
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const spec = this.reflector.getAllAndOverride<RateLimitSpec>(RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!spec) return true;

    const http = context.switchToHttp();
    const request = http.getRequest<AuthedRequest>();

    const subject =
      spec.scope === 'user' ? request.auth?.userId : (request.ip ?? request.socket?.remoteAddress);
    // 주체를 특정할 수 없으면 세지 않는다. 전부 한 키로 묶으면 한 명이 전체를 막는다.
    if (!subject) return true;

    const handler = `${context.getClass().name}.${context.getHandler().name}`;
    const result = await this.store.hit(`${handler}:${subject}`, spec.limit, spec.windowSec);

    const response = http.getResponse<Response>();
    response.setHeader('X-RateLimit-Limit', spec.limit);
    response.setHeader('X-RateLimit-Remaining', result.remaining);

    if (!result.allowed) {
      response.setHeader('Retry-After', result.resetInSec);
      throw new ApiError('RATE_LIMITED', '요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.', {
        retry_after_sec: result.resetInSec,
      });
    }
    return true;
  }
}
