import { _electron, expect, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';
import { OFFICE_CHAPTERS } from '../src/shared/office-handover';

// Actual renderer/preload/IPC/SQLite/HWPX workers. All work data is synthetic;
// no AI endpoint or subscription is configured. A fresh profile is mandatory.
const profile = mkdtempSync(path.join(tmpdir(), 'workpack-office-profile-'));
const artifacts = mkdtempSync('/tmp/workpack-office-evidence-');
const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
env.WORKPACK_TEST_USER_DATA = profile;
delete env.ELECTRON_RUN_AS_NODE; delete env.WORKPACK_DEV_URL; delete env.WORKPACK_DEMO;
const requestedApp = process.env.WORKPACK_SMOKE_APP;
const executablePath = requestedApp?.endsWith('.app') ? path.join(requestedApp, 'Contents/MacOS/WorkPack') : requestedApp;
const mockKeychain = process.platform === 'darwin' && process.env.WORKPACK_SMOKE_MOCK_KEYCHAIN === '1';
const launch = () => _electron.launch({ ...(executablePath ? { executablePath } : {}), args: [...(executablePath ? [] : ['.']), '--user-data-dir=' + profile, ...(mockKeychain ? ['--use-mock-keychain'] : [])], env, timeout: 40_000 });
const errors: string[] = [];
let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
const observe = (page: Page) => page.on('pageerror', error => errors.push(error.message));
async function assertProfile() {
  expect(realpathSync(await desktop!.evaluate(({ app }) => app.getPath('userData'))), 'No business API may run against a real profile').toBe(realpathSync(profile));
  expect(path.basename(realpathSync(profile))).toMatch(/^workpack-office-profile-/u);
}
const humanText = '합성 수기 보존 문장 회신 전 현황을 확정하지 않았습니다.';
const amendedText = '합성 검토 후 추가 문장 원문과 다시 대조해야 합니다.';
try {
  desktop = await launch(); await assertProfile(); let page = await desktop.firstWindow(); observe(page); await page.waitForFunction(() => !!window.workpack);
  const setup = await page.evaluate(async () => {
    const api = window.workpack!, boot = await api.bootstrap(); if (boot.works.length) throw new Error('임시 프로필에 기존 업무가 있습니다.');
    await api.saveSettings({ ...boot.settings, setupComplete: true, baseUrl: '', model: '', connectionMode: 'api', apiProvider: 'local', allowExternalAi: false });
    const work = await api.loadContinuitySample(), id = work.work.id;
    for (const [index, doc] of work.documents.entries()) await api.saveDocumentClassification(id, doc.id, index === 0 ? 'official' : index === 1 ? 'procedure' : 'record', '합성 판본 v1', { applicableYear: index === 0 ? '2025' : '2026', editionStatus: index === 1 ? 'draft' : 'final' });
    const detail = await api.getWork(id), record = detail.documents[2], day = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
    const form = { organization: '합성 기관', department: '합성 부서', handoverDate: day, sender: '합성 인계자', receiver: '합성 인수자', scopePeriod: '2026년 인계 업무 · 2025년 지침은 비교 자료', progressSummary: '합성 수기 현재현황 · 원문과 담당자 회신 대조 대기. 잠정·미회신을 확정 실적으로 바꾸지 않았습니다.', progressAsOf: day, progressEvidence: [{ id: record.id, documentId: record.id, sourceType: 'document' as const, sourceId: record.id, name: record.name, location: '수행 기록 · 합성 원문', text: record.markdown }], notApplicable: {} };
    const saved = await api.saveOfficeHandover(id, { ...form, actor: '합성 문서 작성자', reason: '기본정보·현황·적용 기간을 직접 입력', reviewStatus: 'draft' });
    return { id, title: detail.work.title, sourceId: detail.documents[0].id, sourceName: detail.documents[0].name, form: { ...form, progressEvidence: saved.officeHandover!.progressEvidence }, originalOpen: detail.continuity!.items.filter(item => item.kind === 'issue' && item.resolution === 'open').length };
  });
  await page.reload(); await expect(page.getByRole('heading', { name: setup.title, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '사무인수인계서 만들기', exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(artifacts, 'native-office-home.png') });
  await page.getByRole('button', { name: '사무인수인계서 만들기', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'HWPX 문서', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('이번 인계의 적용 기간 (선택)', { exact: true })).toHaveValue(setup.form.scopePeriod);
  await expect(page.getByLabel('현황 기준일', { exact: true })).toHaveValue(setup.form.progressAsOf);
  await page.screenshot({ path: path.join(artifacts, 'native-office-form.png') });

  const drafted = await page.evaluate(async ({ id, humanText }) => {
    const api = window.workpack!; let detail = await api.getWork(id);
    for (const item of detail.continuity!.items) await api.saveContinuityItem(id, { ...item, evidence: item.evidence.map(({ sourceFingerprint: _old, ...citation }) => citation), reviewStatus: 'reviewed', actor: '합성 내용 검토자', reason: '원문과 판본을 대조하며 미결 해결 여부는 유지' });
    detail = await api.getWork(id);
    for (const schedule of detail.continuity!.schedules) await api.saveSchedule(id, { ...schedule, evidence: schedule.evidence.map(({ sourceFingerprint: _old, ...citation }) => citation), reviewStatus: 'reviewed', actor: '합성 일정 검토자', reason: '날짜 정확도와 근거를 확인하며 수행 여부는 유지' });
    const workspace = await api.getExportWorkspace(id), draft = await api.generateHandoverDraft(id, { sourceIds: workspace.sources.filter(source => source.ready).map(source => source.id), useAi: false });
    await api.saveHandoverDraft(id, { ...draft, markdown: draft.markdown + '\n\n### 합성 사용자 편집\n\n' + humanText });
    detail = await api.getWork(id); await api.saveOfficeHandover(id, { ...detail.officeHandover!, actor: '합성 문서 전체 검토자', reason: '저장한 본문과 원문을 대조한 전체 문서 검토', reviewStatus: 'reviewed' });
    const current = await api.getWork(id), result = await api.getExportWorkspace(id);
    return { template: result.report!.templateId, markdown: result.report!.markdown, stale: result.reportStale, reviewed: current.officeHandover!.review.status, open: current.continuity!.items.filter(item => item.kind === 'issue' && item.resolution === 'open').length, done: current.continuity!.schedules.filter(item => item.done).length, sourceNames: result.sources.filter(source => source.ready).map(source => source.name) };
  }, { id: setup.id, humanText });
  expect(drafted.template).toBe('office-v1'); expect(drafted.stale).toBe(false); expect(drafted.reviewed).toBe('reviewed'); expect(drafted.open).toBe(setup.originalOpen); expect(drafted.done).toBe(0);
  for (const chapter of OFFICE_CHAPTERS) expect(drafted.markdown).toContain('## ' + chapter);
  expect(drafted.markdown).toContain('문서 검토 상태: 검토 완료'); expect(drafted.markdown).toContain(humanText);
  await desktop.evaluate(({ dialog }, directory) => { dialog.showSaveDialog = async (...args: unknown[]) => { const options = args.find(value => value && typeof value === 'object' && 'defaultPath' in value) as { defaultPath?: string } | undefined; return { canceled: false, filePath: directory + '/' + String(options?.defaultPath ?? '사무인수인계서.hwpx').split(/[\\/]/u).pop() }; }; }, artifacts);
  const reviewedFile = await page.evaluate(id => window.workpack!.exportHandoverDocument(id), setup.id);
  expect(reviewedFile?.path).toMatch(/사무인수인계서_.*_검토완료\.hwpx$/u);

  const edited = await page.evaluate(async ({ id, amendedText }) => {
    const api = window.workpack!, workspace = await api.getExportWorkspace(id);
    await api.saveHandoverDraft(id, { ...workspace.report!, markdown: workspace.report!.markdown + '\n\n' + amendedText });
    const detail = await api.getWork(id), next = await api.getExportWorkspace(id);
    return { review: detail.officeHandover!.review.status, stale: next.reportStale, markdown: next.report!.markdown, history: detail.officeHandover!.history.map(entry => ({ actor: entry.actor, reason: entry.reason, reviewStatus: entry.reviewStatus })) };
  }, { id: setup.id, amendedText });
  expect(edited.review).toBe('needs-review'); expect(edited.stale).toBe(false); expect(edited.markdown).toContain('문서 검토 상태: 재검토 필요 초안'); expect(edited.markdown).toContain(amendedText);
  const draftFile = await page.evaluate(id => window.workpack!.exportHandoverDocument(id), setup.id);
  expect(draftFile?.path).toMatch(/사무인수인계서_.*_초안\.hwpx$/u); expect(draftFile?.path).not.toBe(reviewedFile?.path);
  const bytes = readFileSync(draftFile!.path), hwpx = unzipSync(bytes), xml = strFromU8(hwpx['Contents/section0.xml']);
  expect(strFromU8(hwpx.mimetype)).toContain('application/hwp+zip'); expect(xml).toContain(humanText); expect(xml).toContain(amendedText);
  for (const name of drafted.sourceNames) expect(xml).toContain(name);
  const references = (xml.match(/\[\d+\]/gu) ?? []).length; expect(references).toBeGreaterThanOrEqual(drafted.sourceNames.length);

  await page.reload(); await expect(page.getByRole('heading', { name: setup.title, exact: true })).toBeVisible(); await page.getByRole('button', { name: '사무인수인계서 만들기', exact: true }).click();
  const body = page.getByLabel('인수인계서 본문 (Markdown)', { exact: true }); await expect(body).toHaveValue(edited.markdown);
  const contentPreview=page.getByLabel('인수인계서 내용 미리보기',{exact:true});await contentPreview.getByRole('table').first().scrollIntoViewIfNeeded();await expect(contentPreview.getByRole('table').first().getByRole('columnheader',{name:'항목',exact:true})).toBeVisible();await expect(contentPreview.getByRole('table').first().getByRole('columnheader',{name:'내용',exact:true})).toBeVisible();
  await page.screenshot({ path: path.join(artifacts, 'native-office-stored-preview.png') });
  const stale = await page.evaluate(async ({ id, sourceId }) => {
    const api = window.workpack!; await api.saveDocumentClassification(id, sourceId, 'official', '합성 개정 판본 v2', { applicableYear: '2024', editionStatus: 'final' });
    const workspace = await api.getExportWorkspace(id); let blocked = false; try { await api.exportHandoverDocument(id); } catch { blocked = true; }
    return { stale: workspace.reportStale, markdown: workspace.report!.markdown, blocked };
  }, { id: setup.id, sourceId: setup.sourceId });
  expect(stale.stale).toBe(true); expect(stale.blocked).toBe(true); expect(stale.markdown).toBe(edited.markdown);
  await desktop.close(); desktop = undefined; desktop = await launch(); await assertProfile(); page = await desktop.firstWindow(); observe(page); await page.waitForFunction(() => !!window.workpack);
  const persisted = await page.evaluate(async ({ id, sourceId }) => {
    const api = window.workpack!, detail = await api.getWork(id), workspace = await api.getExportWorkspace(id);
    return { office: detail.officeHandover!, sourceYear: detail.documents.find(doc => doc.id === sourceId)!.applicableYear, markdown: workspace.report!.markdown, stale: workspace.reportStale, open: detail.continuity!.items.filter(item => item.kind === 'issue' && item.resolution === 'open').length, done: detail.continuity!.schedules.filter(item => item.done).length };
  }, { id: setup.id, sourceId: setup.sourceId });
  expect(persisted.office).toMatchObject(setup.form); expect(persisted.sourceYear).toBe('2024'); expect(persisted.markdown).toBe(edited.markdown); expect(persisted.stale).toBe(true); expect(persisted.open).toBe(setup.originalOpen); expect(persisted.done).toBe(0);
  expect(persisted.office.history.some(entry => entry.actor === '합성 문서 전체 검토자' && entry.reviewStatus === 'reviewed')).toBe(true);
  expect(persisted.office.history.some(entry => entry.reviewStatus === 'needs-review' && entry.actor.includes('시스템'))).toBe(true); expect(errors).toEqual([]);
  const runtime = await desktop.evaluate(({ app }) => ({ packaged: app.isPackaged, version: app.getVersion(), platform: process.platform, arch: process.arch, electron: process.versions.electron }));
  const report = { ok: true, runtime, isolatedProfile: true, mockKeychainForSyntheticProfileOnly: mockKeychain, realRendererPreloadIpc: true, readableTablePreview:true, primaryDocumentFlow: true, eightChapters: [...OFFICE_CHAPTERS], wholeDocumentReviewBoundToBody: true, bodyEditRevokesReview: true, preservedIssueAndTaskState: true, metadataChangeBlocksStaleExport: true, restartPersistence: true, reviewedFile: reviewedFile!.path, draftFile: draftFile!.path, hwpx: { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), referenceOccurrences: references }, externalAiCalled: false, actualHancomEditResaveVerified: false, rendererErrors: errors, artifacts };
  writeFileSync(path.join(artifacts, 'office-smoke.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify({ ok: true, runtime, artifacts, report: path.join(artifacts, 'office-smoke.json') }));
} catch (error) {
  writeFileSync(path.join(artifacts, 'office-smoke-failure.json'), JSON.stringify({ ok: false, error: error instanceof Error ? error.stack : String(error), rendererErrors: errors, artifacts }, null, 2)); console.error(JSON.stringify({ ok: false, artifacts })); throw error;
} finally { await desktop?.close(); rmSync(profile, { recursive: true, force: true }); }
