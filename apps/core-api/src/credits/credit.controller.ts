/**
 * 크레딧 API. docs/ethos-api-spec.md "크레딧·결제"
 *
 * 인증은 M2-04에서 붙는다. 그때까지 사용자 식별은 CurrentUser 헬퍼가 담당하며,
 * 헤더에서 읽는 임시 구현이다 — 프로덕션 배포 전에 반드시 교체한다.
 */
import { Controller, Get, Headers, Inject, Query } from '@nestjs/common';
import { CreditService } from './credit.service.js';
import { requireUser } from '../common/current-user.js';

@Controller('v1/credits')
export class CreditController {
  constructor(@Inject(CreditService) private readonly credits: CreditService) {}

  @Get('wallet')
  async wallet(@Headers('x-user-id') userHeader?: string) {
    const userId = requireUser(userHeader);
    return {
      balance: await this.credits.getBalance(userId),
      expiring: await this.credits.expiringLots(userId),
    };
  }

  @Get('transactions')
  async transactions(@Headers('x-user-id') userHeader?: string, @Query('limit') limit?: string) {
    const userId = requireUser(userHeader);
    return { transactions: await this.credits.history(userId, Number(limit) || 20) };
  }
}
