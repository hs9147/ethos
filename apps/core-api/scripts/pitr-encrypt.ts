/**
 * 리허설용 암호문 생성. 앱이 쓰는 것과 같은 경로로 암호화한다.
 *
 * 테스트용 별도 암호화를 쓰면 "우리 스크립트가 만든 것을 우리 스크립트가 읽었다"가
 * 되어 아무것도 증명하지 못한다. 실제 필드 암호화를 거쳐야 키 복구가 검증된다.
 *
 *   tsx apps/core-api/scripts/pitr-encrypt.ts "평문"   →  \x… (psql에 그대로 넣는 bytea 리터럴)
 */
import { loadEnvFile } from '@ethos/db';
import { FieldCrypto } from '../src/crypto/field-crypto.js';
import { LocalKeyProvider } from '../src/crypto/key-provider.js';

loadEnvFile();

const plaintext = process.argv[2];
if (!plaintext) {
  console.error('usage: tsx apps/core-api/scripts/pitr-encrypt.ts <plaintext>');
  process.exit(1);
}

const crypto = new FieldCrypto(await new LocalKeyProvider().dataKey());
process.stdout.write(`\\x${crypto.encrypt(plaintext).toString('hex')}`);
