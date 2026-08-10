/**
 * 운영자 화면 — 온콜 점검표의 매일 항목 중 사람이 눈으로 보는 것들.
 *
 * 이 화면의 목적은 curl을 대신하는 것이 아니라 **점검표의 기준값을 화면이 기억하게
 * 하는 것**이다 (docs/runbook/oncall-checklist.md "매일"). 온콜을 처음 맡은 사람이
 * `depth`가 7 미만이면 오늘 채워야 한다는 것, 신고는 24시간 안에 처리해야 하고
 * `pii`·`self_harm`이 먼저라는 것을 외우고 있을 이유가 없다. 숫자만 보여 주고 판단을
 * 사람에게 떠넘기면 점검표를 다시 펼쳐야 하고, 그러면 화면이 있으나 마나다.
 *
 * 원문 열람(`POST /v1/admin/messages/:id/unlock`)은 **일부러 넣지 않았다.** 사유를
 * 적어야 열리고 그 기록이 먼저 남는 작업인데, 목록 옆의 버튼으로 만들면 열람이
 * 일상적인 동작이 된다. 점검표대로 필요할 때만 API로 부른다.
 */
import { useEffect, useState } from 'react';
import { api, type QualityMetrics, type QuestionQueue, type Report } from './api.js';
import { messageFor } from './App.js';
import { AnsInterview } from './AnsInterview.js';

/** 점검표: depth가 이 값 미만이면 그날 채운다. 실패로 알게 되는 시점은 이미 늦다. */
const QUEUE_WARN_DEPTH = 7;
/** 점검표: 신고 처리 목표. 넘으면 정당한 답변이 조용히 내려가 있는 시간이 길어진다. */
const REPORT_SLA_HOURS = 24;
/** 점검표: 이 사유들을 먼저 처리한다. */
const URGENT_REASONS = ['pii', 'self_harm'];

const REASON_LABELS: Record<string, string> = {
  pii: '개인정보',
  self_harm: '자해·자살',
  spam: '스팸',
  abuse: '욕설·비방',
  other: '기타',
};

const hoursSince = (iso: string) => (Date.now() - new Date(iso).getTime()) / 3_600_000;

