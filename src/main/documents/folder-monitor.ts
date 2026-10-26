import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { FolderChange, FolderMonitor } from '../../shared/folder-monitor';
import { isSupportedDocument } from '../../shared/document-formats';
import type { Store } from '../storage/store';
import { seal, unseal } from '../storage/vault';

interface Baseline { sha256: string; documentId: string; }
interface MonitorState {
  id: string;
  root: string;
  baseline: Record<string, Baseline>;
  current: Record<string, string>;
  checkedAt?: string;
  error?: string;
}

export interface PreparedFolderChange extends FolderChange {
  workId: string;
  monitorId: string;
  bytes?: Buffer;
  documentFingerprint?: string;
  snapshotFingerprint: string;
}

const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const cancelled = (signal?: AbortSignal) => { if (signal?.aborted) throw new Error('폴더 확인을 취소했습니다.'); };
const supportedName = (name: string) => isSupportedDocument(name) && !/[<>:"/\\|?*\x00-\x1f\x7f]/u.test(name) && !/[. ]$/u.test(name) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name);

/** Local-only snapshots. A scan never changes the business documents or their approval. */
export class FolderMonitorStore {
  constructor(private store: Store) {}

  private read(workId: string, id: string): MonitorState {
    this.store.getWork(workId);
    const row = this.store.db.prepare('SELECT cipher FROM folder_monitors WHERE work_id=? AND id=?').get(workId, id) as { cipher: Uint8Array } | undefined;
    if (!row) throw new Error('연결한 폴더를 찾을 수 없습니다.');
    return JSON.parse(unseal(row.cipher, this.store.key).toString()) as MonitorState;
  }

  private write(workId: string, state: MonitorState) {
    this.store.db.prepare('INSERT INTO folder_monitors(id,work_id,cipher) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET cipher=excluded.cipher WHERE work_id=excluded.work_id').run(state.id, workId, seal(Buffer.from(JSON.stringify(state)), this.store.key));
  }

  private changes(workId: string, state: MonitorState): FolderChange[] {
    const documents = this.store.getWork(workId).documents;
    const found: FolderChange[] = [];
    for (const relativePath of [...new Set([...Object.keys(state.current), ...Object.keys(state.baseline)])].sort()) {
      const prior = state.baseline[relativePath];
      const current = state.current[relativePath];
      const document = prior && documents.find(doc => doc.id === prior.documentId);
      const documentId = document ? document.id : undefined;
      if (current && documentId && current === prior.sha256) continue;
      if (!current && !documentId) continue;
      const kind = !current ? 'deleted' : documentId ? 'changed' : 'added';
      const id = hash(JSON.stringify([state.id, relativePath, kind, current ?? '', documentId ?? '', document ?? null]));
      found.push({ id, relativePath, name: path.basename(relativePath), kind, ...(documentId ? { documentId } : {}), ...(current ? { sha256: current } : {}) });
    }
    return found;
  }

  private public(workId: string, state: MonitorState): FolderMonitor {
    const clean = (value: string) => this.store.sanitize(workId, value);
    return { id: state.id, name: clean(path.basename(state.root)), checkedAt: state.checkedAt, changes: this.changes(workId, state).map(change => ({ ...change, name: clean(change.name), relativePath: clean(change.relativePath) })), ...(state.error ? { error: state.error } : {}) };
  }

  list(workId: string): FolderMonitor[] {
    this.store.getWork(workId);
    const rows = this.store.db.prepare('SELECT id FROM folder_monitors WHERE work_id=? ORDER BY rowid').all(workId) as { id: string }[];
    return rows.map(row => this.public(workId, this.read(workId, row.id)));
  }

  private async rootSafe(root: string) {
    const stat = await lstat(root);
    if (stat.isSymbolicLink() || !stat.isDirectory() || await realpath(root) !== root) throw new Error('연결한 폴더의 위치가 바뀌었습니다. 폴더를 다시 연결하세요.');
  }

  private async readFile(root: string, relativePath: string, signal?: AbortSignal): Promise<Buffer> {
    cancelled(signal);
    const parts = relativePath.split('/');
    if (!parts.length || parts.some(part => !part || part === '.' || part === '..' || /[\\\x00]/u.test(part)) || !supportedName(parts.at(-1)!)) throw new Error('문서 경로가 올바르지 않습니다.');
    await this.rootSafe(root);
    let candidate = root;
    for (const part of parts) {
      candidate = path.join(candidate, part);
      const stat = await lstat(candidate);
      if (stat.isSymbolicLink()) throw new Error('바로가기나 심볼릭 링크 문서는 확인하지 않습니다.');
    }
    const canonical = await realpath(candidate);
    const relative = path.relative(root, canonical);
    if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) throw new Error('연결한 폴더 밖의 문서는 확인하지 않습니다.');
    const handle = await open(candidate, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const before = await handle.stat();
      if (!before.isFile()) throw new Error('일반 문서 파일만 확인할 수 있습니다.');
      const bytes = await handle.readFile({ signal });
      const after = await handle.stat();
      await this.rootSafe(root);
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || await realpath(candidate) !== canonical || (await lstat(candidate)).isSymbolicLink()) throw new Error('확인 중 원본이 변경되었습니다. 다시 확인하세요.');
      cancelled(signal);
      return bytes;
    } finally { await handle.close(); }
  }

  private async snapshot(root: string, signal?: AbortSignal): Promise<Record<string, string>> {
    await this.rootSafe(root);
    const current: Record<string, string> = Object.create(null);
    const visit = async (folder: string, prefix: string) => {
      cancelled(signal);
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        cancelled(signal);
        if (entry.isSymbolicLink()) continue;
        const relative = prefix ? prefix + '/' + entry.name : entry.name;
        if (entry.isDirectory()) await visit(path.join(folder, entry.name), relative);
        else if (entry.isFile() && supportedName(entry.name)) current[relative] = hash(await this.readFile(root, relative, signal));
      }
    };
    await visit(root, '');
    return current;
  }

  async add(workId: string, folder: string, signal?: AbortSignal): Promise<FolderMonitor[]> {
    const detail = this.store.getWork(workId);
    if (typeof folder !== 'string' || !path.isAbsolute(folder) || (await lstat(folder)).isSymbolicLink()) throw new Error('일반 문서 폴더를 선택하세요.');
    const root = await realpath(folder);
    if (this.list(workId).some(item => this.read(workId, item.id).root === root)) throw new Error('이미 연결한 폴더입니다.');
    const current = await this.snapshot(root, signal);
    const baseline: Record<string, Baseline> = Object.create(null);
    const claimed = new Set<string>();
    for (const [relative, sha256] of Object.entries(current)) {
      const candidates = detail.documents.filter(doc => doc.name === path.basename(relative) && !claimed.has(doc.id) && (doc.parseInfo?.sourceSha256 ?? (() => { try { return hash(this.store.getAsset(workId, doc.id).bytes); } catch { return ''; } })()) === sha256);
      if (candidates.length === 1) { baseline[relative] = { sha256, documentId: candidates[0].id }; claimed.add(candidates[0].id); }
    }
    cancelled(signal);
    // The scan may await disk I/O; don't recreate a monitor after the work was deleted.
    this.store.getWork(workId);
    this.write(workId, { id: randomUUID(), root, baseline, current, checkedAt: new Date().toISOString() });
    return this.list(workId);
  }

  async scan(workId: string, signal?: AbortSignal): Promise<FolderMonitor[]> {
    for (const view of this.list(workId)) {
      const initial = this.read(workId, view.id);
      try {
        const current = await this.snapshot(initial.root, signal);
        cancelled(signal);
        const fresh = this.read(workId, view.id);
        fresh.current = current; fresh.checkedAt = new Date().toISOString(); delete fresh.error;
        this.write(workId, fresh);
      } catch (error) {
        cancelled(signal);
        if (!(this.store.db.prepare('SELECT id FROM folder_monitors WHERE work_id=? AND id=?').get(workId, view.id))) continue;
        const fresh = this.read(workId, view.id);
        fresh.error = error instanceof Error && error.message.startsWith('연결한 폴더의 위치가') ? error.message : '폴더를 읽지 못했습니다. 연결 위치와 읽기 권한을 확인한 뒤 다시 확인하세요.';
        this.write(workId, fresh);
      }
    }
    return this.list(workId);
  }

  remove(workId: string, id: string): FolderMonitor[] {
    this.read(workId, id);
    this.store.db.prepare('DELETE FROM folder_monitors WHERE work_id=? AND id=?').run(workId, id);
    return this.list(workId);
  }

  async prepareChange(workId: string, monitorId: string, changeId: string, signal?: AbortSignal): Promise<PreparedFolderChange> {
    const state = this.read(workId, monitorId);
    if (state.error) throw new Error('폴더를 다시 확인한 뒤 변경을 가져오세요.');
    const change = this.changes(workId, state).find(item => item.id === changeId);
    if (!change) throw new Error('폴더 변경 목록이 바뀌었습니다. 다시 확인하세요.');
    const doc = this.store.getWork(workId).documents.find(item => item.id === change.documentId);
    const documentFingerprint = doc ? hash(JSON.stringify(doc)) : undefined;
    const snapshotFingerprint = hash(JSON.stringify([state.baseline[change.relativePath] ?? null, state.current[change.relativePath] ?? null]));
    await this.rootSafe(state.root);
    if (change.kind === 'deleted') {
      try { await lstat(path.join(state.root, ...change.relativePath.split('/'))); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ...change, workId, monitorId, documentFingerprint, snapshotFingerprint };
        throw new Error('원본 삭제 여부를 확인하지 못했습니다. 폴더를 다시 확인하세요.');
      }
      throw new Error('원본이 다시 생겼습니다. 폴더를 다시 확인하세요.');
    }
    const bytes = await this.readFile(state.root, change.relativePath, signal);
    if (hash(bytes) !== change.sha256) throw new Error('목록 확인 후 원본이 다시 변경되었습니다. 폴더를 다시 확인하세요.');
    return { ...change, workId, monitorId, bytes, documentFingerprint, snapshotFingerprint };
  }

  /** Call inside the document commit transaction after parsing the prepared bytes. */
  markApplied(prepared: PreparedFolderChange, documentId?: string) {
    const state = this.read(prepared.workId, prepared.monitorId);
    // The document was changed by the caller; compare only the still-unmodified monitor snapshot.
    const snapshotFingerprint = hash(JSON.stringify([state.baseline[prepared.relativePath] ?? null, state.current[prepared.relativePath] ?? null]));
    if (snapshotFingerprint !== prepared.snapshotFingerprint) throw new Error('반영 중 폴더 변경 목록이 달라졌습니다. 다시 확인하세요.');
    if (prepared.kind === 'deleted') delete state.baseline[prepared.relativePath];
    else {
      if (!documentId || !prepared.sha256 || !prepared.bytes || hash(prepared.bytes) !== prepared.sha256 || !this.store.getWork(prepared.workId).documents.some(doc => doc.id === documentId)) throw new Error('반영한 문서의 원본을 확인하지 못했습니다.');
      state.baseline[prepared.relativePath] = { sha256: prepared.sha256, documentId };
    }
    this.write(prepared.workId, state);
  }
}
