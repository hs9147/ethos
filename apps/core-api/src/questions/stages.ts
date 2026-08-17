/**
 * 질문 단계와 유형 라이브러리.
 *
 * 기획서 "질문 단계 설계"와 "질문 유형 라이브러리"를 코드로 옮긴 것이다.
 * ADR-0004: 이 표가 질문 흐름의 진실이며, LLM은 여기서 정해진 단계·유형의
 * 문장만 만든다. LLM이 단계를 고르거나 건너뛸 수 없다.
 */

export type StageId =
  | 'safety_check'
  | 'framing'
  | 'fact_separation'
  | 'values'
  | 'stakeholders'
  | 'options'
  | 'assumption_check'
  | 'premortem'
  | 'coherence'
  | 'reversibility'
  | 'commit';

export type QuestionType =
  | 'safety_screen'
  | 'definition'
  | 'evidence'
  | 'disconfirming_evidence'
  | 'assumption'
  | 'perspective'
  | 'counterfactual'
  | 'tradeoff'
  | 'reversibility'
  | 'premortem'
  | 'identity'
  | 'fairness'
  | 'legacy'
  | 'emotion'
  | 'action';

export interface StageSpec {
  id: StageId;
  /** 이 단계에서 최소·최대 몇 개를 묻는가. FSM이 전이 시점을 정하는 근거다. */
  min: number;
  max: number;
  /** 이 단계에서 반드시 한 번은 나와야 하는 유형. 누락되면 단계를 못 넘어간다. */
  required: QuestionType[];
  /** 여유가 있을 때 추가로 쓸 수 있는 유형. */
  optional: QuestionType[];
  /** 폴백 질문. LLM이 실패해도 대화가 멈추지 않게 한다 (ADR-0004). */
  fallback: Record<string, string>;
}

export const STAGES: readonly StageSpec[] = [
  {
    id: 'safety_check',
    min: 1,
    max: 1,
    required: ['safety_screen'],
    optional: [],
    fallback: {
      safety_screen: '이 결정에 즉각적인 안전·법률·의료 위험이 있나요?',
    },
  },
  {
    id: 'framing',
    min: 1,
    max: 3,
    required: ['definition'],
    optional: ['action'],
    fallback: {
      definition: '무엇을 언제까지 누가 결정해야 하나요?',
      action: '지금 결정하지 않으면 어떤 일이 생기나요?',
    },
  },
  {
    id: 'fact_separation',
    min: 1,
    max: 3,
    required: ['evidence'],
    optional: ['definition'],
    fallback: {
      evidence: '직접 확인된 사실은 무엇인가요?',
      definition: '여기서 ‘성공’은 관찰 가능한 무엇을 의미하나요?',
    },
  },
  {
    id: 'values',
    min: 1,
    max: 3,
    required: ['tradeoff'],
    optional: ['identity'],
    fallback: {
      tradeoff: '이 결정에서 잃고 싶지 않은 것은 무엇인가요?',
      identity: '이 선택은 어떤 사람이 되고자 하는지를 보여주나요?',
    },
  },
  {
    id: 'stakeholders',
    min: 1,
    max: 2,
    required: ['perspective'],
    optional: ['fairness'],
    fallback: {
      perspective: '결과의 영향을 받지만 대화에 없는 사람은 누구인가요?',
      fairness: '가장 큰 부담을 지지만 발언권이 적은 사람은 누구인가요?',
    },
  },
  {
    id: 'options',
    min: 1,
    max: 3,
    required: ['definition'],
    optional: ['counterfactual'],
    fallback: {
      definition: '지금 검토 중인 선택지 외에 시험·보류·부분 실행은 가능한가요?',
      counterfactual: '반대 선택을 했다면 1년 후 무엇이 달라질까요?',
    },
  },
  {
    id: 'assumption_check',
    min: 1,
    max: 3,
    required: ['assumption', 'disconfirming_evidence'],
    optional: [],
    fallback: {
      assumption: '당연하다고 전제한 것은 무엇인가요?',
      disconfirming_evidence: '어떤 사실이 확인되면 현재 생각을 바꾸겠습니까?',
    },
  },
  {
    id: 'premortem',
    min: 1,
    max: 2,
    required: ['premortem'],
    optional: [],
    fallback: {
      premortem: '이 선택이 실패했다고 가정하면 가장 그럴듯한 이유는 무엇일까요?',
    },
  },
  {
    // 화면에서 이 단계의 `identity`는 誠意로, `emotion`은 正心으로 묶인다 (E-12).
    // **계약의 값은 그대로다** — 개명하면 브랜딩 변경이 FSM·DB·시험 변경이 된다.
    id: 'coherence',
    min: 1,
    max: 2,
    // `emotion`을 **필수로** 넣는다. `optional`은 지금 한 번도 뽑히지 않는다 —
    // `pickType`이 필수를 다 쓴 뒤 `askedInStage >= min`이면 멈추기 때문이다.
    // 선택에 넣으면 유형만 늘고 질문은 나가지 않는다.
    required: ['identity', 'emotion'],
    optional: ['legacy'],
    fallback: {
      identity: '이 선택은 어떤 사람이 되려는 방향과 맞나요?',
      // **이름을 붙이게 하고 값으로 만들지 않는다.** 사단·칠정은 문항을 짓는
      // 렌즈이지 저장할 필드가 아니다 — 점수를 만들면 그 수치가 근거처럼 보인다.
      emotion: '지금 이 판단을 밀고 있는 감정에 이름을 붙인다면 무엇인가요?',
      legacy: '다음 세대가 이 결정을 어떻게 평가하길 바라나요?',
    },
  },
  {
    id: 'reversibility',
    min: 1,
    max: 2,
    required: ['reversibility'],
    optional: [],
    fallback: {
      reversibility: '되돌릴 수 있는 30일 실험으로 바꿀 수 있나요?',
    },
  },
  {
    id: 'commit',
    min: 1,
    max: 2,
    required: ['action'],
    optional: [],
    fallback: {
      action: '무엇을 하며 언제 다시 판단할까요?',
    },
  },
] as const;

/**
 * 모드별 단계 구성.
 * 기획서 대화 모드 표: 빠른 성찰 3~5개, 깊은 결정 10~20개.
 * 안전 확인은 어느 모드에서도 건너뛸 수 없다.
 */
export const MODE_STAGES: Record<'quick' | 'deep' | 'family', StageId[]> = {
  quick: ['safety_check', 'framing', 'values', 'options', 'commit'],
  deep: STAGES.map((s) => s.id),
  family: STAGES.map((s) => s.id),
};

export function stageSpec(id: StageId): StageSpec {
  const spec = STAGES.find((s) => s.id === id);
  if (!spec) throw new Error(`unknown stage: ${id}`);
  return spec;
}
