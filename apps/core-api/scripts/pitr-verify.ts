/**
 * 복구 리허설의 통과 판정.
 *
 * **행이 나오는 것으로는 통과시키지 않는다.** Core DB의 20개 컬럼이 AES-256-GCM으로
 * 암호화되어 있으므로(ADR-0012), 키 없이 복구하면 행 수도 타임스탬프도 맞고 내용만
 * 전부 해독 불가 바이트인 상태로 "성공"한다. 생태계 K2가 요구하는 것은
 * **복호화된 평문이 나오는 것**이다.
 *
 * `E-KMS` 이후로는 KMS 경로로 판정한다 — `KMS_KEY_NAME`·`FIELD_KEY_WRAPPED`가
 * 감싼 것이 실제로 열리는지가 G-1이 확인하는 것이다.
 *
 *   KMS_KEY_NAME=… FIELD_KEY_WRAPPED=… \
 *     tsx apps/core-api/scripts/pitr-verify.ts <복구된_클러스터_URL> <기대하는_평문>
 *
 * 종료 코드가 판정이다 — 0이면 통과, 1이면 실패. 리허설 스크립트가 이 값을 본다.
 */
import { Client } from 'pg';
import { loadEnvFile } from '@ethos/db';
import { FieldCrypto } from '../src/crypto/field-crypto.js';
import { KmsKeyProvider } from '../src/crypto/kms.key-provider.js';

loadEnvFile();

const [url, expected] = process.argv.slice(2);
if (!url || !expected) {
  console.error('usage: tsx apps/core-api/scripts/pitr-verify.ts <database-url> <expected-plaintext>');
  process.exit(1);
}

const keyName = process.env.KMS_KEY_NAME;
const wrappedKey = process.env.FIELD_KEY_WRAPPED;
if (!keyName || !wrappedKey) {
  console.error('KMS_KEY_NAME과 FIELD_KEY_WRAPPED가 필요하다');
  process.exit(1);
}

// 화살표 함수 상수로 두면 TypeScript가 never 반환을 흐름 분석에 쓰지 않는다.
function fail(message: string): never {
  console.error(`✗ ${message}`);
  process.exit(1);
}

const client = new Client({ connectionString: url });
await client.connect();

try {
  const { rows } = await client.query<{ id: number; secret_enc: Buffer }>(
    'SELECT id, secret_enc FROM drill ORDER BY id',
  );

  // 시점 복구가 실제로 걸렸는가. 목표 시각 뒤에 넣은 행이 남아 있으면 시점이 무시된 것이다.
  if (rows.length !== 1) {
    fail(`목표 시각까지의 행만 남아야 한다 — 기대 1행, 실제 ${rows.length}행`);
  }

  // 키가 함께 복구되었는가. 여기서 걸리면 DB만 되살아난 것이다.
  const crypto = new FieldCrypto(await new KmsKeyProvider({ keyName, wrappedKey }).dataKey());
  let decrypted: string;
  try {
    decrypted = crypto.decrypt(rows[0].secret_enc);
  } catch (err) {
    fail(
      `복호화 실패 — DB는 복구됐지만 키가 없거나 다르다. 백업만으로는 아무것도 돌아오지 않는다.\n  ${
        (err as Error).message
      }`,
    );
  }

  if (decrypted !== expected) {
    fail(`복호화된 내용이 다르다 — 기대 "${expected}", 실제 "${decrypted}"`);
  }

  console.log(`✓ 복호화된 평문 확인: "${decrypted}"`);
} finally {
  await client.end();
}
