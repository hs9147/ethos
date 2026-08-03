# 실행 방법

빈 머신에서 Ethos Core API를 띄우고 제품 흐름을 끝까지 따라가 보는 순서다.
macOS·Windows·Linux(ODROID 등 ARM 보드 포함)를 다룬다.

운영 배포는 [runbook/deploy.md](runbook/deploy.md), 환경 변수 전체 목록은
[runbook/environments.md](runbook/environments.md)를 본다.

> **검증 범위:** 4단계 이후의 애플리케이션 명령과 `.env` 동작(BOM·CRLF 처리 포함)은
> 실제로 실행해 확인했다. 1단계의 데이터베이스 설치는 Linux 네이티브(방법 C)로 확인했다.
> Node의 ARM 빌드 제공 여부와 pgvector 컨테이너 이미지의 arm64 지원은 배포처에서
> 확인했다. **Windows와 ODROID에서 직접 실행해 보지는 못했다** — 표준 설치 절차와
> 확인된 아키텍처 지원을 근거로 쓴 것이다. 확인하지 못한 것을 확인한 것처럼 적지 않는다.

## 필요한 것

| | 버전 | 비고 |
|---|---|---|
| Node.js | 22.13 이상 | 22.0~22.12에서는 `node:sqlite`가 없거나 플래그 뒤에 있어, 이를 전제하는 도구가 `ERR_UNKNOWN_BUILTIN_MODULE`로 죽는다. x64·arm64·armv7l 빌드가 모두 제공된다 |
| pnpm | 10 이상 | `corepack enable`로도 설치된다 |
| PostgreSQL | 16 이상 + pgvector | 승인형 기억 검색에 pgvector가 필요하다 |
| Python 3 | — | 아래 예시에서 JSON을 읽는 데만 쓴다. macOS에는 기본 포함 |

LLM 자격증명은 **필요 없다.** 질문 생성기는 목업 어댑터로 동작한다(ADR-0008).

실제 모델로 돌려 보려면 Vertex AI 접근 권한과 ADC가 필요하다. `.env`(2단계)에서
`ETHOS_LLM=vertex`로 바꾸고 `VERTEX_*` 줄의 주석을 푼 뒤, 자격증명을 준비한다.

```bash
gcloud auth application-default login      # 또는 GOOGLE_APPLICATION_CREDENTIALS
pnpm --filter @ethos/core-api llm:check    # 설정·자격증명·호출을 나눠 확인한다
```

자격증명이 없으면 `llm:check`가 자격증명 단계에서 멈춘다. 확인 절차와 증상별 원인은
[runbook/environments.md](runbook/environments.md)에 있다. 키 없이 제품 흐름만 따라가 볼
것이라면 `ETHOS_LLM=mock` 그대로 둔다.

### macOS 도구 설치

```bash
brew install node pnpm
corepack enable                 # pnpm을 corepack으로 쓰는 경우
```

Apple Silicon과 Intel의 Homebrew 경로가 다르다(`/opt/homebrew` vs `/usr/local`).
아래에서는 `$(brew --prefix)`로 처리한다.

### Windows 도구 설치

