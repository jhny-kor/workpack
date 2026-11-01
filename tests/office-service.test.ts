import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Service, type Host } from '../src/main/service';
import { Store, DEFAULT_SETTINGS } from '../src/main/storage/store';
import { sourceFingerprint } from '../src/main/questions';
import { officeDocumentContent, type OfficeInput } from '../src/shared/office-handover';
import { chat } from '../src/main/llm/client';

vi.mock('../src/main/llm/client', () => ({ chat: vi.fn(), embeddings: vi.fn(), listModels: vi.fn() }));
const roots: string[] = [], stores: Store[] = [], services: Service[] = [];
const protection = { encrypt: (value: string) => Buffer.from(value), decrypt: (value: Uint8Array) => Buffer.from(value).toString() };
function fixture(pending = false) {
  const root = mkdtempSync(join(tmpdir(), 'workpack-office-service-')); roots.push(root);
  const store = new Store(root, protection); stores.push(store);
  const host: Host = { platform: 'test', chooseDocuments: async () => [], choosePackage: async () => null, saveFile: async () => null, openPlaintext: async () => {} };
  const service = new Service(store, host); services.push(service);
  const d = store.createWork({ title: '가상 사업 인계', purpose: '합성 업무 절차와 미결을 인계합니다.', owner: '합성 인계자', cycle: '매월' }), id = d.work.id, documentId = randomUUID(), now = new Date().toISOString();
  d.documents = [{ id: documentId, name: '합성_수행기록.md', markdown: '2026-11-01 기준 검토본 3건을 작성했습니다. 기관 회신은 확인 필요합니다.', status: 'ready', secretReviewRequired: false, category: 'record', applicableYear: '2026', editionStatus: 'final', versionLabel: '가상 v1', createdAt: now }];
  d.steps = [{ title: '회신 확인', description: '확인하지 못한 회신은 미결로 보존합니다.' }];
  store.putAsset(id, documentId, d.documents[0].name, Buffer.from(d.documents[0].markdown));
  const evidence = [{ id: randomUUID(), documentId, sourceType: 'document' as const, sourceId: documentId, name: d.documents[0].name, location: '합성 수행 기록 · 본문', text: d.documents[0].markdown, sourceFingerprint: sourceFingerprint(d, documentId) }];
  const issueId = randomUUID();
  d.continuity = { items: [{ id: issueId, kind: 'issue', title: '기관 회신 미확인', content: '실제 회신을 담당자에게 확인합니다.', assignee: '합성 기관 담당', nextCheck: { precision: 'unknown', value: '', note: '회신 확인일 미정' }, reviewStatus: pending ? 'pending' : 'reviewed', resolution: 'open', evidence, generatedBy: 'manual', updatedAt: now }], schedules: [], milestones: [], reviews: [], receipts: [] };
  store.saveWork(d, false);
  const input: OfficeInput = { organization: '가상 기관', department: '합성 부서', handoverDate: '2026-11-02', sender: '가상 인계자', receiver: '가상 인수자', scopePeriod: '2026년 11월 인계 기준', progressSummary: '검토본 3건 작성, 기관 회신 미확인', progressAsOf: '2026-11-01', progressEvidence: evidence, notApplicable: {}, actor: '합성 작성자', reason: '인계 기준과 현황 등록', reviewStatus: 'draft' };
  return { root, store, service, id, documentId, issueId, input, options: { sourceIds: [documentId], useAi: false } };
}
type Fixture = ReturnType<typeof fixture>;
async function reviewed(f: Fixture) {
  await f.service.saveOfficeHandover(f.id, f.input);
  const draft = await f.service.generateHandoverDraft(f.id, f.options);
  expect(draft.templateId).toBe('office-v1');
  const manual = await f.service.saveHandoverDraft(f.id, { ...draft, markdown: draft.markdown + '\n\n사람이 직접 확인한 합성 인계 메모.' });
  const result = await f.service.saveOfficeHandover(f.id, { ...f.input, reviewStatus: 'reviewed', actor: '합성 검토자', reason: '저장한 문서 본문과 원문을 대조함' });
  return { result, manual };
}
afterEach(() => { for (const service of services.splice(0)) service.dispose(); for (const store of stores.splice(0)) store.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); vi.resetAllMocks(); });

