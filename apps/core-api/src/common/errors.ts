/**
 * API 명세의 오류 계약을 타입으로 고정한다.
 * docs/ethos-api-spec.md "공통 규약 > 오류 형식"
 */
import { HttpException } from '@nestjs/common';

export type ErrorCode =
  | 'VALIDATION_FAILED'
  | 'PII_DETECTED'
  | 'UNAUTHENTICATED'
  | 'REAUTH_REQUIRED'
  | 'INSUFFICIENT_CREDITS'
  | 'FORBIDDEN'
  | 'CONSENT_REQUIRED'
  | 'NOT_FOUND'
  | 'ALREADY_EXISTS'
  | 'INVALID_STATE'
  | 'IDEMPOTENCY_CONFLICT'
  | 'SAFETY_LIMITED'
  | 'RATE_LIMITED'
  /** 우리 잘못도 요청자 잘못도 아닌 것. 발급자·모델 같은 바깥이 응답하지 않을 때. */
  | 'UPSTREAM_UNAVAILABLE';

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400,
  PII_DETECTED: 400,
  UNAUTHENTICATED: 401,
  REAUTH_REQUIRED: 401,
  INSUFFICIENT_CREDITS: 402,
  FORBIDDEN: 403,
  CONSENT_REQUIRED: 403,
  NOT_FOUND: 404,
  ALREADY_EXISTS: 409,
  INVALID_STATE: 409,
  IDEMPOTENCY_CONFLICT: 409,
  SAFETY_LIMITED: 422,
  RATE_LIMITED: 429,
  UPSTREAM_UNAVAILABLE: 503,
};

export class ApiError extends HttpException {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super({ error: { code, message, ...(detail ? { detail } : {}) } }, STATUS[code]);
  }
}
