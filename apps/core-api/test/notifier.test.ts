/**
 * 메일 알림 검증 (IR-9 ③ — chofam `/api/mail`).
 *
 * **실제 HTTP 서버를 띄워 확인한다.** `fetch`를 흉내 내면 "보냈다고 주장하는지"만
 * 확인하게 되는데, 이 모듈이 처음에 고치려던 부채가 바로 그것이다 — 발송 사실만
 * 기록하고 아무에게도 닿지 않던 상태.
 *
 * 함께 확인하는 성질: **본문에 결정 내용이 들어가지 않는다.** 메일함은 우리가 지킬 수
 * 없는 곳이므로 "확인할 것이 있다"까지만 나가야 한다. SMTP 판에서 지키던 것을
 * 그대로 옮겼다 — 바뀐 것은 나가는 경로이지 나가는 내용이 아니다.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChofamMailNotifier } from '../src/notifications/mail.notifier.js';
import { LogNotifier, createNotifier } from '../src/notifications/notifier.js';
import { closeAll, core, createUser, crypto } from './helpers.js';

interface Received {
  path: string;
  apiKey?: string;
  body: { to: string; templateKey: string; location: string; dynamicData: { link: string } };
}

const received: Received[] = [];
/** 다음 요청에만 적용할 응답 상태. 실패 경로를 확인할 때 쓴다. */
let nextStatus = 200;
let server: Server;
let url: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk.toString('utf8')));
    req.on('end', () => {
      received.push({
        path: req.url ?? '',
        apiKey: req.headers['x-api-key'] as string | undefined,
        body: JSON.parse(raw),
      });
      const status = nextStatus;
      nextStatus = 200;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(status === 200 ? '{"ok":true}' : '{"error":"nope"}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mail`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeAll();
});

function notifier(apiKey?: string) {
  return new ChofamMailNotifier(
    { url, appBaseUrl: 'https://app.ethos.test', apiKey },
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

const last = () => received[received.length - 1];

describe('메일 발송', () => {
  it('회고 리마인드가 실제로 전달된다', async () => {
    const before = received.length;
    const { userId, email } = await userWithEmail();

    await notifier().send({ userId, kind: 'review_due', ref: 'case-1' });

    expect(received).toHaveLength(before + 1);
    expect(last().path).toBe('/api/mail/send');
    expect(last().body.to).toBe(email);
    expect(last().body.templateKey).toBe('ethos_review_due');
  });

  it('본문에 결정 내용이 들어가지 않는다', async () => {
    const { userId } = await userWithEmail();

    await notifier().send({ userId, kind: 'review_due', ref: '동생에게 대표를 넘길지' });

    // ref는 앱 안에서 열 대상일 뿐, 메일에 실려 나가면 안 된다.
    expect(JSON.stringify(last().body)).not.toContain('동생에게');
  });

  it('앱으로 돌아올 링크를 넣는다', async () => {
    const { userId } = await userWithEmail();

    await notifier().send({ userId, kind: 'credit_expiring' });

    expect(last().body.dynamicData.link).toBe('https://app.ethos.test/credits');
  });

  it('키가 있으면 x-api-key로 붙는다', async () => {
    // chofam `requireApiKey`가 읽는 헤더는 이것 하나다. Bearer는 401로 떨어진다.
    const { userId } = await userWithEmail();

    await notifier('ethos-mail-key').send({ userId, kind: 'review_due' });
    expect(last().apiKey).toBe('ethos-mail-key');

    await notifier().send({ userId, kind: 'review_due' });
    expect(last().apiKey).toBeUndefined();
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

  /**
   * **거절을 삼키지 않는다.** 없는 계정을 건너뛰는 것과 API가 거절한 것은 다르다 —
   * 앞은 보낼 대상이 없는 것이고 뒤는 **보내야 할 것이 나가지 않은 것**이다.
   * 조용히 넘어가면 배치는 성공으로 끝나고 리마인드만 사라진다.
   */
  it('메일 API가 거절하면 실패로 드러난다', async () => {
    const { userId } = await userWithEmail();
    nextStatus = 502;

    await expect(notifier().send({ userId, kind: 'review_due' })).rejects.toThrow(
      /메일 발송 실패 \(502\)/,
    );
  });

  /** 오류에도 주소는 싣지 않는다. 어느 사용자인지는 `userId`로 충분하다. */
  it('실패 메시지에 이메일 주소가 없다', async () => {
    const { userId, email } = await userWithEmail();
    nextStatus = 500;

    const error = await notifier()
      .send({ userId, kind: 'review_due' })
      .catch((err: Error) => err.message);

    expect(error).toContain(userId);
    expect(error).not.toContain(email);
  });
});

describe('채널 선택', () => {
  const swap = (values: Record<string, string | undefined>, run: () => void) => {
    const saved: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(values)) {
      saved[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      run();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  };

  it('개발에서 주소를 명시하지 않으면 로그 채널이다', () => {
    // 개발에서 진짜 사용자에게 나가지 않게 한다.
    swap({ CHOFAM_MAIL_URL: undefined, NODE_ENV: 'test' }, () => {
      expect(createNotifier(core, crypto)).toBeInstanceOf(LogNotifier);
    });
  });

  it('주소를 명시하면 메일 채널이다', () => {
    swap({ CHOFAM_MAIL_URL: url, CHOFAM_MAIL_API_KEY: 'ethos-mail-key', NODE_ENV: 'test' }, () => {
      expect(createNotifier(core, crypto).channel).toBe('email');
    });
  });

  /**
   * **production은 설정을 잊을 수 있으면 안 된다.** 로그 채널로 운영에 올라가면
   * 리마인드가 나간 것처럼 보이는데 아무에게도 닿지 않는다.
   */
  it('production에서는 주소가 없어도 로그 채널로 떨어지지 않는다', () => {
    swap(
      { CHOFAM_MAIL_URL: undefined, CHOFAM_MAIL_API_KEY: 'ethos-mail-key', NODE_ENV: 'production' },
      () => {
        expect(createNotifier(core, crypto).channel).toBe('email');
      },
    );
  });

  /** 주소만 챙기고 키를 잊으면 chofam이 모든 요청을 401로 거절한다. */
  it('production에서 키가 없으면 기동을 거부한다', () => {
    swap({ CHOFAM_MAIL_URL: url, CHOFAM_MAIL_API_KEY: undefined, NODE_ENV: 'production' }, () => {
      expect(() => createNotifier(core, crypto)).toThrow(/CHOFAM_MAIL_API_KEY/);
    });
  });
});
