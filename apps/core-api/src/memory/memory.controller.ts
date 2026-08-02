/**
 * 기억 API. docs/ethos-api-spec.md "기억"
 *
 * 사용자가 자신의 기억을 보고·승인하고·고치고·지울 수 있어야 한다는 것이
 * 이 엔드포인트들의 존재 이유다.
 */
import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { ApiError } from '../common/errors.js';
import { Auth, type AuthContext } from '../auth/auth.guard.js';
import { MemoryService } from './memory.service.js';

const scopeSchema = z.enum(['all', 'family_business', 'this_case']);

const proposeSchema = z.object({
  kind: z.enum(['profile', 'value', 'principle', 'episode', 'inference']).default('principle'),
  summary: z.string().min(1).max(500),
  source_session: z.string().uuid().optional(),
});

const approveSchema = z.object({ scope: scopeSchema.default('all') });

const updateSchema = z.object({
  summary: z.string().min(1).max(500).optional(),
  scope: scopeSchema.optional(),
  /** 빈 문자열이면 만료를 해제한다. */
  expires_at: z.string().optional(),
});

@Controller('v1/memories')
export class MemoryController {
  constructor(@Inject(MemoryService) private readonly memories: MemoryService) {}

  @Get()
  async list(@Auth() auth: AuthContext, @Query('status') status?: string) {
    return { memories: await this.memories.list(auth.userId, status) };
  }

  /** 사용자가 직접 원칙을 적어 두는 경로. AI 제안은 대화 중에 후보로 들어온다. */
  @Post()
  async propose(@Auth() auth: AuthContext, @Body() body: unknown) {
    const parsed = parse(proposeSchema, body);
    return this.memories.propose(auth.userId, {
      kind: parsed.kind,
      summary: parsed.summary,
      source: parsed.source_session ? 'conversation' : 'user_input',
      sourceSession: parsed.source_session,
    });
  }

  @Post(':id/approve')
  async approve(@Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    const parsed = parse(approveSchema, body ?? {});
    return this.memories.approve(auth.userId, id, parsed.scope);
  }

  @Post(':id/reject')
  async reject(@Auth() auth: AuthContext, @Param('id') id: string) {
    await this.memories.reject(auth.userId, id);
    return { status: 'rejected' };
  }

  @Patch(':id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @Body() body: unknown) {
    const parsed = parse(updateSchema, body);
    return this.memories.update(auth.userId, id, {
      summary: parsed.summary,
      scope: parsed.scope,
      expiresAt: parsed.expires_at,
    });
  }

  @Delete(':id')
  async remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    await this.memories.remove(auth.userId, id);
    return { status: 'deleted' };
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
