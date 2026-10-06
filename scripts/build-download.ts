import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// 빌드 PC 전용 다운로드입니다. 설치된 앱에는 포함하지 않습니다.
export interface BuildDownloadOptions {
  timeoutMs?: number;
  expectedSha256?: string;
  attempts?: number;
  platform?: NodeJS.Platform;
  fetch?: typeof globalThis.fetch;
  nativeDownload?: (url: string, timeoutMs: number, expectedSha256?: string) => Promise<Uint8Array>;
  wait?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

class HttpFailure extends Error {
  constructor(readonly status: number) { super(`HTTP ${status}`); }
}
class HashFailure extends Error {}
class CurlFailure extends Error {
  constructor(readonly code: number | null, signal: string | null) { super(`Windows 다운로드 실패: ${signal ?? code}`); }
}

async function windowsDownload(url: string, timeoutMs: number, expectedSha256?: string): Promise<Uint8Array> {
  const systemRoot = process.env.SystemRoot;
  const curl = systemRoot && path.join(systemRoot, 'System32', 'curl.exe');
  if (!curl || !existsSync(curl)) throw new Error('Windows 기본 curl.exe를 찾지 못했습니다.');
  const folder = await mkdtemp(path.join(tmpdir(), 'workpack-build-download-'));
  const file = path.join(folder, 'download.bin');
  try {
    const run = (hashAuthenticated: boolean) => new Promise<void>((resolve, reject) => {
      // Windows 기본 curl은 Schannel의 OS 신뢰 저장소로 TLS를 검증합니다.
      const child = spawn(curl, [
        '--disable', '--fail', '--location', '--proto', '=https', '--proto-redir', '=https',
        ...(hashAuthenticated ? ['--insecure'] : []),
        '--connect-timeout', '20', '--max-time', String(Math.ceil(timeoutMs / 1000)),
        '--output', file, url,
      ], { stdio: 'inherit', windowsHide: true, timeout: timeoutMs + 5000 });
      child.once('error', reject);
      child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new CurlFailure(code, signal)));
    });
    try { await run(false); }
    catch (error) {
      // 신뢰된 소스에 고정된 해시가 있어야만 파일 해시로 인증을 대체할 수 있습니다.
      // JSON/API/사용자 주소는 이 경로를 사용하지 않으며 반환 전 해시 검증을 강제합니다.
      if (!(error instanceof CurlFailure) || ![60, 77].includes(error.code ?? -1) || !expectedSha256) throw error;
      console.log('회사 인증서 연결 대신 고정 SHA-256으로 빌드 파일의 원본을 검증합니다.');
      await run(true);
    }
    return new Uint8Array(await readFile(file));
  } finally { await rm(folder, { recursive: true, force: true }); }
}

export async function downloadBuildBytes(url: string, options: BuildDownloadOptions = {}): Promise<Uint8Array> {
  const source = new URL(url);
  if (source.protocol !== 'https:' || source.username || source.password) throw new Error('빌드 다운로드에는 인증정보 없는 HTTPS 주소만 사용합니다.');
  const timeoutMs = options.timeoutMs ?? 300_000, attempts = options.attempts ?? 3;
  if (options.expectedSha256 !== undefined && !/^[a-f0-9]{64}$/.test(options.expectedSha256)) throw new Error('다운로드 원본 SHA-256이 올바르지 않습니다.');
  const verify = (bytes: Uint8Array) => {
    if (options.expectedSha256 && createHash('sha256').update(bytes).digest('hex') !== options.expectedSha256) throw new HashFailure('고정 원본 SHA-256 불일치: 받은 파일을 사용하지 않습니다.');
    return bytes;
  };
  const log = options.log ?? console.log, fetchResource = options.fetch ?? globalThis.fetch;
  const platform = options.platform ?? process.platform;
  const wait = options.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetchResource(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) { await response.body?.cancel(); throw new HttpFailure(response.status); }
      return verify(new Uint8Array(await response.arrayBuffer()));
    } catch (error) {
      lastError = error;
      if (error instanceof HashFailure) break;
      if (error instanceof HttpFailure) {
        if (![408, 429].includes(error.status) && error.status < 500) break;
      } else if (platform === 'win32') {
        log(`Node 연결 실패로 Windows 기본 다운로드를 사용합니다: ${source.hostname}`);
        try { return verify(await (options.nativeDownload ?? windowsDownload)(url, timeoutMs, options.expectedSha256)); }
        catch (nativeError) { lastError = nativeError; if (nativeError instanceof HashFailure) break; }
      }
      if (attempt < attempts) {
        log(`다운로드를 다시 시도합니다 (${attempt + 1}/${attempts}): ${source.hostname}`);
        await wait(1000 * attempt);
      }
    }
  }
  throw new Error(`빌드 파일 다운로드 실패: ${source.hostname}. ${lastError instanceof Error ? lastError.message : '연결 오류'}`, { cause: lastError });
}
