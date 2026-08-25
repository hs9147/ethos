# 배포용 구성

자체 서버 1차 운영용이다. 리포지토리 루트의 `docker-compose.yml`은 **개발용**이고 이쪽과
섞이지 않는다 — 업무지시서 E-1이 "선언 개정 **또는** 배포용 분리" 중 분리로 확정됐다.

분리가 필요했던 이유는 E-2의 완료 기준 때문이다. "호스트에서 `psql -p 55432`가 연결되지
않을 것"인데, 개발 경로 전체(`README.md`·`.env.example`·`getting-started.md`·E2E)가 그
포트를 쓴다. 개발용 파일을 고쳐서 포트를 닫으면 로컬 개발이 깨진다.

## 띄우기

```bash
# 처음 세우는 호스트라면 먼저 의존성을 받는다 — 아래 kms-wrap이 이것 없이는 못 돈다.
# pnpm 신버전의 빌드 스크립트 승인 게이트(ERR_PNPM_IGNORED_BUILDS)를 --ignore-scripts로
# 우회한다 — Dockerfile이 이미 그렇게 하는 것과 같은 이유다.
pnpm install --ignore-scripts

cp .env.deploy.example deploy/.env.deploy    # 값을 채운다
```

**ADC를 마운트할 배포라면(§비밀 아래) `-f`를 두 번 준다.** `docker compose`는 `-f`를 하나라도
명시하면 같은 디렉터리의 `docker-compose.override.yml` 자동 병합을 **끈다** — 그래서 아래
한 줄짜리 명령으로는 override가 **절대 적용되지 않는다.**

```bash
docker compose --env-file deploy/.env.deploy \
  -f deploy/docker-compose.yml -f deploy/docker-compose.override.yml \
  up -d --build
```

> 개발자 ADC가 필요 없는 배포(GCE·GKE·워크로드 아이덴티티)라면 `-f`는 하나로 충분하다.

앱이 컨테이너 안에 있다. **호스트에서 DB에 붙을 수 없는 것이 정상이다** — 그게 E-2의
완료 기준이다.

```bash
# 통과 기준: 연결되지 않아야 한다
psql -h localhost -p 55432

# 앱은 정상이어야 한다 (리버스 프록시 뒤에서)
curl -sf http://127.0.0.1/v1/community/today
```

마이그레이션은 앱 컨테이너 안에서 돌린다.

```bash
docker compose -f deploy/docker-compose.yml exec api pnpm db:migrate
```

### `ethos_app` 비밀번호 — **마이그레이션이 주지 않는다**

마이그레이션은 역할을 만들고 `LOGIN`과 권한까지 준다(core `0001`·`0013`, community `0002`·`0003`).
**비밀번호는 주지 않는다** — 컨테이너 PG는 `scram-sha-256`이라 **`LOGIN`이 있어도
비밀번호가 없으면 붙지 못한다.** 이 단계를 빠뜨리면 앱이 DB에 닿지 못한 채 뜬다.

```bash
set -a; . deploy/.env.deploy; set +a          # APP_DB_PASSWORD를 읽는다

echo "ALTER ROLE ethos_app WITH PASSWORD :'pw';" \
  | docker compose -f deploy/docker-compose.yml exec -T core-db \
      psql -U postgres -d ethos_core -v pw="$APP_DB_PASSWORD" -f -

echo "ALTER ROLE ethos_app WITH PASSWORD :'pw';" \
  | docker compose -f deploy/docker-compose.yml exec -T community-db \
      psql -U postgres -d ethos_community -v pw="$APP_DB_PASSWORD" -f -
```

**`:'pw'`로 넘기는 이유** — 값을 SQL 문장에 이어 붙이면 따옴표가 든 비밀번호에서 문장이
깨지고, 깨지지 않더라도 **그 문장이 셸 이력에 남는다.** psql 변수로 주면 문장에는
자리만 남는다. **`-c`가 아니라 `-f -`인 것도 그래서다** — `-c`는 변수를 치환하지 않는다.

확인은 실제로 그 역할로 붙어 보는 것이다.

```bash
docker compose -f deploy/docker-compose.yml exec -T -e PGPASSWORD="$APP_DB_PASSWORD" \
  core-db psql -h 127.0.0.1 -U ethos_app -d ethos_core -tAc "SELECT current_user"
# ethos_app
```

