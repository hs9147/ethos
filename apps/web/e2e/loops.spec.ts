/**
 * 제품의 두 루프를 브라우저로 완주시킨다.
 *
 * 무료 루프: 로그인 → 오늘의 질문 → 답변·공유 → 피드
 * 유료 루프: 결정 생성 → 세션 시작(크레딧 차감) → 질문·답변 → 결정문 확정
 *
 * 확인하려는 것은 화면의 모양이 아니라 **흐름이 끊기지 않는가**, 그리고
 * 설계가 약속한 것이 화면에서도 지켜지는가다 — 공유 기본 꺼짐, 비용 사전 고지,
 * "왜 이 질문인가"의 상시 접근.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/** 운영에서는 스케줄러가 돌린다. 테스트는 기다리는 대신 직접 돌린다. */
function runBatch(job: string): void {
  execFileSync('pnpm', ['--filter', '@ethos/core-api', 'batch', job], {
    cwd: REPO_ROOT,
    stdio: 'pipe',
  });
}

/**
 * 무료 루프는 매번 새 계정으로 돈다.
 *
 * 한 질문에 답변은 한 번이므로(설계된 제약), 같은 계정으로 두 번 돌리면 두 번째부터
 * 반드시 실패한다. 테스트를 느슨하게 만드는 대신 계정을 새로 만든다 —
 * 개발용 신원 공급자는 처음 보는 이메일이면 계정을 만들어 준다.
 */
