import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ensureModels, verifyModelAssets } from '../scripts/ensure-models';
import { DIMENSIONS, LOCAL_MODEL, MODEL_REVISION, REQUIRED_MODEL_FILES, readModelManifest, type ModelManifest } from '../src/main/embedding/bundle';
import { inspectRuntime } from '../src/main/setup/runtime';
import { configureModelRoot, disposeLocalModel, embedLocal } from '../src/main/embedding/local';
import type { Store } from '../src/main/storage/store';

vi.mock('../src/main/documents/parser', () => ({
  generateHwpx: vi.fn(async () => new Uint8Array([1])),
  parseDocument: vi.fn(async () => ({ markdown: '구성 확인' })),
}));
const roots: string[] = [];
const cards = [`${LOCAL_MODEL}/원본모델카드.md`, 'kordoc/ppocr/감지모델카드.md', 'kordoc/ppocr/인식모델카드.md'];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'workpack-runtime-models-'));roots.push(root);
  const assets = [...REQUIRED_MODEL_FILES, `${LOCAL_MODEL}/README.md`, `${LOCAL_MODEL}/LICENSE`, ...cards,
    'kordoc/ppocr/det.onnx', 'kordoc/ppocr/rec_korean.onnx', 'kordoc/ppocr/rec_korean.yml', 'kordoc/ppocr/LICENSE'];
  const manifest: ModelManifest = { version: 1, model: LOCAL_MODEL, revision: MODEL_REVISION, dimensions: DIMENSIONS,
    dtype: 'q8', pooling: 'mean', normalization: true, license: 'MIT', files: assets.map(path => {
      const bytes = Buffer.from('합성 모델 자료: ' + path), target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });writeFileSync(target, bytes);
      return { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), source: 'https://example.invalid' };
    }) };
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest));
  const workers = join(root, 'workers');mkdirSync(workers);
  for (const name of ['document', 'embedding', 'retrieval']) writeFileSync(join(workers, `${name}-worker.cjs`), '');
  const store = { db: { prepare: () => ({ get: () => ({}) }) } } as unknown as Store;
  return { root, checks: () => inspectRuntime(store, root, workers) };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

it('모델 카드 3개가 없어도 의미검색·OCR은 준비되며 설명서만 경고한다', async () => {
  const f = fixture();for (const file of cards) rmSync(join(f.root, file));
  const checks = await f.checks();
  expect(checks.find(c => c.name === '로컬 의미검색')?.ready).toBe(true);
  expect(checks.find(c => c.name === '글자 인식')?.ready).toBe(true);
  expect(checks.find(c => c.name === '모델 설명서')?.ready).toBe(false);
  expect(() => verifyModelAssets(f.root)).toThrow(/원본모델카드/);
});
it.each([
  [`${LOCAL_MODEL}/onnx/model_quantized.onnx`, '로컬 의미검색', '글자 인식'],
  ['kordoc/ppocr/det.onnx', '글자 인식', '로컬 의미검색'],
])('실제 실행 파일 %s 누락은 해당 기능만 실패하고 상세 원인을 표시한다', async (file, failed, ready) => {
  const f = fixture();rmSync(join(f.root, file));
  const checks = await f.checks();
  expect(checks.find(c => c.name === failed)?.ready).toBe(false);
  expect(checks.find(c => c.name === failed)?.detail).toContain(file);
  expect(checks.find(c => c.name === ready)?.ready).toBe(true);
});
it('설명서 없이도 임베딩 워커가 사용하는 검사 범위는 실행 파일의 해시를 검증한다', () => {
  const f = fixture();for (const file of cards) rmSync(join(f.root, file));
  expect(() => readModelManifest(f.root, true, 'embedding')).not.toThrow();
  const target = join(f.root, `${LOCAL_MODEL}/onnx/model_quantized.onnx`), bytes = readFileSync(target);
  bytes[0] ^= 0xff;writeFileSync(target, bytes);
  expect(() => readModelManifest(f.root, true, 'embedding')).toThrow(/무결성/);
});
it('설명서 검사 분리 후에도 검색·OCR 라이선스 누락은 거부한다', () => {
  const f = fixture();
  rmSync(join(f.root, `${LOCAL_MODEL}/LICENSE`));rmSync(join(f.root, 'kordoc/ppocr/LICENSE'));
  expect(() => readModelManifest(f.root, true, 'embedding')).toThrow(/LICENSE/);
  expect(() => readModelManifest(f.root, true, 'ocr')).toThrow(/LICENSE/);
});
it('빌드가 영문 이름 보조 파일을 생성하고 한글 카드 누락 시 원본 해시로 확인한다', async () => {
  const f = fixture();await ensureModels({ root: f.root, offline: true, log: () => {} });
  for (const file of cards) rmSync(join(f.root, file));
  expect(() => readModelManifest(f.root, true, 'documentation')).not.toThrow();
  expect((await f.checks()).find(c => c.name === '모델 설명서')?.ready).toBe(true);
  expect(() => verifyModelAssets(f.root)).toThrow(/원본모델카드/);
});
it('설명서 보조 파일이 변조되면 거부하고 의미검색·OCR은 독립 검사한다', async () => {
  const f = fixture();await ensureModels({ root: f.root, offline: true, log: () => {} });
  for (const file of cards) rmSync(join(f.root, file));
  const target = join(f.root, 'model-documentation.json');
  const contents = JSON.parse(readFileSync(target, 'utf8'));
  contents.files.find((file: { path: string }) => file.path === cards[0]).base64 = Buffer.from('변조된 설명서').toString('base64');
  writeFileSync(target, JSON.stringify(contents));
  expect(() => readModelManifest(f.root, true, 'documentation')).toThrow(/무결성/);
  const checks = await f.checks();
  expect(checks.find(c => c.name === '모델 설명서')?.ready).toBe(false);
  expect(checks.find(c => c.name === '로컬 의미검색')?.ready).toBe(true);
  expect(checks.find(c => c.name === '글자 인식')?.ready).toBe(true);
});
it.skipIf(process.env.WORKPACK_TEST_MODEL !== '1')('실제 동봉 모델은 카드 3개 없이도 오프라인 워커에서 384차원 추론한다', async () => {
  const root = mkdtempSync(join(tmpdir(), 'workpack-no-model-cards-'));roots.push(root);
  const source = resolve('resources/models');
  const manifest = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8')) as ModelManifest;
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest));
  for (const file of manifest.files) {
    if (cards.includes(file.path)) continue;
    const target = join(root, file.path);mkdirSync(dirname(target), { recursive: true });
    cpSync(join(source, file.path), target);
  }
  configureModelRoot(root);
  try {
    const result = await embedLocal(['query: 월말 정산 순서']);
    expect(result.vectors[0]).toHaveLength(384);
    expect(result.vectors[0].every(Number.isFinite)).toBe(true);
  } finally { disposeLocalModel();configureModelRoot(source); }
}, 180_000);
