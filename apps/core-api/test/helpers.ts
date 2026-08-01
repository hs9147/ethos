import { randomUUID } from 'node:crypto';
import { CommunityDb, CoreDb } from '../src/db/db.service.js';

export const core = new CoreDb();
export const community = new CommunityDb();

export async function createUser(): Promise<{ userId: string; tenantId: string }> {
  const suffix = randomUUID();
  const { rows: users } = await core.query<{ id: string }>(
    `INSERT INTO users (email_hash, email_enc, auth_provider)
     VALUES ($1, $2, 'email') RETURNING id`,
    [`hash-${suffix}`, Buffer.from(`u-${suffix}@example.com`)],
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
