/**
 * E2E는 **실제 브라우저로 실제 API에 붙는다.**
 *
 * 화면 단위 테스트로 렌더링만 확인하면 "붙였다고 주장하는지"만 보게 된다. 여기서
 * 확인하려는 것은 제품의 두 루프가 실제로 끝까지 도는가이므로, API와 DB가 함께 떠 있어야 한다.
 *
 * 전제: 마이그레이션이 끝난 DB 위에 core-api가 3000번 포트에 떠 있다.
 * 시드(오늘의 질문·크레딧)는 setup 프로젝트가 넣는다.
 *
 *   pnpm --filter @ethos/core-api start
 */
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  // 같은 계정과 같은 "오늘의 질문"을 공유하므로 순서대로 돈다.
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:5173',
    ...devices['Desktop Chrome'],
    // 환경에 미리 설치된 브라우저를 쓴다. 내려받지 않는다.
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
  },
  // 로그인은 IP당 분당 10회다. 시드 계정 세션을 한 번 만들어 재사용한다.
  // 기본 storageState는 `guide@example.com`이고, 회고 루프만 자기 계정으로 갈아탄다.
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    {
      name: 'e2e',
      testMatch: /loops\.spec\.ts/,
      dependencies: ['setup'],
      use: { storageState: '.auth/seeded.json' },
    },
  ],
  webServer: {
    command: 'pnpm dev',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
