/**
 * 필드 암호화 검증.
 *
 * 확인할 성질은 둘이다 — **DB에 평문이 남지 않는다**, 그리고 **바이트가 바뀌면 복호가
 * 실패한다**. 앞의 것이 무너지면 `_enc`라는 이름이 거짓말이 되고, 뒤의 것이 무너지면
 * 저장소를 만질 수 있는 사람이 내용을 조용히 바꿀 수 있다.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { FieldCrypto, FieldDecryptionError } from '../src/crypto/field-crypto.js';
import { dataKey, LocalKeyProvider } from '../src/crypto/key-provider.js';
import { KmsKeyProvider } from '../src/crypto/kms.key-provider.js';
import { DecisionService } from '../src/decisions/decision.service.js';
import { MemoryService } from '../src/memory/memory.service.js';
import { closeAll, core, createUser, crypto } from './helpers.js';

const decisions = new DecisionService(core, crypto);
const memories = new MemoryService(core, crypto);

afterAll(closeAll);

describe('암·복호', () => {
  it('왕복한다', () => {
    expect(crypto.decrypt(crypto.encrypt('가족기업 승계 결정'))).toBe('가족기업 승계 결정');
  });

  it('같은 평문도 매번 다른 암호문이 된다', () => {
    // IV가 고정이면 같은 값이 같은 바이트로 남아, 무엇이 같은지가 드러난다.
    const a = crypto.encrypt('같은 문장');
    const b = crypto.encrypt('같은 문장');
    expect(a.equals(b)).toBe(false);
    expect(crypto.decrypt(a)).toBe(crypto.decrypt(b));
  });

  it('null은 그대로 통과시킨다', () => {
    expect(crypto.encryptNullable(null)).toBeNull();
    expect(crypto.encryptNullable(undefined)).toBeNull();
    expect(crypto.decryptNullable(null)).toBeNull();
  });

  it('빈 문자열도 암호화한다', () => {
    // null과 빈 문자열은 다른 값이다. 빈 문자열을 null로 접으면 정보가 사라진다.
    expect(crypto.decrypt(crypto.encrypt(''))).toBe('');
  });

  it('한 바이트만 바뀌어도 복호가 실패한다', () => {
    const encrypted = crypto.encrypt('바꿔치기 대상');
    encrypted[encrypted.length - 1] ^= 0xff;

    expect(() => crypto.decrypt(encrypted)).toThrow(FieldDecryptionError);
  });

  it('다른 키로는 읽을 수 없다', async () => {
    const other = new FieldCrypto(randomBytes(32));

    expect(() => other.decrypt(crypto.encrypt('남의 데이터'))).toThrow(FieldDecryptionError);
  });

  it('암호화 이전의 평문 행은 조용히 통과하지 않는다', () => {
    // 평문을 그대로 돌려주면 "암호화가 켜져 있다"는 착각이 남는다.
    expect(() => crypto.decrypt(Buffer.from('예전에 저장된 평문입니다', 'utf8'))).toThrow(
      /알 수 없는 암호문 버전/,
    );
  });

  it('32바이트가 아닌 키는 거부한다', () => {
    expect(() => new FieldCrypto(randomBytes(16))).toThrow(/32바이트/);
  });
});

describe('데이터 키 공급자', () => {
  it('개발 기본 키는 결정적이다', async () => {
    // 재시작할 때마다 키가 바뀌면 개발 DB를 매번 버려야 한다.
    const first = await new LocalKeyProvider(undefined).dataKey();
    const second = await new LocalKeyProvider(undefined).dataKey();
    expect(first.equals(second)).toBe(true);
    expect(first).toHaveLength(32);
  });

  it('환경변수로 준 키를 쓴다', async () => {
    const material = randomBytes(32);
    const key = await new LocalKeyProvider(material.toString('base64')).dataKey();
    expect(key.equals(material)).toBe(true);
  });

  it('길이가 맞지 않는 키는 거부한다', async () => {
    await expect(new LocalKeyProvider(randomBytes(20).toString('base64')).dataKey()).rejects.toThrow(
      /32바이트/,
    );
  });

  it('production에서는 생성 자체가 거부된다', () => {
    // 감싸지 않은 키를 환경변수로 들고 다니지 않으려고 KMS를 쓰는 것이다.
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() => new LocalKeyProvider()).toThrow(/production/);
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});

describe('저장된 바이트', () => {
  it('결정 제목이 DB에 평문으로 남지 않는다', async () => {
    const { userId, tenantId } = await createUser();
    const title = '동생에게 대표를 넘길지';

    const created = await decisions.create(userId, tenantId, title);

    const { rows } = await core.query<{ title_enc: Buffer }>(
      'SELECT title_enc FROM decision_cases WHERE id = $1',
      [created.id],
    );
    expect(rows[0].title_enc.includes(Buffer.from(title, 'utf8'))).toBe(false);
    expect(crypto.decrypt(rows[0].title_enc)).toBe(title);
  });

  it('기억 요약이 DB에 평문으로 남지 않는다', async () => {
    const { userId } = await createUser();
    const summary = '가족 관계를 보존하되 역할 책임은 분명히 한다';

    const memory = await memories.propose(userId, {
      kind: 'principle',
      summary,
      source: 'user_input',
    });

    const { rows } = await core.query<{ summary_enc: Buffer }>(
      'SELECT summary_enc FROM memory_items WHERE id = $1',
      [memory.id],
    );
    expect(rows[0].summary_enc.includes(Buffer.from(summary, 'utf8'))).toBe(false);
    // 그래도 애플리케이션에서는 그대로 읽힌다.
    const listed = await memories.list(userId, 'candidate');
    expect(listed.find((m) => m.id === memory.id)?.summary).toBe(summary);
  });

  it('이메일이 DB에 평문으로 남지 않는다', async () => {
    const { userId } = await createUser();

    const { rows } = await core.query<{ email_enc: Buffer }>(
      'SELECT email_enc FROM users WHERE id = $1',
      [userId],
    );
    expect(rows[0].email_enc.toString('utf8')).not.toContain('@example.com');
  });
});

/**
 * Cloud KMS 공급자 (`E-KMS`).
 *
 * **`INFRA-2` 배포가 실제로 여기서 멈췄다** — `LocalKeyProvider must not be used in
 * production`. 감싸지 않은 키를 환경변수로 들고 다니지 않겠다는 것이 그 거부의 뜻이고,
 * 그 자리를 채우는 것이 이 공급자다.
 *
 * KMS를 부르지 않고 확인한다. 여기서 볼 것은 **감싼 키를 어떻게 보내고 무엇을 받으면
 * 멈추는가**이지 구글이 복호를 하는가가 아니다.
 */
