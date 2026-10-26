import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fsPromises from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FolderMonitorStore, type PreparedFolderChange } from '../src/main/documents/folder-monitor';
import { Store } from '../src/main/storage/store';

vi.mock('node:fs/promises', { spy: true });

const roots: string[] = [], stores: Store[] = [];
const protection = { encrypt: (value: string) => Buffer.from(value), decrypt: (value: Uint8Array) => Buffer.from(value).toString() };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'workpack-folder-')); roots.push(root);
  const source = path.join(root, '원본 폴더'); mkdirSync(source);
  const store = new Store(path.join(root, 'workspace'), protection); stores.push(store);
  store.db.exec('CREATE TABLE IF NOT EXISTS folder_monitors(id TEXT PRIMARY KEY,work_id TEXT NOT NULL REFERENCES works(id),cipher BLOB NOT NULL);');
  const work = store.createWork({ title: '폴더 시험', purpose: '', owner: '', cycle: '' });
  return { root, source, store, id: work.work.id, monitors: new FolderMonitorStore(store) };
}

function commitDocument(store: Store, change: PreparedFolderChange) {
  const detail = store.getWork(change.workId);
  const id = change.documentId ?? randomUUID();
  store.db.exec('BEGIN');
  try {
    if (change.kind === 'deleted') detail.documents = detail.documents.filter(doc => doc.id !== id);
    else {
      detail.documents = detail.documents.filter(doc => doc.id !== id).concat({ id, name: change.name, status: 'review-needed', markdown: change.bytes!.toString(), secretReviewRequired: true, createdAt: new Date().toISOString() });
      store.putAsset(change.workId, id, change.name, change.bytes!);
    }
    store.saveWork(detail, false);
    new FolderMonitorStore(store).markApplied(change, id);
    store.db.exec('COMMIT');
  } catch (error) { store.db.exec('ROLLBACK'); throw error; }
  return id;
}