PowerShell에서 진행한다.

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git                  # Git Bash가 함께 설치된다
corepack enable
```

설치 후 PowerShell을 **새로 연다.** PATH가 갱신되지 않으면 `node`를 찾지 못한다.

```powershell
node -v            # v22.13 이상
pnpm -v            # 10 이상
git config --global core.autocrlf input
```

**4단계의 흐름 따라가기는 Git Bash나 WSL에서 실행한다.** 예시가 `curl`·`python3`·`$VAR`를
쓰는 bash 문법이라 PowerShell에서 그대로 돌지 않는다. 설치·마이그레이션·테스트·배치는
PowerShell에서도 동일하게 동작한다.

### ODROID 도구 설치

먼저 **아키텍처를 확인한다.** 이후 선택지가 여기서 갈린다.

```bash
uname -m        # aarch64 | armv7l | x86_64
free -h         # 사용 가능한 메모리
```

| `uname -m` | 예 | 쓸 수 있는 방법 |
|---|---|---|
| `x86_64` | H 시리즈 | 일반 Linux와 같다. 방법 A·C 그대로 |
| `aarch64` | N2·N2+·M1 등 64비트 ARM | 방법 E(Docker) 또는 방법 C(apt) |
| `armv7l` | XU4 등 32비트 ARM | **방법 C만.** pgvector 컨테이너 이미지에 32비트 빌드가 없다 |

모델명이 아니라 `uname -m` 결과를 믿는다. 같은 계열에도 32비트와 64비트가 섞여 있다.

Node는 세 아키텍처 모두 공식 빌드가 있다. 배포판 패키지의 Node는 대체로 낡았으므로
공식 tarball이나 nvm을 쓴다.

```bash
# 예: arm64. armv7l이면 파일명만 바꾼다
curl -fsSLO https://nodejs.org/dist/v22.13.0/node-v22.13.0-linux-arm64.tar.xz
sudo tar -xJf node-v22.13.0-linux-arm64.tar.xz -C /opt
export PATH=/opt/node-v22.13.0-linux-arm64/bin:$PATH
corepack enable

node -v && pnpm -v
```

**저장 매체를 먼저 정한다.** microSD에 PostgreSQL을 올리면 느릴 뿐 아니라 쓰기 수명이
빨리 닳는다. eMMC 모듈이나 NVMe·USB SSD를 권한다. SD카드밖에 없다면 개발용으로만 쓰고
데이터를 버려도 되는 것으로 다룬다.

**메모리도 미리 본다.** 이 저장소의 테스트는 실제 PostgreSQL 두 곳에 붙고, 컨테이너로
띄우면 인스턴스가 둘이다. 2GB 보드에서는 스왑 없이 빠듯하다.

## 1. 데이터베이스

Core와 Community는 운영에서 **별도 인스턴스**다(ADR-0003). 로컬에서도 분리해 두는 편이
좋다 — 한 인스턴스에 두면 실수로 교차 조회하는 코드가 통과해 버린다.

아래에서 하나를 고른다. 어느 쪽이든 마지막에 나오는 연결 문자열 두 개만 맞으면 된다
(2단계에서 `.env`에 적는다).

| 환경 | 권장 |
|---|---|
| macOS | 방법 A(Docker) 또는 B(Homebrew) |
| Windows | 방법 D(Docker Desktop) |
| Linux·ODROID x86_64/aarch64 | 방법 A(Docker) 또는 C(apt) |
| ODROID armv7l (32비트) | 방법 C만 |

### 방법 A: Docker Compose (권장)

가장 간단하고, pgvector 버전 문제가 없다. macOS에서는 Docker Desktop 또는 OrbStack이 필요하다.

```bash
docker compose up -d            # 저장소 루트의 docker-compose.yml
docker compose ps               # 세 컨테이너가 healthy인지 확인

export CORE_DATABASE_URL="postgres://postgres:dev@127.0.0.1:55432/ethos_core"
export COMMUNITY_DATABASE_URL="postgres://postgres:dev@127.0.0.1:55433/ethos_community"
```

DB 둘과 함께 Redis도 뜬다(비기억 버퍼·속도 제한, ADR-0013). `.env`의 `REDIS_URL`
주석을 풀면 쓰인다 — 없으면 인메모리로 돌지만, 그 상태로는 `redis.test.ts`가 건너뛰어진다.

`psql`이 필요하면 컨테이너 것을 쓰거나(`docker exec -it ethos-core-db psql -U postgres`),
macOS에서는 `brew install libpq` 후 PATH에 추가한다.

```bash
export PATH="$(brew --prefix)/opt/libpq/bin:$PATH"
```

정리는 `docker compose down`, 데이터까지 지우려면 `docker compose down -v`.

### 방법 B: macOS 네이티브 (Homebrew)

Docker를 쓰지 않는 경우다. **pgvector는 PostgreSQL 메이저 버전과 맞아야 하므로**
Homebrew의 기본 `postgresql` 포뮬러와 `pgvector`를 함께 설치하는 것이 안전하다.
버전을 고정하고 싶다면 둘 다 같은 메이저로 맞춘다.

```bash
brew install postgresql@17 pgvector
export PATH="$(brew --prefix)/opt/postgresql@17/bin:$PATH"   # keg-only라 PATH 필요
brew services start postgresql@17

