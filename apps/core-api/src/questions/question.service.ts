/**
 * 질문 생성 오케스트레이션.
 *
 * FSM이 무엇을 물을지 정하고 → 생성기가 문장을 만들고 → 검증기가 확인하고 →
 * 실패하면 검수된 폴백 질문을 쓴다 (ADR-0004).
 *
 * 이 서비스는 LLM이 없어도 완전히 동작한다. LLM 어댑터는 M3-02에서
 * QuestionGenerator 구현으로 붙는다.
 */
import { Injectable } from '@nestjs/common';
import { advance, initialState, next, type Directive, type FsmState, type Mode } from './fsm.js';
import { stageSpec, type QuestionType, type StageId } from './stages.js';
import { validateQuestion, type ViolationKind } from './validator.js';

export interface GenerationRequest {
  stage: StageId;
  questionType: QuestionType;
  /** 승인된 기억의 요약문. 원문 대화는 넘기지 않는다. */
  memorySummaries: string[];
  recentAnswers: string[];
}

export interface QuestionGenerator {
  /** 어느 제공자를 거치는가 (`E-16`). `model_route`가 이것으로 기록된다. */
  readonly provider: string;
  readonly modelId: string;
  generate(request: GenerationRequest): Promise<string>;
}

export interface IssuedQuestion {
  kind: 'question';
  stage: StageId;
  questionType: QuestionType;
  text: string;
  /** "왜 이 질문인가" 패널에 그대로 쓰인다. */
  reason: string;
  policyRule: string;
  /**
   * 이 문장이 어디를 거쳐 나왔나 (`E-15`).
   *
   * **`modelId`만으로는 부족하다** — 같은 모델 이름이 여러 제공자에서 서빙되고,
   * `model_route`가 답해야 할 물음 중 하나가 ***"이 세션의 입력이 어느 제공자에
   * 닿았나"***(`X-5` 감사)이기 때문이다.
   */
  provider: string;
  modelId: string;
  /** 생성 실패로 폴백을 썼는지. 품질 지표로 집계한다. */
  usedFallback: boolean;
  violations: ViolationKind[];
}

export interface IssuedSummary {
  kind: 'interim_summary';
  stage: StageId;
  policyRule: string;
}

export interface IssuedComplete {
  kind: 'complete';
  policyRule: string;
}

export type Issued = IssuedQuestion | IssuedSummary | IssuedComplete;

/** 생성기가 실패했을 때 재시도 횟수. 그 다음은 폴백이다. */
export const MAX_GENERATION_ATTEMPTS = 2;

const REASONS: Record<QuestionType, string> = {
  safety_screen: '성찰 대화를 시작하기 전에 즉각적인 위험이 없는지 확인합니다.',
  definition: '표현이 모호하면 이후 논의가 어긋나므로 무엇을 뜻하는지 좁힙니다.',
  evidence: '확인된 사실과 해석을 나누기 위해 근거를 묻습니다.',
  disconfirming_evidence: '현재 선택을 지지하는 근거만 제시되어 반대 근거를 점검합니다.',
  assumption: '아직 사실로 확인되지 않은 전제를 드러냅니다.',
  perspective: '결정의 영향을 받는 사람의 시각을 확인합니다.',
  counterfactual: '반대 선택의 결과를 그려 보아 비교 기준을 만듭니다.',
  tradeoff: '무엇을 지키려 하는지 드러내기 위해 포기할 것을 묻습니다.',
  reversibility: '큰 결정을 되돌릴 수 있는 작은 시험으로 바꿀 수 있는지 봅니다.',
  premortem: '실패 경로를 미리 탐색해 놓친 위험을 찾습니다.',
  identity: '선택이 되고자 하는 방향과 맞는지 확인합니다.',
  fairness: '부담과 발언권의 불균형을 점검합니다.',
  legacy: '장기적 관점에서 이 결정을 어떻게 보게 될지 확인합니다.',
  emotion: '판단을 밀고 있는 감정을 이름 붙여 드러냅니다. 점수로 재지 않습니다.',
  action: '성찰을 실행으로 옮기기 위해 다음 행동을 정합니다.',
};

@Injectable()
export class QuestionService {
  /**
   * 다음 지시를 만들고 상태를 진행시킨다.
   * 생성기를 주지 않으면 폴백 질문만 쓴다 — LLM 없이도 대화가 굴러간다.
   */
  async issue(
    state: FsmState,
    context: { memorySummaries?: string[]; recentAnswers?: string[]; askedTexts?: string[] } = {},
    generator?: QuestionGenerator,
  ): Promise<{ issued: Issued; state: FsmState }> {
    const directive = next(state);
    const nextState = advance(state, directive);

    if (directive.kind !== 'question') {
      return { issued: directive as IssuedSummary | IssuedComplete, state: nextState };
    }

    const asked = context.askedTexts ?? [];
    const { text, modelId, usedFallback, violations } = await this.phrase(
      directive,
      context,
      asked,
      generator,
    );

    return {
      issued: {
        kind: 'question',
        stage: directive.stage,
        questionType: directive.questionType,
        text,
        reason: REASONS[directive.questionType],
        policyRule: directive.policyRule,
        // 제공자는 호출 내내 하나다 — `phrase`의 네 갈래마다 실어 나르지 않는다.
        // 생성기가 아예 없으면 문장이 밖으로 나간 적이 없다는 뜻이라 `none`이다.
        provider: generator?.provider ?? 'none',
        modelId,
        usedFallback,
        violations,
      },
      state: nextState,
    };
  }

  /** 세션 시작 상태. */
  start(mode: Mode): FsmState {
    return initialState(mode);
  }

  private async phrase(
    directive: Extract<Directive, { kind: 'question' }>,
    context: { memorySummaries?: string[]; recentAnswers?: string[] },
    asked: readonly string[],
    generator?: QuestionGenerator,
  ): Promise<{ text: string; modelId: string; usedFallback: boolean; violations: ViolationKind[] }> {
    const fallback = this.fallbackText(directive.stage, directive.questionType);

    if (!generator) {
      return { text: fallback, modelId: 'fallback', usedFallback: true, violations: [] };
    }

    let lastViolations: ViolationKind[] = [];
    for (let attempt = 0; attempt < MAX_GENERATION_ATTEMPTS; attempt += 1) {
      let candidate: string;
      try {
        candidate = await generator.generate({
          stage: directive.stage,
          questionType: directive.questionType,
          memorySummaries: context.memorySummaries ?? [],
          recentAnswers: context.recentAnswers ?? [],
        });
      } catch {
        // 생성기 장애는 재시도하지 않는다. 바로 폴백으로 간다.
        return {
          text: fallback,
          modelId: generator.modelId,
          usedFallback: true,
          violations: ['not_a_question'],
        };
      }

      const result = validateQuestion(candidate, asked);
      if (result.ok) {
        return {
          text: candidate.trim(),
          modelId: generator.modelId,
          usedFallback: false,
          violations: [],
        };
      }
      lastViolations = result.violations;
    }

    return {
      text: fallback,
      modelId: generator.modelId,
      usedFallback: true,
      violations: lastViolations,
    };
  }

  private fallbackText(stage: StageId, type: QuestionType): string {
    const spec = stageSpec(stage);
    const text = spec.fallback[type];
    if (!text) {
      throw new Error(`no fallback question for ${stage}/${type} — stage spec is incomplete`);
    }
    return text;
  }
}
