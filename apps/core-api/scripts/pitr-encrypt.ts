/**
 * 리허설용 암호문 생성. 앱이 쓰는 것과 같은 경로로 암호화한다.
 *
 * 테스트용 별도 암호화를 쓰면 "우리 스크립트가 만든 것을 우리 스크립트가 읽었다"가
 * 되어 아무것도 증명하지 못한다. 실제 필드 암호화를 거쳐야 키 복구가 검증된다.
 *
 * `E-KMS` 이후로는 `LocalKeyProvider`가 production에서 생성 자체를 거부한다
 * (`app.module.ts:64`가 무조건 주입하던 것을 `KmsKeyProvider`로 옮긴 결과다).
 * G-1이 확인하는 것도 "감싼 데이터 키가 실제로 KMS에 감싸져 있는가"이므로
 * 리허설도 KMS 경로를 그대로 타야 의미가 있다.
 *
 *   KMS_KEY_NAME=… FIELD_KEY_WRAPPED=… tsx apps/core-api/scripts/pitr-encrypt.ts "평문"
 *     →  \x… (psql에 그대로 넣는 bytea 리터럴)
 */
import { loadEnvFile } from '@ethos/db';
import { FieldCrypto } from '../src/crypto/field-crypto.js';
import { KmsKeyProvider } from '../src/crypto/kms.key-provider.js';

loadEnvFile();

const plaintext = process.argv[2];
if (!plaintext) {
  console.error('usage: tsx apps/core-api/scripts/pitr-encrypt.ts <plaintext>');
  process.exit(1);
}

const keyName = process.env.KMS_KEY_NAME;
const wrappedKey = process.env.FIELD_KEY_WRAPPED;
if (!keyName || !wrappedKey) {
  console.error('KMS_KEY_NAME과 FIELD_KEY_WRAPPED가 필요하다');
  process.exit(1);
}

const crypto = new FieldCrypto(await new KmsKeyProvider({ keyName, wrappedKey }).dataKey());
process.stdout.write(`\\x${crypto.encrypt(plaintext).toString('hex')}`);