describe('KMS 데이터 키 공급자', () => {
  const KEY_NAME = 'projects/cho-fam/locations/asia-northeast3/keyRings/ethos/cryptoKeys/field';

  const provider = (impl: typeof fetch, wrappedKey = 'd3JhcHBlZA==') =>
    new KmsKeyProvider({
      keyName: KEY_NAME,
      wrappedKey,
      tokenProvider: async () => 'test-token',
      fetchImpl: impl,
    });

  const respond = (body: unknown, status = 200): typeof fetch =>
    (async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;

  it('감싼 키를 보내고 32바이트를 받는다', async () => {
    const material = randomBytes(32);
    let seen: { url: string; body: string; auth: string } | undefined;
    const spy = (async (url: string, init: RequestInit) => {
      seen = {
        url,
        body: String(init.body),
        auth: String((init.headers as Record<string, string>).authorization),
      };
      return new Response(JSON.stringify({ plaintext: material.toString('base64') }));
    }) as unknown as typeof fetch;

    const key = await provider(spy).dataKey();

    expect(key.equals(material)).toBe(true);
    expect(seen?.url).toBe(`https://cloudkms.googleapis.com/v1/${KEY_NAME}:decrypt`);
    // **감싼 키가 그대로 실려 나간다.** 평문이 요청에 실리면 그것이 곧 유출이다.
    expect(JSON.parse(seen!.body)).toEqual({ ciphertext: 'd3JhcHBlZA==' });
    expect(seen?.auth).toBe('Bearer test-token');
  });

  /**
   * **길이가 다르면 감싼 것이 데이터 키가 아니다.** 여기서 멈추지 않으면 그 값으로
   * 암호화가 시작되고, 다음 기동에서 옛 행이 전부 복호 불가가 된다.
   */
  it('32바이트가 아니면 기동을 멈춘다', async () => {
    await expect(
      provider(respond({ plaintext: randomBytes(16).toString('base64') })).dataKey(),
    ).rejects.toThrow(/32바이트가 아니다/);
  });

  it('KMS가 거부하면 그대로 실패한다 — 대체 키로 내려가지 않는다', async () => {
    await expect(provider(respond({ error: 'PERMISSION_DENIED' }, 403)).dataKey()).rejects.toThrow(
      /KMS decrypt 실패 \(403\)/,
    );
  });

  /** 틀린 이름은 권한 오류로 나타나 진단이 엉뚱한 데로 간다. 모양을 먼저 본다. */
  it('전체 리소스 이름이 아니면 만들어지지 않는다', () => {
    expect(
      () =>
        new KmsKeyProvider({
          keyName: 'ethos-field-key',
          wrappedKey: 'd3JhcHBlZA==',
          tokenProvider: async () => 't',
        }),
    ).toThrow(/전체 이름/);
  });
});

/**
 * 배선 — **어느 공급자가 서는가**.
 *
 * 부르는 자리가 셋(API·배치·시드)이라 한 곳에 모았다. 하나만 옛 공급자를 들고 있으면
 * **그 프로세스만 다른 키로 돌아** 서로가 쓴 행을 읽지 못한다.
 */
describe('공급자 선택', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('KMS_KEY_NAME이 없으면 개발용 공급자다', async () => {
    delete process.env.KMS_KEY_NAME;
    process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString('base64');

    expect(await dataKey()).toHaveLength(32);
  });

  it('KMS_KEY_NAME만 있고 감싼 키가 없으면 기동하지 않는다', async () => {
    process.env.KMS_KEY_NAME = 'projects/p/locations/l/keyRings/r/cryptoKeys/k';
    delete process.env.FIELD_KEY_WRAPPED;

    await expect(dataKey()).rejects.toThrow(/FIELD_KEY_WRAPPED/);
  });

  /** 운영에서 KMS를 빠뜨리면 조용히 평문 키로 도는 대신 멈춘다. */
  it('production에서 KMS_KEY_NAME이 없으면 거부한다', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.KMS_KEY_NAME;

    await expect(dataKey()).rejects.toThrow(/production/);
  });
});
