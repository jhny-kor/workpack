import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { generateLicenseInventory, generateReleaseManifest, hashFile, safeExistingFile, verifyLicenseInventory, verifyReleaseManifest, type InstalledPackage } from '../scripts/release-metadata';

const roots: string[] = [];
function root() { const value = mkdtempSync(join(tmpdir(), 'workpack-release-'));roots.push(value);return value; }
function put(folder: string, name: string, value: string | Buffer) { const file = join(folder, name);mkdirSync(join(file, '..'), { recursive: true });writeFileSync(file, value);return file; }
function licenses() {
  const project = root(), output = join(project, 'output'), dependency = join(project, 'node_modules/example');
  put(project, 'node_modules/example/package.json', JSON.stringify({ name: 'example', version: '1.0.0', license: 'MIT' }));put(dependency, 'LICENSE', '합성 라이선스 원문');put(dependency, 'THIRD_PARTY/other.LICENSE', '합성 제삼자 고지');
  for (const path of ['LICENSE', 'NOTICE', 'resources/models/Xenova/multilingual-e5-small/LICENSE', 'resources/models/kordoc/ppocr/LICENSE', 'public/fonts/LICENSE.txt', 'docs/오프라인_사용설명서.md', 'docs/구독과API설정.md', 'docs/0.6.0-사무인수인계서.md', 'docs/images/workpack-office-0.6.png', 'node_modules/electron/dist/LICENSE', 'node_modules/electron/dist/LICENSES.chromium.html']) put(project, path, '합성 고지 자료 ' + path);
  const tree: InstalledPackage = { dependencies: { example: { name: 'example', version: '1.0.0', path: dependency } } };return { project, output, dependency, tree };
}
afterEach(() => { for (const value of roots.splice(0)) rmSync(value, { recursive: true, force: true }); });

