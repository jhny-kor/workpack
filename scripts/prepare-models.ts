import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, realpath, writeFile, rename, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadBuildBytes } from './build-download';
import { safeDestination } from './release-metadata';
import { DIMENSIONS, LOCAL_MODEL, MODEL_REVISION, REQUIRED_MODEL_FILES, type ModelManifest } from '../src/main/embedding/bundle';

// 외부망 빌드 전용입니다. 설치된 앱에서는 다운로드하지 않습니다.
if (!process.argv.includes('--download')) throw new Error('외부망 개발 PC에서만 npm run prepare:models -- --download를 실행하세요.');
const rootArg = process.argv.indexOf('--root');
const root = rootArg >= 0 ? resolve(process.argv[rootArg + 1]) : resolve('resources/models');
const manifest = JSON.parse(await readFile(fileURLToPath(new URL('../resources/models/manifest.json', import.meta.url)), 'utf8')) as ModelManifest;
if (manifest.version !== 1 || manifest.model !== LOCAL_MODEL || manifest.revision !== MODEL_REVISION || manifest.dimensions !== DIMENSIONS || manifest.dtype !== 'q8' || manifest.pooling !== 'mean' || manifest.normalization !== true || manifest.license !== 'MIT' || !Array.isArray(manifest.files)) throw new Error('소스에 고정된 모델 목록이 지원 규격과 다릅니다.');
for (const required of [...REQUIRED_MODEL_FILES, `${LOCAL_MODEL}/LICENSE`, 'kordoc/ppocr/LICENSE']) {
  if (!manifest.files.some(file => file.path === required)) throw new Error(`고정 모델 목록에 필수 파일이 없습니다: ${required}`);
}
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
async function prepare() {
  await mkdir(root, { recursive: true });
  if ((await lstat(root)).isSymbolicLink()) throw new Error('모델 준비 루트의 심볼릭 링크를 거부합니다.');
  const base = await realpath(root);
  for (const file of manifest.files) {
    if (!/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes <= 0) throw new Error('고정 모델 파일의 크기·SHA-256이 올바르지 않습니다.');
    const destination = await safeDestination(base, file.path);
    if (existsSync(destination)) {
      const existing = await readFile(destination);
      if (existing.length === file.bytes && sha256(existing) === file.sha256) {
        console.log(`정상 모델 재사용: ${file.path}`);continue;
      }
    }
    console.log(`개발용 모델 준비: ${file.path}`);
    const bytes = await downloadBuildBytes(file.source, { expectedSha256: file.sha256 });
    if (bytes.length !== file.bytes) throw new Error(`고정 원본 모델 크기 불일치: ${file.path}`);
    const temporary = await safeDestination(base, `${file.path}.${randomUUID()}.partial`);
    try {
      await writeFile(temporary, bytes, { flag: 'wx' });
      await safeDestination(base, file.path);await rename(temporary, destination);
    } finally { await unlink(temporary).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }); }
  }
  await writeFile(await safeDestination(base, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`모델·OCR·라이선스 ${manifest.files.length}개 자동 준비·SHA-256 검증 완료`);
}
void prepare().catch((error: unknown) => { console.error(error instanceof Error ? error.message : error);process.exitCode = 1; });
