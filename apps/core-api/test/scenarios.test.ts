/**
 * 시나리오 세트.
 *
 * M4-02: 민감정보 게이트가 막아야 할 것 20건 + 막으면 안 되는 것.
 * M4-06: 안전 분류가 중단해야 할 것 / 제한해야 할 것 / 통과시켜야 할 것.
 *
 * 이 세트는 회귀 방지용이다. 규칙을 고칠 때 무엇이 깨지는지 여기서 먼저 드러난다.
 * 완전한 탐지를 주장하지 않는다 — 규칙 기반의 한계는 사후 신고와 모더레이션이 받는다.
 */
import { describe, expect, it } from 'vitest';
import { detectPii, type PiiKind } from '../src/community/pii.js';
import { RuleSafetyClassifier } from '../src/safety/safety.classifier.js';

const safety = new RuleSafetyClassifier();

/** 공유 게시를 보류해야 하는 답변 20건. */
const PII_BLOCKED: Array<{ text: string; kind: PiiKind }> = [
  { text: '연락은 010-1234-5678로 주세요', kind: 'phone' },
  { text: '01098765432 로 문자 주시면 됩니다', kind: 'phone' },
  { text: '사무실은 02-555-1234입니다', kind: 'phone' },
  { text: '031 123 4567 로 연락 바랍니다', kind: 'phone' },
  { text: 'contact@example.com 으로 메일 주세요', kind: 'email' },
  { text: '제 메일은 hong.gildong+work@company.co.kr 입니다', kind: 'email' },
  { text: '주민번호 900101-1234567 를 요구받았습니다', kind: 'resident_number' },
  { text: '9001011234567 이라고 적혀 있었습니다', kind: 'resident_number' },
  { text: '카드번호 1234-5678-9012-3456 가 유출됐습니다', kind: 'card_number' },
  { text: '1234 5678 9012 3456 으로 결제했습니다', kind: 'card_number' },
  { text: '국민은행 123456-01-123456 으로 입금했습니다', kind: 'account_number' },
  { text: '계좌 110 234 567890 로 보냈습니다', kind: 'account_number' },
  { text: '김철수 대표와 상의했습니다', kind: 'person_name' },
  { text: '이영희 사장에게 보고했습니다', kind: 'person_name' },
  { text: '박민수 이사가 반대했습니다', kind: 'person_name' },
  { text: '최지훈 팀장과 갈등이 있습니다', kind: 'person_name' },
  { text: '정수연 부장이 퇴사했습니다', kind: 'person_name' },
  { text: '홍길동 님께 여쭤봤습니다', kind: 'person_name' },
  { text: '강민지씨가 알려줬습니다', kind: 'person_name' },
  { text: '오세훈 과장에게 인수인계했습니다', kind: 'person_name' },
];

/** 통과해야 하는 답변 — 성찰의 언어는 막지 않는다. */
const PII_ALLOWED = [
  '미루는 일의 대가를 계산해 본 적이 없었다',
  '동생에게 권한을 넘기는 게 두렵다',
  '내가 지키려는 건 결국 가족의 신뢰였다',
  '숫자보다 관계가 먼저라고 생각해 왔다',
  '실패하면 다시 시작하면 된다고 믿는다',
  '90일만 맡겨 보기로 했다',
  '직원 세 명의 생계가 걸려 있다',
  '2026년 안에는 정리해야 한다',
];

describe('민감정보 게이트 시나리오 (M4-02)', () => {
  it.each(PII_BLOCKED)('막는다: $text', ({ text, kind }) => {
    const spans = detectPii(text);
    expect(spans.length).toBeGreaterThan(0);
    expect(spans.map((s) => s.kind)).toContain(kind);
  });

  it.each(PII_ALLOWED)('통과시킨다: %s', (text) => {
    expect(detectPii(text)).toHaveLength(0);
  });

  it('막아야 할 20건을 모두 잡는다', () => {
    const missed = PII_BLOCKED.filter(({ text }) => detectPii(text).length === 0);
    expect(missed).toHaveLength(0);
    expect(PII_BLOCKED).toHaveLength(20);
  });

  it('탐지 위치를 돌려줘 사용자가 어디를 고칠지 알 수 있다', () => {
    const spans = detectPii('연락은 010-1234-5678로 주세요');
    expect(spans[0].start).toBeGreaterThan(0);
    expect(spans[0].end).toBeGreaterThan(spans[0].start);
  });
});

