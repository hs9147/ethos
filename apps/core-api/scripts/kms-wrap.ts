/**
 * 데이터 키를 만들어 KMS로 감싼다 (`E-KMS`).
 *
 *   KMS_KEY_NAME=projects/…/cryptoKeys/… pnpm --filter @ethos/core-api kms-wrap
 *
 * 찍어 주는 값을 `deploy/.env.deploy`의 `FIELD_KEY_WRAPPED`에 넣는다.
 *
 * **평문 키는 어디에도 남기지 않는다.** 만들자마자 감싸고, 감싼 것만 내보낸다 —
 * 평문을 파일로 한 번이라도 떨어뜨리면 그 파일이 곧 백업·로그·셸 히스토리로 퍼진다.
 *
 * **한 번만 부른다.** 다시 부르면 새 데이터 키가 나오고, 그것으로 바꾸면 이미 암호화된
 * 행이 전부 복호 불가가 된다. 키 교체는 버전 바이트를 올리고 두 키를 함께 드는 절차이지
 * 이 스크립트를 다시 부르는 일이 아니다(ADR-0012).
 */
import { randomBytes } from 'node:crypto';
import { GoogleAuth } from 'google-auth-library';
import { loadEnvFile } from '@ethos/db';

loadEnvFile();

const keyName = process.env.KMS_KEY_NAME;
if (!keyName) throw new Error('KMS_KEY_NAME이 필요하다');

const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
const token = (await (await auth.getClient()).getAccessToken()).token;
if (!token) throw new Error('ADC returned no access token');

const plaintext = randomBytes(32);
const response = await fetch(`https://cloudkms.googleapis.com/v1/${keyName}:encrypt`, {
  method: 'POST',
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ plaintext: plaintext.toString('base64') }),
});
plaintext.fill(0);

if (!response.ok) {
  throw new Error(`KMS encrypt 실패 (${response.status}): ${(await response.text()).slice(0, 300)}`);
}

const { ciphertext } = (await response.json()) as { ciphertext: string };
console.log('감싼 데이터 키 — deploy/.env.deploy에 넣는다:');
console.log('');
console.log(`FIELD_KEY_WRAPPED=${ciphertext}`);
console.log('');
console.log('이 값은 비밀이 아니다. 푸는 권한(KMS decrypt)이 비밀이다.');
console.log('다시 부르면 다른 키가 나온다 — 이미 암호화한 행은 그 키로 읽히지 않는다.');
