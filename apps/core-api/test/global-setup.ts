/**
 * 테스트는 실제 PostgreSQL에 붙는다. 실행마다 같은 결과가 나오도록 시작 전에 비운다.
 * credit_products는 마이그레이션이 심는 기준 데이터이므로 건드리지 않는다.
 */
import pg from 'pg';
import { loadEnvFile } from '@ethos/db';

loadEnvFile();

async function truncate(connectionString: string | undefined, sql: string): Promise<void> {
  if (!connectionString) throw new Error('database url is not set for tests');
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

export async function setup(): Promise<void> {
  await truncate(
    process.env.CORE_DATABASE_URL,
    'TRUNCATE users, tenants, audit_events RESTART IDENTITY CASCADE',
  );
  await truncate(
    process.env.COMMUNITY_DATABASE_URL,
    'TRUNCATE daily_questions RESTART IDENTITY CASCADE',
  );
}
