import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface FileDigest { path: string; bytes: number; sha256: string }
export interface InstalledPackage { name?: string; version?: string; path?: string; extraneous?: boolean; dependencies?: Record<string, InstalledPackage> }
interface PackageMetadata { name?: string; version?: string; license?: unknown; licenses?: unknown }
interface LicensePackage { name: string; version: string; installedPath: string; declaredLicense: unknown; extraneous: boolean; notices: string[] }
interface LicenseInventory { formatVersion: 1; generatedAt: string; scope: string; packages: LicensePackage[]; files: FileDigest[]; warnings: string[] }
export interface ReleaseManifest { formatVersion: 1; appVersion: string; generatedAt: string; platform: 'win32'; arch: 'x64'; packagedRuntimeVerified: boolean; cleanWindowsAcceptance: false; artifacts: FileDigest[] }
const slash = (value: string) => value.split(path.sep).join('/');
function validRelative(relative: string) {
  if (!relative || relative.includes('\\') || /[\r\n\0]/.test(relative) || path.posix.isAbsolute(relative) || relative.split('/').some(part => !part || part === '.' || part === '..') || /^[a-z]:/i.test(relative)) throw new Error('배포 파일 경로가 올바르지 않습니다.');
}

export async function safeExistingFile(root: string, relative: string): Promise<string> {
  validRelative(relative);
  const base = await realpath(root), file = path.resolve(base, ...relative.split('/'));
  const resolved = await realpath(file);
  if (!resolved.startsWith(base + path.sep) || (await lstat(file)).isSymbolicLink() || !(await stat(file)).isFile()) throw new Error('배포 파일의 경로 이탈 또는 심볼릭 링크를 거부했습니다.');
  return file;
}

