/**
 * 내 데이터 — 동의·내보내기·계정 삭제.
 *
 * 개인정보 안내문이 약속한 통제권이 실제로 손에 닿는 자리다
 * (docs/manual/privacy.md "동의" / "내보내기" / "계정 삭제").
 *
 * **재인증을 막다른 길로 만들지 않는다.** 내보내기와 삭제는 10분 이내 재인증을
 * 요구한다. 거절만 하고 끝내면 사용자는 왜 막혔는지도, 무엇을 해야 하는지도 모른다.
 * 여기서는 `REAUTH_REQUIRED`가 오면 하려던 일을 붙잡아 두고 확인을 받은 뒤
 * **그 일을 이어서 실행한다** — 사용자가 같은 버튼을 다시 찾아 누르지 않아도 된다.
 *
 * **서비스 제공 동의는 끌 수 없다고 화면에서 말한다.** 끄는 시늉을 하게 해 놓고
 * 서버가 거절하는 것보다, 왜 못 끄는지(철회는 곧 탈퇴다)와 그 대신 갈 곳(계정 삭제)을
 * 먼저 알리는 편이 정직하다.
 *
 * **삭제는 가장 아래, 두 단계로 둔다.** 30일 유예와 커뮤니티 답변 처리 선택을
 * 누르기 전에 읽게 한다.
 */
import { useEffect, useState } from 'react';
import { api, ApiError, type Consent, type ExportRecord } from './api.js';
import { messageFor } from './App.js';

const PURPOSES: Array<{ key: string; label: string; hint: string; fixed?: boolean }> = [
  {
    key: 'service',
    label: '서비스 제공',
    hint: '계정과 대화 기능. 이것 없이는 서비스가 동작하지 않습니다.',
    fixed: true,
  },
  {
    key: 'long_term_memory',
    label: '장기 기억',
    hint: '원칙을 오래 보관하고 이후 결정에 참고합니다.',
  },
  {
    key: 'model_improvement',
    label: '모델 개선',
    hint: '별도 동의입니다. 켜지 않아도 모든 기능을 씁니다.',
  },
];