function freshEmail(): string {
  return `e2e-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
}

/** 시드 계정은 setup이 이미 로그인해 두었다. 화면이 뜨는 것만 확인한다. */
async function useSeeded(page: import('@playwright/test').Page) {
  await page.goto('/');
  await expect(page.getByTestId('balance')).toBeVisible();
}

async function login(page: import('@playwright/test').Page, email: string) {
  await page.goto('/');
  const code = page.getByLabel('이메일');
  await code.fill(email);
  await page.getByRole('button', { name: '로그인' }).click();
  await expect(page.getByTestId('balance')).toBeVisible();
}

test.describe('무료 루프 — 오늘의 질문', () => {
  // 세션 쿠키는 httpOnly라 자바스크립트로 지울 수 없다. 시드 세션을 아예 싣지 않는
  // 컨텍스트에서 돌려야 새 계정으로 로그인할 수 있다.
  test.use({ storageState: { cookies: [], origins: [] } });

  test('질문을 보고 답변을 남기면 피드에 뜬다', async ({ page }) => {
    await login(page, freshEmail());

    await expect(page.getByTestId('today-question')).not.toBeEmpty();

    // 공유는 기본이 꺼져 있어야 한다. 실수로 공개되는 것보다 비공개인 편이 낫다.
    const share = page.getByRole('checkbox');
    await expect(share).not.toBeChecked();

    // 본문에 타임스탬프를 넣지 않는다 — 13자리 숫자는 주민등록번호로 걸린다.
    // 재실행 가능성은 계정을 새로 만드는 것으로 확보한다.
    await page.getByLabel('답변').fill('미루는 일의 대가를 계산해 본 적이 없었다');
    await share.check();
    await page.getByRole('button', { name: '저장' }).click();

    await expect(page.getByTestId('answer-saved')).toBeVisible();
    await expect(page.getByTestId('feed')).toBeVisible();
  });

  test('민감정보가 있으면 게시가 보류되고 내용이 남는다', async ({ page }) => {
    await login(page, freshEmail());

    const body = page.getByLabel('답변');
    const text = '연락은 010-1234-5678로 주세요';
    await body.fill(text);
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: '저장' }).click();

    await expect(page.getByRole('alert')).toContainText('고쳐서 다시');
    // 쓴 내용을 지우지 않는다 — 지우면 처음부터 다시 써야 한다.
    await expect(body).toHaveValue(text);
  });
});

test.describe('유료 루프 — 결정', () => {
  test('세션을 시작하면 비용을 미리 알리고 크레딧이 빠진다', async ({ page }) => {
    await useSeeded(page);
    await page.getByRole('button', { name: '결정', exact: true }).click();

    const before = Number((await page.getByTestId('balance').innerText()).replace(/\D/g, ''));

    // 비용은 누르기 전에 보여야 한다.
    await expect(page.getByRole('button', { name: /크레딧 1 사용하고 시작/ })).toBeVisible();

    await page.getByLabel('무엇을 결정하려 하나요?').fill('동생에게 대표를 넘길지');
    await page.getByRole('button', { name: /크레딧 1 사용하고 시작/ }).click();

    await expect(page.getByTestId('current-question')).toBeVisible();
    await expect
      .poll(async () => Number((await page.getByTestId('balance').innerText()).replace(/\D/g, '')))
      .toBe(before - 1);
  });

  test('첫 질문은 안전 확인이고, 왜 물었는지 열어 볼 수 있다', async ({ page }) => {
    await useSeeded(page);
    await page.getByRole('button', { name: '결정', exact: true }).click();
    await page.getByLabel('무엇을 결정하려 하나요?').fill('가격을 올릴지');
    await page.getByRole('button', { name: /사용하고 시작/ }).click();

    await expect(page.getByTestId('current-question')).toBeVisible();

    // 질문 문장은 생성기가 바꿀 수 있다. 바뀌지 않는 것은 "왜 물었는가"이므로
    // 안전 확인이라는 사실은 설명에서 확인한다.
    await page.getByRole('button', { name: '왜 이 질문인가' }).click();
    await expect(page.getByTestId('reason')).toContainText('위험');

    // **안전 확인에는 화면 이름이 없다** — 모든 절차에 앞서는 관문이지 여덟 중
    // 하나가 아니다 (E-12). 이름을 붙이면 한 칸으로 보인다.
    await expect(page.getByTestId('stage-name')).toHaveCount(0);

    // 다음 질문(誠意)부터 이름이 붙고, **계약값은 화면에 나가지 않는다**(V-2).
    await page.getByLabel('답변').fill('급한 위험은 없습니다.');
    await page.getByRole('button', { name: '답변' }).click();
    await expect(page.getByTestId('stage-name')).toHaveText('단계 · 誠意');
    await expect(page.getByTestId('stage-name')).not.toContainText('framing');
  });

  test('대화를 마치면 결정문을 직접 쓰고 확정한다', async ({ page }) => {
    await useSeeded(page);
    await page.getByRole('button', { name: '결정', exact: true }).click();
    await page.getByLabel('무엇을 결정하려 하나요?').fill('적자 지점을 닫을지');
    await page.getByRole('button', { name: /사용하고 시작/ }).click();
    await expect(page.getByTestId('current-question')).toBeVisible();

    // 완주할 때까지 답한다. quick 모드는 질문이 많지 않다.
    for (let i = 0; i < 20; i += 1) {
      // 중간 요약에서는 답할 질문이 없다. 계속을 눌러 넘어간다.
      const carryOn = page.getByRole('button', { name: '계속' });
      if (await carryOn.isVisible().catch(() => false)) {
        await carryOn.click();
        await page.waitForTimeout(150);
        continue;
      }
      const question = page.getByTestId('current-question');
      if (!(await question.isVisible().catch(() => false))) break;
      await page.getByLabel('답변').fill('확인된 사실을 적습니다. 근거는 매출 자료입니다.');
      await page.getByRole('button', { name: '답변' }).click();
      await page.waitForTimeout(150);
    }

    const statement = page.getByPlaceholder('90일 제한 권한 위임 실험을 진행한다');
    await expect(statement).toBeVisible();
    await statement.fill('90일 동안 지표를 보고 다시 판단한다');
    await page.getByRole('button', { name: '확정' }).click();

    await expect(page.getByTestId('committed')).toBeVisible();
  });
});

/**
 * 회고 루프 — 리마인드 메일이 데려오는 곳.
 *
 * 이 화면이 없으면 리마인드를 받아도 갈 데가 없다. 무료 루프이면서 KPI(30일 내
 * 회고율)의 대상이므로, 닿지 않으면 지표 자체가 의미를 잃는다.
 */
test.describe('회고 루프', () => {
  // 이 테스트도 대화를 완주한다. 답변 제출은 사용자당 분당 10회이고 완주 한 번이 5회를
  // 쓰므로, 유료 루프와 계정을 나눠야 한 번의 실행이 한도에 딱 붙지 않는다.
  test.use({ storageState: '.auth/review.json' });

  test('확정한 결정이 목록에 뜨고 회고를 남길 수 있다', async ({ page }) => {
    await useSeeded(page);

    // 확정까지 마친 결정을 하나 만든다.
    await page.getByRole('button', { name: '결정', exact: true }).click();
    const title = '회고 확인용 결정';
    await page.getByLabel('무엇을 결정하려 하나요?').fill(title);
    await page.getByRole('button', { name: /사용하고 시작/ }).click();
    await expect(page.getByTestId('current-question')).toBeVisible();

    for (let i = 0; i < 20; i += 1) {
      const carryOn = page.getByRole('button', { name: '계속' });
      if (await carryOn.isVisible().catch(() => false)) {
        await carryOn.click();
        await page.waitForTimeout(150);
        continue;
      }
      if (!(await page.getByTestId('current-question').isVisible().catch(() => false))) break;
      await page.getByLabel('답변').fill('확인된 사실을 적습니다.');
      await page.getByRole('button', { name: '답변' }).click();
      await page.waitForTimeout(150);
    }

    const statement = '분기마다 지표를 보고 다시 판단한다';
    await page.getByPlaceholder('90일 제한 권한 위임 실험을 진행한다').fill(statement);
    await page.getByRole('button', { name: '확정' }).click();
    await expect(page.getByTestId('committed')).toBeVisible();

    // 목록에서 찾아 연다.
    await page.getByRole('button', { name: '내 결정' }).click();
    await page.getByRole('button', { name: title }).first().click();

    // 회고 화면에는 그때의 결정문이 함께 있어야 한다.
    await expect(page.getByTestId('statement')).toContainText(statement);

    await page.getByLabel('잘된 점').fill('범위를 좁혀서 판단한 것');
    await page.getByLabel('예상과 달랐던 점').fill('반응 속도');
    await page.getByRole('button', { name: '회고 저장' }).click();

    await expect(page.getByTestId('reviews')).toContainText('범위를 좁혀서 판단한 것');
  });
});

/**
 * 기억 루프 — 승인해야 쓰인다.
 *
 * 개인정보 안내문이 약속한 것을 화면에서 확인한다 (docs/manual/privacy.md "기억"):
 * 후보는 승인 전까지 쓰이지 않고, 범위는 승인할 때 고르며, 문장을 고치고 지울 수 있다.
 *
 * 문장에 숫자를 넣지 않는다 — 13자리 숫자는 주민등록번호 패턴에 걸린다. 재실행
 * 가능성은 문장 끝의 짧은 무작위 꼬리로 확보하고, 만든 기억은 테스트가 지운다.
 */
test.describe('기억 루프', () => {
  test('적어 둔 원칙을 승인·수정·삭제할 수 있다', async ({ page }) => {
    await useSeeded(page);
    await page.getByRole('button', { name: '기억' }).click();

    const tail = Math.random().toString(36).slice(2, 8).replace(/\d/g, 'x');
    const principle = `가족 관계를 보존하되 역할 책임은 분명히 한다 ${tail}`;

    await page.getByLabel('기억해 둘 원칙').fill(principle);
    await page.getByRole('button', { name: '후보로 적어 두기' }).click();

    // 후보 단계에서는 "저장된 기억"이 아니라 "승인 대기"에 있어야 한다.
    await expect(page.getByTestId('candidates')).toContainText(principle);
    // 승인된 기억이 하나도 없으면 목록 자체가 없다. 존재를 전제하지 않는 단언을 쓴다.
    await expect(page.getByTestId('memories').getByText(principle)).toHaveCount(0);

    // 범위는 승인할 때 고른다.
    await page.getByLabel(`적용 범위 — ${principle}`).selectOption('family_business');
    await page
      .getByTestId('candidates')
      .locator('li', { hasText: principle })
      .getByRole('button', { name: '승인' })
      .click();

    const saved = page.getByTestId('memories').locator('li', { hasText: principle });
    await expect(saved).toContainText('가족기업 결정에서만');
    await expect(saved).toContainText('질문에 0번 쓰임');

    // 고치기.
    await saved.getByRole('button', { name: '고치기' }).click();
    const fixed = `${principle} (고침)`;
    await page.getByLabel(`문장 고치기 — ${principle}`).fill(fixed);
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page.getByTestId('memories')).toContainText(fixed);

    // 지우기는 두 번 눌러야 한다.
    const edited = page.getByTestId('memories').locator('li', { hasText: fixed });
    await edited.getByRole('button', { name: '지우기' }).click();
    await edited.getByRole('button', { name: '정말 지우기' }).click();
    await expect(page.getByTestId('memories').getByText(fixed)).toHaveCount(0);
  });
});

/**
 * 내 데이터 — 동의·내보내기·계정 삭제.
 *
 * 계정을 실제로 지우므로 **매번 새 계정**으로 돈다. 시드 계정으로 돌리면 뒤이은
 * 실행이 로그인부터 막힌다.
 */
test.describe('내 데이터', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('동의를 바꾸고, 내보내기를 받고, 계정을 지운다', async ({ page }) => {
    await login(page, freshEmail());
    await page.getByRole('button', { name: '내 데이터' }).click();

    // 서비스 제공 동의는 끌 수 없다는 것이 화면에서 드러나야 한다 — 끄는 시늉을 하게
    // 해 놓고 서버가 거절하는 것보다 낫다.
    const service = page.getByRole('checkbox', { name: '서비스 제공' });
    await expect(service).toBeChecked();
    await expect(service).toBeDisabled();

    // 장기 기억은 거부해도 핵심 기능을 쓴다. 기본은 꺼져 있다.
    // check()가 아니라 click()인 이유: 이 체크박스는 서버 응답을 받아야 켜진다.
    // check()는 누른 직후의 상태를 보고 실패시키므로 왕복을 기다려 주지 않는다.
    const longTerm = page.getByRole('checkbox', { name: '장기 기억' });
    await expect(longTerm).not.toBeChecked();
    await longTerm.click();
    await expect(longTerm).toBeChecked();

    // 내보내기는 비동기다. 요청 직후에는 준비 중이어야 한다.
    await page.getByRole('button', { name: '내보내기 요청' }).click();
    await expect(page.getByTestId('export-status')).toContainText('준비 중');

    runBatch('process-exports');
    await page.getByRole('button', { name: '상태 확인' }).click();
    await expect(page.getByTestId('export-status')).toContainText('준비되었습니다');

    // 화면에 펼치는 것이 아니라 파일로 받아야 한다.
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '내려받기' }).click();
    expect((await download).suggestedFilename()).toContain('ethos-export');

    // 삭제는 두 단계다. 한 번에 지워지면 안 된다.
    await page.getByRole('button', { name: '계정 삭제' }).click();
    await expect(page.getByTestId('deletion-accepted')).toHaveCount(0);
    await page.getByRole('button', { name: '정말 계정을 삭제' }).click();

    // 유예를 "30일 뒤"라고만 하면 언제인지 세어 봐야 한다. 날짜로 못박아야 한다.
    await expect(page.getByTestId('deletion-accepted')).toContainText(
      /실제 파기는 \d{4}-\d{2}-\d{2}에/,
    );
  });
});

/**
 * 운영자 화면.
 *
 * 확인하려는 것은 목록이 뜨는가가 아니라 **점검표의 기준값을 화면이 기억하는가**다
 * (docs/runbook/oncall-checklist.md). 숫자만 보여 주고 판단을 사람에게 떠넘기면
 * 온콜은 점검표를 다시 펼쳐야 하고, 그러면 화면이 있으나 마나다.
 */
test.describe('운영자 화면', () => {
  test('일반 계정에는 운영 탭이 없다', async ({ page }) => {
    await useSeeded(page);
    await expect(page.getByRole('button', { name: '내 데이터' })).toBeVisible();
    await expect(page.getByRole('button', { name: '운영' })).toHaveCount(0);
  });

  test.describe('운영자 계정', () => {
    test.use({ storageState: '.auth/ops.json' });

    test('질문 큐의 기준값을 알려 주고, 빈 날을 채우고 되돌릴 수 있다', async ({ page }) => {
      await useSeeded(page);
      await page.getByRole('button', { name: '운영' }).click();

      // 시드는 오늘부터 3일치를 발행한다 — 점검표 기준(7일) 미만이므로 화면이
      // "오늘 채웁니다"라고 말해야 한다. 숫자만 보여 주면 안 된다.
      await expect(page.getByTestId('queue-status')).toContainText('오늘 채웁니다');

      // 빈 날은 예약 폼에 미리 들어가 있어야 한다. 손으로 옮겨 적다 틀리면
      // 채웠다고 생각한 날이 그대로 빈다.
      const date = page.getByLabel('발행일');
      const gap = await date.inputValue();
      expect(gap).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      const text = `오늘 미룬 결정은 무엇인가요 ${Math.random().toString(36).slice(2, 7).replace(/\d/g, 'x')}`;
      await page.getByLabel('질문', { exact: true }).fill(text);
      await page.getByRole('button', { name: '예약' }).click();

      const scheduled = page.getByTestId('question-queue').locator('li', { hasText: text });
      await expect(scheduled).toContainText(gap);

      // 답변이 없는 질문은 되돌릴 수 있어야 한다.
      await scheduled.getByRole('button', { name: '취소' }).click();
      await expect(page.getByTestId('question-queue').getByText(text)).toHaveCount(0);
    });

    test('신고 큐와 품질 지표가 함께 보인다', async ({ page }) => {
      await useSeeded(page);
      await page.getByRole('button', { name: '운영' }).click();

      await expect(page.getByTestId('quality')).toContainText('유용성 평균');
      // 신고가 없으면 없다고 말한다. 빈 목록을 두면 못 불러온 것과 구분되지 않는다.
      const empty = page.getByTestId('reports-empty');
      const list = page.getByTestId('reports');
      expect((await empty.count()) + (await list.count())).toBe(1);
    });
  });
});

/**
 * ANS 공인 인터뷰 — ethos는 묻고, 판단은 주관자가 한다.
 *
 * 확인하는 것은 기능이 아니라 **경계**다. 화면에 합격·불합격이 없어야 하고,
 * ethos 자신은 인터뷰 대상이 될 수 없어야 하며, 물은 것만 기록에 남아야 한다.
 */
test.describe('ANS 공인 인터뷰', () => {
  test.use({ storageState: '.auth/ops.json' });

  test('물은 것만 기록되고, 판정은 어디에도 없다', async ({ page }) => {
    await useSeeded(page);
    await page.getByRole('button', { name: '운영' }).click();

    // 자기 인터뷰는 시작 자체가 막혀야 한다.
    await page.getByLabel('ANS 이름').fill('ethos.decision.v1');
    await page.getByRole('button', { name: '인터뷰 시작' }).click();
    await expect(page.getByRole('alert')).toContainText('자기 자신을 인터뷰하지 않습니다');

    const agent = `agent-${Math.random().toString(36).slice(2, 8).replace(/\d/g, 'x')}.v1`;
    await page.getByLabel('ANS 이름').fill(agent);
    await page.getByRole('button', { name: '인터뷰 시작' }).click();

    // 시작 직후에는 범위가 비어 있다.
    await expect(page.getByTestId('interview-empty')).toBeVisible();

    await page.getByLabel('인터뷰 질문').fill('자문으로 분류한 skill이 상태를 바꾸는가?');
    await page.getByLabel('인터뷰 답').fill('바꾸지 않는다. 읽기 전용이다.');
    await page.getByRole('button', { name: '기록' }).click();

    const record = page.getByTestId('interview-record');
    await expect(record).toContainText('바꾸지 않는다');
    // 물은 것은 하나뿐이므로 나머지 넷은 범위에 없어야 한다.
    await expect(record.locator('li')).toHaveCount(1);

    // 화면 어디에도 판정이 없다 — 이 배치의 요점이다.
    await expect(page.getByRole('button', { name: '합격' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '불합격' })).toHaveCount(0);

    // 잘못 적은 것은 범위에서 뺄 수 있다.
    await page.getByRole('button', { name: '범위에서 빼기' }).click();
    await expect(page.getByTestId('interview-empty')).toBeVisible();

    await page.getByRole('button', { name: '인터뷰 종료' }).click();
    await expect(page.getByTestId('interview-closed')).toBeVisible();
  });
});
