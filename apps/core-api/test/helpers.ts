import { randomUUID } from 'node:crypto';
import { loadEnvFile } from '@ethos/db';
import { CommunityDb, CoreDb } from '../src/db/db.service.js';
import { FieldCrypto } from '../src/crypto/field-crypto.js';
import { LocalKeyProvider } from '../src/crypto/key-provider.js';

// 테스트 워커는 별도 프로세스라 globalSetup에서 올린 값이 오지 않는다. 여기서 직접 올린다.
loadEnvFile();

/**
 * 테스트는 **소유자 권한**으로 붙는다.
 *
 * 운영에서 앱은 `ethos_app`으로 붙지만(0013), 이 스위트는 앱이 하는 일뿐 아니라
 * 배치가 하는 일(계정 파기, 원장 이관)과 시험 데이터 준비(오늘의 질문 발행)까지
 * 함께 수행한다. 그 작업들은 설계상 앱 권한 밖이므로 소유자로 돌려야 한다.
 *
 * 앱 역할이 실제로 제한되는지는 두 곳에서 따로 검증한다:
 *   - credit.service.test.ts의 `SET LOCAL ROLE ethos_app` 단언
 *   - CI의 "앱 역할 권한 검증" 단계
 * 환경에 CORE_APP_DATABASE_URL이 설정돼 있어도 여기서는 쓰지 않는다.
 */
const ownerUrl = (key: 'CORE_DATABASE_URL' | 'COMMUNITY_DATABASE_URL'): string => {
  const url = process.env[key];
  if (!url) throw new Error(`${key} is not set (tests require owner credentials)`);
  return url;
};

export const core = new CoreDb(ownerUrl('CORE_DATABASE_URL'));
export const community = new CommunityDb(ownerUrl('COMMUNITY_DATABASE_URL'));

/** 모든 테스트가 같은 데이터 키를 쓴다. 파일마다 다르면 서로 쓴 행을 읽지 못한다. */
export const crypto = new FieldCrypto(await new LocalKeyProvider().dataKey());

export async function createUser(): Promise<{ userId: string; tenantId: string }> {
  const suffix = randomUUID();
  const { rows: users } = await core.query<{ id: string }>(
    `INSERT INTO users (email_hash, email_enc, auth_provider)
     VALUES ($1, $2, 'email') RETURNING id`,
    [`hash-${suffix}`, crypto.encrypt(`u-${suffix}@example.com`)],
  );
  const { rows: tenants } = await core.query<{ id: string }>(
    `INSERT INTO tenants (kind, kms_key_id) VALUES ('personal', 'local-test-key') RETURNING id`,
  );
  await core.query(
    `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [tenants[0].id, users[0].id],
  );
  return { userId: users[0].id, tenantId: tenants[0].id };
}

export async function createOrder(userId: string, productId = 'pack_10'): Promise<string> {
  const { rows } = await core.query<{ id: string; credits: number }>(
    `INSERT INTO credit_orders (user_id, product_id, amount_krw, pg_provider, status, paid_at)
     SELECT $1, id, price_krw, 'test-pg', 'paid', now() FROM credit_products WHERE id = $2
     RETURNING id`,
    [userId, productId],
  );
  return rows[0].id;
}

export async function createQuestion(publishDate: string): Promise<string> {
  const { rows } = await community.query<{ id: string }>(
    `INSERT INTO daily_questions (question, question_type, publish_date)
     VALUES ($1, 'identity', $2::date) RETURNING id`,
    ['지금 피하고 있는 대가는 무엇인가요?', publishDate],
  );
  return rows[0].id;
}

export async function closeAll(): Promise<void> {
  await core.pool.end();
  await community.pool.end();
}
