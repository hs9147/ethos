/**
 * 결정 API. docs/ethos-api-spec.md "결정 케이스", "대화 세션", "Decision Card·결심·회고"
 */
import { Body, Controller, Get, Headers, Inject, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { ApiError } from '../common/errors.js';
import { Auth, type AuthContext } from '../auth/auth.guard.js';
import { DecisionService } from './decision.service.js';
import { SessionService } from './session.service.js';
import { SESSION_MODES } from '../credits/credit.service.js';

const createSchema = z.object({
  title: z.string().min(1).max(200),
  retention_mode: z.enum(['standard', 'ephemeral']).default('standard'),
});

const startSessionSchema = z.object({ mode: z.enum(SESSION_MODES) });

const commitSchema = z.object({
  statement: z.string().min(1).max(1000),
  payload: z.unknown().default({}),
  review_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const reviewSchema = z.object({
  kind: z.enum(['light', 'deep']).default('light'),
  went_well: z.string().max(2000).optional(),
  differed: z.string().max(2000).optional(),
  next_check: z.string().max(2000).optional(),
});

@Controller('v1/decision-cases')
export class DecisionController {
  constructor(
    @Inject(DecisionService) private readonly decisions: DecisionService,
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {}

  /** 내 결정 목록. 회고가 필요한 것이 무엇인지 여기서 보인다. */
  @Get()
  async list(@Auth() auth: AuthContext, @Query('limit') limit?: string) {
    return { cases: await this.decisions.list(auth.userId, Number(limit) || 50) };
  }

  @Get(':id')
  async detail(@Auth() auth: AuthContext, @Param('id') caseId: string) {
    return this.decisions.detail(caseId, auth.userId);
  }

  @Post()
  async create(@Auth() auth: AuthContext, @Body() body: unknown) {
    const parsed = parse(createSchema, body);
    return this.decisions.create(
      auth.userId,
      auth.tenantId,
      parsed.title,
      parsed.retention_mode,
    );
  }

  /** 크레딧 소비 지점. 멱등 키가 없으면 중복 결제 사고가 나므로 필수다. */
  @Post(':id/sessions')
  async startSession(
    @Auth() auth: AuthContext,
    @Param('id') caseId: string,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    if (!idempotencyKey) {
      throw new ApiError('VALIDATION_FAILED', 'Idempotency-Key 헤더가 필요합니다.');
    }
    const parsed = parse(startSessionSchema, body);
    return this.sessions.start(auth.userId, caseId, parsed.mode, idempotencyKey);
  }

  @Post(':id/commit')
  async commit(@Auth() auth: AuthContext, @Param('id') caseId: string, @Body() body: unknown) {
    const parsed = parse(commitSchema, body);
    return this.decisions.commit(caseId, auth.userId, {
      statement: parsed.statement,
      payload: parsed.payload,
      reviewDate: parsed.review_date,
    });
  }

  /** 회고는 무료다 (ADR-0002). */
  @Post(':id/reviews')
  async review(@Auth() auth: AuthContext, @Param('id') caseId: string, @Body() body: unknown) {
    const parsed = parse(reviewSchema, body);
    return this.decisions.review(caseId, auth.userId, {
      kind: parsed.kind,
      wentWell: parsed.went_well,
      differed: parsed.differed,
      nextCheck: parsed.next_check,
    });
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