export function Operator() {
  const [queue, setQueue] = useState<QuestionQueue | null>(null);
  const [reports, setReports] = useState<Report[]>([]);
  const [quality, setQuality] = useState<QualityMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [question, setQuestion] = useState('');
  const [questionType, setQuestionType] = useState('identity');
  const [publishDate, setPublishDate] = useState('');

  function load() {
    setError(null);
    api.adminQuestionQueue().then(setQueue).catch((err) => setError(messageFor(err)));
    api.adminReports().then((r) => setReports(r.reports)).catch((err) => setError(messageFor(err)));
    api.adminQuality().then(setQuality).catch((err) => setError(messageFor(err)));
  }

  useEffect(load, []);

  // 빈 날을 예약 폼의 기본값으로 넣는다. 날짜를 손으로 옮겨 적다 틀리면
  // 채웠다고 생각한 날이 그대로 빈다.
  useEffect(() => {
    if (queue?.first_gap && publishDate === '') setPublishDate(queue.first_gap);
  }, [queue, publishDate]);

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

  async function schedule(event: React.FormEvent) {
    event.preventDefault();
    await run(async () => {
      await api.adminScheduleQuestion({
        question: question.trim(),
        question_type: questionType,
        publish_date: publishDate,
      });
      setQuestion('');
    });
  }

  /** 급한 사유 먼저, 그 다음 오래된 순. 점검표의 우선순위를 화면이 지킨다. */
  const sorted = [...reports].sort((a, b) => {
    const urgency = Number(URGENT_REASONS.includes(b.reason)) - Number(URGENT_REASONS.includes(a.reason));
    return urgency !== 0 ? urgency : a.created_at.localeCompare(b.created_at);
  });
  const overdue = sorted.filter((r) => hoursSince(r.created_at) > REPORT_SLA_HOURS).length;

  return (
    <section>
      <h2>운영</h2>
      <p className="meta">
        <button onClick={load} disabled={busy}>
          새로 고침
        </button>
      </p>
      {error ? <p role="alert">{error}</p> : null}

      <h2>오늘의 질문 큐</h2>
      {queue ? (
        <>
          <p data-testid="queue-status">
            {queue.depth === 0 ? (
              <strong>
                연속 {queue.depth}일 — 오늘 질문이 없습니다. 무료 기능 전체가 멈춰 있습니다.
              </strong>
            ) : queue.depth < QUEUE_WARN_DEPTH ? (
              <strong>
                연속 {queue.depth}일 — {QUEUE_WARN_DEPTH}일 미만입니다. 오늘 채웁니다.
              </strong>
            ) : (
              `연속 ${queue.depth}일 — 여유 있습니다.`
            )}
          </p>
          <p className="meta">
            연속으로 채워진 날 수입니다. 총 개수가 아닙니다 — 중간에 하루가 비면 뒤가
            아무리 차 있어도 그날은 멈춥니다.
            {queue.first_gap ? ` 처음 비어 있는 날은 ${queue.first_gap}입니다.` : ''}
          </p>

          <form onSubmit={schedule}>
            <label htmlFor="q-text">질문</label>
            <input
              id="q-text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              required
            />
            <label htmlFor="q-type">유형</label>
            <input
              id="q-type"
              value={questionType}
              onChange={(e) => setQuestionType(e.target.value)}
              required
            />
            <label htmlFor="q-date">발행일</label>
            <input
              id="q-date"
              type="date"
              value={publishDate}
              onChange={(e) => setPublishDate(e.target.value)}
              required
            />
            <button type="submit" disabled={busy || question.trim() === ''}>
              예약
            </button>
          </form>

          <ul data-testid="question-queue">
            {queue.questions.map((q) => (
              <li key={q.id}>
                <p>
                  {q.publish_date} — {q.question}
                </p>
                <p className="meta">
                  {q.question_type} · 답변 {q.answer_count}건
                  {q.answer_count === 0 ? (
                    <>
                      {' '}
                      <button
                        disabled={busy}
                        onClick={() => void run(() => api.adminCancelQuestion(q.id))}
                      >
                        취소
                      </button>
                    </>
                  ) : null}
                </p>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="meta">불러오는 중…</p>
      )}

      <h2>신고 큐</h2>
      <p className="meta">
        목표는 {REPORT_SLA_HOURS}시간 내 처리입니다. 신고된 답변은 그동안 피드에서 내려가
        있으므로, 방치하면 정당한 답변이 조용히 사라진 상태로 남습니다.
        {overdue > 0 ? ` 지금 ${overdue}건이 목표를 넘겼습니다.` : ''}
      </p>
      {sorted.length === 0 ? (
        <p className="meta" data-testid="reports-empty">
          처리할 신고가 없습니다.
        </p>
      ) : (
        <ul data-testid="reports">
          {sorted.map((report) => (
            <li key={report.report_id}>
              <p className="meta">
                {URGENT_REASONS.includes(report.reason) ? <strong>먼저 처리 · </strong> : null}
                {REASON_LABELS[report.reason] ?? report.reason} · {Math.floor(
                  hoursSince(report.created_at),
                )}
                시간 경과
                {hoursSince(report.created_at) > REPORT_SLA_HOURS ? (
                  <strong> · 목표 초과</strong>
                ) : null}
                {report.detail ? ` · ${report.detail}` : ''}
              </p>
              <p className="question">{report.body}</p>
              <p>
                {(['hide', 'remove', 'restore', 'dismiss'] as const).map((action) => (
                  <span key={action}>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          api.adminModerate(report.answer_id, {
                            action,
                            report_id: report.report_id,
                          }),
                        )
                      }
                    >
                      {{ hide: '숨김', remove: '삭제', restore: '복구', dismiss: '기각' }[action]}
                    </button>{' '}
                  </span>
                ))}
              </p>
            </li>
          ))}
        </ul>
      )}

      <AnsInterview />

      <h2>질문 품질 (30일)</h2>
      {quality ? (
        <ul data-testid="quality">
          <li>
            질문 {quality.questions_asked}개 · 답변 {quality.answered} · 건너뜀 {quality.skipped}
          </li>
          <li>
            폴백 {(quality.fallback_rate * 100).toFixed(1)}% · 중복{' '}
            {(quality.duplicate_rate * 100).toFixed(1)}%
          </li>
          <li>
            유용성 평균{' '}
            {quality.usefulness_avg === null ? '평가 없음' : quality.usefulness_avg.toFixed(2)}
          </li>
          {quality.safety_events.map((event) => (
            <li key={event.risk_level}>
              안전 이벤트 {event.risk_level} {event.count}건
              {event.risk_level === 'halt_and_refer' ? (
                <strong> — 하한선이 0입니다. 그날 안에 내용을 확인합니다.</strong>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="meta">불러오는 중…</p>
      )}
    </section>
  );
}