## 비밀

**1차는 시크릿 매니저를 두지 않는다** — 파일 마운트 + 접근 제한이다(생태계 K3).
`deploy/.env.deploy`와 `deploy/secrets/`의 소유자·권한을 INFRA-3 절차에 기록한다.

| 변수 | 없으면 |
|---|---|
| `KMS_KEY_NAME`·`FIELD_KEY_WRAPPED` | **기동 거부.** 개발용 공급자는 production에서 생성 자체가 막혀 있다 |
| `REDIS_URL` | **기동 거부.** 인메모리 폴백은 다중 인스턴스에서 무너진다 |
| `CHOFAM_MAIL_URL` | 비면 알려진 주소로 나간다. **production은 로그 채널로 떨어지지 않는다** — 로그만 남는 알림은 사용자에게 닿지 않는다 |
| `CHOFAM_MAIL_API_KEY` | **기동 거부.** 키 없이는 메일 API가 모든 요청을 401로 거절한다 |
| `LEGAL_HOLD_SECRET`·`EMAIL_HASH_SECRET` | 결제 보존·이메일 조회 경로가 동작하지 않는다 |
| **`OIDC_ISSUER`·`OIDC_CLIENT_ID`** | **기동 거부.** 둘 중 하나라도 비면 `DevIdentityProvider`로 떨어지고, 그것은 `NODE_ENV=production`에서 생성 자체를 거부한다(`DevIdentityProvider must not be used in production`) — 개발용 신원 확인이 운영에 새지 않게 막은 것이다. `B5`(Identity Platform) 확정 뒤의 값: `OIDC_ISSUER=https://securetoken.google.com/<프로젝트>` · **`OIDC_CLIENT_ID=<프로젝트 ID>`**(⚠️ 클라이언트 이름이 아니다 — Firebase ID 토큰의 `aud`는 항상 프로젝트 ID이고, `ethos-web` 같은 이름을 적으면 **모든 로그인이 «대상이 다릅니다»로 튕긴다**). **2026-08-25부터 `OIDC_CLIENT_SECRET`·`OIDC_REDIRECT_URI`는 쓰이지 않는다** — Identity Platform은 서버가 아니라 클라이언트가 로그인하고, 서버는 ID 토큰을 검증만 한다(`oidc.provider.ts`) |
| `A2A_BASE_URL` | **카드가 나가지 않는다** — 주소를 지어내 세워 두면 ANS 프로브가 `endpoint_unreachable`을 붙이므로 비워 두는 쪽이 기본이다(`agent-card.controller.ts`). 공개 오리진이 정해지면 `https://<오리진>/a2a`를 넣는다 |
| `ETHOS_LLM=mock` | **기동 거부.** 목업 문장을 운영에 내보내지 않는다 |

### 필드 암호화 키 — 봉투 암호화 (E-KMS)

```bash
KMS_KEY_NAME=projects/…/cryptoKeys/… pnpm --filter @ethos/core-api kms-wrap
```

찍히는 `FIELD_KEY_WRAPPED`를 `.env.deploy`에 넣는다. **감싼 값은 비밀이 아니다** —
푸는 권한이 비밀이다. 그래서 파일 마운트로 충분하고, 감싸지 않은 키를 환경변수로
들고 다니던 것과 갈리는 지점이 여기다(생태계 K3의 1차 방식과 충돌하지 않는다).

**컨테이너에 ADC가 닿아야 한다** — 서비스 계정 키 파일이든 워크로드 아이덴티티든
`GoogleAuth`가 찾는 규칙은 같다. 조직 정책이 키 발급을 막으면 개발자 ADC 마운트
경로(`docker-compose.override.yml`)를 쓴다. 필요한 권한은 **`roles/cloudkms.cryptoKeyDecrypter`
하나**이고, 감싸는 것은 배포자가 한 번만 하므로 운영 계정에 `Encrypter`는 주지 않는다.

