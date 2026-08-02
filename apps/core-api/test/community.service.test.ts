/**
 * 커뮤니티 검증. ADR-0003의 경계와 게시 전 민감정보 게이트를 확인한다.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { CommunityService } from '../src/community/community.service.js';
import { detectPii } from '../src/community/pii.js';
import { closeAll, community, createQuestion } from './helpers.js';

const service = new CommunityService(community);

/** 테스트마다 다른 날짜를 써서 publish_date UNIQUE 제약과 충돌하지 않게 한다. */
let dayCounter = 0;
function nextDate(): string {
  dayCounter += 1;
  return new Date(Date.UTC(2030, 0, dayCounter)).toISOString().slice(0, 10);
}

afterAll(closeAll);

describe('오늘의 질문', () => {
  it('하루에 질문은 하나뿐이다', async () => {
    const date = nextDate();
    await createQuestion(date);

    await expect(createQuestion(date)).rejects.toThrow(/duplicate key/);
  });

  it('같은 질문에 두 번 답할 수 없다', async () => {
    const questionId = await createQuestion(nextDate());
    const memberId = randomUUID();
    await service.writeAnswer({
      questionId,
      memberId,
      displayName: '익명',
      body: '첫 번째 답변',
      share: false,
    });

    await expect(
      service.writeAnswer({
        questionId,
        memberId,
        displayName: '익명',
        body: '두 번째 답변',
        share: false,
      }),
    ).rejects.toMatchObject({ code: 'ALREADY_EXISTS' });
  });

  it('비공개 답변은 피드에 노출되지 않는다', async () => {
    const questionId = await createQuestion(nextDate());
    await service.writeAnswer({
      questionId,
      memberId: randomUUID(),
      displayName: '익명',
      body: '이건 나만 본다',
      share: false,
    });

    expect(await service.feed(questionId)).toHaveLength(0);
    expect(await service.answerCount(questionId)).toBe(0);
  });
});

describe('게시 전 민감정보 게이트', () => {
  it('연락처가 있으면 공유를 보류한다', async () => {
    const questionId = await createQuestion(nextDate());

    await expect(
      service.writeAnswer({
        questionId,
        memberId: randomUUID(),
        displayName: '익명',
        body: '연락 주세요 010-1234-5678',
        share: true,
      }),
    ).rejects.toMatchObject({ code: 'PII_DETECTED' });
  });

  it('같은 내용이라도 비공개 저장은 막지 않는다', async () => {
    const questionId = await createQuestion(nextDate());

    const answer = await service.writeAnswer({
      questionId,
      memberId: randomUUID(),
      displayName: '익명',
      body: '연락 주세요 010-1234-5678',
      share: false,
    });

    expect(answer.shared).toBe(false);
  });

  it('실명·주민번호·이메일을 탐지한다', () => {
    expect(detectPii('김철수 대표에게 물어봤다').some((s) => s.kind === 'person_name')).toBe(true);
    expect(detectPii('900101-1234567').some((s) => s.kind === 'resident_number')).toBe(true);
    expect(detectPii('a@b.com으로 연락').some((s) => s.kind === 'email')).toBe(true);
    expect(detectPii('오늘은 조금 지쳤다')).toHaveLength(0);
  });
});

describe('추천', () => {
  it('추천은 재호출해도 1표다', async () => {
    const questionId = await createQuestion(nextDate());
    const author = randomUUID();
    const voter = randomUUID();
    const answer = await service.writeAnswer({
      questionId,
      memberId: author,
      displayName: '익명',
      body: '미루는 일의 대가를 계산해 본 적이 없었다',
      share: true,
    });

    expect(await service.vote(answer.id, voter)).toBe(1);
    expect(await service.vote(answer.id, voter)).toBe(1);
    expect(await service.unvote(answer.id, voter)).toBe(0);
  });

  it('자기 답변은 추천할 수 없다', async () => {
    const questionId = await createQuestion(nextDate());
    const author = randomUUID();
    const answer = await service.writeAnswer({
      questionId,
      memberId: author,
      displayName: '익명',
      body: '스스로에게 던진 질문',
      share: true,
    });

    await expect(service.vote(answer.id, author)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('추천 순위는 추천 수를 반영하되 최신성으로 감쇠한다', async () => {
    const questionId = await createQuestion(nextDate());
    const popular = await service.writeAnswer({
      questionId,
      memberId: randomUUID(),
      displayName: '익명',
      body: '추천을 많이 받은 답변',
      share: true,
    });
    const quiet = await service.writeAnswer({
      questionId,
      memberId: randomUUID(),
      displayName: '익명',
      body: '추천이 적은 답변',
      share: true,
    });
    for (let i = 0; i < 3; i += 1) await service.vote(popular.id, randomUUID());
    await service.vote(quiet.id, randomUUID());

    const feed = await service.feed(questionId, 'top');

    expect(feed[0].id).toBe(popular.id);
    expect(feed).toHaveLength(2);
  });
});

describe('계정 삭제 경로', () => {
  it('연결 절단은 본문을 남기고 작성자만 끊는다', async () => {
    const questionId = await createQuestion(nextDate());
    const memberId = randomUUID();
    await service.writeAnswer({
      questionId,
      memberId,
      displayName: '익명',
      body: '남겨 둘 성찰',
      share: true,
    });

    expect(await service.detachAuthor(memberId)).toBe(1);
    expect(await service.feed(questionId)).toHaveLength(1);
  });

  it('전체 삭제는 답변을 지운다', async () => {
    const questionId = await createQuestion(nextDate());
    const memberId = randomUUID();
    await service.writeAnswer({
      questionId,
      memberId,
      displayName: '익명',
      body: '지워질 답변',
      share: true,
    });

    expect(await service.deleteByAuthor(memberId)).toBe(1);
    expect(await service.feed(questionId)).toHaveLength(0);
  });
});
