import type { MarkdownToHwpxOptions } from 'kordoc';
import { Worker } from 'node:worker_threads';
import { resolve } from 'node:path';
import type { Chunk, DocumentErrorCode, DocumentImage, DocumentParseInfo } from '../../shared/contracts';
import {DocumentParseError,classifyDocumentError} from './errors';
export {DocumentParseError,classifyDocumentError} from './errors';

export interface ParsedDocument { markdown: string; chunks: Chunk[]; pages?: number; warnings: string[];ir:Record<string,unknown>;parseInfo:DocumentParseInfo;images:(DocumentImage&{data:Uint8Array})[]; }
let workerPath = resolve('dist/main/document-worker.cjs');
let modelRoot = resolve('resources/models');
export function configureDocumentWorker(path: string): void { workerPath = resolve(path); }
export function configureDocumentModelRoot(root: string): void { modelRoot = resolve(root); }

function runWorker<T>(request: object,signal?:AbortSignal): Promise<T> {
  return new Promise((resolveResult, reject) => {
    if(signal?.aborted){reject(new DocumentParseError('cancelled'));return;}
    const worker = new Worker(workerPath, { workerData: { ...request, modelRoot }, env: { ...process.env, KORDOC_OFFLINE: '1' } });
    let settled = false;
    const cancel=()=>{settled=true;void worker.terminate();reject(new DocumentParseError('cancelled'));};
    signal?.addEventListener('abort',cancel,{once:true});
    worker.once('message', (message: { result?: T; error?: {code:DocumentErrorCode;parserCode?:string} }) => {
      settled = true; signal?.removeEventListener('abort',cancel);
      if (message.error) reject(new DocumentParseError(message.error.code,message.error.parserCode)); else resolveResult(message.result as T);
      void worker.terminate();
    });
    worker.once('error', (error) => { settled = true; signal?.removeEventListener('abort',cancel); reject(new DocumentParseError(classifyDocumentError(error))); });
    worker.once('exit', () => { signal?.removeEventListener('abort',cancel); if (!settled) reject(new DocumentParseError('unknown')); });
  });
}

export async function parseDocument(bytes: Uint8Array, name: string,signal?:AbortSignal,options?:{password?:string}): Promise<ParsedDocument> {
  if (!bytes.byteLength) throw new DocumentParseError('empty');
  return runWorker<ParsedDocument>({ task: 'parse', bytes, name, password:options?.password },signal);
}

export type HwpxExportOptions = Pick<MarkdownToHwpxOptions, 'gongmun'|'page'|'theme'|'images'>;
export async function generateHwpx(markdown: string, options?:HwpxExportOptions, signal?:AbortSignal): Promise<Uint8Array> {
  if (!markdown.trim()) throw new Error('빈 매뉴얼은 출력할 수 없습니다.');
  return runWorker<Uint8Array>({ task: 'generate', markdown, options },signal);
}
