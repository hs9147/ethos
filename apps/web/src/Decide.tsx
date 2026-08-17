/**
 * 결정 (유료 루프).
 *
 * 흐름: 주제 입력 → 모드 선택 → 세션 시작(크레딧 차감) → 질문·답변 → 결정문 확정.
 *
 * 화면 설계에서 지킨 것 셋.
 *
 * **크레딧이 언제 빠지는지 미리 말한다.** 시작 버튼 옆에 비용을 적는다. 눌러 보고
 * 알게 되면 안 된다.
 *
 * **"왜 이 질문인가"를 접어 두되 항상 열 수 있게 둔다.** Ethos가 무엇을 보고 있는지
 * 감추지 않는다는 약속이 화면에서도 지켜져야 한다.
 *
 * **결정문은 사용자가 직접 쓴다.** 요약을 승인하는 방식이 아니다 — 기록에
 * "Ethos가 결정했다"가 아니라 "당신이 선택했다"로 남기기 위해서다.
 */
import { useState } from 'react';
import { api, ApiError, type Issued } from './api.js';
import { messageFor } from './App.js';
import { screenName } from './vocabulary.js';

const MODES = {
  quick: { label: '빠른 성찰', cost: 1, hint: '3~5개 질문 · 일상적이고 되돌릴 수 있는 결정' },
  deep: { label: '깊은 결정', cost: 5, hint: '10~20개 질문 · 채용·투자·커리어처럼 무게가 있는 결정' },
} as const;

type Mode = keyof typeof MODES;

interface Exchange {
  question: string;
  reason?: string;
  answer?: string;
}

