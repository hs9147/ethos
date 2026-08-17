/**
 * API 클라이언트.
 *
 * 세션은 httpOnly 쿠키다. 토큰을 자바스크립트가 들고 있지 않으므로 `credentials: 'include'`만
 * 붙이면 되고, XSS로 토큰이 새어 나갈 경로가 없다.
 *
 * 서버의 오류 계약(`{ error: { code, message } }`)을 그대로 던진다 — 화면이 코드로
 * 분기할 수 있어야 하기 때문이다. 특히 `INSUFFICIENT_CREDITS`와 `PII_DETECTED`는
 * "실패"가 아니라 사용자가 다음에 할 일이 있는 상태다.
 */

export interface ApiErrorBody {
  code: string;
  message: string;
  detail?: Record<string, unknown>;
}

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly detail?: Record<string, unknown>,
    readonly status?: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
  });

  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;

  if (!response.ok) {
    const error = (payload?.error ?? {}) as ApiErrorBody;
    throw new ApiError(
      error.code ?? 'UNKNOWN',
      error.message ?? '요청을 처리하지 못했습니다.',
      error.detail,
      response.status,
    );
  }
  return payload as T;
}

const get = <T>(path: string) => request<T>(path);
const post = <T>(path: string, body?: unknown, headers?: Record<string, string>) =>
  request<T>(path, {
    method: 'POST',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(headers ? { headers } : {}),
  });
const patch = <T>(path: string, body: unknown) =>
  request<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
const del = <T>(path: string) => request<T>(path, { method: 'DELETE' });

export interface DailyQuestion {
  id: string;
  question: string;
  question_type: string;
  publish_date: string;
}

export interface FeedAnswer {
  id: string;
  body: string;
  display_name: string;
  vote_count: number;
  created_at: string;
}

export interface Issued {
  kind: 'question' | 'interim_summary' | 'complete';
  text?: string;
  stage?: string;
  /** 서버가 내는 이름 그대로다. `question_type`으로 적혀 있었고 그 값은 늘 비어 있었다. */
  questionType?: string;
  reason?: string;
}

export interface DecisionSummary {
  id: string;
  title: string;
  status: string;
  created_at: string;
  review_date: string | null;
  review_count: number;
  review_due: boolean;
}

export interface DecisionDetail {
  id: string;
  title: string;
  statement: string | null;
  status: string;
  review_date: string | null;
  reviews: Array<{
    id: string;
    went_well: string | null;
    differed: string | null;
    next_check: string | null;
    reviewed_at: string;
  }>;
}

export interface Consent {
  purpose: string;
  granted_at: string | null;
  revoked_at: string | null;
}

export interface ExportRecord {
  id: string;
  status: string;
  requested_at: string;
  ready_at: string | null;
  expires_at: string | null;
  byte_size: number | null;
}

export interface Report {
  report_id: string;
  answer_id: string;
  reason: string;
  detail: string | null;
  status: string;
  created_at: string;
  body: string;
  answer_status: string;
  vote_count: number;
}

export interface QueuedQuestion {
  id: string;
  question: string;
  question_type: string;
  publish_date: string;
  answer_count: number;
}

export interface QuestionQueue {
  /** 오늘부터 연속으로 채워진 날 수. 0이면 오늘 무료 기능이 멈춰 있다. */
  depth: number;
  first_gap: string | null;
  questions: QueuedQuestion[];
}

export interface QualityMetrics {
  questions_asked: number;
  answered: number;
  skipped: number;
  fallback_rate: number;
  duplicate_rate: number;
  usefulness_avg: number | null;
  by_stage: Array<{ stage: string; asked: number; answered: number }>;
  safety_events: Array<{ risk_level: string; count: number }>;
}

export type InterviewCode = 'C1' | 'C2' | 'C3' | 'C4' | 'C5';

export interface InterviewAnswer {
  code: InterviewCode;
  question: string;
  answer: string;
  asked_at: string;
}

