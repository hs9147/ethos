/**
 * 이메일 알림.
 *
 * **주소 해석을 이 클래스 안에 가둔다.** 호출부(리마인드 배치)는 `userId`만 넘기고
 * 이메일 주소를 보지 않는다 — 주소를 다루는 코드가 늘어날수록 로그·오류 메시지에
 * 흘러나갈 곳도 늘어난다.
 *
 * 본문에 결정 내용을 넣지 않는다. 메일함은 우리가 지킬 수 없는 곳이므로
 * "확인할 것이 있습니다"까지만 보내고 나머지는 앱에서 보게 한다.
 */
import { createTransport, type Transporter } from 'nodemailer';
import type { CoreDb } from '../db/db.service.js';
import type { FieldCrypto } from '../crypto/field-crypto.js';
import type { Notification, NotificationKind, Notifier } from './notifier.js';

export interface SmtpOptions {
  url: string;
  from: string;
  /** 앱 주소. 메일에 넣을 링크를 만든다. */
  appBaseUrl: string;
}

/** 종류별 제목과 본문. 결정 제목·금액 같은 상세는 넣지 않는다. */
const MESSAGES: Record<NotificationKind, { subject: string; body: (link: string) => string }> = {
  review_due: {
    subject: '[Ethos] 돌아볼 결정이 있습니다',
    body: (link) =>
      '회고일이 된 결정이 있습니다. 1분이면 충분합니다.\n\n' +
      `${link}\n\n` +
      '결과가 아니라 그때의 판단을 돌아봅니다.',
  },
  credit_expiring: {
    subject: '[Ethos] 곧 만료되는 크레딧이 있습니다',
    body: (link) => `30일 안에 만료되는 크레딧이 있습니다.\n\n${link}`,
  },
  export_ready: {
    subject: '[Ethos] 내보내기가 준비되었습니다',
    body: (link) => `요청하신 내보내기가 준비되었습니다. 7일 뒤 사라집니다.\n\n${link}`,
  },
};

const LINK_PATHS: Record<NotificationKind, string> = {
  review_due: '/decisions',
  credit_expiring: '/credits',
  export_ready: '/settings/data',
};

export class SmtpNotifier implements Notifier {
  readonly channel = 'email';
  private readonly transport: Transporter;

  constructor(
    private readonly options: SmtpOptions,
    private readonly db: CoreDb,
    private readonly crypto: FieldCrypto,
    transport?: Transporter,
  ) {
    this.transport = transport ?? createTransport(options.url);
  }

  async send(notification: Notification): Promise<void> {
    const address = await this.address(notification.userId);
    // 탈퇴했거나 파기 예정인 계정에는 보내지 않는다. 조용히 건너뛰는 것이 맞다 —
    // 배치가 실패로 끝나면 나머지 사용자의 알림까지 막힌다.
    if (!address) return;

    const message = MESSAGES[notification.kind];
    const link = `${this.options.appBaseUrl}${LINK_PATHS[notification.kind]}`;

    await this.transport.sendMail({
      from: this.options.from,
      to: address,
      subject: message.subject,
      text: message.body(link),
    });
  }

  private async address(userId: string): Promise<string | null> {
    const { rows } = await this.db.query<{ email_enc: Buffer }>(
      'SELECT email_enc FROM users WHERE id = $1 AND deleted_at IS NULL',
      [userId],
    );
    return rows.length === 0 ? null : this.crypto.decrypt(rows[0].email_enc);
  }
}
