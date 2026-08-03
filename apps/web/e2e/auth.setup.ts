/**
 * 시드 계정으로 한 번만 로그인해 세션을 저장한다.
 *
 * 로그인은 IP당 분당 10회로 제한된다(API 명세). 테스트마다 로그인하면 그 한도에
 * 걸려 **제품이 아니라 테스트 설계 때문에** 실패한다. 유료·회고 루프는 같은 계정을
 * 쓰므로 세션을 재사용한다.
 */
import { expect, test as setup } from '@playwright/test';

const SEEDED = process.env.E2E_EMAIL ?? 'guide@example.com';

setup('시드 계정 로그인', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('이메일').fill(SEEDED);
  await page.getByRole('button', { name: '로그인' }).click();
  await expect(page.getByTestId('balance')).toBeVisible();
  await page.context().storageState({ path: '.auth/seeded.json' });
});
