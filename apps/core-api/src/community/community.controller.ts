/**
 * 오늘의 질문 API. docs/ethos-api-spec.md "커뮤니티"
 *
 * ADR-0003: 이 컨트롤러의 어떤 응답에도 user_id는 나타나지 않는다.
 * 작성자 식별은 인증 컨텍스트의 communityMemberId로만 이루어진다.
 */
import { Body, Controller, Delete, Get, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { ApiError } from '../common/errors.js';
import { Auth, Public, type AuthContext } from '../auth/auth.guard.js';
import { LIMITS, RateLimit } from '../common/rate-limit.guard.js';
import { CommunityService } from './community.service.js';

const writeAnswerSchema = z.object({
  question_id: z.string().uuid(),
  body: z.string().min(1).max(2000),
  share: z.boolean().default(false),
  display_name: z.string().min(1).max(40).default('익명'),
});

const reportSchema = z.object({
  reason: z.enum(['pii', 'harassment', 'spam', 'self_harm', 'other']),
  detail: z.string().max(500).optional(),
});

@Controller('v1/community')
export class CommunityController {
  constructor(@Inject(CommunityService) private readonly community: CommunityService) {}

  /** 비로그인 열람 허용 엔드포인트 (API 명세의 유일한 예외). */
  @Public()
  @Get('today')
  async today() {
    const question = await this.community.today();
    if (!question) throw new ApiError('NOT_FOUND', '오늘의 질문이 아직 준비되지 않았습니다.');
    return { question, answer_count: await this.community.answerCount(question.id) };
  }

  /**
   * 방에 낼 한 줄 (chofam 카드 규격 §3.1 `channel-surface/v1`).
   *
   * **`today`와 같은 자리를 읽는다.** 여기서 다른 말을 지어내면 화면과 방이 다른
   * 것을 말하게 된다.
   *
   * **비어 있어도 200이다.** `today`가 `404`를 내는 것은 «오늘 것이 아직 없다»는
   * 뜻이고 그것은 고장이 아니다 — 부르는 쪽이 그 둘을 가려야 하는데, 방에는 그
   * 사실이 그대로 한 줄이 되면 된다.
   */
  @Public()
  @Get('channel-surface')
  async channelSurface() {
    const question = await this.community.today();
    return {
      title: '오늘의 질문',
      text: question?.question ?? '오늘의 질문이 아직 준비되지 않았습니다',
    };
  }

  @Post('answers')
  @RateLimit(LIMITS.communityAnswer)
  async write(@Auth() auth: AuthContext, @Body() body: unknown) {
    const parsed = writeAnswerSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError('VALIDATION_FAILED', '요청 형식이 올바르지 않습니다.', {
        issues: parsed.error.issues,
      });
    }
    const answer = await this.community.writeAnswer({
      questionId: parsed.data.question_id,
      memberId: auth.communityMemberId,
      displayName: parsed.data.display_name,
      body: parsed.data.body,
      share: parsed.data.share,
    });
    // 서버는 제안 여부만 보낸다. 답변 본문은 결정 도메인으로 넘어가지 않는다.
    return { answer_id: answer.id, shared: answer.shared, decision_prompt: { suggest: true } };
  }

  @Public()
  @Get('questions/:id/answers')
  async feed(
    @Param('id') questionId: string,
    @Query('sort') sort?: string,
    @Query('limit') limit?: string,
  ) {
    const order = sort === 'recent' ? 'recent' : 'top';
    return { answers: await this.community.feed(questionId, order, Number(limit) || 20) };
  }

  @Put('answers/:id/vote')
  @RateLimit(LIMITS.vote)
  async vote(@Auth() auth: AuthContext, @Param('id') answerId: string) {
    return { vote_count: await this.community.vote(answerId, auth.communityMemberId) };
  }

  @Delete('answers/:id/vote')
  async unvote(@Auth() auth: AuthContext, @Param('id') answerId: string) {
    return { vote_count: await this.community.unvote(answerId, auth.communityMemberId) };
  }

  @Post('answers/:id/reports')
  async report(@Auth() auth: AuthContext, @Param('id') answerId: string, @Body() body: unknown) {
    const parsed = reportSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError('VALIDATION_FAILED', '신고 사유가 올바르지 않습니다.');
    }
    await this.community.report(
      answerId,
      auth.communityMemberId,
      parsed.data.reason,
      parsed.data.detail,
    );
    return { status: 'received' };
  }
}
