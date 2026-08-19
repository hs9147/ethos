/**
 * 리허설용 토큰 발급자 (IR-1).
 *
 * A2A 왕복 리허설은 **`ETHOS_LLM=mock`만으로는 돌지 않는다.** 호출 신원이 Dex 토큰이라
 * 발급자가 없으면 endpoint가 `UPSTREAM_UNAVAILABLE`로 닫혀 있다 — 인증 없이 여는 대신
 * 아예 닫는 쪽을 골랐기 때문이다.
 *
 * 그래서 리허설 동안만 **진짜 발급자처럼 행동하는 서버**를 띄운다. 우회로가 아니다 —
 * 검증기는 평소와 똑같이 JWKS를 받아 서명·발급자·대상·만료를 확인한다. 다른 것은
 * 그 발급자가 Dex가 아니라 이 프로세스라는 점뿐이다.
 *
 *   pnpm --filter @ethos/core-api rehearsal-issuer [subject]
 *
 * 띄우면 계정을 준비하고 토큰을 찍어 준다. 그 값으로 API를 다시 띄우면 왕복이 돈다.
 *
 * **상대가 자기 발급자를 가져오는 경우**(3차 답변서 Q-13 — society가 로컬 키쌍으로
 * 서명한다)에는 서버를 띄우지 않고 신원만 연결한다. 대리 호출은 계정을 만들지 않으므로
 * **누군가 그 `(iss, sub)`를 우리 쪽에 미리 연결해 두지 않으면 왕복이 시작되지 않는다.**
 *
 *   EXTERNAL_ISSUER=https://society.local/dex \
 *     pnpm --filter @ethos/core-api rehearsal-issuer <subject>
 *
 * **production 거부는 서명하는 경로에만 건다.** 이 프로세스가 서명한 토큰으로 운영
 * API가 열리면 인증이 없는 것과 같다 — 그것이 거부의 이유이고, **`EXTERNAL_ISSUER`
 * 모드는 서명하지 않는다.** 서버를 띄우지 않고 신원만 연결한다.
 *
 * 넓게 걸었더니 리허설이 `NODE_ENV`를 내려서 돌았다(chofam §41.4). **그쪽이 더 나쁘다** —
 * `NODE_ENV`를 내리면 이 가드 하나가 아니라 **개발용 키 공급자·목업 생성기·개발용
 * 로그인까지 한꺼번에 열린다.** 우회되는 가드는 지키는 것이 없다.
 */
import { createServer } from 'node:http';
import { createSign, generateKeyPairSync } from 'node:crypto';
import { loadEnvFile } from '@ethos/db';
import { CoreDb } from '../src/db/db.service.js';
import { AuthService } from '../src/auth/auth.service.js';
import { FieldCrypto } from '../src/crypto/field-crypto.js';
import { dataKey } from '../src/crypto/key-provider.js';

loadEnvFile();

const PORT = Number(process.env.REHEARSAL_ISSUER_PORT ?? 4567);
/** 상대가 발급자를 가져오면 그 주소가 `iss`가 된다. 그때 우리는 서버를 띄우지 않는다. */
const EXTERNAL_ISSUER = process.env.EXTERNAL_ISSUER;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// 서명하는 모드만 막는다. 신원 연결은 운영에서도 필요한 준비다(Q-13).
if (!EXTERNAL_ISSUER && IS_PRODUCTION) {
  throw new Error(
    'rehearsal-issuer는 production에서 토큰을 서명하지 않는다. ' +
      '상대 발급자를 세우고 EXTERNAL_ISSUER로 신원만 연결한다.',
  );
}
const ISSUER = EXTERNAL_ISSUER ?? `http://127.0.0.1:${PORT}`;
const AUDIENCE = process.env.OIDC_AUDIENCE ?? 'ethos';
const SUBJECT = process.argv[2] ?? 'rehearsal-caller';
const EMAIL = `${SUBJECT}@rehearsal.local`;
const KID = 'rehearsal-1';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function mintToken(ttlSec = 3600): string {
  const header = { alg: 'RS256', kid: KID };
  const claims = {
    iss: ISSUER,
    sub: SUBJECT,
    aud: AUDIENCE,
    exp: Math.floor(Date.now() / 1000) + ttlSec,
  };
  const body = `${b64(header)}.${b64(claims)}`;
  const signer = createSign('sha256');
  signer.update(body);
  return `${body}.${signer.sign(privateKey).toString('base64url')}`;
}

