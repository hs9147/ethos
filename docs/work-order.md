# 업무지시서 — ethos

> **인프라 I-2 단계를 ethos가 막고 있다.** compose가 배포용이 아니라고 스스로 선언하고 있어, 그 정리가 자체 서버 기동의 선행 조건이다.
> **기준일:** 2026-08-05
> **근거:** [생태계 연동](ecosystem-integration.md) · [chofam 통합 구현 계획](https://github.com/hs9147/chofam/blob/main/docs/implementation-plan-build.md)

---

## 0. 작업 요약

| # | 작업 | 착수 조건 | 완료 시점 | 차단하는 것 |
|---|---|---|---|---|
| **E-1** | **compose 운영 선언 개정 또는 배포용 분리** | 없음 | **인프라 I-2 전** | **I-2 → 전체 일정** |
| **E-2** | **`dev` 비밀번호·호스트 포트 노출 정리** | E-1 | **인프라 I-2 전** | I-2 |
| **E-3** | **Core DB 백업 절차** | E-1 | **PITR 실증 전** | **데이터 축적** |
| E-4 | Agent Card + A2A 엔드포인트 | 없음 | **society M2 전** | **society S-7** |
| E-5 | Dex 연동 — `identity-provider.ts` | 없음 | 인프라 Phase 2 | 계정 일원화 |
| E-6 | terra 집계 제공 여부 결정 | 없음 | T-M4 전 | terra T-8 |

---

## 1. 인프라 I-2 전 — E-1 · E-2 · E-3

### E-1 운영 선언이 사실과 다르다

`docker-compose.yml` 헤더:

> 운영은 AWS RDS다. 이 파일은 개발 편의용이며 배포에 쓰지 않는다.

**1차 운영은 자체 서버다.** 이 선언을 그대로 두면 실제 운영과 문서가 어긋난 채 진행된다.

**원칙 위반은 아니다.** [ADR-0003](adr/)이 요구하는 것은 *Core와 Community의 별도 인스턴스*이고, 컨테이너 2개는 그것을 만족한다. **문제는 형식이지 구조가 아니다.**

- → **완료:** 선언 개정 **또는** 배포용 compose 분리 중 하나가 선택되고 문서에 반영됨

### E-2 개발용 설정 정리

| 항목 | 현재 | 필요 |
|---|---|---|
| 비밀번호 | `POSTGRES_PASSWORD: dev` | **환경변수 주입** |
| Core DB 포트 | `55432` 호스트 노출 | 내부 전용(`expose`) |
| Community DB 포트 | `55433` 호스트 노출 | 내부 전용 |
| Redis 포트 | `56379` 호스트 노출 | 내부 전용 |

- → **완료:** 호스트에서 `psql -h localhost -p 55432`가 **연결되지 않음**. 앱은 정상 기동

### E-3 Core DB 백업 절차

**PITR 복구 실증이 실사용자 데이터 투입의 게이트다.** mentor는 WAL 아카이빙이 이미 있으나 ethos는 없다.

- → **완료:** **빈 디렉터리에서 복구를 1회 실제로 수행**하고 특정 시점 데이터가 나오는 것을 확인. 아카이브 사본이 **같은 기계 밖**에 있음

### Redis는 손대지 않는다

[ADR-0006](adr/)의 무영속 요구(`--save '' --appendonly no`, 볼륨 없음)는 자체 서버에서도 그대로다. **비기억 모드의 약속이 여기 달려 있다.**

- → **검증:** `redis-cli CONFIG GET save`가 **빈 값**

---

## 2. society M2 전 — E-4 Agent Card + A2A

### 2.1 ethos의 원칙이 이미 구조로 지켜지고 있다 — 이 상태를 유지한다

society가 확정 시점에 ethos API를 점검하고 **판정을 반환하는 엔드포인트가 없음을 확인**했다.

| 엔드포인트 | 의미 |
|---|---|
| `POST /v1/sessions/:id/answers` | **사용자가** 답한다 |
| `GET /v1/sessions/:id/explanation` | 설명을 돌려준다 |
| `POST /v1/decision-cases/:id/commit` | **사용자가 자기 결정을 확정한다** |

society는 원래 Policy Gate의 가치 판정을 ethos에 위임하려 했으나 "답을 대신 내리지 않는다"와 충돌해, **판정 규칙을 society가 소유하고 ethos는 자문만** 하는 구조로 바뀌었다.

> **A2A 표면에도 판정 반환 skill을 만들지 않는다.** Policy Gate가 ethos를 호출할 방법이 없는 현재 상태를 유지하는 것이 ethos의 몫이다.

### 2.2 질문 FSM이 A2A Task 상태와 그대로 맞물린다

**별도로 모델링할 것이 없다.** ethos가 질문을 되돌려 주는 것이 A2A의 **`input-required`** 상태다.

```
society Agent Gateway ──message/send──> ethos
                      <──input-required(질문)──
                      ──message/send(답변)───>
                      <──completed(explanation)──
```

`questions/fsm.ts`·`stages.ts`의 단계형 상태 기계가 하나의 Task 안에서 왕복한다.

### 2.3 표면

| 항목 | 값 |
|---|---|
| ANS 이름(안) | `ethos.decision.v1` |
| Agent Card | `/.well-known/agent-card.json` (A2A **v1.0.1**) |
| skill | 결정 세션 자문 — 기준·가정 명료화 질문 |
| 전송 바인딩 | JSON-RPC 2.0 |
| **호출 신원** | **사용자 대리(on-behalf-of)** — 사용자의 결정 세션이므로 |

**mentor와 다르다.** mentor행은 무프로파일링 경계 때문에 서비스 신원이어야 하지만 ethos는 사용자의 결정 케이스를 다루므로 사용자 신원이 필요하다. **경로마다 다르다는 것이 D-11의 핵심이다.**

- → **완료: Task 왕복 성공** — 카드 게시가 아니다

---

## 3. Phase 2 — E-5 Dex 연동

생태계가 **독립 발급자(초기 Dex) + 각 제품이 `(issuer, sub)` → `user_id` 매핑 보유**로 확정했다. **어느 앱도 계정을 소유하지 않는다.**

`auth/identity-provider.ts` 심(seam)이 이미 있으므로 **그 자리에 Dex 검증을 끼우는 작업**이다. 자체 사용자 테이블을 없애는 것이 아니라, 외부 발급자의 `(iss, sub)`를 기존 `user_id`에 매핑하는 행이 하나 생긴다.

> **이 매핑이 전환 비용을 없앤다.** 발급자를 나중에 바꿔도 각 제품의 `user_id`는 그대로다. **사용자가 0일 때가 가장 싸다.**

- → **완료:** 같은 Dex 토큰으로 mentor·ethos·society에 각각 로그인하고, 매핑이 동일 `(iss, sub)`를 가리킴

---

## 4. T-M4 전 — E-6 terra 집계 제공

terra가 `metrics` 모듈을 후보 표면으로 식별했으나 **"terra에게 준다"고 합의된 적이 없다.** 표면이 있다는 것과 제공 계약이 있다는 것은 다르다.

**심사 기준은 terra P-3** — 원천 저장소의 기존 경계가 관측 요구보다 우선한다. ethos의 경계는 Core/Community 분리(ADR-0003)와 비기억 모드(ADR-0006)다.

- → **완료:** 제공 여부와 범위가 결정되고 문서화됨. **거절도 유효한 결론이다**

---

## 5. 하지 말 것

| # | 금지 | 근거 |
|---|---|---|
| 1 | **판정을 반환하는 A2A skill을 만들지 않는다** | 제품 원칙 — 답을 대신 내리지 않는다 |
| 2 | **Redis에 영속화를 켜지 않는다** | ADR-0006. 비기억 모드의 약속 |
| 3 | **Core와 Community를 한 인스턴스에 두지 않는다** | ADR-0003 |
| 4 | **결정 데이터가 커뮤니티 피드로 흐르는 경로를 만들지 않는다** | 설계 원칙 1 — 코드가 아니라 구조 수준에서 존재하지 않아야 한다 |
| 5 | **terra에 개인 단위 데이터를 제공하지 않는다** | terra P-1 |

---

## 6. 결정 필요

| # | 항목 | 시점 |
|---|---|---|
| **E-1** | compose 선언 개정 vs 배포용 분리 | **I-2 전** |
| E-6 | terra 집계 제공 여부·범위 | T-M4 전 |
| D-11 | 호출 신원 — ethos는 사용자 대리 | society M2 전 |
