/**
 * 기억 — Ethos가 나에 대해 아는 것.
 *
 * 이 화면이 지켜야 하는 약속은 개인정보 안내문에 이미 적혀 있다
 * (docs/manual/privacy.md "기억"). 화면은 그 약속이 실제로 지켜지는 자리다.
 *
 * **승인 대기를 맨 위에 둔다.** 후보는 어떤 질문에도 쓰이지 않고 30일이면 사라진다.
 * 목록 아래쪽에 묻혀 있으면 사용자는 승인할 기회 자체를 놓친다.
 *
 * **범위는 승인할 때 고르게 한다.** "저장하시겠습니까"만 묻고 범위를 기본값으로
 * 정해 버리면, 이번 결정에만 해당하는 말이 모든 결정에 따라붙는다.
 *
 * **만료된 기억을 목록에서 숨기지 않는다.** 기한이 지나면 회상에서 조용히 빠지는데,
 * 화면에서도 사라지면 사용자는 "왜 이 원칙이 반영되지 않지"를 확인할 데가 없다.
 *
 * **삭제는 두 번 눌러야 한다.** 확인 대화상자 대신 버튼이 바뀌는 방식이다 —
 * 되돌릴 수 없는 동작인데 브라우저 기본 대화상자는 너무 쉽게 지나친다.
 */
import { useEffect, useState } from 'react';
import { api, type Memory as MemoryItem, type MemoryScope } from './api.js';
import { messageFor } from './App.js';

const SCOPES: Record<MemoryScope, string> = {
  all: '항상 참고',
  family_business: '가족기업 결정에서만',
  this_case: '이번에만',
};

const SOURCES: Record<string, string> = {
  user_input: '직접 적음',
  conversation: '대화에서',
  inference: 'Ethos의 추론',
};

const expired = (item: MemoryItem) =>
  item.expires_at !== null && new Date(item.expires_at) <= new Date();

export function Memory() {
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function load() {
    api
      .memories()
      .then((r) => setItems(r.memories))
      .catch((err) => setError(messageFor(err)));
  }

  useEffect(load, []);

  /** 어떤 변경이든 서버 응답이 아니라 다시 읽은 목록을 믿는다. */
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function propose(event: React.FormEvent) {
    event.preventDefault();
    const summary = draft.trim();
    await run(async () => {
      await api.proposeMemory(summary);
      setDraft('');
    });
  }

  const candidates = items.filter((item) => item.status === 'candidate');
  const approved = items.filter((item) => item.status === 'approved');

  return (
    <section>
      <h2>기억</h2>
      <p className="meta">
        Ethos는 대화에서 알게 된 것을 마음대로 저장하지 않습니다. 승인한 것만 이후 질문에
        쓰입니다.
      </p>

      {error ? <p role="alert">{error}</p> : null}

      <form onSubmit={propose}>
        <label htmlFor="memory-draft">기억해 둘 원칙</label>
        <textarea
          id="memory-draft"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="가족 관계를 보존하되 역할 책임은 분명히 한다"
          required
        />
        <button type="submit" disabled={busy || draft.trim() === ''}>
          후보로 적어 두기
        </button>
      </form>

      <h2>승인 대기</h2>
      {candidates.length === 0 ? (
        <p className="meta">승인을 기다리는 후보가 없습니다.</p>
      ) : (
        <ul data-testid="candidates">
          {candidates.map((item) => (
            <Candidate key={item.id} item={item} busy={busy} run={run} />
          ))}
        </ul>
      )}

      <h2>저장된 기억</h2>
      {approved.length === 0 ? (
        <p className="meta">아직 승인한 기억이 없습니다.</p>
      ) : (
        <ul data-testid="memories">
          {approved.map((item) => (
            <Approved key={item.id} item={item} busy={busy} run={run} />
          ))}
        </ul>
      )}
    </section>
  );
}

type Run = (action: () => Promise<unknown>) => Promise<void>;

function Candidate({ item, busy, run }: { item: MemoryItem; busy: boolean; run: Run }) {
  const [scope, setScope] = useState<MemoryScope>('all');

  return (
    <li>
      <p className="question">{item.summary}</p>
      <p className="meta">
        {SOURCES[item.source] ?? item.source} · 승인하지 않으면 30일 뒤 사라집니다
      </p>
      <label>
        적용 범위{' '}
        <select
          aria-label={`적용 범위 — ${item.summary}`}
          value={scope}
          onChange={(e) => setScope(e.target.value as MemoryScope)}
        >
          {(Object.keys(SCOPES) as MemoryScope[]).map((key) => (
            <option key={key} value={key}>
              {SCOPES[key]}
            </option>
          ))}
        </select>
      </label>{' '}
      <button disabled={busy} onClick={() => void run(() => api.approveMemory(item.id, scope))}>
        승인
      </button>{' '}
      <button disabled={busy} onClick={() => void run(() => api.rejectMemory(item.id))}>
        거절
      </button>
    </li>
  );
}

function Approved({ item, busy, run }: { item: MemoryItem; busy: boolean; run: Run }) {
  const [editing, setEditing] = useState(false);
  const [summary, setSummary] = useState(item.summary);
  const [scope, setScope] = useState<MemoryScope>(item.scope);
  const [expiresAt, setExpiresAt] = useState(item.expires_at?.slice(0, 10) ?? '');
  const [confirming, setConfirming] = useState(false);

  async function save() {
    await run(async () => {
      await api.updateMemory(item.id, { summary: summary.trim(), scope, expires_at: expiresAt });
      setEditing(false);
    });
  }

  return (
    <li>
      <p className="question">{item.summary}</p>
      <p className="meta">
        {SCOPES[item.scope] ?? item.scope} · {SOURCES[item.source] ?? item.source}
        {item.approved_at ? ` · ${item.approved_at.slice(0, 10)} 승인` : ''} · 질문에{' '}
        {item.used_count}번 쓰임
      </p>
      {expired(item) ? (
        <p className="meta" data-testid="expired">
          유효기간({item.expires_at?.slice(0, 10)})이 지나 지금은 질문에 쓰이지 않습니다.
        </p>
      ) : item.expires_at ? (
        <p className="meta">{item.expires_at.slice(0, 10)}까지</p>
      ) : null}

      {editing ? (
        <>
          <textarea
            aria-label={`문장 고치기 — ${item.summary}`}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />
          <label>
            적용 범위{' '}
            <select value={scope} onChange={(e) => setScope(e.target.value as MemoryScope)}>
              {(Object.keys(SCOPES) as MemoryScope[]).map((key) => (
                <option key={key} value={key}>
                  {SCOPES[key]}
                </option>
              ))}
            </select>
          </label>
          <label>
            유효기간{' '}
            <input
              type="date"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
          </label>
          <p className="meta">비워 두면 기한 없이 보관합니다.</p>
          <button disabled={busy || summary.trim() === ''} onClick={() => void save()}>
            저장
          </button>{' '}
          <button disabled={busy} onClick={() => setEditing(false)}>
            취소
          </button>
        </>
      ) : (
        <p>
          <button onClick={() => setEditing(true)}>고치기</button>{' '}
          {confirming ? (
            <>
              <button disabled={busy} onClick={() => void run(() => api.deleteMemory(item.id))}>
                정말 지우기
              </button>{' '}
              <button onClick={() => setConfirming(false)}>취소</button>
            </>
          ) : (
            <button onClick={() => setConfirming(true)}>지우기</button>
          )}
        </p>
      )}
    </li>
  );
}
