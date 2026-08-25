/**
 * society 원장 클라이언트 (IR-9 ①).
 *
 * **에이전트로 불린 세션만 여기로 간다.** 자체 앱 사용자의 크레딧은 ethos에 남는다 —
 * 주관자가 그은 경계다. 그래서 이 클라이언트는 `CreditService`를 대체하지 않고
 * **그 옆에 선다.**
 *
 * 계약의 의미는 [5차 답변](../../../../docs/work-order-answer-5.md)에서 확정됐고
 * 총괄이 그대로 채택했다.
 *
 * - **금액을 싣지 않는다.** `mode`만 보내고 society가 `(에이전트, mode)` 표에서 고른다.
 *   부르는 쪽이 값을 정하면 원장이 자기가 모르는 금액을 찍게 된다
 * - **`party_id`를 싣지 않는다.** ethos는 그것을 모른다 — 접합 키는 `(issuer, subject)`이고
 *   파티로 푸는 것은 society 몫이다. 여기서 알게 되면 소유 축이 두 곳에 생긴다
 * - **`agentRef`를 싣는다.** 없으면 society가 어느 에이전트인지 몰라 가격표가 서 있어도
 *   값을 고를 수 없다(`ledger.ts:209`)
 * - **환원은 세션 id만 보낸다.** 금액을 받는 API를 만들지 않는다 — society가 그 세션의
 *   차감 행을 찾아 **빠져나간 lot 그대로** 되돌려야 만료일이 어긋나지 않는다
 * - **멱등 키는 하나다.** `:index` 접미사는 lot 분할의 일부이고 그 분할은 society 사정이다
 *
 * > ~~**전선 형태(경로·필드 이름·인증)는 아직 확인하지 못했다.**~~ **확인했다 (2026-08-25).**
 * > society `src/server.ts`의 `/ledger/consume`·`/ledger/refund`와 대조했고 **경로와
 * > 필드 이름은 맞았다.** 하나가 틀렸다 — **환원 사유**다.
 * >
 * > `/ledger/refund`는 `safety_halt`·`session_creation_failed` **둘만** 받고 나머지를
 * > `400`으로 거절하는데, 이쪽은 `'safety halt refund'`·`'session creation failed'`를
 * > 보내고 있었다. **로컬 원장은 사유를 자유 문자열로 받으므로 그 경로에서는 드러나지
 * > 않았고**, society 원장(= A2A 경로)이 아직 안 돌아 조용히 남아 있었다.
 * > `RefundReason` 형으로 고정했다 — 값을 늘리려면 society 쪽을 먼저 늘려야 한다.
 */
import { ApiError } from '../common/errors.js';
import type { SessionMode } from './credit.service.js';

/** 원장 왕복이 이보다 오래 걸리면 세션이 열리지 않는 편이 낫다. */
const TIMEOUT_MS = 10_000;

/** 어느 신원의 몫으로 차감하는가. 파티로 푸는 것은 society가 한다. */
export interface SocietyPayer {
  issuer: string;
  subject: string;
  /** 이 세션을 연 에이전트. society가 가격표를 고르는 키다. */
  agentRef: string;
}

export interface SocietyLedgerOptions {
  baseUrl: string;
  /** 서비스 신원. 사용자 대리가 아니라 ethos 자신이다 (`B5`의 서비스 계정 축). */
  token?: string;
  fetchImpl?: typeof fetch;
}

export interface RemoteCharge {
  charged: number;
  balance: number;
  replayed: boolean;
}

export class SocietyLedger {
  constructor(private readonly options: SocietyLedgerOptions) {}

  async consume(
    payer: SocietyPayer,
    mode: SessionMode,
    opts: { sessionId: string; idempotencyKey: string },
  ): Promise<RemoteCharge> {
    const body = await this.post('/ledger/consume', {
      issuer: payer.issuer,
      subject: payer.subject,
      agentRef: payer.agentRef,
      mode,
      sessionId: opts.sessionId,
      idempotencyKey: opts.idempotencyKey,
    });

    const charged = Number(body.charged);
    if (!Number.isInteger(charged) || charged <= 0) {
      // 값이 없으면 차감이 됐는지 알 수 없다. 세션을 열어 놓고 나중에 대사하는 것보다
      // 여기서 멈추는 편이 낫다 — 응답을 못 읽은 것과 차감이 안 된 것은 구분되지 않는다.
      throw new ApiError('UPSTREAM_UNAVAILABLE', '원장 응답을 읽지 못했습니다.');
    }
    return { charged, balance: Number(body.balance ?? 0), replayed: body.replayed === true };
  }

  /** 안전 중단과 **세션 생성 실패 보상** 둘 다 이 경로다 (5차 답변 `E④`). */
  async refundSession(sessionId: string, reason: string): Promise<void> {
    await this.post('/ledger/refund', { sessionId, reason });
  }

  private async post(path: string, payload: unknown): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await fetchOf(this.options)(`${this.options.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.options.token ? { authorization: `Bearer ${this.options.token}` } : {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      // 닿지 않은 것과 거절당한 것을 같은 오류로 만들지 않는다 — 앞은 다시 시도할 일이고
      // 뒤는 잔액이 모자란 것일 수 있다.
      throw new ApiError('UPSTREAM_UNAVAILABLE', '지금은 자문을 시작할 수 없습니다.');
    }

    if (response.status === 402) {
      // **상세를 옮기지 않는다.** 잔액은 개인의 재무 상태이고 A2A 응답은 채널로 나간다.
      throw new ApiError('INSUFFICIENT_CREDITS', '크레딧이 부족합니다.');
    }
    if (!response.ok) {
      throw new ApiError('UPSTREAM_UNAVAILABLE', '원장이 요청을 처리하지 못했습니다.');
    }
    return (await response.json().catch(() => ({}))) as Record<string, unknown>;
  }
}

function fetchOf(options: SocietyLedgerOptions): typeof fetch {
  return options.fetchImpl ?? fetch;
}

export const SocietyLedgerToken = Symbol('SocietyLedger');

/**
 * 설정이 있을 때만 선다.
 *
 * **없는 채로 production에 올라가면 A2A를 닫는다** — 발급자가 없을 때 endpoint를 닫는
 * 것과 같은 판단이다. 조용히 로컬 원장에서 빼면 **경계가 무너진 것을 아무도 모른다.**
 * 개발에서는 `null`이고, 그때 A2A는 종전대로 로컬 크레딧으로 돈다.
 */
export function createSocietyLedger(): SocietyLedger | null {
  const baseUrl = process.env.SOCIETY_LEDGER_URL;
  if (!baseUrl) return null;
  return new SocietyLedger({ baseUrl, token: process.env.SOCIETY_LEDGER_TOKEN });
}
