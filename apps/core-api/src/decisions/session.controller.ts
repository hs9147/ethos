/**
 * 세션 API. docs/ethos-api-spec.md "대화 세션"
 *
 * 답변 제출과 다음 질문은 한 엔드포인트다 — 클라이언트에서 두 행위가 항상 함께 일어난다.
 */
import { Body, Controller, Get, Inject, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { ApiError } from '../common/errors.js';
import { Auth, type AuthContext } from '../auth/auth.guard.js';
import { LIMITS, RateLimit } from '../common/rate-limit.guard.js';
import { SessionService } from './session.service.js';

const answerSchema = z.object({
  answer: z.string().min(1).max(4000),
  skipped: z.boolean().default(false),
});

@Controller('v1/sessions')
export class SessionController {
  constructor(@Inject(SessionService) private readonly sessions: SessionService) {}

  /** 세션 시작 직후의 첫 질문. */
  @Post(':id/open')
  async open(@Auth() auth: AuthContext, @Param('id') sessionId: string) {
    return this.sessions.openingQuestion(sessionId, auth.userId);
  }

  @Post(':id/answers')
  @RateLimit(LIMITS.answerSubmit)
  async answer(
    @Auth() auth: AuthContext,
    @Param('id') sessionId: string,
    @Body() body: unknown,
  ) {
    const parsed = answerSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError('VALIDATION_FAILED', '답변 형식이 올바르지 않습니다.');
    }
    return this.sessions.answer(sessionId, auth.userId, parsed.data.answer);
  }

  @Get(':id/explanation')
  async explanation(@Auth() auth: AuthContext, @Param('id') sessionId: string) {
    return this.sessions.explanation(sessionId, auth.userId);
  }

  @Post(':id/end')
  async end(@Auth() auth: AuthContext, @Param('id') sessionId: string) {
    return this.sessions.end(sessionId, auth.userId);
  }
}
