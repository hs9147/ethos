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
| `KMS_KEY_ID` | `tenants.kms_key_id`에 남기는 식별자 | **아직 키를 고르지 않는다.** 테넌트별 키가 필요해질 때를 위한 자리다(ADR-0012). 미설정 시 `local-dev-key` |
| `KMS_KEY_NAME` | 감싸는 키의 전체 리소스 이름 | 있으면 봉투 암호화로 간다(`E-KMS`). **production에서는 필수** — 없으면 개발용 공급자가 생성을 거부해 기동이 멈춘다 |
| `FIELD_KEY_WRAPPED` | KMS가 감싼 데이터 키 | `pnpm --filter @ethos/core-api kms-wrap`이 만든다. **비밀이 아니다** — 푸는 권한이 비밀이다 |
| `FIELD_ENCRYPTION_KEY` | 필드 암호화 데이터 키 (base64 32바이트) | **개발용이다.** 미설정 시 고정 키로 파생된다. **키를 잃으면 `_enc` 컬럼을 복구할 수 없다** (ADR-0012) |
| `REDIS_URL` | 비기억 버퍼·속도 제한 카운터 | 없으면 인메모리로 떨어진다. **production에서는 필수** (ADR-0013) |
| `SOCIETY_LEDGER_URL` | A2A로 불린 세션의 차감이 가는 곳 | 없으면 **A2A도 로컬 원장**에서 뺀다(IR-9 ①). 자체 앱 경로는 언제나 로컬이다 |
| `SOCIETY_LEDGER_TOKEN` | 있으면 `Authorization: Bearer` | 서비스 신원(`B5`의 서비스 계정 축) |
| `SOCIETY_AGENT_REF` | society가 가격표를 고르는 키 | 비우면 카드의 등재 이름. **이름 이관 시점을 society와 맞춘다** — 갈린 동안 society가 값을 찾지 못한다 |
| `CHOFAM_MAIL_URL` | chofam 메일 API 주소 | **개발에서 없으면 로그만 남긴다** — 진짜 사용자에게 나가지 않게 한다. **production에서는 없어도 알려진 주소로 나간다**(IR-9 ③) |
| `CHOFAM_MAIL_API_KEY` | `x-api-key`로 붙는다 | chofam `MAIL_API_KEYS`에 등재된 값. **production 필수** — 없으면 기동을 거부한다(키 없이는 모두 401) |
| `APP_BASE_URL` | 메일 링크의 앱 주소 | 기본 `http://localhost:3000` |
| `LEGAL_HOLD_SECRET` | 보존 기록의 대체 키 비밀 | **로테이션 금지** — 바꾸면 과거 보존 기록과의 연결이 끊긴다 |

미구현 항목(붙는 시점): OIDC 자격증명(ADR-0007), `PG_*` 결제 키(M5-02).

### Redis

인스턴스가 여러 개일 때 프로세스 밖에 있어야 하는 상태 둘이 여기 있다 — 속도 제한 카운터와 비기억 세션 버퍼(ADR-0013).

**영속화를 반드시 끈다.** 비기억 모드의 약속은 원문이 디스크에 남지 않는 것이다(ADR-0006). RDB나 AOF가 켜져 있으면 애플리케이션도 사용자도 정상으로 보이는데 원문만 디스크에 남는다.

```bash
redis-cli config get save appendonly    # save는 빈 값, appendonly는 no
```

**`maxmemory-policy`를 `allkeys-lru`로 두지 않는다.** 진행 중인 비기억 대화가 조용히 증발한다. `noeviction`으로 두고 메모리를 감시한다.

Redis가 죽으면 속도 제한은 통과 쪽으로 열리고(저장소 장애가 서비스 거부로 번지면 안 된다), 비기억 세션은 진행할 수 없다.

### 알림

회고 리마인드와 크레딧 만료 고지가 이메일로 나간다(ADR-0014). 경로는 **chofam `/api/mail`**이다(IR-9 ③). 개발에서 `CHOFAM_MAIL_URL`이 없으면 발송 사실만 로그에 남고 **사용자에게 닿지 않는다** — production에서는 그 경로로 떨어지지 않는다.

