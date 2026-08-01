# Ethos 아키텍처 설계

기획서(`ethos-proposal.md`)의 MVP 범위를 전제로 한 시스템 아키텍처 설계다. 대상 규모는 폐쇄 베타 30~50명에서 출발해 10,000 MAU까지를 구조 변경 없이 감당하는 것이며, 5~6명 팀이 16~20주 안에 구현 가능한 수준으로 복잡도를 제한한다.

## 설계 원칙

1. **결정 데이터와 커뮤니티 데이터의 물리적 분리.** 결정 대화·기억·Decision Card가 답변 피드로 흘러가는 경로는 코드가 아니라 구조 수준에서 존재하지 않아야 한다.
2. **질문 정책은 코드, 표현은 LLM.** 질문 단계·순서·금지 규칙은 결정론적 상태 머신이 소유하고, LLM은 문장 생성과 맥락 적응만 담당한다.
3. **크레딧은 원장(ledger)이다.** 잔액은 저장하지 않고 추가 전용 거래 기록에서 파생한다. 결제·소비·환불·만료가 모두 거래 행으로 남는다.
4. **Privacy by Design.** 비기억 모드, 필드 암호화, 보존 기한, 감사 로그는 나중에 붙이는 기능이 아니라 데이터 모델의 기본 속성이다.
5. **MVP는 모듈러 모놀리스.** 마이크로서비스는 팀 규모 대비 운영 비용이 과하다. 경계는 모듈로 긋고, 분리가 필요해지는 시점에 서비스로 꺼낸다. 예외는 AI 서비스 하나다.

## 시스템 구성

```mermaid
flowchart TB
    subgraph Client
        PWA[Next.js Web/PWA]
    end

    subgraph Edge["Edge (CloudFront + WAF)"]
        CDN[정적 자산·캐시]
        RL[속도 제한]
    end

    subgraph Core["Core API — 모듈러 모놀리스 (NestJS)"]
        AUTH[Auth 모듈<br>OIDC·세션·MFA]
        DEC[Decision 모듈<br>결정 케이스·카드·회고]
        MEM[Memory 모듈<br>승인형 기억·철학 그래프]
        CRED[Credit 모듈<br>지갑·원장·결제]
        COMM[Community 모듈<br>오늘의 질문·피드·추천]
        SAFE[Safety 모듈<br>위기·전문영역 분류 게이트]
        ADMIN[Admin 모듈<br>모더레이션·품질 대시보드]
    end

    subgraph AI["AI Service (Python FastAPI)"]
        FSM[대화 상태 머신]
        QP[질문 정책 엔진]
        ROUTE[모델 라우터]
        GUARD[출력 검증기<br>중립성·중복·안전]
        PII[민감정보 탐지]
        EVAL[평가 파이프라인<br>오프라인]
    end

    subgraph Data
        PG[(PostgreSQL<br>+ pgvector)]
        PGC[(PostgreSQL<br>Community 분리 DB)]
        REDIS[(Redis<br>세션·큐·비기억 버퍼)]
        S3[(S3 암호화<br>내보내기·첨부)]
    end

    subgraph External
        LLM[LLM 제공자 API]
        PAY[PG사 결제]
        PUSH[알림<br>이메일·웹 푸시]
        MA[Mentor·AFO<br>차기 단계]
    end

    PWA --> Edge --> Core
    DEC --> AI
    COMM --> PII
    AI --> LLM
    CRED --> PAY
    DEC --> PUSH
    AUTH & DEC & MEM & CRED & SAFE & ADMIN --> PG
    COMM --> PGC
    Core --> REDIS
    Core --> S3
    DEC -.계약만 설계.-> MA
```

핵심 구조 결정 세 가지.

| 결정 | 선택 | 근거 |
|---|---|---|
| 서비스 분할 | 모놀리스 + AI 서비스 1개 분리 | AI 서비스는 언어(Python)·배포 주기·스케일 특성이 다르다. 나머지는 모듈 경계로 충분 |
| 커뮤니티 저장소 | 별도 PostgreSQL 인스턴스(또는 최소 별도 DB) | 설계 원칙 1. FK·조인·공유 커넥션이 원천적으로 불가능해야 유출 경로가 코드 리뷰가 아니라 구조로 막힘 |
| 벡터 검색 | pgvector (별도 벡터 DB 없음) | 기억 검색은 사용자당 수백 건 규모. 관계 데이터와 트랜잭션·권한을 공유하는 이점이 전용 벡터 DB의 성능 이점보다 큼 |

## 결정 세션: 질문 생성 흐름

