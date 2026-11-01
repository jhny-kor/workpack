import { _electron, expect, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { openWorkpack } from '../src/main/workpack/container';
import { unseal } from '../src/main/storage/vault';
import type { WorkDetail } from '../src/shared/contracts';

// Real Electron renderer/preload/IPC/SQLite and document export. Only the AI
// endpoint/data are synthetic; no subscription, account, or external API is used.
const profile = mkdtempSync(path.join(tmpdir(), 'workpack-continuity-profile-'));
const artifacts = mkdtempSync(path.join(tmpdir(), 'workpack-continuity-evidence-'));
const errors: string[] = [], requests: { kind: string; sourceId?: string }[] = [];
const password = 'synthetic-continuity-password', secret = 'synthetic-secret-excluded-93d50ec1';
let holdNextExtraction = false, heldRequests = 0, abortedRequests = 0;
const server = createServer(async (request, response) => {
  try {
    const parts: Buffer[] = []; for await (const chunk of request) parts.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(parts).toString()) as { input?: string | string[]; model?: string; messages?: { role: string; content: string }[] };
    response.setHeader('Content-Type', 'application/json');
    if (request.url?.endsWith('/embeddings')) {
      requests.push({ kind: 'synthetic-embedding' });
      const inputs = Array.isArray(body.input) ? body.input : [body.input ?? ''];
      response.end(JSON.stringify({ model: body.model, data: inputs.map((_, index) => ({ index, embedding: [1, 0, 0] })) })); return;
    }
    const system = body.messages?.find(message => message.role === 'system')?.content ?? '';
    if (!system.startsWith('CONTINUITY_EXTRACT')) throw new Error('예상하지 않은 모의 AI 요청입니다.');
    const input = JSON.parse(body.messages?.find(message => message.role === 'user')?.content ?? '{}') as { source: { id: string; name: string } };
    requests.push({ kind: 'CONTINUITY_EXTRACT', sourceId: input.source.id });
    const content = {
      items: [{ kind: 'issue', title: '합성 AI 현안 · 담당자 회신 미정', content: '원문과 담당자 회신을 비교해야 합니다. 운영일은 확정하지 않았습니다.', assignee: '', nextCheck: { precision: 'unknown', value: '', note: '담당자 확인 필요' }, sourceIds: [input.source.id] }],
      schedules: [{ title: '합성 AI 일정 · 담당자 회신 확인', assignee: '', due: { precision: 'unknown', value: '', note: '회신 확인일 미정' }, task: '회신 여부를 확인하고 원문을 대조합니다.', requiredMaterials: input.source.name, sourceIds: [input.source.id] }],
    };
    const send = () => { if (!response.destroyed) response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] })); };
    if (holdNextExtraction) {
      holdNextExtraction = false; heldRequests++;
      const timer = setTimeout(send, 15_000);
      response.once('close', () => { clearTimeout(timer); if (!response.writableEnded) abortedRequests++; });
    } else send();
  } catch (error) { if (!response.destroyed) { response.statusCode = 400; response.end(JSON.stringify({ error: String(error) })); } }
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address(); if (!address || typeof address === 'string') throw new Error('모의 AI 포트가 없습니다.');
const endpoint = `http://127.0.0.1:${address.port}/v1`;
const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
env.WORKPACK_TEST_USER_DATA = profile;
delete env.ELECTRON_RUN_AS_NODE; delete env.WORKPACK_DEV_URL; delete env.WORKPACK_DEMO;
const requestedApp = process.env.WORKPACK_SMOKE_APP;
const executablePath = requestedApp?.endsWith('.app') ? path.join(requestedApp, 'Contents/MacOS/WorkPack') : requestedApp;
if (executablePath && !existsSync(executablePath)) throw new Error('WORKPACK_SMOKE_APP 실행 파일을 찾을 수 없습니다.');
const mockKeychain=process.platform==='darwin'&&process.env.WORKPACK_SMOKE_MOCK_KEYCHAIN==='1';
const launch = () => _electron.launch({ ...(executablePath ? { executablePath } : {}), args: [...(executablePath ? [] : ['.']), '--user-data-dir=' + profile,...(mockKeychain?['--use-mock-keychain']:[])], env, timeout: 40_000 });
let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
const observe = (page: Page) => { page.on('pageerror', error => errors.push(error.message)); };
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
async function assertProfile() {
  const actual = await desktop!.evaluate(({ app }) => app.getPath('userData'));
  expect(realpathSync(actual), 'Isolation must hold before ANY workpack business API call').toBe(realpathSync(profile));
}
try {
  desktop = await launch(); await assertProfile();
  let page = await desktop.firstWindow(); observe(page);
  await page.waitForFunction(() => !!window.workpack);
  const initial = await page.evaluate(async endpoint => {
    const api = window.workpack!, boot = await api.bootstrap();
    if (boot.works.length) throw new Error('임시 프로필에 기존 업무가 있습니다.');
    await api.saveSettings({ ...boot.settings, setupComplete: true, connectionMode: 'api', apiProvider: 'local', baseUrl: endpoint, model: 'synthetic-continuity-chat', embeddingProvider: 'internal', embeddingBaseUrl: endpoint, embeddingModel: 'synthetic-continuity-embedding', allowExternalAi: false });
    const detail = await api.loadContinuitySample();
    return { id: detail.work.id, title: detail.work.title, sourceId: detail.documents[0].id, itemCount: detail.continuity!.items.length, scheduleCount: detail.continuity!.schedules.length };
  }, endpoint);
  await page.reload(); await expect(page.getByRole('heading', { name: initial.title, exact: true })).toBeVisible();

  const selected = await page.evaluate(async initial => {
    const api = window.workpack!, before = await api.getWork(initial.id), baseline = JSON.stringify(before);
    const proposal = await api.previewContinuity(initial.id, [initial.sourceId]);
    if (JSON.stringify(await api.getWork(initial.id)) !== baseline) throw new Error('초안 미리보기가 현재 업무를 변경했습니다.');
    if (proposal.items.length !== 1 || proposal.schedules.length !== 1 || proposal.items[0].nextCheck.precision !== 'unknown' || proposal.schedules[0].due.precision !== 'unknown') throw new Error('모의 초안의 출처·날짜 정확도가 다릅니다.');
    const itemOnly = await api.applyContinuity(initial.id, proposal.token, ['item:' + proposal.items[0].id]);
    if (itemOnly.continuity!.items.length !== initial.itemCount + 1 || itemOnly.continuity!.schedules.length !== initial.scheduleCount) throw new Error('선택하지 않은 일정이 반영되었습니다.');
    const second = await api.previewContinuity(initial.id, [initial.sourceId]);
    const scheduled = await api.applyContinuity(initial.id, second.token, ['schedule:' + second.schedules[0].id]);
    const item = scheduled.continuity!.items.find(entry => entry.id === proposal.items[0].id)!;
    const edited = await api.saveContinuityItem(initial.id, { ...item, content: item.content + '\n합성 인계자가 직접 원문을 확인했습니다.', assignee: '합성 인계자', reviewStatus: 'reviewed', resolution: 'open', actor: '합성 인계자', reason: '원문을 직접 대조하였고 회신은 아직 받지 못함' });
    const schedule = edited.continuity!.schedules.find(entry => entry.id === second.schedules[0].id)!;
    const done = await api.saveSchedule(initial.id, { ...schedule, assignee: '합성 후임자', reviewStatus: 'reviewed', done: true, completedBy: '합성 수행 확인자', actor: '합성 후임자', reason: '회신 여부 확인 행동은 수행했으나 운영일은 미정' });
    const milestone = done.continuity!.milestones[0];
    await api.saveMilestone(initial.id, { ...milestone, output: '합성 원문 대조 기록', completionCriteria: '검토자가 원문과 대조 기록을 읽음', status: 'done', confirmedBy: '합성 단계 확인자', actor: '합성 인계자', reason: '산출물과 조건을 직접 확인' });
    const stalePreview = await api.previewContinuity(initial.id, [initial.sourceId]);
    const current = await api.getWork(initial.id), currentItem = current.continuity!.items.find(entry => entry.id === item.id)!;
    await api.saveContinuityItem(initial.id, { ...currentItem, content: currentItem.content + '\n합성 수기 수정 보존 검증.', actor: '합성 수기 작성자', reason: 'AI 초안 생성 뒤 독립적으로 수기 수정' });
    let blocked = false; try { await api.applyContinuity(initial.id, stalePreview.token, ['item:' + stalePreview.items[0].id]); } catch { blocked = true; }
    if (!blocked) throw new Error('수기 수정 이후의 오래된 AI 제안 반영이 차단되지 않았습니다.');
    const temporary=await api.saveContinuityItem(initial.id,{kind:'first-task',title:'합성 IPC 삭제 점검',content:'시험용 항목입니다.',assignee:'합성 담당자',nextCheck:{precision:'unknown',value:'',note:''},reviewStatus:'pending',resolution:'open',evidence:[],actor:'합성 시험자',reason:'5개 인자 IPC 경계 확인'});
    const temporaryId=temporary.continuity!.items.find(entry=>entry.title==='합성 IPC 삭제 점검')!.id;
    const removed=await api.deleteContinuityEntry(initial.id,'item',temporaryId,'합성 시험자','시험용 항목 삭제');
    if(removed.continuity!.items.some(entry=>entry.id===temporaryId))throw new Error('실제 IPC 항목 삭제가 적용되지 않았습니다.');
    await api.dismissContinuity(stalePreview.token);
    const final = await api.getWork(initial.id);
    return { itemId: item.id, scheduleId: schedule.id, milestoneId: milestone.id, itemCount: final.continuity!.items.length, scheduleCount: final.continuity!.schedules.length, completedAt: final.continuity!.schedules.find(entry => entry.id === schedule.id)!.completedAt, staleApplyBlocked: blocked };
  }, initial);
  expect(selected.itemCount).toBe(initial.itemCount + 1); expect(selected.scheduleCount).toBe(initial.scheduleCount + 1);

  // Exercise the actual renderer cancel button and verify no late result is applied.
  await page.reload(); await expect(page.getByRole('heading', { name: initial.title, exact: true })).toBeVisible();
  await page.getByRole('button', { name: '인수인계서', exact: true }).click();
  const ai = page.locator('.continuity-ai'); await ai.getByText('선택한 자료로 AI 초안 만들기', { exact: true }).click();
  await ai.getByRole('checkbox').first().check();
  const beforeCancel = await page.evaluate(id => window.workpack!.getWork(id).then(JSON.stringify), initial.id);
  holdNextExtraction = true;
  await ai.getByRole('button', { name: '출처 있는 초안 제안', exact: true }).click();
  await expect.poll(() => heldRequests).toBe(1);
  await page.getByRole('button', { name: '작업 취소', exact: true }).click();
  await expect(ai.getByRole('button', { name: '출처 있는 초안 제안', exact: true })).toBeEnabled();
  await expect(page.getByRole('dialog', { name: 'AI 초안 변경 비교', exact: true })).toHaveCount(0);
  expect(await page.evaluate(id => window.workpack!.getWork(id).then(JSON.stringify), initial.id)).toBe(beforeCancel);
  await expect.poll(() => abortedRequests).toBe(1);

  const changed = await page.evaluate(async ({ initial, selected, secret }) => {
    const api = window.workpack!;
    await api.saveCredential(initial.id, { system: '합성 금고 제외 검증', username: 'synthetic-account-only', note: '실제 계정이 아님', secret });
    const detail = await api.saveDocumentClassification(initial.id, initial.sourceId, 'procedure', '합성 원문 v2 · 재검토 필요');
    const item = detail.continuity!.items.find(entry => entry.id === selected.itemId)!, schedule = detail.continuity!.schedules.find(entry => entry.id === selected.scheduleId)!;
    return { itemReview: item.reviewStatus, resolution: item.resolution, scheduleReview: schedule.reviewStatus, done: schedule.done, completedAt: schedule.completedAt, humanContent: item.content, actorRecorded: detail.continuity!.reviews.some(entry => entry.actor === '합성 수기 작성자'), milestoneDone: detail.continuity!.milestones.find(entry => entry.id === selected.milestoneId)?.status === 'done' };
  }, { initial, selected, secret });
  expect(changed).toMatchObject({ itemReview: 'needs-review', resolution: 'open', scheduleReview: 'needs-review', done: true, completedAt: selected.completedAt, actorRecorded: true, milestoneDone: true });
  expect(changed.humanContent).toContain('합성 수기 수정 보존 검증.');
  await page.reload(); await expect(page.getByRole('heading', { name: initial.title, exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(artifacts, 'native-continuity-home.png') });
  await page.getByRole('button', { name: '업무 달력', exact: true }).click(); await page.screenshot({ path: path.join(artifacts, 'native-continuity-calendar.png') });
  await page.getByRole('button', { name: '인수인계서', exact: true }).click(); await page.screenshot({ path: path.join(artifacts, 'native-continuity-handover.png') });

  await desktop.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' }); });
  const beforeExportCancel = await page.evaluate(id => window.workpack!.getWork(id).then(JSON.stringify), initial.id);
  expect(await page.evaluate(({ id, password }) => window.workpack!.exportHandoverPackage(id, password), { id: initial.id, password })).toBeNull();
  expect(await page.evaluate(id => window.workpack!.getWork(id).then(JSON.stringify), initial.id)).toBe(beforeExportCancel);
  const packageFile = path.join(artifacts, 'synthetic-safe-handover.workpack');
  await desktop.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, packageFile);
  const exported = await page.evaluate(({ id, password }) => window.workpack!.exportHandoverPackage(id, password), { id: initial.id, password });
  expect(exported?.path).toBe(packageFile);
  const archive = await openWorkpack(packageFile, password);
  let reportBytes = 0;
  try {
    const find = (name: string) => { const entry = archive.entries.find(entry => entry.name === name); if (!entry) throw new Error('묶음 구성요소 누락: ' + name); return archive.read(entry); };
    const manifest = JSON.parse(find('manifest.json').toString()), knowledge = JSON.parse(find('knowledge.json').toString()) as { detail: WorkDetail };
    expect(manifest.minReaderVersion).toBe('0.6.0'); expect(manifest.containsCredentials).toBe(false); expect(knowledge.detail.credentials).toEqual([]);
    expect(knowledge.detail.continuity!.receipts.map(entry => entry.kind)).toEqual(['exported']);
    expect(archive.entries.some(entry => /^sources\/(?:credential-|redactions-)/u.test(entry.name))).toBe(false);
    const vaultKey = JSON.parse(find('credentials/key.json').toString()).key as string, key = createHash('sha256').update(vaultKey).digest();
    try { expect(JSON.parse(unseal(find('credentials/vault.enc'), key).toString())).toEqual([]); } finally { key.fill(0); }
    for (const entry of archive.entries) { const bytes = archive.read(entry); try { expect(bytes.includes(Buffer.from(secret))).toBe(false); } finally { bytes.fill(0); } }
    const report = find('handover/report.hwpx'); reportBytes = report.length;
    writeFileSync(path.join(artifacts, 'native-safe-handover.hwpx'), report);
    const hwpx = unzipSync(report), body = strFromU8(hwpx['Contents/section0.xml']);
    expect(strFromU8(hwpx.mimetype)).toContain('application/hwp+zip');
    expect(body).toContain('합성 AI 현안'); expect(body).toContain('합성 수기 수정 보존 검증'); expect(body).toContain('합성 AI 일정');
  } finally { await archive.dispose(); }
  const sourceReceipt = await page.evaluate(id => window.workpack!.getWork(id).then(detail => detail.continuity!.receipts.map(entry => entry.kind)), initial.id);
  expect(sourceReceipt).toEqual(['exported']);
  const imported = await page.evaluate(async password => {
    const detail = await window.workpack!.importWork(password); if (!detail) throw new Error('합성 묶음을 가져오지 못했습니다.');
    return { id: detail.work.id, credentials: detail.credentials.length, receiptKinds: detail.continuity!.receipts.map(entry => entry.kind), itemCount: detail.continuity!.items.length, scheduleCount: detail.continuity!.schedules.length, humanContent: detail.continuity!.items.find(entry => entry.title === '합성 AI 현안 · 담당자 회신 미정')?.content, done: detail.continuity!.schedules.find(entry => entry.title === '합성 AI 일정 · 담당자 회신 확인')?.done };
  }, password);
  expect(imported.id).not.toBe(initial.id); expect(imported.credentials).toBe(0); expect(imported.receiptKinds).toEqual(['exported']);
  expect(imported.itemCount).toBe(selected.itemCount); expect(imported.scheduleCount).toBe(selected.scheduleCount); expect(imported.done).toBe(true); expect(imported.humanContent).toBe(changed.humanContent);

  await desktop.close(); desktop = undefined;
  desktop = await launch(); await assertProfile(); page = await desktop.firstWindow(); observe(page); await page.waitForFunction(() => !!window.workpack);
  const persisted = await page.evaluate(async ({ initial, selected, imported }) => {
    const api = window.workpack!, boot = await api.bootstrap(), detail = await api.getWork(initial.id), copy = await api.getWork(imported.id);
    return { works: boot.works.length, item: detail.continuity!.items.find(entry => entry.id === selected.itemId), schedule: detail.continuity!.schedules.find(entry => entry.id === selected.scheduleId), humanAudit: detail.continuity!.reviews.some(entry => entry.actor === '합성 수기 작성자' && entry.reason === 'AI 초안 생성 뒤 독립적으로 수기 수정' && entry.before && entry.after), milestoneDone: detail.continuity!.milestones.find(entry => entry.id === selected.milestoneId)?.status, receipts: detail.continuity!.receipts.map(entry => entry.kind), importedReceipts: copy.continuity!.receipts.map(entry => entry.kind) };
  }, { initial, selected, imported });
  expect(persisted.works).toBe(2); expect(persisted.item?.content).toBe(changed.humanContent); expect(persisted.item?.reviewStatus).toBe('needs-review'); expect(persisted.item?.resolution).toBe('open');
  expect(persisted.schedule).toMatchObject({ reviewStatus: 'needs-review', done: true, completedAt: selected.completedAt, completedBy: '합성 수행 확인자', due: { precision: 'unknown', value: '' } });
  expect(persisted.humanAudit).toBe(true); expect(persisted.milestoneDone).toBe('done'); expect(persisted.receipts).toEqual(['exported']); expect(persisted.importedReceipts).toEqual(['exported']);
  expect(errors).toEqual([]);
  const runtime = await desktop.evaluate(({ app }) => ({ packaged: app.isPackaged, version: app.getVersion(), electron: process.versions.electron, node: process.versions.node, platform: process.platform, arch: process.arch }));
  const report = { ok: true, runtime, mockKeychain, osKeychainConsentVerified:!mockKeychain, deleteThroughFiveArgumentIpc:true, realRendererPreloadIpc: true, isolatedProfile: true, selectedApplyOnly: true, staleAiBlocked: selected.staleApplyBlocked, aiCancellationPreservedData: true, saveDialogCancellationPreservedData: true, sourceVersionInvalidation: changed, safeExport: { reportBytes, packageBytes: readFileSync(packageFile).length, sha256: sha256(readFileSync(packageFile)), credentialsExcluded: true, receivedAutomatically: false }, importNewWork: imported.id !== initial.id, restartPersistence: true, syntheticAiRequests: requests, externalAiCalled: false, rendererErrors: errors, artifacts };
  writeFileSync(path.join(artifacts, 'continuity-smoke.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ok: true, runtime, artifacts, report: path.join(artifacts, 'continuity-smoke.json') }));
} finally {
  await desktop?.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(profile, { recursive: true, force: true });
}
