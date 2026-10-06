import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { downloadBuildBytes } from '../scripts/build-download';

const url = 'https://example.invalid/model.onnx';
const payload = new Uint8Array([1, 2, 3]);
const quiet = { log: vi.fn(), wait: vi.fn(async () => {}) };

describe('빌드 다운로드 재시도와 Windows 연결 대체', () => {
  it('정상 요청은 그대로 반환하고 대체 다운로드를 호출하지 않는다', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(payload)), nativeDownload = vi.fn();
    expect(await downloadBuildBytes(url, { ...quiet, fetch, nativeDownload, platform: 'win32' })).toEqual(payload);
    expect(fetch).toHaveBeenCalledOnce();expect(nativeDownload).not.toHaveBeenCalled();
  });
  it('Node 인증서 연결 실패는 Windows 기본 다운로드로 자동 대체한다', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError('fetch failed', { cause: { code: 'SELF_SIGNED_CERT_IN_CHAIN' } }));
    const nativeDownload = vi.fn(async () => payload);
    expect(await downloadBuildBytes(url, { ...quiet, fetch, nativeDownload, platform: 'win32', timeoutMs: 20_000 })).toEqual(payload);
    expect(nativeDownload).toHaveBeenCalledExactlyOnceWith(url, 20_000, undefined);
  });
  it('일시적 서버 오류를 재시도하고 HTTP 오류를 Windows 우회로 보내지 않는다', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(new Response(payload));
    const nativeDownload = vi.fn(), wait = vi.fn(async () => {});
    expect(await downloadBuildBytes(url, { ...quiet, fetch, nativeDownload, wait, platform: 'win32' })).toEqual(payload);
    expect(fetch).toHaveBeenCalledTimes(2);expect(wait).toHaveBeenCalledExactlyOnceWith(1000);expect(nativeDownload).not.toHaveBeenCalled();
  });
  it('없는 파일은 반복 다운로드나 대체 접속으로 진행하지 않는다', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('', { status: 404 })), nativeDownload = vi.fn(), wait = vi.fn();
    await expect(downloadBuildBytes(url, { ...quiet, fetch, nativeDownload, wait, platform: 'win32' })).rejects.toThrow('HTTP 404');
    expect(fetch).toHaveBeenCalledOnce();expect(nativeDownload).not.toHaveBeenCalled();expect(wait).not.toHaveBeenCalled();
  });
  it('연결 실패가 계속되면 제한된 횟수 이후 실패를 전달한다', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('연결 실패')), wait = vi.fn(async () => {});
    await expect(downloadBuildBytes(url, { ...quiet, fetch, wait, platform: 'darwin' })).rejects.toThrow('연결 실패');
    expect(fetch).toHaveBeenCalledTimes(3);expect(wait).toHaveBeenCalledTimes(2);
  });
  it.each(['http://example.invalid/file', 'https://user:password@example.invalid/file'])('허용되지 않은 주소 %s는 접속 전에 거부한다', async source => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await expect(downloadBuildBytes(source, { ...quiet, fetch })).rejects.toThrow('HTTPS');expect(fetch).not.toHaveBeenCalled();
  });
  it('기본 다운로드에서도 잘못된 원본 해시는 재시도 없이 거부한다', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(payload)), nativeDownload = vi.fn();
    await expect(downloadBuildBytes(url, { ...quiet, fetch, nativeDownload, platform: 'win32', expectedSha256: '0'.repeat(64) })).rejects.toThrow('SHA-256');
    expect(fetch).toHaveBeenCalledOnce();expect(nativeDownload).not.toHaveBeenCalled();
  });
  it('대체 다운로드도 고정 해시를 전달하고 변조된 바이트는 사용하지 않는다', async () => {
    const expectedSha256 = createHash('sha256').update(payload).digest('hex');
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('TLS')), nativeDownload = vi.fn(async () => new Uint8Array([9, 9]));
    await expect(downloadBuildBytes(url, { ...quiet, fetch, nativeDownload, platform: 'win32', expectedSha256 })).rejects.toThrow('SHA-256');
    expect(nativeDownload).toHaveBeenCalledExactlyOnceWith(url, 300_000, expectedSha256);expect(fetch).toHaveBeenCalledOnce();
  });
});