describe('폐쇄망 배포 고지 및 릴리스 파일 무결성', () => {
  it('현재 산출물 EXE·ZIP을 스트리밍 해시하고 실제 Windows 시험 상태를 부풀리지 않는다', async () => {
    const folder = root(), executable = put(folder, 'squirrel/WorkPackSetup.exe', Buffer.alloc(5 * 1024 * 1024, 17)), zip = put(folder, 'zip/WorkPack.zip', '합성 ZIP'), stale = put(folder, 'zip/previous.zip', '이전 산출물');
    const result = await generateReleaseManifest(folder, [executable, zip], '0.3.0');expect(result.artifacts).toHaveLength(2);expect(result.artifacts.some(file => file.path.endsWith(stale))).toBe(false);expect(result.packagedRuntimeVerified).toBe(false);expect(result.cleanWindowsAcceptance).toBe(false);
    expect(result.artifacts[0].sha256).toBe(createHash('sha256').update(readFileSync(executable)).digest('hex'));expect((await verifyReleaseManifest(folder)).appVersion).toBe('0.3.0');expect(readFileSync(join(folder, 'SHA256SUMS.txt'), 'utf8')).toContain('release-manifest.json');
  });
  it('산출물 변조·경로 이탈·누락·중복을 명확하게 거부한다', async () => {
    const folder = root(), executable = put(folder, 'setup.exe', '합성 EXE'), zip = put(folder, 'app.zip', '합성 ZIP');
    await expect(generateReleaseManifest(folder, [executable], '0.3.0')).rejects.toThrow('EXE와 배포 ZIP');
    await expect(generateReleaseManifest(folder, [executable, executable, zip], '0.3.0')).rejects.toThrow('중복');
    await generateReleaseManifest(folder, [executable, zip], '0.3.0');writeFileSync(zip, '변조');await expect(verifyReleaseManifest(folder)).rejects.toThrow('무결성');
    await expect(hashFile(folder, '../outside.exe')).rejects.toThrow('경로');await expect(safeExistingFile(folder, 'C:/outside.exe')).rejects.toThrow('경로');
  });
  it('검증 시 조작된 manifest 경로와 SHA256SUMS 자체 변조도 거부한다', async () => {
    const folder = root(), executable = put(folder, 'setup.exe', '합성 EXE'), zip = put(folder, 'app.zip', '합성 ZIP');
    const manifest = await generateReleaseManifest(folder, [executable, zip], '0.3.0');put(folder, 'SHA256SUMS.txt', '조작');await expect(verifyReleaseManifest(folder)).rejects.toThrow('SHA256SUMS');
    manifest.artifacts[0].path = '../outside.exe';put(folder, 'release-manifest.json', JSON.stringify(manifest));await expect(verifyReleaseManifest(folder)).rejects.toThrow('경로');
  });
  it('실제 설치 경로의 라이선스·제삼자 고지 및 모델·글꼴·한국어 설명서를 모은다', async () => {
    const f = licenses(), result = await generateLicenseInventory(f.project, f.output, f.tree);expect(result.packages).toHaveLength(1);expect(result.packages[0]).toMatchObject({ name: 'example', version: '1.0.0', declaredLicense: 'MIT', extraneous: false });expect(result.packages[0].notices).toHaveLength(2);expect(result.files).toHaveLength(13);expect(result.warnings).toEqual([]);await verifyLicenseInventory(f.output);
    expect(result.files.some(file=>file.path==='구독과API설정.md')).toBe(true);
    for(const [source,destination] of [['docs/0.6.0-사무인수인계서.md','office-handover-guide.md'],['docs/images/workpack-office-0.6.png','images/workpack-office-0.6.png']])expect(readFileSync(join(f.output,destination))).toEqual(readFileSync(join(f.project,source)));
    for (const name of ['LICENSE', 'NOTICE']) {
      expect(result.files.some(file => file.path === `licenses/workpack/${name}`)).toBe(true);
      expect(readFileSync(join(f.output, 'licenses/workpack', name))).toEqual(readFileSync(join(f.project, name)));
    }
    put(f.output, result.packages[0].notices[0], '변조된 고지');await expect(verifyLicenseInventory(f.output)).rejects.toThrow('무결성');
  });
  it('알 수 없는 라이선스는 허가로 추정하지 않고 확인 항목으로 기록한다', async () => {
    const f = licenses(), unknown = join(f.project, 'node_modules/unknown');put(unknown, 'package.json', JSON.stringify({ name: 'unknown', version: '1' }));f.tree.dependencies!.unknown = { version: '1', path: unknown, extraneous: true };
    const result = await generateLicenseInventory(f.project, f.output, f.tree);expect(result.warnings.some(warning => warning.includes('라이선스 선언'))).toBe(true);expect(result.packages.find(item => item.name === 'unknown')).toMatchObject({ declaredLicense: null, extraneous: true, notices: [] });
  });
  it('외부 의존성 경로와 목록 파일 경로 조작을 차단한다', async () => {
    const f = licenses(), outside = root();put(outside, 'package.json', '{}');f.tree.dependencies!.escape = { version: '1', path: outside };await expect(generateLicenseInventory(f.project, f.output, f.tree)).rejects.toThrow('프로젝트 밖');
    delete f.tree.dependencies!.escape;const inventory = await generateLicenseInventory(f.project, f.output, f.tree);inventory.files[0].path = '../outside';put(f.output, 'license-inventory.json', JSON.stringify(inventory));await expect(verifyLicenseInventory(f.output)).rejects.toThrow('경로');
  });
  it.skipIf(process.platform === 'win32')('고지 파일 및 출력 디렉터리 심볼릭 링크를 통해 외부 파일을 읽거나 쓰지 않는다', async () => {
    const f = licenses(), outside = root();put(outside, 'NOTICE', '외부 자료');symlinkSync(join(outside, 'NOTICE'), join(f.dependency, 'NOTICE'));await expect(generateLicenseInventory(f.project, f.output, f.tree)).rejects.toThrow('심볼릭 링크');
    const other = licenses();mkdirSync(other.output);symlinkSync(outside, join(other.output, 'licenses'));await expect(generateLicenseInventory(other.project, other.output, other.tree)).rejects.toThrow('심볼릭 링크');expect(readdirSync(outside)).toEqual(['NOTICE']);
  });
});
