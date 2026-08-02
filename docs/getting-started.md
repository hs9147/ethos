# 실행 방법

빈 머신에서 Ethos Core API를 띄우고 제품 흐름을 끝까지 따라가 보는 순서다.
이 문서의 명령은 모두 실제로 실행해 확인한 것이다.

운영 배포는 [runbook/deploy.md](runbook/deploy.md), 환경 변수 전체 목록은
[runbook/environments.md](runbook/environments.md)를 본다.

## 필요한 것

| | 버전 | 비고 |
|---|---|---|
| Node.js | 22 이상 | |
| pnpm | 10 이상 | `corepack enable`로도 설치된다 |
| PostgreSQL | 16 + pgvector | 승인형 기억 검색에 pgvector가 필요하다 |

LLM API 키는 **필요 없다.** 질문 생성기는 목업 어댑터로 동작한다(ADR-0008).

## 1. 데이터베이스

Core와 Community는 운영에서 별도 인스턴스다(ADR-0003). 로컬에서는 편의상 한 클러스터의
두 데이터베이스를 쓴다.

```bash
# Docker가 있다면
docker run -d --name ethos-pg -p 55432:5432 \
  -e POSTGRES_PASSWORD=dev -e POSTGRES_DB=ethos_core pgvector/pgvector:pg16
docker exec ethos-pg psql -U postgres -c "CREATE DATABASE ethos_community;"
```

Docker 없이 로컬 설치본을 쓰는 경우:

```bash
sudo apt-get install -y postgresql-16 postgresql-16-pgvector
sudo mkdir -p /var/lib/postgresql/ethos && sudo chown postgres:postgres /var/lib/postgresql/ethos
sudo -u postgres /usr/lib/postgresql/16/bin/initdb -D /var/lib/postgresql/ethos/data -U postgres --auth=trust
sudo -u postgres /usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/postgresql/ethos/data \
  -o '-p 55432' -l /var/lib/postgresql/ethos/pg.log start
psql -h 127.0.0.1 -p 55432 -U postgres \
  -c "CREATE DATABASE ethos_core;" -c "CREATE DATABASE ethos_community;"
```

## 2. 설치와 마이그레이션

```bash
pnpm install

# 소유자 연결 — 마이그레이션과 배치가 쓴다
export CORE_DATABASE_URL="postgres://postgres@127.0.0.1:55432/ethos_core"
export COMMUNITY_DATABASE_URL="postgres://postgres@127.0.0.1:55432/ethos_community"

pnpm db:migrate
```

마지막 마이그레이션(0013)이 `ethos_app` 역할을 만든다. 애플리케이션은 소유자가 아니라
이 역할로 붙어야 원장 추가 전용과 감사 불변이 런타임에서 강제된다.

```bash
# 앱 연결 — 서버가 쓴다
export CORE_APP_DATABASE_URL="postgres://ethos_app@127.0.0.1:55432/ethos_core"
export COMMUNITY_APP_DATABASE_URL="postgres://ethos_app@127.0.0.1:55432/ethos_community"
```

> 앱을 소유자로 붙여도 아무 오류 없이 잘 돌아간다. 그래서 위험하다 — 불변식이 조용히
> 사라진다. 운영에서는 `*_APP_DATABASE_URL`을 반드시 준다.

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

## 4. 흐름 따라가기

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

배치는 **소유자 권한**이 필요하다(법정 보존 이관 후 원장 삭제). `CORE_DATABASE_URL`이
설정돼 있으면 그대로 쓰면 된다.

## 8. 테스트

```bash
pnpm --filter @ethos/core-api test    # 실제 PostgreSQL에 붙는다
pnpm -r build                          # 타입 검사
```

테스트는 시작할 때 데이터를 비우므로 **개발 DB의 내용이 사라진다.** 시드를 다시 돌리면
된다. 테스트는 소유자 자격증명이 필요하다(계정 파기·원장 이관까지 검증하기 때문).

## 문제 해결

**`connect ECONNREFUSED 127.0.0.1:55432`** — PostgreSQL이 꺼져 있다.
`pg_isready -h 127.0.0.1 -p 55432`로 확인하고 1단계의 기동 명령을 다시 실행한다.

**`extension "vector" is not available`** — pgvector가 없다. `postgresql-16-pgvector`를
설치하거나 `pgvector/pgvector:pg16` 이미지를 쓴다.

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
