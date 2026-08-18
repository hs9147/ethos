/**
 * 데이터 키 공급자 경계.
 *
 * 봉투 암호화에서 KMS가 맡는 일은 **데이터 키를 감싸고 푸는 것**이다. 그 부분만 이
 * 인터페이스 뒤에 두면, 필드 암·복호 코드는 키가 어디서 왔는지 몰라도 된다 —
 * ADR-0007·0011에서 신원 공급자와 LLM에 쓴 것과 같은 방식이다.
 *
 * 키는 시작할 때 한 번 풀어 메모리에 둔다. 그래야 필드 암·복호가 동기 함수로 남고,
 * 20곳이 넘는 호출부에 async를 퍼뜨리지 않는다.
 */
import { hkdfSync } from 'node:crypto';
import { KmsKeyProvider } from './kms.key-provider.js';

export interface KeyProvider {
  /** 32바이트 데이터 키. */
  dataKey(): Promise<Buffer>;
}

/**
 * 설정이 고르는 공급자.
 *
 * `KMS_KEY_NAME`이 있으면 봉투 암호화로 간다. 없으면 개발용 공급자이고, 그것은
 * production에서 생성 자체를 거부한다 — **운영에서 KMS를 빠뜨리면 조용히 평문 키로
 * 도는 대신 기동이 멈춘다.**
 *
 * 배선을 한 곳에 둔 이유는 부르는 자리가 셋(API·배치·시드)이기 때문이다. 그중 하나만
 * 옛 공급자를 들고 있으면 **그 프로세스만 다른 키로 돌아** 서로의 행을 읽지 못한다.
 */
export async function dataKey(): Promise<Buffer> {
  const keyName = process.env.KMS_KEY_NAME;
  if (!keyName) return new LocalKeyProvider().dataKey();

  const wrappedKey = process.env.FIELD_KEY_WRAPPED;
  if (!wrappedKey) {
    throw new Error('KMS_KEY_NAME이 있으면 FIELD_KEY_WRAPPED(감싼 데이터 키)도 있어야 한다');
  }
  return new KmsKeyProvider({ keyName, wrappedKey }).dataKey();
}

export const KeyProviderToken = Symbol('KeyProvider');

/**
 * 개발용 공급자.
 *
 * `FIELD_ENCRYPTION_KEY`(base64 32바이트)가 있으면 그것을 쓰고, 없으면 고정 문자열에서
 * 파생한다 — 개발 DB가 재시작 후에도 읽혀야 하기 때문이다. **production에서는 거부한다.**
 * 감싸지 않은 키를 환경변수로 들고 다니는 것이 KMS를 쓰는 이유 그 자체이므로,
 * 이 공급자가 운영에 올라가면 암호화를 했다는 착각만 남는다.
 *
 * 운영에서 쓸 것은 `KmsKeyProvider`이고, 고르는 자리는 위의 `dataKey()`다.
 */
export class LocalKeyProvider implements KeyProvider {
  constructor(private readonly material = process.env.FIELD_ENCRYPTION_KEY) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('LocalKeyProvider must not be used in production (KMS 공급자가 필요하다)');
    }
  }

  async dataKey(): Promise<Buffer> {
    if (this.material) {
      const key = Buffer.from(this.material, 'base64');
      if (key.length !== 32) {
        throw new Error('FIELD_ENCRYPTION_KEY는 base64로 인코딩한 32바이트여야 한다');
      }
      return key;
    }
    // 개발 기본값. 비밀이 아니며, 그래서 production에서 이 공급자를 막는다.
    return Buffer.from(hkdfSync('sha256', 'ethos-local-dev', 'ethos-field-salt', 'field-v1', 32));
  }
}
