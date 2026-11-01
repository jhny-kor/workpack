import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';
import { unzipSync, strFromU8 } from 'fflate';
import { Service, type Host } from '../src/main/service';
import { Store, DEFAULT_SETTINGS } from '../src/main/storage/store';
import { readWorkpack } from '../src/main/workpack/container';
import { configureDocumentModelRoot, configureDocumentWorker, parseDocument } from '../src/main/documents/parser';
import { unseal } from '../src/main/storage/vault';
import type { ExportWorkspace } from '../src/shared/export-documents';
import type { WorkDetail } from '../src/shared/contracts';

// Document generation/parse, package encryption, fresh database import and draft
// persistence are real. Search vectors are deterministic; no model or API is used.
vi.mock('../src/main/embedding/local', () => ({
  embedLocal: vi.fn(async (texts: string[]) => ({ vectors: texts.map(() => [1, 0.5]), fingerprint: 'continuity-transfer-synthetic', model: 'Xenova/multilingual-e5-small', dimensions: 2 })),
  getLocalModelStatus: () => ({ ready: true, detail: '합성 임베딩 시험 대역' }),
}));
const password = 'synthetic-continuity-package-password';
const secret = 'SYNTHETIC_WORK_VAULT_SECRET';
const roots: string[] = [], stores: Store[] = [], services: Service[] = [];
const protection = { encrypt: (value: string) => Buffer.from(value), decrypt: (value: Uint8Array) => Buffer.from(value).toString() };
let runtime: string;
beforeAll(async () => {
  runtime = mkdtempSync(resolve('.document-tests-continuity-transfer-'));
  const worker = join(runtime, 'document-worker.cjs');
  await build({ entryPoints: ['src/main/documents/worker.ts'], outfile: worker, bundle: true, platform: 'node', format: 'cjs', external: ['kordoc'], define: { 'import.meta.url': '__workpackModuleUrl' }, banner: { js: 'const __workpackModuleUrl = require("node:url").pathToFileURL(__filename).href;' } });
  configureDocumentWorker(worker); configureDocumentModelRoot(join(runtime, 'no-models'));
});
afterAll(() => rmSync(runtime, { recursive: true, force: true }));
afterEach(() => { for (const service of services.splice(0)) service.dispose(); for (const store of stores.splice(0)) store.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });
function fixture(source = '') {
  const root = mkdtempSync(join(tmpdir(), 'workpack-continuity-transfer-')); roots.push(root);
  const store = new Store(root, protection); stores.push(store);
  const file = join(root, '인계묶음.workpack');
  const host: Host = { platform: 'test', chooseDocuments: async () => [], choosePackage: async () => source || file, saveFile: async () => file, openPlaintext: async () => {} };
  const service = new Service(store, host); services.push(service);
  return { root, store, host, service, file };
}
type Fixture = ReturnType<typeof fixture>;
async function prepare(f: Fixture) {
  let detail = await f.service.loadContinuitySample(); const id = detail.work.id;
  detail = await f.service.saveCredential(id, { system: '가상 업무 시스템', username: 'synthetic-user', note: '별도 권한 발급 필요', secret });
  const credential = detail.credentials[0], attachment = join(f.root, 'synthetic-cert.pfx'); writeFileSync(attachment, 'SYNTHETIC_CERTIFICATE_BYTES'); f.host.chooseCredentialFiles = async () => [attachment];
  detail = await f.service.attachCredentialFiles(id, credential.id);
  f.store.putAsset(id, 'redactions-' + detail.documents[0].id, 'redactions.json', Buffer.from(JSON.stringify([secret])));
  f.store.saveSettings({ ...DEFAULT_SETTINGS, apiKey: 'SYNTHETIC_PERSONAL_API_KEY' });
  const issue = detail.continuity!.items.find(item => item.kind === 'issue')!;
  detail = await f.service.saveContinuityItem(id, { ...issue, content: issue.content + '\n수기로 확인한 문의 경로를 보존합니다.', actor: '합성 검토 담당자', reason: '담당자 문의 경로 직접 보완', reviewStatus: 'reviewed' });
  const options = { sourceIds: detail.documents.map(document => document.id), useAi: false };
  const report = await f.service.generateHandoverDraft(id, options), folders = await f.service.generateFolderPlan(id, options);
  const savedReport = await f.service.saveHandoverDraft(id, { ...report, markdown: report.markdown + '\n\n합성 수기 인계 메모: 마감 전 담당자와 대조합니다.' });
  const savedFolders = await f.service.saveFolderPlan(id, { ...folders, rootName: '합성_인계자료', entries: folders.entries.map(entry => ({ ...entry, folder: '01_검토한_업무자료' })) });
  return { id, detail: f.store.getWork(id), credential, report: savedReport, folders: savedFolders };
}
function knowledge(files: Record<string, Uint8Array>) { return JSON.parse(Buffer.from(files['knowledge.json']).toString()) as { detail: WorkDetail; exportWorkspace?: ExportWorkspace }; }
function vault(files: Record<string, Uint8Array>) {
  const key = createHash('sha256').update(JSON.parse(Buffer.from(files['credentials/key.json']).toString()).key).digest();
  try { return JSON.parse(unseal(files['credentials/vault.enc'], key).toString()) as { id: string; secret: string }[]; } finally { key.fill(0); }
}

