import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadBuildBytes } from './build-download';

const PACKAGE = 'onnxruntime-node', VERSION = '1.30.0';
const LICENSE_URL = `https://raw.githubusercontent.com/microsoft/onnxruntime/v${VERSION}/LICENSE`;
const LICENSE_BYTES = 1073, LICENSE_SHA256 = '2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c';
const LOCK_NAME = '.workpack-license.lock';
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const validLicense = (bytes: Uint8Array) => bytes.length === LICENSE_BYTES && digest(bytes) === LICENSE_SHA256;

async function safePath(root: string, relative: string, allowMissing = false): Promise<string> {
  const segments = relative.split('/');
  let candidate = root;
  for (const [index, segment] of segments.entries()) {
    candidate = path.join(candidate, segment);
    try {
      const entry = await lstat(candidate);
      if (entry.isSymbolicLink() || (index < segments.length - 1 ? !entry.isDirectory() : !entry.isFile())) throw new Error('빌드 고지 파일의 심볼릭 링크 또는 잘못된 경로를 거부했습니다.');
      const resolved = await realpath(candidate);
      if (!resolved.startsWith(root + path.sep)) throw new Error('프로젝트 밖의 빌드 고지 경로를 거부했습니다.');
    } catch (error) {
      if (!(allowMissing && index === segments.length - 1 && missing(error))) throw error;
    }
  }
  return candidate;
}

async function verifyPackage(root: string): Promise<string> {
  const metadata = JSON.parse(await readFile(await safePath(root, `node_modules/${PACKAGE}/package.json`), 'utf8')) as { name?: string; version?: string };
  const lock = JSON.parse(await readFile(await safePath(root, 'package-lock.json'), 'utf8')) as { packages?: Record<string, { version?: string; link?: boolean }> };
  const pinned = lock.packages?.[`node_modules/${PACKAGE}`];
  if (metadata.name !== PACKAGE || metadata.version !== VERSION || pinned?.version !== VERSION || pinned.link) throw new Error(`빌드 고지 자동 복구는 잠금 파일과 설치 패키지가 모두 ${PACKAGE}@${VERSION}일 때만 지원합니다. npm ci로 현재 잠금 파일의 의존성을 준비하세요.`);
  return safePath(root, `node_modules/${PACKAGE}/LICENSE`, true);
}

async function licenseContents(root: string): Promise<Buffer | undefined> {
  const file = await safePath(root, `node_modules/${PACKAGE}/LICENSE`, true);
  try { return await readFile(file); } catch (error) { if (missing(error)) return undefined; throw error; }
}

/** 빌드 PC에서 npm 패키지에 누락된 공식 고지만 준비합니다. 앱에서는 사용하지 않습니다. */
export async function ensureBuildNotices(options: {
  root: string; offline?: boolean; download?: (url: string) => Promise<Uint8Array>; log?: (message: string) => void;
}): Promise<{ downloaded: boolean; files: number }> {
  const suppliedRoot = path.resolve(options.root);
  if ((await lstat(suppliedRoot)).isSymbolicLink() || !(await lstat(suppliedRoot)).isDirectory()) throw new Error('빌드 프로젝트 루트의 심볼릭 링크 또는 잘못된 경로를 거부했습니다.');
  const root = await realpath(suppliedRoot), target = await verifyPackage(root), directory = path.dirname(target);
  const lockPath = path.join(directory, LOCK_NAME), log = options.log ?? console.log;
  let lock;
  try { lock = await open(lockPath, 'wx'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('다른 빌드가 고지를 준비 중이거나 이전 빌드 잠금 파일이 남아 있습니다. 실행 중인 빌드를 확인하세요.'); throw error; }
  const lockStat = await lock.stat();
  let temporary: string | undefined;
  try {
    const existing = await licenseContents(root);
    if (existing && validLicense(existing)) {
      log(`${PACKAGE}@${VERSION} 라이선스 무결성 확인: 다운로드 없이 진행합니다.`);
      return { downloaded: false, files: 1 };
    }
    if (options.offline) throw new Error(`오프라인 빌드에 필요한 ${PACKAGE}@${VERSION}/LICENSE가 없거나 손상됐습니다. 인터넷 연결 후 오프라인 옵션을 빼고 빌드를 다시 실행하세요.`);
    log(`${PACKAGE}@${VERSION}의 누락·손상된 라이선스를 공식 고정 버전에서 다운로드합니다.`);
    const bytes = await (options.download ?? (url => downloadBuildBytes(url, { expectedSha256: LICENSE_SHA256 })))(LICENSE_URL);
    if (!validLicense(bytes)) throw new Error(`${PACKAGE} 라이선스 다운로드의 크기 또는 SHA-256이 일치하지 않습니다. 고지 파일을 변경하지 않았습니다.`);
    temporary = path.join(directory, `.workpack-license-${randomUUID()}.tmp`);
    const output = await open(temporary, 'wx');
    try { await output.writeFile(bytes); await output.sync(); } finally { await output.close(); }
    if (!validLicense(await readFile(temporary))) throw new Error('라이선스 임시 파일 무결성 검증에 실패했습니다.');
    await verifyPackage(root);
    const current = await licenseContents(root);
    if ((current === undefined) !== (existing === undefined) || (current && existing && !current.equals(existing))) throw new Error('라이선스 준비 중 대상 파일이 변경돼 덮어쓰기를 중단했습니다.');
    await rename(temporary, target); temporary = undefined;
    if (!validLicense((await licenseContents(root)) ?? Buffer.alloc(0))) throw new Error('라이선스 복구 후 무결성 검증에 실패했습니다.');
    log(`${PACKAGE}@${VERSION} 라이선스 다운로드·해시 검증 완료`);
    return { downloaded: true, files: 1 };
  } finally {
    try {
      if (temporary) await unlink(temporary).catch(error => { if (!missing(error)) throw error; });
    } finally {
      await lock.close();
      const currentLock = await lstat(lockPath).catch(error => { if (missing(error)) return undefined; throw error; });
      if (currentLock && !currentLock.isSymbolicLink() && currentLock.dev === lockStat.dev && currentLock.ino === lockStat.ino) await unlink(lockPath);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const index = process.argv.indexOf('--root'), root = index < 0 ? process.cwd() : process.argv[index + 1];
  if (!root || root.startsWith('--')) throw new Error('--root 다음에 프로젝트 폴더를 지정하세요.');
  void ensureBuildNotices({ root, offline: process.argv.includes('--offline') }).catch((error: unknown) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