**본문에 결정 내용이 들어가지 않는다.** 메일함은 우리가 지킬 수 없는 곳이므로 "확인할 것이 있습니다"까지만 보낸다. **문면은 chofam `mail_templates`에 있고**(`ethos_review_due`·`ethos_credit_expiring`·`ethos_export_ready`), ethos가 넘기는 것은 `link` 하나다 — 템플릿이 그 밖의 값을 요구하면 이 규칙이 깨진다.

반송·스팸 처리는 아직 없다. 발송 실패는 배치 로그에만 남는다.

### 필드 암호화 키

`_enc` 컬럼은 AES-256-GCM으로 암호화된다(ADR-0012). 키는 시작할 때 한 번 풀려 메모리에 머문다.

**운영에서 `LocalKeyProvider`는 거부된다.** KMS가 데이터 키를 감싸는 공급자를 붙이기 전까지 `NODE_ENV=production`으로는 기동되지 않는다 — 감싸지 않은 키를 환경변수로 들고 다니는 것이 KMS를 쓰는 이유 그 자체이기 때문이다.

**키는 백업 대상이다.** 잃으면 결정 제목·대화 원문·기억 요약·이메일을 복구할 방법이 없다. `LEGAL_HOLD_SECRET`과 같은 등급으로 다룬다.

개발용 키를 새로 만들려면:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

키를 바꾸면 **기존 행을 읽을 수 없다.** 개발 DB는 `pnpm db:reset`으로 비운다.

### Vertex 자격증명 (ADC)

애플리케이션은 자격증명이 **어디서 오는지 모른다** (ADR-0011). ADC가 아래 순서로 찾는다.

| 경로 | 쓰는 곳 |
|---|---|
| `GOOGLE_APPLICATION_CREDENTIALS`가 가리키는 서비스 계정 키 | CI, 컨테이너 |
| `~/.config/gcloud/application_default_credentials.json` | 개발자 PC (`gcloud auth application-default login`) |
| 워크로드 아이덴티티·메타데이터 서버 | GCP 위에서 도는 운영 환경 |

**운영에서는 키 파일을 쓰지 않는다.** 워크로드 아이덴티티는 만료되지 않는 비밀을 디스크에 두지 않으므로 유출 표면이 없다. 필요한 역할은 `cho-fam` 프로젝트의 `roles/aiplatform.user`다.

두 티어가 지금은 같은 모델(`gemini-3.1-flash-lite`)을 가리킨다. 질문 생성이 소형 모델에서 도는 것이므로, 평가 세트가 기준 미달을 알리면 `VERTEX_MODEL_LARGE`만 바꾼다 — 코드 변경은 필요 없다 (ADR-0011).

#### 자격증명이 잡히는지 확인

배포 전에, 그리고 "왜 목업 문장이 나오지" 싶을 때 순서대로 본다. **앞 단계가 통과해야
다음 단계가 의미가 있다.**

**1. 변수가 애플리케이션 프로세스까지 도달했는가**

셸에 export한 것과 컨테이너 안의 프로세스가 보는 것은 다르다. 절대 경로여야 한다 —
상대 경로는 프로세스의 작업 디렉터리 기준으로 열린다.

```bash
echo "${GOOGLE_APPLICATION_CREDENTIALS:-<미설정>}"
ls -l "$GOOGLE_APPLICATION_CREDENTIALS"
```

**2. 파일이 이 프로젝트의 키인가**

`private_key`는 출력하지 않는다. 길이만 본다.

```bash
jq '{type, project_id, client_email, private_key_len: (.private_key | length)}' \
  "$GOOGLE_APPLICATION_CREDENTIALS"
```

`type`이 `service_account`이고 `project_id`가 `cho-fam`이어야 한다. 프로젝트가 다르면
토큰은 정상적으로 나오지만 호출에서 403이 난다 — 2단계를 건너뛰면 3단계 통과를 보고
"자격증명은 되는데"라고 잘못 결론 내리게 된다.

