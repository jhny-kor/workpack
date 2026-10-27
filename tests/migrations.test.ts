import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/main/storage/store';
import { SCHEMA_VERSION } from '../src/main/storage/migrations';
import { decodeVector, encodeVector } from '../src/main/storage/vectors';
import type { WorkDetail } from '../src/shared/contracts';

const roots: string[] = [], stores: Store[] = [];
const protection = { encrypt: (value: string) => Buffer.from(value), decrypt: (value: Uint8Array) => Buffer.from(value).toString() };
function root() { const value = mkdtempSync(join(tmpdir(), 'workpack-migration-'));roots.push(value);return value; }
function open(value: string) { const store = new Store(value, protection);stores.push(store);return store; }
const detail: WorkDetail = { work: { id: 'work', title: '업무', purpose: '', owner: '', cycle: '', revision: 1, updatedAt: '' }, steps: [], documents: [], confirmations: [], scenarios: [], credentials: [] };
function legacy(value: string, vector = '[0.1234567890123456,1]') {
  const db = new DatabaseSync(join(value, 'knowledge.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE works(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE chunks(id TEXT PRIMARY KEY,work_id TEXT NOT NULL REFERENCES works(id),document_id TEXT NOT NULL,text TEXT NOT NULL,location TEXT NOT NULL,vector TEXT);
    CREATE VIRTUAL TABLE chunk_search USING fts5(id UNINDEXED,work_id UNINDEXED,text);
    CREATE TABLE assets(id TEXT NOT NULL,work_id TEXT NOT NULL REFERENCES works(id),name TEXT NOT NULL,cipher BLOB NOT NULL,PRIMARY KEY(work_id,id));
    CREATE TABLE secrets(id TEXT NOT NULL,work_id TEXT NOT NULL REFERENCES works(id),cipher BLOB NOT NULL,PRIMARY KEY(work_id,id));
    CREATE TABLE settings(id INTEGER PRIMARY KEY CHECK(id=1),payload TEXT NOT NULL,api_key BLOB);
    PRAGMA user_version=1;`);
  db.prepare('INSERT INTO works VALUES(?,?)').run('work', JSON.stringify(detail));
  db.prepare('INSERT INTO chunks VALUES(?,?,?,?,?,?)').run('chunk', 'work', 'doc', '월말정산보고서를 확인한다', '2쪽', vector);
  db.prepare('INSERT INTO assets VALUES(?,?,?,?)').run('asset', 'work', '원본', Buffer.from('synthetic-cipher'));
  return db;
}
afterEach(() => { for (const store of stores.splice(0)) store.close();for (const value of roots.splice(0)) rmSync(value, { recursive: true, force: true }); });

describe('버전별 DB 업데이트와 복구', () => {
  it('v6 업무와 질문을 보존하고 로컬 출력 초안 저장소로 백업 이행한다',()=>{
    const value=root(),initial=open(value),work=initial.createWork({title:'기존 업무',purpose:'인계',owner:'담당자',cycle:'매월'});
    initial.putQuestion(work.work.id,{id:'legacy-question',question:'기존 질문',createdAt:new Date().toISOString(),answer:{text:'기존 답변',citations:[],gaps:[],mode:'keyword'}});
    initial.db.exec('DROP TABLE export_drafts; PRAGMA user_version=6;');initial.close();stores.splice(stores.indexOf(initial),1);
    const updated=open(value);expect(updated.getWork(work.work.id)).toEqual(work);expect(updated.listQuestions(work.work.id)).toHaveLength(1);expect(updated.db.prepare('SELECT count(*) AS n FROM export_drafts').get()).toMatchObject({n:0});expect(readdirSync(join(value,'backups')).some(file=>file.startsWith('knowledge-v6-'))).toBe(true);
  });

  it('v5 자료를 백업하고 업무·질문·비밀값을 유지한 채 로컬 폴더 저장소를 추가한다',()=>{
    const value=root(),initial=open(value),work=initial.createWork({title:'기존 업무',purpose:'인계',owner:'담당자',cycle:'매월'});
    initial.putSecret(work.work.id,'test-secret','합성 비밀값');const record={id:'record',question:'기존 질문',createdAt:new Date().toISOString(),answer:{text:'기존 답변',citations:[],gaps:[],mode:'keyword' as const}};initial.putQuestion(work.work.id,record);
    initial.db.exec('DROP TABLE folder_monitors; PRAGMA user_version=5;');initial.close();stores.splice(stores.indexOf(initial),1);
    const updated=open(value);expect(updated.getWork(work.work.id)).toEqual(work);expect(updated.listQuestions(work.work.id)).toEqual([record]);expect(updated.reveal(work.work.id,'test-secret')).toBe('합성 비밀값');expect(updated.db.prepare('SELECT count(*) AS n FROM folder_monitors').get()).toMatchObject({n:0});expect(readdirSync(join(value,'backups')).some(file=>file.startsWith('knowledge-v5-'))).toBe(true);
  });
  it('신규 저장소는 현재 스키마이며 벡터와 청크 위치 구조를 손실 없이 보관한다', () => {
    const store = open(root()), work = store.createWork({ title: '업무', purpose: '', owner: '', cycle: '' });
    const chunk = { id: 'chunk', documentId: 'doc', text: '정산', location: '2쪽', vector: [0.1234567890123456, 1], provenance: { blockRange: [1, 3] as [number, number], breadcrumb: ['정산'], page: 2, pageMode: 'layout' as const, charRange: [0, 2] as [number, number] } };
    store.replaceChunks(work.work.id, 'doc', [chunk]);
    expect(store.db.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: SCHEMA_VERSION });
    expect(store.db.prepare('SELECT typeof(vector) AS kind FROM chunks').get()).toMatchObject({ kind: 'blob' });
    expect(store.chunks(work.work.id)).toEqual([chunk]);expect(store.chunkTexts(work.work.id)[0]).toEqual({ ...chunk, vector: undefined });
    expect(existsSync(join(store.root, 'backups'))).toBe(false);
  });
  it('v1 WAL 변경까지 먼저 백업하고 JSON 벡터를 BLOB으로 이행하며 FTS를 재구성한다', () => {
    const value = root(), old = legacy(value);
    try {
      const store = open(value), backups = readdirSync(join(value, 'backups'));
      expect(backups).toHaveLength(1);expect(store.chunks('work')[0].vector).toEqual([0.1234567890123456, 1]);
      expect(store.db.prepare('SELECT typeof(vector) AS kind FROM chunks').get()).toMatchObject({ kind: 'blob' });
      expect(store.db.prepare("SELECT id FROM chunk_search WHERE chunk_search MATCH '월말정산보고서*'").get()).toMatchObject({ id: 'chunk' });
      expect(store.db.prepare("SELECT rowid FROM chunk_substrings WHERE chunk_substrings MATCH '정산보고'").get()).toBeTruthy();
      const backup = new DatabaseSync(join(value, 'backups', backups[0]), { readOnly: true });
      try {
        expect(backup.prepare('PRAGMA integrity_check').get()).toMatchObject({ integrity_check: 'ok' });
        expect(backup.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 1 });
        expect(backup.prepare('SELECT typeof(vector) AS kind,vector FROM chunks').get()).toMatchObject({ kind: 'text', vector: '[0.1234567890123456,1]' });
        expect(Buffer.from((backup.prepare('SELECT cipher FROM assets').get() as { cipher: Uint8Array }).cipher).toString()).toBe('synthetic-cipher');
      } finally { backup.close(); }
    } finally { old.close(); }
  });
  it('최신 버전을 다시 열어도 이행이나 추가 백업을 반복하지 않는다', () => {
    const value = root(), old = legacy(value);old.close();
    const first = open(value);first.close();stores.splice(stores.indexOf(first), 1);
    const before = readdirSync(join(value, 'backups'));open(value);
    expect(readdirSync(join(value, 'backups'))).toEqual(before);
  });
  it('미래 스키마는 파일을 변경하거나 버전을 낮추지 않고 거부한다', () => {
    const value = root(), db = new DatabaseSync(join(value, 'knowledge.sqlite'));
    db.exec('CREATE TABLE future(value TEXT); INSERT INTO future VALUES(\'보존\'); PRAGMA user_version=99;');db.close();
    const before = readFileSync(join(value, 'knowledge.sqlite'));
    expect(() => open(value)).toThrow('새로운 WorkPack DB 버전');
    expect(readFileSync(join(value, 'knowledge.sqlite'))).toEqual(before);expect(existsSync(join(value, 'backups'))).toBe(false);
  });
  it('변환 실패 시 원래 버전·테이블·데이터를 원자적으로 복구하며 백업을 남긴다', () => {
    const value = root(), old = legacy(value, '[1,"손상"]');old.close();
    expect(() => open(value)).toThrow('기존 버전으로 되돌렸습니다');
    const db = new DatabaseSync(join(value, 'knowledge.sqlite'), { readOnly: true });
    try {
      expect(db.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 1 });
      expect(db.prepare('SELECT vector FROM chunks').get()).toMatchObject({ vector: '[1,"손상"]' });
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name='chunks_next'").get()).toBeUndefined();
      expect(readdirSync(join(value, 'backups'))).toHaveLength(1);
    } finally { db.close(); }
  });
  it('버전 표시가 없던 기존 자료도 보존 후 이행한다', () => {
    const value = root(), old = legacy(value);old.exec('PRAGMA user_version=0');old.close();
    expect(open(value).chunks('work')[0].text).toContain('월말정산');expect(readdirSync(join(value, 'backups'))[0]).toContain('knowledge-v0-');
  });
  it('v2 원문 trigram 색인은 백업 후 NFKC 색인으로 이행한다', () => {
    const value = root(), old = legacy(value);old.exec('ALTER TABLE chunks ADD COLUMN provenance TEXT; PRAGMA user_version=2;');old.prepare('UPDATE chunks SET text=?,vector=?').run('ＡＢＣ ' + '월말정산보고서'.normalize('NFD'), encodeVector([1, 0]));
    old.exec("CREATE VIRTUAL TABLE chunk_substrings USING fts5(text,content='chunks',content_rowid='rowid',tokenize='trigram'); INSERT INTO chunk_substrings(chunk_substrings) VALUES('rebuild');");old.close();
    const store = open(value);expect(store.db.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: SCHEMA_VERSION });
    expect(store.db.prepare("SELECT rowid FROM chunk_terms WHERE chunk_terms MATCH 'abc'").get()).toBeTruthy();expect(store.db.prepare("SELECT rowid FROM chunk_substrings WHERE chunk_substrings MATCH '정산보고'").get()).toBeTruthy();
    expect(store.chunks('work')[0].text).toContain('ＡＢＣ');expect(readdirSync(join(value, 'backups'))[0]).toContain('knowledge-v2-');
  });
  it('벡터 저장 경계에서 잘못된 형식은 명확히 거부하고 예전 JSON 읽기는 유지한다', () => {
    expect(decodeVector('[0.25,1]')).toEqual([0.25, 1]);expect(decodeVector(encodeVector([1e100, 1e-100]))).toEqual([1e100, 1e-100]);
    expect(() => encodeVector([0, 0])).toThrow('형식');expect(() => encodeVector([Infinity])).toThrow('형식');expect(() => decodeVector(Buffer.from('bad'))).toThrow('저장 형식');
  });
  it('v3 업무는 먼저 백업하고 빈 암호화 질문 저장소로 이행하며 기존 업무 revision을 유지한다',()=>{
    const value=root(),initial=open(value),work=initial.createWork({title:'기존 업무',purpose:'보존',owner:'담당자',cycle:'매월'});initial.close();stores.splice(stores.indexOf(initial),1);
    const old=new DatabaseSync(join(value,'knowledge.sqlite'));old.exec('DROP TABLE question_history; PRAGMA user_version=3;');old.close();const updated=open(value);
    expect(updated.getWork(work.work.id)).toEqual(work);expect(updated.listQuestions(work.work.id)).toEqual([]);expect(updated.db.prepare('PRAGMA user_version').get()).toMatchObject({user_version:SCHEMA_VERSION});expect(readdirSync(join(value,'backups'))[0]).toContain('knowledge-v3-');
  });
});
