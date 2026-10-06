import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_MODEL, MODEL_DOCUMENTATION_BUNDLE, MODEL_DOCUMENTATION_FILES, REQUIRED_MODEL_FILES, readModelManifest, type ModelManifest } from '../src/main/embedding/bundle';

// 빌드 PC 전용입니다. 설치 EXE와 앱 실행 경로에서는 가져오지 않습니다.
const REQUIRED_BUNDLE_FILES = [
  ...REQUIRED_MODEL_FILES,
  `${LOCAL_MODEL}/README.md`, `${LOCAL_MODEL}/원본모델카드.md`, `${LOCAL_MODEL}/LICENSE`,
  'kordoc/ppocr/det.onnx', 'kordoc/ppocr/rec_korean.onnx', 'kordoc/ppocr/rec_korean.yml',
  'kordoc/ppocr/감지모델카드.md', 'kordoc/ppocr/인식모델카드.md', 'kordoc/ppocr/LICENSE',
];
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function verifyModelAssets(root: string): ModelManifest {
  const manifest = readModelManifest(root, true);
  for (const file of REQUIRED_BUNDLE_FILES) {
    if (!manifest.files.some(entry => entry.path === file)) throw new Error(`필수 모델·고지 파일이 목록에 없습니다: ${file}`);
  }
  return manifest;
}

// 영문 이름 하나에 검증된 한글 설명서 원본을 담습니다. 엄격한 원본 동봉 검사는 유지합니다.
function prepareDocumentationBundle(root: string): void {
  const target = join(root, MODEL_DOCUMENTATION_BUNDLE), temporary = target + '.' + randomUUID() + '.partial';
  const contents = JSON.stringify({ version: 1, files: MODEL_DOCUMENTATION_FILES.map(path => ({ path, base64: readFileSync(join(root, path)).toString('base64') })) });
  try { writeFileSync(temporary, contents, { flag: 'wx' });renameSync(temporary, target); }
  finally { rmSync(temporary, { force: true }); }
}

function prepareModels(root: string, projectRoot: string): Promise<void> {
  return new Promise((resolveTask, reject) => {
    const child = spawn(process.execPath, [
      // 회사 CA가 OS 신뢰 저장소에 등록된 빌드 PC에서도 TLS 검증을 유지합니다.
      '--use-system-ca',
      resolve(projectRoot, 'node_modules/tsx/dist/cli.mjs'),
      resolve(projectRoot, 'scripts/prepare-models.ts'), '--download', '--root', root,
    ], { cwd: projectRoot, stdio: 'inherit', windowsHide: true, timeout: 20 * 60 * 1000 });
    child.once('error', error => reject(new Error('모델 준비 프로세스를 시작하지 못했습니다. 개발 의존성 설치를 확인하세요.', { cause: error })));
    child.once('exit', (code, signal) => {
      if (code === 0) resolveTask();
      else reject(new Error(signal ? '모델 준비가 중단되었거나 제한 시간을 넘었습니다.' : '모델 다운로드에 실패했습니다. 인터넷 연결과 앞선 오류를 확인하고 다시 실행하세요.'));
    });
  });
}

export async function ensureModels(options: {
  root: string; projectRoot?: string; offline?: boolean; refresh?: boolean;
  prepare?: (root: string) => Promise<void>; log?: (message: string) => void;
}): Promise<{ downloaded: boolean; files: number }> {
  if (options.offline && options.refresh) throw new Error('오프라인 빌드와 모델 다시 준비 옵션은 함께 사용할 수 없습니다.');
  const root = resolve(options.root), log = options.log ?? console.log;
  let reason = '모델 다시 준비 옵션을 지정했습니다.';
  let existingManifest: ModelManifest | undefined;
  try {
    existingManifest = verifyModelAssets(root);
  } catch (error) { reason = error instanceof Error ? error.message : '모델 구성요소를 확인하지 못했습니다.'; }
  if (existingManifest && !options.refresh) {
    prepareDocumentationBundle(root);
    log(`모델·OCR·라이선스 ${existingManifest.files.length}개 무결성 확인: 다운로드 없이 진행합니다.`);
    return { downloaded: false, files: existingManifest.files.length };
  }
  if (options.offline) throw new Error(`오프라인 빌드에 필요한 모델·라이선스가 없거나 손상되었습니다. 인터넷이 되는 개발 PC에서 npm run prepare:models -- --download 후 resources/models 폴더 전체를 반입하세요. 원인: ${reason}`);
  log(`모델 준비가 필요합니다: ${reason}`);
  log('빌드 PC에서만 고정 버전의 모델·OCR·라이선스를 다운로드합니다. 설치된 앱은 다운로드하지 않습니다.');
  await (options.prepare ?? (modelRoot => prepareModels(modelRoot, options.projectRoot ?? PROJECT_ROOT)))(root);
  let manifest: ModelManifest;
  try { manifest = verifyModelAssets(root); }
  catch (error) { throw new Error('모델 준비 후 무결성 검증에 실패했습니다. 불완전한 구성으로 설치 파일을 만들지 않습니다.', { cause: error }); }
  prepareDocumentationBundle(root);
  log(`모델·OCR·라이선스 ${manifest.files.length}개 준비·해시 검증 완료`);
  return { downloaded: true, files: manifest.files.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rootIndex = process.argv.indexOf('--root');
  const root = rootIndex < 0 ? resolve('resources/models') : process.argv[rootIndex + 1];
  if (!root || root.startsWith('--')) throw new Error('--root 다음에 모델 폴더 경로를 지정하세요.');
  void ensureModels({ root, offline: process.argv.includes('--offline'), refresh: process.argv.includes('--refresh-models') })
    .catch((error: unknown) => { console.error(error instanceof Error ? error.message : '모델 준비에 실패했습니다.'); process.exitCode = 1; });
}
