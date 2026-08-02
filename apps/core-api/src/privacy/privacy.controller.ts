/**
 * 데이터 권리 API. docs/ethos-api-spec.md "데이터 권리"
 *
 * 내보내기·삭제는 되돌리기 어려운 작업이라 재인증을 요구한다.
 */
import { Body, Controller, Delete, Get, Inject, Param, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { ApiError } from '../common/errors.js';
import { Auth, type AuthContext } from '../auth/auth.guard.js';
import { AuthService } from '../auth/auth.service.js';
import { CoreDb } from '../db/db.service.js';
import { DeletionService } from './deletion.service.js';
import { ExportService } from './export.service.js';

const deleteSchema = z.object({
  community_answers: z.enum(['delete', 'detach']).default('detach'),
});

const consentSchema = z.object({ granted: z.boolean() });

@Controller('v1')
export class PrivacyController {
  constructor(
    @Inject(ExportService) private readonly exports: ExportService,
    @Inject(DeletionService) private readonly deletion: DeletionService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(CoreDb) private readonly db: CoreDb,
  ) {}

  @Post('exports')
  async requestExport(@Auth() ctx: AuthContext) {
    this.auth.assertFreshAuth(ctx);
    return this.exports.request(ctx.userId);
  }

  @Get('exports/:id')
  async exportStatus(@Auth() ctx: AuthContext, @Param('id') id: string) {
    return this.exports.get(ctx.userId, id);
  }

  @Get('exports/:id/download')
  async download(@Auth() ctx: AuthContext, @Param('id') id: string) {
    this.auth.assertFreshAuth(ctx);
    return this.exports.download(ctx.userId, id);
  }

  @Delete('me')
  async deleteAccount(@Auth() ctx: AuthContext, @Body() body: unknown) {
    this.auth.assertFreshAuth(ctx);
    const parsed = deleteSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new ApiError('VALIDATION_FAILED', '커뮤니티 답변 처리 방식이 올바르지 않습니다.');
    }
    const result = await this.deletion.requestDeletion(ctx.userId, parsed.data.community_answers);
    return {
      status: 'deletion_requested',
      purge_after: result.purge_after,
      community_answers_affected: result.community_answers,
    };
  }

  @Get('consents')
  async consents(@Auth() ctx: AuthContext) {
    const { rows } = await this.db.query(
      `SELECT purpose, data_scope, granted_at, revoked_at, version
         FROM consents WHERE user_id = $1 ORDER BY purpose`,
      [ctx.userId],
    );
    return { consents: rows };
  }

  /**
   * 목적별 동의 변경.
   * `service`는 철회할 수 없다 — 철회하면 계정이 동작하지 않으므로,
   * 그건 동의 철회가 아니라 탈퇴다. 그 경로는 DELETE /v1/me다.
   */
  @Put('consents/:purpose')
  async setConsent(
    @Auth() ctx: AuthContext,
    @Param('purpose') purpose: string,
    @Body() body: unknown,
  ) {
    if (!['long_term_memory', 'model_improvement'].includes(purpose)) {
      throw new ApiError('VALIDATION_FAILED', '변경할 수 없는 동의 항목입니다.');
    }
    const parsed = consentSchema.safeParse(body);
    if (!parsed.success) throw new ApiError('VALIDATION_FAILED', '요청 형식이 올바르지 않습니다.');

    if (parsed.data.granted) {
      await this.db.query(
        `INSERT INTO consents (user_id, purpose, data_scope, version)
         VALUES ($1, $2, ARRAY['conversation'], 'v1')
         ON CONFLICT (user_id, purpose) WHERE revoked_at IS NULL DO NOTHING`,
        [ctx.userId, purpose],
      );
    } else {
      await this.db.query(
        `UPDATE consents SET revoked_at = now()
          WHERE user_id = $1 AND purpose = $2 AND revoked_at IS NULL`,
        [ctx.userId, purpose],
      );
    }
    return { purpose, granted: parsed.data.granted };
  }
}
