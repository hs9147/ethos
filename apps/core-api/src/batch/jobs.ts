/**
 * 배치 잡 레지스트리.
 *
 * 데이터 모델의 "보존 배치 잡" 표를 실행 가능한 형태로 옮긴 것이다.
 * 잡을 여기 한곳에 모으는 이유: 런북이 목록을 따라 쓸 수 있어야 하고,
 * 실패 시 수동 재실행이 한 줄이어야 하기 때문이다.
 *
 * 모든 잡은 멱등해야 한다. 두 번 돌아도 결과가 같아야 재실행이 안전하다.
 */
import { CoreDb } from '../db/db.service.js';
import { AuthService } from '../auth/auth.service.js';
import { CreditService } from '../credits/credit.service.js';
import { MemoryService } from '../memory/memory.service.js';
import { ReminderService } from '../decisions/reminder.service.js';
import { CommunityService } from '../community/community.service.js';
import { AdminService } from '../admin/admin.service.js';
import { createNotifier } from '../notifications/notifier.js';
import { DeletionService } from '../privacy/deletion.service.js';
import { ExportService } from '../privacy/export.service.js';
import { CommunityDb } from '../db/db.service.js';
import type { FieldCrypto } from '../crypto/field-crypto.js';

export interface JobResult {
  name: string;
  ok: boolean;
  detail: Record<string, unknown>;
  error?: string;
}

export interface Job {
  name: string;
  /** 사람이 읽는 설명. 런북이 그대로 인용한다. */
  description: string;
  run(): Promise<Record<string, unknown>>;
}

export function buildJobs(core: CoreDb, communityDb: CommunityDb, crypto: FieldCrypto): Job[] {
  const credits = new CreditService(core);
  const memories = new MemoryService(core, crypto);
  const auth = new AuthService(core, crypto);
  const reminders = new ReminderService(core, createNotifier(core, crypto));
  const exports_ = new ExportService(core, crypto);
  const deletion = new DeletionService(core, new CommunityService(communityDb));
  const admin = new AdminService(core, communityDb, crypto);

  return [
    {
      name: 'purge-expired-messages',
      description: '보존 기한이 지난 대화 원문을 파기한다.',
      run: async () => {
        const { rowCount } = await core.query(
          'DELETE FROM messages WHERE retention_until <= now()',
        );
        return { deleted: rowCount ?? 0 };
      },
    },
    {
      name: 'purge-memory-candidates',
      description: '승인받지 못한 기억 후보를 파기한다 (기본 30일).',
      run: async () => ({ deleted: await memories.purgeExpiredCandidates() }),
    },
    {
      name: 'purge-accounts',
      description: '유예가 끝난 탈퇴 계정을 파기하고 결제 기록을 보존 스키마로 옮긴다.',
      run: async () => ({ ...(await deletion.purgeDueAccounts()) }),
    },
    {
      name: 'expire-credits',
      description: '유효기간이 지난 구매분의 잔여 크레딧을 소멸시킨다.',
      run: async () => ({ ...(await credits.expireLots()) }),
    },
    {
      name: 'notify-credit-expiry',
      description: '30일 안에 만료될 크레딧을 사전 고지한다.',
      run: async () => ({ ...(await reminders.sendCreditExpiryNotices()) }),
    },
    {
      name: 'reconcile-wallets',
      description: '지갑 캐시와 원장 합산을 대사한다. 불일치는 즉시 알려야 한다.',
      run: async () => {
        const mismatches = await credits.reconcile();
        return { mismatches: mismatches.length, users: mismatches.map((m) => m.user_id) };
      },
    },
    {
      name: 'review-reminders',
      description: '회고일이 지난 결정에 리마인드를 보낸다. 결정당 최대 3회.',
      run: async () => ({ ...(await reminders.sendDueReminders()) }),
    },
    {
      name: 'process-exports',
      description: '대기 중인 데이터 내보내기 요청을 처리한다.',
      run: async () => ({ processed: await exports_.processPending() }),
    },
    {
      name: 'purge-exports',
      description: '만료된 내보내기 파일 내용을 비운다.',
      run: async () => ({ expired: await exports_.purgeExpired() }),
    },
    {
      name: 'check-question-queue',
      description: '오늘의 질문 큐가 비지 않았는지 확인한다. 오늘·내일이 비면 실패로 끝난다.',
      run: async () => {
        const queue = await admin.questionQueue(14);
        // 운영자에게 알릴 채널이 없으므로 알릴 방법은 종료 코드뿐이다. 오늘·내일이 비어 있으면
        // 무료 기능이 곧 멈춘다는 뜻이라 경고가 아니라 실패로 다룬다.
        if (queue.depth < 2) {
          throw new Error(
            `오늘의 질문 큐가 ${queue.depth}일치뿐이다. 비는 날: ${queue.first_gap}`,
          );
        }
        return { depth: queue.depth, first_gap: queue.first_gap };
      },
    },
    {
      name: 'sweep-sessions',
      description: '오래 지난 만료 세션 행을 정리한다.',
      run: async () => ({ deleted: await auth.sweepExpired() }),
    },
  ];
}

/** 잡 하나를 돌리고 결과를 구조화해 돌려준다. 실패해도 던지지 않는다. */
export async function runJob(job: Job): Promise<JobResult> {
  try {
    const detail = await job.run();
    return { name: job.name, ok: true, detail };
  } catch (err) {
    return { name: job.name, ok: false, detail: {}, error: (err as Error).message };
  }
}