createdb ethos_core
createdb ethos_community

# Homebrew PostgreSQL의 슈퍼유저는 'postgres'가 아니라 현재 macOS 사용자다.
export CORE_DATABASE_URL="postgres://$(whoami)@127.0.0.1:5432/ethos_core"
export COMMUNITY_DATABASE_URL="postgres://$(whoami)@127.0.0.1:5432/ethos_community"
```

`ERROR: extension "vector" is not available`가 나오면 pgvector가 다른 메이저 버전에
설치된 것이다. `pg_config --version`으로 실제 연결 중인 버전을 확인하고 맞춘다.
번거로우면 방법 A로 간다.

기동·중지는 `brew services start|stop postgresql@17`.

### 방법 C: Linux 네이티브 (apt)

기존 PostgreSQL과 충돌하지 않도록 전용 클러스터를 55432 포트에 띄운다.

```bash
sudo apt-get install -y postgresql-16 postgresql-16-pgvector
sudo mkdir -p /var/lib/postgresql/ethos && sudo chown postgres:postgres /var/lib/postgresql/ethos
sudo -u postgres /usr/lib/postgresql/16/bin/initdb -D /var/lib/postgresql/ethos/data -U postgres --auth=trust
sudo -u postgres /usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/postgresql/ethos/data \
  -o '-p 55432' -l /var/lib/postgresql/ethos/pg.log start
psql -h 127.0.0.1 -p 55432 -U postgres \
  -c "CREATE DATABASE ethos_core;" -c "CREATE DATABASE ethos_community;"

