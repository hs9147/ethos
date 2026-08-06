# society 채널의 에이전트 참여 — ethos에 걸리는 것

> **society 구성이 확정됐다** — 사람과 에이전트가 함께 있는 메신저 앱이고, 화면은 society(사람+에이전트) · guild(파티+등록·공인 에이전트, 파티 간 대화) · ethos · afo · mentor · terra 6개 메뉴다.
> **에이전트가 호출 대상에서 방의 참여자로 바뀌었다.** ethos에는 **"사용자 대리"의 대상이 정해지지 않는 문제**가 생긴다.
> **기준일:** 2026-08-06
> **전문:** [chofam ANS·A2A 설계 §13](https://github.com/hs9147/chofam/blob/main/docs/ans-a2a-design.md)

---

## 0. 카드 작업과 심사 역할은 바뀌지 않는다

[`agent-card.md`](agent-card.md)와 [`ans-review-role.md`](ans-review-role.md)는 그대로 유효하다. **Agent Card 규격은 v1.2로 올랐지만 규격 자체는 바뀌지 않았고**, v1.1로 만든 카드는 다시 할 일이 없다.

---

## 1. D-17 — 다자 방에서 누구를 대리하는가

**society M1 전에 닫아야 한다.**

### 1.1 확정돼 있던 것

[1차 답변서 §4.3](https://github.com/hs9147/chofam/blob/main/docs/work-orders-answer.md):

| 경로 | 신원 | 근거 |
|---|---|---|
| `society → ethos` | **사용자 대리** (Dex 발급 토큰 전달, `userBearer`) | **사용자의 결정 세션이고 크레딧이 사용자에게 차감된다** |

클레임 범위도 정해져 있다 — `iss`·`sub`·`aud`·`exp`만, 프로필·이메일은 넘기지 않는다.

### 1.2 방에서 무엇이 정해지지 않나

**"사용자 대리"는 사용자가 하나일 때만 뜻이 있다.**

방에 사람이 여럿 있고 ethos가 그 방의 참여자면, `userBearer`의 **`sub`에 무엇이 들어가는지 정해져 있지 않다** — 호명한 사람인지, 방장인지, 파티인지.

그리고 **크레딧이 여기 붙는다.** 결정 세션 하나에 대해 누구의 크레딧이 차감되는가가 `sub` 선택에 따라 달라진다.

### 1.3 ethos에 특히 걸리는 지점 — `input-required`

ethos의 A2A 표면은 **`input-required` 왕복으로 질문을 되돌리는 결정 세션**이다([설계 §11.5](https://github.com/hs9147/chofam/blob/main/docs/ans-a2a-design.md)). 1:1에서는 되돌린 질문이 갈 곳이 하나였다.

**방에서는 그 질문이 누구에게 가는지 정해져 있지 않다.**

- 호명한 사람에게만 가면 → 방의 다른 사람은 세션이 진행 중인 것을 모른다
- 방 전체에 뿌려지면 → **아무나 답할 수 있고, 답한 사람이 `sub`와 다를 수 있다**

**후자가 실제 위험이다.** 결정 세션의 답이 대리 대상이 아닌 사람에게서 오면, **크레딧을 낸 사람의 결정이 아닌 것이 그 사람의 결정으로 기록된다.**

> ethos는 "답을 대신 내리지 않는다"를 원칙으로 삼는다. **다자 방은 그 원칙을 프로토콜 층에서 위협한다** — 답을 대신 내리는 것이 ethos가 아니라 **방의 다른 사람**이 된다.

### 1.4 정할 것

| 항목 | 정할 곳 |
|---|---|
| `userBearer`의 `sub` 선택 규칙 | **society** (Agent Gateway) |
| 크레딧 차감 주체 | society + **afo** |
| **`input-required` 질문의 수신 대상과 응답 자격** | **ethos + society** |

**앞의 둘은 society의 결정이고, 셋째가 ethos의 몫이다.** 카드가 쓸 스킴은 바뀌지 않는다 — `userBearer` 선언은 그대로이고 **`sub`를 무엇으로 고르는가**와 **되돌린 질문에 누가 답할 수 있는가**가 열려 있다.

---

## 2. 참고 — 함께 열린 미결

[설계 §13](https://github.com/hs9147/chofam/blob/main/docs/ans-a2a-design.md)이 넷을 열었다. ethos에 직접 걸리는 것은 D-17이다.

| # | 항목 | 소관 |
|---|---|---|
| D-16 | 방 참여 에이전트의 발화 가시 범위 | society + mentor |
| **D-17** | **다자 방의 대리 대상과 과금 주체** | **society + ethos + afo** |
| D-18 | 파티 추가 자격과 주체 (Policy Gate) | society |
| D-19 | 후보 탐색 경로 | mentor + society |

**D-18이 `ans-review-role.md`와 이어진다** — 파티에 들일 자격을 등록으로 볼지 공인으로 볼지가 **ethos가 하는 심사·공인 인터뷰의 수요를 정한다.** 결정은 society Policy Gate이나, 그 결정이 ethos의 작업량을 좀우한다.
