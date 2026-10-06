import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureBuildRuntime } from '../scripts/ensure-build-runtime';

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'workpack-runtime-prepare-'));roots.push(root);
  const put = (file: string, text: string) => { const destination = path.join(root, file);mkdirSync(path.dirname(destination), { recursive: true });writeFileSync(destination, text); };
  put('package-lock.json', JSON.stringify({ packages: { 'node_modules/electron': { version: '44.5.1' } } }));
  put('node_modules/electron/package.json', JSON.stringify({ name: 'electron', version: '44.5.1' }));
  const zip = '합성 Electron ZIP', filename = 'electron-v44.5.1-win32-x64.zip';
  put('node_modules/electron/checksums.json', JSON.stringify({ [filename]: createHash('sha256').update(zip).digest('hex') }));
  put('out/build-cache/electron-zips/' + filename, zip);
  const install = async () => {
    put('node_modules/electron/path.txt', 'electron.exe');put('node_modules/electron/dist/version', '44.5.1');
    for (const name of ['electron.exe', 'LICENSE', 'LICENSES.chromium.html']) put('node_modules/electron/dist/' + name, '합성 시험 파일');
  };
  return { root, put, install };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const quiet = { platform: 'win32' as const, arch: 'x64', log: () => {} };

describe('빌드 전 Electron 자동 준비', () => {
  it('정상 실행 환경은 오프라인에서도 다운로드 없이 고지를 확인한다', async () => {
    const f = fixture();await f.install();const prepareElectron = vi.fn(), prepareNotices = vi.fn(async () => {});
    await ensureBuildRuntime({ ...quiet, root: f.root, offline: true, prepareElectron, prepareNotices });
    expect(prepareElectron).not.toHaveBeenCalled();expect(prepareNotices).toHaveBeenCalledOnce();
  });
  it('미설치 환경은 준비 후 버전·실행 파일·고지를 다시 확인한다', async () => {
    const f = fixture(), prepareElectron = vi.fn(f.install), prepareNotices = vi.fn(async () => {});
    await ensureBuildRuntime({ ...quiet, root: f.root, prepareElectron, prepareNotices });
    expect(prepareElectron).toHaveBeenCalledOnce();expect(prepareNotices).toHaveBeenCalledOnce();
  });
  it('오프라인에서 미설치 환경은 다운로드를 하지 않고 중단한다', async () => {
    const f = fixture(), prepareElectron = vi.fn();
    await expect(ensureBuildRuntime({ ...quiet, root: f.root, offline: true, prepareElectron })).rejects.toThrow('오프라인');
    expect(prepareElectron).not.toHaveBeenCalled();
  });
  it('고지 파일만 누락되어도 준비와 재검증을 실행한다', async () => {
    const f = fixture();await f.install();rmSync(path.join(f.root, 'node_modules/electron/dist/LICENSE'));
    const prepareElectron = vi.fn(f.install);
    await ensureBuildRuntime({ ...quiet, root: f.root, prepareElectron, prepareNotices: async () => {} });expect(prepareElectron).toHaveBeenCalledOnce();
  });
  it('준비가 불완전하면 고지 수집·포장 단계로 넘어가지 않는다', async () => {
    const f = fixture(), prepareNotices = vi.fn();
    await expect(ensureBuildRuntime({ ...quiet, root: f.root, prepareElectron: async () => {}, prepareNotices })).rejects.toThrow('불완전');
    expect(prepareNotices).not.toHaveBeenCalled();
  });
  it('잠금 버전과 다른 설치는 다운로드로 덮어쓰지 않는다', async () => {
    const f = fixture();f.put('node_modules/electron/package.json', JSON.stringify({ name: 'electron', version: '99.0.0' }));
    const prepareElectron = vi.fn();
    await expect(ensureBuildRuntime({ ...quiet, root: f.root, prepareElectron })).rejects.toThrow('잠금');expect(prepareElectron).not.toHaveBeenCalled();
  });
  it('실행 환경이 있어도 오프라인의 포장 ZIP 손상을 놓치지 않는다', async () => {
    const f = fixture();await f.install();f.put('out/build-cache/electron-zips/electron-v44.5.1-win32-x64.zip', '손상 ZIP');
    await expect(ensureBuildRuntime({ ...quiet, root: f.root, offline: true })).rejects.toThrow('포장 ZIP');
  });
});
