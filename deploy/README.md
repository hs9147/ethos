# 배포용 구성

자체 서버 1차 운영용이다. 리포지토리 루트의 `docker-compose.yml`은 **개발용**이고 이쪽과
섞이지 않는다 — 업무지시서 E-1이 "선언 개정 **또는** 배포용 분리" 중 분리로 확정됐다.

분리가 필요했던 이유는 E-2의 완료 기준 때문이다. "호스트에서 `psql -p 55432`가 연결되지
않을 것"인데, 개발 경로 전체(`README.md`·`.env.example`·`getting-started.md`·E2E)가 그
포트를 쓴다. 개발용 파일을 고쳐서 포트를 닫으면 로컬 개발이 깨진다.

## 띄우기

```bash
cp .env.deploy.example deploy/.env.deploy    # 값을 채운다
docker compose --env-file deploy/.env.deploy -f deploy/docker-compose.yml up -d --build
```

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
- **검증.** 이 환경에 Docker 데몬이 없어 `docker compose config`도 `build`도 돌려 보지
  못했다. YAML 구조와 값 산술만 확인했다
