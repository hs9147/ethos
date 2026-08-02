/**
 * 오늘의 질문과 답변 피드.
 *
 * ADR-0003: 이 서비스는 Community DB만 본다. Core DB 핸들을 주입받지 않으므로
 * 결정·기억 데이터에 닿을 수 없다. 작성자는 community_member_id로만 식별되며,
 * user_id는 이 경계를 넘지 않는다.
 */
import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { CommunityDb } from '../db/db.service.js';
import { PII_CHECK_VERSION, detectPii } from './pii.js';

export interface DailyQuestion {
  id: string;
  question: string;
  question_type: string;
  publish_date: string;
}

export interface FeedAnswer {
  id: string;
  body: string;
  display_name: string;
  vote_count: number;
  created_at: Date;
}

@Injectable()
export class CommunityService {
  constructor(@Inject(CommunityDb) private readonly db: CommunityDb) {}

  /** 오늘의 질문 하나. 하루에 하나라는 제약은 publish_date UNIQUE가 보장한다. */
  async today(date = new Date()): Promise<DailyQuestion | null> {
    const { rows } = await this.db.query<DailyQuestion>(
      `SELECT id, question, question_type, to_char(publish_date, 'YYYY-MM-DD') AS publish_date
         FROM daily_questions WHERE publish_date = $1::date`,
      [date.toISOString().slice(0, 10)],
    );
    return rows[0] ?? null;
  }

  async answerCount(questionId: string): Promise<number> {
    const { rows } = await this.db.query<{ count: string }>(
      `SELECT count(*) FROM daily_answers
        WHERE question_id = $1 AND shared AND status = 'published'`,
      [questionId],
    );
    return Number(rows[0].count);
  }

  /**
   * 답변 작성. 공유를 선택한 경우에만 게시 전 민감정보 검사를 수행한다.
   * 비공개 답변은 본인만 보므로 검사 대상이 아니다.
   */
  async writeAnswer(input: {
    questionId: string;
    memberId: string;
    displayName: string;
    body: string;
    share: boolean;
  }): Promise<{ id: string; shared: boolean }> {
    if (input.share) {
      const spans = detectPii(input.body);
      if (spans.length > 0) {
        throw new ApiError(
          'PII_DETECTED',
          '실명 또는 연락처로 보이는 내용이 있어 게시를 보류했습니다.',
          { spans },
        );
      }
    }

    try {
      const { rows } = await this.db.query<{ id: string; shared: boolean }>(
        `INSERT INTO daily_answers
           (question_id, community_member_id, body, display_name, shared, pii_check_version)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, shared`,
        [
          input.questionId,
          input.memberId,
          input.body,
          input.displayName,
          input.share,
          PII_CHECK_VERSION,
        ],
      );
      return rows[0];
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new ApiError('ALREADY_EXISTS', '이 질문에는 이미 답변했습니다.');
      }
      throw err;
    }
  }

  /**
   * 답변 피드.
   * top: 추천 수와 최신성을 함께 반영한 시간 감쇠 랭킹.
   *      score = votes / (경과 시간 + 2)^1.5 — 오래된 인기글이 피드를 잠그지 않게 한다.
   */
  async feed(
    questionId: string,
    sort: 'top' | 'recent' = 'top',
    limit = 20,
  ): Promise<FeedAnswer[]> {
    const order =
      sort === 'top'
        ? `(vote_count::float / power(extract(epoch from (now() - created_at)) / 3600 + 2, 1.5)) DESC, created_at DESC`
        : 'created_at DESC';

    const { rows } = await this.db.query<FeedAnswer>(
      `SELECT id, body, display_name, vote_count, created_at
         FROM daily_answers
        WHERE question_id = $1 AND shared AND status = 'published'
        ORDER BY ${order}
        LIMIT $2`,
      [questionId, limit],
    );
    return rows;
  }

  /** 추천. 재호출해도 1표다 (복합 PK + DO NOTHING). 자기 답변은 추천할 수 없다. */
  async vote(answerId: string, memberId: string): Promise<number> {
    return this.db.tx(async (client) => {
      const { rows: owner } = await client.query<{ community_member_id: string }>(
        'SELECT community_member_id FROM daily_answers WHERE id = $1',
        [answerId],
      );
      if (owner.length === 0) throw new ApiError('NOT_FOUND', '답변을 찾을 수 없습니다.');
      if (owner[0].community_member_id === memberId) {
        throw new ApiError('FORBIDDEN', '자신의 답변은 추천할 수 없습니다.');
      }

      const inserted = await client.query(
        `INSERT INTO answer_votes (answer_id, community_member_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [answerId, memberId],
      );
      if (inserted.rowCount) {
        await client.query(
          'UPDATE daily_answers SET vote_count = vote_count + 1 WHERE id = $1',
          [answerId],
        );
      }
      const { rows } = await client.query<{ vote_count: number }>(
        'SELECT vote_count FROM daily_answers WHERE id = $1',
        [answerId],
      );
      return rows[0].vote_count;
    });
  }

  async unvote(answerId: string, memberId: string): Promise<number> {
    return this.db.tx(async (client) => {
      const removed = await client.query(
        'DELETE FROM answer_votes WHERE answer_id = $1 AND community_member_id = $2',
        [answerId, memberId],
      );
      if (removed.rowCount) {
        await client.query(
          'UPDATE daily_answers SET vote_count = greatest(vote_count - 1, 0) WHERE id = $1',
          [answerId],
        );
      }
      const { rows } = await client.query<{ vote_count: number }>(
        'SELECT vote_count FROM daily_answers WHERE id = $1',
        [answerId],
      );
      if (rows.length === 0) throw new ApiError('NOT_FOUND', '답변을 찾을 수 없습니다.');
      return rows[0].vote_count;
    });
  }

  /** 신고. 같은 신고자의 중복은 멱등 처리한다. */
  async report(
    answerId: string,
    reporterId: string,
    reason: string,
    detail?: string,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO answer_reports (answer_id, reporter_id, reason, detail)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [answerId, reporterId, reason, detail ?? null],
    );
    await this.db.query(
      `UPDATE daily_answers SET status = 'reported'
        WHERE id = $1 AND status = 'published'`,
      [answerId],
    );
  }

  /** 계정 삭제 시 작성자 연결만 절단하고 본문은 익명으로 남긴다 (사용자 선택 경로). */
  async detachAuthor(memberId: string): Promise<number> {
    const { rowCount } = await this.db.query(
      `UPDATE daily_answers
          SET community_member_id = gen_random_uuid(), author_detached_at = now()
        WHERE community_member_id = $1 AND author_detached_at IS NULL`,
      [memberId],
    );
    return rowCount ?? 0;
  }

  /** 계정 삭제 시 전체 삭제 경로. */
  async deleteByAuthor(memberId: string): Promise<number> {
    const { rowCount } = await this.db.query(
      'DELETE FROM daily_answers WHERE community_member_id = $1',
      [memberId],
    );
    return rowCount ?? 0;
  }
}
