import { parentPort, workerData } from 'node:worker_threads';
import { runStoredSearch, type RetrievalRequest } from './engine';

try { parentPort?.postMessage({ result: runStoredSearch(workerData as RetrievalRequest).citations }); }
catch (error) { parentPort?.postMessage({ error: error instanceof Error ? error.message : '검색 작업을 처리하지 못했습니다.' }); }
