/**
 * 모델 라우터.
 *
 * 기획서 비용 관리: "모든 질문을 고성능 모델에 보내기보다 분류·요약·민감정보 탐지는
 * 소형 모델, 핵심 질문 생성만 고성능 모델로 처리해야 한다."
 *
 * 라우팅은 작업 종류로 결정한다. 민감도로 모델을 바꾸지는 않는다 —
 * 민감한 대화라고 더 좋은 모델을 쓰는 게 아니라, 애초에 모든 제공자가
 * 무학습 정책을 만족해야 하기 때문이다.
 *
 * **그 "애초에"를 생성자가 검사한다**(`X-5` · `no-train.ts`). 이 문단은 오래
 * 주석으로만 있었고, 주석은 아무것도 막지 못했다.
 */
import type { LlmClient, LlmTask } from './llm.client.js';
import { assertNoTrain } from './no-train.js';

export interface RouteSpec {
  tier: 'small' | 'large';
  maxTokens: number;
  temperature: number;
  expectsJson: boolean;
}

/**
 * 작업별 라우팅 규칙.
 * maxTokens가 작은 이유: 질문은 한 문장이다. 길게 뽑을 이유가 없고,
 * 상한이 곧 비용 상한이다.
 */
export const ROUTES: Record<LlmTask, RouteSpec> = {
  // 핵심 질문 생성만 고성능 모델. 제품의 차별점이 여기 걸려 있다.
  question_generation: { tier: 'large', maxTokens: 300, temperature: 0.7, expectsJson: true },
  // 분류·탐지는 판단이 단순하고 호출량이 많다. 소형 모델로 충분하다.
  safety_classification: { tier: 'small', maxTokens: 120, temperature: 0, expectsJson: true },
  pii_detection: { tier: 'small', maxTokens: 200, temperature: 0, expectsJson: true },
  summarization: { tier: 'small', maxTokens: 500, temperature: 0.3, expectsJson: false },
};

export interface RouterUsage {
  task: LlmTask;
  tier: 'small' | 'large';
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

export class ModelRouter {
  /** 호출 사용량. 비용 대시보드와 테스트가 함께 쓴다. */
  readonly usage: RouterUsage[] = [];

  /**
   * **여기가 `X-5`의 검사 자리다.** 라우터를 지나지 않는 LLM 호출이 없으므로,
   * 생성자에서 막으면 *"목록에 없는 제공자는 애초에 닿지 못한다"*가 성립한다.
   */
  constructor(
    private readonly clients: { small: LlmClient; large: LlmClient },
  ) {
    assertNoTrain(clients.small.provider);
    assertNoTrain(clients.large.provider);
  }

  clientFor(task: LlmTask): LlmClient {
    return this.clients[ROUTES[task].tier];
  }

  async run(task: LlmTask, prompt: { system: string; user: string }): Promise<string> {
    const spec = ROUTES[task];
    const client = this.clients[spec.tier];
    const response = await client.complete({
      system: prompt.system,
      user: prompt.user,
      maxTokens: spec.maxTokens,
      temperature: spec.temperature,
      expectsJson: spec.expectsJson,
    });

    this.usage.push({
      task,
      tier: spec.tier,
      modelId: response.modelId,
      inputTokens: response.inputTokens,
      outputTokens: response.outputTokens,
      latencyMs: response.latencyMs,
    });
    return response.text;
  }

  /** 티어별 토큰 합계. 라우팅이 실제로 비용을 낮추는지 확인하는 근거다. */
  totals(): Record<'small' | 'large', { calls: number; inputTokens: number; outputTokens: number }> {
    const empty = () => ({ calls: 0, inputTokens: 0, outputTokens: 0 });
    const result = { small: empty(), large: empty() };
    for (const u of this.usage) {
      result[u.tier].calls += 1;
      result[u.tier].inputTokens += u.inputTokens;
      result[u.tier].outputTokens += u.outputTokens;
    }
    return result;
  }
}
