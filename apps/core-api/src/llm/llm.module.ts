/**
 * LLM 배선.
 *
 * ETHOS_LLM=mock (기본) | vertex | off
 *   vertex — Vertex AI 어댑터. 인증은 ADC에 맡긴다.
 *   mock   — 목업 어댑터로 생성 경로를 태운다. 문장은 결정적이며 언어 모델이 아니다.
 *   off    — 생성기를 붙이지 않는다. 검수된 폴백 질문만 나온다.
 *
 * 프로덕션에서는 목업을 금지한다 — 목업 문장이 사용자에게 나가는 사고를 막는다.
 */
import { MockLlmClient, type LlmClient } from './llm.client.js';
import { VertexLlmClient } from './vertex.client.js';
import { ModelRouter } from './model-router.js';
import { LlmQuestionGenerator } from './llm-question.generator.js';
import type { QuestionGenerator } from '../questions/question.service.js';

export function createQuestionGenerator(): QuestionGenerator | undefined {
  const mode = process.env.ETHOS_LLM ?? 'mock';
  if (mode === 'off') return undefined;

  if (mode === 'mock') {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('ETHOS_LLM=mock must not be used in production');
    }
    const clients: { small: LlmClient; large: LlmClient } = {
      small: new MockLlmClient('mock-small'),
      large: new MockLlmClient('mock-large'),
    };
    return new LlmQuestionGenerator(new ModelRouter(clients));
  }

  if (mode === 'vertex') return new LlmQuestionGenerator(new ModelRouter(vertexClients()));

  throw new Error(`unknown ETHOS_LLM mode: ${mode}`);
}

/**
 * 티어별 모델은 환경변수로 정한다. 라우팅 규칙(무엇을 어느 티어로 보낼지)은
 * 코드가 정하고, 그 티어에 어떤 모델을 쓸지는 환경이 정한다 —
 * 모델 이름이 바뀔 때 코드를 고치지 않기 위해서다.
 */
function vertexClients(): { small: LlmClient; large: LlmClient } {
  const projectId = required('VERTEX_PROJECT_ID');
  const region = process.env.VERTEX_REGION ?? 'us-east5';

  return {
    small: new VertexLlmClient({ projectId, region, modelId: required('VERTEX_MODEL_SMALL') }),
    large: new VertexLlmClient({ projectId, region, modelId: required('VERTEX_MODEL_LARGE') }),
  };
}

function required(name: string): string {
  const value = process.env[name];
  // 기본값을 두지 않는다. 잘못된 프로젝트로 조용히 붙는 것보다 시작에 실패하는 편이 낫다.
  if (!value) throw new Error(`${name} is required when ETHOS_LLM=vertex`);
  return value;
}
