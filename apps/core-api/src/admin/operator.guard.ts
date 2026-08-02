/**
 * 운영자 경계.
 *
 * 일반 사용자 인증(AuthGuard)을 통과한 뒤 한 겹 더 확인한다.
 * 운영자 여부는 요청마다 DB에서 확인한다 — 권한 회수가 즉시 반영되어야 하기 때문이다.
 * 세션에 캐시하면 회수한 운영자가 세션 만료까지 남는다.
 */
import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiError } from '../common/errors.js';
import { CoreDb } from '../db/db.service.js';
import type { AuthedRequest } from '../auth/auth.guard.js';

export type OperatorRole = 'moderator' | 'admin';

const OPERATOR_KEY = 'ethos:operator';

/** 이 핸들러는 운영자만 호출할 수 있다. 역할을 지정하면 그 이상만 통과한다. */
export const RequireOperator = (role: OperatorRole = 'moderator') =>
  SetMetadata(OPERATOR_KEY, role);

export interface OperatorContext {
  userId: string;
  role: OperatorRole;
}

export interface OperatorRequest extends AuthedRequest {
  operator?: OperatorContext;
}

/** admin은 moderator가 할 수 있는 일을 모두 할 수 있다. */
const RANK: Record<OperatorRole, number> = { moderator: 1, admin: 2 };

@Injectable()
export class OperatorGuard implements CanActivate {
  constructor(
    @Inject(CoreDb) private readonly db: CoreDb,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<OperatorRole>(OPERATOR_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) return true;

    const request = context.switchToHttp().getRequest<OperatorRequest>();
    if (!request.auth) throw new ApiError('UNAUTHENTICATED', '인증이 필요합니다.');

    const { rows } = await this.db.query<{ role: OperatorRole }>(
      'SELECT role FROM operators WHERE user_id = $1 AND revoked_at IS NULL',
      [request.auth.userId],
    );
    // 권한이 없다는 사실 자체를 알려 주지 않는다. 운영 화면의 존재를 노출하지 않기 위해서다.
    if (rows.length === 0) throw new ApiError('NOT_FOUND', '요청한 리소스를 찾을 수 없습니다.');
    if (RANK[rows[0].role] < RANK[required]) {
      throw new ApiError('FORBIDDEN', '이 작업에는 더 높은 권한이 필요합니다.');
    }

    request.operator = { userId: request.auth.userId, role: rows[0].role };
    return true;
  }
}

export const Operator = createParamDecorator(
  (_: unknown, context: ExecutionContext): OperatorContext => {
    const request = context.switchToHttp().getRequest<OperatorRequest>();
    if (!request.operator) throw new ApiError('FORBIDDEN', '운영자 권한이 필요합니다.');
    return request.operator;
  },
);