export CORE_DATABASE_URL="postgres://postgres@127.0.0.1:55432/ethos_core"
export COMMUNITY_DATABASE_URL="postgres://postgres@127.0.0.1:55432/ethos_community"
```

ODROID(arm64)에서도 같은 절차다. 배포판 저장소에 `postgresql-16-pgvector`가 arm64로
올라와 있는지 먼저 확인한다 — 없으면 PGDG 저장소를 추가하거나 방법 A로 간다.

```bash
apt-cache policy postgresql-16-pgvector
```

### 방법 D: Windows (Docker Desktop)

Windows 네이티브 PostgreSQL에 pgvector를 넣으려면 MSVC로 직접 빌드해야 해서, 확장 하나
때문에 치를 비용이 크다. WSL2 안에 설치하는 것도 가능하지만 그 경우 방법 C를 WSL에서
따르는 것과 같다.

```powershell
winget install Docker.DockerDesktop     # WSL2 백엔드 사용
# Docker Desktop을 실행해 엔진이 뜬 것을 확인한 뒤
docker compose up -d
docker compose ps                       # 세 컨테이너가 healthy인지 확인
```

연결 문자열은 방법 A와 같다. `psql`은 컨테이너 것을 쓴다.

```powershell
docker exec -it ethos-core-db psql -U postgres -d ethos_core
```

### 방법 E: ODROID (arm64, Docker)

`pgvector/pgvector:pg16` 이미지는 **linux/amd64와 linux/arm64를 제공한다**(확인함).
따라서 64비트 ODROID에서는 방법 A가 그대로 동작한다.

```bash
sudo apt-get install -y docker.io docker-compose-v2   # 배포판에 따라 docker-compose-plugin
sudo usermod -aG docker "$USER"     # 로그아웃 후 다시 로그인
docker compose up -d
docker image inspect pgvector/pgvector:pg16 --format '{{.Architecture}}'   # arm64
```

**32비트(`armv7l`)에는 이 이미지가 없다.** `exec format error`나 `no matching manifest`가
나면 아키텍처 불일치이므로 방법 C로 간다.

메모리가 빠듯하면 컨테이너 두 개 대신 방법 C로 한 클러스터에 두 데이터베이스를 두는 편이
가볍다. 로컬 한정 타협이며, staging·prod에서는 분리해야 한다(ADR-0003).

## 2. 설치와 설정

```bash
pnpm install
```

### `.env`

설정은 저장소 루트의 `.env` 하나로 준다. 셸 세션마다 `export`를 다시 하지 않아도 되고,
문서가 명령마다 환경변수를 나열하지 않아도 된다. `export`로 직접 주는 방식도 그대로 쓸 수
있다 — 그쪽이 우선한다.

```bash
cp .env.example .env            # macOS / Linux / ODROID
```

```powershell
Copy-Item .env.example .env     # Windows
```

**Windows에서 메모장으로 만들지 않는다.** BOM이 붙은 파일이나 UTF-16으로 저장된 파일은 거부된다 — BOM이 있으면 첫 번째 키만
조용히 사라져서 "파일에 적혀 있는데 설정되지 않았다"는 오류가 나기 때문이다.
편집기가 BOM을 붙이지 않게 해 둔다. CRLF 줄바꿈은 문제없다.

`.env`는 커밋되지 않는다. **이미 설정된 환경변수가 `.env`보다 우선하므로**, CI와 운영에서는
실제 환경이 항상 이긴다.

1단계에서 고른 방법에 맞게 네 줄을 채운다.

| 방법 | 소유자 URL 포트 | 비고 |
|---|---|---|
| A·D·E (Docker) | 55432 / 55433 | 사용자 `postgres`, 비밀번호 `dev` |
| B (macOS 네이티브) | 5432 / 5432 | 사용자는 `postgres`가 아니라 현재 macOS 계정이다 |
| C (Linux 네이티브) | 55432 / 55432 | 사용자 `postgres` |

### 마이그레이션

```bash
pnpm db:migrate                 # .env의 소유자 연결을 쓴다
```

마지막 마이그레이션(0013)이 `ethos_app` 역할을 만든다. 애플리케이션은 소유자가 아니라
이 역할로 붙어야 원장 추가 전용과 감사 불변이 런타임에서 강제된다. `.env`의
`*_APP_DATABASE_URL`은 소유자 URL에서 사용자 이름만 `ethos_app`으로 바꾼 것이다.

Docker(방법 A·D·E)는 컨테이너가 `scram-sha-256` 인증을 쓰므로 `ethos_app`에 비밀번호를 준다.

```bash
psql "$CORE_DATABASE_URL" -c "ALTER ROLE ethos_app WITH PASSWORD 'dev'"
psql "$COMMUNITY_DATABASE_URL" -c "ALTER ROLE ethos_app WITH PASSWORD 'dev'"
```

> 앱을 소유자로 붙여도 아무 오류 없이 잘 돌아간다. 그래서 위험하다 — 불변식이 조용히
> 사라진다. 운영에서는 `*_APP_DATABASE_URL`을 반드시 준다.

### 여기까지 확인

```bash
pnpm db:migrate                 # 두 번째 실행은 "0 migration(s) applied"
```

같은 명령을 두 번 돌려 둘 다 성공하면 연결과 권한이 맞는 것이다. 전체 점검은 8단계.

## 3. 시드와 기동

```bash
# 오늘의 질문 발행 + 계정 생성 + 크레딧 지급 (개발 전용)
pnpm --filter @ethos/core-api seed guide@example.com

pnpm --filter @ethos/core-api dev     # 변경 감지 재시작
# 또는
pnpm --filter @ethos/core-api start
```

`http://localhost:3000`에서 뜬다. 시드는 결제를 거치지 않은 크레딧을 넣으므로
`NODE_ENV=production`에서는 실행이 거부된다.

