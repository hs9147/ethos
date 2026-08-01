-- Community DB (분리 인스턴스): 오늘의 질문·답변·추천·모더레이션
-- 설계 근거: docs/ethos-data-model.md "Community DB", ADR-0003
--
-- 이 DB에는 Core의 user_id가 존재하지 않는다. 작성자는 community_member_id로만 식별되며,
-- 매핑 테이블(community_member_map)은 Core DB에만 있다.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE daily_questions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question      text NOT NULL,
  question_type text NOT NULL,
  publish_date  date UNIQUE NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE daily_answers (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id         uuid NOT NULL REFERENCES daily_questions(id),
  community_member_id uuid NOT NULL,
  body                text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  display_name        text NOT NULL,
  shared              boolean NOT NULL DEFAULT false,
  status              text NOT NULL DEFAULT 'published'
                      CHECK (status IN ('published', 'reported', 'hidden', 'removed')),
  pii_check_version   text NOT NULL,
  vote_count          int NOT NULL DEFAULT 0 CHECK (vote_count >= 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  author_detached_at  timestamptz
);
-- 한 질문에 한 사람은 한 번만 답한다.
CREATE UNIQUE INDEX one_answer_per_member ON daily_answers(question_id, community_member_id);
-- 피드 정렬용. 공유되고 노출 가능한 답변만.
CREATE INDEX answers_ranked ON daily_answers(question_id, vote_count DESC, created_at DESC)
  WHERE shared AND status = 'published';

CREATE TABLE answer_votes (
  answer_id           uuid NOT NULL REFERENCES daily_answers(id) ON DELETE CASCADE,
  community_member_id uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (answer_id, community_member_id)
);

CREATE TABLE answer_reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  answer_id   uuid NOT NULL REFERENCES daily_answers(id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL,
  reason      text NOT NULL CHECK (reason IN ('pii', 'harassment', 'spam', 'self_harm', 'other')),
  detail      text,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'actioned', 'dismissed')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
-- 같은 신고자의 중복 신고는 멱등 처리한다.
CREATE UNIQUE INDEX one_report_per_reporter ON answer_reports(answer_id, reporter_id);
CREATE INDEX reports_open ON answer_reports(status, created_at) WHERE status = 'open';

CREATE TABLE moderation_actions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  answer_id   uuid NOT NULL REFERENCES daily_answers(id) ON DELETE CASCADE,
  report_id   uuid REFERENCES answer_reports(id),
  operator_id uuid NOT NULL,
  action      text NOT NULL CHECK (action IN ('hide', 'remove', 'restore', 'dismiss')),
  note        text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
