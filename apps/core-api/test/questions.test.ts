/**
 * 질문 엔진 검증. ADR-0004가 약속한 결정론이 실제로 성립하는지 확인한다.
 * DB도 LLM도 쓰지 않는 순수 테스트다.
 */
import { describe, expect, it } from 'vitest';
import { advance, initialState, next, SUMMARY_EVERY, type FsmState } from '../src/questions/fsm.js';
import { MODE_STAGES } from '../src/questions/stages.js';
import { isNearDuplicate, validateQuestion } from '../src/questions/validator.js';
import {
  QuestionService,
  type GenerationRequest,
  type QuestionGenerator,
} from '../src/questions/question.service.js';

/** 지시를 끝까지 따라가며 나온 것들을 모은다. */
function runToCompletion(state: FsmState, limit = 60) {
  const trail: Array<ReturnType<typeof next>> = [];
  let current = state;
  for (let i = 0; i < limit; i += 1) {
    const directive = next(current);
    trail.push(directive);
    current = advance(current, directive);
    if (directive.kind === 'complete') break;
  }
  return { trail, state: current };
}

describe('FSM 단계 전이', () => {
  it('안전 확인이 언제나 첫 질문이다', () => {
    for (const mode of ['quick', 'deep', 'family'] as const) {
      const directive = next(initialState(mode));
      expect(directive.kind).toBe('question');
      if (directive.kind === 'question') {
        expect(directive.stage).toBe('safety_check');
        expect(directive.questionType).toBe('safety_screen');
      }
    }
  });

  it('단계는 정의된 순서대로만 진행한다', () => {
    const { trail } = runToCompletion(initialState('deep'));
    const stages = trail.flatMap((d) => (d.kind === 'question' ? [d.stage] : []));

    const order = MODE_STAGES.deep;
    let cursor = -1;
    for (const stage of stages) {
      const index = order.indexOf(stage);
      expect(index).toBeGreaterThanOrEqual(cursor);
      cursor = index;
    }
  });

  it('필수 유형을 모두 묻기 전에는 단계를 넘어가지 않는다', () => {
    const { trail } = runToCompletion(initialState('deep'));
    const assumptionTypes = trail
      .filter((d) => d.kind === 'question' && d.stage === 'assumption_check')
      .map((d) => (d.kind === 'question' ? d.questionType : ''));

    expect(assumptionTypes).toContain('assumption');
    expect(assumptionTypes).toContain('disconfirming_evidence');
  });

  it('같은 단계에서 같은 유형을 반복하지 않는다', () => {
    const { trail } = runToCompletion(initialState('deep'));
    const seen = new Map<string, Set<string>>();
    for (const d of trail) {
      if (d.kind !== 'question') continue;
      const types = seen.get(d.stage) ?? new Set<string>();
      expect(types.has(d.questionType)).toBe(false);
      types.add(d.questionType);
      seen.set(d.stage, types);
    }
  });

  it('깊은 결정은 10~20개 범위의 질문을 만든다', () => {
    const { trail } = runToCompletion(initialState('deep'));
    const questions = trail.filter((d) => d.kind === 'question').length;
    expect(questions).toBeGreaterThanOrEqual(10);
    expect(questions).toBeLessThanOrEqual(20);
  });

  it('빠른 성찰은 3~5개로 끝난다', () => {
    const { trail } = runToCompletion(initialState('quick'));
    const questions = trail.filter((d) => d.kind === 'question').length;
    expect(questions).toBeGreaterThanOrEqual(3);
    expect(questions).toBeLessThanOrEqual(5);
  });

  /**
   * 감정 점검 — 판단을 미는 감정을 묻는 유형 (E-11).
   *
   * **`optional`에 넣었다면 이 시험은 실패한다.** `pickType`은 필수를 다 쓴 뒤
   * `askedInStage >= min`이면 멈추므로, 지금 표에서 선택 유형은 한 번도 뽑히지 않는다.
   * 유형만 늘고 질문은 나가지 않는 것과 **나가는 것**의 차이를 여기서 고정한다.
   */
  it('깊은 결정과 가족 합의에서 감정 점검이 반드시 나온다', () => {
    for (const mode of ['deep', 'family'] as const) {
      const { trail } = runToCompletion(initialState(mode));
      const types = trail.flatMap((d) => (d.kind === 'question' ? [d.questionType] : []));
      expect(types).toContain('emotion');
    }
  });

  /**
   * **`quick`에는 넣지 않는다.** 다섯 단계에 하나씩이 곧 상한(3~5개)이라
   * 하나를 더하면 여섯이 된다 — 넣으려면 무엇이 빠져야 하고, 그것은 유형 하나를
   * 더하는 일이 아니라 모드를 다시 짜는 일이다.
   *
   * `quick`은 단계 자체가 다섯으로 줄어 있다. **축약된 절차인 것이지 절차가
   * 망가진 것이 아니다.**
   */
  it('빠른 성찰에는 감정 점검이 들어가지 않는다', () => {
    const { trail } = runToCompletion(initialState('quick'));
    const types = trail.flatMap((d) => (d.kind === 'question' ? [d.questionType] : []));
    expect(types).not.toContain('emotion');
  });

  it('모든 단계를 지나면 완료로 끝난다', () => {
    const { trail, state } = runToCompletion(initialState('deep'));
    expect(trail.at(-1)?.kind).toBe('complete');
    expect(state.done).toBe(true);
  });
});