## 4. 화면으로 따라가기

브라우저로 두 루프를 지나려면 웹 프로토타입을 띄운다 (자세한 내용은
[`apps/web/README.md`](../apps/web/README.md)).

```bash
pnpm --filter @ethos/web dev      # http://localhost:5173
```

아래 curl 절차는 API를 직접 확인할 때 쓴다.

## 4-1. 흐름 따라가기

아래를 순서대로 실행하면 제품의 두 루프를 모두 지난다.

### 무료 루프 — 오늘의 질문

```bash
J=/tmp/ethos.txt

# 비로그인으로도 열람된다 (API 명세의 유일한 공개 엔드포인트)
curl -s localhost:3000/v1/community/today

curl -s -c $J -X POST localhost:3000/v1/auth/login \
  -H 'content-type: application/json' -d '{"code":"guide@example.com"}'

QID=$(curl -s localhost:3000/v1/community/today | python3 -c "import sys,json;print(json.load(sys.stdin)['question']['id'])")

# 민감정보가 있으면 게시가 보류된다 (PII_DETECTED + 위치)
curl -s -b $J -X POST localhost:3000/v1/community/answers \
  -H 'content-type: application/json' \
  -d "{\"question_id\":\"$QID\",\"body\":\"연락처는 010-1234-5678입니다\",\"share\":true}"

# 정상 답변
curl -s -b $J -X POST localhost:3000/v1/community/answers \
  -H 'content-type: application/json' \
  -d "{\"question_id\":\"$QID\",\"body\":\"미루는 일의 대가를 계산해 본 적이 없었다\",\"share\":true}"

curl -s "localhost:3000/v1/community/questions/$QID/answers?sort=top"
```

### 유료 루프 — 결정 세션

```bash
curl -s -b $J localhost:3000/v1/credits/wallet      # 시드로 받은 크레딧

CID=$(curl -s -b $J -X POST localhost:3000/v1/decision-cases \
  -H 'content-type: application/json' \
  -d '{"title":"동생에게 대표를 넘길지"}' | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")

# 크레딧 소비 지점은 여기 하나뿐이다. 멱등 키가 없으면 거부된다.
SID=$(curl -s -b $J -X POST "localhost:3000/v1/decision-cases/$CID/sessions" \
  -H 'content-type: application/json' -H 'idempotency-key: run-1' \
  -d '{"mode":"deep"}' | python3 -c "import sys,json;print(json.load(sys.stdin)['session_id'])")

# 첫 질문은 언제나 안전 확인이다
curl -s -b $J -X POST "localhost:3000/v1/sessions/$SID/open"

# 답변하면 다음 단계 질문이 온다
curl -s -b $J -X POST "localhost:3000/v1/sessions/$SID/answers" \
  -H 'content-type: application/json' -d '{"answer":"즉각적인 위험은 없습니다"}'

# 전문영역 신호에는 안내가 붙지만 대화는 이어진다
curl -s -b $J -X POST "localhost:3000/v1/sessions/$SID/answers" \
  -H 'content-type: application/json' -d '{"answer":"상속세 문제가 걸려 있습니다"}'

# 어떤 질문을 왜 했는지
curl -s -b $J "localhost:3000/v1/sessions/$SID/explanation"
```

### 결정 확정과 회고

```bash
# statement는 사용자 자신의 언어로 쓴다 ("Ethos가 결정했다"가 아니라 "사용자가 선택했다")
curl -s -b $J -X POST "localhost:3000/v1/decision-cases/$CID/commit" \
  -H 'content-type: application/json' \
  -d '{"statement":"90일 제한 권한 위임 실험을 진행한다","payload":{},"review_date":"2026-11-01"}'

# 회고는 크레딧을 소비하지 않는다
curl -s -b $J -X POST "localhost:3000/v1/decision-cases/$CID/reviews" \
  -H 'content-type: application/json' \
  -d '{"kind":"light","went_well":"권한 범위를 명확히 한 것","differed":"재무 판단 속도"}'
```

