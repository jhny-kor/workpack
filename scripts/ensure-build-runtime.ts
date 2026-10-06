import { existsSync, readFileSync } from 'node:fs';
import { copyFile, rename, unlink, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadArtifact } from '@electron/get';
import { downloadBuildBytes } from './build-download';
import { ensureBuildNotices } from './ensure-build-notices';
import { hashFile, safeDestination, safeExistingFile } from './release-metadata';

export async function ensureBuildRuntime(options: {
  root: string; offline?: boolean; platform?: NodeJS.Platform; arch?: string;
  prepareElectron?: () => Promise<void>; prepareNotices?: () => Promise<unknown>;
  log?: (message: string) => void;
}): Promise<void> {
  const root = path.resolve(options.root), platform = options.platform ?? process.platform, arch = options.arch ?? process.arch;
  const log = options.log ?? console.log;
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string }> };
  const electronRoot = path.join(root, 'node_modules/electron');
  const metadata = JSON.parse(readFileSync(await safeExistingFile(root, 'node_modules/electron/package.json'), 'utf8')) as { name: string; version: string };
  if (metadata.name !== 'electron' || lock.packages['node_modules/electron']?.version !== metadata.version) throw new Error('Electron 설치 버전이 잠금 파일과 다릅니다. 빌드 스크립트에서 의존성을 다시 준비하세요.');
  const checksums = JSON.parse(readFileSync(await safeExistingFile(root, 'node_modules/electron/checksums.json'), 'utf8')) as Record<string, string>;
  const filename = `electron-v${metadata.version}-${platform}-${arch}.zip`;
  if (!/^[a-f0-9]{64}$/.test(checksums[filename] ?? '')) throw new Error('고정 Electron 버전의 원본 해시가 없습니다.');
  // Forge에도 같은 ZIP을 전달하여 포장 단계에서 기본 TLS 다운로드를 반복하지 않습니다.
  const zipRelative = `out/build-cache/electron-zips/${filename}`;
  const zipPath = await safeDestination(root, zipRelative);
  const zipReady = existsSync(zipPath) && (await hashFile(root, zipRelative)).sha256 === checksums[filename];
  if (!zipReady) {
    if (options.offline) throw new Error('오프라인 빌드에 필요한 Electron 포장 ZIP이 없거나 손상되었습니다. 기본 빌드로 자동 준비하세요.');
    log(`Electron ${metadata.version} ${platform}/${arch} 포장 파일을 자동 다운로드합니다.`);
    await safeDestination(root, 'out/build-cache/electron/.cache-anchor');
    const archive = await downloadArtifact({
      version: metadata.version, artifactName: 'electron', platform, arch, checksums,
      cacheRoot: path.join(root, 'out/build-cache/electron'),
      downloader: { download: async (url: string, destination: string) => {
        await writeFile(destination, await downloadBuildBytes(url, { timeoutMs: 600_000, expectedSha256: checksums[filename] }));
      } },
    });
    const temporaryRelative = `${zipRelative}.${randomUUID()}.partial`, temporary = await safeDestination(root, temporaryRelative);
    try {
      await copyFile(archive, temporary, constants.COPYFILE_EXCL);
      if ((await hashFile(root, temporaryRelative)).sha256 !== checksums[filename]) throw new Error('Electron 포장 파일 원본 해시가 일치하지 않습니다.');
      await safeDestination(root, zipRelative);await rename(temporary, zipPath);
    } finally { await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }); }
  }
  const executable = platform === 'win32' ? 'electron.exe' : platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron';
  const ready = () => {
    try {
      return readFileSync(path.join(electronRoot, 'dist/version'), 'utf8').trim().replace(/^v/, '') === metadata.version
        && readFileSync(path.join(electronRoot, 'path.txt'), 'utf8').trim() === executable
        && [executable, 'LICENSE', 'LICENSES.chromium.html'].every(file => existsSync(path.join(electronRoot, 'dist', file)));
    } catch { return false; }
  };
  if (!ready()) {
    if (options.offline) throw new Error('오프라인 빌드에 필요한 Electron 실행 파일·고지가 없습니다. 기본 빌드 명령으로 자동 준비하세요.');
    log(`Electron ${metadata.version} ${platform}/${arch} 실행 환경을 자동 준비합니다.`);
    await (options.prepareElectron ?? (async () => {
      const dist = path.join(electronRoot, 'dist');
      await safeDestination(root, 'node_modules/electron/dist/version');
      const pathFile = await safeDestination(root, 'node_modules/electron/path.txt');
      const { extract } = await import('@electron-internal/extract-zip');
      await extract(zipPath, { dir: dist });
      await writeFile(pathFile, executable);
    }))();
    if (!ready()) throw new Error('Electron 자동 준비 결과가 불완전합니다. 설치 파일 생성을 중단합니다.');
  }
  await (options.prepareNotices ?? (() => ensureBuildNotices({ root, offline: options.offline, log })))();
  log('빌드 실행 환경·필수 고지 준비 완료');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void ensureBuildRuntime({ root: process.cwd(), offline: process.argv.includes('--offline') })
    .catch((error: unknown) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
