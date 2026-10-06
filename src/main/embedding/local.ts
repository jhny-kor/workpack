import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { readModelManifest } from './bundle';

export interface LocalEmbeddingResult { vectors: number[][]; fingerprint: string; model: string; dimensions: number }
let modelRoot = resolve('resources/models');
let workerPath = resolve('dist/main/embedding-worker.cjs');
let worker: Worker | undefined;
let nextRequest = 0;
const pending = new Map<number, { resolve: (result: LocalEmbeddingResult) => void; reject: (error: Error) => void; cleanup:()=>void }>();

export function configureModelRoot(root: string): void { disposeLocalModel(); modelRoot = resolve(root); }
export function configureEmbeddingWorker(path: string): void { disposeLocalModel(); workerPath = resolve(path); }
export function disposeLocalModel(): void {
  const previous = worker; worker = undefined;
  if (previous) void previous.terminate();
  for (const request of pending.values()) { request.cleanup(); request.reject(new Error('로컬 검색 모델 설정이 변경되었습니다. 다시 시도해 주세요.')); }
  pending.clear();
}
export function getLocalModelStatus(): { ready: boolean; detail: string } {
  try { readModelManifest(modelRoot, false, 'embedding'); return { ready: true, detail: '다국어 소형 검색 모델 동봉 확인 · CPU · 실행 시 무결성 검증 · 인터넷 다운로드 안 함' }; }
  catch (error) { return { ready: false, detail: `로컬 검색 모델 미준비: ${error instanceof Error ? error.message : '목록 없음'}` }; }
}
function getWorker(): Worker {
  if (worker) return worker;
  const instance = new Worker(workerPath, { workerData: { modelRoot } });
  worker = instance;
  instance.on('message', (message: { id: number; result?: LocalEmbeddingResult; error?: string }) => {
    const request = pending.get(message.id); if (!request) return;
    pending.delete(message.id); request.cleanup();
    if (message.error) request.reject(new Error(message.error)); else request.resolve(message.result!);
    if (!pending.size) instance.unref();
  });
  const fail = (error: Error) => {
    if (worker !== instance) return;
    worker = undefined;
    for (const request of pending.values()) { request.cleanup(); request.reject(error); }
    pending.clear(); void instance.terminate();
  };
  instance.on('error', fail);
  instance.on('exit', (code) => { if (worker === instance) fail(new Error(`로컬 검색 작업이 종료되었습니다 (${code}).`)); });
  return instance;
}
export async function embedLocal(texts: string[],signal?:AbortSignal): Promise<LocalEmbeddingResult> {
  if (!texts.length || texts.some((text) => !text.trim())) throw new Error('검색 모델 입력은 비어 있지 않은 글이어야 합니다.');
  if(signal?.aborted)throw new Error('작업을 취소했습니다.');
  const status = getLocalModelStatus(); if (!status.ready) throw new Error(status.detail);
  return new Promise((resolveResult, reject) => {
    const instance = getWorker(), id = ++nextRequest;
    instance.ref();
    const cancel=()=>{pending.delete(id);signal?.removeEventListener('abort',cancel);reject(new Error('작업을 취소했습니다.'));if(!pending.size&&worker===instance){worker=undefined;void instance.terminate();}};
    pending.set(id, { resolve: resolveResult, reject, cleanup:()=>signal?.removeEventListener('abort',cancel) });
    signal?.addEventListener('abort',cancel,{once:true});
    instance.postMessage({ id, texts });
  });
}
