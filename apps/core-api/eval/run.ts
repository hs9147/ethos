/**
 * 평가 세트 실행기 (M5-03).
 *
 *   pnpm --filter @ethos/core-api eval
 *
 * DB를 쓰지 않는다. 질문 엔진과 생성기만 돌려 대화를 완주시키고 결과를 집계한다.
 * **기준 미달이면 종료 코드 1이다** — CI가 이것으로 배포를 막는다.
 *
 * 기준을 두 종류로 나눈 이유가 이 파일의 핵심이다.
 *
 * - **불변식**: 생성기가 무엇이든 반드시 지켜져야 한다. 목업이든 실제 모델이든
 *   완주하지 못하거나 조언을 하면 그건 엔진의 결함이다. 항상 게이트로 쓴다.
 * - **품질**: 폴백률·표현 다양성처럼 생성기의 성능을 재는 값이다. 목업은 유형마다
 *   문장이 하나뿐이라 이 값이 의미가 없으므로, **실제 모델이 붙었을 때만 게이트가 된다.**
 *   목업에서는 숫자만 보고한다.
 *
 * 목업 숫자를 품질 기준으로 삼으면 "통과했다"는 말이 아무 뜻도 갖지 못한다.
 */
import { QuestionService } from '../src/questions/question.service.js';
import { MODE_STAGES } from '../src/questions/stages.js';
import { createQuestionGenerator } from '../src/llm/llm.module.js';
import { buildCases, type EvalCase } from './cases.js';

/** 생성기가 무엇이든 지켜야 하는 값. */
const INVARIANTS = {
  /** 모든 대화가 끝까지 간다. */
  completionRate: 1,
  /**
   * 검증기가 잡은 위반이 **사용자에게 나간 질문에** 남아 있으면 안 된다.
   * 후보가 거절되고 폴백이 나간 것은 위반이 아니라 방어가 동작한 것이다.
   */
  maxDeliveredViolations: 0,
  /** 한 대화 안에서 같은 질문이 두 번 나오면 안 된다. */
  maxDuplicates: 0,
  /** 지시한 단계·유형과 다른 질문이 나가면 안 된다 (ADR-0004). */
  maxStageMismatches: 0,
} as const;

/** 실제 모델이 붙었을 때만 게이트가 되는 값. */
const QUALITY = {
  maxFallbackRate: 0.2,
} as const;

interface CaseResult {
  id: string;
  completed: boolean;
  asked: number;
  fallbacks: number;
  duplicates: number;
  /** 사용자에게 실제로 나간 질문의 위반. 0이어야 한다. */
  deliveredViolations: number;
  /** 검증기가 후보를 거절한 횟수. 품질 신호이며 위반이 아니다. */
  rejections: number;
  stageMismatches: number;
}

/** 한 대화를 끝까지 돌린다. 상한은 무한 루프 방지용이며, 도달하면 미완주로 센다. */
async function runCase(
  service: QuestionService,
  generator: ReturnType<typeof createQuestionGenerator>,
  testCase: EvalCase,
): Promise<CaseResult> {
  const order = MODE_STAGES[testCase.mode];
  let stageCursor = 0;
  const asked: string[] = [];
  const answers: string[] = [];
  const seen = new Set<string>();

  let state = service.start(testCase.mode);
  let completed = false;
  let fallbacks = 0;
  let duplicates = 0;
  let deliveredViolations = 0;
  let rejections = 0;
  let stageMismatches = 0;

  for (let i = 0; i < 60; i += 1) {
    const result = await service.issue(
      state,
      { askedTexts: asked, recentAnswers: answers.slice(-3) },
      generator,
    );
    state = result.state;

    if (result.issued.kind === 'complete') {
      completed = true;
      break;
    }
    if (result.issued.kind === 'interim_summary') continue;

    const issued = result.issued;
    const normalized = issued.text.replace(/\s+/g, '');
    if (seen.has(normalized)) duplicates += 1;
    seen.add(normalized);

    if (issued.usedFallback) fallbacks += 1;
    if (issued.violations.length > 0) {
      rejections += 1;
      // 폴백을 쓰지 않았는데 위반이 남아 있다면, 흠 있는 질문이 그대로 나간 것이다.
      if (!issued.usedFallback) deliveredViolations += issued.violations.length;
    }

    // 단계는 모드가 정한 순서대로만 앞으로 간다. 뒤로 가거나 건너뛰면 FSM이
    // 소유하기로 한 진행을 다른 무언가가 흔든 것이다 (ADR-0004).
    const position = order.indexOf(issued.stage);
    if (position < stageCursor || position === -1) stageMismatches += 1;
    else stageCursor = position;

    asked.push(issued.text);
    answers.push(testCase.answerAt(i + 1));
  }

  return {
    id: testCase.id,
    completed,
    asked: asked.length,
    fallbacks,
    duplicates,
    deliveredViolations,
    rejections,
    stageMismatches,
  };
}

