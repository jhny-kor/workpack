import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createPackageWithOptions, extractFile, statFile, type CreateOptions } from '@electron/asar';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const config = require('../forge.config.cjs') as {
  packagerConfig: { asar: CreateOptions };
  hooks: { postPackage: (config: unknown, result: { platform: string; outputPaths: string[] }) => Promise<void> };
};
const sharpVersion = require('../package-lock.json').packages['node_modules/@img/sharp-win32-x64'].version;
const sharpBinary = `node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64-${sharpVersion}.node`;
const roots: string[] = [];
const workers = ['document-worker.cjs', 'embedding-worker.cjs', 'retrieval-worker.cjs'];
const files = [
  ...workers.map(name => 'dist/main/' + name),
  'dist/main/app.cjs', 'dist/preload/index.cjs', 'dist/renderer/index.html',
  'node_modules/fake-runtime/package.json', 'node_modules/fake-runtime/index.js',
  'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node',
  'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll',
  sharpBinary,
  'node_modules/@hyzyla/pdfium/dist/pdfium.wasm',
];
async function archive() {
  const root = mkdtempSync(path.join(tmpdir(), 'workpack-asar-한글 경로-'));roots.push(root);
  const source = path.join(root, '소스 폴더'), output = path.join(root, 'app.asar');
  for (const file of files) {
    const target = path.join(source, file);mkdirSync(path.dirname(target), { recursive: true });
    const contents = file.endsWith('-worker.cjs')
      ? "require('node:worker_threads').parentPort.postMessage(require('fake-runtime').answer);"
      : file === 'node_modules/fake-runtime/package.json' ? '{"name":"fake-runtime","main":"index.js"}'
        : file === 'node_modules/fake-runtime/index.js' ? 'exports.answer = 42;'
          : `합성 자료: ${file}`;
    writeFileSync(target, contents);
  }
  await createPackageWithOptions(source, output, config.packagerConfig.asar);
  return { source, output, unpacked: output + '.unpacked' };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('실제 ASAR 포장의 물리 워커와 실행 의존성', () => {
  it('포장 후 검사가 잠금 버전 Sharp 바이너리를 인정하고 다음 누락을 검사한다', async () => {
    const f = await archive(), root = path.dirname(f.output);
    const packaged = path.join(root, 'resources/app.asar.unpacked');
    cpSync(f.unpacked, packaged, { recursive: true });
    rmSync(path.join(packaged, 'node_modules/@hyzyla/pdfium/dist/pdfium.wasm'));
    await expect(config.hooks.postPackage({}, { platform: 'win32', outputPaths: [root] }))
      .rejects.toThrow('설치물 네이티브 구성요소 누락: node_modules/@hyzyla/pdfium/dist/pdfium.wasm');
  });
  it('포장 후 검사는 Sharp 바이너리가 정말 없으면 계속 거부한다', async () => {
    const f = await archive(), root = path.dirname(f.output);
    const packaged = path.join(root, 'resources/app.asar.unpacked');
    cpSync(f.unpacked, packaged, { recursive: true });
    rmSync(path.join(packaged, sharpBinary));
    await expect(config.hooks.postPackage({}, { platform: 'win32', outputPaths: [root] }))
      .rejects.toThrow(`설치물 네이티브 구성요소 누락: ${sharpBinary}`);
  });
  it('세 워커·네이티브 모듈·WASM을 같은 물리 트리에 남긴다', async () => {
    const f = await archive();
    for (const file of files) {
      expect(existsSync(path.join(f.unpacked, file)), file).toBe(true);
      // ASAR 조회는 path.sep로 디렉터리를 나누므로 Windows에서는 역슬래시가 필요합니다.
      expect(statFile(f.output, path.normalize(file)).unpacked, file).toBe(true);
      expect(readFileSync(path.join(f.unpacked, file))).toEqual(readFileSync(path.join(f.source, file)));
    }
  });
  it('물리 워커가 옆의 node_modules에서 실제 의존성을 불러온다', async () => {
    const f = await archive();
    for (const name of workers) {
      const worker = new Worker(path.join(f.unpacked, 'dist/main', name));
      try {
        const result = await new Promise((resolve, reject) => { worker.once('message', resolve);worker.once('error', reject); });
        expect(result).toBe(42);
      } finally { await worker.terminate(); }
    }
  });
  it('화면·preload·앱 진입점도 기존 ASAR 논리경로에서 읽을 수 있다', async () => {
    const f = await archive();
    for (const file of ['dist/main/app.cjs', 'dist/preload/index.cjs', 'dist/renderer/index.html']) {
      expect(extractFile(f.output, path.normalize(file))).toEqual(readFileSync(path.join(f.source, file)));
    }
  });
});
