# 환경과 설정

처음 띄우는 것이라면 [실행 방법](../getting-started.md)을 먼저 본다. 이 문서는 키와 환경 구성의 레퍼런스다.

값이 아니라 **키와 용도**를 적는다. 실제 값은 Secrets Manager에 있고 저장소에는 들어오지 않는다.

## 환경 변수

| 키 | 용도 | 비고 |
|---|---|---|
| `CORE_DATABASE_URL` | Core DB 소유자 연결. 마이그레이션·배치 전용 | 결정·기억·크레딧·감사 |
| `COMMUNITY_DATABASE_URL` | Community DB 소유자 연결 | ADR-0003에 따라 **반드시 Core와 다른 인스턴스** |
| `CORE_APP_DATABASE_URL` | 애플리케이션 연결(`ethos_app`) | **운영 필수.** 없으면 소유자 URL로 떨어져 원장 불변식이 강제되지 않는다 (0013) |
| `COMMUNITY_APP_DATABASE_URL` | 애플리케이션 연결(`ethos_app`) | 위와 동일 |
| `PORT` | Core API 포트 | 기본 3000 |
| `NODE_ENV` | 실행 모드 | `production`에서는 목업 신원 공급자·목업 LLM 생성이 거부된다 |
| `ETHOS_LLM` | 질문 생성기 모드 | `vertex` / `mock`(기본) / `off`. `mock`은 production에서 거부된다 (ADR-0008) |
| `VERTEX_PROJECT_ID` | Vertex 프로젝트 | `ETHOS_LLM=vertex`에 필수. 현재 `cho-fam`. 기본값 없음 |
| `VERTEX_REGION` | Vertex 리전 | 기본 `global` (호스트에 접두사가 붙지 않는다) |
| `VERTEX_MODEL_LARGE` | 질문 생성 모델 | 필수. 라우터의 large 티어. 현재 `gemini-3.1-flash-lite` |
| `VERTEX_MODEL_SMALL` | 분류·요약 모델 | 필수. 라우터의 small 티어. 현재 `gemini-3.1-flash-lite` |
| `GOOGLE_APPLICATION_CREDENTIALS` | 서비스 계정 키 경로 | ADC가 파일에서 오는 경우에만. 워크로드 아이덴티티를 쓰면 불필요 |
| `EMAIL_HASH_SECRET` | 이메일 조회용 해시의 서버 비밀 | 바꾸면 기존 해시로 조회할 수 없다 |
| `KMS_KEY_ID` | 테넌트 데이터 키 식별자 | 미설정 시 로컬 개발용 값 |
| `LEGAL_HOLD_SECRET` | 보존 기록의 대체 키 비밀 | **로테이션 금지** — 바꾸면 과거 보존 기록과의 연결이 끊긴다 |

미구현 항목(붙는 시점): OIDC 자격증명(ADR-0007), `PG_*` 결제 키(M5-02), `REDIS_URL`(인메모리 버퍼 대체).

### Vertex 자격증명 (ADC)

애플리케이션은 자격증명이 **어디서 오는지 모른다** (ADR-0010). ADC가 아래 순서로 찾는다.

| 경로 | 쓰는 곳 |
|---|---|
| `GOOGLE_APPLICATION_CREDENTIALS`가 가리키는 서비스 계정 키 | CI, 컨테이너 |
| `~/.config/gcloud/application_default_credentials.json` | 개발자 PC (`gcloud auth application-default login`) |
| 워크로드 아이덴티티·메타데이터 서버 | GCP 위에서 도는 운영 환경 |

**운영에서는 키 파일을 쓰지 않는다.** 워크로드 아이덴티티는 만료되지 않는 비밀을 디스크에 두지 않으므로 유출 표면이 없다. 필요한 역할은 `cho-fam` 프로젝트의 `roles/aiplatform.user`다.

두 티어가 지금은 같은 모델(`gemini-3.1-flash-lite`)을 가리킨다. 질문 생성이 소형 모델에서 도는 것이므로, 평가 세트가 기준 미달을 알리면 `VERTEX_MODEL_LARGE`만 바꾼다 — 코드 변경은 필요 없다 (ADR-0011).

설정이 맞는지는 배포 전에 확인한다. 설정·자격증명·호출 세 단계를 나눠 보여 준다.

```bash
pnpm --filter @ethos/core-api llm:check
```

## 환경

| 환경 | 용도 | DB |
|---|---|---|
| local | 개발자 PC | 로컬 PostgreSQL 2개 DB |
| staging | 통합 검증 | RDS, prod와 동일 구성·별도 인스턴스 |
| prod | 운영 | RDS Multi-AZ, Core/Community 분리 |

## 로컬 개발 환경 세팅

macOS를 포함한 전체 설치 절차는 [실행 방법](../getting-started.md) 1단계를 본다.
아래는 Linux 네이티브 기준이다.

Docker가 있으면 컨테이너로, 없으면 로컬 PostgreSQL로 띄운다. 아래는 로컬 설치 기준이다.

```bash
# 1. PostgreSQL 16 + pgvector
sudo apt-get install -y postgresql-16 postgresql-16-pgvector

# 2. 클러스터 기동 (postgres 사용자로)
sudo -u postgres /usr/lib/postgresql/16/bin/initdb -D /var/lib/postgresql/ethos/data -U postgres --auth=trust
sudo -u postgres /usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/postgresql/ethos/data -o '-p 55432' -l /var/lib/postgresql/ethos/pg.log start

# 3. 데이터베이스 생성 (ADR-0003: 두 저장소는 분리된다)
psql -h 127.0.0.1 -p 55432 -U postgres -c "CREATE DATABASE ethos_core;" -c "CREATE DATABASE ethos_community;"

# 4. 의존성과 환경 변수
pnpm install
cp apps/core-api/.env.example apps/core-api/.env   # 필요 시 값 수정
export CORE_DATABASE_URL="postgres://postgres@127.0.0.1:55432/ethos_core"
export COMMUNITY_DATABASE_URL="postgres://postgres@127.0.0.1:55432/ethos_community"

# 5. 마이그레이션 (소유자 권한)
pnpm db:migrate

# 5-1. 앱 연결은 ethos_app으로. 운영과 같은 권한에서 개발하기 위해서다.
export CORE_APP_DATABASE_URL="postgres://ethos_app@127.0.0.1:55432/ethos_core"
export COMMUNITY_APP_DATABASE_URL="postgres://ethos_app@127.0.0.1:55432/ethos_community"

# 6. 테스트 (실제 DB에 붙는다. 시작 시 데이터를 비운다)
pnpm --filter @ethos/core-api test

# 7. 서버 기동
pnpm --filter @ethos/core-api dev
```

`pnpm db:reset`은 스키마를 통째로 비우고 다시 만든다. `NODE_ENV=production`에서는 거부된다.

## 주의

- **Community DB는 별도 인스턴스여야 한다.** 로컬에서 편의상 같은 클러스터의 다른 DB를 쓰지만, staging·prod에서 같은 인스턴스를 쓰면 ADR-0003의 분리 보장이 깨진다.
- 애플리케이션 DB 역할은 `ethos_app`이다. 이 역할에는 `credit_transactions`·`audit_events`에 대한 UPDATE/DELETE 권한이 없다(ADR-0002). 마이그레이션은 소유자 권한으로 돌리되, 애플리케이션 연결은 `ethos_app`으로 붙여야 원장 불변식이 실제로 강제된다.
