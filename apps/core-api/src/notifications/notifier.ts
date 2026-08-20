/**
 * 알림 경계.
 *
 * 회고 리마인드·크레딧 만료 예고처럼 사용자에게 나가는 메시지의 출구다.
 * 메일은 **chofam `/api/mail`로 통일한다**(IR-9 ③) — 자체 SMTP는 걷어냈다.
 *
 * 알림 본문에 결정 내용을 넣지 않는다 — 메일함은 우리가 지킬 수 없는 곳이다.
 * "회고할 결정이 있습니다" 수준까지만 보내고 나머지는 앱에서 보게 한다.
 */

import type { CoreDb } from '../db/db.service.js';
import type { FieldCrypto } from '../crypto/field-crypto.js';
import { ChofamMailNotifier } from './mail.notifier.js';

export type NotificationKind = 'review_due' | 'credit_expiring' | 'export_ready';

export interface Notification {
  userId: string;
  kind: NotificationKind;
  /** 앱 안에서 열 대상. 본문에 상세를 담지 않기 위한 최소 참조. */
  ref?: string;
}

export const NotifierToken = Symbol('Notifier');

export interface Notifier {
  readonly channel: string;
  send(notification: Notification): Promise<void>;
}

/** 제공자가 붙기 전까지 쓰는 구현. 발송 사실만 남긴다. */
export class LogNotifier implements Notifier {
  readonly channel = 'log';
  readonly sent: Notification[] = [];

  async send(notification: Notification): Promise<void> {
    this.sent.push(notification);
    console.log(`[notify] ${notification.kind} -> ${notification.userId}`);
  }
}

/** 메일 API의 알려진 주소. mentor가 쓰는 기본값과 같다. */
export const CHOFAM_MAIL_URL = 'https://cho-fam.com/api/mail';

/**
 * 환경에 맞는 알림 채널을 고른다.
 *
 * **기본값이 환경에 따라 다르다.** 이유가 서로 반대라서 그렇다.
 *
 * - **production은 주소를 잊을 수 있으면 안 된다.** 설정을 빠뜨렸다고 리마인드가
 *   사라지는 편보다 알려진 주소로 나가는 편이 낫다. `LogNotifier`로는 절대 떨어지지
 *   않는다 — 로그만 남는 채널은 **나간 것처럼 보이는데 아무에게도 닿지 않는다.**
 * - **개발은 진짜로 보내면 안 된다.** 그래서 주소를 명시하지 않으면 `LogNotifier`다.
 *   `SMTP_URL` 시절의 이유가 그대로 성립한다 — 다만 이제 위험이 "메일 서버를
 *   띄워야 한다"가 아니라 **"진짜 사용자에게 나간다"**이므로 더 지켜야 한다.
 *
 * **키는 production에서 필수다.** 알려진 주소로 나가더라도 `x-api-key`가 없으면 chofam이
 * 모든 요청을 401로 거절한다 — 주소만 챙기고 키를 잊으면 *"설정을 잊을 수 있으면 안
 * 된다"*가 반만 지켜진다. 매 발송이 실패하는 것보다 기동에서 멈추는 편이 빨리 드러난다.
 */
export function createNotifier(db: CoreDb, crypto: FieldCrypto): Notifier {
  const configured = process.env.CHOFAM_MAIL_URL;
  const isProduction = process.env.NODE_ENV === 'production';

  if (!configured && !isProduction) return new LogNotifier();
  if (isProduction && !process.env.CHOFAM_MAIL_API_KEY) {
    throw new Error('CHOFAM_MAIL_API_KEY is required in production (키가 없으면 메일 API가 모두 거절한다)');
  }

  return new ChofamMailNotifier(
    {
      url: configured ?? CHOFAM_MAIL_URL,
      appBaseUrl: process.env.APP_BASE_URL ?? 'http://localhost:3000',
      apiKey: process.env.CHOFAM_MAIL_API_KEY,
    },
    db,
    crypto,
  );
}