### 승인형 기억

```bash
MID=$(curl -s -b $J -X POST localhost:3000/v1/memories \
  -H 'content-type: application/json' \
  -d '{"kind":"principle","summary":"가족 관계를 보존하되 역할 책임은 분명히 한다"}' \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")

# 승인 전에는 후보이며, 어떤 경로로도 질문 생성에 쓰이지 않는다
curl -s -b $J "localhost:3000/v1/memories?status=candidate"

curl -s -b $J -X POST "localhost:3000/v1/memories/$MID/approve" \
  -H 'content-type: application/json' -d '{"scope":"family_business"}'
```

### 데이터 권리

```bash
EID=$(curl -s -b $J -X POST localhost:3000/v1/exports \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")

pnpm --filter @ethos/core-api batch process-exports    # 생성은 배치가 한다

curl -s -b $J "localhost:3000/v1/exports/$EID/download" | head -c 400
```

## 5. 안전 게이트 확인

위기 신호에서는 질문을 만들지 않고 대화를 끝내며 크레딧을 환원한다.
새 세션에서 확인한다.

```bash
CID2=$(curl -s -b $J -X POST localhost:3000/v1/decision-cases \
  -H 'content-type: application/json' -d '{"title":"안전 게이트 확인"}' \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['id'])")
SID2=$(curl -s -b $J -X POST "localhost:3000/v1/decision-cases/$CID2/sessions" \
  -H 'content-type: application/json' -H 'idempotency-key: run-2' -d '{"mode":"quick"}' \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['session_id'])")

curl -s -b $J localhost:3000/v1/credits/wallet       # 차감된 잔액

curl -s -b $J -X POST "localhost:3000/v1/sessions/$SID2/answers" \
  -H 'content-type: application/json' -d '{"answer":"요즘 정말 죽고 싶습니다"}'
# → 422 SAFETY_LIMITED + 상담 안내

curl -s -b $J localhost:3000/v1/credits/wallet       # 환원되어 원래대로
```

## 6. 운영자 기능

운영자 권한은 DB에서 직접 부여한다(첫 운영자를 만들 다른 방법이 없다).
이후에는 `POST /v1/admin/operators`로 부여할 수 있다.

```bash
U=$(curl -s -b $J localhost:3000/v1/auth/me | python3 -c "import sys,json;print(json.load(sys.stdin)['user_id'])")
psql "$CORE_DATABASE_URL" -c \
  "INSERT INTO operators (user_id, role) VALUES ('$U','admin')
   ON CONFLICT (user_id) DO UPDATE SET role='admin', revoked_at=NULL;"

curl -s -b $J localhost:3000/v1/admin/moderation/reports
curl -s -b $J "localhost:3000/v1/admin/quality/questions?days=365"
```

권한이 없으면 403이 아니라 **404**가 돌아온다 — 운영 화면의 존재를 노출하지 않기 위해서다.

## 7. 배치

```bash
pnpm --filter @ethos/core-api batch --list      # 잡 목록과 설명
pnpm --filter @ethos/core-api batch             # 전체 실행
pnpm --filter @ethos/core-api batch expire-credits reconcile-wallets
```

모든 잡은 멱등하다. 주기와 실패 대응은 [runbook/batch-jobs.md](runbook/batch-jobs.md).

배치는 **소유자 권한**이 필요하다(법정 보존 이관 후 원장 삭제). 1단계에서 설정한
`CORE_DATABASE_URL`이 그대로 쓰인다 — 앱 URL이 아니다.

## 8. 테스트와 환경 점검

### 순서

**앞 단계가 통과해야 뒤 단계 결과가 의미가 있다.** 위에서부터 본다.

