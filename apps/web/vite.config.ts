import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * 개발 서버는 API를 같은 출처로 프록시한다.
 * 세션 쿠키가 httpOnly + sameSite=lax라, 다른 출처로 부르면 붙지 않는다.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/v1': {
        target: process.env.API_URL ?? 'http://127.0.0.1:3000',
        changeOrigin: false,
      },
    },
  },
});