```yaml
# deploy/docker-compose.override.yml — 개발자 ADC 마운트, 커밋하지 않는다(.gitignore).
# 대상 경로가 compose 파일의 것과 같아야 한다 — compose가 그 자리를 override로 덮는다.
services:
  api:
    volumes:
      - ${HOME}/.config/gcloud/application_default_credentials.json:/run/secrets/gcp-sa.json:ro
```

**KMS의 키를 잃거나 지우면 데이터도 잃는다**(생태계 K1). 감싼 값만 백업해도 소용없다 —
DB를 되살려도 결정 제목·대화 원문·기억 요약·이메일이 전부 해독 불가 바이트다.
복구가 "성공"하면서 아무것도 돌아오지 않는다(K2). **키 링에 파기 보호를 건다.**

**키는 기동 때 한 번 푼다.** KMS가 잠깐 죽어도 돌고 있는 서비스는 멈추지 않는다 —
대신 그동안 재시작이 실패한다. 그것이 맞는 방향이다.

## 메모리 배분 — 왜 이 값인가

ethos 몫은 합계 **1.8GB**이고 내부 배분은 재량이다(2차 답변서 Q-10). 아래 합계는 **1.75GB**다.

| 서비스 | `mem_limit` | 근거 |
|---|---|---|
| `core-db` | 768m | 임베딩·대화·원장을 모두 든다. HNSW 재색인이 `maintenance_work_mem`을 쓴다 |
| `community-db` | 384m | **격리 때문에 따로 있는 것이지 부하 때문이 아니다**(ADR-0003). 데이터가 core의 일부다 |
| `api` | 384m | Node + pg 풀 + ioredis |
| `redis` | 256m | 카운터와 비기억 버퍼뿐. `maxmemory 192mb`로 컨테이너 한도보다 낮게 둔다 |

`shared_buffers`는 한도의 25%, `effective_cache_size`는 50~75%로 잡았다.
**`mem_limit`만 주고 이 둘을 맞추지 않으면 컨테이너 상한을 넘는 설정이 남는다.**

### 실측

`vector(1024)` 5,000행에 HNSW 인덱스를 만들어 쟀다.

| 항목 | 5,000행 | 행당 |
|---|---|---|
| 벡터 본문(TOAST) | 27 MB | 5.5 kB |
| HNSW 인덱스 | 18 MB | **3.7 kB** |
| 힙 | 296 kB | 0.06 kB |

승인된 기억 하나당 약 **9.3 kB**다. 파일럿 규모(30~50명, M5-05)에서 사용자당 승인 기억을
50개로 넉넉히 잡아도 2,500행 ≈ **23 MB**다.

**그래서 파일럿 규모에서 크기를 결정하는 것은 데이터가 아니라 Postgres 기본 소요다.**
개발 DB 전체가 core 11MB·community 8MB이고, 파일럿 예상치도 core 50MB 안팎이다 —
`shared_buffers` 192MB면 데이터 전체가 몇 번이고 들어간다.

이 배분이 무너지는 지점은 기억이 **20만 건**을 넘을 때다(HNSW만 740MB). 그때는 배분이
아니라 색인 전략을 다시 봐야 한다.

### 남은 질문

`mem_limit` 표는 원래 `core-db`·`community-db`·`redis` 셋만 있었다. 앱이 호스트에서 도는
구성을 전제한 것으로 보이는데, **E-2가 앱을 컨테이너 안으로 넣으라고 요구하므로 앱 몫이
새로 생긴다.** 1.8GB가 데이터 3종만인지 앱까지인지가 갈린다.

여기서는 **앱까지 포함해 1.8GB 안에 들어가도록** 잡았다 — 어느 쪽 해석이든 넘지 않는다.
데이터 3종만 세면 1.375GB다.

## Redis가 감시 항목인 이유

`noeviction`이라 한도에 닿으면 **쓰기가 실패한다.** 조용히 잘리는 것보다 낫다고 판단한
결과다 — 비기억 버퍼가 evict되면 진행 중인 유료 대화가 끊기고, 속도 제한 카운터가
evict되면 한도가 열린다.

**대가가 있다.** 속도 제한 저장소는 오류가 나면 요청을 **허용**한다(저장소 장애가 서비스
거부가 되면 안 되므로). 즉 Redis 메모리가 차면 **속도 제한이 조용히 열린다.**
온콜 점검표에 감시 항목으로 넣었다.

