/**
 * 오늘의 질문 API. docs/ethos-api-spec.md "커뮤니티"
 *
 * ADR-0003: 이 컨트롤러의 어떤 응답에도 user_id는 나타나지 않는다.
 * 작성자 식별은 community_member_id로만 이루어진다.
 */
import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Headers, Inject } from '@nestjs/common';
import { z } from 'zod';
import { ApiError } from '../common/errors.js';
import { requireUser } from '../common/current-user.js';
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

  /** 비로그인 열람 허용 엔드포인트. */
  @Get('today')
  async today() {
    const question = await this.community.today();
    if (!question) throw new ApiError('NOT_FOUND', '오늘의 질문이 아직 준비되지 않았습니다.');
    return { question, answer_count: await this.community.answerCount(question.id) };
  }

  @Post('answers')
  async write(@Body() body: unknown, @Headers('x-member-id') memberHeader?: string) {
    const memberId = requireUser(memberHeader);
    const parsed = writeAnswerSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError('VALIDATION_FAILED', '요청 형식이 올바르지 않습니다.', {
        issues: parsed.error.issues,
      });
    }
    const answer = await this.community.writeAnswer({
      questionId: parsed.data.question_id,
      memberId,
      displayName: parsed.data.display_name,
      body: parsed.data.body,
      share: parsed.data.share,
    });
    // 서버는 제안 여부만 보낸다. 답변 본문은 결정 도메인으로 넘어가지 않는다.
    return { answer_id: answer.id, shared: answer.shared, decision_prompt: { suggest: true } };
  }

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
  async vote(@Param('id') answerId: string, @Headers('x-member-id') memberHeader?: string) {
    const memberId = requireUser(memberHeader);
    return { vote_count: await this.community.vote(answerId, memberId) };
  }

  @Delete('answers/:id/vote')
  async unvote(@Param('id') answerId: string, @Headers('x-member-id') memberHeader?: string) {
    const memberId = requireUser(memberHeader);
    return { vote_count: await this.community.unvote(answerId, memberId) };
  }

  @Post('answers/:id/reports')
  async report(
    @Param('id') answerId: string,
    @Body() body: unknown,
    @Headers('x-member-id') memberHeader?: string,
  ) {
    const memberId = requireUser(memberHeader);
    const parsed = reportSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError('VALIDATION_FAILED', '신고 사유가 올바르지 않습니다.');
    }
    await this.community.report(answerId, memberId, parsed.data.reason, parsed.data.detail);
    return { status: 'received' };
  }
}