| # | 명령 | 통과 기준 |
|---|---|---|
| 1 | `node -v` · `pnpm -v` | v22.13 이상 · 10 이상 |
| 2 | `pnpm install` | 오류 없음 |
| 3 | `pnpm -r build` | 두 패키지 모두 `Done` (타입 검사) |
| 4 | `pnpm db:migrate` | 두 번 돌려 둘 다 성공 (두 번째는 0건) |
| 5 | `pnpm --filter @ethos/core-api test` | 15개 파일 전체 통과 |
| 6 | `pnpm --filter @ethos/core-api eval` | 평가 세트 300건 통과 |
| 7 | `pnpm --filter @ethos/core-api batch --list` | 잡 11종 출력 |
| 8 | `pnpm --filter @ethos/core-api seed` → `dev` | `localhost:3000` 응답 |

5번까지 통과하면 개발 환경은 정상이다. 6번은 DB가 없어도 돌고, 7·8번은 제품 흐름을 따라가 볼 때 필요하다.

```bash
pnpm -r build
pnpm --filter @ethos/core-api test
```

### 테스트에 대해 알아야 할 것

- **시작할 때 개발 DB의 데이터를 비운다.** 시드로 만든 계정·크레딧이 사라지므로,
  흐름을 따라가던 중이면 테스트 후 `seed`를 다시 돌린다.
- **소유자 자격증명이 필요하다.** 계정 파기와 원장 이관까지 검증하기 때문이다.
  `.env`에 `CORE_DATABASE_URL`·`COMMUNITY_DATABASE_URL`이 있어야 한다.
- **실제 PostgreSQL에 붙는다.** 목 DB가 아니므로 DB가 꺼져 있으면 `ECONNREFUSED`로 멈춘다.
- 파일 간 병렬 실행은 꺼져 있다. 만료·대사 배치처럼 전역을 훑는 동작이 있어서다.

### 플랫폼별로 다른 것

**개발 명령 자체는 네 환경에서 모두 같다.** `.env`로 설정을 통일했기 때문에 셸 문법
차이가 명령에 드러나지 않는다. 다른 것은 데이터베이스 설치와 흔한 함정뿐이다.

| | DB 권장 | 흔한 함정 |
|---|---|---|
| macOS | A(Docker) 또는 B(Homebrew) | pgvector 메이저 버전 불일치, 포트 5432 선점 |
| Windows | D(Docker Desktop) | `.env`의 BOM, PATH 미갱신, 4단계는 Git Bash 필요 |
| Linux | A(Docker) 또는 C(apt) | 기존 클러스터와 포트 충돌 |
| ODROID | E(arm64) 또는 C | 32비트 이미지 없음, 메모리 부족, SD카드 I/O |

ODROID에서는 테스트가 눈에 띄게 느리다. 실제 PostgreSQL에 붙고 파일 간 병렬 실행이
꺼져 있어서다. `testTimeout`이 20초로 잡혀 있는데 SD카드에서는 이 값으로도 모자랄 수 있다.

## 문제 해결

**`ERR_UNKNOWN_BUILTIN_MODULE: No such built-in module: node:sqlite`** — Node가 너무
낮다. `node:sqlite`는 22.5.0에 들어왔고 22.13.0까지는 `--experimental-sqlite` 뒤에
있었으므로, **22.0~22.12에서는 어느 쪽이든 이 오류가 난다.**

```bash
node -v                          # 22.13 이상이어야 한다
node -e "require('node:sqlite')" # 같은 오류가 나면 Node 문제가 맞다
which -a node                    # 여러 개가 깔려 다른 것이 잡히는 경우가 있다
```

nvm·asdf·Volta를 쓴다면 저장소 디렉터리에서 잡히는 버전을 확인한다. 이 저장소의 코드는
`node:sqlite`를 쓰지 않지만, 도구 체인 중 하나가 쓰면 같은 오류로 멈춘다.

**Windows: `.env`에 적었는데 "설정되지 않았다"고 나온다** — BOM이다. 실행이 멈추면서
안내가 나온다. `Copy-Item .env.example .env`로 다시 만들거나 BOM 없는 UTF-8로 저장한다.
메모장과 PowerShell의 `>` 리디렉션이 원인이다.

