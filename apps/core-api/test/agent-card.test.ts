/**
 * Agent Card 검증 (docs/agent-card.md §4).
 *
 * 프로브가 보는 것을 여기서 미리 본다. 특히 **판정 skill이 없다**는 사실은 카드가
 * 공개 표면이므로 여기서 고정해 둘 값어치가 있다 — 분류 태그가 제품 원칙을
 * 노출 표면의 사실로 만든다.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { AgentCardController, ANS_NAME, buildAgentCard } from '../src/a2a/agent-card.controller.js';

const controller = new AgentCardController();
const original = process.env.A2A_BASE_URL;

afterEach(() => {
  if (original === undefined) delete process.env.A2A_BASE_URL;
  else process.env.A2A_BASE_URL = original;
});

describe('카드 게시 조건', () => {
  /**
   * 주소를 지어내 카드를 세워 두면 프로브가 `endpoint_unreachable`을 붙인다.
   * 아직 없다고 하는 편이 낫다.
   */
  it('A2A endpoint가 설정되지 않으면 카드를 내주지 않는다', () => {
    delete process.env.A2A_BASE_URL;

    expect(() => controller.card()).toThrowError(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it('설정되면 그 주소를 카드에 담는다', () => {
    process.env.A2A_BASE_URL = 'https://ethos.internal/a2a';

    const card = controller.card();

    expect(card.url).toBe('https://ethos.internal/a2a');
    expect(card.supportedInterfaces).toEqual([
      { url: 'https://ethos.internal/a2a', protocolBinding: 'JSONRPC' },
    ]);
  });
});

describe('규격 요구', () => {
  const card = buildAgentCard('https://ethos.internal/a2a');

  it('A2A v1.0.1이고 supportedInterfaces로 전송을 선언한다', () => {
    expect(card.protocolVersion).toBe('1.0.1');
    // 0.x의 preferredTransport가 아니다.
    expect(card).not.toHaveProperty('preferredTransport');
  });

  it('모든 skill이 분류 태그를 정확히 하나 갖는다 (V2)', () => {
    for (const skill of card.skills) {
      const kinds = skill.tags.filter((t) => t.startsWith('chofam:kind/'));
      expect(kinds).toHaveLength(1);
    }
  });

  /**
   * **대상 선언**(v1.6 §7.1). 문서에는 반영됐는데 카드 코드가 따라오지 않아
   * `R10` 미충족이었다 — 그 사이 신청했다면 등재 심사에서 떨어졌다.
   *
   * **빠뜨린 카드가 심사가 아니라 여기서 먼저 걸리게 한다.** skill이 하나뿐인 지금은
   * 눈으로도 보이지만, 하나 더 붙는 날 조용히 빠지는 것이 이 태그다.
   */
  it('모든 skill이 대상 선언을 갖는다 (V8 · R10)', () => {
    for (const skill of card.skills) {
      expect(skill.tags).toContain('chofam:scope/party');
    }
  });

  it('확장이 ANS 이름을 담는다 (V5)', () => {
    const ans = card.capabilities.extensions.find((e) => e.params?.name);
    expect(ans?.params.name).toBe(ANS_NAME);
    // ANS를 모르는 표준 클라이언트도 이 카드를 쓸 수 있어야 한다.
    expect(ans?.required).toBe(false);
  });

  it('securitySchemes가 선언되어 있다 (V6)', () => {
    expect(Object.keys(card.securitySchemes)).toContain('userBearer');
    expect(card.security).toEqual([{ userBearer: [] }]);
  });
});

describe('원칙이 표면에 드러난다', () => {
  const card = buildAgentCard('https://ethos.internal/a2a');

  /**
   * 판정을 반환하는 skill이 있었다면 그것은 advisory로 분류될 수 없었다.
   * 카드가 공개 표면이므로 이 사실이 밖에서 확인된다.
   */
  it('실행성 skill이 없고 자문 하나뿐이다', () => {
    expect(card.skills).toHaveLength(1);
    expect(card.skills[0].tags).toContain('chofam:kind/advisory');

    const tags = card.skills.flatMap((s) => s.tags);
    expect(tags).not.toContain('chofam:kind/action');
  });

  it('설명에 판정을 반환하지 않는다고 적혀 있다', () => {
    expect(card.description).toContain('판정을 반환하지 않는다');
  });
});