describe('중간 요약', () => {
  it(`질문 ${SUMMARY_EVERY}개마다 요약이 끼어든다`, () => {
    const { trail } = runToCompletion(initialState('deep'));
    const summaries = trail.filter((d) => d.kind === 'interim_summary').length;
    const questions = trail.filter((d) => d.kind === 'question').length;

    expect(summaries).toBeGreaterThan(0);
    expect(summaries).toBe(Math.floor(questions / SUMMARY_EVERY));
  });

  it('요약 직후에는 다시 질문으로 돌아온다', () => {
    const { trail } = runToCompletion(initialState('deep'));
    const summaryIndex = trail.findIndex((d) => d.kind === 'interim_summary');

    expect(summaryIndex).toBeGreaterThan(0);
    expect(trail[summaryIndex + 1]?.kind).toBe('question');
  });
});

describe('안전 중단', () => {
  it('중단된 세션은 더 이상 질문하지 않는다', () => {
    const halted: FsmState = { ...initialState('deep'), done: true };
    expect(next(halted).kind).toBe('complete');
  });
});

describe('출력 검증기', () => {
  it('질문이 아니면 거절한다', () => {
    expect(validateQuestion('동생에게 넘기는 것이 좋겠습니다.').ok).toBe(false);
  });

  it('한 번에 두 개를 물으면 거절한다', () => {
    const result = validateQuestion('무엇을 원하나요? 그리고 언제까지인가요?');
    expect(result.violations).toContain('multiple_questions');
  });

  it('유도 질문을 거절한다', () => {
    expect(validateQuestion('동생에게 넘기는 게 좋지 않을까요?').violations).toContain('leading');
    expect(validateQuestion('지금 결정해야 하지 않나요?').violations).toContain('leading');
  });

  it('조언·결론 제시를 거절한다', () => {
    expect(validateQuestion('단계적 승계를 추천합니다. 어떻게 보시나요?').violations).toContain(
      'advice',
    );
  });

  it('사람을 단정하는 표현을 거절한다', () => {
    expect(validateQuestion('당신은 원래 위험을 피하는 사람인데, 이번엔 어떤가요?').violations).toContain(
      'deterministic_labeling',
    );
  });

  it('이미 물어본 질문의 표현만 바꾼 반복을 거절한다', () => {
    const asked = ['이 결정에서 잃고 싶지 않은 것은 무엇인가요?'];
    const result = validateQuestion('이 결정에서 무엇을 잃고 싶지 않나요?', asked);
    expect(result.violations).toContain('duplicate');
  });

  it('중립적인 질문은 통과시킨다', () => {
    expect(validateQuestion('직접 확인된 사실은 무엇인가요?').ok).toBe(true);
    expect(validateQuestion('어떤 사실이 확인되면 현재 생각을 바꾸겠습니까?').ok).toBe(true);
  });

  it('서로 다른 질문은 중복으로 보지 않는다', () => {
    expect(
      isNearDuplicate('직접 확인된 사실은 무엇인가요?', '되돌릴 수 있는 실험으로 바꿀 수 있나요?'),
    ).toBe(false);
  });
});

describe('생성기 연동과 폴백', () => {
  const service = new QuestionService();

  function generatorOf(reply: (r: GenerationRequest) => string | Promise<string>): QuestionGenerator {
    return { provider: 'test', modelId: 'test-model', generate: async (r) => reply(r) };
  }

  it('생성기가 없으면 검수된 폴백 질문을 쓴다', async () => {
    const { issued } = await service.issue(service.start('deep'));

    expect(issued.kind).toBe('question');
    if (issued.kind !== 'question') return;
    expect(issued.usedFallback).toBe(true);
    expect(issued.text).toBe('이 결정에 즉각적인 안전·법률·의료 위험이 있나요?');
  });

  it('검증을 통과한 생성 문장을 그대로 쓴다', async () => {
    const generator = generatorOf(() => '지금 확인된 사실은 무엇인가요?');

    const { issued } = await service.issue(service.start('deep'), {}, generator);

    expect(issued.kind).toBe('question');
    if (issued.kind !== 'question') return;
    expect(issued.usedFallback).toBe(false);
    expect(issued.text).toBe('지금 확인된 사실은 무엇인가요?');
    expect(issued.modelId).toBe('test-model');
  });

  it('유도 질문을 계속 만들면 폴백으로 내려간다', async () => {
    const generator = generatorOf(() => '지금 결정하는 게 좋지 않을까요?');

    const { issued } = await service.issue(service.start('deep'), {}, generator);

    expect(issued.kind).toBe('question');
    if (issued.kind !== 'question') return;
    expect(issued.usedFallback).toBe(true);
    expect(issued.violations).toContain('leading');
  });

  it('생성기 장애에도 대화가 멈추지 않는다', async () => {
    const generator = generatorOf(() => {
      throw new Error('LLM unavailable');
    });

    const { issued } = await service.issue(service.start('deep'), {}, generator);

    expect(issued.kind).toBe('question');
    if (issued.kind !== 'question') return;
    expect(issued.usedFallback).toBe(true);
    expect(issued.text).toContain('위험이 있나요?');
  });

  it('생성기는 승인된 기억 요약만 받고 원문 대화는 받지 않는다', async () => {
    let seen: GenerationRequest | undefined;
    const generator = generatorOf((r) => {
      seen = r;
      return '무엇을 확인해야 하나요?';
    });

    await service.issue(
      service.start('deep'),
      { memorySummaries: ['가족의 자립'], recentAnswers: ['동생이 영업을 잘합니다'] },
      generator,
    );

    expect(seen?.memorySummaries).toEqual(['가족의 자립']);
    expect(Object.keys(seen ?? {})).not.toContain('transcript');
  });

  it('모든 질문에 왜 물었는지가 붙는다', async () => {
    const { issued } = await service.issue(service.start('deep'));
    expect(issued.kind).toBe('question');
    if (issued.kind !== 'question') return;
    expect(issued.reason.length).toBeGreaterThan(0);
    expect(issued.policyRule).toBe('stage_required_type');
  });
});
