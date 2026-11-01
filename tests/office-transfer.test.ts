import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';
import { Service, type Host } from '../src/main/service';
import { Store } from '../src/main/storage/store';
import { PackageComparisons } from '../src/main/workpack/comparison';
import { sourceFingerprint } from '../src/main/questions';
import { readWorkpack, writeWorkpack } from '../src/main/workpack/container';
import { configureDocumentModelRoot, configureDocumentWorker, parseDocument } from '../src/main/documents/parser';
import type { ExportWorkspace } from '../src/shared/export-documents';
import type { WorkDetail } from '../src/shared/contracts';
import type { OfficeInput } from '../src/shared/office-handover';

vi.mock('../src/main/embedding/local', () => ({ embedLocal: vi.fn(async (texts: string[]) => ({ vectors: texts.map(() => [1, .5]), fingerprint: 'office-transfer-synthetic', model: 'Xenova/multilingual-e5-small', dimensions: 2 })), getLocalModelStatus: () => ({ ready: true, detail: '합성 검색 모델 시험 대역' }) }));
const roots: string[] = [], stores: Store[] = [], services: Service[] = [];
const password = 'synthetic-office-transfer-password';
const protection = { encrypt: (value: string) => Buffer.from(value), decrypt: (value: Uint8Array) => Buffer.from(value).toString() };
let runtime: string;
beforeAll(async () => {
  runtime = mkdtempSync(resolve('.document-tests-office-transfer-'));
  const worker = join(runtime, 'document-worker.cjs');
  await build({ entryPoints: ['src/main/documents/worker.ts'], outfile: worker, bundle: true, platform: 'node', format: 'cjs', external: ['kordoc'], define: { 'import.meta.url': '__workpackModuleUrl' }, banner: { js: 'const __workpackModuleUrl = require("node:url").pathToFileURL(__filename).href;' } });
  configureDocumentWorker(worker); configureDocumentModelRoot(join(runtime, 'no-models'));
});
afterAll(() => rmSync(runtime, { recursive: true, force: true }));
afterEach(() => { for (const service of services.splice(0)) service.dispose(); for (const store of stores.splice(0)) store.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); });
function fixture(source = '') {
  const root = mkdtempSync(join(tmpdir(), 'workpack-office-transfer-')); roots.push(root);
  const store = new Store(root, protection); stores.push(store); const file = join(root, '사무인계묶음.workpack');
  const host: Host = { platform: 'test', chooseDocuments: async () => [], choosePackage: async () => source || file, saveFile: async () => file, openPlaintext: async () => {} };
  const service = new Service(store, host); services.push(service); return { root, store, host, service, file };
}
type Fixture = ReturnType<typeof fixture>;
async function prepare(f: Fixture) {
  const detail = f.store.createWork({ title: '가상 원격협진 인계', purpose: '합성 수행 기록과 미결을 전달합니다.', owner: '합성 인계자', cycle: '월별' }), id = detail.work.id, documentId = randomUUID(), now = new Date().toISOString();
  detail.documents = [{ id: documentId, name: '가상_수행기록.md', markdown: '2026-11-01 기준 검토본 3건을 작성했습니다. 운영일 최종 회신은 아직 미확인입니다.', status: 'ready', secretReviewRequired: false, category: 'record', applicableYear: '2026', editionStatus: 'final', versionLabel: '가상 확정 v1', createdAt: now }];
  f.store.putAsset(id, documentId, detail.documents[0].name, Buffer.from(detail.documents[0].markdown));
  const citation = { id: randomUUID(), documentId, sourceType: 'document' as const, sourceId: documentId, name: detail.documents[0].name, location: '합성 실적 · 본문', text: detail.documents[0].markdown, sourceFingerprint: sourceFingerprint(detail, documentId) };
  const issue = { id: randomUUID(), kind: 'issue' as const, title: '운영일 회신 미확인', content: '실제 운영일은 미정이며 기관 담당자에게 확인합니다.', assignee: '합성 기관 담당', nextCheck: { precision: 'unknown' as const, value: '', note: '회신 확인일도 미정' }, reviewStatus: 'reviewed' as const, resolution: 'open' as const, evidence: [citation], generatedBy: 'manual' as const, updatedAt: now };
  detail.continuity = { items: [issue], schedules: [], milestones: [], reviews: [{ id: randomUUID(), target: 'item', targetId: issue.id, actor: '합성 검토자', at: now, reason: '미해결 내용 검토', before: '', after: JSON.stringify(issue) }], receipts: [] };
  f.store.saveWork(detail, false);
  const input: OfficeInput = { organization: '가상 기관', department: '합성 사업부', handoverDate: '2026-11-02', sender: '합성 인계자 A', receiver: '합성 인수자 B', scopePeriod: '2026년 11월 기준 인계', progressSummary: '검토본 3건 작성, 최종 운영일 미확인', progressAsOf: '2026-11-01', progressEvidence: [citation], notApplicable: {}, actor: '합성 작성자', reason: '기본정보와 추진현황 입력', reviewStatus: 'draft' };
  await f.service.saveOfficeHandover(id, input);
  const draft = await f.service.generateHandoverDraft(id, { sourceIds: [documentId], useAi: false });
  await f.service.saveHandoverDraft(id, { ...draft, markdown: draft.markdown + '\n\n사람이 직접 적은 합성 인수인계 문장.' });
  const reviewed = await f.service.saveOfficeHandover(id, { ...input, actor: '합성 최종 검토자', reason: '저장 본문과 원문 전체 대조', reviewStatus: 'reviewed' });
  return { id, documentId, input, reviewed };
}
function metadata(files: Record<string, Uint8Array>) { return JSON.parse(Buffer.from(files['knowledge.json']).toString()) as { detail: WorkDetail; exportWorkspace: ExportWorkspace }; }