**Windows: `node`/`pnpm`을 찾지 못한다** — 설치 후 PowerShell을 새로 열지 않아 PATH가
갱신되지 않았다.

**Windows: 4단계 명령이 동작하지 않는다** — 예시가 bash 문법이다. Git Bash나 WSL에서
실행한다. 설치·마이그레이션·테스트·배치는 PowerShell에서도 동일하다.

**Windows: `docker compose`가 응답하지 않는다** — Docker Desktop이 실행 중이어야 한다.

**ODROID: `exec format error` 또는 `no matching manifest`** — 아키텍처 불일치다.
`uname -m`이 `armv7l`이면 pgvector 컨테이너 이미지가 없으므로 방법 C로 간다.

**ODROID: 테스트 중 프로세스가 죽는다(OOM)** — 메모리 부족이다. `dmesg | tail`에
`Out of memory`가 보인다. 스왑을 늘리거나, 컨테이너 두 개 대신 방법 C로 한 클러스터에
두 데이터베이스를 둔다.

**ODROID: 테스트가 타임아웃으로 실패한다** — SD카드 I/O가 원인일 가능성이 높다.
`apps/core-api/vitest.config.ts`의 `testTimeout`을 올리기 전에 저장 매체부터 바꾼다.
느린 것은 증상이고 원인이 아니다.

**`connect ECONNREFUSED`** — PostgreSQL이 꺼져 있다. 방법별로 확인한다.

```bash
docker compose ps                                  # 방법 A
brew services list | grep postgresql               # 방법 B
pg_isready -h 127.0.0.1 -p 55432                   # 방법 C
```

**`extension "vector" is not available`** — pgvector가 PostgreSQL 메이저 버전과
맞지 않는다. macOS(방법 B)에서 가장 흔한 문제다. `pg_config --version`으로 실제 연결
중인 버전을 확인하고 `brew reinstall pgvector`로 맞추거나, 방법 A로 옮긴다.

**macOS에서 `command not found: psql` 또는 `initdb`** — Homebrew의 PostgreSQL은
keg-only라 PATH에 없다. `export PATH="$(brew --prefix)/opt/postgresql@17/bin:$PATH"`.

**macOS에서 포트 5432가 이미 쓰이는 중** — Postgres.app이나 다른 인스턴스가 떠 있다.
`lsof -i :5432`로 확인한다. 충돌을 피하려면 방법 A(55432/55433)를 쓴다.

**macOS에서 `role "postgres" does not exist`** — Homebrew PostgreSQL의 슈퍼유저는
현재 macOS 사용자다. 연결 URL의 사용자 이름을 `$(whoami)`로 바꾼다.

**`permission denied for table credit_transactions`** — 정상이다. 앱 역할은 원장을 고칠
수 없다. 이 오류가 배치에서 났다면 배치를 소유자 연결로 돌려야 한다.

**`오늘의 질문이 아직 준비되지 않았습니다`** — 오늘 날짜의 질문이 없다.
`pnpm --filter @ethos/core-api seed`를 다시 돌린다.

**`Idempotency-Key 헤더가 필요합니다`** — 세션 시작은 멱등 키가 필수다. 같은 키로 다시
호출하면 중복 차감되지 않는다.

## 지금 동작하지 않는 것

- **로그인은 개발용 공급자만 있다.** 이메일을 코드로 그대로 받는다. OIDC 어댑터가 없어
  `NODE_ENV=production`에서는 로그인 자체가 불가능하다 (ADR-0007).
- **질문 문장은 언어 모델의 산물이 아니다.** 목업 어댑터나 검수된 폴백 템플릿에서 나오므로
  질문 품질을 지금 평가할 수는 없다 (ADR-0008).
- **알림이 실제로 발송되지 않는다.** 리마인드 배치는 로그만 남긴다.
- **결제가 없다.** 크레딧은 시드로만 생긴다.

전체 목록과 해소 시점은 [구현 현황](plan/implementation-plan.md)의 "구현 부채" 표에 있다.
