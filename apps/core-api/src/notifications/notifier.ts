/**
 * 알림 경계.
 *
 * 회고 리마인드·크레딧 만료 예고처럼 사용자에게 나가는 메시지의 출구다.
 * `SMTP_URL`이 있으면 이메일로 나가고, 없으면 기록만 남긴다.
 *
 * 알림 본문에 결정 내용을 넣지 않는다 — 메일함은 우리가 지킬 수 없는 곳이다.
 * "회고할 결정이 있습니다" 수준까지만 보내고 나머지는 앱에서 보게 한다.
 */

import type { CoreDb } from '../db/db.service.js';
import type { FieldCrypto } from '../crypto/field-crypto.js';
import { SmtpNotifier } from './smtp.notifier.js';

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

/**
 * 환경에 맞는 알림 채널을 고른다.
 *
 * `SMTP_URL`이 없으면 `LogNotifier`다 — 개발에서 메일 서버를 강제하지 않기 위해서다.
 * **production에서는 거부한다.** 로그만 남기는 채널로 운영에 올라가면 리마인드가
 * 나간 것처럼 보이는데 아무에게도 닿지 않고, 회고 완료율이 낮은 이유를 엉뚱한 데서
 * 찾게 된다.
 */
export function createNotifier(db: CoreDb, crypto: FieldCrypto): Notifier {
  const url = process.env.SMTP_URL;
  if (!url) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('SMTP_URL is required in production (LogNotifier는 사용자에게 닿지 않는다)');
    }
    return new LogNotifier();
  }

  return new SmtpNotifier(
    {
      url,
      from: process.env.MAIL_FROM ?? 'Ethos <no-reply@ethos.local>',
      appBaseUrl: process.env.APP_BASE_URL ?? 'http://localhost:3000',
    },
    db,
    crypto,
  );
}
