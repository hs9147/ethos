/**
 * 이메일 알림 검증.
 *
 * **실제 SMTP 서버를 띄워 확인한다.** 전송 객체를 흉내 내면 "보냈다고 주장하는지"만
 * 확인하게 되는데, 지금 고치려는 부채가 바로 그것이다 — 발송 사실만 기록하고
 * 아무에게도 닿지 않던 상태.
 *
 * 함께 확인하는 성질: **본문에 결정 내용이 들어가지 않는다.** 메일함은 우리가 지킬 수
 * 없는 곳이므로 "확인할 것이 있다"까지만 나가야 한다.
 */
import type { AddressInfo } from 'node:net';
import { SMTPServer } from 'smtp-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SmtpNotifier } from '../src/notifications/smtp.notifier.js';
import { LogNotifier, createNotifier } from '../src/notifications/notifier.js';
import { closeAll, core, createUser, crypto } from './helpers.js';

interface Received {
  to: string[];
  raw: string;
}

const received: Received[] = [];
let server: SMTPServer;
let port: number;

beforeAll(async () => {
  server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    onData(stream, session, callback: () => void) {
      let raw = '';
      stream.on('data', (chunk: Buffer) => (raw += chunk.toString('utf8')));
      stream.on('end', () => {
        received.push({ to: session.envelope.rcptTo.map((r: { address: string }) => r.address), raw });
        callback();
      });
    },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeAll();
});

function notifier() {
  return new SmtpNotifier(
    {
      url: `smtp://127.0.0.1:${port}`,
      from: 'Ethos <no-reply@ethos.test>',
      appBaseUrl: 'https://app.ethos.test',
    },
    core,
    crypto,
  );
}

/** 이메일 주소를 알려면 계정을 통해야 한다 — 주소는 users에 암호화되어 있다. */
async function userWithEmail(): Promise<{ userId: string; email: string }> {
  const { userId } = await createUser();
  const { rows } = await core.query<{ email_enc: Buffer }>(
    'SELECT email_enc FROM users WHERE id = $1',
    [userId],
  );
  return { userId, email: crypto.decrypt(rows[0].email_enc) };
}

describe('이메일 발송', () => {
  it('회고 리마인드가 실제로 전달된다', async () => {
    const before = received.length;
    const { userId, email } = await userWithEmail();

    await notifier().send({ userId, kind: 'review_due', ref: 'case-1' });

    expect(received).toHaveLength(before + 1);
    const mail = received[received.length - 1];
    expect(mail.to).toContain(email);
    expect(mail.raw).toContain('Ethos');
  });

  it('본문에 결정 내용이 들어가지 않는다', async () => {
    const { userId } = await userWithEmail();

    await notifier().send({ userId, kind: 'review_due', ref: '동생에게 대표를 넘길지' });

    // ref는 앱 안에서 열 대상일 뿐, 메일에 실려 나가면 안 된다.
    expect(received[received.length - 1].raw).not.toContain('동생에게');
  });

  it('앱으로 돌아올 링크를 넣는다', async () => {
    const { userId } = await userWithEmail();

    await notifier().send({ userId, kind: 'credit_expiring' });

    expect(decodeBody(received[received.length - 1].raw)).toContain('https://app.ethos.test/credits');
  });

  it('탈퇴한 계정에는 보내지 않는다', async () => {
    const before = received.length;
    const { userId } = await userWithEmail();
    await core.query('UPDATE users SET deleted_at = now() WHERE id = $1', [userId]);

    await notifier().send({ userId, kind: 'review_due' });

    expect(received).toHaveLength(before);
  });

  it('없는 계정에도 조용히 넘어간다', async () => {
    // 배치가 여기서 던지면 나머지 사용자의 알림까지 막힌다.
    const before = received.length;

    await notifier().send({
      userId: '00000000-0000-0000-0000-000000000000',
      kind: 'review_due',
    });

    expect(received).toHaveLength(before);
  });
});

describe('채널 선택', () => {
  it('SMTP_URL이 없으면 로그 채널이다', () => {
    const previous = process.env.SMTP_URL;
    delete process.env.SMTP_URL;
    try {
      expect(createNotifier(core, crypto)).toBeInstanceOf(LogNotifier);
    } finally {
      if (previous) process.env.SMTP_URL = previous;
    }
  });

  it('SMTP_URL이 있으면 이메일 채널이다', () => {
    const previous = process.env.SMTP_URL;
    process.env.SMTP_URL = `smtp://127.0.0.1:${port}`;
    try {
      expect(createNotifier(core, crypto).channel).toBe('email');
    } finally {
      if (previous) process.env.SMTP_URL = previous;
      else delete process.env.SMTP_URL;
    }
  });

  it('production에서 SMTP_URL이 없으면 기동을 거부한다', () => {
    // 로그 채널로 운영에 올라가면 리마인드가 나간 것처럼 보이는데 아무에게도 닿지 않는다.
    const env = process.env.NODE_ENV;
    const smtp = process.env.SMTP_URL;
    process.env.NODE_ENV = 'production';
    delete process.env.SMTP_URL;
    try {
      expect(() => createNotifier(core, crypto)).toThrow(/SMTP_URL/);
    } finally {
      process.env.NODE_ENV = env;
      if (smtp) process.env.SMTP_URL = smtp;
    }
  });
});

/** quoted-printable로 인코딩된 한글 본문을 되돌린다. */
function decodeBody(raw: string): string {
  return raw.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (_, hex) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
}
