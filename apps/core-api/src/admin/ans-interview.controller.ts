/**
 * ANS 공인 인터뷰 API (docs/ans-review-role.md §3.1 A안 — 관리자 UI).
 *
 * **A2A skill로 올리지 않는다**(B2). 카드에 올리면 아무나 부를 수 있는 창구가 되는데,
 * 이건 ANS 운영 경로이지 에이전트 서비스가 아니다. 그래서 호출자는 운영자 하나이며
 * 권한이 없으면 403이 아니라 404가 돌아간다(OperatorGuard).
 *
 * **판정을 받는 엔드포인트가 없다.** 합격·불합격을 넣을 자리가 요청에도 응답에도 없다.
 */
import { Body, Controller, Delete, Get, Inject, Param, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { ApiError } from '../common/errors.js';
import { Operator, OperatorGuard, RequireOperator, type OperatorContext } from './operator.guard.js';
import { AnsInterviewService, INTERVIEW_CODES, INTERVIEW_TOPICS } from './ans-interview.service.js';

const openSchema = z.object({
  /** ANS 이름. 형식 검사는 chofam 규격의 몫이므로 여기서는 모양만 본다. */
  agent_name: z.string().regex(/^[a-z0-9.-]{3,64}$/),
});

const recordSchema = z.object({
  code: z.enum(INTERVIEW_CODES),
  question: z.string().min(1).max(500),
  answer: z.string().min(1).max(2000),
});

@Controller('v1/admin/ans-interviews')
@UseGuards(OperatorGuard)
export class AnsInterviewController {
  constructor(@Inject(AnsInterviewService) private readonly interviews: AnsInterviewService) {}

  /** 물을 항목 목록. 운영자가 문서를 다시 펼치지 않아도 되게 화면에 준다. */
  @Get('topics')
  @RequireOperator('admin')
  async topics() {
    return { topics: INTERVIEW_TOPICS };
  }

  @Get()
  @RequireOperator('admin')
  async list() {
    return { interviews: await this.interviews.list() };
  }

  @Post()
  @RequireOperator('admin')
  async open(@Operator() op: OperatorContext, @Body() body: unknown) {
    const parsed = parse(openSchema, body);
    return this.interviews.open(op.userId, parsed.agent_name);
  }

  @Get(':id')
  @RequireOperator('admin')
  async get(@Param('id') id: string) {
    return this.interviews.get(id);
  }

  @Post(':id/answers')
  @RequireOperator('admin')
  async record(@Operator() op: OperatorContext, @Param('id') id: string, @Body() body: unknown) {
    const parsed = parse(recordSchema, body);
    return this.interviews.record(op.userId, id, parsed.code, parsed.question, parsed.answer);
  }

  @Delete(':id/answers/:code')
  @RequireOperator('admin')
  async remove(
    @Operator() op: OperatorContext,
    @Param('id') id: string,
    @Param('code') code: string,
  ) {
    const parsed = z.enum(INTERVIEW_CODES).safeParse(code);
    if (!parsed.success) throw new ApiError('VALIDATION_FAILED', '알 수 없는 항목입니다.');
    return this.interviews.remove(op.userId, id, parsed.data);
  }

  @Post(':id/close')
  @RequireOperator('admin')
  async close(@Operator() op: OperatorContext, @Param('id') id: string) {
    return this.interviews.close(op.userId, id);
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
