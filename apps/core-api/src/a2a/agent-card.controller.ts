/**
 * Agent Card (docs/agent-card.md).
 *
 * ANS 프로브가 읽는 자리다. well-known URI는 오리진 기준으로 정의되므로(RFC 8615)
 * A2A endpoint 경로 아래가 아니라 **도메인 루트**에 있어야 한다.
 *
 * 인증 없이 읽힌다 — 카드에는 크레딧·잔액이 담기지 않는다.
 *
 * **`A2A_BASE_URL`이 없으면 카드를 내주지 않는다.** 카드의 `url`이 실제로 응답하지
 * 않으면 프로브가 `endpoint_unreachable`을 붙인다. 주소를 지어내 카드를 세워 두는
 * 것보다 아직 없다고 하는 편이 낫다 — **카드 게시는 완료가 아니라 "회신할 준비가
 * 됐다"는 뜻이기 때문이다.**
 */
import { Controller, Get, Header, HttpCode } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { Public } from '../auth/auth.guard.js';

/** ANS 이름. 카드의 확장에 담기며 프로브가 등록명과 대조한다. */
export const ANS_NAME = 'ethos.decision.v1';

/** 규범적 어휘. 고정값이고 그 주소가 실제로 어휘를 서빙한다. */
const ANS_VOCAB = 'https://cho-fam.com/ans/v1';
/**
 * 방에 낼 한 줄과, 들일 화면 조각 (chofam 카드 규격 §3.1).
 *
 * **`?tab=`다.** 이 화면의 단위는 탭이고, 방에는 그중
 * 질문 자리만 필요하다 — 규격이 «부분»의 모양을 정하지 않은 것이 여기서 값을 한다.
 */
const SURFACE_VOCAB = 'https://cho-fam.com/channel-surface/v1';

export interface AgentCard {
  protocolVersion: string;
  name: string;
  description: string;
  url: string;
  supportedInterfaces: Array<{ url: string; protocolBinding: string }>;
  version: string;
  provider: { organization: string; url: string };
  capabilities: {
    extensions: Array<{ uri: string; required: boolean; params: Record<string, unknown> }>;
  };
  defaultInputModes: string[];
  defaultOutputModes: string[];
  securitySchemes: Record<string, Record<string, string>>;
  security: Array<Record<string, string[]>>;
  skills: Array<{ id: string; name: string; description: string; tags: string[] }>;
}

export function buildAgentCard(baseUrl: string): AgentCard {
  return {
    // A2A v1.0.1. 0.x의 `preferredTransport`가 아니라 `supportedInterfaces[]`다.
    protocolVersion: '1.0.1',
    name: 'Ethos Decision',
    description: '결정 세션을 진행해 기준과 가정을 명료화한다. 판정을 반환하지 않는다.',
    url: baseUrl,
    supportedInterfaces: [{ url: baseUrl, protocolBinding: 'JSONRPC' }],
    version: '1.0.0',
    provider: { organization: 'CHOFAM', url: 'https://cho-fam.com' },
    capabilities: {
      // 소유권 증명이 이 필드에 걸린다. required:false — ANS를 모르는 표준
      // 클라이언트도 이 카드를 쓸 수 있어야 한다.
      extensions: [
        { uri: ANS_VOCAB, required: false, params: { name: ANS_NAME } },
        {
          uri: SURFACE_VOCAB,
          required: false,
          params: {
            // 오늘의 질문. **비로그인 열람 허용**이라 인증을 요구하지 않는다 —
            // 명세의 유일한 예외이고, 그래서 방에 그대로 실린다.
            path: '/v1/community/channel-surface',
            // 이 저장소의 화면을 그대로 들인다. 사본을 따로 두면 한쪽을 고칠 때
            // 다른 쪽이 조용히 낡는다
            embed: [{ path: '/?tab=today', height: 420, name: '오늘의 질문' }],
          },
        },
      ],
    },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    securitySchemes: {
      userBearer: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Dex 발급 사용자 토큰. iss·sub·aud·exp만',
      },
    },
    security: [{ userBearer: [] }],
    // **판정을 반환하는 skill이 없다.** 결정 세션이 `advisory`인 것은 판단 재료를
    // 돌려줄 뿐 답을 대신 내리지 않는다는 뜻이고, 판정 skill이 있었다면 그것은
    // advisory로 분류될 수 없었다 — 분류가 원칙을 노출 표면의 사실로 만든다.
    skills: [
      {
        id: 'decision-session',
        name: '결정 세션 자문',
        description: '기준·가정을 되묻고 정리한다. input-required로 질문을 되돌린다.',
        // **대상 선언**(규격 v1.6 §7.1 `R10`). *"모든 에이전트는 파티 대상"*은 패밀리
        // 안에서만 통하던 전제이고, **카드가 게시하는 것이 전부**다 — 개인 단위만
        // 이해하는 외부 에이전트가 파티 채널에 들어오면 파티가 값을 치른 산출이
        // 개인에게 귀속된다.
        //
        // **호가(`hire/v1`)는 싣지 않는다**(§7.2). 크레딧↔실화폐 환산(`ⓐ`)이 서기
        // 전에는 크레딧으로 값을 말할 방법이 없고, 호가가 없어도 등재되고 고용된다.
        tags: ['chofam:kind/advisory', 'chofam:scope/party'],
      },
    ],
  };
}

@Controller()
export class AgentCardController {
  @Public()
  @Get('.well-known/agent-card.json')
  @HttpCode(200)
  // 프로브가 주기적으로 읽는다. 길게 캐시하면 고친 카드가 한동안 안 보인다.
  @Header('cache-control', 'public, max-age=60')
  card(): AgentCard {
    const baseUrl = process.env.A2A_BASE_URL;
    if (!baseUrl) {
      throw new ApiError(
        'NOT_FOUND',
        'A2A endpoint가 아직 없습니다. 주소를 지어내 카드를 세워 두지 않습니다.',
      );
    }
    return buildAgentCard(baseUrl);
  }
}
