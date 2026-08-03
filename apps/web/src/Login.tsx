/**
 * 로그인.
 *
 * 개발용 신원 공급자는 이메일을 코드로 그대로 받는다(ADR-0007). OIDC 어댑터가 붙으면
 * 이 화면은 공급자로 보내는 버튼 하나로 바뀐다 — 그때 화면이 통째로 바뀌지 않도록
 * 입력을 "코드"로 부르고 있다.
 */
import { useState } from 'react';
import { api } from './api.js';
import { messageFor } from './App.js';

export function Login({ onLogin }: { onLogin: (userId: string) => void }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { user_id } = await api.login(code.trim());
      onLogin(user_id);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>시작하기</h2>
      <form onSubmit={submit}>
        <label htmlFor="code">이메일</label>
        <input
          id="code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="you@example.com"
          autoComplete="email"
          required
        />
        <button type="submit" disabled={busy || code.trim() === ''}>
          로그인
        </button>
      </form>
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
