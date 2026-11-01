import type { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { decodeVector, encodeVector, type StoredVector } from './vectors';

export const SCHEMA_VERSION = 9;
const BASE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS works(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS chunks(id TEXT PRIMARY KEY,work_id TEXT NOT NULL REFERENCES works(id),document_id TEXT NOT NULL,text TEXT NOT NULL,location TEXT NOT NULL,vector TEXT);
  CREATE VIRTUAL TABLE IF NOT EXISTS chunk_search USING fts5(id UNINDEXED,work_id UNINDEXED,text);
  CREATE TABLE IF NOT EXISTS assets(id TEXT NOT NULL,work_id TEXT NOT NULL REFERENCES works(id),name TEXT NOT NULL,cipher BLOB NOT NULL,PRIMARY KEY(work_id,id));
  CREATE TABLE IF NOT EXISTS secrets(id TEXT NOT NULL,work_id TEXT NOT NULL REFERENCES works(id),cipher BLOB NOT NULL,PRIMARY KEY(work_id,id));
  CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1),payload TEXT NOT NULL,api_key BLOB);`;

export function migrateDatabase(db: DatabaseSync, root: string): { version: number; backup?: string } {
  db.function('workpack_normalize', { deterministic: true }, value => String(value).normalize('NFKC').toLocaleLowerCase());
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (version > SCHEMA_VERSION) throw new Error(`이 자료는 더 새로운 WorkPack DB 버전(${version})입니다. 앱을 업데이트하세요. 기존 자료는 변경하지 않았습니다.`);
  if (version === SCHEMA_VERSION) return { version };
  const populated = !!db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get();
  let backup: string | undefined;
  if (populated) {
    const folder = path.join(root, 'backups');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    backup = path.join(folder, `knowledge-v${version}-${Date.now()}-${randomUUID()}.sqlite`);
    // 파일 복사와 달리 WAL에 남은 변경까지 포함한 일관된 SQLite 스냅샷입니다.
    db.prepare('VACUUM INTO ?').run(backup);
    chmodSync(backup, 0o600);
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    if (version < 1) db.exec(BASE_SCHEMA);
    if (version < 2) {
      db.exec(`CREATE TABLE chunks_next(id TEXT PRIMARY KEY,work_id TEXT NOT NULL REFERENCES works(id),document_id TEXT NOT NULL,text TEXT NOT NULL,location TEXT NOT NULL,vector BLOB,provenance TEXT);`);
      const write = db.prepare('INSERT INTO chunks_next VALUES(?,?,?,?,?,?,NULL)');
      for (const raw of db.prepare('SELECT id,work_id,document_id,text,location,vector FROM chunks').iterate()) {
        const row = raw as { id: string; work_id: string; document_id: string; text: string; location: string; vector: StoredVector };
        write.run(row.id, row.work_id, row.document_id, row.text, row.location, encodeVector(decodeVector(row.vector)));
      }
      db.exec(`DROP TABLE chunks; ALTER TABLE chunks_next RENAME TO chunks;
        CREATE INDEX chunks_work_document ON chunks(work_id,document_id);
        DELETE FROM chunk_search;
        INSERT INTO chunk_search(id,work_id,text) SELECT id,work_id,text FROM chunks;
        PRAGMA user_version=2;`);
    }
    if (version < 3) {
      db.exec(`DROP TRIGGER IF EXISTS chunks_substring_insert;
        DROP TRIGGER IF EXISTS chunks_substring_delete;
        DROP TRIGGER IF EXISTS chunks_substring_update;
        DROP TABLE IF EXISTS chunk_substrings;
        CREATE VIRTUAL TABLE chunk_terms USING fts5(text,content='');
        CREATE VIRTUAL TABLE chunk_substrings USING fts5(text,content='',tokenize='trigram');
        INSERT INTO chunk_terms(rowid,text) SELECT rowid,workpack_normalize(text) FROM chunks;
        INSERT INTO chunk_substrings(rowid,text) SELECT rowid,workpack_normalize(text) FROM chunks;
        CREATE TRIGGER chunks_substring_insert AFTER INSERT ON chunks BEGIN
          INSERT INTO chunk_terms(rowid,text) VALUES(new.rowid,workpack_normalize(new.text));
          INSERT INTO chunk_substrings(rowid,text) VALUES(new.rowid,workpack_normalize(new.text));
        END;
        CREATE TRIGGER chunks_substring_delete AFTER DELETE ON chunks BEGIN
          INSERT INTO chunk_terms(chunk_terms,rowid,text) VALUES('delete',old.rowid,workpack_normalize(old.text));
          INSERT INTO chunk_substrings(chunk_substrings,rowid,text) VALUES('delete',old.rowid,workpack_normalize(old.text));
        END;
        CREATE TRIGGER chunks_substring_update AFTER UPDATE OF text ON chunks BEGIN
          INSERT INTO chunk_terms(chunk_terms,rowid,text) VALUES('delete',old.rowid,workpack_normalize(old.text));
          INSERT INTO chunk_substrings(chunk_substrings,rowid,text) VALUES('delete',old.rowid,workpack_normalize(old.text));
          INSERT INTO chunk_terms(rowid,text) VALUES(new.rowid,workpack_normalize(new.text));
          INSERT INTO chunk_substrings(rowid,text) VALUES(new.rowid,workpack_normalize(new.text));
        END;
        PRAGMA user_version=3;`);
    }
    if (version < 4) db.exec(`CREATE TABLE question_history(id TEXT NOT NULL,work_id TEXT NOT NULL REFERENCES works(id),cipher BLOB NOT NULL,PRIMARY KEY(work_id,id)); CREATE INDEX question_history_work ON question_history(work_id); PRAGMA user_version=4;`);
    // 제공사별 암호화 키 목록을 이전 앱이 단일 API 키로 해석하지 못하도록 버전을 올립니다.
    if (version < 5) db.exec('PRAGMA user_version=5;');
    if (version < 6) db.exec('CREATE TABLE IF NOT EXISTS folder_monitors(id TEXT PRIMARY KEY,work_id TEXT NOT NULL REFERENCES works(id),cipher BLOB NOT NULL); CREATE INDEX IF NOT EXISTS folder_monitors_work ON folder_monitors(work_id); PRAGMA user_version=6;');
    if (version < 7) db.exec("CREATE TABLE IF NOT EXISTS export_drafts(work_id TEXT NOT NULL REFERENCES works(id),kind TEXT NOT NULL CHECK(kind IN ('report','folders')),cipher BLOB NOT NULL,PRIMARY KEY(work_id,kind)); PRAGMA user_version=7;");
    if(version<8)db.exec('PRAGMA user_version=8;');
    if(version<9)db.exec('PRAGMA user_version=9;');
    db.exec('COMMIT');
    return { version: SCHEMA_VERSION, ...(backup ? { backup } : {}) };
  } catch (error) {
    db.exec('ROLLBACK');
    throw new Error(`DB 업데이트에 실패하여 기존 버전으로 되돌렸습니다.${backup ? ` 백업: ${backup}` : ''}`, { cause: error });
  }
}
