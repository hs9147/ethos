/**
 * 개발용 시드.
 *
 *   pnpm --filter @ethos/core-api seed [이메일] [크레딧] [--operator=admin|moderator]
 *
 * 오늘의 질문을 발행하고, 지정한 계정에 크레딧을 넣는다.
 * 결제 연동(M5-02) 전까지 제품 흐름을 손으로 따라가 보려면 이 둘이 필요하다.
 *
 * production에서는 실행 자체를 거부한다 — 시드가 운영 데이터에 섞이면
 * 실제 결제 없이 생긴 크레딧이 원장에 남는다.
 */
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadEnvFile } from '@ethos/db';
import { CommunityDb, CoreDb } from '../db/db.service.js';

loadEnvFile();
import { AuthService } from '../auth/auth.service.js';
import { FieldCrypto } from '../crypto/field-crypto.js';
import { LocalKeyProvider } from '../crypto/key-provider.js';
import { DevIdentityProvider } from '../auth/identity-provider.js';

/** 하루에 하나이므로 날짜가 겹치면 건너뛴다. */
const QUESTIONS: Array<{ text: string; type: string }> = [
  { text: '지금 피하고 있는 대가는 무엇인가요?', type: 'tradeoff' },
  { text: '올해 가장 되돌리고 싶은 결정은 무엇인가요?', type: 'counterfactual' },
  { text: '남들이 모르는 당신의 기준은 무엇인가요?', type: 'identity' },
];

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('seed must not run in production');
  }

  const args = process.argv.slice(2);
  const operatorArg = args.find((a) => a.startsWith('--operator'));
  const positional = args.filter((a) => !a.startsWith('--'));

  const email = positional[0] ?? 'founder@example.com';
  const credits = Number(positional[1] ?? 30);
  // 첫 운영자를 만들 다른 방법이 없다 — 권한 부여 API 자체가 운영자를 요구한다.
  // 이 스크립트는 production에서 실행이 거부되므로 여기 두는 것이 가장 안전하다.
  const operatorRole = operatorArg ? (operatorArg.split('=')[1] ?? 'admin') : null;
  if (operatorRole && !['moderator', 'admin'].includes(operatorRole)) {
    throw new Error(`unknown operator role: ${operatorRole}`);
  }

  const core = new CoreDb(process.env.CORE_DATABASE_URL);
  const community = new CommunityDb(process.env.COMMUNITY_DATABASE_URL);

  try {
    // 오늘부터 며칠치 질문을 발행한다.
    let published = 0;
    for (const [offset, question] of QUESTIONS.entries()) {
      const { rowCount } = await community.query(
        `INSERT INTO daily_questions (question, question_type, publish_date)
         VALUES ($1, $2, current_date + ($3 || ' days')::interval)
         ON CONFLICT (publish_date) DO NOTHING`,
        [question.text, question.type, offset],
      );
      published += rowCount ?? 0;
    }
    console.log(`오늘의 질문 ${published}건 발행 (이미 있으면 건너뜀)`);

    // 계정을 만들고 크레딧을 넣는다. 결제를 거치지 않았음을 원장 사유에 남긴다.
    const auth = new AuthService(core, new FieldCrypto(await new LocalKeyProvider().dataKey()));
    const userId = await auth.provision('dev', `dev:${email}`, email);

    const { rows: orders } = await core.query<{ id: string }>(
      `INSERT INTO credit_orders (user_id, product_id, amount_krw, pg_provider, status, paid_at)
       SELECT $1, id, price_krw, 'dev-seed', 'paid', now() FROM credit_products WHERE id = 'pack_30'
       RETURNING id`,
      [userId],
    );
    await core.query(
      `INSERT INTO credit_transactions
         (user_id, kind, amount, order_id, idempotency_key, reason, expires_at)
       VALUES ($1, 'purchase', $2, $3, $4, 'dev seed (not a real payment)',
               now() + interval '12 months')`,
      [userId, credits, orders[0].id, `seed-${randomUUID()}`],
    );
    await core.query(
      `INSERT INTO credit_wallets (user_id, balance) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET balance = credit_wallets.balance + $2`,
      [userId, credits],
    );

    if (operatorRole) {
      await core.query(
        `INSERT INTO operators (user_id, role) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET role = EXCLUDED.role, revoked_at = NULL`,
        [userId, operatorRole],
      );
    }

    console.log(`계정 준비: ${email} (${userId})`);
    console.log(`크레딧 ${credits} 지급`);
    if (operatorRole) console.log(`운영자 권한 ${operatorRole} 부여`);
    console.log('');
    console.log('로그인:');
    console.log(
      `  curl -c /tmp/ethos.txt -X POST localhost:3000/v1/auth/login \\\n` +
        `    -H 'content-type: application/json' -d '{"code":"${email}"}'`,
    );
  } finally {
    await core.onModuleDestroy();
    await community.onModuleDestroy();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // 시드는 소유자 권한이 필요하다 (오늘의 질문 발행, 원장 직접 기록).
  new DevIdentityProvider();
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
