import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureModels, verifyModelAssets } from '../scripts/ensure-models';
import { DIMENSIONS, LOCAL_MODEL, MODEL_REVISION, REQUIRED_MODEL_FILES, type ModelManifest } from '../src/main/embedding/bundle';

const REQUIRED_ASSETS = [
  ...REQUIRED_MODEL_FILES,
  `${LOCAL_MODEL}/README.md`,
  `${LOCAL_MODEL}/원본모델카드.md`,
  `${LOCAL_MODEL}/LICENSE`,
  'kordoc/ppocr/det.onnx',
  'kordoc/ppocr/rec_korean.onnx',
  'kordoc/ppocr/rec_korean.yml',
  'kordoc/ppocr/감지모델카드.md',
  'kordoc/ppocr/인식모델카드.md',
  'kordoc/ppocr/LICENSE',
];

const temporaryRoots: string[] = [];
function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'workpack-model-preflight-'));
  temporaryRoots.push(root);
  return root;
}
function writeValidBundle(root: string): ModelManifest {
  const manifest: ModelManifest = {
    version: 1, model: LOCAL_MODEL, revision: MODEL_REVISION, dimensions: DIMENSIONS,
    dtype: 'q8', pooling: 'mean', normalization: true, license: 'MIT',
    files: REQUIRED_ASSETS.map((path) => {
      const bytes = Buffer.from(`소형 시험용 파일: ${path}\n`);
      const target = join(root, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
      return { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), source: `https://example.invalid/${encodeURIComponent(path)}` };
    }),
  };
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest));
  return manifest;
}
function repair(root: string) {
  return vi.fn(async (destination: string) => {
    expect(destination).toBe(root);
    writeValidBundle(destination);
  });
}
function silently() { return vi.fn<(message: string) => void>(); }

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('Windows 빌드 전 모델 자동 준비', () => {
  it.each([false, true])('정상 동봉 파일은 오프라인=%s에서도 다운로드 없이 재사용한다', async (offline) => {
    const root = makeRoot(), manifest = writeValidBundle(root), prepare = repair(root);
    expect(verifyModelAssets(root)).toEqual(manifest);
    await expect(ensureModels({ root, offline, prepare, log: silently() })).resolves.toEqual({ downloaded: false, files: 14 });
    expect(prepare).not.toHaveBeenCalled();
  });

  it.each([`${LOCAL_MODEL}/onnx/model_quantized.onnx`, `${LOCAL_MODEL}/LICENSE`, 'kordoc/ppocr/LICENSE'])('누락한 %s을 한 번 준비한 뒤 다시 검증한다', async (asset) => {
    const root = makeRoot();
    writeValidBundle(root);
    rmSync(join(root, asset));
    const prepare = repair(root);
    await expect(ensureModels({ root, prepare, log: silently() })).resolves.toEqual({ downloaded: true, files: 14 });
    expect(prepare).toHaveBeenCalledExactlyOnceWith(root);
    expect(verifyModelAssets(root).files).toHaveLength(14);
  });

  it('크기가 같은 손상 파일도 해시 검사 후 다시 준비한다', async () => {
    const root = makeRoot();
    writeValidBundle(root);
    const target = join(root, `${LOCAL_MODEL}/onnx/model_quantized.onnx`), bytes = readFileSync(target);
    bytes[0] ^= 0xff;
    writeFileSync(target, bytes);
    const prepare = repair(root);
    expect(() => verifyModelAssets(root)).toThrow(/무결성/);
    await expect(ensureModels({ root, prepare, log: silently() })).resolves.toEqual({ downloaded: true, files: 14 });
    expect(prepare).toHaveBeenCalledExactlyOnceWith(root);
    expect(verifyModelAssets(root).files).toHaveLength(14);
  });

  it('모델 목록이 없는 첫 빌드에서도 준비와 재검증을 수행한다', async () => {
    const root = makeRoot(), prepare = repair(root);
    await expect(ensureModels({ root, prepare, log: silently() })).resolves.toEqual({ downloaded: true, files: 14 });
    expect(prepare).toHaveBeenCalledExactlyOnceWith(root);
    expect(verifyModelAssets(root).files).toHaveLength(14);
  });

  it('실제 준비 하위 프로세스에 시스템 CA 사용을 전달하고 TLS 검증을 유지한다', async () => {
    const root = makeRoot(), projectRoot = makeRoot();
    writeValidBundle(root);
    const license = join(root, `${LOCAL_MODEL}/LICENSE`), contents = readFileSync(license, 'utf8');
    rmSync(license);
    const cli = join(projectRoot, 'node_modules/tsx/dist/cli.mjs');
    mkdirSync(dirname(cli), { recursive: true });
    // 모델 다운로드 대신 작은 파일만 복원합니다. 실제 Node 하위 프로세스는 실행합니다.
    writeFileSync(cli, [
      "import { writeFileSync } from 'node:fs';",
      "if (!process.execArgv.includes('--use-system-ca')) throw new Error('system CA missing');",
      "if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('TLS verification disabled');",
      `if (process.argv.at(-1) !== ${JSON.stringify(root)} || !process.argv.includes('--download')) throw new Error('preparation arguments missing');`,
      `writeFileSync(${JSON.stringify(license)}, ${JSON.stringify(contents)});`,
    ].join('\n'));
    await expect(ensureModels({ root, projectRoot, log: silently() })).resolves.toEqual({ downloaded: true, files: 14 });
    expect(verifyModelAssets(root).files).toHaveLength(14);
  });

  it('정상 모델도 명시적인 새로 준비 옵션이면 준비를 수행한다', async () => {
    const root = makeRoot();
    writeValidBundle(root);
    const prepare = repair(root);
    await expect(ensureModels({ root, refresh: true, prepare, log: silently() })).resolves.toEqual({ downloaded: true, files: 14 });
    expect(prepare).toHaveBeenCalledExactlyOnceWith(root);
  });

  it.each(['missing', 'corrupt'] as const)('오프라인의 %s 모델은 자동 다운로드 대신 복구 안내와 함께 실패한다', async (state) => {
    const root = makeRoot();
    writeValidBundle(root);
    const target = join(root, `${LOCAL_MODEL}/LICENSE`);
    if (state === 'missing') rmSync(target);
    else {
      const bytes = readFileSync(target); bytes[0] ^= 0xff; writeFileSync(target, bytes);
    }
    const prepare = repair(root);
    const error = await ensureModels({ root, offline: true, prepare, log: silently() }).then(() => undefined, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/오프라인|offline|다운로드/i);
    expect((error as Error).message).toMatch(/prepare:models|ensure:models|--download|온라인|인터넷/i);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('오프라인과 강제 새로 준비 옵션을 함께 요청하면 거부한다', async () => {
    const root = makeRoot();
    writeValidBundle(root);
    const prepare = repair(root);
    await expect(ensureModels({ root, offline: true, refresh: true, prepare, log: silently() })).rejects.toThrow();
    expect(prepare).not.toHaveBeenCalled();
  });

  it('다운로드 준비 실패는 성공으로 처리하지 않고 원인을 보존한다', async () => {
    const root = makeRoot(), prepare = vi.fn(async () => { throw new Error('시험용 다운로드 연결 실패'); });
    await expect(ensureModels({ root, prepare, log: silently() })).rejects.toThrow(/시험용 다운로드 연결 실패/);
    expect(prepare).toHaveBeenCalledExactlyOnceWith(root);
  });

  it('준비 함수가 완료되어도 여전히 불완전한 모델이면 성공을 반환하지 않는다', async () => {
    const root = makeRoot();
    const prepare = vi.fn(async () => { writeValidBundle(root); rmSync(join(root, 'kordoc/ppocr/rec_korean.onnx')); });
    await expect(ensureModels({ root, prepare, log: silently() })).rejects.toThrow();
    expect(prepare).toHaveBeenCalledExactlyOnceWith(root);
  });

  it('목록에서 라이선스를 삭제해 검증을 우회할 수 없다', async () => {
    const root = makeRoot(), manifest = writeValidBundle(root);
    manifest.files = manifest.files.filter((file) => file.path !== `${LOCAL_MODEL}/LICENSE`);
    writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest));
    expect(() => verifyModelAssets(root)).toThrow(/LICENSE/);
    const prepare = repair(root);
    await expect(ensureModels({ root, prepare, log: silently() })).resolves.toEqual({ downloaded: true, files: 14 });
    expect(prepare).toHaveBeenCalledExactlyOnceWith(root);
  });

  it('검증 전용 호출은 누락 파일을 받거나 생성하지 않는다', () => {
    const root = makeRoot(), fetch = vi.spyOn(globalThis, 'fetch');
    expect(() => verifyModelAssets(root)).toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect(() => readFileSync(join(root, 'manifest.json'))).toThrow();
  });
});
