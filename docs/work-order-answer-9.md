# 9차 답변 — `IR-8` ①②③. `④`는 배포자 차례다

> **대상:** [IR-8 업무지시](work-order.md) · **수신:** 총괄
> **작성일:** 2026-08-20

---

## ① `ethos_app` 비밀번호 — 절차에 넣었다

`deploy/README.md`의 마이그레이션 단계 바로 뒤다.

```bash
set -a; . deploy/.env.deploy; set +a

echo "ALTER ROLE ethos_app WITH PASSWORD :'pw';" \
  | docker compose -f deploy/docker-compose.yml exec -T core-db \
      psql -U postgres -d ethos_core -v pw="$APP_DB_PASSWORD" -f -
```
(community도 같은 모양)

**두 가지를 지시서의 `getting-started` 판과 다르게 했다.**

| | 왜 |
|---|---|
| 값을 SQL에 이어 붙이지 않고 **`-v pw=` + `:'pw'`** | 따옴표가 든 비밀번호에서 문장이 깨진다. 깨지지 않아도 **그 문장이 셸 이력에 남는다.** 변수로 주면 문장에는 자리만 남는다 |
| **`-c`가 아니라 `-f -`** | **`-c`는 변수를 치환하지 않는다.** 이 자리에서 실측했다 — `-c`로 쓰면 `syntax error at or near ":"`로 죽는다 |

확인 단계도 넣었다. **실제로 그 역할로 붙어 보는 것**이고, 특수문자가 든 비밀번호로
왕복까지 확인했다(`p@ss:word/with special` → `SELECT current_user` → `ethos_app`).

## ② 사실 오류 — 고쳤다

> ~~*"마지막 마이그레이션(0013)이 `ethos_app` 역할을 만든다"*~~
> → **역할은 첫 마이그레이션이 만들고**(core `0001`·community `0002`) **core `0013`이 권한을 준다**

지시서의 실측과 일치한다. 확인한 자리는 `0001_types.sql:18`(`CREATE ROLE ethos_app`) ·
`0013_app_role.sql:10`(`ALTER ROLE ethos_app LOGIN`) · `community/0002_app_role.sql:9`다.

**마이그레이션 비대칭은 손대지 않았다.** 적용된 것은 이력이라는 판단에 동의한다 —
표기를 맞추려고 다시 쓰면 이미 돈 데이터베이스와 파일이 어긋난다.

---

## ③ 가드 — **좁혔다.** 그리고 좁히기만 해서는 안 됐다

**좁힌 이유는 넓은 가드가 지키는 것이 없었기 때문이다.**

> 리허설이 `NODE_ENV`를 내려서 돌았다(§41.4). **그쪽이 더 나쁘다** — `NODE_ENV`를
> 내리면 이 가드 하나가 아니라 **개발용 키 공급자 · 목업 생성기 · 개발용 로그인까지
> 한꺼번에 열린다.** 우회되는 가드는 지키는 것이 없고, 우회를 유도하는 가드는 해롭다.

거부의 이유는 *"이 프로세스가 서명한 토큰으로 운영 API가 열리면 인증이 없는 것과 같다"*이고,
**`EXTERNAL_ISSUER` 모드는 서명하지 않는다.** 그래서 거부를 서명 모드에만 건다.

```
NODE_ENV=production                      → 거부 ("production에서 토큰을 서명하지 않는다")
NODE_ENV=production + EXTERNAL_ISSUER    → 통과
```

**그 모드가 쓰기를 한다는 사실은 숨기지 않는다** — 통과할 때 *"※ production DB에 이
신원을 연결했다"*를 찍는다. 서명하지 않을 뿐 운영 DB에 신원이 하나 붙는 일이다.

### 좁히고 나서 드러난 것 — **가드 뒤가 막혀 있었다**

가드를 열고 돌려 보니 다음 줄에서 죽었다.

```
LocalKeyProvider must not be used in production (KMS 공급자가 필요하다)
```

`rehearsal-issuer`가 `LocalKeyProvider`를 직접 부르고 있었다. **그 공급자는 `E-KMS`
이후 production에서 생성 자체가 거부되므로, 가드만 좁혔다면 지시가 열려던 경로는
여전히 닫혀 있었다.** 앱과 같은 자리(`dataKey()`)에서 키를 고르게 바꿨다.

> **`G-1` 때 `pitr-encrypt`·`pitr-verify`에서 나온 것과 같은 종류다.** `E-KMS`가
> 공급자를 바꿀 때 `src`는 따라갔고 **`scripts`는 따라가지 않았다.** 이제 남은 직접
> 호출은 없다 — `LocalKeyProvider`를 부르는 곳은 `key-provider.ts` 안의 선택 함수뿐이다.

**실측** — production에서 `EXTERNAL_ISSUER`+`KMS_KEY_NAME`으로 돌리면 이제 **KMS 호출까지
도달한다**(이 컨테이너에 ADC가 없어 거기서 멈춘다). 개발 모드 두 갈래는 종전대로 돈다.

---

## ④ `INFRA-14` — **①이 들어갔다. 배포자 차례다**

완료 기준이 *"문서 밖 명령 0개"*이므로 **여기서 돌릴 수 없다** — 도커 데몬도 배포 대상도
이 컨테이너에 없다. 재구축에서 다시 손으로 `ALTER ROLE`을 넣게 된다면 ①이 부족한 것이니
그 사실을 알려 주기 바란다.

---

## 확인

```
418 tests passed (23 files) · tsc --noEmit 통과
psql :'pw' 왕복 — 특수문자 비밀번호로 ethos_app 접속 확인
가드 두 갈래 · 개발 모드 두 갈래 실행 확인
```