export async function safeDestination(root: string, relative: string): Promise<string> {
  validRelative(relative);const base = await realpath(root), destination = path.resolve(base, ...relative.split('/'));
  let directory = base;
  for (const segment of relative.split('/').slice(0, -1)) {
    directory = path.join(directory, segment);
    try { const entry = await lstat(directory);if (entry.isSymbolicLink() || !entry.isDirectory()) throw new Error('배포 출력 경로의 심볼릭 링크를 거부했습니다.'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') await mkdir(directory);else throw error; }
  }
  try { if ((await lstat(destination)).isSymbolicLink()) throw new Error('배포 출력 경로의 심볼릭 링크를 거부했습니다.'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return destination;
}

export async function hashFile(root: string, relative: string): Promise<FileDigest> {
  const file = await safeExistingFile(root, relative), before = await stat(file), hash = createHash('sha256');let bytes = 0;
  for await (const chunk of createReadStream(file)) { hash.update(chunk);bytes += chunk.length; }
  const after = await stat(file);
  if (bytes !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error('해시 계산 중 배포 파일이 변경되었습니다.');
  return { path: relative, bytes, sha256: hash.digest('hex') };
}

async function readInstalledTree(root: string): Promise<InstalledPackage> {
  const candidates = [process.env.npm_execpath, path.resolve(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), path.resolve(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')];
  const npm = candidates.find(value => value && existsSync(value));if (!npm) throw new Error('npm CLI 경로가 없습니다. npm run package 또는 npm run make:windows로 실행하세요.');
  const json = await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, [npm, 'ls', '--omit=dev', '--all', '--json', '--long'], { cwd: root, env: { ...process.env, npm_config_offline: 'true' }, windowsHide: true });
    let stdout = '', stderr = '';child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject);child.once('exit', code => { if (code === 0) resolve(stdout);else reject(new Error('설치된 실행 의존성 목록을 확인하지 못했습니다. npm ci를 다시 실행하세요.', { cause: stderr })); });
  });
  return JSON.parse(json) as InstalledPackage;
}

async function noticeFiles(folder: string): Promise<string[]> {
  const result: string[] = [];
  const visit = async (relative: string) => {
    const directory = path.join(folder, relative);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const candidate = path.join(relative, entry.name);
      if (entry.isSymbolicLink()) {
        if (/license|licence|notice|copying|copyright/i.test(entry.name)) throw new Error('라이선스 파일의 심볼릭 링크는 허용하지 않습니다.');
        continue;
      }
      if (entry.isDirectory()) await visit(candidate);
      else if (entry.isFile() && (/^(?:licen[cs]es?|notices?|copying|copyright)(?:[._-]|$)/i.test(entry.name) || /(?:license|licence|notice|copyright).*\.(?:txt|md|html?|license|notice)$/i.test(entry.name) || /\.(?:licen[cs]e|notice|copying|copyright)$/i.test(entry.name))) result.push(slash(candidate));
    }
  };
  await visit('');return result.sort();
}

export async function generateLicenseInventory(projectRoot: string, output: string, suppliedTree?: InstalledPackage): Promise<LicenseInventory> {
  const root = await realpath(projectRoot), tree = suppliedTree ?? await readInstalledTree(root), seen = new Set<string>(), packages: LicensePackage[] = [], files: FileDigest[] = [], warnings: string[] = [];
  await mkdir(output, { recursive: true });
  const copy = async (sourceRoot: string, sourceRelative: string, destination: string) => {
    const source = await safeExistingFile(sourceRoot, sourceRelative);await copyFile(source, await safeDestination(output, destination));files.push(await hashFile(output, destination));
  };
  const visit = async (node: InstalledPackage) => {
    for (const [dependencyName, dependency] of Object.entries(node.dependencies ?? {})) {
      if (!dependency.path || !dependency.version) continue;
      const installed = await realpath(dependency.path);
      if (!installed.startsWith(path.join(root, 'node_modules') + path.sep)) throw new Error('프로젝트 밖의 의존성 경로를 배포 목록에 포함할 수 없습니다.');
      if (seen.has(installed)) { await visit(dependency);continue; }seen.add(installed);
      const metadata = JSON.parse(await readFile(await safeExistingFile(installed, 'package.json'), 'utf8')) as PackageMetadata;
      const name = metadata.name ?? dependencyName, version = metadata.version ?? dependency.version, installedPath = slash(path.relative(root, installed));
      const folder = 'licenses/npm/' + encodeURIComponent(name + '@' + version) + '-' + createHash('sha256').update(installedPath).digest('hex').slice(0, 12);
      const notices = await noticeFiles(installed), destinations: string[] = [];
      for (const relative of notices) { const destination = folder + '/' + relative;await copy(installed, relative, destination);destinations.push(destination); }
      const declaredLicense = metadata.license ?? metadata.licenses ?? null;
      if (!declaredLicense) warnings.push(`${name}@${version}: package.json에 라이선스 선언이 없습니다.`);
      if (!destinations.length) warnings.push(`${name}@${version}: 설치된 패키지에서 별도 라이선스·고지 파일을 찾지 못했습니다.`);
      packages.push({ name, version, installedPath, declaredLicense, extraneous: !!dependency.extraneous, notices: destinations });
      await visit(dependency);
    }
  };
  await visit(tree);
  // 실행 파일 밖에서도 관리자가 오프라인으로 열 수 있는 고지 및 사용설명서입니다.
  for (const [source, destination] of [
    ['LICENSE', 'licenses/workpack/LICENSE'],
    ['NOTICE', 'licenses/workpack/NOTICE'],
    ['resources/models/Xenova/multilingual-e5-small/LICENSE', 'licenses/models/embedding-LICENSE'],
    ['resources/models/kordoc/ppocr/LICENSE', 'licenses/models/ocr-LICENSE'],
    ['public/fonts/LICENSE.txt', 'licenses/fonts/LICENSE.txt'],
    ['node_modules/electron/dist/LICENSE', 'licenses/electron/LICENSE'],
    ['node_modules/electron/dist/LICENSES.chromium.html', 'licenses/electron/LICENSES.chromium.html'],
    ['docs/오프라인_사용설명서.md', '오프라인_사용설명서.md'],
    ['docs/구독과API설정.md', '구독과API설정.md'],
    ['docs/0.6.0-사무인수인계서.md','office-handover-guide.md'],
    ['docs/images/workpack-office-0.6.png','images/workpack-office-0.6.png'],
  ]) await copy(root, source, destination);
  const inventory: LicenseInventory = { formatVersion: 1, generatedAt: new Date().toISOString(), scope: '현재 플랫폼 npm 설치 트리의 실행 의존성 및 발견된 고지 파일입니다. extraneous 항목은 표시하며, 이 목록은 법적 라이선스 검토나 재배포 허가를 대신하지 않습니다.', packages: packages.sort((a, b) => a.installedPath.localeCompare(b.installedPath)), files: files.sort((a, b) => a.path.localeCompare(b.path)), warnings };
  await writeFile(await safeDestination(output, 'license-inventory.json'), JSON.stringify(inventory, null, 2) + '\n');
  return inventory;
}

export async function verifyLicenseInventory(root: string): Promise<void> {
  const inventory = JSON.parse(await readFile(await safeExistingFile(root, 'license-inventory.json'), 'utf8')) as LicenseInventory;
  if (inventory.formatVersion !== 1 || !Array.isArray(inventory.packages) || !Array.isArray(inventory.files)) throw new Error('라이선스 배포 목록 형식이 잘못되었습니다.');
  const paths = new Set<string>();
  for (const expected of inventory.files) {
    if (paths.has(expected.path)) throw new Error('라이선스 배포 목록 경로가 중복되었습니다.');paths.add(expected.path);
    const actual = await hashFile(root, expected.path);if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) throw new Error(`라이선스·설명서 무결성 오류: ${expected.path}`);
  }
  for (const mandatory of ['licenses/models/embedding-LICENSE', 'licenses/models/ocr-LICENSE', 'licenses/fonts/LICENSE.txt', 'licenses/electron/LICENSE', 'licenses/electron/LICENSES.chromium.html', '오프라인_사용설명서.md','office-handover-guide.md','images/workpack-office-0.6.png']) if (!paths.has(mandatory)) throw new Error(`필수 고지·설명서 누락: ${mandatory}`);
  for (const item of inventory.packages) if (!Array.isArray(item.notices) || item.notices.some(notice => !paths.has(notice))) throw new Error('패키지 라이선스 고지 참조가 올바르지 않습니다.');
}

export async function generateReleaseManifest(root: string, artifacts: string[], appVersion: string, packagedRuntimeVerified = false): Promise<ReleaseManifest> {
  const unique = new Set<string>(), entries: FileDigest[] = [];
  for (const file of artifacts) {
    const relative = slash(path.relative(root, path.resolve(file)));
    if (!/\.(?:exe|zip)$/i.test(relative)) continue;
    if (unique.has(relative.toLocaleLowerCase())) throw new Error('릴리스 파일 경로가 중복되었습니다.');unique.add(relative.toLocaleLowerCase());entries.push(await hashFile(root, relative));
  }
  if (!entries.some(entry => /\.exe$/i.test(entry.path)) || !entries.some(entry => /\.zip$/i.test(entry.path))) throw new Error('현재 빌드의 설치 EXE와 배포 ZIP이 모두 필요합니다.');
  const manifest: ReleaseManifest = { formatVersion: 1, appVersion, generatedAt: new Date().toISOString(), platform: 'win32', arch: 'x64', packagedRuntimeVerified, cleanWindowsAcceptance: false, artifacts: entries.sort((a, b) => a.path.localeCompare(b.path)) };
  await writeFile(await safeDestination(root, 'release-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const digest = await hashFile(root, 'release-manifest.json');
  await writeFile(await safeDestination(root, 'SHA256SUMS.txt'), [...manifest.artifacts, digest].map(entry => `${entry.sha256}  ${entry.path}`).join('\n') + '\n');
  return manifest;
}

export async function verifyReleaseManifest(root: string): Promise<ReleaseManifest> {
  const manifest = JSON.parse(await readFile(await safeExistingFile(root, 'release-manifest.json'), 'utf8')) as ReleaseManifest;
  if (manifest.formatVersion !== 1 || !Array.isArray(manifest.artifacts) || !manifest.artifacts.length || manifest.platform !== 'win32' || manifest.arch !== 'x64' || manifest.cleanWindowsAcceptance !== false) throw new Error('릴리스 목록 형식이 잘못되었습니다.');
  const paths = new Set<string>();
  for (const expected of manifest.artifacts) {
    if (!/\.(exe|zip)$/i.test(expected.path) || paths.has(expected.path.toLocaleLowerCase())) throw new Error('릴리스 파일 경로가 중복되거나 잘못되었습니다.');paths.add(expected.path.toLocaleLowerCase());
    const actual = await hashFile(root, expected.path);if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) throw new Error(`릴리스 파일 무결성 오류: ${expected.path}`);
  }
  if (!manifest.artifacts.some(entry => /\.exe$/i.test(entry.path)) || !manifest.artifacts.some(entry => /\.zip$/i.test(entry.path))) throw new Error('설치 EXE 또는 ZIP 누락');
  const digest = await hashFile(root, 'release-manifest.json'), sums = [...manifest.artifacts, digest].map(entry => `${entry.sha256}  ${entry.path}`).join('\n') + '\n';
  if (await readFile(await safeExistingFile(root, 'SHA256SUMS.txt'), 'utf8') !== sums) throw new Error('SHA256SUMS 목록과 릴리스 목록이 일치하지 않습니다.');
  return manifest;
}

async function main() {
  const root = process.cwd();
  if (process.argv.includes('--licenses')) { const inventory = await generateLicenseInventory(root, path.join(root, 'out/release-resources'));await verifyLicenseInventory(path.join(root, 'out/release-resources'));console.log(`실행 의존성 ${inventory.packages.length}개 · 고지/설명서 ${inventory.files.length}개 수집 · 추가 확인 ${inventory.warnings.length}건`);return; }
  if (process.argv.includes('--verify')) { await verifyReleaseManifest(path.join(root, 'out/make'));console.log('릴리스 파일 및 SHA256SUMS 검증 성공');return; }
  const index = process.argv.indexOf('--artifacts');if (index < 0) throw new Error('--licenses, --verify 또는 --artifacts <현재 빌드 산출물...> 인수가 필요합니다.');
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as { version: string };
  await generateReleaseManifest(path.join(root, 'out/make'), process.argv.slice(index + 1), pkg.version, true);await verifyReleaseManifest(path.join(root, 'out/make'));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main().catch(error => { console.error(error instanceof Error ? error.message : error);process.exitCode = 1; });
