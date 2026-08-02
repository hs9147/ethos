/**
 * Core DB / Community DB 연결.
 *
 * ADR-0003: 두 저장소는 물리적으로 분리된다. 여기서도 풀을 분리해 두고,
 * Community 질의가 Core 풀을 쓰지 않도록 서비스 계층에서 주입 대상을 나눈다.
 * 두 풀에 걸친 트랜잭션은 존재하지 않는다 (분산 트랜잭션 금지).
 *
 * 연결 주체는 소유자가 아니라 `ethos_app` 역할이어야 한다 (마이그레이션 0013).
 * 그래야 원장 추가 전용·감사 불변이 테스트가 아니라 런타임에서 강제된다.
 * `*_APP_DATABASE_URL`이 있으면 그것을 쓰고, 없으면 소유자 URL로 떨어진다 —
 * 로컬 편의를 위한 폴백이며 운영에서는 앱 URL을 반드시 준다.
 */
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import pg from 'pg';

export type Queryable = Pick<pg.PoolClient, 'query'>;

@Injectable()
export class CoreDb implements OnModuleDestroy {
  readonly pool: pg.Pool;

  constructor(
    connectionString = process.env.CORE_APP_DATABASE_URL ?? process.env.CORE_DATABASE_URL,
  ) {
    if (!connectionString) throw new Error('CORE_DATABASE_URL is not set');
    this.pool = new pg.Pool({ connectionString, max: 10 });
  }

  query<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: unknown[]) {
    return this.pool.query<R>(text, params);
  }

  /** 단일 트랜잭션. 콜백이 던지면 롤백한다. */
  async tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}

@Injectable()
export class CommunityDb implements OnModuleDestroy {
  readonly pool: pg.Pool;

  constructor(
    connectionString = process.env.COMMUNITY_APP_DATABASE_URL ??
      process.env.COMMUNITY_DATABASE_URL,
  ) {
    if (!connectionString) throw new Error('COMMUNITY_DATABASE_URL is not set');
    this.pool = new pg.Pool({ connectionString, max: 10 });
  }

  query<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: unknown[]) {
    return this.pool.query<R>(text, params);
  }

  async tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
