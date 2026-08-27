/**
 * 로그인 — **cho-fam ID 하나로 들어온다.**
 *
 * 종전에는 개발용 신원 공급자를 전제로 이메일을 «코드» 자리에 그대로 보냈다
 * (ADR-0007). 배포는 이미 OIDC 어댑터를 쓰고 있어서 그 화면으로는 로그인이
 * 되지 않았다 — 실측으로 401이었다.
 *
 * **비밀번호를 여기서 다루지 않는다.** 로그인·등록·재설정 전부 chofam(Firebase
 * Auth)의 것이고, 이 화면은 그 결과로 받은 토큰을 ethos에 내밀 뿐이다.
 * 주관자 확정 — *"ethos는 cho-fam id로 표기하고, cho-fam의 회원 등록 및
 * 비밀번호 찾기 로직을 따른다"*.
 */
import { useState } from 'react';
import { api } from './api.js';
import { messageFor } from './App.js';
import { ChofamIdError, hasChofamIssuer, sendPasswordReset, signIn } from './chofam-id.js';

export function Login({ onLogin }: { onLogin: (userId: string) => void }) {
  // **폼을 나누지 않는다.** 화면을 둘로 두면 «어느 쪽이었지»가 생기고,
  // 실제로 다른 것은 부르는 함수 하나뿐이다. society의 로그인 셸과 같은 판단이다.
  // 로컬에는 chofam 발급자가 없다 — 개발용 공급자가 이메일만 받는다.
  const chofam = hasChofamIssuer();
  const [registering, setRegistering] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const token = await signIn(email, password, registering);
      const { user_id } = await api.login(token);
      onLogin(user_id);
    } catch (err) {
      setNotice({
        error: true,
        text: err instanceof ChofamIdError ? err.message : messageFor(err),
      });
    } finally {
      setBusy(false);
    }
  }

  async function forgot() {
    if (email.trim() === '') {
      setNotice({ error: true, text: '먼저 cho-fam ID를 적어 주세요.' });
      document.getElementById('email')?.focus();
      return;
    }
    setBusy(true);
    setNotice({ error: false, text: '재설정 메일을 보내는 중…' });
    try {
      await sendPasswordReset(email);
      setNotice({ error: false, text: '재설정 메일을 보냈습니다. 메일함을 확인해 주세요.' });
    } catch (err) {
      setNotice({ error: true, text: err instanceof ChofamIdError ? err.message : messageFor(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>시작하기</h2>
      <form onSubmit={submit}>
        {/*
          **«이메일»이 아니라 «cho-fam ID»다.** 값의 모양은 이메일이 맞지만
          여기서 그것이 하는 일은 연락처가 아니라 하나의 신원이다 — 같은 ID로
          society의 방과 계열의 다른 화면에 들어간다.

          `autocomplete`는 그대로 `username`이다. 브라우저의 비밀번호 관리자가
          그 낱말로 짝을 찾으므로, 이름을 바꾼다고 이것까지 바꾸면 저장된 자격이 끊긴다.
        */}
        <label htmlFor="email">{chofam ? 'cho-fam ID' : '이메일 (로컬 개발용 공급자)'}</label>
        <input
          id="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          autoComplete="username"
          type="email"
          required
        />
        {chofam ? <label htmlFor="password">비밀번호</label> : null}
        <input
          id="password"
          hidden={!chofam}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          type="password"
          // 등록에 `current-password`를 주면 브라우저가 저장을 제안하지 않는다
          autoComplete={registering ? 'new-password' : 'current-password'}
          minLength={6}
          required={chofam}
        />
        <button type="submit" disabled={busy || email.trim() === '' || (chofam && password === '')}>
          {registering ? '등록하고 시작하기' : '로그인'}
        </button>
      </form>

      {chofam ? (
      <button type="button" onClick={() => { setRegistering(!registering); setNotice(null); }}>
        {registering ? '이미 계정이 있으신가요? 로그인' : '계정이 없으신가요? 등록하기'}
      </button>
      ) : null}

      {/*
        **등록 중에는 내지 않는다.** 계정이 아직 없는 사람에게 «비밀번호를
        잊으셨나요»는 답할 수 없는 물음이다.
      */}
      {registering || !chofam ? null : (
        <button type="button" onClick={forgot} disabled={busy}>
          비밀번호를 잊으셨나요?
        </button>
      )}

      {/* 색만으로 가르지 않는다 — `role="alert"`가 화면 읽기에도 알린다. */}
      {notice ? <p role="alert">{notice.text}</p> : null}
    </section>
  );
}
