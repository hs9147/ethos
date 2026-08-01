/**
 * 임시 사용자 식별.
 *
 * 정식 인증(OIDC 세션 + HttpOnly 쿠키)은 M2-04에서 붙는다. 그때까지 로컬·테스트
 * 편의를 위해 헤더에서 사용자 ID를 읽는다.
 *
 * 프로덕션 가드: NODE_ENV=production에서는 동작을 거부한다. 인증 모듈 없이
 * 배포되는 사고를 코드가 막는다.
 */
import { ApiError } from './errors.js';

export function requireUser(headerValue?: string): string {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('header-based user identification must be replaced before production (M2-04)');
  }
  if (!headerValue) throw new ApiError('UNAUTHENTICATED', '인증이 필요합니다.');
  return headerValue;
}
