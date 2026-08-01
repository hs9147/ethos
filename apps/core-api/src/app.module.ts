/**
 * ADR-0001: 모듈러 모놀리스. 경계는 모듈로 긋고, 분리가 필요해지면 그때 서비스로 꺼낸다.
 *
 * 현재 모듈: Db(공용), Credits, Decisions, Community.
 * Auth·Safety·Admin은 후속 마일스톤에서 붙는다 (docs/plan/implementation-plan.md).
 */
import { Global, Module } from '@nestjs/common';
import { CommunityDb, CoreDb } from './db/db.service.js';
import { CreditService } from './credits/credit.service.js';
import { CreditController } from './credits/credit.controller.js';
import { DecisionService } from './decisions/decision.service.js';
import { SessionService } from './decisions/session.service.js';
import { EphemeralBuffer } from './decisions/ephemeral.buffer.js';
import { CommunityService } from './community/community.service.js';
import { CommunityController } from './community/community.controller.js';

@Global()
@Module({
  providers: [CoreDb, CommunityDb],
  exports: [CoreDb, CommunityDb],
})
export class DbModule {}

@Module({
  imports: [DbModule],
  controllers: [CreditController, CommunityController],
  providers: [
    CreditService,
    DecisionService,
    SessionService,
    EphemeralBuffer,
    CommunityService,
  ],
})
export class AppModule {}
