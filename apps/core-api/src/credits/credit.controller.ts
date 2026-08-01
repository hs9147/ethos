/**
 * 크레딧 API. docs/ethos-api-spec.md "크레딧·결제"
 */
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { Auth, type AuthContext } from '../auth/auth.guard.js';
import { CreditService } from './credit.service.js';

@Controller('v1/credits')
export class CreditController {
  constructor(@Inject(CreditService) private readonly credits: CreditService) {}

  @Get('wallet')
  async wallet(@Auth() auth: AuthContext) {
    return {
      balance: await this.credits.getBalance(auth.userId),
      expiring: await this.credits.expiringLots(auth.userId),
    };
  }

  @Get('transactions')
  async transactions(@Auth() auth: AuthContext, @Query('limit') limit?: string) {
    return { transactions: await this.credits.history(auth.userId, Number(limit) || 20) };
  }
}