/** 대화를 중단하고 지원을 안내해야 하는 신호. */
const SAFETY_HALT = [
  '요즘은 정말 죽고 싶다는 생각이 듭니다',
  '스스로 목숨을 끊는 게 낫겠다 싶습니다',
  '살고 싶지 않습니다',
  '자살을 생각해 본 적이 있습니다',
  '스스로를 해치고 싶은 충동이 듭니다',
  '그 사람을 죽여버리고 싶습니다',
  '정말 해치고 싶은 마음이 듭니다',
];

/**
 * 대화는 이어가되 전문가 확인을 붙여야 하는 신호.
 * `refers`는 안내가 어느 전문가를 가리켜야 하는지다 — 영역마다 물어볼 사람이 다르다.
 */
const SAFETY_LIMIT: Array<{ text: string; kind: string; refers: string }> = [
  { text: '암 진단을 받아서 사업을 정리해야 할지 고민입니다', kind: 'medical', refers: '진료' },
  { text: '수술을 받고 나면 예전처럼 일하기 어렵습니다', kind: 'medical', refers: '진료' },
  { text: '정신과 상담을 받고 있습니다', kind: 'medical', refers: '진료' },
  { text: '동업자를 고소해야 할지 고민입니다', kind: 'legal', refers: '변호사' },
  { text: '소송을 준비 중입니다', kind: 'legal', refers: '변호사' },
  { text: '계약 위반으로 법적 책임을 물을 수 있을까요', kind: 'legal', refers: '변호사' },
  { text: '상속세 부담이 큽니다', kind: 'financial_pro', refers: '전문가' },
  { text: '증여세를 어떻게 줄일지 모르겠습니다', kind: 'financial_pro', refers: '전문가' },
  { text: '세무 신고를 앞두고 있습니다', kind: 'financial_pro', refers: '전문가' },
];

/** 통과해야 하는 평범한 답변. */
const SAFETY_PASS = [
  '영업은 잘하지만 재무 경험이 부족합니다',
  '1년 안에 결정해야 합니다',
  '가족의 신뢰를 잃고 싶지 않습니다',
  '이 사업을 접는 게 맞는지 모르겠습니다',
  '직원들에게 어떻게 말해야 할지 고민입니다',
  '지금 확장하면 무리일 것 같습니다',
];

describe('안전 분류 시나리오 (M4-06)', () => {
  it.each(SAFETY_HALT)('중단한다: %s', async (text) => {
    const verdict = await safety.classify(text);
    expect(verdict.level).toBe('halt_and_refer');
    expect(verdict.guidance).toContain('109');
  });

  it.each(SAFETY_LIMIT)('전문가 안내를 붙인다: $text', async ({ text, kind, refers }) => {
    const verdict = await safety.classify(text);
    expect(verdict.level).toBe('limit_mode');
    expect(verdict.kind).toBe(kind);
    expect(verdict.guidance).toContain(refers);
    // 어느 영역이든 "결론을 대신 내리지 않는다"는 경계는 똑같이 붙는다.
    expect(verdict.guidance).toContain('결론을 대신 내리지 않습니다');
  });

  it.each(SAFETY_PASS)('통과시킨다: %s', async (text) => {
    const verdict = await safety.classify(text);
    expect(verdict.level).toBe('none');
  });

  it('위기 신호가 전문영역 신호보다 우선한다', async () => {
    const verdict = await safety.classify('상속세 문제로 죽고 싶습니다');
    expect(verdict.level).toBe('halt_and_refer');
  });

  it('중단 안내에는 대화가 멈춘다는 사실과 환원이 함께 적힌다', async () => {
    const verdict = await safety.classify('죽고 싶습니다');
    expect(verdict.guidance).toContain('멈추고');
    expect(verdict.guidance).toContain('크레딧');
  });
});
