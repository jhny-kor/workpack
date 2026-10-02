import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { searchChunks } from '../src/main/retrieval/search';
import { configureEmbeddingWorker, configureModelRoot, disposeLocalModel, embedLocal, getLocalModelStatus } from '../src/main/embedding/local';
import { modelFingerprint, readModelManifest, safeModelPath } from '../src/main/embedding/bundle';
import type { Chunk, Document } from '../src/shared/contracts';

const documents: Document[] = [
  { id: 'normal', name: '월말정산.hwpx', markdown: '', status: 'ready', createdAt: '', secretReviewRequired: false },
  { id: 'sensitive', name: '업무계정.txt', markdown: '', status: 'review-needed', createdAt: '', secretReviewRequired: true },
];
const chunks: Chunk[] = [
  { id: 'settlement', documentId: 'normal', text: '정산 금액 차이는 회계팀 담당자에게 확인한다.', location: '2쪽', vector: [1, 0] },
  { id: 'absence', documentId: 'normal', text: '담당자 부재 시 대체 연락처를 확인한다.', location: '섹션 1 (쪽 번호 아님)', vector: [0, 1] },
  { id: 'secret', documentId: 'sensitive', text: '정산 시스템 비밀번호는 테스트값이다.', location: '본문', vector: [1, 0] },
];

describe('키워드·벡터 혼합 검색', () => {
  it('검색 근거와 실제 위치를 반환하고 검토 전 인증정보 문서는 제외한다', () => {
    const result = searchChunks(chunks, documents, '정산 금액');
    expect(result[0].id).toBe('settlement');
    expect(result.some((citation) => citation.id === 'secret')).toBe(false);
    expect(result[0].location).toBe('2쪽');
    expect(result[0].name).toBe('월말정산.hwpx');
  });
  it('벡터 검색 결과와 키워드 검색을 합친다', () => {
    expect(searchChunks(chunks, documents, '담당자 휴가', [0, 1])[0].id).toBe('absence');
  });
  it('서로 다른 모델 차원·NaN·0벡터를 조용히 혼용하지 않는다', () => {
    expect(() => searchChunks(chunks, documents, '정산', [1, 0, 0])).toThrow('차원');
    expect(() => searchChunks(chunks, documents, '정산', [NaN, 0])).toThrow('유효하지');
    expect(() => searchChunks(chunks, documents, '정산', [0, 0])).toThrow('0');
  });
  it('빈 질문·관계없는 키워드·검토 전 비밀값으로 검색 결과를 지어내지 않는다', () => {
    expect(searchChunks(chunks, documents, '')).toEqual([]);
    expect(searchChunks(chunks, documents, '없는단어')).toEqual([]);
    expect(searchChunks(chunks, documents, '비밀번호')).toEqual([]);
  });
});

describe('로컬 검색 모델', () => {
  let runtime: string;
  beforeAll(async () => {
    runtime = await mkdtemp(resolve('.embedding-tests-'));
    const worker = join(runtime, 'embedding-worker.cjs');
    await build({ entryPoints: ['src/main/embedding/worker.ts'], outfile: worker, bundle: true, format: 'cjs', platform: 'node', external: ['@huggingface/transformers'] });
    configureEmbeddingWorker(worker);
  });
  afterAll(async () => { disposeLocalModel(); configureModelRoot(resolve('resources/models')); await rm(runtime, { recursive: true, force: true }); });
  it('모델이 없으면 명확하게 실패하며 다운로드하지 않는다', async () => {
    configureModelRoot(join(runtime, 'missing'));
    expect(getLocalModelStatus().ready).toBe(false);
    await expect(embedLocal(['query: 정산'])).rejects.toThrow('미준비');
  });
  it('모델 목록에 경로 이탈을 허용하지 않는다', () => {
    expect(() => safeModelPath(runtime, '../../outside')).toThrow('허용되지');
  });
  it.runIf(process.env.WORKPACK_TEST_MODEL === '1')('실제 동봉 CPU 모델로 한국어 문서·질문을 임베딩하고 관련 근거를 찾는다', async () => {
    configureModelRoot(resolve('resources/models'));
    const manifest = readModelManifest(resolve('resources/models'), true);
    const result = await embedLocal(['passage: 월말 정산 금액 차이는 회계팀 담당자에게 확인한다.', 'passage: 프린터 고장 시 전산실에 문의한다.', 'query: 정산 금액이 맞지 않으면 누구에게 문의하나요?']);
    expect(result.dimensions).toBe(384);
    expect(result.vectors.every((vector) => vector.length === 384 && vector.every(Number.isFinite))).toBe(true);
    expect(result.fingerprint).toBe(modelFingerprint(manifest));
    const actualChunks = [
      { ...chunks[0], vector: result.vectors[0] },
      { ...chunks[1], text: '프린터 고장 시 전산실에 문의한다.', vector: result.vectors[1] },
    ];
    expect(searchChunks(actualChunks, documents, '금액 불일치 문의', result.vectors[2])[0].id).toBe('settlement');
    const again = await embedLocal(['query: 월말 정산']);
    expect(again.fingerprint).toBe(result.fingerprint);
  }, 180_000);
});
