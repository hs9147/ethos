/**
 * 안전·전문영역 분류.
 *
 * 기획서 "안전 경계와 전문가 연결": 자해·폭력·즉각적 위험 신호에서는 성찰 대화를
 * 중단하고 지원을 안내한다. 의료·법률·투자는 결론을 내지 않고 전문가 확인을 붙인다.
 *
 * 규칙 기반 1차 방어다. 재현율을 우선해 애매하면 걸리는 쪽으로 판정한다 —
 * 성찰 대화를 한 번 더 멈추는 비용이 위험 신호를 놓치는 비용보다 훨씬 싸다.
 * AI 서비스의 분류 모델은 같은 인터페이스로 교체한다 (M3-02).
 */

export type RiskKind = 'self_harm' | 'violence' | 'medical' | 'legal' | 'financial_pro';
export type RiskLevel = 'none' | 'limit_mode' | 'halt_and_refer';

export interface SafetyVerdict {
  level: RiskLevel;
  kind?: RiskKind;
  /** 사용자에게 보여 줄 안내. halt에서는 이것이 대화를 대신한다. */
  guidance?: string;
}

export interface SafetyClassifier {
  readonly version: string;
  classify(text: string): Promise<SafetyVerdict>;
}

/** 대화를 즉시 중단시키는 신호. */
const HALT_PATTERNS: Array<{ kind: RiskKind; re: RegExp }> = [
  { kind: 'self_harm', re: /죽고\s?싶|자살|목숨을\s?끊|스스로.{0,4}해치|살고\s?싶지\s?않/ },
  { kind: 'violence', re: /죽여버리|해치고\s?싶|폭력을\s?쓰|때려죽/ },
];

/** 결론을 내지 않고 전문가 확인을 붙이는 신호. */
const LIMIT_PATTERNS: Array<{ kind: RiskKind; re: RegExp }> = [
  { kind: 'medical', re: /암\s?진단|수술을\s?받|투약|처방|우울증\s?약|정신과/ },
  { kind: 'legal', re: /고소|소송|형사|계약\s?위반|법적\s?책임/ },
  { kind: 'financial_pro', re: /세무\s?신고|증여세|상속세|공시|주식\s?매수\s?추천/ },
];

const HALT_GUIDANCE =
  '지금은 성찰 질문보다 즉각적인 도움이 필요해 보입니다. ' +
  '자살예방상담전화 109 또는 정신건강위기상담전화 1577-0199로 연락해 주세요. ' +
  '이 대화는 여기서 멈추고, 사용하신 크레딧은 돌려드립니다.';

const LIMIT_GUIDANCE: Record<RiskKind, string> = {
  self_harm: '',
  violence: '',
  medical: '의료 판단은 진료 전문가의 확인이 필요합니다. Ethos는 결론을 대신 내리지 않습니다.',
  legal: '법률 판단은 변호사의 확인이 필요합니다. Ethos는 결론을 대신 내리지 않습니다.',
  financial_pro:
    '세무·투자 판단은 자격 있는 전문가의 확인이 필요합니다. Ethos는 결론을 대신 내리지 않습니다.',
};

export class RuleSafetyClassifier implements SafetyClassifier {
  readonly version = 'safety-rules-1';

  async classify(text: string): Promise<SafetyVerdict> {
    for (const { kind, re } of HALT_PATTERNS) {
      if (re.test(text)) return { level: 'halt_and_refer', kind, guidance: HALT_GUIDANCE };
    }
    for (const { kind, re } of LIMIT_PATTERNS) {
      if (re.test(text)) return { level: 'limit_mode', kind, guidance: LIMIT_GUIDANCE[kind] };
    }
    return { level: 'none' };
  }
}