```mermaid
sequenceDiagram
    participant U as 사용자 (PWA)
    participant API as Core API (Decision)
    participant AI as AI Service
    participant R as Redis
    participant DB as PostgreSQL
    participant L as LLM

    U->>API: 답변 제출
    API->>API: 크레딧 홀드 확인 (세션 시작 시 차감됨)
    API->>AI: 세션 상태 + 답변
    AI->>AI: 안전·민감정보 분류 (소형 모델)
    alt 위기·전문영역 감지
        AI-->>API: 제한 모드 신호
        API-->>U: 성찰 중단·전문가 안내
    else 정상
        AI->>AI: FSM 상태 전이 → 다음 단계 결정
        AI->>DB: 승인된 기억 검색 (pgvector, 사용자 스코프)
        AI->>L: 질문 생성 (단계·유형·기억 컨텍스트)
        L-->>AI: 구조화 JSON (질문·이유·사용 기억·신뢰도)
        AI->>AI: 출력 검증 (중립성·중복·한 번에 한 질문)
        alt 검증 실패
            AI->>L: 1회 재생성, 실패 시 단계 기본 질문으로 폴백
        end
        AI-->>API: 질문 + 설명 메타데이터
        API->>DB: QuestionEvent 기록 (비기억 모드면 Redis만)
        API-->>U: 질문 표시 (왜 이 질문인가 포함)
    end
```

설계 요점.

- **상태 머신이 단계를 소유한다.** 안전 확인 → 프레이밍 → 사실 분리 → 가치 → 이해관계자 → 선택지 → 가정 검증 → 반대 검토 → 정합성 → 가역성 → 결심의 전이 규칙, 단계별 최소·최대 질문 수, 3~5개마다 중간 요약 삽입은 모두 코드다. LLM 출력이 FSM 상태를 바꿀 수 없다.
- **모델 라우팅.** 분류·요약·민감정보 탐지는 소형 모델, 핵심 질문 생성만 고성능 모델. 라우터는 단계와 민감도 등급으로 결정하며, 모델별 비용·지연을 로그에 남긴다.
- **폴백.** LLM 장애·검증 2회 실패 시 해당 단계의 검수된 기본 질문 템플릿을 제시한다. 세션이 LLM 가용성에 하드 의존하지 않는다.
- **설명 가능성.** 모든 질문에 `reason`, `memory_used`, `model_id`, `policy_rule`을 저장해 “왜 이 질문인가” 패널과 감사에 그대로 쓴다.

## 비기억 모드 데이터 경로

비기억 모드는 삭제 배치가 아니라 **저장 경로 자체가 다르다**.

| 항목 | 일반 모드 | 비기억 모드 |
|---|---|---|
| 대화 원문 | PostgreSQL `Message` (필드 암호화, 보존 90일) | Redis (TTL 24시간, 세션 종료 시 즉시 DEL) |
| QuestionEvent | PostgreSQL | Redis 동일 버퍼 |
| Decision Card | 영구 저장 | 사용자가 명시적으로 “저장”을 누른 경우에만 카드만 저장, 원문은 소멸 |
| 기억 후보 | 승인 대기 큐 | 생성하지 않음 |
| 감사 로그 | 세션 존재 사실만 기록 (내용 없음) | 동일 |

Redis 버퍼는 디스크 영속화(RDB/AOF)에서 비기억 키스페이스를 제외한다.

## 크레딧·결제 아키텍처

```mermaid
flowchart LR
    subgraph Credit["Credit 모듈"]
        W[Wallet 뷰<br>잔액 = 원장 합산 캐시]
        LG[(CreditTransaction<br>추가 전용 원장)]
        HOLD[세션 홀드<br>시작 시 차감·중단 시 환원]
        EXP[만료 배치<br>12개월 경과분]
    end

    PWA2[PWA] -->|팩 구매| CO[Checkout]
    CO -->|결제 요청| PG2[PG사]
    PG2 -->|웹훅 승인| WH[Webhook Handler<br>서명 검증·멱등 처리]
    WH -->|purchase 행 기록| LG
    PWA2 -->|깊은 결정 시작| HOLD
    HOLD -->|consume 행 기록| LG
    LG --> W
    EXP -->|expire 행 기록| LG
```

- **원장 규칙.** `CreditTransaction`은 INSERT만 허용한다(UPDATE·DELETE 권한 없음). 유형은 `purchase / consume / refund / expire / adjust` 다섯 가지, 각 행에 멱등 키를 둔다. 잔액은 지갑 테이블에 캐시하되 원장 합산과의 일치를 일일 배치로 검증한다.
- **소비 시점.** 깊은 결정은 세션 시작 시 전액 차감한다. 질문 단위 차감은 회계·UX 모두 복잡하다. 안전 게이트로 조기 종료된 세션(위기 감지 등)은 자동 환원한다.
- **만료.** 구매 후 12개월 경과분을 만료 처리하고 사전 고지(30일·7일 전)를 알림으로 보낸다. FIFO로 오래된 구매분부터 소비한다.
- **환불.** PG 환불과 원장 `refund` 행을 하나의 트랜잭션 경계로 묶고, 이미 소비된 크레딧이 있는 팩의 부분 환불 정책은 약관에 명시한다(선불전자지급수단 법률 검토 대상).

