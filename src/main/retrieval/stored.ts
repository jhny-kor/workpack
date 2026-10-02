import { Worker } from 'node:worker_threads';
import { resolve, join } from 'node:path';
import type { Store } from '../storage/store';
import type { Chunk, Citation, Document } from '../../shared/contracts';
import type { RetrievalRequest } from './engine';

let workerPath = resolve('dist/main/retrieval-worker.cjs');
export function configureRetrievalWorker(path: string) { workerPath = resolve(path); }

export async function searchStoredChunks(store: Pick<Store, 'root'>, workId: string, documents: Document[], additionalChunks: Chunk[], query: string, queryVector?: number[], limit = 8, signal?: AbortSignal): Promise<Citation[]> {
  if (signal?.aborted) throw new Error('작업을 취소했습니다.');
  if (!query.trim()) return [];
  // 문서 본문과 기존 벡터 전체를 구조화 복제하지 않습니다. 검색은 읽기 전용 연결을 가진 별도 스레드에서 처리합니다.
  const request: RetrievalRequest = { databasePath: join(store.root, 'knowledge.sqlite'), workId,
    documents: documents.map(({ id, name, status, secretReviewRequired }) => ({ id, name, status, secretReviewRequired })),
    additionalChunks: additionalChunks.map(({ id, documentId, text, location }) => ({ id, documentId, text, location })), query, queryVector, limit };
  return new Promise((resolveResult, reject) => {
    const worker = new Worker(workerPath, { workerData: request });let settled = false;
    const finish = (error?: Error, result?: Citation[]) => {
      if (settled) return;settled = true;signal?.removeEventListener('abort', cancel);void worker.terminate();
      if (error) reject(error);else resolveResult(result!);
    };
    const cancel = () => finish(new Error('작업을 취소했습니다.'));
    signal?.addEventListener('abort', cancel, { once: true });
    worker.once('message', (message: { error?: string; result?: Citation[] }) => finish(message.error ? new Error(message.error) : undefined, message.result));
    worker.once('error', error => finish(error instanceof Error ? error : new Error(String(error))));
    worker.once('exit', code => { if (!settled) finish(new Error(`검색 작업이 결과 없이 종료되었습니다 (${code}).`)); });
  });
}
