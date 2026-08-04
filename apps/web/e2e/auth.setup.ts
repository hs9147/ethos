/**
 * 시드 계정을 준비하고 세션을 저장한다.
 *
 * **계정을 나누는 이유는 속도 제한이다.** 답변 제출은 사용자당 분당 10회이고(API 명세),
 * 대화를 끝까지 도는 테스트 하나가 quick 모드 5단계 = 답변 5회를 쓴다. 한 계정으로
 * 두 개를 돌리면 정확히 10회 — 여유가 0이라 **제품이 아니라 테스트 설계 때문에**
 * 실패한다. 대화를 완주하는 테스트마다 계정을 따로 준다.
 *
 * 로그인도 IP당 분당 10회다. 그래서 로그인은 여기서 계정당 한 번만 하고 세션을 재사용한다.
 *
 * 시드를 여기서 돌리는 이유: E2E는 세션을 시작하며 **크레딧을 쓴다.** 손으로 넣는 것을
 * 잊으면 잔액이 바닥나고, 그 실패는 제품 결함처럼 보인다.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test as setup } from '@playwright/test';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

const ACCOUNTS = [
  /** 대화를 완주하지 않는 테스트들이 공유한다. */
  { email: process.env.E2E_EMAIL ?? 'guide@example.com', state: '.auth/seeded.json' },
  /** 회고 루프 전용. 대화를 완주하므로 답변 예산을 혼자 쓴다. */
  { email: 'e2e-review@example.com', state: '.auth/review.json' },
  /** 운영자. 첫 운영자를 만들 다른 방법이 없어 시드가 권한까지 넣는다. */
  { email: 'e2e-ops@example.com', state: '.auth/ops.json', operator: true },
];

for (const account of ACCOUNTS) {
  setup(`시드 계정 준비 — ${account.email}`, async ({ page }) => {
    // 계정을 만들고 크레딧을 채운다. 이미 있으면 잔액만 올라간다.
    const args = ['--filter', '@ethos/core-api', 'seed', account.email];
    if (account.operator) args.push('--operator=admin');
    execFileSync('pnpm', args, { cwd: REPO_ROOT, stdio: 'pipe' });

    await page.goto('/');
    await page.getByLabel('이메일').fill(account.email);
    await page.getByRole('button', { name: '로그인' }).click();
    await expect(page.getByTestId('balance')).toBeVisible();
    await page.context().storageState({ path: account.state });
  });
}
