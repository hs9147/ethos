/**
 * ANS 공인 인터뷰 (docs/ans-review-role.md).
 *
 * **ethos는 묻는다. 판단은 주관자가 한다.** 그래서 이 화면에는 합격·불합격 버튼이
 * 없다 — 서버에도 스키마에도 자리가 없고, 화면에도 만들지 않는다(B1).
 *
 * **물은 것만 기록에 남는다.** 다섯 항목을 미리 펼쳐 두고 빈 칸을 저장하게 만들면
 * 묻지 않은 것이 검증 범위에 섞인다. 여기서는 답을 적은 항목만 기록으로 넘어가고,
 * 잘못 적었으면 범위에서 뺄 수 있다.
 *
 * 항목 설명은 서버가 준다. 운영자가 문서를 다시 펼치지 않아도 되어야 하고,
 * 문서와 화면이 따로 놀면 둘 중 하나는 곧 낡는다.
 */
import { useEffect, useState } from 'react';
import { api, type InterviewCode, type InterviewRecord, type InterviewSummary } from './api.js';
import { messageFor } from './App.js';

const CODES: InterviewCode[] = ['C1', 'C2', 'C3', 'C4', 'C5'];

export function AnsInterview() {
  // admin 권한이 없으면 404가 온다(운영 화면의 존재를 노출하지 않는 설계).
  // 플래그를 묻는 엔드포인트가 없으므로 불러 보고 실패하면 이 구역을 통째로 감춘다.
  const [available, setAvailable] = useState(true);
  const [topics, setTopics] = useState<Record<string, string>>({});
  const [list, setList] = useState<InterviewSummary[]>([]);
  const [open, setOpen] = useState<InterviewRecord | null>(null);
  const [agentName, setAgentName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [code, setCode] = useState<InterviewCode>('C1');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');

  function load() {
    api.interviews().then((r) => setList(r.interviews)).catch((err) => setError(messageFor(err)));
  }

  useEffect(() => {
    api
      .interviewTopics()
      .then((r) => setTopics(r.topics))
      .catch(() => setAvailable(false));
    load();
  }, []);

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

  async function start(event: React.FormEvent) {
    event.preventDefault();
    await run(async () => {
      setOpen(await api.openInterview(agentName.trim()));
      setAgentName('');
    });
  }

  async function record(event: React.FormEvent) {
    event.preventDefault();
    if (!open) return;
    await run(async () => {
      setOpen(
        await api.recordAnswer(open.id, {
          code,
          question: question.trim(),
          answer: answer.trim(),
        }),
      );
      setQuestion('');
      setAnswer('');
    });
  }

  if (!available) return null;

  if (open) {
    const asked = new Set(open.answers.map((a) => a.code));
    return (
      <section>
        <p>
          <button onClick={() => setOpen(null)}>← 목록</button>
        </p>
        <h2>{open.agent_name}</h2>
        <p className="meta">
          질문과 답만 기록합니다. <strong>합격·불합격은 여기서 내지 않습니다</strong> —
          기록을 받아 판단하는 것은 주관자입니다.
        </p>

        {open.answers.length > 0 ? (
          <ul data-testid="interview-record">
            {open.answers.map((a) => (
              <li key={a.code}>
                <p className="meta">
                  {a.code} · {topics[a.code] ?? ''}
                </p>
                <p className="question">{a.question}</p>
                <p>{a.answer}</p>
                <p>
                  <button
                    disabled={busy || open.closed_at !== null}
                    onClick={() =>
                      void run(async () => setOpen(await api.removeAnswer(open.id, a.code)))
                    }
                  >
                    범위에서 빼기
                  </button>
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="meta" data-testid="interview-empty">
            아직 물은 항목이 없습니다. 여기 있는 것이 그대로 검증 범위가 됩니다.
          </p>
        )}

        {open.closed_at === null ? (
          <>
            <form onSubmit={record}>
              <h2>묻기</h2>
              <label htmlFor="code">항목</label>
              <select
                id="code"
                value={code}
                onChange={(e) => setCode(e.target.value as InterviewCode)}
              >
                {CODES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                    {asked.has(c) ? ' (기록됨 — 덮어씀)' : ''}
                  </option>
                ))}
              </select>
              <p className="meta">{topics[code] ?? ''}</p>
              <label htmlFor="q">인터뷰 질문</label>
              <input id="q" value={question} onChange={(e) => setQuestion(e.target.value)} required />
              <label htmlFor="a">인터뷰 답</label>
              <textarea id="a" value={answer} onChange={(e) => setAnswer(e.target.value)} required />
              <button type="submit" disabled={busy || question.trim() === '' || answer.trim() === ''}>
                기록
              </button>
            </form>
            <p>
              <button
                disabled={busy}
                onClick={() => void run(async () => setOpen(await api.closeInterview(open.id)))}
              >
                인터뷰 종료
              </button>
            </p>
          </>
        ) : (
          <p className="meta" data-testid="interview-closed">
            {open.closed_at.slice(0, 10)}에 종료되었습니다. 이 기록이 주관자에게 넘어갑니다.
          </p>
        )}

        {error ? <p role="alert">{error}</p> : null}
      </section>
    );
  }

  return (
    <section>
      <h2>ANS 공인 인터뷰</h2>
      <p className="meta">
        자동 검사로 드러나지 않는 것을 묻습니다. <strong>ethos 자신은 인터뷰하지 않습니다</strong> —
        자기 인터뷰 배제가 적용된 사실이 기록에 남습니다.
      </p>
      {error ? <p role="alert">{error}</p> : null}

      <form onSubmit={start}>
        <label htmlFor="agent">ANS 이름</label>
        <input
          id="agent"
          value={agentName}
          onChange={(e) => setAgentName(e.target.value)}
          placeholder="mentor.analysis.v1"
          required
        />
        <button type="submit" disabled={busy || agentName.trim() === ''}>
          인터뷰 시작
        </button>
      </form>

      {list.length === 0 ? (
        <p className="meta">아직 진행한 인터뷰가 없습니다.</p>
      ) : (
        <ul data-testid="interviews">
          {list.map((item) => (
            <li key={item.id}>
              <p>
                <button onClick={() => void run(async () => setOpen(await api.interview(item.id)))}>
                  {item.agent_name}
                </button>
              </p>
              <p className="meta">
                {item.started_at.slice(0, 10)} · 물은 항목 {item.asked}개 ·{' '}
                {item.closed_at ? '종료' : '진행 중'}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
