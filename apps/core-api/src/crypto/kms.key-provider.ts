/**
 * Cloud KMS 데이터 키 공급자 (`E-KMS`).
 *
 * ADR-0012가 비워 둔 자리를 채운다 — **봉투 암호화의 바깥쪽**이다. 필드 암·복호는
 * 그대로 동기 함수로 남고, 바뀌는 것은 데이터 키가 어디서 오는가 하나뿐이다.
 *
 * ```
 *   KMS 안의 키 ──감쌈──▶ FIELD_KEY_WRAPPED (env·파일에 두어도 되는 값)
 *                    └─decrypt─▶ 32바이트 데이터 키 (기동 시 1회, 메모리)
 * ```
 *
 * **감싼 키는 비밀이 아니다.** 그것만 훔쳐도 KMS의 `decrypt` 권한이 없으면 아무것도
 * 풀리지 않는다 — 그래서 `.env.deploy`나 파일 마운트에 두어도 되고, 그것이 감싸지 않은
 * 키를 환경변수로 들고 다니던 것과 갈리는 지점이다.
 *
 * **필드마다 KMS를 부르지 않는다.** 기동 때 한 번 푼다. 호출량에 비례해 지연·비용이
 * 늘지 않고, **KMS가 잠깐 죽어도 돌고 있는 서비스는 멈추지 않는다.** 대신 그때는
 * 재시작이 실패한다 — 그것이 맞는 방향이다.
 *
 * 인증은 ADC에 맡긴다. 자격증명 파일·워크로드 아이덴티티·메타데이터 서버 중 무엇이
 * 오든 `GoogleAuth`가 같은 규칙으로 찾는다 — Vertex 어댑터와 같은 방식이고,
 * **조직 정책이 서비스 계정 키 발급을 막아도 이 경로는 선다.**
 */
import { GoogleAuth } from 'google-auth-library';

const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

/** 기동 중 한 번뿐인 호출이다. 여기서 오래 매달리느니 실패하고 다시 뜨는 편이 낫다. */
const TIMEOUT_MS = 10_000;

/** AES-256. 이 길이가 아니면 감싼 것이 데이터 키가 아니다. */
const DATA_KEY_BYTES = 32;

export interface KmsOptions {
  /** `projects/…/locations/…/keyRings/…/cryptoKeys/…` 전체 이름. */
  keyName: string;
  /** KMS가 감싼 데이터 키(base64). 비밀이 아니다 — 푸는 권한이 비밀이다. */
  wrappedKey: string;
  /** 액세스 토큰 공급자. 기본은 ADC이며, 시험이 여기를 대체한다. */
  tokenProvider?: () => Promise<string>;
  fetchImpl?: typeof fetch;
}

export class KmsKeyProvider {
  private readonly token: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: KmsOptions) {
    // 이름 모양을 먼저 본다. 틀린 이름은 권한 오류로 나타나 진단이 엉뚱한 데로 간다.
    if (!/^projects\/[^/]+\/locations\/[^/]+\/keyRings\/[^/]+\/cryptoKeys\/[^/]+$/.test(options.keyName)) {
      throw new Error(
        'KMS_KEY_NAME은 projects/…/locations/…/keyRings/…/cryptoKeys/… 전체 이름이어야 한다',
      );
    }
    this.token = options.tokenProvider ?? adcTokenProvider();
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async dataKey(): Promise<Buffer> {
    const accessToken = await this.token();
    const response = await this.fetchImpl(
      `https://cloudkms.googleapis.com/v1/${this.options.keyName}:decrypt`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ciphertext: this.options.wrappedKey }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );

    if (!response.ok) {
      // 본문에 평문은 없다. 상태와 사유는 진단에 필요하고 그것만 남긴다.
      const detail = await response.text().catch(() => '');
      throw new Error(`KMS decrypt 실패 (${response.status}): ${detail.slice(0, 200)}`);
    }

    const body = (await response.json()) as { plaintext?: string };
    if (!body.plaintext) throw new Error('KMS decrypt 응답에 plaintext가 없다');

    const key = Buffer.from(body.plaintext, 'base64');
    if (key.length !== DATA_KEY_BYTES) {
      // 길이가 다르면 감싼 것이 데이터 키가 아니다. 여기서 멈추지 않으면 그 값으로
      // 암호화가 시작되고, 다음 기동에서 옛 행이 전부 복호 불가가 된다.
      throw new Error(`데이터 키가 ${DATA_KEY_BYTES}바이트가 아니다 (${key.length})`);
    }
    return key;
  }
}

function adcTokenProvider(): () => Promise<string> {
  const auth = new GoogleAuth({ scopes: [SCOPE] });
  return async () => {
    const client = await auth.getClient();
    const token = (await client.getAccessToken()).token;
    if (!token) throw new Error('ADC returned no access token');
    return token;
  };
}
