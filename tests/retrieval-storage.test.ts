import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/main/storage/store';
import { runStoredSearch } from '../src/main/retrieval/engine';
import { configureRetrievalWorker, searchStoredChunks } from '../src/main/retrieval/stored';
import { searchChunks } from '../src/main/retrieval/search';
import type { Chunk, Document } from '../src/shared/contracts';

const roots: string[] = [], stores: Store[] = [];
const doc = (id: string, name = '업무 절차.txt'): Document => ({ id, name, markdown: '', status: 'ready', secretReviewRequired: false, createdAt: '' });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'workpack-search-'));roots.push(root);
  const store = new Store(root, { encrypt: value => Buffer.from(value), decrypt: value => Buffer.from(value).toString() });stores.push(store);
  const work = store.createWork({ title: '업무', purpose: '', owner: '', cycle: '' });work.documents = [doc('doc'), { ...doc('secret'), status: 'review-needed', secretReviewRequired: true }];store.saveWork(work, false);
  const chunks: Chunk[] = [
    { id: 'settlement', documentId: 'doc', text: '월말정산보고서를 확인하고 담당자에게 문의한다', location: '2쪽', vector: [1, 0] },
    { id: 'absence', documentId: 'doc', text: '부재 시 대리인에게 통보한다', location: '3쪽', vector: [0, 1] },
  ];
  store.replaceChunks(work.work.id, 'doc', chunks);store.replaceChunks(work.work.id, 'secret', [{ id: 'secret', documentId: 'secret', text: '월말정산 비밀값', location: '본문', vector: [1, 0] }]);
  return { root, store, work, chunks };
}
let runtime: string;
beforeAll(async () => { runtime = mkdtempSync(join(tmpdir(), 'workpack-search-runtime-'));const worker = join(runtime, 'retrieval-worker.cjs');await build({ entryPoints: ['src/main/retrieval/worker.ts'], outfile: worker, bundle: true, platform: 'node', format: 'cjs' });configureRetrievalWorker(worker); });
afterEach(() => { vi.restoreAllMocks();for (const store of stores.splice(0)) store.close();for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
afterAll(() => { configureRetrievalWorker(resolve('dist/main/retrieval-worker.cjs'));rmSync(runtime, { recursive: true, force: true }); });

describe('SQLite FTS5·BLOB·백그라운드 혼합 검색', () => {
  it('실제 FTS5·trigram·짧은 한국어 부분 문자열과 본문 위치를 조회한다', async () => {
    const f = fixture();
    for (const query of ['월말정산', '정산보고', '정산', '산']) {
      const result = await searchStoredChunks(f.store, f.work.work.id, f.work.documents, [], query);
      expect(result[0]).toMatchObject({ id: 'settlement', location: '2쪽', documentId: 'doc' });expect(result.some(c => c.id === 'secret')).toBe(false);
    }
    expect(await searchStoredChunks(f.store, f.work.work.id, f.work.documents, [], '없는단어')).toEqual([]);
  });
  it('메인 저장소 청크 전체 읽기 없이 벡터를 순회하고 기존 혼합 점수와 동일하게 정렬한다', async () => {
    const f = fixture(), fullLoad = vi.spyOn(f.store, 'chunks').mockImplementation(() => { throw new Error('벡터 전체 로딩 금지'); });
    const result = await searchStoredChunks(f.store, f.work.work.id, f.work.documents, [], '담당자 휴가', [0, 1]);
    expect(result).toEqual(searchChunks(f.chunks, f.work.documents, '담당자 휴가', [0, 1]));expect(fullLoad).not.toHaveBeenCalled();
  });
  it('메타데이터를 조작하여 검토 전 문서나 철회된 매뉴얼을 검색에 포함시킬 수 없다', async () => {
    const f = fixture();f.work.scenarios = [{ id: 'manual', title: '철회 매뉴얼', condition: '', content: '정산', status: 'needs-review', sourceRevision: 1 }];f.store.saveWork(f.work, false);
    f.store.replaceChunks(f.work.work.id, 'scenario-manual', [{ id: 'manual-chunk', documentId: 'scenario-manual', text: '정산', location: '승인', vector: [1, 0] }]);
    const supplied = [doc('secret'), doc('scenario-manual')];
    expect(await searchStoredChunks(f.store, f.work.work.id, supplied, [{ id: 'manual-fallback', documentId: 'scenario-manual', text: '정산', location: '승인' }], '정산', [1, 0])).toEqual([]);
  });
  it('합성 출처는 최신 본문에 일치하는 색인 ID를 재사용하고 없으면 키워드로 조회한다', async () => {
    const f = fixture();f.work.confirmations = [{ id: 'answer', question: '정산 질문', answer: '최신 정산 답변', assignee: '담당자', status: 'reviewed', updatedAt: '' }];f.store.saveWork(f.work, false);
    const source = doc('confirmation-answer', '담당자 답변'), fresh: Chunk = { id: 'fresh-id', documentId: source.id, text: '정산 질문\n최신 정산 답변', location: '검토' };
    f.store.replaceChunks(f.work.work.id, source.id, [{ ...fresh, id: 'old-index-id', text: '폐기된 정산 답변', vector: [1, 0] }]);
    let result = await searchStoredChunks(f.store, f.work.work.id, [source], [fresh], '정산', [1, 0]);expect(result).toHaveLength(1);expect(result[0].id).toBe('fresh-id');expect(result[0].text).not.toContain('폐기');
    f.store.replaceChunks(f.work.work.id, source.id, [{ ...fresh, id: 'correct-index-id', vector: [1, 0] }]);
    result = await searchStoredChunks(f.store, f.work.work.id, [source], [fresh], '정산', [1, 0]);expect(result).toHaveLength(1);expect(result[0].id).toBe('correct-index-id');
  });
  it('FTS 특수문자와 다른 업무의 자료를 섞지 않고 파일명 검색도 유지한다', async () => {
    const f = fixture(), other = f.store.createWork({ title: '다른 업무', purpose: '', owner: '', cycle: '' });other.documents = [doc('other')];f.store.saveWork(other, false);f.store.replaceChunks(other.work.id, 'other', [{ id: 'other', documentId: 'other', text: '월말정산', location: '본문' }]);
    expect((await searchStoredChunks(f.store, f.work.work.id, f.work.documents, [], '"정산" OR *')).every(c => c.documentId === 'doc')).toBe(true);
    expect((await searchStoredChunks(f.store, f.work.work.id, f.work.documents, [], '업무 절차')).length).toBe(2);
  });
  it('청크 갱신·삭제 뒤 trigram 색인도 함께 바뀐다', async () => {
    const f = fixture();f.store.replaceChunks(f.work.work.id, 'doc', [{ id: 'changed', documentId: 'doc', text: '비상상황보고서를 확인한다', location: '본문' }]);
    expect(await searchStoredChunks(f.store, f.work.work.id, f.work.documents, [], '정산보고')).toEqual([]);
    expect((await searchStoredChunks(f.store, f.work.work.id, f.work.documents, [], '상황보고'))[0].id).toBe('changed');f.store.deleteChunks(f.work.work.id, 'doc');
    expect(await searchStoredChunks(f.store, f.work.work.id, f.work.documents, [], '상황보고')).toEqual([]);
  });
  it('NFKC·전각 문자·분해형 한글을 색인에서도 정규화하고 원문 인용은 그대로 보존한다', async () => {
    const f = fixture(), text = 'ＡＢＣ 정산 안내\n' + '월말정산보고서'.normalize('NFD') + '를 확인한다';
    f.store.replaceChunks(f.work.work.id, 'doc', [{ id: 'unicode', documentId: 'doc', text, location: '본문' }]);
    for (const query of ['ABC', 'ＡＢＣ', '월말정산', '정산보고', '정산보고'.normalize('NFD'), '"ＡＢＣ" * (정산)']) {
      const result = await searchStoredChunks(f.store, f.work.work.id, f.work.documents, [], query);expect(result[0]).toMatchObject({ id: 'unicode', text });
    }
    f.store.replaceChunks(f.work.work.id, 'doc', [{ id: 'new', documentId: 'doc', text: 'ＤＥＦ 변경된 절차', location: '본문' }]);
    expect(await searchStoredChunks(f.store, f.work.work.id, f.work.documents, [], 'ABC')).toEqual([]);expect((await searchStoredChunks(f.store, f.work.work.id, f.work.documents, [], 'DEF'))[0].id).toBe('new');
  });
  it('결과 개수의 인위적 100개 상한이 없고 벡터 점수 계산은 top-k만 유지한다', () => {
    const f = fixture(), many = Array.from({ length: 1500 }, (_, index) => ({ id: String(index).padStart(5, '0'), documentId: 'doc', text: `합성 검색 자료 ${index}`, location: '본문', vector: [1, index / 1500] }));f.store.replaceChunks(f.work.work.id, 'doc', many);
    const result = runStoredSearch({ databasePath: join(f.root, 'knowledge.sqlite'), workId: f.work.work.id, documents: f.work.documents, additionalChunks: [], query: '합성', queryVector: [1, 0], limit: 120 });
    expect(result.citations).toHaveLength(120);expect(result.stats.vectorsScored).toBe(1500);expect(result.stats.retained).toBe(120);
    expect(result.citations.map(c => c.id)).toEqual(searchChunks(many, f.work.documents, '합성', [1, 0], 120).map(c => c.id));
  });
  it('취소 요청은 작업 스레드를 종료하고 서로 다른 모델 차원을 명확히 거부한다', async () => {
    const f = fixture(), controller = new AbortController();const pending = searchStoredChunks(f.store, f.work.work.id, f.work.documents, [], '정산', [1, 0], 8, controller.signal);controller.abort();await expect(pending).rejects.toThrow('취소');
    await expect(searchStoredChunks(f.store, f.work.work.id, f.work.documents, [], '정산', [1, 0, 0])).rejects.toThrow('차원');
  });
});
