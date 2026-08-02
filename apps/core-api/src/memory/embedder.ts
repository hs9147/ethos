/**
 * 임베딩 경계.
 *
 * 실제 임베딩 모델은 AI 서비스 몫이며 M3-02에서 붙는다. 그때까지 배선과
 * 불변식(승인된 기억만 검색된다)을 검증할 수 있도록 로컬 구현을 둔다.
 *
 * LocalHashEmbedder는 결정적이지만 **의미를 담지 않는다**. 같은 문장은 같은 벡터로,
 * 다른 문장은 다른 벡터로 가지만 유사한 문장이 가까워지지는 않는다.
 * 검색 품질을 이걸로 판단해서는 안 되며, 구현 부채로 추적한다.
 */
import { createHash } from 'node:crypto';

export const EMBEDDING_DIM = 1024;

export interface Embedder {
  readonly modelId: string;
  embed(text: string): Promise<number[]>;
}

export class LocalHashEmbedder implements Embedder {
  readonly modelId = 'local-hash-v1';

  async embed(text: string): Promise<number[]> {
    const vector = new Array<number>(EMBEDDING_DIM).fill(0);
    // 문자 3-gram을 해시해 위치에 분배한다. 결정적이고 외부 의존이 없다.
    const normalized = text.trim().toLowerCase();
    for (let i = 0; i < Math.max(normalized.length - 2, 1); i += 1) {
      const gram = normalized.slice(i, i + 3);
      const digest = createHash('sha256').update(gram).digest();
      const index = digest.readUInt32BE(0) % EMBEDDING_DIM;
      vector[index] += 1;
    }
    return normalize(vector);
  }
}

/** pgvector의 코사인 거리 연산자를 쓰므로 단위 벡터로 맞춰 둔다. */
function normalize(vector: number[]): number[] {
  const magnitude = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
  if (magnitude === 0) {
    // 영벡터는 코사인 거리가 정의되지 않는다. 첫 축에 1을 둬 회피한다.
    const fallback = new Array<number>(EMBEDDING_DIM).fill(0);
    fallback[0] = 1;
    return fallback;
  }
  return vector.map((v) => v / magnitude);
}

/** pgvector 리터럴 표기. */
export function toVectorLiteral(embedding: number[]): string {
  return `[${embedding.join(',')}]`;
}
