/**
 * A2A endpoint — JSON-RPC 2.0 (docs/agent-card.md).
 *
 * 카드가 선언한 것만 구현한다: `message/send` 하나, 자문 skill 하나.
 * **판정을 반환하는 method가 없다.**
 *
 * 인증은 카드의 `userBearer` — 발급자가 낸 사용자 토큰이다. 세션 쿠키를 받지 않는다.
 * 대리 호출은 매 요청이 토큰으로 서며, 쿠키를 함께 받으면 **채널에서 온 호출이
 * 누구 것인지 두 갈래가 된다.**
 *
 * 오류를 JSON-RPC 오류로 바꿀 때 **`detail`을 싣지 않는다.** 우리 오류에는 잔액 같은
 * 값이 들어 있고, A2A 응답은 여러 사람이 보는 채널로 흘러갈 수 있다 — 잔액 부족은
 * 개인의 재무 상태이므로 상세는 발의자에게만 간다(지시서 §2.3).
 */
import { Body, Controller, Headers, HttpCode, Inject, Post } from '@nestjs/common';
import { z } from 'zod';
import { ApiError } from '../common/errors.js';
import { Public } from '../auth/auth.guard.js';
import { AuthService } from '../auth/auth.service.js';
import { OidcBearerVerifier, type BearerVerifier } from '../auth/oidc.verifier.js';
import { LIMITS } from '../common/rate-limit.guard.js';
import { RateLimitStoreToken, type RateLimitStore } from '../common/rate-limit.store.js';
import { A2aService } from './a2a.service.js';

const requestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z.object({
    message: z.object({
      messageId: z.string().min(1).max(200),
      role: z.literal('user').optional(),
      parts: z.array(z.object({ kind: z.literal('text'), text: z.string().min(1).max(4000) })).min(1),
      /** 이어지는 턴에만 있다. 없으면 새 자문이다. */
      taskId: z.string().uuid().optional(),
    }),
  }),
});

/** JSON-RPC 표준 오류 코드. 우리 도메인 오류는 전부 -32000(서버 오류)으로 접는다. */
const PARSE_ERROR = -32600;
const METHOD_NOT_FOUND = -32601;
const SERVER_ERROR = -32000;

@Controller('a2a')
export class A2aController {
  private readonly verifier: BearerVerifier | null;

  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(A2aService) private readonly a2a: A2aService,
    @Inject(RateLimitStoreToken) private readonly rateLimit: RateLimitStore,
  ) {
    const issuer = process.env.OIDC_ISSUER;
    const audience = process.env.OIDC_AUDIENCE;
    // 검증기 없이 열어 두면 인증 없는 A2A endpoint가 된다. 아예 닫는다.
    this.verifier = issuer && audience ? new OidcBearerVerifier({ issuer, audience }) : null;
  }

  @Public()
  @Post()
  @HttpCode(200)
  async rpc(@Headers('authorization') authorization: string | undefined, @Body() body: unknown) {
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) return rpcError(idOf(body), PARSE_ERROR, '요청 형식이 올바르지 않습니다.');
    const { id, method, params } = parsed.data;

    if (method !== 'message/send') {
      return rpcError(id, METHOD_NOT_FOUND, `지원하지 않는 method입니다: ${method}`);
    }

    try {
      const caller = await this.caller(authorization);
      // 속도 제한 가드는 `request.auth`로 주체를 찾는데 이 경로는 @Public이라 그 값이
      // 없다. 데코레이터로 걸면 **한도가 조용히 적용되지 않는다.** 토큰으로 신원을
      // 푼 뒤 여기서 직접 센다.
      await this.throttle(caller.userId);
      const text = params.message.parts.map((p) => p.text).join('\n').trim();
      const result = params.message.taskId
        ? await this.a2a.reply(caller.userId, params.message.taskId, text)
        : await this.a2a.open(caller, params.message.messageId, text);
      return { jsonrpc: '2.0' as const, id, result };
    } catch (err) {
      // 도메인 오류의 message만 싣는다. detail(잔액 등)은 채널로 내보내지 않는다.
      if (err instanceof ApiError) return rpcError(id, SERVER_ERROR, err.message, err.code);
      throw err;
    }
  }

  private async throttle(userId: string): Promise<void> {
    const { limit, windowSec } = LIMITS.a2aMessage;
    const result = await this.rateLimit.hit(`a2a:${userId}`, limit, windowSec);
    if (!result.allowed) {
      throw new ApiError('RATE_LIMITED', '요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.');
    }
  }

  private async caller(authorization: string | undefined) {
    if (!this.verifier) {
      throw new ApiError('UPSTREAM_UNAVAILABLE', 'A2A 인증이 설정되지 않았습니다.');
    }
    const token = authorization?.replace(/^Bearer\s+/i, '');
    if (!token) throw new ApiError('UNAUTHENTICATED', '인증에 실패했습니다.');
    return this.auth.resolveBearer(this.verifier, token);
  }
}

function rpcError(id: string | number | null, code: number, message: string, domain?: string) {
  return {
    jsonrpc: '2.0' as const,
    id,
    // `data`에 우리 오류 코드만 넣는다. 호출자가 분기할 수 있어야 하지만
    // 분기에 필요한 것은 코드이지 잔액이 아니다.
    error: { code, message, ...(domain ? { data: { code: domain } } : {}) },
  };
}

/** 형식이 깨진 요청에서도 id는 살려 본다. 못 살리면 null이 규약이다. */
function idOf(body: unknown): string | number | null {
  const id = (body as { id?: unknown })?.id;
  return typeof id === 'string' || typeof id === 'number' ? id : null;
}
