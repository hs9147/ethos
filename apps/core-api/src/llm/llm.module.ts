/**
 * LLM 배선.
 *
 * 실제 제공자 어댑터가 없는 동안은 목업 클라이언트를 쓴다.
 * ETHOS_LLM=mock (기본) | off
 *   mock — 목업 어댑터로 생성 경로를 태운다. 문장은 결정적이며 언어 모델이 아니다.
 *   off  — 생성기를 붙이지 않는다. 검수된 폴백 질문만 나온다.
 *
 * 제공자가 정해지면 여기서 LlmClient 구현만 바꿔 끼운다.
 * 프로덕션에서는 목업을 금지한다 — 목업 문장이 사용자에게 나가는 사고를 막는다.
 */
import { MockLlmClient, type LlmClient } from './llm.client.js';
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

  throw new Error(`unknown ETHOS_LLM mode: ${mode}`);
}
