/**
 * cho-fam ID — **계열 하나의 신원.**
 *
 * ethos는 비밀번호를 들고 있지 않다. 로그인·등록·재설정 전부 Firebase Auth가
 * 하고, 여기서는 그것이 준 ID 토큰을 chofam 발급자에게 내밀어 **`aud`가 ethos인
 * 토큰**으로 바꾼다. ethos `oidc.provider.ts`가 검증하는 것이 그 토큰이다.
 *
 * **여기에 비밀번호를 만들지 않는다.** 만들면 같은 사람이 chofam 계정과 ethos
 * 비밀번호를 따로 갖게 되고, 그 순간 «어느 쪽이 진짜인가»가 생긴다. 주관자
 * 확정 — *"ethos는 cho-fam id로 표기하고, cho-fam의 회원 등록 및 비밀번호 찾기
 * 로직을 따른다"*.
 *
 * **Firebase를 번들에 넣지 않는다.** CDN 모듈을 그때 불러온다 — society의
 * `login-host.js`와 같은 판단이고, 로그인 화면에 오기 전까지는 받지 않는다.
 */

/** apiKey는 비밀이 아니다 — Firebase 웹 클라이언트의 공개 식별자다. */
const FIREBASE = {
  apiKey: 'AIzaSyAPYkTxZWvVpPrGUnzg-syRyA0EYlpCZnY',
  authDomain: 'cho-fam.firebaseapp.com',
  projectId: 'cho-fam',
};

/** 같은 오리진으로 부른다 — 프록시가 발급자로 넘긴다(Caddyfile). CORS가 붙지 않는다. */
const EXCHANGE = '/api/issuer/exchange';

/**
 * ethos가 검증하는 `aud`. 배포의 `OIDC_CLIENT_ID`와 **같아야 한다** —
 * 다르면 서명이 맞아도 401이고, 그 실패는 «신원 확인 실패» 한 문장으로만 보인다.
 */
const AUDIENCE = 'ethos';

const APP = 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
const AUTH = 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';

type FirebaseAuth = {
  auth: unknown;
  signIn: (auth: unknown, email: string, password: string) => Promise<{ user: { getIdToken(): Promise<string> } }>;
  createUser: (auth: unknown, email: string, password: string) => Promise<{ user: { getIdToken(): Promise<string> } }>;
  sendReset: (auth: unknown, email: string) => Promise<void>;
  signOut: (auth: unknown) => Promise<void>;
};

/**
 * **로컬에는 chofam 발급자가 없다.**
 *
 * 배포는 OIDC 어댑터를 쓰지만, `OIDC_ISSUER`가 없는 로컬은 `DevIdentityProvider`가
 * 서고 그것은 **이메일 문자열을 그대로 받는다**. 화면이 언제나 Firebase를
 * 거치면 로컬 개발이 통째로 막힌다 — 그래서 화면도 같은 갈림을 안다.
 *
 * 판단 기준은 **오리진 하나**다. `cho-fam.com` 아래에서 열린 화면만 발급자가
 * 있다고 본다. 빌드 플래그로 가르면 «어느 빌드였지»가 생기고, 잘못 빌드된
 * 산출물이 배포에 올라가도 화면에는 아무 표시가 없다.
 */
export const hasChofamIssuer = (): boolean =>
  typeof location !== 'undefined' && location.hostname.endsWith('cho-fam.com');

let loading: Promise<FirebaseAuth> | undefined;

/** 한 번만 받아 둔다. 두 번 부르면 Firebase가 앱 중복으로 던진다. */
function firebase(): Promise<FirebaseAuth> {
  loading ??= (async () => {
    // 변수로 부른다 — 번들러가 이 URL을 자기 그래프로 끌어들이지 않게.
    const appUrl = APP;
    const authUrl = AUTH;
    const [app, mod] = await Promise.all([import(/* @vite-ignore */ appUrl), import(/* @vite-ignore */ authUrl)]);
    return {
      auth: mod.getAuth(app.initializeApp(FIREBASE)),
      signIn: mod.signInWithEmailAndPassword,
      createUser: mod.createUserWithEmailAndPassword,
      sendReset: mod.sendPasswordResetEmail,
      signOut: mod.signOut,
    };
  })();
  return loading;
}