**3·4. 토큰이 나오는가, 그 토큰으로 호출이 되는가**

```bash
pnpm --filter @ethos/core-api llm:check
```

설정·자격증명·호출을 나눠 보여 준다. 셋의 대응 방법이 다르기 때문이다.

| 증상 | 원인 |
|---|---|
| `✗ 설정` | `VERTEX_PROJECT_ID` 또는 `VERTEX_MODEL_LARGE` 미설정 |
| `✗ 자격증명: Could not load the default credentials` | 파일 경로가 틀렸거나 프로세스에 변수가 안 닿았다 (1단계) |
| `✗ 자격증명: invalid_grant` | 키가 삭제·비활성화됐거나 서버 시계가 어긋났다 |
| `✗ 호출: vertex 403` | 프로젝트 불일치(2단계) 또는 `roles/aiplatform.user` 미부여 |
| `✗ 호출: vertex 404` | 모델 이름이나 리전이 틀렸다 |
| `✗ 호출: vertex 429` | 할당량 초과 |
| `✗ 호출: ...MAX_TOKENS` | 사고 토큰이 출력 한도를 다 썼다 (ADR-0011) |

`GOOGLE_APPLICATION_CREDENTIALS`가 설정되어 있으면 gcloud 로그인 파일보다 **먼저**
쓰인다. 로컬에서 `gcloud auth application-default login`을 해도 안 먹는다면 이 변수가
남아 있는지부터 본다.

#### 키를 새로 만들 때

`cho-fam`의 서비스 계정에 `roles/aiplatform.user`를 부여하고 JSON 키를 발급한다.
조직 정책(`constraints/iam.disableServiceAccountKeyCreation`)으로 키 발급이 막혀 있으면
워크로드 아이덴티티 연합을 쓴다 — 애플리케이션 코드는 어느 쪽이든 같다.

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
# 1. PostgreSQL 18 + pgvector
sudo apt-get install -y postgresql-18 postgresql-18-pgvector

# 2. 클러스터 기동 (postgres 사용자로)
sudo -u postgres /usr/lib/postgresql/18/bin/initdb -D /var/lib/postgresql/ethos/data -U postgres --auth=trust
sudo -u postgres /usr/lib/postgresql/18/bin/pg_ctl -D /var/lib/postgresql/ethos/data -o '-p 55432' -l /var/lib/postgresql/ethos/pg.log start

# 3. 데이터베이스 생성 (ADR-0003: 두 저장소는 분리된다)
psql -h 127.0.0.1 -p 55432 -U postgres -c "CREATE DATABASE ethos_core;" -c "CREATE DATABASE ethos_community;"

# 4. 의존성과 설정
pnpm install
cp .env.example .env    # 저장소 루트. 포트를 55432로 맞춘다
                        # 앱 연결(*_APP_DATABASE_URL)은 사용자만 ethos_app으로 바꾼 것이다

# 5. 마이그레이션 (소유자 권한)
pnpm db:migrate

# 6. 테스트 (실제 DB에 붙는다. 시작 시 데이터를 비운다)
pnpm --filter @ethos/core-api test

# 7. 서버 기동
pnpm --filter @ethos/core-api dev
```

`pnpm db:reset`은 스키마를 통째로 비우고 다시 만든다. `NODE_ENV=production`에서는 거부된다.

## 주의

- **Community DB는 별도 인스턴스여야 한다.** 로컬에서 편의상 같은 클러스터의 다른 DB를 쓰지만, staging·prod에서 같은 인스턴스를 쓰면 ADR-0003의 분리 보장이 깨진다.
- 애플리케이션 DB 역할은 `ethos_app`이다. 이 역할에는 `credit_transactions`·`audit_events`에 대한 UPDATE/DELETE 권한이 없다(ADR-0002). 마이그레이션은 소유자 권한으로 돌리되, 애플리케이션 연결은 `ethos_app`으로 붙여야 원장 불변식이 실제로 강제된다.