export function Decide({ onBalanceChange }: { onBalanceChange: (balance: number) => void }) {
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<Mode>('quick');
  const [caseId, setCaseId] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [current, setCurrent] = useState<Issued | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [answer, setAnswer] = useState('');
  const [showReason, setShowReason] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkpointText, setCheckpointText] = useState('');
  const [statement, setStatement] = useState('');
  const [committed, setCommitted] = useState(false);

  async function start(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await api.createCase(title.trim());
      // 멱등 키가 없으면 서버가 거부한다. 중복 차감을 막는 장치이므로 화면이 만들어 준다.
      const started = await api.startSession(created.id, mode, crypto.randomUUID());
      onBalanceChange(started.wallet_balance);
      const opened = await api.openSession(started.session_id);
      setCaseId(created.id);
      setSessionId(started.session_id);
      setCurrent(opened.issued);
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === 'INSUFFICIENT_CREDITS'
          ? '크레딧이 부족합니다. 지금은 운영자가 지급합니다.'
          : messageFor(err),
      );
    } finally {
      setBusy(false);
    }
  }

  async function submitAnswer(event: React.FormEvent) {
    event.preventDefault();
    if (!sessionId || !current?.text) return;
    setBusy(true);
    setError(null);
    const asked = current.text;
    const reason = current.reason;
    const text = answer.trim();
    try {
      const turn = await api.answer(sessionId, text);
      setExchanges((prev) => [...prev, { question: asked, reason, answer: text }]);
      setCurrent(turn.issued);
      setNotice(turn.notice ?? null);
      setAnswer('');
    } catch (err) {
      // 안전 게이트가 대화를 끝낸 경우다. 크레딧은 서버가 이미 환원했다.
      if (err instanceof ApiError && err.code === 'SAFETY_LIMITED') {
        setCurrent(null);
        setNotice(err.message);
        void api.wallet().then((w) => onBalanceChange(w.balance));
      } else {
        setError(messageFor(err));
      }
    } finally {
      setBusy(false);
    }
  }

  /**
   * 중간 요약을 확정하고 다음으로 넘어간다.
   *
   * 요약이 오면 답할 질문이 없으므로 `answers`를 부를 수 없다. 이 호출이 그 자리를
   * 맡는다 — 사용자가 요약을 고쳤다면 고친 문장이 스냅샷으로 남는다.
   */
  async function confirmCheckpoint() {
    if (!sessionId) return;
    setBusy(true);
    setError(null);
    try {
      const turn = await api.checkpoint(sessionId, checkpointText.trim());
      setCurrent(turn.issued);
      setCheckpointText('');
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function commit(event: React.FormEvent) {
    event.preventDefault();
    if (!caseId) return;
    setBusy(true);
    setError(null);
    try {
      const reviewDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      await api.commit(caseId, statement.trim(), reviewDate);
      setCommitted(true);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  if (!sessionId) {
    return (
      <section>
        <h2>결정 시작하기</h2>
        <form onSubmit={start}>
          <label htmlFor="title">무엇을 결정하려 하나요?</label>
          <input
            id="title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="동생에게 대표를 넘길지"
            required
          />
          <fieldset>
            <legend>모드</legend>
            {(Object.keys(MODES) as Mode[]).map((key) => (
              <label key={key}>
                <input
                  type="radio"
                  name="mode"
                  checked={mode === key}
                  onChange={() => setMode(key)}
                />{' '}
                {MODES[key].label} — 크레딧 {MODES[key].cost}
                <span className="meta"> · {MODES[key].hint}</span>
              </label>
            ))}
          </fieldset>
          <button type="submit" disabled={busy || title.trim() === ''}>
            크레딧 {MODES[mode].cost} 사용하고 시작
          </button>
        </form>
        {error ? <p role="alert">{error}</p> : null}
      </section>
    );
  }

  return (
    <section>
      <h2>{title}</h2>

      {exchanges.length > 0 ? (
        <ul data-testid="transcript">
          {exchanges.map((exchange, index) => (
            <li key={index}>
              <p className="question">{exchange.question}</p>
              {showReason && exchange.reason ? (
                <p className="meta">왜 이 질문인가: {exchange.reason}</p>
              ) : null}
              <p>{exchange.answer}</p>
            </li>
          ))}
        </ul>
      ) : null}

      {notice ? <p role="status" data-testid="notice">{notice}</p> : null}

      {current?.kind === 'question' ? (
        <>
          {/* 계약값(`framing`·`values`)이 아니라 화면 이름을 보여 준다 (E-12 `V-2`).
              이름이 없는 단계에서는 아무것도 보여 주지 않는다 — 지어내지 않는다. */}
          {screenName(current.stage, current.questionType) ? (
            <p className="meta" data-testid="stage-name">
              단계 · {screenName(current.stage, current.questionType)}
            </p>
          ) : null}
          <p className="question" data-testid="current-question">
            {current.text}
          </p>
          <p>
            <button type="button" onClick={() => setShowReason((v) => !v)}>
              {showReason ? '설명 접기' : '왜 이 질문인가'}
            </button>
          </p>
          {showReason && current.reason ? (
            <p className="meta" data-testid="reason">
              {current.reason}
            </p>
          ) : null}
          <form onSubmit={submitAnswer}>
            <label htmlFor="turn-answer">답변</label>
            <textarea
              id="turn-answer"
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              required
            />
            <button type="submit" disabled={busy || answer.trim() === ''}>
              답변
            </button>
          </form>
        </>
      ) : null}

      {current?.kind === 'interim_summary' ? (
        <>
          <p data-testid="interim">지금까지 드러난 것을 한 번 정리하고 갑니다.</p>
          <p className="meta">
            여기까지 정리된 것을 적어 두면 이후 질문이 그 위에서 이어집니다. 비워 두고
            넘어가도 됩니다.
          </p>
          <textarea
            aria-label="중간 정리"
            value={checkpointText}
            onChange={(e) => setCheckpointText(e.target.value)}
          />
          <button type="button" disabled={busy} onClick={() => void confirmCheckpoint()}>
            계속
          </button>
        </>
      ) : null}

      {current === null || current?.kind === 'complete' ? (
        committed ? (
          <p data-testid="committed">결정을 기록했습니다. 30일 뒤 회고를 안내합니다.</p>
        ) : (
          <form onSubmit={commit}>
            <h2>결정문</h2>
            <p className="meta">
              Ethos가 요약하지 않습니다. 무엇을 하기로 했는지 직접 적어 주세요.
            </p>
            <textarea
              id="statement"
              value={statement}
              onChange={(e) => setStatement(e.target.value)}
              placeholder="90일 제한 권한 위임 실험을 진행한다"
              required
            />
            <button type="submit" disabled={busy || statement.trim() === ''}>
              확정
            </button>
          </form>
        )
      ) : null}

      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