export class ChofamIdError extends Error {
  constructor(message: string, readonly code: string = '') {
    super(message);
  }
}

/**
 * 로그인하거나 등록하고, **ethos가 받을 수 있는 토큰**을 돌려준다.
 *
 * 교환이 실패하면 브라우저의 로그인 상태도 지운다 — 반쪽 로그인이 남으면
 * 다음 시도가 조용히 이상해진다. society의 호스트가 같은 판단을 했다.
 */
export async function signIn(
  email: string,
  password: string,
  registering: boolean,
): Promise<string> {
  // 로컬: 개발용 공급자가 이메일을 그대로 받는다. 비밀번호는 쓰이지 않는다.
  if (!hasChofamIssuer()) return email.trim();

  const fb = await firebase();
  let idToken: string;
  try {
    const credential = registering
      ? await fb.createUser(fb.auth, email.trim(), password)
      : await fb.signIn(fb.auth, email.trim(), password);
    idToken = await credential.user.getIdToken();
  } catch (err) {
    throw new ChofamIdError(messageFor(err, registering), codeOf(err));
  }

  const response = await fetch(EXCHANGE, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idToken, audience: AUDIENCE }),
  });
  const body = (await response.json().catch(() => ({}))) as { token?: string; error?: string };
  if (!response.ok || !body.token) {
    await fb.signOut(fb.auth).catch(() => undefined);
    throw new ChofamIdError(
      body.error === 'audience_not_allowed'
        ? '이 화면이 요청한 대상이 허용 목록에 없습니다.'
        : '로그인은 됐지만 ethos 토큰을 받지 못했습니다.',
    );
  }
  return body.token;
}

/**
 * 비밀번호 찾기 — **Firebase가 보낸다.**
 *
 * **계정이 있는지 알려주지 않는다.** 없는 주소에도 같은 말을 낸다 — 다르게
 * 답하면 이 자리가 «그 사람이 회원인가»를 묻는 조회창이 된다.
 */
export async function sendPasswordReset(email: string): Promise<void> {
  if (!hasChofamIssuer()) {
    throw new ChofamIdError('로컬에서는 비밀번호가 쓰이지 않습니다.');
  }
  const fb = await firebase();
  try {
    await fb.sendReset(fb.auth, email.trim());
  } catch (err) {
    const code = codeOf(err);
    // 형식이 틀린 것은 알려 주는 편이 낫다 — 계정의 존재가 아니라 방금 적은 글자에 대한 답이다.
    if (code === 'auth/invalid-email') throw new ChofamIdError('이메일 형식이 아닙니다.', code);
    if (code !== 'auth/user-not-found') {
      throw new ChofamIdError('메일을 보내지 못했습니다. 잠시 후 다시 시도해 주세요.', code);
    }
  }
}

function codeOf(err: unknown): string {
  return typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : '';
}

/**
 * **Firebase가 사유를 코드로 준다.** 한 문장으로 뭉치면 «비밀번호가 짧다»와
 * «이미 있는 계정이다»가 같은 말이 되어 무엇을 고칠지 모른다.
 */
function messageFor(err: unknown, registering: boolean): string {
  switch (codeOf(err)) {
    case 'auth/email-already-in-use':
      return '이미 등록된 cho-fam ID입니다. 로그인해 주세요.';
    case 'auth/weak-password':
      return '비밀번호가 너무 짧습니다 (6자 이상).';
    case 'auth/invalid-email':
      return '이메일 형식이 아닙니다.';
    default:
      return registering ? '등록하지 못했습니다.' : 'cho-fam ID 또는 비밀번호가 맞지 않습니다.';
  }
}