export function MyData({ onDeleted }: { onDeleted: () => void }) {
  const [consents, setConsents] = useState<Consent[]>([]);
  const [job, setJob] = useState<ExportRecord | null>(null);
  const [deletion, setDeletion] = useState<{ purge_after: string; answers: number } | null>(null);
  const [answerChoice, setAnswerChoice] = useState<'detach' | 'delete'>('detach');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** 재인증을 받은 뒤 이어서 실행할 일. */
  const [pending, setPending] = useState<(() => Promise<void>) | null>(null);
  const [code, setCode] = useState('');

  function loadConsents() {
    api
      .consents()
      .then((r) => setConsents(r.consents))
      .catch((err) => setError(messageFor(err)));
  }

  useEffect(loadConsents, []);

  /**
   * 민감 작업 실행기. 재인증이 필요하면 하려던 일을 붙잡아 둔다.
   * `setPending(() => action)`인 이유: setState는 함수 인자를 갱신 함수로 보므로
   * 한 겹 감싸야 함수 자체가 저장된다.
   */
  async function guarded(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      setPending(null);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'REAUTH_REQUIRED') {
        setPending(() => action);
      } else {
        setError(messageFor(err));
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirmReauth(event: React.FormEvent) {
    event.preventDefault();
    const resume = pending;
    setBusy(true);
    setError(null);
    try {
      await api.reauth(code.trim());
      setCode('');
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
      return;
    }
    setBusy(false);
    if (resume) await guarded(resume);
  }

  const granted = (purpose: string) =>
    consents.some((c) => c.purpose === purpose && c.revoked_at === null);

  async function toggleConsent(purpose: string, next: boolean) {
    setError(null);
    try {
      await api.setConsent(purpose, next);
      loadConsents();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  const startExport = () =>
    guarded(async () => {
      setJob(await api.requestExport());
    });

  const refreshExport = async () => {
    if (!job) return;
    try {
      setJob(await api.exportStatus(job.id));
    } catch (err) {
      setError(messageFor(err));
    }
  };

  /** 준비된 내용을 파일로 내려준다. 화면에 펼치면 그대로 저장할 수가 없다. */
  const download = () =>
    guarded(async () => {
      if (!job) return;
      const payload = await api.downloadExport(job.id);
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = `ethos-export-${job.id}.json`;
      link.click();
      URL.revokeObjectURL(url);
    });

  const deleteAccount = () =>
    guarded(async () => {
      const result = await api.deleteAccount(answerChoice);
      setDeletion({ purge_after: result.purge_after, answers: result.community_answers_affected });
    });

  if (deletion) {
    return (
      <section>
        <h2>삭제를 접수했습니다</h2>
        <p data-testid="deletion-accepted">
          로그인 세션이 모두 끊겼습니다. 실제 파기는 {deletion.purge_after.slice(0, 10)}에
          일어납니다. 그때까지는 로그인할 수 없고, 되돌리려면 지원을 거쳐야 합니다.
        </p>
        <p className="meta">
          커뮤니티 답변 {deletion.answers}건을 {answerChoice === 'delete' ? '삭제' : '익명 처리'}
          했습니다.
        </p>
        <button onClick={onDeleted}>확인</button>
      </section>
    );
  }

  return (
    <section>
      <h2>내 데이터</h2>
      {error ? <p role="alert">{error}</p> : null}

      {pending ? (
        <form onSubmit={confirmReauth} data-testid="reauth">
          <h2>본인 확인</h2>
          <p className="meta">
            되돌리기 어려운 작업이라 다시 확인합니다. 확인하면 하려던 작업이 이어집니다.
          </p>
          <label htmlFor="reauth-code">이메일</label>
          <input
            id="reauth-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            required
          />
          <button type="submit" disabled={busy || code.trim() === ''}>
            확인
          </button>{' '}
          <button type="button" onClick={() => setPending(null)}>
            취소
          </button>
        </form>
      ) : null}

      <h2>동의</h2>
      <ul data-testid="consents">
        {PURPOSES.map((purpose) => (
          <li key={purpose.key}>
            <label>
              <input
                type="checkbox"
                checked={purpose.fixed ? true : granted(purpose.key)}
                disabled={purpose.fixed}
                onChange={(e) => void toggleConsent(purpose.key, e.target.checked)}
              />{' '}
              {purpose.label}
            </label>
            <p className="meta">
              {purpose.hint}
              {purpose.fixed ? ' 철회는 곧 탈퇴이므로, 그 경로는 아래 계정 삭제입니다.' : ''}
            </p>
          </li>
        ))}
      </ul>

      <h2>내보내기</h2>
      <p className="meta">
        결정, 회고, 저장된 기억, 대화 기록, 크레딧 내역, 동의 기록을 파일로 받습니다.
        커뮤니티 답변은 포함되지 않습니다 — 답변은 결정 데이터와 분리된 곳에 있습니다.
      </p>
      {job ? (
        <p data-testid="export-status">
          {job.status === 'ready' ? (
            <>
              준비되었습니다. {job.expires_at?.slice(0, 10)}에 사라지며, 그 뒤에는 다시 요청하면
              됩니다.{' '}
              <button disabled={busy} onClick={() => void download()}>
                내려받기
              </button>
            </>
          ) : (
            <>
              준비 중입니다. 시간이 걸립니다.{' '}
              <button disabled={busy} onClick={() => void refreshExport()}>
                상태 확인
              </button>
            </>
          )}
        </p>
      ) : (
        <button disabled={busy} onClick={() => void startExport()}>
          내보내기 요청
        </button>
      )}

      <h2>계정 삭제</h2>
      <p className="meta">
        요청하면 로그인 세션이 즉시 끊기고, <strong>실제 파기는 30일 뒤</strong>입니다. 실수와
        계정 탈취 양쪽을 대비한 유예입니다.
      </p>
      <fieldset>
        <legend>공유한 커뮤니티 답변</legend>
        <label>
          <input
            type="radio"
            name="answers"
            checked={answerChoice === 'detach'}
            onChange={() => setAnswerChoice('detach')}
          />{' '}
          익명으로 남긴다
        </label>
        <label>
          <input
            type="radio"
            name="answers"
            checked={answerChoice === 'delete'}
            onChange={() => setAnswerChoice('delete')}
          />{' '}
          함께 지운다
        </label>
      </fieldset>
      {confirmingDelete ? (
        <p>
          <button disabled={busy} onClick={() => void deleteAccount()}>
            정말 계정을 삭제
          </button>{' '}
          <button onClick={() => setConfirmingDelete(false)}>취소</button>
        </p>
      ) : (
        <button onClick={() => setConfirmingDelete(true)}>계정 삭제</button>
      )}
    </section>
  );
}
