import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const LOCAL_MODEL = 'Xenova/multilingual-e5-small';
export const MODEL_REVISION = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
export const DIMENSIONS = 384;
export interface ModelFile { path: string; sha256: string; bytes: number; source: string }
export interface ModelManifest { version: 1; model: string; revision: string; dimensions: number; dtype: 'q8'; pooling: 'mean'; normalization: true; license: string; files: ModelFile[] }
export const REQUIRED_MODEL_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'special_tokens_map.json', 'onnx/model_quantized.onnx'].map((file) => `${LOCAL_MODEL}/${file}`);
const runtimeFiles = {
  embedding: [...REQUIRED_MODEL_FILES, `${LOCAL_MODEL}/LICENSE`],
  ocr: ['det.onnx', 'rec_korean.onnx', 'rec_korean.yml', 'LICENSE'].map(file => `kordoc/ppocr/${file}`),
  documentation: [`${LOCAL_MODEL}/README.md`, `${LOCAL_MODEL}/원본모델카드.md`, 'kordoc/ppocr/감지모델카드.md', 'kordoc/ppocr/인식모델카드.md'],
};
export const MODEL_DOCUMENTATION_FILES = runtimeFiles.documentation;
export const MODEL_DOCUMENTATION_BUNDLE = 'model-documentation.json';

export function safeModelPath(root: string, file: string): string {
  const path = resolve(root, file), rel = relative(resolve(root), path);
  if (isAbsolute(file) || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('모델 목록에 허용되지 않은 경로가 있습니다.');
  return path;
}

export function readModelManifest(root: string, verifyHashes = false, scope: 'all' | keyof typeof runtimeFiles = 'all'): ModelManifest {
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as ModelManifest;
  if (manifest.version !== 1 || manifest.model !== LOCAL_MODEL || manifest.revision !== MODEL_REVISION || manifest.dtype !== 'q8' || manifest.dimensions !== DIMENSIONS || manifest.pooling !== 'mean' || manifest.normalization !== true || manifest.license !== 'MIT' || !Array.isArray(manifest.files)) throw new Error('검색 모델 목록이 지원하는 규격과 다릅니다.');
  for (const required of scope === 'all' ? REQUIRED_MODEL_FILES : runtimeFiles[scope]) if (!manifest.files.some((file) => file.path === required)) throw new Error(`모델 목록에 ${required}가 없습니다.`);
  let documentation: { version: number; files: { path: string; base64: string }[] } | undefined;
  for (const file of manifest.files) {
    const path = safeModelPath(root, file.path);
    if (!/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes <= 0) throw new Error(`모델 파일 목록 규격이 잘못되었습니다: ${file.path}`);
    if (scope !== 'all' && !runtimeFiles[scope].includes(file.path)) continue;
    // Squirrel/반입 도구가 한글 파일명을 바꿔도 영문 이름 보조 파일의 원본 바이트를 검증합니다.
    if (scope === 'documentation' && !existsSync(path) && existsSync(join(root, MODEL_DOCUMENTATION_BUNDLE))) {
      documentation ??= JSON.parse(readFileSync(join(root, MODEL_DOCUMENTATION_BUNDLE), 'utf8'));
      if (documentation?.version !== 1 || !Array.isArray(documentation.files)) throw new Error('모델 설명서 보조 목록이 잘못되었습니다.');
      const entry = documentation.files.find(entry => entry.path === file.path);
      if (!entry || typeof entry.base64 !== 'string') throw new Error(`설명서 보조 목록에 파일이 없습니다: ${file.path}`);
      const bytes = Buffer.from(entry.base64, 'base64');
      if (bytes.length !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error(`설명서 보조 파일의 무결성 확인에 실패했습니다: ${file.path}`);
      continue;
    }
    if (!existsSync(path) || !statSync(path).isFile() || statSync(path).size !== file.bytes) throw new Error(`동봉 파일이 없거나 크기가 다릅니다: ${file.path}`);
    if (verifyHashes && createHash('sha256').update(readFileSync(path)).digest('hex') !== file.sha256) throw new Error(`동봉 파일의 무결성 확인에 실패했습니다: ${file.path}`);
  }
  return manifest;
}

export function modelFingerprint(manifest: ModelManifest): string {
  const files = manifest.files.filter((file) => file.path.startsWith(`${LOCAL_MODEL}/`)).map(({ path, sha256 }) => ({ path, sha256 })).sort((a, b) => a.path.localeCompare(b.path));
  return `e5:${createHash('sha256').update(JSON.stringify({ model: manifest.model, revision: manifest.revision, dtype: manifest.dtype, dimensions: manifest.dimensions, pooling: manifest.pooling, normalization: manifest.normalization, prefixes: 'query/passage-v1', files })).digest('hex')}`;
}
