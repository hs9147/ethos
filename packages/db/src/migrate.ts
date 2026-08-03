/**
 * 마이그레이션 러너.
 *
 * 개발 원칙 §4: 스키마는 마이그레이션 파일로만 바꾼다. 수동 DDL은 금지다.
 * Core DB와 Community DB는 별도 연결로 각각 마이그레이션한다 (ADR-0003).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadEnvFile } from './env.js';

loadEnvFile();

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = join(here, '..', 'migrations');

export type DbName = 'core' | 'community';

export function connectionString(db: DbName): string {
  const key = db === 'core' ? 'CORE_DATABASE_URL' : 'COMMUNITY_DATABASE_URL';
  const url = process.env[key];
  if (!url) throw new Error(`${key} is not set`);
  return url;
}

async function ensureMigrationTable(client: pg.Client): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

function migrationFiles(db: DbName): string[] {
  return readdirSync(join(MIGRATIONS_ROOT, db))
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

export async function migrate(db: DbName, log = console.log): Promise<number> {
  const client = new pg.Client({ connectionString: connectionString(db) });
  await client.connect();
  try {
    await ensureMigrationTable(client);
    const { rows } = await client.query<{ version: string }>('SELECT version FROM schema_migrations');
    const applied = new Set(rows.map((r) => r.version));

    let count = 0;
    for (const file of migrationFiles(db)) {
      if (applied.has(file)) continue;
      const sql = readFileSync(join(MIGRATIONS_ROOT, db, file), 'utf8');
      // 마이그레이션 1개 = 트랜잭션 1개. 실패하면 부분 적용이 남지 않는다.
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${db}/${file} failed: ${(err as Error).message}`);
      }
      log(`  applied ${db}/${file}`);
      count += 1;
    }
    return count;
  } finally {
    await client.end();
  }
}

/** 개발·테스트 전용. 스키마를 통째로 비운다. */
export async function reset(db: DbName): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('reset is not allowed in production');
  }
  const client = new pg.Client({ connectionString: connectionString(db) });
  await client.connect();
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const shouldReset = process.argv.includes('--reset');
  for (const db of ['core', 'community'] as const) {
    if (shouldReset) {
      await reset(db);
      console.log(`reset ${db}`);
    }
    const n = await migrate(db);
    console.log(`${db}: ${n} migration(s) applied`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
