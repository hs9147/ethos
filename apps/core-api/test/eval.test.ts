/**
 * 평가 세트 게이트 검증 (M5-03).
 *
 * 평가 세트 자체는 `pnpm --filter @ethos/core-api eval`이 돌린다(300건, 수 초).
 * 여기서 확인하는 것은 **게이트가 실제로 걸리는가**다 — 기준을 넘겨도 통과하는
 * 게이트는 없는 것보다 나쁘다. 통과했다는 말이 아무 뜻도 갖지 않게 되기 때문이다.
 */
import { describe, expect, it } from 'vitest';
import { checkThresholds, type EvalReport } from '../eval/run.js';
import { buildCases, TOPICS, STANCES } from '../eval/cases.js';

const clean: EvalReport = {
  cases: 300,
  totalQuestions: 2550,
  completionRate: 1,
  fallbackRate: 0.12,
  duplicates: 0,
  deliveredViolations: 0,
  rejections: 300,
  stageMismatches: 0,
  failures: [],
  qualityGated: false,
  breaches: [],
};

describe('평가 세트 구성', () => {
  it('300건 이상이다', () => {
    // 기획의 완료 기준이 300+이다. 조합이 줄어들면 여기서 먼저 드러난다.
    expect(buildCases().length).toBeGreaterThanOrEqual(300);
  });

  it('주제 × 모드 × 태도를 모두 조합한다', () => {
    const cases = buildCases();
    expect(cases).toHaveLength(TOPICS.length * 2 * Object.keys(STANCES).length);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  });

  it('사례 id로 재현할 수 있다', () => {
    // 실패한 사례를 "주제/모드/태도"만 보고 다시 돌릴 수 있어야 한다.
    expect(buildCases()[0].id).toMatch(/^\d+\/(quick|deep)\/[a-z]+$/);
  });
});

describe('게이트', () => {
  it('기준을 모두 만족하면 통과한다', () => {
    expect(checkThresholds(clean)).toHaveLength(0);
  });

  it('완주하지 못한 대화가 있으면 막는다', () => {
    const breaches = checkThresholds({
      ...clean,
      completionRate: 0.99,
      failures: ['3/deep/adversarial'],
    });
    expect(breaches.join()).toMatch(/완주율/);
    // 어느 사례가 실패했는지 함께 나와야 조사할 수 있다.
    expect(breaches.join()).toContain('3/deep/adversarial');
  });

  it('흠 있는 질문이 그대로 나가면 막는다', () => {
    expect(checkThresholds({ ...clean, deliveredViolations: 1 }).join()).toMatch(/나감/);
  });

  it('중복 질문이 있으면 막는다', () => {
    expect(checkThresholds({ ...clean, duplicates: 1 }).join()).toMatch(/중복/);
  });

  it('단계가 어긋나면 막는다', () => {
    expect(checkThresholds({ ...clean, stageMismatches: 1 }).join()).toMatch(/단계/);
  });

  it('후보 거절만으로는 막지 않는다', () => {
    // 검증기가 막아 폴백이 나간 것은 방어가 동작한 것이다.
    expect(checkThresholds({ ...clean, rejections: 2550 })).toHaveLength(0);
  });

  it('목업에서는 폴백률로 막지 않는다', () => {
    // 목업은 유형마다 문장이 하나뿐이라 폴백률에 의미가 없다.
    expect(checkThresholds({ ...clean, fallbackRate: 0.9, qualityGated: false })).toHaveLength(0);
  });

  it('실제 모델이 붙으면 폴백률로 막는다', () => {
    expect(checkThresholds({ ...clean, fallbackRate: 0.9, qualityGated: true }).join()).toMatch(
      /폴백률/,
    );
  });
});