## 여기 없는 것

- **백업(E-3).** compose가 아니라 절차 문서의 몫이다. **PITR 복구 실증 전에는 실사용자
  데이터를 넣지 않는다**가 게이트이고, 통과 기준은 복호화된 평문이 나오는 것(K2)과
  Community의 복구 시점이 Core를 앞서지 않는 것이다
- **TLS 종단·리버스 프록시.** 앱은 `expose`만 하므로 앞단이 필요하다

**검증은 `INFRA-14`(아래)가 실측으로 채웠다** — 종전에 이 절이 답하지 못하던 자리다.

## `INFRA-14` 실행 기록 — 2026-08-24

**빈 볼륨에서 이 문서만 보고 §띄우기부터 갔다.** Mac mini 자체 호스팅.

```bash
docker compose -f deploy/docker-compose.yml down -v
rm -f deploy/.env.deploy deploy/docker-compose.override.yml
```

### 검증

| 확인 | 결과 |
|---|---|
| E-2 (`psql -p 55432`) | 연결 거부 — 정상 |
| 앱 정상 | `Nest application successfully started` · `/v1/community/today` → `404`(빈 DB에서 정상, mentor `refused`와 같은 자리) |
| ANS 카드 | `A2A_BASE_URL`을 채운 뒤 `url` 정상, `resolve`도 그대로 `registered` |

### 문서 밖 명령 다섯 — 전부 문서에 반영했다

| # | 무엇 | 원인 |
|---|---|---|
| ① | `pnpm install --ignore-scripts` 먼저 | `node_modules` 없이는 `kms-wrap`이 `MODULE_NOT_FOUND`로 죽는다 |
| ② | `docker-compose.override.yml`을 **직접 지어냄** | §비밀이 "쓴다"고만 하고 내용이 없었다 — mentor·society와 같은 자리 |
| ③ | **`-f`를 두 번 명시** | §띄우기의 한 줄짜리 명령(`-f deploy/docker-compose.yml`만)은 **`docker-compose.override.yml` 자동 병합을 끈다.** 문서 그대로 따르면 ADC가 절대 안 붙는다 — `GOOGLE_APPLICATION_CREDENTIALS`가 없는 파일을 가리켜 첫 기동이 죽었다 |
| ④ | `OIDC_ISSUER`·`OIDC_CLIENT_SECRET`·`OIDC_REDIRECT_URI`에 **실제 Identity Platform 값**을 채움 | 넷 다 비면 `DevIdentityProvider`가 `NODE_ENV=production`에서 생성을 거부한다. 필수값 표에 없었다 — `B5`가 열리기 전엔 안 보이던 자리다 |
| ⑤ | `A2A_BASE_URL` 채움 | README에 언급이 아예 없었다. 안 채우면 카드가 안 나가는 것은 의도된 동작이지만 **그 사실이 여기 없었다** |

> **③이 가장 위험하다.** 되는 줄 알고 배포하면 KMS 접근이 조용히 실패하는 게 아니라 **기동 자체가 안 된다**(크래시 루프) — 그 점에서는 안전하게 실패하지만, 원인(override 미적용)이 로그의 `GOOGLE_APPLICATION_CREDENTIALS` 오류 한 줄만 보고는 바로 드러나지 않는다.

**다섯을 고쳤다. 재실행은 고친 문서로 돈다.**

### 2회차 — **문서 밖 명령 0개. 합격**

고친 문서로 빈 볼륨에서 다시 돌았다.

| 1회차에 걸린 것 | 2회차 |
|---|---|
| ① `pnpm install --ignore-scripts` | §띄우기 맨 앞에 적혀 있다 |
| ② override.yml 직접 지어냄 | §비밀의 YAML을 그대로 붙였다 |
| ③ `-f` 하나로 override 미적용 | §띄우기가 `-f`를 두 번 준다 |
| ④ OIDC 넷 미기재 | §비밀 표에 있다 — 값도 그대로 채웠다 |
| ⑤ `A2A_BASE_URL` 미기재 | §비밀 표에 있다 |

검증도 1회차와 같았다 — `psql -p 55432` 거부 · `Nest application successfully started` · `/v1/community/today` → `404`(정상) · 카드 `url` 정상.
