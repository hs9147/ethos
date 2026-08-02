/**
 * 알림 경계.
 *
 * 회고 리마인드·크레딧 만료 예고처럼 사용자에게 나가는 메시지의 출구다.
 * 이메일·웹 푸시 제공자는 아직 정해지지 않았으므로 인터페이스만 두고,
 * 로컬에서는 기록만 남기는 구현을 쓴다.
 *
 * 알림 본문에 결정 내용을 넣지 않는다 — 메일함은 우리가 지킬 수 없는 곳이다.
 * "회고할 결정이 있습니다" 수준까지만 보내고 나머지는 앱에서 보게 한다.
 */

export type NotificationKind = 'review_due' | 'credit_expiring' | 'export_ready';

export interface Notification {
  userId: string;
  kind: NotificationKind;
  /** 앱 안에서 열 대상. 본문에 상세를 담지 않기 위한 최소 참조. */
  ref?: string;
}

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