describe('사무인수인계서의 실제 파일·새 저장소 이관', () => {
  it('기본정보·범위·검토 이력·연도·판본·편집 본문을 묶고 실제 HWPX를 검증한다', async () => {
    const f = fixture(), prepared = await prepare(f); const result = await f.service.exportHandoverPackage(prepared.id, password);
    expect(result?.path).toBe(f.file); const files = await readWorkpack(f.file, password), data = metadata(files), manifest = JSON.parse(Buffer.from(files['manifest.json']).toString());
    expect(manifest.minReaderVersion).toBe('0.6.0'); expect(data.detail.officeHandover).toMatchObject({ organization: '가상 기관', department: '합성 사업부', scopePeriod: '2026년 11월 기준 인계', review: { status: 'reviewed', reviewer: '합성 최종 검토자' } });
    expect(data.detail.officeHandover!.history).toEqual(prepared.reviewed.officeHandover!.history);
    expect(data.detail.documents[0]).toMatchObject({ category: 'record', applicableYear: '2026', editionStatus: 'final', versionLabel: '가상 확정 v1' });
    expect(data.exportWorkspace.report!.templateId).toBe('office-v1'); expect(data.exportWorkspace.report!.markdown).toContain('사람이 직접 적은 합성 인수인계 문장.');
    const parsed = await parseDocument(Buffer.from(files['handover/report.hwpx']), '사무인수인계서.hwpx'); expect(parsed.markdown).toContain('사무인수인계서'); expect(parsed.markdown).toContain('사람이 직접 적은 합성 인수인계 문장.');
    expect(data.detail.continuity!.items[0].resolution).toBe('open'); expect(data.detail.continuity!.receipts.map(record => record.kind)).toEqual(['exported']);
  });

  it('새 저장소에 이관할 때 본문과 이력은 유지하며 달라진 업무 문맥을 자동 재승인하지 않는다', async () => {
    const source = fixture(), prepared = await prepare(source); await source.service.exportHandoverPackage(prepared.id, password);
    const target = fixture(source.file), received = await target.service.importWork(password); expect(received).not.toBeNull();
    expect(received!.work.id).not.toBe(prepared.id); expect(received!.work.title).toContain('가져온 사본');
    expect(received!.officeHandover).toMatchObject({ organization: '가상 기관', scopePeriod: '2026년 11월 기준 인계', review: { status: 'needs-review' } });
    expect(received!.officeHandover!.history).toEqual(prepared.reviewed.officeHandover!.history);
    expect(received!.documents[0]).toMatchObject({ applicableYear: '2026', editionStatus: 'final', category: 'record' });
    const workspace = await target.service.getExportWorkspace(received!.work.id); expect(workspace.report!.templateId).toBe('office-v1'); expect(workspace.report!.markdown).toContain('사람이 직접 적은 합성 인수인계 문장.');
    expect(received!.continuity!.items[0].resolution).toBe('open'); expect(received!.continuity!.receipts.some(record => record.kind === 'received')).toBe(false); expect(target.store.listWorks()).toHaveLength(1); expect(source.store.getWork(prepared.id).officeHandover!.review.status).toBe('reviewed');
  });

  it('사무인계 기본정보를 선택 병합해도 양쪽 수정 이력은 보존하고 문서 검토를 자동 승인하지 않는다', async () => {
    const source = fixture(), prepared = await prepare(source); await source.service.exportHandoverPackage(prepared.id, password);
    const target = fixture(source.file), received = (await target.service.importWork(password))!;
    const local = await target.service.saveOfficeHandover(received.work.id, { ...prepared.input, department: '수신측 합성 부서', actor: '합성 수신자', reason: '수신측 부서 정보 확인', reviewStatus: 'draft' });
    const localAudit = local.officeHandover!.history.at(-1)!;
    const nextInput = { ...prepared.input, scopePeriod: '2026년 11월 확대 범위', actor: '합성 송신자', reason: '새 인계 범위 확정', reviewStatus: 'draft' as const };
    const changed = await source.service.saveOfficeHandover(prepared.id, nextInput), incomingAudit = changed.officeHandover!.history.at(-1)!;
    const nextFile = join(source.root, '개정_사무인계묶음.workpack'); source.host.saveFile = async () => nextFile;
    await source.service.generateHandoverDraft(prepared.id, { sourceIds: [prepared.documentId], useAi: false }); await source.service.exportHandoverPackage(prepared.id, password);
    const comparisons = new PackageComparisons(target.store);
    try {
      const preview = await comparisons.preview(received.work.id, password, nextFile), change = preview.changes.find(item => item.category === 'office'); expect(change).toBeDefined();
      const merged = comparisons.apply(received.work.id, preview.token, [change!.key]);
      expect(merged.officeHandover!.scopePeriod).toBe('2026년 11월 확대 범위'); expect(merged.officeHandover!.review.status).toBe('needs-review');
      expect(merged.officeHandover!.history).toEqual(expect.arrayContaining([localAudit, incomingAudit])); expect(new Set(merged.officeHandover!.history.map(a => a.id)).size).toBe(merged.officeHandover!.history.length);
      expect(merged.continuity!.items[0].resolution).toBe('open'); expect(merged.continuity!.receipts.some(record => record.kind === 'received')).toBe(false);
    } finally { comparisons.dispose(); }
  });

  it('손상된 사무인계 검토 서명은 가져오기 전에 거부하고 대상 저장소를 바꾸지 않는다', async () => {
    const source = fixture(), prepared = await prepare(source); await source.service.exportHandoverPackage(prepared.id, password);
    const files = await readWorkpack(source.file, password), data = metadata(files); data.detail.officeHandover!.review.documentFingerprint = 'invalid-signature'; files['knowledge.json'] = Buffer.from(JSON.stringify(data));
    const invalid = join(source.root, '손상된_검토서명.workpack'); await writeWorkpack(invalid, files, password);
    const target = fixture(invalid); await expect(target.service.importWork(password)).rejects.toThrow(); expect(target.store.listWorks()).toEqual([]); expect(target.store.db.prepare('SELECT count(*) AS n FROM assets').get()).toMatchObject({ n: 0 });
  });
});
