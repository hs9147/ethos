import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 테스트는 실제 PostgreSQL에 붙는다. 만료·대사 배치처럼 전역을 훑는 동작이 있어
    // 파일 간 병렬 실행을 끄고, 실행 전에 데이터를 비운다.
    fileParallelism: false,
    globalSetup: ['./test/global-setup.ts'],
    testTimeout: 20000,
  },
});
