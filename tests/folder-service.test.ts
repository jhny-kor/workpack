import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Service, type Host } from '../src/main/service';
import { Store } from '../src/main/storage/store';
import * as parser from '../src/main/documents/parser';
import { openWorkpack } from '../src/main/workpack/container';

vi.mock('../src/main/embedding/local', async original => ({ ...await original<typeof import('../src/main/embedding/local')>(), embedLocal: vi.fn(async () => { throw new Error('합성 의미검색 미준비'); }) }));

const roots: string[] = [], stores: Store[] = [];
const protection = { encrypt: (value: string) => Buffer.from(value), decrypt: (value: Uint8Array) => Buffer.from(value).toString() };
const password = 'synthetic-folder-package-password';

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'workpack-folder-service-')); roots.push(root);
  const source = path.join(root, '원본폴더'); mkdirSync(source);
  const store = new Store(path.join(root, 'workspace'), protection); stores.push(store);
  const output = path.join(root, '이관.workpack');
  const host: Host = { platform: 'test', chooseDocuments: async () => [], chooseFolder: async () => source, saveFile: async () => output, choosePackage: async () => output, openPlaintext: async () => {} };
  return { root, source, store, host, output, service: new Service(store, host) };
}

async function trackedDocument() {
  const f = fixture();
  const work = await f.service.createWork({ title: '폴더로 받는 업무', purpose: '', owner: '', cycle: '' });
  const file = path.join(f.source, '절차.txt'); writeFileSync(file, '초록송장 검토 후 회계팀에 전달합니다.');
  const monitor = (await f.service.addFolderMonitor(work.work.id))[0];
  const applied = await f.service.applyFolderChange(work.work.id, monitor.id, monitor.changes[0].id);
  const reviewed = await f.service.reviewDocument(work.work.id, applied.documents[0].id, []);
  return { ...f, id: work.work.id, monitorId: monitor.id, docId: applied.documents[0].id, file, reviewed };
}

