/**
 * 계정 준비와 서버 세션.
 *
 * 신원 확인은 IdentityProvider가, 그 뒤의 모든 것은 여기가 담당한다.
 * 가입 시 개인 테넌트·서비스 동의·커뮤니티 매핑까지 한 트랜잭션에서 만든다 —
 * 어느 하나라도 없으면 사용자는 아무것도 할 수 없기 때문이다.
 */
import { createHash, randomBytes, createHmac } from 'node:crypto';
import type pg from 'pg';
import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { CoreDb } from '../db/db.service.js';
import { FieldCrypto, FieldCryptoToken } from '../crypto/field-crypto.js';
import type { IdentityProvider } from './identity-provider.js';
import type { BearerVerifier } from './oidc.verifier.js';

/** 세션 수명. 슬라이딩 만료로 활동 중에는 연장된다. */
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** 재인증 유효 시간. 민감 작업은 이 안에 재인증한 세션만 통과한다 (API 명세). */
export const REAUTH_WINDOW_MS = 10 * 60 * 1000;

export interface AuthContext {
  userId: string;
  tenantId: string;
  communityMemberId: string;
  sessionId: string;
  reauthAt: Date | null;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(CoreDb) private readonly db: CoreDb,
    @Inject(FieldCryptoToken) private readonly crypto: FieldCrypto,
  ) {}

  /**
   * 로그인. 신원을 확인하고, 처음이면 계정을 만들고, 세션을 발급한다.
   * 반환되는 토큰은 이 순간에만 존재한다 — 저장은 해시로만 한다.
   */
  async login(
    provider: IdentityProvider,
    code: string,
    meta: { ipHash?: string; userAgentHash?: string } = {},
  ): Promise<{ token: string; context: AuthContext }> {
    const identity = await provider.verify(code).catch(() => {
      throw new ApiError('UNAUTHENTICATED', '신원 확인에 실패했습니다.');
    });

    const userId = await this.provision(identity.provider, identity.subject, identity.email);
    const token = randomBytes(32).toString('base64url');

    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO auth_sessions (user_id, token_hash, expires_at, reauth_at, ip_hash, user_agent_hash)
       VALUES ($1, $2, now() + $3::interval, now(), $4, $5) RETURNING id`,
      [
        userId,
        hashToken(token),
        `${Math.floor(SESSION_TTL_MS / 1000)} seconds`,
        meta.ipHash ?? null,
        meta.userAgentHash ?? null,
      ],
    );

    await this.audit(userId, 'login', 'auth_session', rows[0].id);
    const context = await this.contextFor(userId, rows[0].id);
    return { token, context };
  }

  /**
   * 계정 준비. 이미 연결된 신원이면 그 사용자를 돌려주고, 처음이면 만든다.
   *
   * 개인 테넌트를 함께 만드는 이유: 모든 도메인 데이터가 예외 없이 테넌트 아래
   * 존재해야 하므로(데이터 모델), 테넌트 없는 사용자는 존재할 수 없다.
   */
  async provision(provider: string, subject: string, email: string): Promise<string> {
    return this.db.tx(async (client) => {
      const { rows: linked } = await client.query<{ user_id: string }>(
        'SELECT user_id FROM identity_links WHERE provider = $1 AND subject = $2',
        [provider, subject],
      );
      if (linked.length > 0) {
        await this.refreshEmail(client, linked[0].user_id, email);
        return linked[0].user_id;
      }

      const { rows: users } = await client.query<{ id: string }>(
        `INSERT INTO users (email_hash, email_enc, auth_provider)
         VALUES ($1, $2, $3)
         ON CONFLICT (email_hash) DO UPDATE SET auth_provider = users.auth_provider
         RETURNING id`,
        [hashEmail(email), this.crypto.encrypt(email), provider],
      );
      const userId = users[0].id;

      await client.query(
        'INSERT INTO identity_links (user_id, provider, subject) VALUES ($1, $2, $3)',
        [userId, provider, subject],
      );

      // 개인 테넌트. 이미 있으면 만들지 않는다 (다른 공급자로 재로그인하는 경우).
      const { rows: existingTenant } = await client.query<{ tenant_id: string }>(
        `SELECT tm.tenant_id FROM tenant_members tm
           JOIN tenants t ON t.id = tm.tenant_id
          WHERE tm.user_id = $1 AND t.kind = 'personal' AND tm.removed_at IS NULL`,
        [userId],
      );
      if (existingTenant.length === 0) {
        const { rows: tenants } = await client.query<{ id: string }>(
          `INSERT INTO tenants (kind, kms_key_id) VALUES ('personal', $1) RETURNING id`,
          [process.env.KMS_KEY_ID ?? 'local-dev-key'],
        );
        await client.query(
          `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'owner')`,
          [tenants[0].id, userId],
        );
      }

      // 서비스 제공 동의. 장기 기억·모델 개선 동의는 분리되어 있으며 기본은 미동의다.
      await client.query(
        `INSERT INTO consents (user_id, purpose, data_scope, version)
         VALUES ($1, 'service', ARRAY['account','conversation'], 'v1')
         ON CONFLICT (user_id, purpose) WHERE revoked_at IS NULL DO NOTHING`,
        [userId],
      );

      // 커뮤니티 신원 매핑 (ADR-0003). Community DB에는 이 id만 넘어간다.
      await client.query(
        `INSERT INTO community_member_map (user_id, display_name_enc)
         VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING`,
        [userId, this.crypto.encrypt('익명')],
      );

      return userId;
    });
  }

  /** 쿠키의 토큰을 컨텍스트로 바꾼다. 만료·폐기된 세션은 통과하지 못한다. */
  async resolve(token: string): Promise<AuthContext> {
    const { rows } = await this.db.query<{ id: string; user_id: string }>(
      `UPDATE auth_sessions
          SET last_seen_at = now(),
              expires_at = now() + $2::interval
        WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()
        RETURNING id, user_id`,
      [hashToken(token), `${Math.floor(SESSION_TTL_MS / 1000)} seconds`],
    );
    if (rows.length === 0) throw new ApiError('UNAUTHENTICATED', '세션이 만료되었습니다.');
    return this.contextFor(rows[0].user_id, rows[0].id);
  }

  /** 민감 작업 게이트. 재인증이 오래됐으면 401 REAUTH_REQUIRED. */
  assertFreshAuth(context: AuthContext, now = new Date()): void {
    const reauth = context.reauthAt?.getTime() ?? 0;
    if (now.getTime() - reauth > REAUTH_WINDOW_MS) {
      throw new ApiError('REAUTH_REQUIRED', '이 작업에는 재인증이 필요합니다.');
    }
  }

  async markReauthenticated(sessionId: string): Promise<void> {
    await this.db.query('UPDATE auth_sessions SET reauth_at = now() WHERE id = $1', [sessionId]);
  }

  /**
   * 대리 호출의 주체를 우리 사용자로 푼다 (A2A).
   *
   * **계정을 만들지 않는다.** 로그인 경로와 달리 `provision()`을 부르지 않는다 —
   * 처음 보는 신원이 대리 호출로 들어왔다면 그건 가입이 아니라 **가입한 적 없는
   * 사람의 결정 세션을 열려는 것**이다. 크레딧도 기억도 없는 계정이 조용히 생긴다.
   *
   * 세션도 만들지 않는다. 대리 호출은 매 요청이 토큰으로 서며, 우리 쪽 세션 수명과
   * 발급자의 토큰 수명이 따로 노는 상태를 만들지 않는다.
   */
  async resolveBearer(
    verifier: BearerVerifier,
    token: string,
  ): Promise<{ userId: string; tenantId: string; issuer: string; subject: string }> {
    const { provider, subject } = await verifier.verifyBearer(token);

    const { rows } = await this.db.query<{ user_id: string; tenant_id: string }>(
      `SELECT il.user_id, tm.tenant_id
         FROM identity_links il
         JOIN tenant_members tm ON tm.user_id = il.user_id AND tm.removed_at IS NULL
         JOIN tenants t ON t.id = tm.tenant_id AND t.kind = 'personal'
        WHERE il.provider = $1 AND il.subject = $2`,
      [provider, subject],
    );
    // 검증은 통과했지만 우리가 모르는 사람이다. 사유는 구분하지 않는다.
    if (rows.length === 0) throw new ApiError('UNAUTHENTICATED', '인증에 실패했습니다.');

    // **신원을 함께 돌려준다.** society 원장은 `party_id`가 아니라 `(issuer, subject)`로
    // 사람을 찾는다(IR-9 ①) — 여기서 버리면 A2A가 그 값을 다시 구할 자리가 없다.
    return {
      userId: rows[0].user_id,
      tenantId: rows[0].tenant_id,
      issuer: provider,
      subject,
    };
  }

  /**
   * 재인증. 민감 작업 직전에 "지금 이 사람이 맞는가"를 다시 확인한다.
   *
   * **새 세션을 만들지 않는다.** 로그인으로 대신하면 쓰던 세션이 갈아엎히므로,
   * 사용자는 하던 일을 잃고 화면은 처음부터 다시 시작한다. 여기서 올리는 것은
   * 지금 세션의 `reauth_at` 하나다.
   *
   * **계정을 만들지 않는다.** 로그인 경로와 달리 `provision()`을 부르지 않는다 —
   * 재인증은 이미 있는 신원을 확인하는 것이지 새로 만드는 것이 아니다.
   *
   * 확인한 신원이 지금 로그인한 사용자와 **같아야** 한다. 다르면 남의 자격증명으로
   * 내 세션의 민감 작업 문을 여는 셈이 된다. 실패 사유는 구분하지 않는다 —
   * "코드가 틀렸다"와 "남의 코드다"를 나눠 주면 계정 존재 여부가 새어 나간다.
   */
  async reauthenticate(
    provider: IdentityProvider,
    context: AuthContext,
    code: string,
  ): Promise<Date> {
    const failed = () => new ApiError('UNAUTHENTICATED', '재인증에 실패했습니다.');

    const identity = await provider.verify(code).catch(() => {
      throw failed();
    });

    const { rows: linked } = await this.db.query<{ user_id: string }>(
      'SELECT user_id FROM identity_links WHERE provider = $1 AND subject = $2',
      [identity.provider, identity.subject],
    );
    if (linked.length === 0 || linked[0].user_id !== context.userId) throw failed();

    const { rows } = await this.db.query<{ reauth_at: Date }>(
      `UPDATE auth_sessions SET reauth_at = now()
        WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now()
        RETURNING reauth_at`,
      [context.sessionId, context.userId],
    );
    if (rows.length === 0) throw failed();

    await this.audit(context.userId, 'reauth', 'auth_session', context.sessionId);
    return rows[0].reauth_at;
  }

  async logout(token: string): Promise<void> {
    await this.db.query(
      'UPDATE auth_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL',
      [hashToken(token)],
    );
  }

  /** 만료 세션 정리 배치. */
  async sweepExpired(): Promise<number> {
    const { rowCount } = await this.db.query(
      'DELETE FROM auth_sessions WHERE expires_at < now() - interval \'30 days\'',
    );
    return rowCount ?? 0;
  }

  /**
   * 재로그인 때 메일 주소를 맞춘다.
   *
   * 발급자에서 주소를 바꿔도 우리가 모르면 회고 리마인드가 옛 주소로 간다(ADR-0014).
   * 클레임은 로그인 시점에만 오므로 갱신할 수 있는 자리도 여기뿐이다.
   *
   * **다른 계정이 이미 그 주소를 쓰고 있으면 갱신하지 않는다.** `email_hash`는 UNIQUE라
   * 덮어쓰면 제약 위반으로 로그인 자체가 실패한다. 그건 계정 병합 상황이고 로그인
   * 경로가 조용히 처리할 일이 아니다 — 옛 주소를 남긴 채 로그인은 통과시키고,
   * 병합은 사람이 판단하게 둔다.
   */
  private async refreshEmail(client: pg.PoolClient, userId: string, email: string): Promise<void> {
    const hash = hashEmail(email);
    const { rowCount } = await client.query(
      `UPDATE users SET email_hash = $2, email_enc = $3
        WHERE id = $1 AND email_hash <> $2
          AND NOT EXISTS (SELECT 1 FROM users other WHERE other.email_hash = $2)`,
      [userId, hash, this.crypto.encrypt(email)],
    );
    // 감사 기록은 같은 트랜잭션에 넣는다. 밖에서 쓰면 롤백된 갱신이 기록에 남는다.
    if (rowCount) {
      await client.query(
        `INSERT INTO audit_events (actor_id, actor_kind, action, object_kind, object_id)
         VALUES ($1, 'user', 'email_updated', 'user', $1)`,
        [userId],
      );
    }
  }

  private async contextFor(userId: string, sessionId: string): Promise<AuthContext> {
    const { rows } = await this.db.query<{
      tenant_id: string;
      community_member_id: string;
      reauth_at: Date | null;
    }>(
      `SELECT tm.tenant_id, cm.community_member_id, s.reauth_at
         FROM tenant_members tm
         JOIN tenants t ON t.id = tm.tenant_id AND t.kind = 'personal'
         JOIN community_member_map cm ON cm.user_id = tm.user_id
         JOIN auth_sessions s ON s.id = $2
        WHERE tm.user_id = $1 AND tm.removed_at IS NULL`,
      [userId, sessionId],
    );
    if (rows.length === 0) throw new ApiError('UNAUTHENTICATED', '계정 준비가 완료되지 않았습니다.');
    return {
      userId,
      tenantId: rows[0].tenant_id,
      communityMemberId: rows[0].community_member_id,
      sessionId,
      reauthAt: rows[0].reauth_at,
    };
  }

  private async audit(
    userId: string,
    action: string,
    objectKind: string,
    objectId: string,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO audit_events (actor_id, actor_kind, action, object_kind, object_id)
       VALUES ($1, 'user', $2, $3, $4)`,
      [userId, action, objectKind, objectId],
    );
  }
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * 이메일 조회용 해시. 무작위 대입을 늦추기 위해 서버 비밀을 섞는다.
 * 비밀이 바뀌면 기존 해시로는 조회할 수 없으므로 로테이션에는 재계산이 필요하다.
 */
function hashEmail(email: string): string {
  const secret = process.env.EMAIL_HASH_SECRET ?? 'local-dev-email-secret';
  return createHmac('sha256', secret).update(email.trim().toLowerCase()).digest('hex');
}
