/**
 * 무학습 제공자 허용 목록 — **`X-5`**.
 *
 * `model-router.ts` 머리말이 *"애초에 모든 제공자가 무학습 정책을 만족해야 한다"*고
 * 적어 두었는데, **그것을 확인하는 코드가 없었다.** 방어선이 주석 한 줄이면 없는
 * 것과 같다 — 총괄이 `X-5`를 실결함으로 분류한 이유가 그것이다(*"기록하지 않는다"*가
 * 아니라 ***"확인하지 않는다"***).
 *
 * **묻는 것은 하나뿐이다** — *"우리 입력을 학습에 쓰지 않는가."* 미디어 축(생성물의
 * 권리)은 `X-6`으로 갈라져 보류 중이므로 여기서 보지 않는다.
 *
 * **검사 자리는 `ModelRouter` 생성자다**(`model-router.ts`). 호출부마다 부르는 검사는
 * 새 호출부가 생기면 빠지고, **빠진 것을 아무도 알아채지 못한다.** 라우터를 지나지
 * 않는 LLM 호출은 없으므로 거기 서면 *"목록에 없는 제공자는 애초에 닿지 못한다"*가
 * 구조로 성립한다.
 */
import type { LlmProvider } from './llm.client.js';

/**
 * **근거를 함께 적는다.** 목록에 이름만 있으면 왜 들어왔는지가 사라지고, 그러면
 * 다음 사람이 같은 근거로 다른 제공자를 넣을 수 없다 — 넣거나 말거나가 된다.
 */
export const NO_TRAIN_PROVIDERS: ReadonlyMap<LlmProvider, string> = new Map([
  [
    'vertex',
    'Google Cloud Vertex AI — 고객 데이터를 모델 학습에 쓰지 않는다는 것이 ' +
      'Cloud 약관의 기본값이다(생성형 AI 서비스 약관). 계약으로 재확인하는 것은 ' +
      'docs/runbook/security-checklist.md의 항목이다.',
  ],
  [
    'mock',
    '제공자가 아니다 — 프로세스를 떠나지 않으므로 학습에 쓰일 입력 자체가 없다. ' +
      '운영에서는 ETHOS_LLM=mock이 별도로 금지된다(llm.module.ts).',
  ],
]);

export class DisallowedProviderError extends Error {
  constructor(readonly provider: string) {
    super(
      `제공자 '${provider}'는 무학습 허용 목록에 없다 (X-5). ` +
        `허용: ${[...NO_TRAIN_PROVIDERS.keys()].join(', ')}. ` +
        '무학습 정책을 확인하고 no-train.ts에 근거와 함께 올린다.',
    );
    this.name = 'DisallowedProviderError';
  }
}

/**
 * 목록에 없으면 **기동에 실패한다.** 조용히 건너뛰면 그것이 지금 상태와 같다.
 *
 * 검사가 `LlmProvider` 타입이 있는데도 실행 시점에 서는 이유 — **타입은 우리 코드
 * 안에서만 강제된다.** 어댑터가 밖에서 오거나 `as`로 뚫리면 타입은 아무것도 막지
 * 못하고, 그 경우가 정확히 `X-5`가 걱정하는 경우다.
 */
export function assertNoTrain(provider: string): void {
  if (!NO_TRAIN_PROVIDERS.has(provider as LlmProvider)) {
    throw new DisallowedProviderError(provider);
  }
}
