/**
 * 질문 흐름 상태 머신.
 *
 * ADR-0004: 단계 전이·질문 수·중간 요약 시점·중복 금지는 전부 여기가 소유한다.
 * 순수 함수로 만들어 LLM이나 DB 없이도 단위 테스트로 전 경로를 검증할 수 있게 했다.
 */
import {
  MODE_STAGES,
  type QuestionType,
  type StageId,
  stageSpec,
} from './stages.js';

export type Mode = 'quick' | 'deep' | 'family';

export interface FsmState {
  mode: Mode;
  stage: StageId;
  /** 현재 단계에서 던진 질문 수. */
  askedInStage: number;
  /** 현재 단계에서 이미 쓴 유형. 같은 단계에서 같은 유형을 반복하지 않는다. */
  usedTypesInStage: QuestionType[];
  /** 마지막 중간 요약 이후 던진 질문 수. */
  sinceSummary: number;
  totalAsked: number;
  done: boolean;
}

/** 몇 개마다 중간 요약을 보여줄지. 기획서 "3~5개 질문마다 중간 요약". */
export const SUMMARY_EVERY = 4;

export type Directive =
  | { kind: 'question'; stage: StageId; questionType: QuestionType; policyRule: string }
  | { kind: 'interim_summary'; stage: StageId; policyRule: string }
  | { kind: 'complete'; policyRule: string };

export function initialState(mode: Mode): FsmState {
  return {
    mode,
    stage: MODE_STAGES[mode][0],
    askedInStage: 0,
    usedTypesInStage: [],
    sinceSummary: 0,
    totalAsked: 0,
    done: false,
  };
}

/**
 * 다음에 무엇을 할지 결정한다. 상태를 바꾸지 않는다 — 호출자가 결과를 받아
 * `advance`로 반영한다. 결정과 반영을 나눠야 "물어봤지만 답을 못 받은" 경우를 다룰 수 있다.
 */
export function next(state: FsmState): Directive {
  if (state.done) return { kind: 'complete', policyRule: 'already_complete' };

  // 중간 요약이 질문보다 우선한다. 사용자가 흐름을 놓치기 전에 끊어 준다.
  if (state.sinceSummary >= SUMMARY_EVERY) {
    return { kind: 'interim_summary', stage: state.stage, policyRule: 'summary_cadence' };
  }

  const type = pickType(state);
  if (type) {
    return {
      kind: 'question',
      stage: state.stage,
      questionType: type,
      policyRule: stageSpec(state.stage).required.includes(type)
        ? 'stage_required_type'
        : 'stage_optional_type',
    };
  }

  const upcoming = nextStage(state);
  if (!upcoming) return { kind: 'complete', policyRule: 'all_stages_covered' };

  // 단계를 넘긴 상태로 다시 판단한다.
  return next({ ...state, stage: upcoming, askedInStage: 0, usedTypesInStage: [] });
}

/** 지시를 수행한 뒤의 상태. */
export function advance(state: FsmState, directive: Directive): FsmState {
  if (directive.kind === 'complete') return { ...state, done: true };

  if (directive.kind === 'interim_summary') {
    return { ...state, sinceSummary: 0 };
  }

  // 질문 지시가 현재 단계보다 앞서 있으면 단계 전이를 함께 반영한다.
  const movedStage = directive.stage !== state.stage;
  return {
    ...state,
    stage: directive.stage,
    askedInStage: movedStage ? 1 : state.askedInStage + 1,
    usedTypesInStage: movedStage
      ? [directive.questionType]
      : [...state.usedTypesInStage, directive.questionType],
    sinceSummary: state.sinceSummary + 1,
    totalAsked: state.totalAsked + 1,
  };
}

/**
 * 현재 단계에서 아직 쓰지 않은 유형을 고른다.
 * 필수 유형이 먼저이고, 최소치를 채우지 못했으면 선택 유형으로 메운다.
 * 최대치에 닿았으면 아무것도 고르지 않아 단계가 넘어간다.
 */
function pickType(state: FsmState): QuestionType | undefined {
  const spec = stageSpec(state.stage);
  if (state.askedInStage >= spec.max) return undefined;

  const pendingRequired = spec.required.filter((t) => !state.usedTypesInStage.includes(t));
  if (pendingRequired.length > 0) return pendingRequired[0];

  if (state.askedInStage >= spec.min) return undefined;

  return spec.optional.find((t) => !state.usedTypesInStage.includes(t));
}

function nextStage(state: FsmState): StageId | undefined {
  const order = MODE_STAGES[state.mode];
  const index = order.indexOf(state.stage);
  return order[index + 1];
}

/**
 * 안전 게이트. FSM 바깥에서 위험이 감지되면 대화를 즉시 끝낸다.
 * 단계 전이로 표현하지 않는 이유: 안전 중단은 흐름의 일부가 아니라 흐름의 중지다.
 */
export function halt(state: FsmState): FsmState {
  return { ...state, done: true };
}

/** 세션 재접속 시 DB의 fsm_state 문자열로부터 복원한다. */
export function serialize(state: FsmState): string {
  return JSON.stringify(state);
}

export function deserialize(raw: string, mode: Mode): FsmState {
  try {
    const parsed = JSON.parse(raw) as FsmState;
    if (!parsed.stage || !MODE_STAGES[parsed.mode]) return initialState(mode);
    return parsed;
  } catch {
    // 초기 구현에서는 fsm_state에 단계 이름만 넣었다. 그 값도 받아들인다.
    return { ...initialState(mode), stage: (raw as StageId) ?? MODE_STAGES[mode][0] };
  }
}
