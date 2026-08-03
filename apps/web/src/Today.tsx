/**
 * 오늘의 질문 (무료 루프).
 *
 * 흐름: 질문 → 답변 작성(공유 선택) → 피드.
 *
 * 두 가지가 화면 설계의 핵심이다.
 *
 * **공유는 기본이 꺼져 있다.** 체크해야 다른 사람에게 보인다 — 실수로 공개되는 것보다
 * 실수로 비공개인 편이 낫다.
 *
 * **민감정보가 걸리면 막지 않고 되돌려 보낸다.** 서버가 `PII_DETECTED`와 위치를 주므로,
 * 쓴 내용을 그대로 둔 채 어디를 고치면 되는지 알린다. 지우고 다시 쓰게 하지 않는다.
 */
import { useEffect, useState } from 'react';
import { api, ApiError, type DailyQuestion, type FeedAnswer } from './api.js';
import { messageFor } from './App.js';

export function Today() {
  const [question, setQuestion] = useState<DailyQuestion | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [share, setShare] = useState(false);
  const [written, setWritten] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sort, setSort] = useState<'top' | 'recent'>('top');
  const [feed, setFeed] = useState<FeedAnswer[]>([]);

  useEffect(() => {
    api
      .today()
      .then((r) => setQuestion(r.question))
      .catch((err) => setLoadError(messageFor(err)));
  }, []);

  useEffect(() => {
    if (!question) return;
    api.feed(question.id, sort).then((r) => setFeed(r.answers)).catch(() => setFeed([]));
  }, [question, sort, written]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!question) return;
    setBusy(true);
    setError(null);
    try {
      await api.writeAnswer({ question_id: question.id, body: body.trim(), share });
      setWritten(true);
      setBody('');
    } catch (err) {
      // 민감정보는 실패가 아니라 "고쳐서 다시"다. 쓴 내용을 지우지 않는다.
      setError(
        err instanceof ApiError && err.code === 'PII_DETECTED'
          ? `${err.message} 고쳐서 다시 올려 주세요.`
          : messageFor(err),
      );
    } finally {
      setBusy(false);
    }
  }

  async function vote(answerId: string) {
    try {
      const { vote_count } = await api.vote(answerId);
      setFeed((current) =>
        current.map((a) => (a.id === answerId ? { ...a, vote_count } : a)),
      );
    } catch (err) {
      setError(messageFor(err));
    }
  }

  if (loadError) return <section><p role="alert">{loadError}</p></section>;
  if (!question) return <section><p>불러오는 중…</p></section>;

  return (
    <section>
      <h2>오늘의 질문</h2>
      <p className="question" data-testid="today-question">
        {question.question}
      </p>

      {written ? (
        <p data-testid="answer-saved">답변을 저장했습니다.</p>
      ) : (
        <form onSubmit={submit}>
          <label htmlFor="answer">답변</label>
          <textarea
            id="answer"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="1~3분이면 충분합니다"
            required
          />
          <label>
            <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} />{' '}
            다른 사람에게 공유 (익명)
          </label>
          <button type="submit" disabled={busy || body.trim() === ''}>
            저장
          </button>
        </form>
      )}
      {error ? <p role="alert">{error}</p> : null}

      <h2>공유된 답변</h2>
      <nav>
        <button aria-current={sort === 'top'} onClick={() => setSort('top')}>
          추천 순
        </button>
        <button aria-current={sort === 'recent'} onClick={() => setSort('recent')}>
          최신 순
        </button>
      </nav>
      {feed.length === 0 ? (
        <p className="meta">아직 공유된 답변이 없습니다.</p>
      ) : (
        <ul data-testid="feed">
          {feed.map((answer) => (
            <li key={answer.id}>
              <p>{answer.body}</p>
              <p className="meta">
                {answer.display_name} · 추천 {answer.vote_count}{' '}
                <button onClick={() => void vote(answer.id)}>추천</button>
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
