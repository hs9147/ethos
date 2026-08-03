/**
 * 필드 암호화.
 *
 * 데이터 모델의 `_enc` 컬럼은 암호문을 담기로 되어 있다. 이 클래스가 그 약속을 지킨다.
 *
 * AES-256-GCM을 쓴다. 인증 태그가 붙으므로 **누군가 DB에서 바이트를 바꾸면 복호가
 * 실패한다** — 조용히 다른 평문이 나오지 않는다.
 *
 * 저장 형식: `버전(1) || IV(12) || 태그(16) || 암호문`
 * 버전 바이트를 앞에 둔 이유는 나중에 키를 돌리거나 알고리즘을 바꿀 때 옛 행을
 * 알아볼 수 있어야 하기 때문이다.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';

const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export const FieldCryptoToken = Symbol('FieldCrypto');

@Injectable()
export class FieldCrypto {
  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new Error('데이터 키는 32바이트여야 한다');
  }

  encrypt(plaintext: string): Buffer {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]);
  }

  /** 값이 없을 수 있는 컬럼용. null을 그대로 통과시킨다. */
  encryptNullable(plaintext: string | null | undefined): Buffer | null {
    return plaintext === null || plaintext === undefined ? null : this.encrypt(plaintext);
  }

  decrypt(stored: Buffer): string {
    if (stored.length < 1 + IV_BYTES + TAG_BYTES) {
      throw new FieldDecryptionError('암호문이 너무 짧다');
    }
    if (stored[0] !== VERSION) {
      // 암호화 도입 이전에 쓰인 평문 행이 대부분이다. 평문을 그대로 돌려주면
      // "암호화가 켜져 있다"는 착각이 남으므로, 무엇을 해야 하는지 말하고 멈춘다.
      throw new FieldDecryptionError(
        `알 수 없는 암호문 버전(${stored[0]}). 암호화 도입 전 데이터라면 개발 DB를 초기화한다 (pnpm db:reset).`,
      );
    }

    const iv = stored.subarray(1, 1 + IV_BYTES);
    const tag = stored.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
    const body = stored.subarray(1 + IV_BYTES + TAG_BYTES);

    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    try {
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    } catch {
      // 키가 다르거나 바이트가 변조됐다. 둘을 구분해 알려 줄 방법은 없다.
      throw new FieldDecryptionError('복호에 실패했다. 키가 다르거나 데이터가 변조됐다.');
    }
  }

  decryptNullable(stored: Buffer | null | undefined): string | null {
    return stored === null || stored === undefined ? null : this.decrypt(stored);
  }
}

export class FieldDecryptionError extends Error {}
