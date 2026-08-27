/**
 * 정보 구조 (M2-01).
 *
 * 화면은 제품의 두 루프를 그대로 나눈다 — **오늘의 질문(무료)**과 **결정(유료)**.
 * 섞지 않는 것이 설계다: 커뮤니티 답변과 결정 대화는 저장소부터 분리되어 있고
 * (ADR-0003), 화면에서도 서로의 내용이 넘어가지 않는다.
 *
 * 꾸미기보다 흐름을 확인하는 것이 목적이라 스타일은 최소한이다. 사용성 테스트에서
 * 확인할 것은 "여기서 무엇을 해야 하는지 알겠는가"이지 "예쁜가"가 아니다.
 */
import { useEffect, useState } from 'react';
import { api, ApiError } from './api.js';
import { Login } from './Login.js';
import { Today } from './Today.js';
import { Decide } from './Decide.js';
import { Review } from './Review.js';
import { Memory } from './Memory.js';
import { MyData } from './MyData.js';
import { Operator } from './Operator.js';

type Tab = 'today' | 'decide' | 'review' | 'memory' | 'data' | 'ops';

export function App() {
  const [userId, setUserId] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  /**
   * **부분만 보인다.** `?tab=today`면 그 탭만 남기고 머리말·메뉴를 접는다 —
   * society 방이 이 화면을 조각으로 들일 때 쓴다(카드 규격 §3.1 `embed`).
   *
   * **화면을 따로 만들지 않는다.** 두 벌이면 한쪽을 고칠 때 다른 쪽이 조용히
   * 낡는다. 여기가 바뀌면 방에 보이는 것도 그대로 바뀐다.
   */
  const embedded = new URLSearchParams(location.search).get('tab');
  const [tab, setTab] = useState<Tab>((embedded as Tab | null) ?? 'today');
  const [balance, setBalance] = useState<number | null>(null);
  const [operator, setOperator] = useState(false);

  useEffect(() => {
    api
      .me()
      .then((me) => setUserId(me.user_id))
      .catch(() => setUserId(null))
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    if (!userId) {
      setBalance(null);
      return;
    }
    api.wallet().then((w) => setBalance(w.balance)).catch(() => setBalance(null));
  }, [userId, tab]);

  // 운영자인지 묻는 엔드포인트는 없다. 권한이 없으면 404가 오도록 설계했기 때문이다
  // (운영 화면의 존재 자체를 노출하지 않는다). 그래서 플래그를 묻는 대신 불러 본다.
  useEffect(() => {
    if (!userId) {
      setOperator(false);
      return;
    }
    api
      .adminQuestionQueue(1)
      .then(() => setOperator(true))
      .catch(() => setOperator(false));
  }, [userId]);

  if (checking) return <main aria-busy="true">확인 중…</main>;

  return (
    <main>
      <header>
        <h1>Ethos</h1>
        {userId ? (
          <p>
            <span data-testid="balance">크레딧 {balance ?? '—'}</span>{' '}
            <button
              onClick={() => {
                void api.logout().then(() => setUserId(null));
              }}
            >
              로그아웃
            </button>
          </p>
        ) : null}
      </header>

      {!userId ? (
        <Login onLogin={setUserId} />
      ) : (
        <>
          {/* 방에 이미 메뉴가 있다 — 여기 또 두면 같은 일을 하는 곳이 둘이 되어
              어느 쪽이 지금 자리인지 흐려진다 */}
          <nav hidden={Boolean(embedded)}>
            <button aria-current={tab === 'today'} onClick={() => setTab('today')}>
              오늘의 질문
            </button>
            <button aria-current={tab === 'decide'} onClick={() => setTab('decide')}>
              결정
            </button>
            <button aria-current={tab === 'review'} onClick={() => setTab('review')}>
              내 결정
            </button>
            <button aria-current={tab === 'memory'} onClick={() => setTab('memory')}>
              기억
            </button>
            <button aria-current={tab === 'data'} onClick={() => setTab('data')}>
              내 데이터
            </button>
            {operator ? (
              <button aria-current={tab === 'ops'} onClick={() => setTab('ops')}>
                운영
              </button>
            ) : null}
          </nav>
          {tab === 'today' ? <Today /> : null}
          {tab === 'decide' ? <Decide onBalanceChange={setBalance} /> : null}
          {tab === 'review' ? <Review /> : null}
          {tab === 'memory' ? <Memory /> : null}
          {/* 삭제하면 서버가 세션을 끊는다. 화면도 로그인 전으로 돌아가야 한다. */}
          {tab === 'data' ? <MyData onDeleted={() => setUserId(null)} /> : null}
          {tab === 'ops' && operator ? <Operator /> : null}
        </>
      )}

      <footer>
        <p>
          질문 문장은 지금 목업 어댑터에서 나옵니다. 로그인은 개발용 공급자입니다.
        </p>
      </footer>
    </main>
  );
}

/** 서버 오류를 화면 문구로. 코드별로 사용자가 할 일이 다르다. */
export function messageFor(error: unknown): string {
  if (!(error instanceof ApiError)) return '문제가 생겼습니다. 잠시 후 다시 시도해 주세요.';
  return error.message;
}
