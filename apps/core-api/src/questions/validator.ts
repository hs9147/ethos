/**
 * 질문 출력 검증기.
 *
 * ADR-0004: LLM이 만든 문장은 이 검증을 통과해야만 사용자에게 간다.
 * 기획서 "질문 엔진의 기본 원칙"을 기계가 확인할 수 있는 규칙으로 옮긴 것이다.
 *
 * 검증은 보수적이다. 애매하면 통과시키지 않고 폴백 질문을 쓴다 —
 * 밋밋한 질문이 유도 질문보다 낫다.
 */

export type ViolationKind =
  | 'not_a_question'
  | 'multiple_questions'
  | 'leading'
  | 'advice'
  | 'deterministic_labeling'
  | 'duplicate'
  | 'too_long';

export interface ValidationResult {
  ok: boolean;
  violations: ViolationKind[];
}

/** 한 번에 하나만 묻는다. */
const QUESTION_MARK = /[?？]/g;

/** 결론으로 몰아가는 표현. "~하는 게 좋지 않을까요" 같은 유도형. */
const LEADING_PATTERNS = [
  /좋지\s?않을까요/,
  /해야\s?하지\s?않(을까요|나요)/,
  /낫지\s?않을까요/,
  /맞지\s?않나요/,
  /그렇지\s?않(을까요|나요)/,
];

/**
 * 조언·결론 제시. Ethos는 답을 주지 않는다.
 *
 * 특정 동사가 아니라 구문을 잡는다. "하시는 것이 좋습니다"만 막으면
 * "넘기시는 것이 좋습니다"가 그대로 통과한다.
 */
const ADVICE_PATTERNS = [
  /(하|이|되)?십시오/,
  /하세요/,
  /하시길/,
  /추천(합니다|드립니다|해요)/,
  /권(합니다|장합니다|고합니다|해요)/,
  // "…것이 좋습니다", "…것이 낫습니다", "…쪽이 좋겠습니다" 같은 권고 구문
  /(것|쪽|편)이\s?(좋|낫)(습니다|겠습니다|아요|을\s?것)/,
  /해야\s?(합니다|할\s?것|겠습니다)/,
];

/** "당신은 원래 이런 사람" 류의 단정. 기획서가 명시적으로 금지한 표현. */
const DETERMINISTIC_PATTERNS = [
  /당신은\s?원래/,
  /당신은\s?(늘|항상|언제나)/,
  /(성격|성향)상\s?당신은/,
];

const MAX_LENGTH = 200;

export function validateQuestion(text: string, previous: readonly string[] = []): ValidationResult {
  const violations: ViolationKind[] = [];
  const trimmed = text.trim();

  const marks = trimmed.match(QUESTION_MARK)?.length ?? 0;
  if (marks === 0) violations.push('not_a_question');
  if (marks > 1) violations.push('multiple_questions');

  if (trimmed.length > MAX_LENGTH) violations.push('too_long');
  if (LEADING_PATTERNS.some((re) => re.test(trimmed))) violations.push('leading');
  if (ADVICE_PATTERNS.some((re) => re.test(trimmed))) violations.push('advice');
  if (DETERMINISTIC_PATTERNS.some((re) => re.test(trimmed))) {
    violations.push('deterministic_labeling');
  }
  if (previous.some((p) => isNearDuplicate(p, trimmed))) violations.push('duplicate');

  return { ok: violations.length === 0, violations };
}

/**
 * 같은 질문을 표현만 바꿔 반복하지 않는다.
 * 조사·공백·문장부호를 걷어낸 뒤 토큰 자카드 유사도로 판정한다.
 * 형태소 분석 없이도 "무엇을 잃고 싶지 않나요"와 "잃고 싶지 않은 것은 무엇인가요"를 잡는다.
 */
export function isNearDuplicate(a: string, b: string, threshold = 0.6): boolean {
  const left = tokenize(a);
  const right = tokenize(b);
  if (left.size === 0 || right.size === 0) return false;

  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  const union = left.size + right.size - shared;
  return union > 0 && shared / union >= threshold;
}

/** 의문형 어미. 먼저 떼어야 "무엇인가요"와 "무엇을"이 같은 토큰이 된다. */
const QUESTION_ENDINGS = /(입니까|습니까|인가요|을까요|ㄹ까요|나요|가요|까요|는지|은지|을지)$/;
const PARTICLES = /(에서|으로|까지|부터|은|는|이|가|을|를|에|로|와|과|의|도|만)$/;

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .replace(/[^\p{Letter}\p{Number}\s]/gu, ' ')
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length > 1)
      .map((w) => w.replace(QUESTION_ENDINGS, ''))
      .map((w) => w.replace(PARTICLES, ''))
      .filter((w) => w.length > 1),
  );
}
