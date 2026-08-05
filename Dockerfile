# core-api 배포 이미지.
#
# 개발용 compose(리포지토리 루트)는 데이터베이스만 띄우고 앱은 호스트에서 돈다.
# 배포에서는 앱도 컨테이너 안에 있어야 한다 — 그래야 DB 포트를 호스트에 열지 않고도
# 앱이 붙을 수 있다(업무지시서 E-2).
#
# **tsx로 그대로 돌린다.** 이 리포지토리의 `build`는 `tsc --noEmit`이라 산출물이 없다.
# 부채로 기록한다: 기동 시간과 이미지 크기를 줄이려면 번들을 만들어야 한다.

FROM node:22-alpine

RUN corepack enable
WORKDIR /app

# 의존성 계층을 먼저 굳힌다. 소스만 바뀌면 이 계층은 재사용된다.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/core-api/package.json apps/core-api/
COPY packages/db/package.json packages/db/

# tsx가 devDependency이므로 `--prod`로 설치하면 기동 자체가 안 된다.
# NODE_ENV=production은 설치가 끝난 뒤에 건다.
RUN pnpm install --frozen-lockfile --filter @ethos/core-api...

COPY packages/db packages/db
COPY apps/core-api apps/core-api

# production에서는 개발용 대체 구현이 스스로 기동을 거부한다 —
# LocalKeyProvider·LogNotifier·목업 LLM·DevIdentityProvider, REDIS_URL 없음.
# 조용히 성능이 떨어지는 대신 시끄럽게 실패하는 쪽을 택했다.
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

USER node
CMD ["pnpm", "--filter", "@ethos/core-api", "start"]