afterEach(() => { vi.restoreAllMocks(); vi.mocked(fsPromises.readdir).mockReset(); for (const store of stores.splice(0)) store.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('로컬 문서 폴더 변경 확인', () => {
  it('지원 문서를 재귀 확인하고 새 파일만 알리며 문서·검색 상태를 자동으로 바꾸지 않는다', async () => {
    const { source, store, id, monitors } = fixture();
    writeFileSync(path.join(source, '절차.md'), '절차 내용'); mkdirSync(path.join(source, '하위')); writeFileSync(path.join(source, '하위', '참고.txt'), '참고 내용'); writeFileSync(path.join(source, '실행.exe'), 'unsupported');
    const before = store.getWork(id);
    const result = await monitors.add(id, source);
    expect(result[0].changes.map(change => change.relativePath).sort()).toEqual(['절차.md', '하위/참고.txt']);
    expect(result[0].changes.every(change => change.kind === 'added')).toBe(true);
    expect(store.getWork(id)).toEqual(before);
    expect(JSON.stringify(result)).not.toContain(source);
    const cipher = (store.db.prepare('SELECT cipher FROM folder_monitors').get() as { cipher: Uint8Array }).cipher;
    expect(Buffer.from(cipher).includes(Buffer.from(source))).toBe(false);
    expect(Buffer.from(cipher).includes(Buffer.from('절차.md'))).toBe(false);
  });

  it('기존 원본과 같은 문서를 연결하고 변경본은 명시적으로 가져온 뒤 다시 검토하도록 남긴다', async () => {
    const { source, store, id, monitors } = fixture(), docId = randomUUID();
    const file = path.join(source, '절차.md'); writeFileSync(file, '이전 원본');
    const detail = store.getWork(id); detail.documents.push({ id: docId, name: '절차.md', status: 'ready', markdown: '이전 원본', secretReviewRequired: false, createdAt: new Date().toISOString() }); store.putAsset(id, docId, '절차.md', Buffer.from('이전 원본')); store.saveWork(detail, false);
    const initial = await monitors.add(id, source); expect(initial[0].changes).toEqual([]);
    writeFileSync(file, '새 원본');
    const changed = (await monitors.scan(id))[0].changes[0]; expect(changed).toMatchObject({ kind: 'changed', documentId: docId });
    expect(store.getWork(id).documents[0].markdown).toBe('이전 원본');
    const prepared = await monitors.prepareChange(id, initial[0].id, changed.id);
    expect(prepared.bytes?.toString()).toBe('새 원본'); expect(prepared.documentFingerprint).toBe(digest(JSON.stringify(store.getWork(id).documents[0])));
    expect(commitDocument(store, prepared)).toBe(docId);
    expect((await monitors.scan(id))[0].changes).toEqual([]);
    expect(store.getWork(id).documents[0]).toMatchObject({ status: 'review-needed', secretReviewRequired: true });
  });

  it('추가·삭제 반영 기준을 재실행 후에도 유지하고 사라진 파일은 선택 전 보관한다', async () => {
    const { source, store, id, monitors } = fixture();
    const file = path.join(source, '업무.txt'); writeFileSync(file, '업무 자료');
    const added = (await monitors.add(id, source))[0], prepared = await monitors.prepareChange(id, added.id, added.changes[0].id);
    const docId = commitDocument(store, prepared);
    const workspace = store.root; store.close(); stores.splice(stores.indexOf(store), 1);
    const reopened = new Store(workspace, protection); stores.push(reopened); const active = new FolderMonitorStore(reopened);
    expect(active.list(id)[0].changes).toEqual([]);
    unlinkSync(file); const deleted = (await active.scan(id))[0].changes[0];
    expect(deleted).toMatchObject({ kind: 'deleted', documentId: docId });
    expect(reopened.getWork(id).documents).toHaveLength(1);
    const deletion = await active.prepareChange(id, added.id, deleted.id); expect(deletion.bytes).toBeUndefined(); commitDocument(reopened, deletion);
    expect(reopened.getWork(id).documents).toEqual([]); expect(active.list(id)[0].changes).toEqual([]);
  });

  it('목록 이후 바뀐 원본과 삭제 후 다시 생긴 원본은 다시 확인하기 전 반영하지 않는다', async () => {
    const { source, store, id, monitors } = fixture(), file = path.join(source, '업무.md');
    writeFileSync(file, '첫 원본'); const monitor = (await monitors.add(id, source))[0];
    writeFileSync(file, '다시 바뀐 원본');
    await expect(monitors.prepareChange(id, monitor.id, monitor.changes[0].id)).rejects.toThrow('다시 변경');
    const fresh = (await monitors.scan(id))[0]; commitDocument(store, await monitors.prepareChange(id, monitor.id, fresh.changes[0].id));
    unlinkSync(file); const removed = (await monitors.scan(id))[0].changes[0]; writeFileSync(file, '복원한 원본');
    await expect(monitors.prepareChange(id, monitor.id, removed.id)).rejects.toThrow('다시 생겼');
    expect(store.getWork(id).documents).toHaveLength(1);
  });

  it('파일 심볼릭 링크 항목은 내용을 읽거나 변경 목록에 넣지 않는다', async () => {
    const { source, id, monitors } = fixture();
    writeFileSync(path.join(source, '링크.md'), '따라가면 안 되는 내용');
    writeFileSync(path.join(source, '일반.md'), '일반 문서');
    const entries = await fsPromises.readdir(source, { withFileTypes: true });
    const linkEntry = entries.find(entry => entry.name === '링크.md')!;
    // Model the directory entry without requiring Windows symlink privileges.
    // Keep the backing file readable so a missing link guard fails the assertion.
    vi.spyOn(linkEntry, 'isSymbolicLink').mockReturnValue(true);
    vi.mocked(fsPromises.readdir).mockImplementationOnce((async () => entries) as unknown as typeof fsPromises.readdir);
    expect((await monitors.add(id, source))[0].changes.map(change => change.relativePath)).toEqual(['일반.md']);
  });

  it('실제 하위 폴더 링크를 따라가지 않고 링크 폴더 자체도 등록하지 않는다', async () => {
    const { root, source, id, monitors } = fixture();
    const external = path.join(root, '외부폴더'); mkdirSync(external);
    writeFileSync(path.join(external, '외부자료.md'), '외부 자료');
    const link = path.join(source, '외부폴더');
    // Windows directory junctions do not require file-symlink privileges.
    symlinkSync(external, link, process.platform === 'win32' ? 'junction' : 'dir');
    expect((await monitors.add(id, source))[0].changes).toEqual([]);
    await expect(monitors.add(id, link)).rejects.toThrow('일반 문서 폴더');
  });

  it('다른 업무의 모니터는 사용할 수 없다', async () => {
    const { source, store, id, monitors } = fixture();
    const monitor = (await monitors.add(id, source))[0];
    const other = store.createWork({ title: '다른 업무', purpose: '', owner: '', cycle: '' });
    expect(() => monitors.remove(other.work.id, monitor.id)).toThrow('폴더');
    expect(store.getWork(id).documents).toEqual([]);
  });

  it('변경 목록을 본 뒤 앱의 문서를 수정했다면 오래된 선택으로 덮어쓰지 않는다', async () => {
    const { source, store, id, monitors } = fixture(), file = path.join(source, '업무.md');
    writeFileSync(file, '첫 원본'); const monitor = (await monitors.add(id, source))[0];
    const docId = commitDocument(store, await monitors.prepareChange(id, monitor.id, monitor.changes[0].id));
    writeFileSync(file, '새 원본'); const change = (await monitors.scan(id))[0].changes[0];
    const current = store.getWork(id); current.documents.find(doc => doc.id === docId)!.markdown = '다른 편집'; store.saveWork(current, false);
    await expect(monitors.prepareChange(id, monitor.id, change.id)).rejects.toThrow('목록이 바뀌');
    expect(store.getWork(id).documents[0].markdown).toBe('다른 편집');
  });

  it('폴더가 없어지면 이전 기준과 문서를 보존하고 연결 해제도 원본을 지우지 않는다', async () => {
    const { source, store, id, monitors } = fixture(), file = path.join(source, '절차.txt'); writeFileSync(file, '원본');
    const initial = (await monitors.add(id, source))[0]; commitDocument(store, await monitors.prepareChange(id, initial.id, initial.changes[0].id));
    const before = store.getWork(id); const bytes = readFileSync(file); rmSync(source, { recursive: true });
    const failed = (await monitors.scan(id))[0]; expect(failed.error).toContain('읽지 못'); expect(failed.changes).toEqual([]); expect(store.getWork(id)).toEqual(before);
    mkdirSync(source); writeFileSync(file, bytes); expect((await monitors.scan(id))[0].error).toBeUndefined();
    expect(monitors.remove(id, initial.id)).toEqual([]); expect(readFileSync(file)).toEqual(bytes); expect(store.getWork(id)).toEqual(before);
  });

  it('반영 트랜잭션이 실패하면 문서와 기준 목록을 함께 되돌린다', async () => {
    const { source, store, id, monitors } = fixture(); writeFileSync(path.join(source, '원본.txt'), '원본'); const initial = (await monitors.add(id, source))[0];
    const prepared = await monitors.prepareChange(id, initial.id, initial.changes[0].id);
    store.db.exec("CREATE TRIGGER refuse_monitor_update BEFORE UPDATE ON folder_monitors BEGIN SELECT RAISE(ABORT,'synthetic-monitor-failure'); END;");
    expect(() => commitDocument(store, prepared)).toThrow('synthetic-monitor-failure'); expect(store.getWork(id).documents).toEqual([]); expect(monitors.list(id)[0].changes).toEqual(initial.changes);
  });

  it('취소된 확인은 기준 목록이나 업무를 변경하지 않는다', async () => {
    const { source, store, id, monitors } = fixture(); writeFileSync(path.join(source, '원본.md'), '이전'); await monitors.add(id, source);
    const before = monitors.list(id), work = store.getWork(id), controller = new AbortController(); controller.abort();
    await expect(monitors.scan(id, controller.signal)).rejects.toThrow('취소'); expect(monitors.list(id)).toEqual(before); expect(store.getWork(id)).toEqual(work);
  });
});
