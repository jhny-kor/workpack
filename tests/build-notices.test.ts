import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureBuildNotices } from '../scripts/ensure-build-notices';

// microsoft/onnxruntime v1.30.0/LICENSE의 정확한 원문입니다. 시험 중 네트워크는 사용하지 않습니다.
const LICENSE = Buffer.from(`MIT License

Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`);
const roots: string[] = [];
function fixture() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'workpack-build-notices-'))); roots.push(root);
  const folder = path.join(root, 'node_modules/onnxruntime-node'), license = path.join(folder, 'LICENSE');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name: 'onnxruntime-node', version: '1.30.0' }));
  writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/onnxruntime-node': { version: '1.30.0' } } }));
  const download = vi.fn(async (_url: string) => new Uint8Array(LICENSE)), log = vi.fn();
  return { root, folder, license, download, log };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('빌드 고지의 공식 버전 자동 복구', () => {
  it('시험 원문의 크기와 공식 고정 해시가 일치한다', () => {
    expect(LICENSE.length).toBe(1073);
    expect(createHash('sha256').update(LICENSE).digest('hex')).toBe('2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c');
  });
  it.each([false, true])('정상 고지는 오프라인=%s에서도 네트워크 없이 재사용한다', async offline => {
    const f = fixture(); writeFileSync(f.license, LICENSE);
    await expect(ensureBuildNotices({ ...f, offline })).resolves.toEqual({ downloaded: false, files: 1 });
    expect(f.download).not.toHaveBeenCalled();
    expect(readdirSync(f.folder).sort()).toEqual(['LICENSE', 'package.json']);
  });
  it.each(['missing', 'corrupt'])('%s 고지는 정확한 공식 URL에서 받아 복구한다', async state => {
    const f = fixture(); if (state === 'corrupt') writeFileSync(f.license, 'broken');
    await expect(ensureBuildNotices(f)).resolves.toEqual({ downloaded: true, files: 1 });
    expect(f.download).toHaveBeenCalledExactlyOnceWith('https://raw.githubusercontent.com/microsoft/onnxruntime/v1.30.0/LICENSE');
    expect(readFileSync(f.license)).toEqual(LICENSE);
    expect(readdirSync(f.folder).sort()).toEqual(['LICENSE', 'package.json']);
  });
  it('오프라인의 누락 고지는 다운로드 없이 명확한 오류로 중단한다', async () => {
    const f = fixture();
    await expect(ensureBuildNotices({ ...f, offline: true })).rejects.toThrow(/오프라인.*LICENSE/);
    expect(f.download).not.toHaveBeenCalled();
    expect(readdirSync(f.folder)).toEqual(['package.json']);
  });
  it.each(['installed', 'lock', 'name', 'missing-lock-entry', 'link-lock'])('%s 패키지/잠금 불일치는 복구 전에 거부한다', async state => {
    const f = fixture();
    if (state === 'installed' || state === 'name') writeFileSync(path.join(f.folder, 'package.json'), JSON.stringify({ name: state === 'name' ? 'other-package' : 'onnxruntime-node', version: state === 'installed' ? '1.29.0' : '1.30.0' }));
    else writeFileSync(path.join(f.root, 'package-lock.json'), JSON.stringify({ packages: state === 'missing-lock-entry' ? {} : { 'node_modules/onnxruntime-node': { version: state === 'lock' ? '1.29.0' : '1.30.0', link: state === 'link-lock' } } }));
    await expect(ensureBuildNotices(f)).rejects.toThrow(/잠금 파일과 설치 패키지/);
    expect(f.download).not.toHaveBeenCalled();
  });
  it('이미 존재하는 잠금 파일을 보존하고 다운로드하지 않는다', async () => {
    const f = fixture(), lock = path.join(f.folder, '.workpack-license.lock'); writeFileSync(lock, 'another build');
    await expect(ensureBuildNotices(f)).rejects.toThrow(/잠금/);
    expect(f.download).not.toHaveBeenCalled(); expect(readFileSync(lock, 'utf8')).toBe('another build');
  });
  it('package-lock.json이 없으면 설치 버전을 추정해서 다운로드하지 않는다', async () => {
    const f = fixture(); rmSync(path.join(f.root, 'package-lock.json'));
    await expect(ensureBuildNotices(f)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(f.download).not.toHaveBeenCalled(); expect(readdirSync(f.folder)).toEqual(['package.json']);
  });
  it.each(['size', 'sha'])('다운로드 %s 불일치는 기존 파일을 변경하지 않는다', async state => {
    const f = fixture(); writeFileSync(f.license, 'old broken notice');
    const damaged = Buffer.from(LICENSE); damaged[0] ^= 1;
    f.download.mockResolvedValue(state === 'size' ? new Uint8Array([1]) : damaged);
    await expect(ensureBuildNotices(f)).rejects.toThrow(/크기 또는 SHA-256/);
    expect(readFileSync(f.license, 'utf8')).toBe('old broken notice');
    expect(readdirSync(f.folder).sort()).toEqual(['LICENSE', 'package.json']);
  });
  it('다운로드 실패 후 잠금을 해제하고 원본 상태를 보존한다', async () => {
    const f = fixture(); f.download.mockRejectedValue(new Error('network unavailable'));
    await expect(ensureBuildNotices(f)).rejects.toThrow('network unavailable');
    expect(readdirSync(f.folder)).toEqual(['package.json']);
  });
  it('다운로드 중 생성된 대상 파일은 덮어쓰지 않는다', async () => {
    const f = fixture(); f.download.mockImplementation(async () => { writeFileSync(f.license, 'new owner'); return LICENSE; });
    await expect(ensureBuildNotices(f)).rejects.toThrow(/대상 파일이 변경/);
    expect(readFileSync(f.license, 'utf8')).toBe('new owner');
    expect(readdirSync(f.folder).sort()).toEqual(['LICENSE', 'package.json']);
  });
  it('다운로드 중 설치 버전이 달라지면 게시하지 않는다', async () => {
    const f = fixture(); f.download.mockImplementation(async () => { writeFileSync(path.join(f.folder, 'package.json'), JSON.stringify({ name: 'onnxruntime-node', version: '1.31.0' })); return LICENSE; });
    await expect(ensureBuildNotices(f)).rejects.toThrow(/잠금 파일과 설치 패키지/);
    expect(readdirSync(f.folder)).toEqual(['package.json']);
  });
  it('프로젝트 밖 패키지 디렉터리 연결을 거부한다', async () => {
    const f = fixture(), other = fixture(); rmSync(f.folder, { recursive: true });
    symlinkSync(other.folder, f.folder, 'junction');
    await expect(ensureBuildNotices(f)).rejects.toThrow(/심볼릭 링크/);
    expect(f.download).not.toHaveBeenCalled(); expect(readdirSync(other.folder)).toEqual(['package.json']);
  });
  it.skipIf(process.platform === 'win32')('고지 파일 심볼릭 링크는 외부 파일을 건드리지 않고 거부한다', async () => {
    const f = fixture(), other = fixture(); writeFileSync(other.license, LICENSE); symlinkSync(other.license, f.license, 'file');
    await expect(ensureBuildNotices(f)).rejects.toThrow(/심볼릭 링크/);
    expect(f.download).not.toHaveBeenCalled(); expect(readFileSync(other.license)).toEqual(LICENSE);
  });
  it.skipIf(process.platform === 'win32')('잠금 파일 심볼릭 링크는 보존하고 거부한다', async () => {
    const f = fixture(), other = fixture(); writeFileSync(other.license, 'unrelated'); symlinkSync(other.license, path.join(f.folder, '.workpack-license.lock'), 'file');
    await expect(ensureBuildNotices(f)).rejects.toThrow(/잠금/);
    expect(f.download).not.toHaveBeenCalled(); expect(readFileSync(other.license, 'utf8')).toBe('unrelated');
  });
});
