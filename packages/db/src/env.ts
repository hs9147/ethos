/**
 * 저장소 루트의 `.env`를 읽는다.
 *
 * 이걸 두는 이유는 Windows다. `EXPORT VAR=값 pnpm ...`은 PowerShell·CMD에서 통하지
 * 않아서, 셸마다 다른 방법을 문서에 적는 대신 파일 하나로 통일한다.
 *
 * **이미 설정된 환경변수는 덮어쓰지 않는다.** Node의 `loadEnvFile`이 그렇게 동작하며,
 * 그래야 CI와 운영에서 실제 환경이 항상 이긴다 — 실수로 커밋된 `.env`가 운영 값을
 * 가리는 사고를 막는다.
 *
 * 파일이 없으면 아무 일도 하지 않는다. 환경변수를 직접 주는 방식도 그대로 쓸 수 있어야 한다.
 */
import { openSync, readSync, closeSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENV_PATH = resolve(fileURLToPath(import.meta.url), '../../../..', '.env');

export function loadEnvFile(): void {
  try {
    assertNoByteOrderMark(ENV_PATH);
    process.loadEnvFile(ENV_PATH);
  } catch (err) {
    if (err instanceof EncodingError) throw err;
    // 파일이 없거나 읽을 수 없다. 환경변수로 주는 경로가 남아 있으므로 조용히 넘어간다.
  }
}

class EncodingError extends Error {}

/**
 * BOM이 붙은 `.env`를 거부한다.
 *
 * Windows에서 메모장이나 PowerShell 리디렉션(`>`)으로 만든 파일에 붙는다. BOM이 있으면
 * **첫 번째 키 이름 앞에 보이지 않는 문자가 붙어** 그 변수만 조용히 사라진다 — 파일에는
 * 분명히 적혀 있는데 "설정되지 않았다"는 오류가 나므로 원인을 찾기 어렵다.
 * 조용히 실패하느니 무엇을 고쳐야 하는지 말하고 멈춘다.
 */
function assertNoByteOrderMark(path: string): void {
  const buffer = Buffer.alloc(3);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, buffer, 0, 3, 0);
  } finally {
    closeSync(fd);
  }

  const utf8 = buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  const utf16 =
    (buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff);

  if (utf8 || utf16) {
    throw new EncodingError(
      `${path}에 BOM이 있거나 UTF-16으로 저장되어 있다. ` +
        'BOM 없는 UTF-8로 다시 저장한다 (Windows: 메모장 대신 `Copy-Item .env.example .env`).',
    );
  }
}
