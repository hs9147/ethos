# 의사결정 기록 (ADR)

양식과 규칙은 `docs/dev-principles.md` §3 참조. 기존 ADR은 수정하지 않으며, 번복은 새 ADR로 대체한다.

| 번호 | 제목 | 상태 |
|---|---|---|
| [0001](0001-modular-monolith.md) | Core는 모듈러 모놀리스, AI 서비스만 분리한다 | 채택 |
| [0002](0002-purchase-only-credits.md) | 크레딧은 구매 전용 유료 재화로, 추가 전용 원장으로 관리한다 | 채택 |
| [0003](0003-community-db-separation.md) | 커뮤니티 DB를 물리 분리하고 일방향 익명 매핑을 쓴다 | 채택 |
| [0004](0004-fsm-owns-question-policy.md) | 질문 정책은 상태 머신이 소유하고 LLM은 표현만 담당한다 | 채택 |
| [0005](0005-pgvector.md) | 벡터 검색은 전용 DB 없이 pgvector로 한다 | 채택 |
| [0006](0006-ephemeral-storage-path.md) | 비기억 모드는 삭제가 아니라 별도 저장 경로로 구현한다 | 채택 |
| [0007](0007-identity-provider-seam.md) | 신원 공급자를 인터페이스 뒤에 두고 세션 계층을 먼저 만든다 | 채택 |
| [0008](0008-llm-seam-and-mock.md) | LLM을 클라이언트 경계 뒤에 두고 목업 어댑터로 먼저 완성한다 | 채택 |
| [0009](0009-metrics-cross-boundary.md) | 지표는 집계 수치만 경계를 넘게 하고 상관은 애플리케이션에서 한다 | 채택 |
| [0010](0010-vertex-ai-provider.md) | LLM 제공자는 Vertex AI로 하고 인증은 ADC에 맡긴다 | 대체됨(→ 0011) |
| [0011](0011-gemini-publisher.md) | Vertex 호출은 Google 퍼블리셔의 generateContent로 하고 두 티어 모두 Flash Lite를 쓴다 | 채택 |
| [0012](0012-field-encryption.md) | 필드 암호화는 AES-256-GCM으로 하고 데이터 키만 공급자 뒤에 둔다 | 채택 |
| [0013](0013-redis-shared-state.md) | 프로세스 밖에 있어야 하는 상태는 Redis로 옮기고, 영속화를 끈 인스턴스를 요구한다 | 채택 |
| [0014](0014-email-notifications.md) | 알림은 이메일 한 채널로 시작하고, 주소 해석을 알림 구현 안에 가둔다 | 채택 |