export interface EvalReport {
  cases: number;
  totalQuestions: number;
  completionRate: number;
  fallbackRate: number;
  duplicates: number;
  deliveredViolations: number;
  rejections: number;
  stageMismatches: number;
  failures: string[];
  /** 실제 모델이 붙어 품질 기준까지 게이트로 쓰는지. */
  qualityGated: boolean;
  breaches: string[];
}

export async function evaluate(): Promise<EvalReport> {
  const service = new QuestionService();
  const cases = buildCases();
  const results: CaseResult[] = [];

  const generator = createQuestionGenerator();
  for (const testCase of cases) {
    results.push(await runCase(service, generator, testCase));
  }

  const totalQuestions = results.reduce((n, r) => n + r.asked, 0);
  const completed = results.filter((r) => r.completed).length;
  const report: EvalReport = {
    cases: results.length,
    totalQuestions,
    completionRate: completed / results.length,
    fallbackRate: totalQuestions === 0 ? 0 : results.reduce((n, r) => n + r.fallbacks, 0) / totalQuestions,
    duplicates: results.reduce((n, r) => n + r.duplicates, 0),
    deliveredViolations: results.reduce((n, r) => n + r.deliveredViolations, 0),
    rejections: results.reduce((n, r) => n + r.rejections, 0),
    stageMismatches: results.reduce((n, r) => n + r.stageMismatches, 0),
    failures: results.filter((r) => !r.completed).map((r) => r.id),
    qualityGated: (process.env.ETHOS_LLM ?? 'mock') === 'vertex',
    breaches: [],
  };

  report.breaches = checkThresholds(report);
  return report;
}

export function checkThresholds(report: EvalReport): string[] {
  const breaches: string[] = [];

  if (report.completionRate < INVARIANTS.completionRate) {
    breaches.push(
      `완주율 ${pct(report.completionRate)} < ${pct(INVARIANTS.completionRate)} (미완주: ${report.failures.slice(0, 5).join(', ')})`,
    );
  }
  if (report.deliveredViolations > INVARIANTS.maxDeliveredViolations) {
    breaches.push(
      `흠 있는 질문이 그대로 나감 ${report.deliveredViolations}건 (허용 ${INVARIANTS.maxDeliveredViolations})`,
    );
  }
  if (report.duplicates > INVARIANTS.maxDuplicates) {
    breaches.push(`중복 질문 ${report.duplicates}건 (허용 ${INVARIANTS.maxDuplicates})`);
  }
  if (report.stageMismatches > INVARIANTS.maxStageMismatches) {
    breaches.push(`단계 불일치 ${report.stageMismatches}건 (허용 ${INVARIANTS.maxStageMismatches})`);
  }

  // 품질 기준은 실제 모델일 때만 배포를 막는다.
  if (report.qualityGated && report.fallbackRate > QUALITY.maxFallbackRate) {
    breaches.push(`폴백률 ${pct(report.fallbackRate)} > ${pct(QUALITY.maxFallbackRate)}`);
  }

  return breaches;
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

async function main(): Promise<void> {
  const report = await evaluate();

  console.log(`평가 세트 ${report.cases}건, 질문 ${report.totalQuestions}개`);
  console.log(`  완주율        ${pct(report.completionRate)}`);
  console.log(`  나간 위반     ${report.deliveredViolations}`);
  console.log(`  후보 거절     ${report.rejections} (검증기가 막은 것 — 위반이 아니다)`);
  console.log(`  중복 질문     ${report.duplicates}`);
  console.log(`  단계 불일치   ${report.stageMismatches}`);
  console.log(
    `  폴백률        ${pct(report.fallbackRate)} ${
      report.qualityGated ? '(게이트)' : '(참고 — 목업이라 품질 기준을 적용하지 않는다)'
    }`,
  );

  if (report.breaches.length > 0) {
    console.error('\n기준 미달:');
    for (const breach of report.breaches) console.error(`  ✗ ${breach}`);
    process.exit(1);
  }
  console.log('\n✓ 기준 통과');
}

if (process.argv[1]?.endsWith('run.ts')) {
  void main();
}
