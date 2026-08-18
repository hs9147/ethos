/**
 * LLM 기반 질문 생성기.
 *
 * QuestionService가 요구하는 QuestionGenerator를 구현한다. 이 클래스는 문장만 만든다 —
 * 단계 선택, 검증, 재시도, 폴백은 전부 QuestionService 쪽에 있다 (ADR-0004).
 *
 * 그래서 여기서 실패하면(파싱 불가, 단계 불일치, 장애) 그냥 던진다.
 * 대화를 살리는 책임은 상위에 있다.
 */
import { buildQuestionPrompt, parseQuestionResponse } from './prompt.js';
import type { ModelRouter } from './model-router.js';
import type { GenerationRequest, QuestionGenerator } from '../questions/question.service.js';

export class LlmQuestionGenerator implements QuestionGenerator {
  constructor(
    private readonly router: ModelRouter,
    /** 이미 물어본 질문. 중복 회피를 프롬프트 단계에서도 돕는다. */
    private readonly askedProvider: () => readonly string[] = () => [],
  ) {}

  get provider(): string {
    return this.router.clientFor('question_generation').provider;
  }

  get modelId(): string {
    return this.router.clientFor('question_generation').modelId;
  }

  async generate(request: GenerationRequest): Promise<string> {
    const prompt = buildQuestionPrompt(request, this.askedProvider());
    const raw = await this.router.run('question_generation', prompt);

    const parsed = parseQuestionResponse(raw, {
      stage: request.stage,
      questionType: request.questionType,
    });
    if (!parsed) {
      throw new Error(
        `question generation returned an unusable response for ${request.stage}/${request.questionType}`,
      );
    }
    return parsed.question;
  }
}
