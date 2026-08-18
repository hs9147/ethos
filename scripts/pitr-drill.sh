#!/usr/bin/env bash
#
# PITR 복구 리허설.
#
# **실사용자 데이터를 넣기 전에 이것이 한 번 통과해야 한다** (업무지시서 E-3).
# 백업이 있다는 것과 복구가 된다는 것은 다르고, 복구가 됐다는 것과 내용이 읽힌다는
# 것은 또 다르다. 이 스크립트는 셋째까지 확인한다.
#
# 통과 기준 셋.
#
#   1. 빈 디렉터리에서 복구가 완료된다
#   2. **목표 시각 이후의 데이터는 없다** — 시점 복구가 실제로 걸렸다는 증거다
#   3. **복호화된 평문이 나온다** (생태계 K2) — 행 수가 맞는 것으로는 통과시키지 않는다.
#      암호화 컬럼이 20개인 저장소에서 키 없는 복구는 "성공"하면서 아무것도 돌려주지
#      않는다
#
# 여기서 확인하지 않는 것: **Community의 복구 시점이 Core를 앞서지 않을 것**(R-3).
# 두 클러스터의 목표 시각을 고르는 문제라 리허설이 아니라 절차의 몫이다 —
# docs/runbook/backup.md "두 DB를 함께 되돌린다"를 본다.
#
#   ./scripts/pitr-drill.sh
#
# 실제 백업본이 아니라 **격리된 클러스터를 새로 만들어** 돌린다. 개발 DB를 건드리지
# 않으며, 확인하는 것은 절차와 도구 배선이지 특정 백업본의 건강이 아니다.

set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE=/var/lib/postgresql/drill
# 확정판은 **PostgreSQL 18**이다(주관자 확정 `PG-1`). 판을 고정하면 18이 없는
# 기계에서 드릴이 **실패하는 것이 아니라 시작되지 않는다** — terra가 같은 자리에서
# 먼저 걸렸다. 없으면 설치된 것 중 가장 높은 판으로 돌되 **무엇으로 돌았는지 찍는다.**
# PITR은 base backup과 WAL이 같은 메이저 판이어야 하므로, 어느 판에서 통과했는지가
# 결과만 보고는 알 수 없는 것이 특히 나쁘다.
PG_WANT=${PG_WANT:-18}
if [ -z "${PGBIN:-}" ]; then
  if [ -d "/usr/lib/postgresql/$PG_WANT/bin" ]; then
    PGBIN=/usr/lib/postgresql/$PG_WANT/bin
  else
    PGBIN=$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)
  fi
fi
if [ -z "$PGBIN" ] || [ ! -x "$PGBIN/initdb" ]; then
  echo "PostgreSQL 실행 파일을 찾지 못했다: ${PGBIN:-/usr/lib/postgresql/$PG_WANT/bin}" >&2
  exit 1
fi
if [ "$PGBIN" != "/usr/lib/postgresql/$PG_WANT/bin" ]; then
  echo "경고: PostgreSQL $PG_WANT가 없어 $PGBIN 으로 돈다." >&2
  echo "      이 결과는 $PG_WANT 에서의 PITR 통과를 증명하지 않는다(INFRA-3)." >&2
fi
PORT_PRIMARY=55901
PORT_RESTORED=55902
SECRET='복구되어야 하는 결정문이다'

as_postgres() { su postgres -c "$1"; }

