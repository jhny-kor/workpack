import { parentPort, workerData } from 'node:worker_threads';
import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';
import { join, sep } from 'node:path';
import { DIMENSIONS, LOCAL_MODEL, modelFingerprint, readModelManifest } from './bundle';

// 로컬 모델과 동봉된 Node CPU 런타임만 사용. HTTP/캐시 우회 경로도 끈다.
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.useFSCache = false;
env.useBrowserCache = false;
env.localModelPath = `${workerData.modelRoot}${sep}`;
globalThis.fetch = async () => { throw new Error('로컬 검색 작업은 외부 네트워크를 사용할 수 없습니다.'); };
let extractor: FeatureExtractionPipeline | undefined;
let fingerprint = '';
let queue = Promise.resolve();

async function extract(texts: string[]) {
  if (!extractor) {
    const manifest = readModelManifest(workerData.modelRoot, true, 'embedding');
    fingerprint = modelFingerprint(manifest);
    extractor = await pipeline('feature-extraction', join(workerData.modelRoot, LOCAL_MODEL), { local_files_only: true, dtype: 'q8', device: 'cpu', session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 } });
  }
  const vectors: number[][] = [];
  // 작은 배치로 실행해 대량 문서 업로드 때 메모리가 급증하지 않게 한다.
  for (let i = 0; i < texts.length; i += 8) {
    const inputs = texts.slice(i, i + 8).map((text) => /^(query|passage): /.test(text) ? text : `passage: ${text}`);
    const output = await extractor(inputs, { pooling: 'mean', normalize: true });
    const batch = output.tolist() as number[][];
    if (batch.length !== inputs.length || batch.some((vector) => vector.length !== DIMENSIONS || vector.some((value) => !Number.isFinite(value)))) throw new Error('로컬 모델이 올바르지 않은 검색 벡터를 반환했습니다.');
    vectors.push(...batch);
  }
  return { vectors, model: LOCAL_MODEL, fingerprint, dimensions: DIMENSIONS };
}
parentPort?.on('message', (message: { id: number; texts: string[] }) => {
  queue = queue.then(async () => {
    try { parentPort?.postMessage({ id: message.id, result: await extract(message.texts) }); }
    catch (error) { parentPort?.postMessage({ id: message.id, error: error instanceof Error ? error.message : '로컬 검색 모델 실행 실패' }); }
  });
});
parentPort?.on('close', () => { void extractor?.dispose(); });