afterEach(() => { vi.restoreAllMocks(); for (const store of stores.splice(0)) store.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('문서 폴더 변경의 실제 서비스 연결', () => {
  it('실제 UTF-8 파서로 가져온 새 문서는 검토 전 검색에서 제외하고 검토 후 키워드 검색에 포함한다', async () => {
    const { source, service, store } = fixture(), work = await service.createWork({ title: '수신 업무', purpose: '', owner: '', cycle: '' });
    const bytes = Buffer.from('노란청구서는 담당자가 대조한 후 제출합니다.'); writeFileSync(path.join(source, '청구절차.txt'), bytes);
    const monitors = await service.addFolderMonitor(work.work.id), change = monitors[0].changes[0];
    expect(change).toMatchObject({ kind: 'added', name: '청구절차.txt' }); expect((await service.getWork(work.work.id)).documents).toEqual([]);
    const result = await service.applyFolderChange(work.work.id, monitors[0].id, change.id), doc = result.documents[0];
    expect(doc).toMatchObject({ status: 'review-needed', secretReviewRequired: true }); expect(doc.parseInfo?.parser).toBe('workpack-text'); expect(doc.markdown).toContain('노란청구서');
    expect(store.getAsset(work.work.id, doc.id).bytes).toEqual(bytes); expect(store.chunkTexts(work.work.id)).toEqual([]); expect(await service.search(work.work.id, '노란청구서')).toEqual([]);
    await service.reviewDocument(work.work.id, doc.id, []);
    expect((await service.search(work.work.id, '노란청구서'))[0].text).toContain('담당자가'); expect((await service.listFolderMonitors(work.work.id))[0].changes).toEqual([]);
  });

  it('변경된 원본을 같은 문서 ID에 교체하고 이전 청크·매뉴얼 승인·질문 근거 상태를 갱신한다', async () => {
    const { service, store, id, monitorId, docId, file } = await trackedDocument();
    const answer = await service.ask(id, '초록송장'); expect(answer.citations[0].documentId).toBe(docId);
    const approved = await service.saveScenario(id, { title: '송장 매뉴얼', condition: '송장 검토', content: '회계팀에 전달', status: 'approved', approvedBy: '검토자', sources: answer.citations });
    const beforeChunks = store.chunkTexts(id); expect(beforeChunks.some(chunk => chunk.text.includes('초록송장'))).toBe(true);
    writeFileSync(file, '파란송장 검토 후 사업팀에 전달합니다.'); const change = (await service.scanFolderMonitors(id))[0].changes[0];
    expect(change).toMatchObject({ kind: 'changed', documentId: docId });
    const result = await service.applyFolderChange(id, monitorId, change.id); expect(result.documents).toHaveLength(1); expect(result.documents[0].id).toBe(docId); expect(result.documents[0]).toMatchObject({ status: 'review-needed', secretReviewRequired: true });
    expect(store.chunkTexts(id).filter(chunk => chunk.documentId === docId)).toEqual([]); expect(await service.search(id, '초록송장')).toEqual([]); expect(await service.search(id, '파란송장')).toEqual([]);
    expect(result.scenarios.find(item => item.id === approved.scenarios[0].id)?.status).toBe('needs-review');
    expect((await service.listQuestions(id))[0].freshness?.sources[0].state).toBe('unreviewed');
    await service.reviewDocument(id, docId, []); expect((await service.search(id, '파란송장'))[0].text).toContain('사업팀'); expect((await service.listQuestions(id))[0].freshness?.state).toBe('changed');
  });

  it('원본 삭제를 감지해도 보관한 문서는 남기고 명시적 삭제 반영 후 이전 질문에 근거 삭제를 표시한다', async () => {
    const { service, store, id, monitorId, docId, file } = await trackedDocument(); await service.ask(id, '초록송장');
    unlinkSync(file); const changes = (await service.scanFolderMonitors(id))[0].changes;
    expect(changes[0]).toMatchObject({ kind: 'deleted', documentId: docId }); expect(store.getWork(id).documents).toHaveLength(1); expect((await service.search(id, '초록송장')).length).toBeGreaterThan(0);
    const result = await service.applyFolderChange(id, monitorId, changes[0].id);
    expect(result.documents).toEqual([]); expect(() => store.getAsset(id, docId)).toThrow('원본'); expect(store.chunkTexts(id)).toEqual([]); expect((await service.listFolderMonitors(id))[0].changes).toEqual([]);
    expect((await service.listQuestions(id))[0].freshness?.sources[0].state).toBe('removed');
  });

  it('준비한 검증 바이트를 파싱하므로 처리 중 다시 바뀐 디스크 원본을 섞어 저장하지 않는다', async () => {
    const { service, store, id, monitorId, docId, file } = await trackedDocument();
    const expected = '노란송장 원본을 새로 받았습니다.'; writeFileSync(file, expected); const change = (await service.scanFolderMonitors(id))[0].changes[0];
    const original = parser.parseDocument;
    vi.spyOn(parser, 'parseDocument').mockImplementationOnce(async (bytes, name, signal, options) => { writeFileSync(file, '다음 변경본은 아직 반영하지 않습니다.'); return original(bytes, name, signal, options); });
    const result = await service.applyFolderChange(id, monitorId, change.id);
    expect(result.documents[0].markdown).toContain('노란송장'); expect(store.getAsset(id, docId).bytes.toString()).toBe(expected);
    expect((await service.scanFolderMonitors(id))[0].changes[0]).toMatchObject({ kind: 'changed', documentId: docId });
  });

  it('파싱 실패와 취소는 기존 원본·청크·폴더 기준을 바꾸지 않고 재시도할 수 있다', async () => {
    const { service, store, id, monitorId, docId, file } = await trackedDocument(); writeFileSync(file, '분홍송장은 다시 검토합니다.');
    const changes = (await service.scanFolderMonitors(id))[0].changes, before = store.getWork(id), originalBytes = store.getAsset(id, docId).bytes, chunks = store.chunkTexts(id);
    const parse = vi.spyOn(parser, 'parseDocument').mockRejectedValueOnce(new parser.DocumentParseError('corrupt'));
    await expect(service.applyFolderChange(id, monitorId, changes[0].id)).rejects.toThrow(); expect(store.getWork(id)).toEqual(before); expect(store.getAsset(id, docId).bytes).toEqual(originalBytes); expect(store.chunkTexts(id)).toEqual(chunks); expect((await service.listFolderMonitors(id))[0].changes).toEqual(changes);
    let entered!: () => void; const waiting = new Promise<void>(resolve => { entered = resolve; });
    parse.mockImplementationOnce(async (_bytes, _name, signal) => { entered(); return new Promise((_resolve, reject) => { signal?.addEventListener('abort', () => reject(new parser.DocumentParseError('cancelled')), { once: true }); }); });
    const applying = service.applyFolderChange(id, monitorId, changes[0].id), rejected = expect(applying).rejects.toThrow('취소'); await waiting; await service.cancelOperation(id); await rejected;
    expect(store.getWork(id)).toEqual(before); expect(store.getAsset(id, docId).bytes).toEqual(originalBytes); expect(store.chunkTexts(id)).toEqual(chunks); expect((await service.listFolderMonitors(id))[0].changes).toEqual(changes);
    parse.mockRestore(); const restored = await service.applyFolderChange(id, monitorId, changes[0].id); expect(restored.documents[0].markdown).toContain('분홍송장');
  });

  it('폴더 기준 저장이 실패하면 원본 교체·청크 제거·업무 갱신까지 함께 롤백한다', async () => {
    const { service, store, id, monitorId, docId, file } = await trackedDocument(); writeFileSync(file, '수정된 송장 본문'); const changes = (await service.scanFolderMonitors(id))[0].changes;
    const before = store.getWork(id), original = store.getAsset(id, docId).bytes, chunks = store.chunkTexts(id);
    store.db.exec("CREATE TRIGGER reject_folder_state BEFORE UPDATE ON folder_monitors BEGIN SELECT RAISE(ABORT,'synthetic-folder-save-failure'); END;");
    await expect(service.applyFolderChange(id, monitorId, changes[0].id)).rejects.toThrow('synthetic-folder-save-failure');
    expect(store.getWork(id)).toEqual(before); expect(store.getAsset(id, docId).bytes).toEqual(original); expect(store.chunkTexts(id)).toEqual(chunks); expect((await service.listFolderMonitors(id))[0].changes).toEqual(changes);
  });

  it('문서를 처리하는 동안 대상이 바뀌면 동시 편집을 보존하고 변경 반영을 거부한다', async () => {
    const { service, store, id, monitorId, docId, file } = await trackedDocument(); writeFileSync(file, '바뀐 원본'); const change = (await service.scanFolderMonitors(id))[0].changes[0];
    const original = parser.parseDocument;
    vi.spyOn(parser, 'parseDocument').mockImplementationOnce(async (bytes, name, signal, options) => {
      const parsed = await original(bytes, name, signal, options), detail = store.getWork(id); detail.documents[0].markdown = '동시 편집 보존'; store.saveWork(detail, false); return parsed;
    });
    await expect(service.applyFolderChange(id, monitorId, change.id)).rejects.toThrow('문서가 변경'); expect(store.getWork(id).documents[0].markdown).toBe('동시 편집 보존'); expect(store.getAsset(id, docId).bytes.toString()).toContain('초록송장');
  });

  it('재실행은 로컬 폴더 연결을 보존하고 암호화 업무 이관에는 폴더 경로를 포함하지 않는다', async () => {
    const { service, store, host, output, id, source } = await trackedDocument(); await service.exportWork(id, password);
    const archive = await openWorkpack(output, password);
    try { for (const entry of archive.entries) expect(archive.read(entry).toString()).not.toContain(source); } finally { await archive.dispose(); }
    expect(readFileSync(output).includes(Buffer.from(source))).toBe(false);
    const workspace = store.root; store.close(); stores.splice(stores.indexOf(store), 1);
    const reopened = new Store(workspace, protection); stores.push(reopened); const active = new Service(reopened, host);
    expect((await active.listFolderMonitors(id))[0].name).toBe('원본폴더');
    const imported = await active.importWork(password); expect(imported).not.toBeNull(); expect(await active.listFolderMonitors(imported!.work.id)).toEqual([]); expect((await active.listFolderMonitors(id))[0].changes).toEqual([]);
  });
});