describe('인계 묶음과 통합 인계 상태의 실제 왕복', () => {
  it('검증한 HWPX·문서 분류·수기 항목·초안·폴더안을 담고 금고·인증서·마스킹 목록은 제외한다', async () => {
    const f = fixture(), saved = await prepare(f);
    const result = await f.service.exportHandoverPackage(saved.id, password); expect(result?.path).toBe(f.file);
    expect(readFileSync(f.file).includes(Buffer.from('수기로 확인한'))).toBe(false);
    const files = await readWorkpack(f.file, password), payload = knowledge(files), report = files['handover/report.hwpx'];
    const hwpx = unzipSync(report); expect(strFromU8(hwpx['mimetype'])).toBe('application/hwp+zip');
    const parsed = await parseDocument(report, '인계문서.hwpx'); expect(parsed.markdown).toContain('합성 수기 인계 메모'); expect(parsed.markdown).toContain('운영일 미정');
    expect(payload.detail.credentials).toEqual([]); expect(vault(files)).toEqual([]);
    expect(JSON.parse(Buffer.from(files['manifest.json']).toString()).containsCredentials).toBe(false);
    expect(Object.keys(files).some(name => /^sources\/(?:credential|redactions)-/u.test(name))).toBe(false);
    expect(Object.values(files).some(bytes => Buffer.from(bytes).includes(Buffer.from(secret)))).toBe(false);
    expect(payload.detail.continuity!.items.filter(item => item.kind === 'issue' && item.resolution === 'open')).toHaveLength(2);
    expect(payload.detail.continuity!.reviews).toEqual(saved.detail.continuity!.reviews);
    expect(payload.detail.documents.map(document => [document.category, document.versionLabel])).toEqual(saved.detail.documents.map(document => [document.category, document.versionLabel]));
    expect(payload.exportWorkspace?.report?.markdown).toBe(saved.report.markdown); expect(payload.exportWorkspace?.folders).toEqual(saved.folders);
    expect(payload.detail.continuity!.receipts.map(record => record.kind)).toEqual(['exported']);
    expect(f.store.getWork(saved.id).credentials).toEqual(saved.detail.credentials); expect(f.store.reveal(saved.id, saved.credential.id)).toBe(secret);
    expect(f.store.getWork(saved.id).continuity!.receipts.map(record => record.kind)).toEqual(['exported']);
    expect(result!.warnings.join(' ')).toContain('인수 완료를 뜻하지');
  });

  it('별도 새 PC 데이터베이스로 가져와도 미결 2건·수기 수정·불변 이력·문서·편집안을 보존한다', async () => {
    const f = fixture(), saved = await prepare(f); await f.service.exportHandoverPackage(saved.id, password);
    const receiver = fixture(f.file), imported = (await receiver.service.importWork(password))!;
    expect(imported.work.id).not.toBe(saved.id); expect(receiver.store.listWorks()).toHaveLength(1); expect(f.store.listWorks()).toHaveLength(1);
    expect(imported.work.lineageId).toBe(saved.detail.work.lineageId); expect(imported.credentials).toEqual([]); expect(receiver.store.secrets(imported.work.id)).toEqual([]);
    expect(imported.continuity!.items).toEqual(saved.detail.continuity!.items); expect(imported.continuity!.schedules).toEqual(saved.detail.continuity!.schedules); expect(imported.continuity!.reviews).toEqual(saved.detail.continuity!.reviews);
    expect(imported.continuity!.items.filter(item => item.kind === 'issue' && item.resolution === 'open')).toHaveLength(2);
    expect(imported.continuity!.receipts.map(receipt => receipt.kind)).toEqual(['exported']);
    for (const document of saved.detail.documents) { expect(imported.documents.find(doc => doc.id === document.id)).toMatchObject({ category: document.category, versionLabel: document.versionLabel }); expect(receiver.store.getAsset(imported.work.id, document.id).bytes).toEqual(f.store.getAsset(saved.id, document.id).bytes); }
    const workspace = await receiver.service.getExportWorkspace(imported.work.id); expect(workspace.report?.markdown).toBe(saved.report.markdown); expect(workspace.folders?.rootName).toBe(saved.folders.rootName); expect(workspace.folders?.entries).toEqual(saved.folders.entries);
    expect(receiver.store.listAssets(imported.work.id).some(asset => /^(?:credential|redactions)-/u.test(asset.id))).toBe(false);
  });

  it('기존 전체 업무 내보내기는 금고·인증서 첨부를 유지한다', async () => {
    const f = fixture(), saved = await prepare(f); await f.service.exportWork(saved.id, password);
    const files = await readWorkpack(f.file, password); expect(files['handover/report.hwpx']).toBeUndefined(); expect(knowledge(files).detail.credentials).toEqual(saved.detail.credentials); expect(vault(files)).toEqual([{ id: saved.credential.id, secret }]);
    const attachment = saved.detail.credentials[0].attachments![0]; expect(Buffer.from(files[`sources/credential-${attachment.id}/${attachment.name}`]).toString()).toBe('SYNTHETIC_CERTIFICATE_BYTES');
    const receiver = fixture(f.file), imported = (await receiver.service.importWork(password))!; expect(await receiver.service.revealCredential(imported.work.id, saved.credential.id)).toBe(secret); expect(imported.continuity!.receipts).toEqual([]);
  });

  it('자료 분류·버전 변경은 연결 항목과 일정을 재검토로 돌리고 해결·수행·원래 전후 이력은 보존한다', async () => {
    const f = fixture(), sample = await f.service.loadContinuitySample(), id = sample.work.id, issue = sample.continuity!.items.find(item => item.kind === 'issue')!;
    let detail = await f.service.saveContinuityItem(id, { ...issue, reviewStatus: 'reviewed', resolution: 'resolved', actor: '합성 담당자', reason: '회신 대조 후 해결 기록' });
    const schedule = detail.continuity!.schedules.find(item => item.itemId === issue.id)!;
    detail = await f.service.saveSchedule(id, { ...schedule, reviewStatus: 'reviewed', done: true, completedBy: '합성 수행자', actor: '합성 확인자', reason: '실제 문의 완료 확인' });
    const before = structuredClone(detail.continuity!.reviews), complete = detail.continuity!.schedules.find(item => item.id === schedule.id)!;
    detail = await f.service.saveDocumentClassification(id, issue.evidence[0].documentId, 'official', '합성 검토본 v2');
    expect(detail.continuity!.items.find(item => item.id === issue.id)).toMatchObject({ reviewStatus: 'needs-review', resolution: 'resolved' });
    expect(detail.continuity!.schedules.find(item => item.id === schedule.id)).toMatchObject({ reviewStatus: 'needs-review', done: true, completedBy: '합성 수행자', completedAt: complete.completedAt });
    expect(detail.continuity!.reviews).toEqual(before); expect(JSON.parse(before.at(-1)!.after).reviewStatus).toBe('reviewed');
    const noChange = await f.service.saveDocumentClassification(id, issue.evidence[0].documentId, 'official', '합성 검토본 v2'); expect(noChange.continuity!.reviews).toEqual(before);
  });

  it('파일 저장창에서 취소한 묶음은 최종 파일·내보냄·전달·인수 기록을 남기지 않는다', async () => {
    const f = fixture(), sample = await f.service.loadContinuitySample(), before = structuredClone(sample.continuity);
    f.host.saveFile = async () => { await f.service.cancelOperation(sample.work.id); return f.file; };
    await expect(f.service.exportHandoverPackage(sample.work.id, password)).rejects.toThrow('취소');
    expect(existsSync(f.file)).toBe(false); expect(readdirSync(f.root).some(name => /partial|part-/u.test(name))).toBe(false); expect(f.store.getWork(sample.work.id).continuity).toEqual(before);
    expect((await f.service.getOperation(sample.work.id)).status).toBe('cancelled');
  });

  it('저장창을 연 사이 원문이 바뀌면 이전 묶음을 저장하거나 내보냄을 기록하지 않는다', async () => {
    const f = fixture(), sample = await f.service.loadContinuitySample();
    f.host.saveFile = async () => { const current = f.store.getWork(sample.work.id); current.documents[0].markdown += '\n새로 확인된 업무 범위'; f.store.saveWork(current, false); return f.file; };
    await expect(f.service.exportHandoverPackage(sample.work.id, password)).rejects.toThrow('변경'); expect(existsSync(f.file)).toBe(false); expect(f.store.getWork(sample.work.id).continuity!.receipts).toEqual([]);
  });

  it('사용자 호출로 내보냄 기록을 위조하거나 문서·미결 확인 없이 인수를 완료할 수 없다', async () => {
    const f = fixture(), sample = await f.service.loadContinuitySample(), input = { actor: '합성 후임', notes: '', readDocuments: false, accessStatus: 'pending' as const, acknowledgedIssueIds: [] };
    await expect(f.service.saveReceipt(sample.work.id, { ...input, kind: 'exported' })).rejects.toThrow('실제 묶음');
    await expect(f.service.saveReceipt(sample.work.id, { ...input, kind: 'received' })).rejects.toThrow('문서를 열어');
    await expect(f.service.saveReceipt(sample.work.id, { ...input, kind: 'received', readDocuments: true })).rejects.toThrow('모든 미결'); expect(f.store.getWork(sample.work.id).continuity!.receipts).toEqual([]);
  });
});
