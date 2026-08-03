/**
 * Vertex 연결 점검.
 *
 *   pnpm --filter @ethos/core-api llm:check
 *
 * 배포 전에 "자격증명이 실제로 잡히는가"를 확인하는 용도다. 단위 테스트는 fetch를
 * 대체하므로 ADC와 실제 호출만은 여기서만 확인된다. 실패 지점을 셋으로 나눠 보여 준다 —
 * 설정, 자격증명, 호출. 셋의 대응 방법이 서로 다르기 때문이다.
 */
import { GoogleAuth } from 'google-auth-library';
import { loadEnvFile } from '@ethos/db';
import { VertexLlmClient } from './vertex.client.js';

loadEnvFile();

async function main(): Promise<void> {
  const projectId = process.env.VERTEX_PROJECT_ID;
  // 기본값은 llm.module.ts와 반드시 같아야 한다. 다르면 점검이 통과한 리전과
  // 애플리케이션이 실제로 부르는 리전이 어긋나 "점검은 되는데 앱은 안 되는" 상황이 된다.
  const region = process.env.VERTEX_REGION ?? 'global';
  const modelId = process.env.VERTEX_MODEL_LARGE;

  if (!projectId || !modelId) {
    fail('설정', 'VERTEX_PROJECT_ID와 VERTEX_MODEL_LARGE가 필요하다.');
  }

  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
  try {
    await (await auth.getClient()).getAccessToken();
    console.log('✓ 자격증명 (ADC)');
  } catch (err) {
    // 못 찾은 것과 거절당한 것은 대응이 다르다. 거절인데 "경로를 주라"고 하면
    // 이미 준 경로를 다시 확인하게 만든다.
    const message = (err as Error).message;
    const notFound = /Could not load the default credentials/.test(message);
    fail(
      '자격증명',
      `${message}\n` +
        (notFound
          ? '  GOOGLE_APPLICATION_CREDENTIALS에 서비스 계정 키 경로를 주거나,\n' +
            '  gcloud auth application-default login으로 만든 파일을 놓아야 한다.'
          : '  자격증명은 찾았으나 거절당했다. 키가 삭제·비활성화됐는지,\n' +
            '  서버 시계가 맞는지 확인한다.'),
    );
  }

  try {
    const client = new VertexLlmClient({ projectId: projectId!, region, modelId: modelId! });
    const response = await client.complete({
      system: '너는 연결 점검에 답한다. 한 단어로만 답한다.',
      user: '준비되었으면 "ok"라고만 답하라.',
      maxTokens: 16,
      temperature: 0,
      expectsJson: false,
    });
    console.log(
      `✓ 호출 (${modelId}, ${response.latencyMs}ms, ` +
        `in ${response.inputTokens} / out ${response.outputTokens}): ${response.text.trim()}`,
    );
  } catch (err) {
    fail('호출', (err as Error).message);
  }
}

function fail(stage: string, message: string): never {
  console.error(`✗ ${stage}: ${message}`);
  process.exit(1);
}

void main();
