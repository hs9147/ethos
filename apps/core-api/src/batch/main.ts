/**
 * 배치 실행 진입점.
 *
 *   pnpm --filter @ethos/core-api batch            # 모든 잡
 *   pnpm --filter @ethos/core-api batch expire-credits reconcile-wallets
 *   pnpm --filter @ethos/core-api batch --list
 *
 * 실패한 잡이 있으면 종료 코드 1로 끝난다 — 스케줄러가 알아챌 수 있어야 한다.
 * 한 잡이 실패해도 나머지는 계속 돈다.
 */
import { fileURLToPath } from 'node:url';
import { loadEnvFile } from '@ethos/db';
import { CommunityDb, CoreDb } from '../db/db.service.js';
import { buildJobs, runJob } from './jobs.js';
import { FieldCrypto } from '../crypto/field-crypto.js';
import { LocalKeyProvider } from '../crypto/key-provider.js';

loadEnvFile();

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const core = new CoreDb();
  const community = new CommunityDb();
  const crypto = new FieldCrypto(await new LocalKeyProvider().dataKey());
  const jobs = buildJobs(core, community, crypto);

  try {
    if (args.includes('--list')) {
      for (const job of jobs) console.log(`${job.name.padEnd(26)} ${job.description}`);
      return;
    }

    const selected = args.length > 0 ? jobs.filter((j) => args.includes(j.name)) : jobs;
    const unknown = args.filter((a) => !jobs.some((j) => j.name === a));
    if (unknown.length > 0) {
      console.error(`unknown job(s): ${unknown.join(', ')}`);
      process.exitCode = 1;
      return;
    }

    let failed = 0;
    for (const job of selected) {
      const result = await runJob(job);
      if (result.ok) {
        console.log(`✓ ${result.name} ${JSON.stringify(result.detail)}`);
      } else {
        failed += 1;
        console.error(`✗ ${result.name} ${result.error}`);
      }
    }
    if (failed > 0) process.exitCode = 1;
  } finally {
    await core.onModuleDestroy();
    await community.onModuleDestroy();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
