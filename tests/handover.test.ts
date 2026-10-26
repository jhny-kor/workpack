import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { saveHandoverItem, deleteHandoverItem } from '../src/main/handover';
import { Store } from '../src/main/storage/store';
import { getHandoverChecklist, handoverProgress, redactHandover, validateHandover, type HandoverItemInput } from '../src/shared/handover';

const roots: string[] = [], stores: Store[] = [];
const protection = { encrypt: (text: string) => Buffer.from(text), decrypt: (bytes: Uint8Array) => Buffer.from(bytes).toString() };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'workpack-handover-'));roots.push(root);
  const store = new Store(root, protection);stores.push(store);
  const detail = store.createWork({ title: '합성 업무', purpose: '', owner: '인계 담당자', cycle: '' });
  return { root, store, detail };
}
const input = (extra: Partial<HandoverItemInput> = {}): HandoverItemInput => ({ title: '추가 합성 점검', role: 'receiver', assignee: '', note: '', done: false, ...extra });
afterEach(() => { for (const store of stores.splice(0)) store.close();for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('인수인계 완료 점검표', () => {
  it('기본 항목은 실제 확인 전까지 미완료이며 인계자·인수자 점검을 구분한다', () => {
    const { store, detail } = fixture(), checklist = getHandoverChecklist(detail);
    expect(checklist.items.map(item => item.role)).toEqual(['sender', 'receiver', 'receiver', 'receiver']);
    expect(handoverProgress(checklist)).toEqual({ completed: 0, total: 4 });
    expect(checklist.items.every(item => !item.done && !item.checkedBy && !item.checkedAt)).toBe(true);
    expect(store.getWork(detail.work.id).handover).toBeUndefined();
  });

  it('완료 확인자·담당자·시각·메모를 재시작 뒤에도 보존하고 다른 업무와 분리한다', () => {
    const { root, store, detail } = fixture(), other = store.createWork({ title: '다른 업무', purpose: '', owner: '', cycle: '' });
    const result = saveHandoverItem(store, detail.work.id, input({ assignee: '인수자', done: true, checkedBy: '확인자', note: '권한 부여 후 직접 접속함' }));
    const saved = result.handover!.items.at(-1)!;
    expect(saved).toMatchObject({ done: true, checkedBy: '확인자', assignee: '인수자', note: '권한 부여 후 직접 접속함' });
    expect(Number.isFinite(Date.parse(saved.checkedAt!))).toBe(true);
    expect(handoverProgress(result.handover!)).toEqual({ completed: 1, total: 5 });
    store.close();stores.splice(stores.indexOf(store), 1);
    const reopened = new Store(root, protection);stores.push(reopened);
    expect(reopened.getWork(detail.work.id).handover).toEqual(result.handover);
    expect(reopened.getWork(other.work.id).handover).toBeUndefined();
  });

  it('담당자나 완료 확인자 없는 완료 처리와 잘못된 입력을 저장하지 않는다', () => {
    const { store, detail } = fixture(), before = store.getWork(detail.work.id);
    expect(() => saveHandoverItem(store, detail.work.id, input({ done: true, checkedBy: '확인자' }))).toThrow('담당자');
    expect(() => saveHandoverItem(store, detail.work.id, input({ done: true, assignee: '인수자' }))).toThrow('확인자');
    expect(() => saveHandoverItem(store, detail.work.id, input({ title: '  ' }))).toThrow('제목');
    expect(() => saveHandoverItem(store, detail.work.id, input({ role: 'arbitrary' as 'sender' }))).toThrow('형식');
    expect(() => saveHandoverItem(store, detail.work.id, input({ id: 'not-existing' }))).toThrow('찾을 수');
    expect(store.getWork(detail.work.id)).toEqual(before);
  });

  it('수정·완료 취소·삭제를 저장하며 삭제한 기본 항목은 다시 생성하지 않는다', () => {
    const { store, detail } = fixture(), initial = getHandoverChecklist(detail), first = initial.items[0];
    const checked = saveHandoverItem(store, detail.work.id, { ...first, assignee: '인계자', done: true, checkedBy: '인계 확인자' });
    const completed = checked.handover!.items[0];
    const edited = saveHandoverItem(store, detail.work.id, { ...completed, title: '추가 문서까지 검토', done: false });
    expect(edited.handover!.items[0]).toMatchObject({ title: '추가 문서까지 검토', done: false });
    expect(edited.handover!.items[0].checkedAt).toBeUndefined();
    expect(edited.handover!.items[0].checkedBy).toBeUndefined();
    const deleted = deleteHandoverItem(store, detail.work.id, first.id);
    expect(getHandoverChecklist(deleted).items).toHaveLength(3);
    expect(getHandoverChecklist(store.getWork(detail.work.id)).items.some(item => item.id === first.id)).toBe(false);
    for (const item of deleted.handover!.items) deleteHandoverItem(store, detail.work.id, item.id);
    expect(getHandoverChecklist(store.getWork(detail.work.id)).items).toEqual([]);
  });

  it('점검 상태만 바꿔도 문서·색인·매뉴얼 승인을 무효화하지 않는다', () => {
    const { store, detail } = fixture();
    detail.scenarios = [{ id: 'ef922062-635a-4985-94f2-6b5d94c76f92', title: '승인된 합성 매뉴얼', condition: '', content: '직접 확인한 본문', status: 'approved', approvedBy: '검토자', sourceRevision: detail.work.revision }];
    detail.indexStatus = { state: 'ready', message: '준비됨' };store.saveWork(detail, false);
    const saved = saveHandoverItem(store, detail.work.id, input());
    expect(saved.scenarios).toEqual(detail.scenarios);expect(saved.documents).toEqual(detail.documents);expect(saved.indexStatus).toEqual(detail.indexStatus);
    const deleted = deleteHandoverItem(store, detail.work.id, saved.handover!.items.at(-1)!.id);
    expect(deleted.scenarios[0].status).toBe('approved');expect(deleted.indexStatus).toEqual(detail.indexStatus);
  });

  it('알고 있는 비밀값을 입력과 기존 점검표에서 가리고 원문을 다시 노출하지 않는다', () => {
    const { store, detail } = fixture(), secret = 'synthetic-checklist-secret';
    store.putSecret(detail.work.id, 'synthetic-secret', secret);
    const result = saveHandoverItem(store, detail.work.id, input({ title: `${secret} 점검`, assignee: secret, done: true, checkedBy: secret, note: secret }));
    expect(JSON.stringify(result.handover)).not.toContain(secret);
    const otherSecret = 'synthetic-later-secret';
    const original = validateHandover({ items: [{ ...result.handover!.items.at(-1)!, title: otherSecret, note: otherSecret }] });
    const redacted = redactHandover(original, text => text.replaceAll(otherSecret, '[가림]'));
    expect(JSON.stringify(redacted)).not.toContain(otherSecret);expect(redacted.items[0].done).toBe(true);
  });

  it('이관 자료의 점검표를 재구성하며 손상된 완료 기록·중복 ID를 거부한다', () => {
    const { store, detail } = fixture();
    const result = saveHandoverItem(store, detail.work.id, input({ assignee: '인수자', done: true, checkedBy: '확인자' }));
    expect(validateHandover(JSON.parse(JSON.stringify(result.handover)))).toEqual(result.handover);
    const item = result.handover!.items.at(-1)!;
    expect(() => validateHandover({ items: [item, item] })).toThrow('형식');
    expect(() => validateHandover({ items: [{ ...item, checkedAt: 'not-a-date' }] })).toThrow('형식');
    expect(() => validateHandover({ items: [{ ...item, checkedBy: undefined }] })).toThrow('형식');
    expect(() => validateHandover({ items: [{ ...item, done: false }] })).toThrow('형식');
    expect(() => validateHandover({ items: null })).toThrow('형식');
    expect(validateHandover({ items: [{ ...item, arbitrary: 'discard' }], arbitrary: 'discard' }).items[0]).not.toHaveProperty('arbitrary');
  });

  it('저장 실패 시 기존 점검표와 완료 기록이 그대로 남는다', () => {
    const { store, detail } = fixture(), before = store.getWork(detail.work.id);
    store.db.exec("CREATE TRIGGER refuse_checklist BEFORE UPDATE ON works BEGIN SELECT RAISE(ABORT,'synthetic-checklist-failure'); END;");
    expect(() => saveHandoverItem(store, detail.work.id, input())).toThrow('synthetic-checklist-failure');
    expect(store.getWork(detail.work.id)).toEqual(before);
  });
});
