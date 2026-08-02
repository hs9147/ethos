/**
 * KPI API. 운영자 전용이다 — 개별 사용자에 대한 수치가 아니라 전체 집계지만,
 * 사업 판단 자료이므로 아무나 볼 이유가 없다.
 */
import { Controller, Get, Inject, Query, UseGuards } from '@nestjs/common';
import { OperatorGuard, RequireOperator } from '../admin/operator.guard.js';
import { MetricsService, FLOORS, TARGETS } from './metrics.service.js';

@Controller('v1/admin/metrics')
@UseGuards(OperatorGuard)
export class MetricsController {
  constructor(@Inject(MetricsService) private readonly metrics: MetricsService) {}

  @Get()
  @RequireOperator('moderator')
  async report(@Query('days') days?: string) {
    const report = await this.metrics.report(Number(days) || 30);
    return { ...report, targets: TARGETS, floors: FLOORS };
  }
}
