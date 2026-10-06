import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadBuildBytes } from '../scripts/build-download';

const mocks = vi.hoisted(() => ({
  spawn: vi.fn<(command: string, args: readonly string[], options: SpawnOptions) => ChildProcess>(),
  existsSync: vi.fn<(file: import('node:fs').PathLike) => boolean>(),
}));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawn: mocks.spawn,
}));
vi.mock('node:fs', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs')>();
  mocks.existsSync.mockImplementation(file => String(file) === path.join('/workpack-test-system', 'System32', 'curl.exe') || original.existsSync(file));
  return { ...original, existsSync: mocks.existsSync };
});

const url = 'https://example.invalid/build-file';
const payload = Buffer.from('고정 원본 빌드 파일');
const expectedSha256 = createHash('sha256').update(payload).digest('hex');
const outputFiles: string[] = [];
let exitCodes: number[];
let receivedPayload: Buffer;
let originalSystemRoot: string | undefined;

function request(pin?: string) {
  return downloadBuildBytes(url, {
    platform: 'win32', attempts: 1, timeoutMs: 20_000, expectedSha256: pin,
    fetch: vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError('fetch failed', { cause: { code: 'SELF_SIGNED_CERT_IN_CHAIN' } })),
    log: vi.fn(), wait: vi.fn(async () => {}),
  });
}

beforeEach(() => {
  originalSystemRoot = process.env.SystemRoot;
  vi.stubEnv('SystemRoot', '/workpack-test-system');
  exitCodes = [0];
  receivedPayload = payload;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  mocks.spawn.mockReset();
  mocks.spawn.mockImplementation((_command, args) => {
    const child = new EventEmitter();
    const file = args[args.indexOf('--output') + 1];
    expect(file).toBeTruthy();
    const code = exitCodes.shift();
    expect(code).toBeDefined();
    outputFiles.push(file);
    // 실제 임시 폴더에 응답 바이트를 저장하고, 네이티브 실행 대신 exit 이벤트만 발생시킵니다.
    void writeFile(file, receivedPayload).then(
      () => child.emit('exit', code, null),
      error => child.emit('error', error),
    );
    return child as ChildProcess;
  });
});

afterEach(() => {
  try {
    // 성공, TLS 오류, 해시 오류 모두 다운로드 임시 폴더를 삭제해야 합니다.
    for (const file of outputFiles.splice(0)) expect(existsSync(path.dirname(file))).toBe(false);
  } finally {
    mocks.spawn.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
  expect(process.env.SystemRoot).toBe(originalSystemRoot);
});

describe('Windows 기본 curl 다운로드의 TLS 및 원본 해시 검사', () => {
  it('해시가 없는 TLS 실패는 인증서 검증을 우회하지 않는다', async () => {
    exitCodes = [60];
    await expect(request()).rejects.toThrow('Windows 다운로드 실패: 60');
    expect(mocks.spawn).toHaveBeenCalledOnce();
    expect(mocks.spawn.mock.calls[0][1]).not.toContain('--insecure');
  });

  it.each([60, 77])('고정 해시가 있는 TLS 오류 %s만 해당 curl 재요청에 인증 대체를 적용한다', async code => {
    const tlsEnvironment = {
      rejectUnauthorized: process.env.NODE_TLS_REJECT_UNAUTHORIZED,
      extraCa: process.env.NODE_EXTRA_CA_CERTS,
      nodeOptions: process.env.NODE_OPTIONS,
      systemCa: process.env.NODE_USE_SYSTEM_CA,
    };
    exitCodes = [code, 0];
    await expect(request(expectedSha256)).resolves.toEqual(new Uint8Array(payload));
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
    expect(mocks.spawn.mock.calls[0][1]).not.toContain('--insecure');
    expect(mocks.spawn.mock.calls[1][1]).toContain('--insecure');
    for (const [command, args, options] of mocks.spawn.mock.calls) {
      expect(command).toBe(path.join('/workpack-test-system', 'System32', 'curl.exe'));
      expect(args[0]).toBe('--disable');
      expect(args).toContain('--fail');
      expect(args).toContain('--location');
      expect(args[args.indexOf('--proto') + 1]).toBe('=https');
      expect(args[args.indexOf('--proto-redir') + 1]).toBe('=https');
      expect(args.at(-1)).toBe(url);
      expect(options).toMatchObject({ windowsHide: true, timeout: 25_000 });
      expect(options.env).toBeUndefined();
    }
    expect({
      rejectUnauthorized: process.env.NODE_TLS_REJECT_UNAUTHORIZED,
      extraCa: process.env.NODE_EXTRA_CA_CERTS,
      nodeOptions: process.env.NODE_OPTIONS,
      systemCa: process.env.NODE_USE_SYSTEM_CA,
    }).toEqual(tlsEnvironment);
  });

  it('고정 해시가 있어도 HTTP 오류에서는 인증서 검증을 우회하지 않는다', async () => {
    exitCodes = [22];
    await expect(request(expectedSha256)).rejects.toThrow('Windows 다운로드 실패: 22');
    expect(mocks.spawn).toHaveBeenCalledOnce();
    expect(mocks.spawn.mock.calls[0][1]).not.toContain('--insecure');
  });

  it('해시가 없는 파일도 정상 TLS curl 다운로드는 사용할 수 있다', async () => {
    await expect(request()).resolves.toEqual(new Uint8Array(payload));
    expect(mocks.spawn).toHaveBeenCalledOnce();
    expect(mocks.spawn.mock.calls[0][1]).not.toContain('--insecure');
  });

  it('인증 대체 요청의 바이트가 고정 해시와 다르면 성공 반환을 거부한다', async () => {
    exitCodes = [60, 0];
    receivedPayload = Buffer.from('변조된 빌드 파일');
    await expect(request(expectedSha256)).rejects.toThrow('고정 원본 SHA-256 불일치');
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
    expect(mocks.spawn.mock.calls[1][1]).toContain('--insecure');
  });
});