/** 주관자에게 넘어가는 기록. **판정 필드가 없는 것이 이 타입의 요점이다.** */
export interface InterviewRecord {
  id: string;
  agent_name: string;
  started_at: string;
  closed_at: string | null;
  /** 물은 것만 들어 있다. 이 목록이 곧 검증 범위다. */
  answers: InterviewAnswer[];
}

export interface InterviewSummary {
  id: string;
  agent_name: string;
  started_at: string;
  closed_at: string | null;
  asked: number;
}

export type MemoryScope = 'all' | 'family_business' | 'this_case';

export interface Memory {
  id: string;
  kind: string;
  summary: string;
  scope: MemoryScope;
  status: string;
  source: string;
  used_count: number;
  approved_at: string | null;
  /** null이면 기한 없음. 지났으면 회상에서 빠진 상태다. */
  expires_at: string | null;
  created_at: string;
}

/** 세션 엔드포인트는 질문과 진행 상황을 함께 준다. */
export interface Turn {
  issued: Issued;
  progress: { stage: string; asked: number };
  /** 전문영역 신호가 있을 때만. 대화는 이어진다. */
  notice?: string;
}

export const api = {
  me: () =>
    get<{ user_id: string; tenant_id: string; reauth_required_for_sensitive: boolean }>(
      '/v1/auth/me',
    ),
  login: (code: string) => post<{ user_id: string }>('/v1/auth/login', { code }),
  logout: () => post<void>('/v1/auth/logout'),
  /** 민감 작업 앞의 REAUTH_REQUIRED를 여는 문. 세션은 그대로 유지된다. */
  reauth: (code: string) => post<{ valid_until: string }>('/v1/auth/reauth', { code }),

  consents: () => get<{ consents: Consent[] }>('/v1/consents'),
  setConsent: (purpose: string, granted: boolean) =>
    request<{ purpose: string; granted: boolean }>(`/v1/consents/${purpose}`, {
      method: 'PUT',
      body: JSON.stringify({ granted }),
    }),

  requestExport: () => post<ExportRecord>('/v1/exports'),
  exportStatus: (id: string) => get<ExportRecord>(`/v1/exports/${id}`),
  downloadExport: (id: string) => get<unknown>(`/v1/exports/${id}/download`),
  deleteAccount: (communityAnswers: 'delete' | 'detach') =>
    request<{ status: string; purge_after: string; community_answers_affected: number }>('/v1/me', {
      method: 'DELETE',
      body: JSON.stringify({ community_answers: communityAnswers }),
    }),

  today: () => get<{ question: DailyQuestion; answer_count: number }>('/v1/community/today'),
  writeAnswer: (input: { question_id: string; body: string; share: boolean; display_name?: string }) =>
    post<{ answer_id: string; shared: boolean }>('/v1/community/answers', input),
  feed: (questionId: string, sort: 'top' | 'recent') =>
    get<{ answers: FeedAnswer[] }>(`/v1/community/questions/${questionId}/answers?sort=${sort}`),
  vote: (answerId: string) =>
    request<{ vote_count: number }>(`/v1/community/answers/${answerId}/vote`, { method: 'PUT' }),

  wallet: () => get<{ balance: number }>('/v1/credits/wallet'),

  cases: () => get<{ cases: DecisionSummary[] }>('/v1/decision-cases'),
  caseDetail: (caseId: string) => get<DecisionDetail>(`/v1/decision-cases/${caseId}`),
  review: (caseId: string, input: { went_well: string; differed: string; next_check: string }) =>
    post<{ review_id: string }>(`/v1/decision-cases/${caseId}/reviews`, { kind: 'light', ...input }),

  memories: () => get<{ memories: Memory[] }>('/v1/memories'),
  proposeMemory: (summary: string) => post<Memory>('/v1/memories', { kind: 'principle', summary }),
  approveMemory: (id: string, scope: MemoryScope) =>
    post<Memory>(`/v1/memories/${id}/approve`, { scope }),
  rejectMemory: (id: string) => post<{ status: string }>(`/v1/memories/${id}/reject`),
  /** `expires_at: ''`는 기한 해제다 — 서버 계약이 그렇다. */
  updateMemory: (id: string, changes: { summary?: string; scope?: MemoryScope; expires_at?: string }) =>
    patch<Memory>(`/v1/memories/${id}`, changes),
  deleteMemory: (id: string) => del<{ status: string }>(`/v1/memories/${id}`),

  /**
   * 운영 API. 권한이 없으면 403이 아니라 **404**가 온다 — 운영 화면의 존재 자체를
   * 노출하지 않기 위해서다. 그래서 화면은 플래그를 묻지 않고 직접 불러 본다.
   */
  adminQuestionQueue: (days = 14) =>
    get<QuestionQueue>(`/v1/admin/community/questions?days=${days}`),
  adminScheduleQuestion: (input: {
    question: string;
    question_type: string;
    publish_date: string;
  }) => post<{ id: string }>('/v1/admin/community/questions', input),
  adminCancelQuestion: (id: string) =>
    post<{ status: string }>(`/v1/admin/community/questions/${id}/cancel`),
  adminReports: (status = 'open') =>
    get<{ reports: Report[] }>(`/v1/admin/moderation/reports?status=${status}`),
  adminModerate: (
    answerId: string,
    input: { action: 'hide' | 'remove' | 'restore' | 'dismiss'; note?: string; report_id?: string },
  ) => post<{ status: string }>(`/v1/admin/moderation/answers/${answerId}`, input),
  adminQuality: (days = 30) => get<QualityMetrics>(`/v1/admin/quality/questions?days=${days}`),

  /**
   * ANS 공인 인터뷰. **판정을 보내는 호출이 없다** — 합격·불합격을 넣을 자리가
   * 요청에도 응답에도 없다 (docs/ans-review-role.md B1).
   */
  interviewTopics: () => get<{ topics: Record<InterviewCode, string> }>(
    '/v1/admin/ans-interviews/topics',
  ),
  interviews: () => get<{ interviews: InterviewSummary[] }>('/v1/admin/ans-interviews'),
  openInterview: (agentName: string) =>
    post<InterviewRecord>('/v1/admin/ans-interviews', { agent_name: agentName }),
  interview: (id: string) => get<InterviewRecord>(`/v1/admin/ans-interviews/${id}`),
  recordAnswer: (id: string, input: { code: InterviewCode; question: string; answer: string }) =>
    post<InterviewRecord>(`/v1/admin/ans-interviews/${id}/answers`, input),
  removeAnswer: (id: string, code: InterviewCode) =>
    del<InterviewRecord>(`/v1/admin/ans-interviews/${id}/answers/${code}`),
  closeInterview: (id: string) => post<InterviewRecord>(`/v1/admin/ans-interviews/${id}/close`),

  createCase: (title: string) => post<{ id: string }>('/v1/decision-cases', { title }),
  startSession: (caseId: string, mode: 'quick' | 'deep', idempotencyKey: string) =>
    post<{ session_id: string; credits_consumed: number; wallet_balance: number }>(
      `/v1/decision-cases/${caseId}/sessions`,
      { mode },
      { 'idempotency-key': idempotencyKey },
    ),
  openSession: (sessionId: string) => post<Turn>(`/v1/sessions/${sessionId}/open`),
  /** 중간 요약 확정. 요약이 걸려 있을 때만 받는다. */
  checkpoint: (sessionId: string, summary: string) =>
    post<Turn>(`/v1/sessions/${sessionId}/checkpoint`, { summary }),
  answer: (sessionId: string, answer: string) =>
    post<Turn>(`/v1/sessions/${sessionId}/answers`, { answer }),
  explanation: (sessionId: string) =>
    get<{ questions: Array<{ stage: string; question_type: string; why: string }> }>(
      `/v1/sessions/${sessionId}/explanation`,
    ),
  commit: (caseId: string, statement: string, reviewDate: string) =>
    post<{ id: string }>(`/v1/decision-cases/${caseId}/commit`, {
      statement,
      payload: {},
      review_date: reviewDate,
    }),
};
