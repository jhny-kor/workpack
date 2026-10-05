import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { DIMENSIONS, LOCAL_MODEL, MODEL_REVISION, REQUIRED_MODEL_FILES, safeModelPath, type ModelFile, type ModelManifest } from '../src/main/embedding/bundle';

// 이 스크립트만 외부망에서 실행한다. 제품 실행 경로에서는 호출하지 않는다.
if (!process.argv.includes('--download')) throw new Error('외부망 개발 PC에서만 `npm run prepare:models -- --download`를 실행하세요. 설치·앱 실행 중에는 다운로드하지 않습니다.');
const rootArg = process.argv.indexOf('--root');
const root = rootArg >= 0 ? resolve(process.argv[rootArg + 1]) : resolve('resources/models');
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const files: ModelFile[] = [];
interface HubInfo { sha: string; cardData?: { license?: string }; siblings: { rfilename: string; size?: number; lfs?: { sha256: string; size: number } }[] }
async function getInfo(repo: string, revision: string): Promise<HubInfo> {
  console.log(`모델 정보 확인: ${repo}`);
  const response = await fetch(`https://huggingface.co/api/models/${repo}/revision/${revision}?blobs=true`, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`모델 정보 조회 실패: ${repo} ${response.status}`);
  return response.json() as Promise<HubInfo>;
}
async function download(path: string, source: string, expectedHash?: string) {
  const destination = safeModelPath(root, path);
  let bytes: Uint8Array | undefined;
  if (expectedHash && existsSync(destination)) {
    const existing = await readFile(destination);
    if (sha256(existing) === expectedHash) bytes = existing;
  }
  if (!bytes) {
    console.log(`개발용 모델 준비: ${path}`);
    const response = await fetch(source, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok) throw new Error(`모델 받기 실패: ${path} ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
    if (expectedHash && sha256(bytes) !== expectedHash) throw new Error(`원본 모델 해시 불일치: ${path}`);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(`${destination}.partial`, bytes);
    await rename(`${destination}.partial`, destination);
  }
  files.push({ path, sha256: sha256(bytes), bytes: bytes.length, source });
}
async function prepare() {
const embeddingInfo = await getInfo(LOCAL_MODEL, MODEL_REVISION);
if (embeddingInfo.sha !== MODEL_REVISION) throw new Error('임베딩 모델 고정 버전이 일치하지 않습니다.');
const originalRepo = 'intfloat/multilingual-e5-small', originalRevision = '614241f622f53c4eeff9890bdc4f31cfecc418b3';
const original = await getInfo(originalRepo, originalRevision);
if (original.cardData?.license !== 'mit') throw new Error('임베딩 모델 MIT 라이선스 확인 실패. 배포 전에 확인하세요.');
for (const path of REQUIRED_MODEL_FILES) {
  const filename = path.slice(LOCAL_MODEL.length + 1);
  const metadata = embeddingInfo.siblings.find((file) => file.rfilename === filename);
  if (!metadata) throw new Error(`원본 모델에 파일이 없습니다: ${filename}`);
  await download(path, `https://huggingface.co/${LOCAL_MODEL}/resolve/${MODEL_REVISION}/${filename}`, metadata.lfs?.sha256);
}
await download(`${LOCAL_MODEL}/README.md`, `https://huggingface.co/${LOCAL_MODEL}/resolve/${MODEL_REVISION}/README.md`);
await download(`${LOCAL_MODEL}/원본모델카드.md`, `https://huggingface.co/${originalRepo}/resolve/${originalRevision}/README.md`);
await download(`${LOCAL_MODEL}/LICENSE`, 'https://raw.githubusercontent.com/microsoft/unilm/0e31c7c09737df491e7ff74ded19614b884c52b4/LICENSE');
const ocr = [
  { repo: 'PaddlePaddle/PP-OCRv5_mobile_det_onnx', revision: 'e6f4fa85f00e168c862bc462aebca69eef9b3d3d', filename: 'inference.onnx', path: 'kordoc/ppocr/det.onnx', hash: 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d' },
  { repo: 'PaddlePaddle/korean_PP-OCRv5_mobile_rec_onnx', revision: '5c6f574b8e2230adf4287b33e736d71b9fabd28e', filename: 'inference.onnx', path: 'kordoc/ppocr/rec_korean.onnx', hash: '92f0b7785e64fc9090106a241cf4c1eb97472824558272751b88a2a4476d3a08' },
  { repo: 'PaddlePaddle/korean_PP-OCRv5_mobile_rec_onnx', revision: '5c6f574b8e2230adf4287b33e736d71b9fabd28e', filename: 'inference.yml', path: 'kordoc/ppocr/rec_korean.yml', hash: 'f757fa1c40e99edcf27e9cce879b93eb2a51fa46f5ef39095689b8c37dd75998' },
];
for (const item of ocr) {
  const info = await getInfo(item.repo, item.revision);
  if (info.cardData?.license !== 'apache-2.0') throw new Error(`OCR 모델 Apache-2.0 라이선스 확인 실패: ${item.repo}`);
  await download(item.path, `https://huggingface.co/${item.repo}/resolve/${item.revision}/${item.filename}`, item.hash);
}
await download('kordoc/ppocr/감지모델카드.md', `https://huggingface.co/${ocr[0].repo}/resolve/${ocr[0].revision}/README.md`);
await download('kordoc/ppocr/인식모델카드.md', `https://huggingface.co/${ocr[1].repo}/resolve/${ocr[1].revision}/README.md`);
await download('kordoc/ppocr/LICENSE', 'https://raw.githubusercontent.com/PaddlePaddle/PaddleOCR/v3.6.0/LICENSE');
const manifest: ModelManifest = { version: 1, model: LOCAL_MODEL, revision: MODEL_REVISION, dimensions: DIMENSIONS, dtype: 'q8', pooling: 'mean', normalization: true, license: 'MIT', files };
await writeFile(safeModelPath(root, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`모델 준비 완료: ${files.length}개 파일. npm run verify:bundle로 무결성을 검사하세요.`);
}
void prepare().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  const cause = error instanceof Error ? error.cause : undefined;
  if (cause && typeof cause === 'object' && 'code' in cause) {
    const code = String(cause.code);
    console.error(`연결 오류 코드: ${code}`);
    if (['SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(code)) {
      console.error('회사 CA가 Windows 신뢰 저장소에 등록되어 있는지 확인하세요. 별도 PEM 파일은 NODE_EXTRA_CA_CERTS로 지정할 수 있습니다. 인증서 검증은 유지합니다.');
    }
  }
  process.exitCode = 1;
});
