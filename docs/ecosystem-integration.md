# CHOFAM 생태계 연동 — ethos에 요구되는 것

> ethos 바깥에서 확정된 결정 중 **ethos가 해야 할 일**만 추린다. ethos 자체 설계와 충돌하면 [`ethos-architecture.md`](ethos-architecture.md)와 ADR이 우선하며, 충돌이 있으면 이 문서에 적는다(현재 없음).
> **기준일:** 2026-08-05

| 출처 | 결정 |
|---|---|
| [chofam 1차 구현 계획](https://github.com/hs9147/chofam/blob/main/docs/implementation-plan-b-self-hosted.md) | **자체 서버 1차 운영.** ethos는 B 환경 구성원 |
| [society 확정 결정서](https://github.com/hs9147/society-v26/blob/main/docs/society-confirmation.md) | ethos는 society C3 **자문 에이전트**. 소통은 **A2A** |
| [chofam ANS·A2A 설계](https://github.com/hs9147/chofam/blob/main/docs/ans-a2a-design.md) | ANS 이름 `ethos.decision.v1`(안) |
| [chofam 통합 구현 계획](https://github.com/hs9147/chofam/blob/main/docs/implementation-plan-build.md) | ethos 작업의 시점 |

---

## 1. 운영 인프라 선언이 사실과 다르다 — 즉시

`docker-compose.yml` 헤더:

> 운영은 AWS RDS다. 이 파일은 개발 편의용이며 배포에 쓰지 않는다.

**1차 운영은 자체 서버다.** 이 선언을 그대로 두면 실제 운영과 문서가 어긋난 채 진행된다.

**원칙 위반은 아니다.** [ADR-0003](adr/0003-separate-database-instances.md)이 요구하는 것은 *Core와 Community의 별도 인스턴스*이고, 컨테이너 2개는 그것을 만족한다. 문제는 형식이지 구조가 아니다.

다만 현재 compose를 그대로 배포할 수는 없다.

| 항목 | 현재 | 필요 |
|---|---|---|
| 비밀번호 | `POSTGRES_PASSWORD: dev` | 환경변수 주입 |
| 포트 | `55432`·`55433`·`56379` 호스트 노출 | 내부 전용(`expose`) |
| 백업 | 없음 | Core DB 백업 절차 — **PITR 복구 실증 전에는 실사용자 데이터를 넣지 않는다** |

→ **선언 개정 또는 배포용 compose 분리.** 둘 중 하나이며, 인프라 계획 I-2 단계 전에 필요하다.

**Redis는 손대지 않는다.** **ADR-0013**의 무영속 요구(`--save '' --appendonly no`, 볼륨 없음)는 자체 서버에서도 그대로다. 비기억 모드의 약속이 여기 달려 있다.

---

## 2. A2A 자문 에이전트 — society M2 전

### 2.1 ethos의 원칙이 이미 구조로 지켜지고 있다

society가 확정 시점에 ethos API를 점검하고 **판정을 반환하는 엔드포인트가 없음을 확인**했다.

| 엔드포인트 | 의미 |
|---|---|
| `POST /v1/sessions/:id/answers` | **사용자가** 답한다 |
| `GET /v1/sessions/:id/explanation` | 설명을 돌려준다 |
| `POST /v1/decision-cases/:id/commit` | **사용자가 자기 결정을 확정한다** |

society 아키텍처는 원래 Policy Gate의 가치 판정을 ethos에 위임하려 했으나, "답을 대신 내리지 않는다"와 충돌해 **판정 규칙을 society가 소유하고 ethos는 자문만** 하는 구조로 바뀌었다. **Policy Gate가 ethos를 호출할 방법 자체가 없다** — 이 상태를 유지하는 것이 ethos의 몫이다.

### 2.2 질문 FSM이 A2A Task 상태와 그대로 맞물린다

ethos는 답을 내지 않고 질문을 되돌려 준다. 그것이 A2A Task의 **`input-required`** 상태다 — 별도로 모델링할 것이 없다.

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
| 전송 바인딩 | JSON-RPC 2.0 (단일 호스트·저볼륨) |
| 호출 신원 | **사용자 대리(on-behalf-of)** — 사용자의 결정 세션이므로 자연스럽다. society D-11에서 확정 |

**mentor와 다르다.** mentor행은 무프로파일링 경계 때문에 서비스 신원이어야 하지만, ethos는 사용자의 결정 케이스를 다루므로 사용자 신원이 필요하다. **경로마다 다르다는 것이 D-11의 핵심이다.**

### 2.4 완료 기준은 카드 게시가 아니다

**Task 왕복 성공**이 기준이다 — society가 질문을 받고 답을 보내 `completed`까지 가는 것. 카드만 올리고 프로토콜이 동작하지 않는 사례가 흔하다.

---

## 3. 신원 연합 — Phase 2

생태계가 **독립 발급자(초기 Dex) + 각 제품이 `(issuer, sub)` → `user_id` 매핑 보유**로 확정했다. 어느 앱도 계정을 소유하지 않는다.

ethos에는 `auth/identity-provider.ts` 심(seam)이 이미 있으므로 **그 자리에 Dex 검증을 끼우는 작업**이다. 자체 사용자 테이블을 없애는 것이 아니라, 외부 발급자의 `(iss, sub)`를 기존 `user_id`에 매핑하는 행이 하나 생긴다.

> **이 매핑이 전환 비용을 없앤다.** 발급자를 나중에 바꿔도(Dex → 다른 IdP) 각 제품의 `user_id`는 그대로다. 사용자가 0일 때가 가장 싸다.

---

## 4. terra 집계 제공 — T-M4, 미확정

terra가 `metrics` 모듈을 후보 표면으로 식별했으나 **"terra에게 준다"고 합의된 적이 없다.** 표면이 있다는 것과 제공 계약이 있다는 것은 다르다.

심사 기준은 terra P-3 — **원천 저장소의 기존 경계가 관측 요구보다 우선한다.** ethos의 Core/Community 분리(ADR-0003)와 비기억 모드(ADR-0013·ADR-0006)가 그 경계다. 결정 시점은 T-M4 착수 전이다.

---

## 5. 작업 요약

| # | 작업 | 시점 |
|---|---|---|
| 1 | compose 운영 선언 개정 또는 배포용 분리 (§1) | **인프라 I-2 전** |
| 2 | `dev` 비밀번호·호스트 포트 노출 정리 (§1) | **인프라 I-2 전** |
| 3 | Core DB 백업 절차 (§1) | **PITR 실증 전 = 데이터 축적 전** |
| 4 | Agent Card + A2A 엔드포인트 (§2) | society M2 전 |
| 5 | Dex 연동 — `identity-provider.ts` (§3) | Phase 2 |
| 6 | terra 집계 제공 여부 결정 (§4) | T-M4 전 |
