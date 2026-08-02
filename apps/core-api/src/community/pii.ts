/**
 * 게시 전 민감정보 검사.
 *
 * 기획서 "오늘의 질문" 설계 원칙: 실명·연락처·건강·재무 식별 정보가 감지되면
 * 게시 전에 경고하고 수정을 제안한다. 차단이 아니라 되돌려 보내는 게이트다.
 *
 * 규칙 기반 1차 방어이며, 완전한 탐지를 주장하지 않는다. 사후 신고·모더레이션이
 * 2차 방어이고, AI 서비스의 탐지 모델 연동은 M4 범위다.
 * 버전 문자열은 daily_answers.pii_check_version에 남아 어떤 기준을 통과했는지 추적한다.
 */
export const PII_CHECK_VERSION = 'rules-1';

export type PiiKind =
  | 'phone'
  | 'email'
  | 'resident_number'
  | 'account_number'
  | 'card_number'
  | 'person_name';

export interface PiiSpan {
  start: number;
  end: number;
  kind: PiiKind;
}

const PATTERNS: Array<{ kind: PiiKind; re: RegExp }> = [
  // 주민등록번호: 6자리-7자리
  { kind: 'resident_number', re: /\b\d{6}[-\s]?[1-4]\d{6}\b/g },
  // 카드번호: 4-4-4-4
  { kind: 'card_number', re: /\b\d{4}[-\s]\d{4}[-\s]\d{4}[-\s]\d{4}\b/g },
  // 휴대전화·유선번호
  { kind: 'phone', re: /\b0\d{1,2}[-\s]?\d{3,4}[-\s]?\d{4}\b/g },
  { kind: 'email', re: /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g },
  // 계좌번호로 보이는 숫자 묶음이 은행명과 함께 등장하는 경우
  {
    kind: 'account_number',
    re: /(?:은행|계좌)[^\d]{0,10}\d{2,6}[-\s]?\d{2,6}[-\s]?\d{2,8}/g,
  },
  // 한국어 실명 표기: "이영희 대표", "김철수 사장에게"
  // 직함은 뒤에 조사가 붙는 게 자연스러우므로 경계를 두지 않는다.
  {
    kind: 'person_name',
    re: /[가-힣]{2,4}\s?(?:대표|사장|이사|부장|과장|팀장|선생님|사모님)/g,
  },
  // 한 글자 호칭은 다른 단어 안에 우연히 들어갈 수 있다("김치씨앗").
  // 그래서 호칭 뒤가 문장 끝·비한글이거나 **조사**일 때만 이름으로 본다.
  // 뒤가 한글이면 무조건 배제하면 "홍길동 님께", "강민지씨가"를 놓친다.
  {
    kind: 'person_name',
    re: /[가-힣]{2,4}\s?(?:님|씨|군|양)(?=$|[^가-힣]|께서|께|에게|이랑|하고|[은는이가을를와과도만의])/g,
  },
];

export function detectPii(text: string): PiiSpan[] {
  const spans: PiiSpan[] = [];
  for (const { kind, re } of PATTERNS) {
    // 전역 정규식은 lastIndex를 공유하므로 매번 새로 만든다.
    const pattern = new RegExp(re.source, re.flags);
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      spans.push({ start: match.index, end: match.index + match[0].length, kind });
      if (match[0].length === 0) pattern.lastIndex += 1;
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}