describe('사무인수인계서 기본정보·본문 검토의 서비스 경계', () => {
  it('기본정보와 적용 범위를 비밀값 가림 후 저장하고 변경 전후·기록자를 남긴다', async () => {
    const f = fixture(), secret = 'SYNTHETIC_OFFICE_PRIVATE_MARKER'; f.store.putSecret(f.id, randomUUID(), secret);
    const result = await f.service.saveOfficeHandover(f.id, { ...f.input, department: '합성 부서 ' + secret, scopePeriod: '2026년 하반기 ' + secret, actor: '검토 ' + secret, reason: '범위 수정 ' + secret });
    const form = result.officeHandover!;
    expect(form.organization).toBe('가상 기관'); expect(form.scopePeriod).toContain('2026년 하반기'); expect(JSON.stringify(form)).not.toContain(secret);
    expect(form.history).toHaveLength(1); expect(JSON.parse(form.history[0].before).scopePeriod).toBe(''); expect(JSON.parse(form.history[0].after).scopePeriod).toBe(form.scopePeriod); expect(form.history[0].actor).toContain('[비밀값 가림]'); expect(form.review.status).toBe('draft');
    expect(f.store.getWork(f.id).officeHandover).toEqual(form);
  });

  it('자료 메타데이터 API가 분류·연도·판본을 저장하고 연결된 근거를 재검토로 바꾼다', async () => {
    const f = fixture();
    const result = await f.service.saveDocumentClassification(f.id, f.documentId, 'record', '가상 개정 v2', { applicableYear: '2027', editionStatus: 'draft' });
    expect(result.documents[0]).toMatchObject({ category: 'record', versionLabel: '가상 개정 v2', applicableYear: '2027', editionStatus: 'draft' });
    expect(f.store.getWork(f.id).documents[0]).toEqual(result.documents[0]); expect(result.continuity!.items[0]).toMatchObject({ reviewStatus: 'needs-review', resolution: 'open' });
    await expect(f.service.saveDocumentClassification(f.id, f.documentId, 'record', '잘못된 연도', { applicableYear: '2027-11', editionStatus: 'final' })).rejects.toThrow(/연도|확정/u);
    expect(f.store.getWork(f.id).documents[0].versionLabel).toBe('가상 개정 v2');
  });

  it('필수정보·항목 검토·최신 저장 본문이 없으면 검토완료를 만들지 않는다', async () => {
    const f = fixture();
    await expect(f.service.saveOfficeHandover(f.id, { ...f.input, organization: '', reviewStatus: 'reviewed' })).rejects.toThrow('기관');
    expect(f.store.getWork(f.id).officeHandover).toBeUndefined();
    await f.service.saveOfficeHandover(f.id, f.input);
    await expect(f.service.saveOfficeHandover(f.id, { ...f.input, reviewStatus: 'reviewed' })).rejects.toThrow(/문서|초안|미리보기/u);
    const p = fixture(true); await p.service.saveOfficeHandover(p.id, p.input); await p.service.generateHandoverDraft(p.id, p.options);
    await expect(p.service.saveOfficeHandover(p.id, { ...p.input, reviewStatus: 'reviewed' })).rejects.toThrow(/검토 전|재검토/u);
    expect(p.store.getWork(p.id).officeHandover!.review.status).toBe('draft');
  });

  it('사람의 검토는 저장한 문서 본문에 묶이며 미결을 해결하거나 인수완료로 바꾸지 않는다', async () => {
    const f = fixture(), { result } = await reviewed(f), workspace = await f.service.getExportWorkspace(f.id), form = result.officeHandover!;
    expect(form.review.status).toBe('reviewed'); expect(form.review.reviewer).toBe('합성 검토자');
    expect(form.review.documentFingerprint).toBe(createHash('sha256').update(officeDocumentContent(workspace.report!)).digest('hex'));
    expect(form.history.at(-1)).toMatchObject({ actor: '합성 검토자', reviewStatus: 'reviewed' });
    expect(result.continuity!.items.find(item => item.id === f.issueId)!.resolution).toBe('open'); expect(result.continuity!.receipts).toEqual([]); expect(workspace.reportStale).toBe(false);
  });

  it('읽음·전달·색인과 검토 이력만 추가해도 문서 본문의 검토가 풀리지 않는다', async () => {
    const f = fixture(); await reviewed(f); let detail = f.store.getWork(f.id); const before = detail.officeHandover!.review;
    const issue = detail.continuity!.items[0]; detail.continuity!.reviews.push({ id: randomUUID(), target: 'item', targetId: issue.id, actor: '합성 기록자', at: new Date().toISOString(), reason: '검토 기록 보존', before: '', after: JSON.stringify(issue) }); f.store.saveWork(detail, false);
    f.store.setIndexStatus(f.id, { state: 'ready', message: '합성 색인 상태만 갱신' });
    detail = await f.service.saveReceipt(f.id, { kind: 'delivered', actor: '합성 전달자', notes: '자료 전달 사실만 기록', readDocuments: false, accessStatus: 'pending', acknowledgedIssueIds: [] });
    expect(detail.officeHandover!.review).toEqual(before); expect(detail.continuity!.items[0].resolution).toBe('open');
  });

  it.each(['source', 'classification', 'year'] as const)('%s가 바뀌면 기존 문서를 보존하고 문서 검토를 재검토로 바꾼다', async change => {
    const f = fixture(), { manual } = await reviewed(f), detail = f.store.getWork(f.id);
    if (change === 'source') detail.documents[0].markdown += '\n새로운 회신 내용';
    if (change === 'classification') detail.documents[0].category = 'official';
    if (change === 'year') detail.documents[0].applicableYear = '2027';
    f.store.saveWork(detail, false);
    expect(f.store.getWork(f.id).officeHandover!.review.status).toBe('needs-review');
    const workspace = await f.service.getExportWorkspace(f.id); expect(workspace.reportStale).toBe(true); expect(workspace.report!.markdown).toContain('사람이 직접 확인한 합성 인계 메모.'); expect(workspace.report!.sourceIds).toEqual(manual.sourceIds);
  });

  it('추출문이 같아도 원본 바이너리 해시만 바뀌면 전체 문서 검토를 풀고 기존 본문을 보존한다', async () => {
    const f = fixture(), initial = f.store.getWork(f.id), source = f.store.getAsset(f.id, f.documentId).bytes;
    initial.documents[0].parseInfo = { parser: 'workpack-text', version: 'synthetic', format: 'md', sourceSha256: createHash('sha256').update(source).digest('hex'), parsedAt: new Date().toISOString(), blockCount: 1, options: {}, warnings: [] };
    // Isolate the document review: the manually confirmed issue has no source link.
    initial.continuity!.items[0].evidence = []; f.store.saveWork(initial, false); f.input.progressEvidence[0].sourceFingerprint = sourceFingerprint(initial, f.documentId);
    await reviewed(f); const before = f.store.getWork(f.id), originalText = before.documents[0].markdown;
    const updatedBytes = Buffer.concat([source, Buffer.from('\nSYNTHETIC_BINARY_ONLY_REVISION')]); f.store.putAsset(f.id, f.documentId, before.documents[0].name, updatedBytes);
    before.documents[0].parseInfo!.sourceSha256 = createHash('sha256').update(updatedBytes).digest('hex'); f.store.saveWork(before, false);
    const after = f.store.getWork(f.id); expect(after.documents[0].markdown).toBe(originalText); expect(after.continuity!.items[0].reviewStatus).toBe('reviewed'); expect(after.officeHandover!.review.status).toBe('needs-review');
    const workspace = await f.service.getExportWorkspace(f.id); expect(workspace.reportStale).toBe(true); expect(workspace.report!.markdown).toContain('사람이 직접 확인한 합성 인계 메모.');
  });

  it('현황 근거는 처음 선택할 때 최신 버전에 연결하고 과거 버전의 검토완료를 허용하지 않는다', async () => {
    const f = fixture(), selected = structuredClone(f.input); delete selected.progressEvidence[0].sourceFingerprint;
    let detail = await f.service.saveOfficeHandover(f.id, selected);
    const originalFingerprint = sourceFingerprint(detail, f.documentId);
    expect(detail.officeHandover!.progressEvidence[0].sourceFingerprint).toBe(originalFingerprint);
    await f.service.generateHandoverDraft(f.id, f.options);
    await f.service.saveOfficeHandover(f.id, { ...selected, progressEvidence: detail.officeHandover!.progressEvidence, reviewStatus: 'reviewed', actor: '합성 검토자', reason: '첫 선택 원문과 본문 검토' });
    detail = await f.service.saveDocumentClassification(f.id, f.documentId, 'record', '가상 v2', { applicableYear: '2027', editionStatus: 'final' });
    const latestFingerprint = sourceFingerprint(detail, f.documentId); expect(latestFingerprint).not.toBe(originalFingerprint);
    const historical = { ...f.input, progressEvidence: structuredClone(detail.officeHandover!.progressEvidence), reviewStatus: 'draft' as const, actor: '합성 작성자', reason: '과거 근거를 보존한 편집' };
    detail = await f.service.saveOfficeHandover(f.id, historical);
    expect(detail.officeHandover!.progressEvidence[0].sourceFingerprint).toBe(originalFingerprint);
    await expect(f.service.saveOfficeHandover(f.id, { ...historical, reviewStatus: 'reviewed' })).rejects.toThrow(/출처|버전|변경|다시|최신|선택/u);
    const issue = detail.continuity!.items[0], freshIssueEvidence = structuredClone(issue.evidence); for (const citation of freshIssueEvidence) delete citation.sourceFingerprint;
    await f.service.saveContinuityItem(f.id, { ...issue, evidence: freshIssueEvidence, reviewStatus: 'reviewed', actor: '합성 검토자', reason: '최신 기준 원문 재선택' });
    const currentInput = { ...selected, scopePeriod: '2026~2027년 기준 자료를 구분한 인계', actor: '합성 작성자', reason: '최신 현황 근거 재선택' };
    detail = await f.service.saveOfficeHandover(f.id, currentInput);
    expect(detail.officeHandover!.progressEvidence[0].sourceFingerprint).toBe(latestFingerprint);
    await f.service.generateHandoverDraft(f.id, f.options);
    detail = await f.service.saveOfficeHandover(f.id, { ...currentInput, progressEvidence: detail.officeHandover!.progressEvidence, reviewStatus: 'reviewed', actor: '합성 검토자', reason: '새 기준과 저장한 본문 재검토' });
    expect(detail.officeHandover!.review.status).toBe('reviewed'); expect(detail.officeHandover!.progressEvidence[0].sourceFingerprint).toBe(latestFingerprint); expect(detail.continuity!.items[0].resolution).toBe('open');
  });

  it('저장 본문을 고치면 이전 확인을 유지하지 않고 새 본문의 재검토를 요구한다', async () => {
    const f = fixture(); await reviewed(f); const workspace = await f.service.getExportWorkspace(f.id);
    await f.service.saveHandoverDraft(f.id, { ...workspace.report!, markdown: workspace.report!.markdown + '\n\n추가된 수동 본문.' });
    expect(f.store.getWork(f.id).officeHandover!.review.status).toBe('needs-review');
    expect((await f.service.getExportWorkspace(f.id)).report!.markdown).toContain('추가된 수동 본문.');
  });

  it.each(['failure', 'cancel'] as const)('AI %s에도 기존에 저장한 사람의 본문을 덮어쓰지 않는다', async kind => {
    const f = fixture(); await f.service.saveOfficeHandover(f.id, f.input); const draft = await f.service.generateHandoverDraft(f.id, f.options), manual = await f.service.saveHandoverDraft(f.id, { ...draft, markdown: draft.markdown + '\n\n보존할 사람의 본문.' });
    f.store.saveSettings({ ...DEFAULT_SETTINGS, baseUrl: 'http://127.0.0.1:55555/v1', model: 'synthetic-office', apiProvider: 'local' });
    vi.mocked(chat).mockImplementation(async () => { if (kind === 'cancel') { await f.service.cancelOperation(f.id); return JSON.stringify({ text: '저장하지 않을 합성 요약' }); } throw new Error('합성 AI 응답 실패'); });
    await expect(f.service.generateHandoverDraft(f.id, { ...f.options, useAi: true })).rejects.toThrow(kind === 'cancel' ? '취소' : '합성 AI 응답 실패');
    expect((await f.service.getExportWorkspace(f.id)).report!.markdown).toBe(manual.markdown);
    expect((await f.service.getOperation(f.id)).status).toBe(kind === 'cancel' ? 'cancelled' : 'failed');
  });
});
