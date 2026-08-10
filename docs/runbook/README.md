# Ethos 런북

운영자를 위한 배포·운영 매뉴얼. 구성과 작성 규칙은 `docs/dev-principles.md` §5를 따른다.

**기준: 이 디렉터리의 문서대로 따라 하면 팀의 아무나 배포·롤백·장애 대응을 할 수 있어야 한다.** 실제 작업 중 문서와 현실이 다르면 그 자리에서 문서를 고친다. 런북 없이 배포되는 기능은 없다.

| 파일 | 내용 | 상태 |
|---|---|---|
| [`deploy.md`](deploy.md) | 환경별 배포 절차, 배포 전 체크리스트, 자격증명 분리 | 작성됨 |
| [`rollback.md`](rollback.md) | 롤백 절차·판단 기준, 되돌릴 수 없는 것 | 작성됨 |
| [`environments.md`](environments.md) | 환경 변수·시크릿 키 목록(값 제외), 환경별 차이 | 작성됨 |
| `incidents.md` | LLM 장애(폴백), PG 웹훅 유실(재대사), DB 장애 대응 | 미작성 — 해당 기능 구현 시 |
| [`batch-jobs.md`](batch-jobs.md) | 보존·만료·대사 배치 목록과 수동 재실행 절차 | 작성됨 |
| [`security-checklist.md`](security-checklist.md) | 보안 점검표 (자동 검증 / 사람 확인 / 미구현 구분) | 작성됨 |
| [`oncall-checklist.md`](oncall-checklist.md) | 일일·주간 점검(지갑 대사, 신고 큐, 안전 이벤트) | 작성됨 |
| [`backup.md`](backup.md) | 백업 범위·PITR 복구 절차·리허설 | 작성됨 — **운영 백업본 실증은 미완(E-3)** |
| [`a2a-rehearsal.md`](a2a-rehearsal.md) | A2A 왕복 리허설 절차 (IR-1). 발급자 역할 포함 | 작성됨 — 로컬 왕복 확인 |
| [`releases.md`](releases.md) | 배포 기록 (날짜·태그·변경·마이그레이션·배포자) | 작성됨 — 기록은 첫 배포부터 |

사용자 매뉴얼은 `docs/manual/`에 두며, 사용자 노출 기능의 출시 PR에서 작성한다.
