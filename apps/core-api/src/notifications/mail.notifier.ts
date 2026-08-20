/**
 * 메일 알림 — chofam `/api/mail`로 보낸다 (IR-9 ③).
 *
 * 자체 SMTP를 걷어낸 이유는 주관자 확정이다 — *"mentor, afo, ethos, terra는 society를
 * 통한 계약을 통해 사용자에게 과금, 메일 수행."* 발송 경로가 저장소마다 다르면
 * **보내는 주소도 실패 처리도 저장소 수만큼 갈린다.**
 *
 * **주소 해석은 이 클래스 안에 가둔다.** 호출부(리마인드 배치)는 `userId`만 넘기고
 * 이메일 주소를 보지 않는다 — 주소를 다루는 코드가 늘어날수록 로그·오류 메시지로
 * 흘러나갈 곳도 늘어난다. SMTP 판에서 지키던 성질을 그대로 옮겼다.
 *
 * 본문에 결정 내용을 넣지 않는다. 메일함은 우리가 지킬 수 없는 곳이므로
 * "확인할 것이 있습니다"까지만 보내고 나머지는 앱에서 보게 한다.
 *
 * **문면은 여기 없다.** chofam 메일 API는 `templateKey`만 받는다 — 제목·본문을 실어
 * 보내는 경로가 아예 없다(`mailService.dispatch`). 그래서 제목과 본문은 chofam
 * `mail_templates`가 갖고, 이쪽이 넘기는 것은 `link` 하나뿐이다. **"본문에 결정 내용을
 * 넣지 않는다"는 이제 두 저장소가 함께 지킨다** — ethos는 `ref`를 싣지 않는 것으로,
 * chofam은 템플릿이 `link` 밖의 값을 요구하지 않는 것으로.
 */
import type { CoreDb } from '../db/db.service.js';
import type { FieldCrypto } from '../crypto/field-crypto.js';
import type { Notification, NotificationKind, Notifier } from './notifier.js';

/** 한 통에 이보다 오래 걸리면 배치가 그 자리에서 멈춘다. 다음 회차가 다시 보낸다. */
const TIMEOUT_MS = 10_000;

export interface MailOptions {
  /** chofam 메일 API 주소. 발송은 그 아래 `/send`다. */
  url: string;
  /** 앱 주소. 메일에 넣을 링크를 만든다. */
  appBaseUrl: string;
  /** `x-api-key`로 붙는다. chofam `MAIL_API_KEYS`에 등재된 값이라야 한다. */
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

/** 종류별 chofam 템플릿. 문면은 chofam `mail_templates`에 있다. */
const TEMPLATE_KEYS: Record<NotificationKind, string> = {
  review_due: 'ethos_review_due',
  credit_expiring: 'ethos_credit_expiring',
  export_ready: 'ethos_export_ready',
};

const LINK_PATHS: Record<NotificationKind, string> = {
  review_due: '/decisions',
  credit_expiring: '/credits',
  export_ready: '/settings/data',
};

export class ChofamMailNotifier implements Notifier {
  readonly channel = 'email';
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly options: MailOptions,
    private readonly db: CoreDb,
    private readonly crypto: FieldCrypto,
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async send(notification: Notification): Promise<void> {
    const address = await this.address(notification.userId);
    // 탈퇴했거나 파기 예정인 계정에는 보내지 않는다. 조용히 건너뛰는 것이 맞다 —
    // 배치가 실패로 끝나면 나머지 사용자의 알림까지 막힌다.
    if (!address) return;

    const link = `${this.options.appBaseUrl}${LINK_PATHS[notification.kind]}`;

    const response = await this.fetchImpl(`${this.options.url}/send`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.options.apiKey ? { 'x-api-key': this.options.apiKey } : {}),
      },
      body: JSON.stringify({
        to: address,
        templateKey: TEMPLATE_KEYS[notification.kind],
        location: 'ko',
        dynamicData: { link },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (!response.ok) {
      // **주소를 오류에 싣지 않는다.** 배치 로그는 우리가 지키는 곳이지만, 지키는 곳에도
      // 필요 없는 것은 넣지 않는다. 어느 사용자인지는 `userId`로 충분하다.
      const detail = await response.text().catch(() => '');
      throw new Error(
        `메일 발송 실패 (${response.status}) user=${notification.userId}: ${detail.slice(0, 200)}`,
      );
    }
  }

  private async address(userId: string): Promise<string | null> {
    const { rows } = await this.db.query<{ email_enc: Buffer }>(
      'SELECT email_enc FROM users WHERE id = $1 AND deleted_at IS NULL',
      [userId],
    );
    return rows.length === 0 ? null : this.crypto.decrypt(rows[0].email_enc);
  }
}
