/**
 * ADR-0001: 모듈러 모놀리스. 경계는 모듈로 긋고, 분리가 필요해지면 그때 서비스로 꺼낸다.
 *
 * 현재 모듈: Db(공용), Auth, Credits, Decisions, Community.
 * Safety·Admin은 후속 마일스톤에서 붙는다 (docs/plan/implementation-plan.md).
 */
import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CommunityDb, CoreDb } from './db/db.service.js';
import { FieldCrypto, FieldCryptoToken } from './crypto/field-crypto.js';
import { dataKey } from './crypto/key-provider.js';
import { AuthService } from './auth/auth.service.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthGuard } from './auth/auth.guard.js';
import { CreditService } from './credits/credit.service.js';
import { CreditController } from './credits/credit.controller.js';
import { DecisionService } from './decisions/decision.service.js';
import { SessionService } from './decisions/session.service.js';
import { createSocietyLedger } from './credits/society.ledger.js';
import {
  EphemeralBuffer,
  EphemeralStoreToken,
  RedisEphemeralBuffer,
  type EphemeralStore,
} from './decisions/ephemeral.buffer.js';
import { DecisionController } from './decisions/decision.controller.js';
import { SessionController } from './decisions/session.controller.js';
import { QuestionService } from './questions/question.service.js';
import { MemoryService } from './memory/memory.service.js';
import { MemoryController } from './memory/memory.controller.js';
import { CommunityService } from './community/community.service.js';
import { CommunityController } from './community/community.controller.js';
import { createQuestionGenerator } from './llm/llm.module.js';
import { ReminderService } from './decisions/reminder.service.js';
import { createNotifier, NotifierToken } from './notifications/notifier.js';
import { ExportService } from './privacy/export.service.js';
import { DeletionService } from './privacy/deletion.service.js';
import { PrivacyController } from './privacy/privacy.controller.js';
import { AdminService } from './admin/admin.service.js';
import { AdminController } from './admin/admin.controller.js';
import { AnsInterviewService } from './admin/ans-interview.service.js';
import { AnsInterviewController } from './admin/ans-interview.controller.js';
import { AgentCardController } from './a2a/agent-card.controller.js';
import { A2aService } from './a2a/a2a.service.js';
import { A2aController } from './a2a/a2a.controller.js';
import { OperatorGuard } from './admin/operator.guard.js';
import { RateLimitGuard } from './common/rate-limit.guard.js';
import {
  InMemoryRateLimitStore,
  RateLimitStoreToken,
  RedisRateLimitStore,
} from './common/rate-limit.store.js';
import { redisClient } from './common/redis.js';
import { MetricsService } from './metrics/metrics.service.js';
import { MetricsController } from './metrics/metrics.controller.js';

@Global()
@Module({
  providers: [
    CoreDb,
    CommunityDb,
    // 데이터 키는 시작할 때 한 번 푼다. 그래야 필드 암·복호가 동기 함수로 남는다.
    {
      provide: FieldCryptoToken,
      useFactory: async () => new FieldCrypto(await dataKey()),
    },
  ],
  exports: [CoreDb, CommunityDb, FieldCryptoToken],
})
export class DbModule {}

@Module({
  imports: [DbModule],
  controllers: [
    AuthController,
    CreditController,
    DecisionController,
    SessionController,
    MemoryController,
    CommunityController,
    PrivacyController,
    AdminController,
    AnsInterviewController,
    AgentCardController,
    A2aController,
    MetricsController,
  ],
  providers: [
    AuthService,
    CreditService,
    DecisionService,
    QuestionService,
    MemoryService,
    // 질문 생성기는 환경에 따라 붙거나 빠진다. 없으면 검수된 폴백 질문만 나온다.
    {
      provide: SessionService,
      inject: [CoreDb, CreditService, EphemeralStoreToken, QuestionService, MemoryService, FieldCryptoToken],
      useFactory: (
        db: CoreDb,
        credits: CreditService,
        ephemeral: EphemeralStore,
        questions: QuestionService,
        memories: MemoryService,
        crypto: FieldCrypto,
      ) =>
        new SessionService(
          db,
          credits,
          ephemeral,
          questions,
          memories,
          crypto,
          undefined,
          createQuestionGenerator(),
          // 설정이 없으면 `null`이고 A2A도 로컬 원장에서 뺀다 (IR-9 ①).
          createSocietyLedger(),
        ),
    },
    // 인스턴스가 여러 개일 때 프로세스 밖에 있어야 하는 상태 둘. REDIS_URL이 없으면
    // 인메모리로 떨어지고, production에서는 redisClient()가 기동을 거부한다.
    {
      provide: EphemeralStoreToken,
      useFactory: () => {
        const redis = redisClient();
        return redis ? new RedisEphemeralBuffer(redis) : new EphemeralBuffer();
      },
    },
    {
      provide: RateLimitStoreToken,
      useFactory: () => {
        const redis = redisClient();
        return redis ? new RedisRateLimitStore(redis) : new InMemoryRateLimitStore();
      },
    },
    {
      provide: NotifierToken,
      inject: [CoreDb, FieldCryptoToken],
      useFactory: (db: CoreDb, crypto: FieldCrypto) => createNotifier(db, crypto),
    },
    CommunityService,
    ReminderService,
    ExportService,
    DeletionService,
    AdminService,
    AnsInterviewService,
    A2aService,
    MetricsService,
    OperatorGuard,
    // 인증이 기본이고 @Public()이 예외다. 가드를 전역으로 두어
    // 새 엔드포인트가 실수로 열린 채 추가되지 않게 한다.
    { provide: APP_GUARD, useClass: AuthGuard },
    // 인증 가드 뒤에 평가된다. 사용자 기준 제한이 auth 컨텍스트를 필요로 하기 때문이다.
    { provide: APP_GUARD, useClass: RateLimitGuard },
  ],
})
export class AppModule {}
