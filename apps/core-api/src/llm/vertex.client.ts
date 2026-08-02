/**
 * Vertex AI 어댑터.
 *
 * 인증은 ADC(Application Default Credentials)에 맡긴다 — 자격증명 파일 경로,
 * 서비스 계정 키, 워크로드 아이덴티티, 메타데이터 서버 중 무엇이 오든
 * `GoogleAuth`가 같은 규칙으로 찾는다. 코드가 아는 것은 "토큰을 어디선가 받는다"뿐이며,
 * 키를 환경변수에 직접 담지 않는 이유도 여기에 있다.
 *
 * 호출은 Anthropic 퍼블리셔의 rawPredict를 쓴다. 요청 본문이 system/messages로
 * 나뉘어 있어 `LlmRequest`의 "규칙과 사용자 자료 분리"(ADR-0008)를 그대로 옮길 수 있다.
 */
import { GoogleAuth } from 'google-auth-library';
import type { LlmClient, LlmRequest, LlmResponse } from './llm.client.js';

/** 질문 한 문장에 이보다 오래 걸리면 폴백이 낫다. 대화가 멈추는 것이 더 나쁘다. */
const TIMEOUT_MS = 15_000;

const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

export interface VertexOptions {
  projectId: string;
  region: string;
  modelId: string;
  /** 액세스 토큰 공급자. 기본은 ADC이며, 테스트가 여기를 대체한다. */
  tokenProvider?: () => Promise<string>;
  fetchImpl?: typeof fetch;
}

interface RawPredictResponse {
  content?: Array<{ type: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
}

export class VertexLlmClient implements LlmClient {
  readonly modelId: string;
  private readonly endpoint: string;
  private readonly token: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: VertexOptions) {
    this.modelId = options.modelId;
    this.endpoint =
      `https://${options.region}-aiplatform.googleapis.com/v1/projects/${options.projectId}` +
      `/locations/${options.region}/publishers/anthropic/models/${options.modelId}:rawPredict`;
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
      // JSON 강제 모드는 없다. 스키마 준수는 응답 검증기가 확인한다 (ADR-0004).
      body: JSON.stringify({
        anthropic_version: 'vertex-2023-10-16',
        system: request.system,
        messages: [{ role: 'user', content: request.user }],
        max_tokens: request.maxTokens,
        temperature: request.temperature,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (!response.ok) {
      // 본문을 잘라서 함께 던진다. 상태 코드만으로는 할당량 초과와 모델명 오타가 구분되지 않는다.
      const body = (await response.text().catch(() => '')).slice(0, 300);
      throw new Error(`vertex ${response.status}: ${body}`);
    }

    const payload = (await response.json()) as RawPredictResponse;
    const text = (payload.content ?? [])
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join('');

    if (!text) throw new Error('vertex returned no text content');

    return {
      text,
      modelId: this.modelId,
      inputTokens: payload.usage?.input_tokens ?? 0,
      outputTokens: payload.usage?.output_tokens ?? 0,
      latencyMs: Date.now() - startedAt,
    };
  }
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