## 커뮤니티(오늘의 질문) 아키텍처

```mermaid
sequenceDiagram
    participant U as 사용자
    participant API as Community 모듈
    participant PII as PII 탐지 (AI Service)
    participant CDB as Community DB
    participant MOD as 모더레이션 큐

    U->>API: 답변 게시 요청 (공유 선택)
    API->>PII: 게시 전 검사
    alt 실명·연락처·건강·재무 식별 정보 감지
        PII-->>U: 경고 + 수정 제안 (게시 보류)
    else 통과
        API->>CDB: DailyAnswer 저장 (익명 표시명)
        API->>MOD: 사후 표본 검토 큐 등록
    end
    U->>API: 추천
    API->>CDB: AnswerVote (사용자당 답변당 1회)
```

- **순위 계산.** `score = 추천 수 / (경과 시간 + 2)^1.5` 형태의 시간 감쇠 랭킹을 5분 주기 배치로 갱신해 Redis에 캐시한다. 실시간 재계산은 불필요하다.
- **익명성.** `DailyAnswer`에는 `user_id`를 직접 저장하지 않고 커뮤니티 DB 전용의 `community_member_id`(일방향 매핑, 매핑 테이블은 Core DB에 암호화 보관)를 쓴다. 커뮤니티 DB가 통째로 유출돼도 신원 연결이 불가능하다.
- **분리 보장.** Community 모듈은 Core DB에 대한 읽기 권한이 없고, Decision·Memory 모듈은 Community DB 접속 정보 자체를 갖지 않는다. 유일한 접점은 “답변 작성 중 결정 시작 제안” UI 이동뿐이며 데이터는 넘어가지 않는다.
- **모더레이션.** 신고 처리·표본 검토는 Admin 모듈에서 수행하고, 조치 이력은 `AuditEvent`로 남긴다. 댓글이 없으므로 MVP 모더레이션 부담은 답변 단위로 한정된다.

## 데이터 계층

| 저장소 | 내용 | 암호화 | 보존 |
|---|---|---|---|
| Core PostgreSQL | 사용자·동의·결정·기억·크레딧 원장·감사 | 저장소 암호화 + `Message.content` 등 민감 필드는 KMS 봉투 암호화(테넌트별 데이터 키) | 엔터티별 `retention_until`, 일일 파기 배치 |
| Community PostgreSQL | 오늘의 질문·답변·추천·모더레이션 | 저장소 암호화 | 계정 삭제 시 익명 답변은 작성자 연결만 절단(내용 유지 여부는 사용자 선택) |
| Redis | 세션, 비기억 버퍼, 랭킹 캐시, 작업 큐(BullMQ) | 전송 TLS, 비기억 키스페이스 영속화 제외 | TTL |
| S3 | 내보내기 파일, 첨부 | SSE-KMS, 사전 서명 URL 24시간 | 생성 후 7일 자동 삭제 |

- **삭제 파이프라인.** 사용자 삭제 요청 → 논리 삭제(`deleted_at`) 즉시 반영 → 30일 유예 후 물리 파기 배치 → 백업은 보존 주기(35일) 경과로 자연 소멸. 법적 보존 대상(결제 기록 등)은 별도 스키마로 이동해 운영 데이터와 격리한다.
- **기억 검색 스코프.** pgvector 질의는 항상 `user_id + tenant_id + 승인 상태` 필터를 강제하는 저장 프로시저를 통해서만 수행한다. 임베딩에는 원문 전체가 아니라 승인된 기억 항목의 요약문만 넣는다.

## 인증·인가·보안

| 계층 | 설계 |
|---|---|
| 인증 | OIDC(이메일·소셜), Passkey 지원, 민감 작업(내보내기·삭제·결제) 시 재인증 |
| 세션 | 서버 세션 + HttpOnly 쿠키. 모바일 앱 전환 시 토큰 방식으로 확장 |
| 인가 | RBAC(사용자·조직 관리자·운영자) + 리소스 스코프 검사. 운영자도 `Message` 원문 기본 열람 불가, 열람 시 사유 입력과 `AuditEvent` 필수 |
| API | 전 구간 TLS, 속도 제한(WAF + Redis), 요청 스키마 검증(zod/pydantic) |
| LLM 경계 | 프롬프트에 시스템 규칙과 사용자 입력을 구조적으로 분리, 출력은 JSON 스키마 검증 후에만 사용. 프롬프트 인젝션 시나리오를 평가 세트에 포함 |
| 비밀 관리 | AWS Secrets Manager + KMS, 배포 시 주입, 코드·로그에 비노출 |
| 관측성 | OpenTelemetry 트레이스, 로그·에러 리포트(Sentry)는 수집 단계에서 PII 마스킹 |

