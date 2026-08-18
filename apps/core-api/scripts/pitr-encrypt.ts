/**
 * 리허설용 암호문 생성. 앱이 쓰는 것과 같은 경로로 암호화한다.
 *
 * 테스트용 별도 암호화를 쓰면 "우리 스크립트가 만든 것을 우리 스크립트가 읽었다"가
 * 되어 아무것도 증명하지 못한다. 실제 필드 암호화를 거쳐야 키 복구가 검증된다.
 *
 * **키도 앱과 같은 자리에서 고른다**(`dataKey()`). `KMS_KEY_NAME`이 있으면 리허설이
 * KMS 축으로 돈다 — `G-1`이 요구하는 것이 그 축이다. 여기서 `LocalKeyProvider`를
 * 직접 부르면 **운영이 쓰는 경로가 아닌 것을 리허설하게 된다.**
 *
 *   tsx apps/core-api/scripts/pitr-encrypt.ts "평문"   →  \x… (psql에 그대로 넣는 bytea 리터럴)
 */
import { loadEnvFile } from '@ethos/db';
import { FieldCrypto } from '../src/crypto/field-crypto.js';
import { dataKey } from '../src/crypto/key-provider.js';

loadEnvFile();

const plaintext = process.argv[2];
if (!plaintext) {
  console.error('usage: tsx apps/core-api/scripts/pitr-encrypt.ts <plaintext>');
  process.exit(1);
}

const crypto = new FieldCrypto(await dataKey());
process.stdout.write(`\\x${crypto.encrypt(plaintext).toString('hex')}`);
