# 배포

기준: **이 문서대로 따라 하면 팀의 아무나 배포할 수 있어야 한다.** 실제 배포 중 문서와
현실이 다르면 그 자리에서 문서를 고친다.

## 배포 전 체크리스트

- [ ] CI가 초록 (`.github/workflows/ci.yml` — 마이그레이션·타입·테스트·역할 권한·배치 멱등성)
- [ ] 마이그레이션이 있다면 `docs/ethos-data-model.md`가 같은 PR에서 갱신됨 (개발 원칙 §4)
- [ ] API가 바뀌었다면 `docs/ethos-api-spec.md` 갱신됨
- [ ] 구조·보안·비용에 영향 있는 결정이면 ADR 기록됨
- [ ] 사용자 동작이 바뀌면 `docs/manual/` 갱신됨
- [ ] `ETHOS_LLM=vertex`라면 `pnpm --filter @ethos/core-api llm:check`가 통과함
- [ ] Redis 영속화가 꺼져 있음 (`redis-cli config get save appendonly`) — 비기억 원문이 디스크에 남지 않아야 한다 (ADR-0013)
- [ ] 롤백 방법을 확인함 (아래 "되돌릴 수 있는가")

## 환경별 절차

환경 변수와 로컬 세팅은 [environments.md](environments.md) 참조.

### staging

```bash
git checkout main && git pull
pnpm install --frozen-lockfile
pnpm -r build                      # 타입 검사
CORE_DATABASE_URL=<staging-owner> COMMUNITY_DATABASE_URL=<staging-owner> pnpm db:migrate
# 애플리케이션 배포 (컨테이너 이미지 교체)
```

### prod

staging에서 최소 하루 이상 돌린 리비전만 올린다. 승인자 한 명 이상이 체크리스트를
확인한 뒤 진행한다.

```bash
# 1. 마이그레이션 (소유자 자격증명)
CORE_DATABASE_URL=<prod-owner> COMMUNITY_DATABASE_URL=<prod-owner> pnpm db:migrate

# 2. 애플리케이션 (ethos_app 자격증명)
#    CORE_APP_DATABASE_URL / COMMUNITY_APP_DATABASE_URL을 반드시 준다.
#    소유자 URL로 붙으면 원장 추가 전용이 강제되지 않는다.

# 3. 확인
curl -sf https://<host>/v1/community/today >/dev/null && echo ok
```

## 마이그레이션 순서

**스키마 먼저, 애플리케이션 나중.** 새 코드는 옛 스키마에서 돌지 않지만 옛 코드는
대체로 새 스키마에서 돈다. 컬럼을 지우거나 이름을 바꾸는 변경은 두 단계로 나눈다:
먼저 추가하고 코드를 배포한 뒤, 다음 배포에서 옛 컬럼을 지운다.

## 자격증명 분리

| 용도 | 역할 | 이유 |
|---|---|---|
| 마이그레이션 | 소유자 | DDL이 필요하다 |
| 배치 | 소유자 | 법정 보존 이관 후 원장을 지워야 한다 |
| 애플리케이션 | `ethos_app` | 원장·감사를 고칠 수 없어야 한다 (0013) |

앱을 소유자로 붙이면 아무 오류 없이 잘 돌아간다 — 그래서 위험하다. 불변식이 조용히
사라진다. CI의 "앱 역할 권한 검증" 단계가 이걸 지킨다.

## 되돌릴 수 있는가

배포 전에 스스로 답해야 하는 질문이다. 자세한 절차는 [rollback.md](rollback.md).

## 배포 후

- `docs/runbook/releases.md`에 한 줄 남긴다 (날짜·태그·주요 변경·마이그레이션 유무·배포자)
- 첫 10분간 오류율과 `reconcile-wallets` 결과를 확인한다
- 사용자 공지가 필요한 변경이면 공지문을 발행한다