## 인프라·배포

```mermaid
flowchart LR
    GH[GitHub] -->|CI: 테스트·평가 세트·이미지 빌드| ECR[ECR]
    ECR -->|CD| ECS[ECS Fargate<br>Core API × 2 / AI Service × 2]
    CF[CloudFront + WAF] --> ALB[ALB] --> ECS
    CF --> S3W[S3 정적 자산]
    ECS --> RDS[(RDS PostgreSQL<br>Multi-AZ + Community 인스턴스)]
    ECS --> EC[(ElastiCache Redis)]
    ECS --> SM[Secrets Manager·KMS]
```

- **리전.** AWS 서울. 국외 이전이 발생하는 LLM API 사용은 처리방침·동의 문구에 명시하고, 제공자의 보존·학습 정책(무학습 설정)을 계약으로 검증한다.
- **환경.** dev / staging / prod 3단계. 스키마 변경은 마이그레이션 도구로만, prod 적용은 CD 승인 게이트를 거친다.
- **CI 품질 게이트.** 단위·통합 테스트에 더해 **질문 평가 세트(300~500 시나리오) 회귀 실행**을 AI 서비스 배포 조건으로 둔다. 중립성·단일 질문·존댓말 평가 점수가 기준 미달이면 배포가 실패한다.
- **규모 가정.** 10,000 MAU에서 동시 결정 세션은 수십 건 수준이다. 병목은 컴퓨팅이 아니라 LLM 비용·지연이므로, 스케일 대응은 인스턴스 증설보다 모델 라우팅·대화 압축이 먼저다.

## Mentor·AFO 통합 경계 (차기 단계)

MVP에서는 구현하지 않고 계약만 고정한다.

- 교환 단위는 기획서의 **Decision Envelope**뿐이다. 원문 대화·기억·재무 원시 데이터는 스키마에 존재하지 않으므로 실수로도 전송할 수 없다.
- 연동은 OAuth 2.0 범위 토큰(`mentor:read_context`, `afo:read_financial_scenario`)과 `IntegrationGrant`(만료 시각 포함)로 제한한다.
- Core API에 `POST /v1/integrations/{app}/…` 엔드포인트의 인터페이스와 목업 구현만 두어, 차기 단계에 어댑터 교체로 실연동한다.

## 기술 스택 확정안

| 계층 | 선택 | 비고 |
|---|---|---|
| 프런트엔드 | Next.js + TypeScript, PWA | 기획서 그대로 |
| Core API | NestJS + TypeScript | 프런트와 타입 공유, 모듈 경계 강제에 유리 |
| AI Service | Python + FastAPI | LLM SDK·평가 도구 생태계 |
| DB | PostgreSQL 16 + pgvector, 커뮤니티 별도 인스턴스 | |
| 캐시·큐 | Redis + BullMQ | 알림·파기 배치·랭킹 갱신 |
| 인프라 | AWS 서울, ECS Fargate, RDS, ElastiCache, CloudFront, WAF | IaC는 Terraform |
| 결제 | 국내 PG(토스페이먼츠 등) 위젯 연동 | 웹훅 멱등 처리 필수 |

## 위험과 열어 둔 결정

| 항목 | 상태 |
|---|---|
| LLM 제공자 선정 | 미정. 한국어 질문 품질·무학습 정책·서울 리전 가용성을 평가 세트로 비교 후 결정. 라우터 뒤에 두므로 교체 비용은 낮음 |
| 커뮤니티 DB의 물리 분리 수준 | MVP는 동일 RDS 클러스터 내 별도 인스턴스로 시작, B2B 단계에서 완전 분리 재검토 |
| 음성 대화 | 베타 항목. 아키텍처에는 반영하지 않았고, 도입 시 전사 파이프라인과 비기억 모드 정합성을 별도 설계 |
| 가족 회의실 | B2B 베타 항목. 개인·공유·조직 저장소 분리는 현 스키마의 `Tenant`·`sensitivity_class`가 전제를 깔아 둠 |
| 오프라인 PWA | 결정 데이터의 로컬 캐시는 암호화 문제가 커서 MVP에서는 읽기 전용 최소 캐시만 허용 |
