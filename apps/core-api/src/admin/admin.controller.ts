/**
 * 운영 API. docs/ethos-api-spec.md "안전·운영 (Admin, 별도 권한)"
 *
 * 모든 핸들러가 @RequireOperator를 달고 있다. 빠뜨리면 일반 사용자가 접근하므로,
 * 새 핸들러를 추가할 때 이 데코레이터가 있는지 리뷰에서 확인한다.
 */
import { Body, Controller, Get, Inject, Param, Post, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ApiError } from '../common/errors.js';
import { AdminService } from './admin.service.js';
import { Operator, OperatorGuard, RequireOperator, type OperatorContext } from './operator.guard.js';

const moderateSchema = z.object({
  action: z.enum(['hide', 'remove', 'restore', 'dismiss']),
  note: z.string().max(500).optional(),
  report_id: z.string().uuid().optional(),
});

const unlockSchema = z.object({ reason: z.string().min(10).max(500) });

const scheduleQuestionSchema = z.object({
  question: z.string().min(5).max(300),
  question_type: z.string().regex(/^[a-z_]{2,40}$/),
  publish_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const grantSchema = z.object({
  user_id: z.string().uuid(),
  role: z.enum(['moderator', 'admin']),
});

@Controller('v1/admin')
@UseGuards(OperatorGuard)
export class AdminController {
  constructor(@Inject(AdminService) private readonly admin: AdminService) {}

  @Get('moderation/reports')
  @RequireOperator('moderator')
  async reports(@Query('status') status?: string, @Query('limit') limit?: string) {
    return { reports: await this.admin.reportQueue(status ?? 'open', Number(limit) || 20) };
  }

  @Post('moderation/answers/:id')
  @RequireOperator('moderator')
  async moderate(
    @Operator() op: OperatorContext,
    @Param('id') answerId: string,
    @Body() body: unknown,
  ) {
    const parsed = parse(moderateSchema, body);
    return this.admin.moderate(op.userId, answerId, parsed.action, parsed.note, parsed.report_id);
  }

  /** 오늘의 질문 큐. `depth`가 0이면 오늘 무료 기능이 멈춰 있다는 뜻이다. */
  @Get('community/questions')
  @RequireOperator('moderator')
  async questionQueue(@Query('days') days?: string) {
    return this.admin.questionQueue(Number(days) || 14);
  }

  @Post('community/questions')
  @RequireOperator('moderator')
  async scheduleQuestion(@Operator() op: OperatorContext, @Body() body: unknown) {
    const parsed = parse(scheduleQuestionSchema, body);
    return this.admin.scheduleQuestion(op.userId, {
      question: parsed.question,
      questionType: parsed.question_type,
      publishDate: parsed.publish_date,
    });
  }

  @Post('community/questions/:id/cancel')
  @RequireOperator('moderator')
  async unscheduleQuestion(@Operator() op: OperatorContext, @Param('id') id: string) {
    await this.admin.unscheduleQuestion(op.userId, id);
    return { status: 'cancelled' };
  }

  @Get('quality/questions')
  @RequireOperator('moderator')
  async quality(@Query('days') days?: string) {
    return this.admin.qualityMetrics(Number(days) || 30);
  }

  /** 원문 열람. 사유가 필수이고 감사 기록이 먼저 남는다. */
  @Post('messages/:id/unlock')
  @RequireOperator('admin')
  async unlock(@Operator() op: OperatorContext, @Param('id') id: string, @Body() body: unknown) {
    const parsed = parse(unlockSchema, body);
    return this.admin.unlockMessage(op.userId, id, parsed.reason);
  }

  @Get('audit/:kind/:id')
  @RequireOperator('admin')
  async audit(@Param('kind') kind: string, @Param('id') id: string) {
    return { access_log: await this.admin.accessLog(kind, id) };
  }

  @Post('operators')
  @RequireOperator('admin')
  async grant(@Operator() op: OperatorContext, @Body() body: unknown) {
    const parsed = parse(grantSchema, body);
    await this.admin.grantOperator(op.userId, parsed.user_id, parsed.role);
    return { status: 'granted' };
  }

  @Post('operators/:id/revoke')
  @RequireOperator('admin')
  async revoke(@Operator() op: OperatorContext, @Param('id') userId: string) {
    await this.admin.revokeOperator(op.userId, userId);
    return { status: 'revoked' };
  }
}

function parse<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ApiError('VALIDATION_FAILED', '요청 형식이 올바르지 않습니다.', {
      issues: result.error.issues,
    });
  }
  return result.data;
}
