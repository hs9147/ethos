/**
 * Vertex AI 어댑터 (Gemini).
 *
 * 인증은 ADC에 맡긴다 — 자격증명 파일, 서비스 계정 키, 워크로드 아이덴티티, 메타데이터
 * 서버 중 무엇이 오든 `GoogleAuth`가 같은 규칙으로 찾는다. 코드가 아는 것은
 * "토큰을 어디선가 받는다"뿐이며, 키를 환경변수에 직접 담지 않는 이유도 여기에 있다.
 *
 * 호출은 Google 퍼블리셔의 generateContent를 쓴다. `systemInstruction`과 `contents`가
 * 나뉘어 있어 "규칙과 사용자 자료 분리"(ADR-0008)를 그대로 옮길 수 있다.
 */
import { GoogleAuth } from 'google-auth-library';
import type { LlmClient, LlmRequest, LlmResponse } from './llm.client.js';

/** 질문 한 문장에 이보다 오래 걸리면 폴백이 낫다. 대화가 멈추는 것이 더 나쁘다. */
const TIMEOUT_MS = 15_000;

const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

export interface VertexOptions {
  projectId: string;
  /** 리전 또는 `global`. `global`은 호스트에 접두사가 붙지 않는다. */
  region: string;
  modelId: string;
  /** 액세스 토큰 공급자. 기본은 ADC이며, 테스트가 여기를 대체한다. */
  tokenProvider?: () => Promise<string>;
  fetchImpl?: typeof fetch;
}

interface GenerateContentResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

export class VertexLlmClient implements LlmClient {
  readonly provider = 'vertex' as const;
  readonly modelId: string;
  private readonly endpoint: string;
  private readonly token: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: VertexOptions) {
    this.modelId = options.modelId;
    const host =
      options.region === 'global'
        ? 'aiplatform.googleapis.com'
        : `${options.region}-aiplatform.googleapis.com`;
    this.endpoint =
      `https://${host}/v1/projects/${options.projectId}/locations/${options.region}` +
      `/publishers/google/models/${options.modelId}:generateContent`;
    this.token = options.tokenProvider ?? adcTokenProvider();
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const startedAt = Date.now();
    const accessToken = await this.token();

    const response = await this.fetchImpl(this.endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: request.system }] },
        contents: [{ role: 'user', parts: [{ text: request.user }] }],
        generationConfig: {
          temperature: request.temperature,
          maxOutputTokens: request.maxTokens,
          // JSON을 요구하는 호출에만 붙인다. 스키마 준수 자체는 응답 검증기가 확인한다 (ADR-0004).
          ...(request.expectsJson ? { responseMimeType: 'application/json' } : {}),
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (!response.ok) {
      // 본문을 잘라서 함께 던진다. 상태 코드만으로는 할당량 초과와 모델명 오타가 구분되지 않는다.
      const body = (await response.text().catch(() => '')).slice(0, 300);
      throw new Error(`vertex ${response.status}: ${body}`);
    }

    const payload = (await response.json()) as GenerateContentResponse;
    const candidate = payload.candidates?.[0];
    const text = (candidate?.content?.parts ?? []).map((part) => part.text ?? '').join('');

    if (!text) throw new Error(emptyReason(payload));

    return {
      text,
      modelId: this.modelId,
      inputTokens: payload.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: payload.usageMetadata?.candidatesTokenCount ?? 0,
      latencyMs: Date.now() - startedAt,
    };
  }
}

/**
 * 텍스트가 비었을 때 왜 비었는지 말해 준다.
 *
 * 셋의 대응이 전혀 다르기 때문이다 — 안전 필터는 정책 문제이고, 토큰 소진은 설정 문제이며,
 * 나머지는 조사 대상이다. "빈 응답"으로 뭉뚱그리면 폴백만 계속 나가고 원인은 묻힌다.
 */
function emptyReason(payload: GenerateContentResponse): string {
  const blockReason = payload.promptFeedback?.blockReason;
  if (blockReason) return `vertex blocked the prompt: ${blockReason}`;

  const finishReason = payload.candidates?.[0]?.finishReason;
  if (finishReason === 'MAX_TOKENS') {
    // 사고 토큰이 출력 한도를 다 쓰면 본문이 비어서 돌아온다.
    return 'vertex returned no text: hit MAX_TOKENS (raise the route limit or disable thinking)';
  }
  if (finishReason && finishReason !== 'STOP') return `vertex returned no text: ${finishReason}`;
  return 'vertex returned no text content';
}

/**
 * ADC로 액세스 토큰을 얻는다. `GoogleAuth`가 만료 전 갱신을 처리하므로
 * 클라이언트는 캐시를 따로 두지 않는다.
 */
function adcTokenProvider(): () => Promise<string> {
  const auth = new GoogleAuth({ scopes: [SCOPE] });
  return async () => {
    const client = await auth.getClient();
    const { token } = await client.getAccessToken();
    if (!token) throw new Error('ADC returned no access token');
    return token;
  };
}
