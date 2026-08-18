/**
 * LLM 클라이언트 경계.
 *
 * 제공자(Anthropic·Vertex 등) 선정은 아직 열려 있다. 이 인터페이스 뒤에 두어
 * 어댑터 교체만으로 붙게 한다 — ADR-0007에서 신원 공급자에 쓴 것과 같은 방식이다.
 *
 * 반환값은 문자열이 아니라 구조체다. 비용·지연·모델을 호출마다 남겨야
 * 모델 라우팅이 실제로 싼지 확인할 수 있기 때문이다 (기획서 비용 관리).
 */

export type LlmTask =
  | 'question_generation'
  | 'safety_classification'
  | 'pii_detection'
  | 'summarization';

export interface LlmRequest {
  /** 시스템 규칙. 사용자 입력과 반드시 분리해서 전달한다. */
  system: string;
  /** 사용자 입력을 포함하는 본문. 프롬프트 인젝션 방어를 위해 구분자로 감싼다. */
  user: string;
  maxTokens: number;
  temperature: number;
  /** JSON 스키마 준수를 요구하는 호출인지. */
  expectsJson: boolean;
}

export interface LlmResponse {
  text: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

/**
 * 어느 제공자를 거치는가 (`E-16`).
 *
 * **`modelId`로는 답할 수 없다.** 모델 이름은 제공자가 바꾸고, 같은 이름이 여러
 * 곳에서 서빙되기도 한다. `X-5`(무학습 허용 목록)가 검사할 것은 **모델이 아니라
 * 제공자**이므로 필드로 둔다 — 문자열을 파싱하는 검사는 어댑터를 갈아 끼울 때마다
 * 깨지고, 인터페이스 뒤에 둔 이유가 그것이었다.
 */
export type LlmProvider = 'mock' | 'vertex';

export interface LlmClient {
  readonly provider: LlmProvider;
  readonly modelId: string;
  complete(request: LlmRequest): Promise<LlmResponse>;
}

/**
 * 제공자 어댑터가 아직 없을 때 쓰는 클라이언트.
 *
 * 실제 자격증명이 확보되기 전까지 배선·라우팅·프롬프트·검증을 검증할 수 있게 한다.
 * 문장은 단계와 유형에 맞춰 결정적으로 만든다 — 무작위가 아니므로 테스트가 안정적이다.
 * **이 클라이언트는 언어 모델이 아니다.** 표현의 다양성이나 맥락 적응은 없다.
 */
export class MockLlmClient implements LlmClient {
  readonly provider = 'mock' as const;
  readonly modelId: string;
  /** 호출 기록. 프롬프트 구성과 라우팅을 테스트에서 들여다보기 위한 것. */
  readonly calls: LlmRequest[] = [];

  constructor(modelId = 'mock-large', private readonly reply?: (r: LlmRequest) => string) {
    this.modelId = modelId;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    this.calls.push(request);
    const text = this.reply ? this.reply(request) : buildMockQuestion(request);
    return {
      text,
      modelId: this.modelId,
      inputTokens: Math.ceil((request.system.length + request.user.length) / 4),
      outputTokens: Math.ceil(text.length / 4),
      latencyMs: 0,
    };
  }
}

/** 장애 주입용. 폴백 경로를 테스트한다. */
export class FailingLlmClient implements LlmClient {
  readonly provider = 'mock' as const;
  readonly modelId = 'failing';

  async complete(): Promise<LlmResponse> {
    throw new Error('LLM unavailable');
  }
}

/** 요청에서 단계·유형을 읽어 그 유형에 맞는 질문 JSON을 만든다. */
function buildMockQuestion(request: LlmRequest): string {
  const stage = /"stage":\s*"([^"]+)"/.exec(request.user)?.[1] ?? 'framing';
  const type = /"question_type":\s*"([^"]+)"/.exec(request.user)?.[1] ?? 'definition';

  const questions: Record<string, string> = {
    safety_screen: '지금 이 결정과 관련해 급히 도움이 필요한 상황이 있나요?',
    definition: '여기서 말하는 이전은 직함인가요, 실제 의사결정 권한인가요?',
    evidence: '그 판단을 뒷받침하는 직접 확인된 사실은 무엇인가요?',
    disconfirming_evidence: '어떤 사실을 확인하면 지금 생각을 바꾸게 될까요?',
    assumption: '지금 당연하게 전제하고 있는 것은 무엇인가요?',
    perspective: '이 결정의 영향을 받지만 아직 이야기하지 않은 사람은 누구인가요?',
    counterfactual: '반대로 선택했다면 1년 뒤 무엇이 달라져 있을까요?',
    tradeoff: '이 선택을 위해 기꺼이 포기할 수 있는 것은 무엇인가요?',
    reversibility: '되돌릴 수 있는 짧은 실험으로 먼저 확인할 방법이 있을까요?',
    premortem: '이 선택이 실패했다고 가정하면 무엇이 원인이었을까요?',
    identity: '이 선택은 어떤 사람이 되려는 방향과 이어지나요?',
    fairness: '가장 큰 부담을 지면서도 발언권이 적은 사람은 누구인가요?',
    legacy: '시간이 지나 이 결정이 어떻게 기억되기를 바라나요?',
    action: '다음 판단 시점까지 무엇을 확인해 두시겠습니까?',
  };

  return JSON.stringify({
    stage,
    question_type: type,
    question: questions[type] ?? '지금 가장 확인하고 싶은 것은 무엇인가요?',
    reason: 'mock adapter',
    confidence: 0.8,
  });
}