const server = createServer((req, res) => {
  const send = (payload: unknown) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };

  if (req.url === '/.well-known/openid-configuration') {
    return send({ issuer: ISSUER, jwks_uri: `${ISSUER}/keys` });
  }
  if (req.url === '/keys') {
    return send({
      keys: [{ ...(publicKey.export({ format: 'jwk' }) as object), kid: KID, use: 'sig' }],
    });
  }
  // 리허설 진행자가 토큰을 다시 받을 수 있게 열어 둔다. 만료가 1시간이라 길어지면 필요하다.
  if (req.url === '/token') return send({ token: mintToken() });

  res.writeHead(404).end();
});

const core = new CoreDb(process.env.CORE_DATABASE_URL);

async function main(): Promise<void> {
  // 키는 앱과 같은 자리에서 고른다. 여기서 `LocalKeyProvider`를 직접 부르면
  // **`EXTERNAL_ISSUER` 모드가 production에서 가드를 통과하고도 그 다음 줄에서 죽는다** —
  // 그 공급자는 `E-KMS` 이후 production에서 생성 자체가 거부되기 때문이다.
  const auth = new AuthService(core, new FieldCrypto(await dataKey()));

  // 대리 호출은 **계정을 만들지 않는다.** 그래서 리허설 전에 신원을 미리 연결해 둔다 —
  // 이것이 심사 왕복에도 그대로 필요한 준비다 (3차 질의서 Q-13).
  const userId = await auth.provision(ISSUER, SUBJECT, EMAIL);

  if (EXTERNAL_ISSUER) {
    console.log(`발급자: ${ISSUER} (외부 — 서버를 띄우지 않는다)`);
    console.log(`계정:   ${EMAIL} (${userId})`);
    // 이 모드는 서명하지 않지만 **쓰기는 한다.** 운영 DB에 신원이 하나 붙는다.
    if (IS_PRODUCTION) console.log('※ production DB에 이 신원을 연결했다.');
    console.log('');
    console.log('상대가 서명한 토큰의 sub가 위 subject와 같아야 왕복이 시작된다.');
    console.log('API를 이 설정으로 띄운다:');
    console.log(`  OIDC_ISSUER=${ISSUER} OIDC_AUDIENCE=${AUDIENCE} \\`);
    console.log('  A2A_BASE_URL=http://127.0.0.1:3000/a2a pnpm --filter @ethos/core-api start');
    console.log('');
    console.log('크레딧을 넣는다 (자문은 무료가 아니다):');
    console.log(`  pnpm --filter @ethos/core-api seed ${EMAIL}`);
    await core.onModuleDestroy();
    return;
  }

  server.listen(PORT, '127.0.0.1', () => {
    console.log(`발급자: ${ISSUER}`);
    console.log(`계정:   ${EMAIL} (${userId})`);
    console.log('');
    console.log('API를 이 설정으로 다시 띄운다:');
    console.log(`  OIDC_ISSUER=${ISSUER} \\`);
    console.log(`  OIDC_AUDIENCE=${AUDIENCE} \\`);
    console.log('  A2A_BASE_URL=http://127.0.0.1:3000/a2a \\');
    console.log('  pnpm --filter @ethos/core-api start');
    console.log('');
    console.log('크레딧을 넣는다 (자문은 무료가 아니다):');
    console.log(`  pnpm --filter @ethos/core-api seed ${EMAIL}`);
    console.log('');
    console.log('토큰:');
    console.log(`  ${mintToken()}`);
  });
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
