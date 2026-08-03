/**
 * 결정 목록과 회고.
 *
 * 회고 리마인드 메일이 데려오는 곳이다. 그래서 목록에서 **무엇을 회고해야 하는지**가
 * 먼저 보여야 한다.
 *
 * 회고 화면의 핵심은 하나다 — **확정 시점의 결정문을 함께 보여 준다.** 회고는
 * "잘됐나"가 아니라 "그때 알 수 있던 것에 비추어 충분히 따져 봤나"를 묻는 것이므로,
 * 그때의 기록이 눈앞에 없으면 지금의 결과로 과거를 재단하게 된다.
 */
import { useEffect, useState } from 'react';
import { api, type DecisionDetail, type DecisionSummary } from './api.js';
import { messageFor } from './App.js';

export function Review() {
  const [cases, setCases] = useState<DecisionSummary[]>([]);
  const [selected, setSelected] = useState<DecisionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wentWell, setWentWell] = useState('');
  const [differed, setDiffered] = useState('');
  const [nextCheck, setNextCheck] = useState('');

  function load() {
    api
      .cases()
      .then((r) => setCases(r.cases))
      .catch((err) => setError(messageFor(err)));
  }

  useEffect(load, []);

  async function open(caseId: string) {
    setError(null);
    try {
      setSelected(await api.caseDetail(caseId));
    } catch (err) {
      setError(messageFor(err));
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      await api.review(selected.id, {
        went_well: wentWell.trim(),
        differed: differed.trim(),
        next_check: nextCheck.trim(),
      });
      setWentWell('');
      setDiffered('');
      setNextCheck('');
      await open(selected.id);
      load();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  if (selected) {
    return (
      <section>
        <p>
          <button onClick={() => setSelected(null)}>← 목록</button>
        </p>
        <h2>{selected.title}</h2>

        {selected.statement ? (
          <>
            <p className="meta">확정한 결정</p>
            <p className="question" data-testid="statement">
              {selected.statement}
            </p>
          </>
        ) : (
          <p className="meta">아직 확정되지 않은 결정입니다.</p>
        )}

        {selected.reviews.length > 0 ? (
          <>
            <h2>지난 회고</h2>
            <ul data-testid="reviews">
              {selected.reviews.map((review) => (
                <li key={review.id}>
                  <p className="meta">{review.reviewed_at.slice(0, 10)}</p>
                  {review.went_well ? <p>잘된 점 — {review.went_well}</p> : null}
                  {review.differed ? <p>예상과 달랐던 점 — {review.differed}</p> : null}
                  {review.next_check ? <p>다음에 확인할 것 — {review.next_check}</p> : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}

        {selected.statement ? (
          <form onSubmit={submit}>
            <h2>회고</h2>
            <p className="meta">
              크레딧을 쓰지 않습니다. 결과가 아니라 그때의 판단을 돌아봅니다.
            </p>
            <label htmlFor="went-well">잘된 점</label>
            <textarea id="went-well" value={wentWell} onChange={(e) => setWentWell(e.target.value)} />
            <label htmlFor="differed">예상과 달랐던 점</label>
            <textarea id="differed" value={differed} onChange={(e) => setDiffered(e.target.value)} />
            <label htmlFor="next-check">다음에 확인할 것</label>
            <textarea
              id="next-check"
              value={nextCheck}
              onChange={(e) => setNextCheck(e.target.value)}
            />
            <button type="submit" disabled={busy || wentWell.trim() === ''}>
              회고 저장
            </button>
          </form>
        ) : null}

        {error ? <p role="alert">{error}</p> : null}
      </section>
    );
  }

  return (
    <section>
      <h2>내 결정</h2>
      {error ? <p role="alert">{error}</p> : null}
      {cases.length === 0 ? (
        <p className="meta">아직 만든 결정이 없습니다.</p>
      ) : (
        <ul data-testid="cases">
          {cases.map((decision) => (
            <li key={decision.id}>
              <p>
                <button onClick={() => void open(decision.id)}>{decision.title}</button>
              </p>
              <p className="meta">
                {decision.review_due ? (
                  <strong data-testid="review-due">회고할 때가 되었습니다</strong>
                ) : decision.review_date ? (
                  `회고일 ${decision.review_date}`
                ) : (
                  '확정 전'
                )}
                {decision.review_count > 0 ? ` · 회고 ${decision.review_count}회` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