cleanup() {
  as_postgres "$PGBIN/pg_ctl -D $BASE/primary -m immediate stop" >/dev/null 2>&1 || true
  as_postgres "$PGBIN/pg_ctl -D $BASE/restored -m immediate stop" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "── 준비 ────────────────────────────────────────────────"
cleanup
rm -rf "$BASE"
mkdir -p "$BASE"/{archive,backup}
chown -R postgres:postgres "$BASE"

as_postgres "$PGBIN/initdb -D $BASE/primary -U postgres" >/dev/null
as_postgres "cat >> $BASE/primary/postgresql.conf" <<CONF
port = $PORT_PRIMARY
wal_level = replica
archive_mode = on
archive_command = 'test ! -f $BASE/archive/%f && cp %p $BASE/archive/%f'
CONF
as_postgres "$PGBIN/pg_ctl -D $BASE/primary -l $BASE/primary.log start" >/dev/null
sleep 2
PRIMARY_URL="postgres://postgres@127.0.0.1:$PORT_PRIMARY/postgres"

# 기저 백업을 **데이터를 넣기 전에** 뜬다. 그래야 복구가 WAL 재생을 실제로 거친다 —
# 백업 이후의 변경을 되살리지 못하면 PITR이 아니라 그냥 스냅샷 복원이다.
echo "── 기저 백업 ──────────────────────────────────────────"
as_postgres "$PGBIN/pg_basebackup -h 127.0.0.1 -p $PORT_PRIMARY -U postgres -D $BASE/backup -X stream" >/dev/null
echo "  완료"

echo "── 데이터 ─────────────────────────────────────────────"
CIPHERTEXT="$(cd "$REPO" && pnpm --silent --filter @ethos/core-api exec tsx "$REPO/apps/core-api/scripts/pitr-encrypt.ts" "$SECRET")"
psql "$PRIMARY_URL" -q <<SQL
CREATE TABLE drill (id int PRIMARY KEY, secret_enc bytea NOT NULL);
INSERT INTO drill VALUES (1, '$CIPHERTEXT'::bytea);
SQL
sleep 1
TARGET="$(psql "$PRIMARY_URL" -tAc "SELECT now()")"
sleep 1
# 목표 시각 이후의 변경. 복구본에 이게 남아 있으면 시점이 무시된 것이다.
psql "$PRIMARY_URL" -q -c "INSERT INTO drill VALUES (2, '\\x00'::bytea);"
psql "$PRIMARY_URL" -q -c "SELECT pg_switch_wal();" >/dev/null
sleep 2
echo "  목표 시각: $TARGET (이전 1행, 이후 1행)"

echo "── 복구 ───────────────────────────────────────────────"
as_postgres "$PGBIN/pg_ctl -D $BASE/primary -m fast stop" >/dev/null
as_postgres "cp -r $BASE/backup $BASE/restored"
as_postgres "chmod 700 $BASE/restored"
as_postgres "cat >> $BASE/restored/postgresql.conf" <<CONF
port = $PORT_RESTORED
archive_mode = off
restore_command = 'cp $BASE/archive/%f %p'
recovery_target_time = '$TARGET'
recovery_target_action = 'promote'
CONF
as_postgres "touch $BASE/restored/recovery.signal"
as_postgres "$PGBIN/pg_ctl -D $BASE/restored -l $BASE/restored.log start" >/dev/null

RESTORED_URL="postgres://postgres@127.0.0.1:$PORT_RESTORED/postgres"
for _ in $(seq 1 30); do
  if psql "$RESTORED_URL" -tAc "SELECT NOT pg_is_in_recovery()" 2>/dev/null | grep -q t; then break; fi
  sleep 1
done
psql "$RESTORED_URL" -tAc "SELECT NOT pg_is_in_recovery()" | grep -q t || {
  echo "✗ 복구가 끝나지 않았다. $BASE/restored.log를 본다"; exit 1;
}
echo "  복구 완료 (빈 디렉터리 → 기저 백업 → WAL 재생 → promote)"

echo "── 판정 ───────────────────────────────────────────────"
(cd "$REPO" && pnpm --silent --filter @ethos/core-api exec tsx "$REPO/apps/core-api/scripts/pitr-verify.ts" "$RESTORED_URL" "$SECRET")

# 판정이 진짜인지 확인한다. **항상 통과하는 검사는 아무것도 증명하지 않는다** —
# 키를 뗐을 때 반드시 실패해야 K2("복호화된 평문이 나오는 것")가 의미를 갖는다.
#
# **무엇을 떼는가가 축이다.** `KMS_KEY_NAME`이 있으면 리허설이 KMS 축으로 돌았으므로
# **KMS 접근**을 뗀다(`G-1` ②). 없으면 로컬 키를 바꾼다 — 그때 증명되는 것은
# "판정이 키를 본다"까지이고 **감싼 키가 실제로 감싸져 있다는 것은 아니다.**
verify_fails_without() {  # 설명, 환경변수 지정...
  local what="$1"; shift
  if (cd "$REPO" && env "$@" pnpm --silent --filter @ethos/core-api exec tsx \
        "$REPO/apps/core-api/scripts/pitr-verify.ts" "$RESTORED_URL" "$SECRET") >/dev/null 2>&1; then
    echo "✗ $what 통과했다 — 이 리허설은 무효다"
    exit 1
  fi
  echo "✓ $what 통과하지 않는다"
}

if [ -n "${KMS_KEY_NAME:-}" ]; then
  # ① KMS를 못 쓰면 평문이 나오지 않는다.
  verify_fails_without "KMS 접근을 떼면" GOOGLE_APPLICATION_CREDENTIALS=/dev/null

  # ② 감싼 값 자체는 키가 아니다. 이것이 통과하면 `FIELD_KEY_WRAPPED`에 든 것이
  #    **감싸지 않은 평문 키**라는 뜻이고, 그러면 ①의 "평문이 나온다"는 KMS를
  #    증명하지 않는다 — 고정 문자열에서 파생한 키로도 통과했을 것이다.
  verify_fails_without "감싼 값을 그대로 키로 쓰면" \
    KMS_KEY_NAME= FIELD_ENCRYPTION_KEY="${FIELD_KEY_WRAPPED:-}"

  echo ""
  echo "리허설 통과 (KMS 축). 이 결과를 docs/runbook/releases.md에 날짜와 함께 기록한다."
  echo ""
  echo "**G-1은 운영 백업본에서 돌린 결과로 닫는다.** 이 실행은 격리된 클러스터를"
  echo "새로 만들어 절차와 배선을 확인한 것이다 — 특정 백업본의 건강이 아니다."
else
  OTHER_KEY="$(head -c 32 /dev/urandom | base64 -w0)"
  verify_fails_without "다른 키로는" FIELD_ENCRYPTION_KEY="$OTHER_KEY"

  echo ""
  echo "리허설 통과 (로컬 키 축). 이 결과를 docs/runbook/releases.md에 날짜와 함께 기록한다."
  echo ""
  echo "경고: KMS_KEY_NAME이 없어 로컬 키로 돌았다." >&2
  echo "      **이 결과는 G-1을 충족하지 않는다** — G-1이 보는 것은 KMS 축이다(IR-6)." >&2
fi
