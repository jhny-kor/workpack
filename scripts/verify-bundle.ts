import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { safeModelPath } from '../src/main/embedding/bundle';
import {verifyModelAssets} from './ensure-models';
import {verifyLicenseInventory} from './release-metadata';

const rootArg = process.argv.indexOf('--root');
const root = rootArg >= 0 ? resolve(process.argv[rootArg + 1]) : resolve('resources/models');
const manifest = verifyModelAssets(root);
const ocrHashes: Record<string, string> = {
  'kordoc/ppocr/det.onnx': 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d',
  'kordoc/ppocr/rec_korean.onnx': '92f0b7785e64fc9090106a241cf4c1eb97472824558272751b88a2a4476d3a08',
  'kordoc/ppocr/rec_korean.yml': 'f757fa1c40e99edcf27e9cce879b93eb2a51fa46f5ef39095689b8c37dd75998',
};
for (const [path, expected] of Object.entries(ocrHashes)) {
  if (!manifest.files.some((file) => file.path === path)) throw new Error(`필수 OCR 파일 목록 누락: ${path}`);
  if (createHash('sha256').update(readFileSync(safeModelPath(root, path))).digest('hex') !== expected) throw new Error(`OCR 원본 해시 불일치: ${path}`);
}
const require = createRequire(resolve('package.json'));
for (const dependency of ['kordoc', '@huggingface/transformers', 'onnxruntime-node', '@hyzyla/pdfium', 'sharp']) {
  try { require.resolve(dependency); }
  catch { throw new Error(`필수 동봉 런타임 누락: ${dependency}`); }
}
for (const file of ['dist/main/document-worker.cjs', 'dist/main/embedding-worker.cjs','dist/main/retrieval-worker.cjs']) {
  if (process.argv.includes('--release') && !existsSync(resolve(file))) throw new Error(`배포 작업 파일 누락: ${file}`);
}
if(process.argv.includes('--release')){const position=process.argv.indexOf('--licenses-root');await verifyLicenseInventory(position>=0?resolve(process.argv[position+1]):resolve('out/release-resources'));}
console.log(`동봉 모델 ${manifest.files.length}개 SHA-256 검증 성공 · 임베딩 q8/384차원 · 한국어 OCR · 현재 플랫폼 의존성 확인`);
console.log('Windows 설치·네이티브 DLL 및 인터넷 차단 동작은 Windows 빌드/인수시험에서 별도 검증해야 합니다.');
