import { _electron, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';

// Real renderer/preload/IPC/database/document workers; the AI endpoint and all data are synthetic.
const profile = mkdtempSync(path.join(tmpdir(), 'workpack-exports-profile-'));
const artifacts = mkdtempSync(path.join(tmpdir(), 'workpack-exports-evidence-'));
const calls: string[] = [], errors: string[] = [];
const server = createServer(async (request, response) => {
  const parts: Buffer[] = []; for await (const chunk of request) parts.push(Buffer.from(chunk));
  const body = JSON.parse(Buffer.concat(parts).toString()) as { messages: { role: string; content: string }[] };
  const system = body.messages.find(m => m.role === 'system')?.content ?? '';
  const input = JSON.parse(body.messages.find(m => m.role === 'user')?.content ?? '{}'); calls.push(system.split('\n')[0]);
  const content = system.startsWith('HANDOVER_SUMMARY') ? { text: '합성 자료의 금액을 대조하고 담당자에게 보고합니다.' } : system.startsWith('HANDOVER_CHAPTER') ? { text: '등록된 자료를 대조한 후 담당자 확인을 받습니다.', sourceIds: input.sources.map((s: { id: string }) => s.id), missing: ['허용 기준을 확인하세요.'] } : input.document ? { folder: '02_처리절차/정산', fileName: '정산_수행절차.md', reason: '업무 목적에 따른 합성 분류입니다.' } : { summary: '금액 대조를 위한 합성 정산 절차입니다.' };
  response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }));
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address(); if (!address || typeof address === 'string') throw new Error('모의 AI 포트가 없습니다.');
const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)); env.WORKPACK_TEST_USER_DATA = profile; delete env.ELECTRON_RUN_AS_NODE;
const launch = () => _electron.launch({ ...(process.env.WORKPACK_TEST_EXECUTABLE ? { executablePath:process.env.WORKPACK_TEST_EXECUTABLE,args:['--user-data-dir='+profile] } : { args:['.'] }), env, timeout:30_000 });
let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
try {
  desktop = await launch();
  expect(realpathSync(await desktop.evaluate(({app})=>app.getPath('userData')))).toBe(realpathSync(profile));
  let page = await desktop.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await expect(page.getByRole('heading', { name: '구성요소 확인', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '다음: AI 연결 설정', exact: true }).click(); await page.getByRole('button', { name: 'AI 없이 계속하기', exact: true }).click();
  await page.getByRole('button', { name: '다음: 업무 시작', exact: true }).click(); await page.getByRole('button', { name: '예시 업무 불러오기', exact: true }).click();
  await expect(page.getByRole('heading', { name: '월말 정산 업무 · 예시', exact: true })).toBeVisible();
  const setup = await page.evaluate(async port => {
    const api = window.workpack!, boot = await api.bootstrap(), d = await api.getWork(boot.works[0].id);
    await api.updateWork(d.work.id, { ...d.work, steps: [{ title: '자료 수집', description: '정산표와 증빙을 수집합니다.' }, { title: '금액 대조', description: '증빙 금액을 대조합니다.' }, { title: '검토 요청', description: '차이가 있으면 담당자에게 검토를 요청합니다.' }] });
    const workspace = await api.getExportWorkspace(d.work.id), sourceIds = workspace.sources.filter(s => s.ready).map(s => s.id);
    const offline = await api.generateHandoverDraft(d.work.id, { sourceIds, useAi: false });
    await api.saveHandoverDraft(d.work.id, { ...offline, markdown: offline.markdown + '\n\n합성 인수자 메모입니다.' });
    await api.saveSettings({ ...boot.settings, setupComplete: true, connectionMode: 'api', apiProvider: 'local', baseUrl: `http://127.0.0.1:${port}/v1`, model: 'synthetic-export-test' });
    const ai = await api.generateHandoverDraft(d.work.id, { sourceIds, useAi: true });
    const folders = await api.generateFolderPlan(d.work.id, { sourceIds, useAi: true });
    return { id: d.work.id, sourceIds, aiMode: ai.mode, hasCitations: ai.markdown.includes('근거: [1]'), folderRoot: folders.rootName, entries: folders.entries, snapshot: ai.snapshot };
  }, address.port);
  expect(setup.aiMode).toBe('ai'); expect(setup.hasCitations).toBe(true); expect(setup.entries[0].folder).toBe('02_처리절차/정산');
  const hwpx = path.join(artifacts, '합성_인수인계서.hwpx'), zipFile = path.join(artifacts, '합성_정리자료.zip');
  await desktop.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, hwpx);
  const reportResult = await page.evaluate(id => window.workpack!.exportHandoverDocument(id), setup.id); expect(reportResult?.path).toBe(hwpx);
  await desktop.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, zipFile);
  const zipResult = await page.evaluate(id => window.workpack!.exportFolderPlan(id, { acknowledgeOriginals: true }), setup.id); expect(zipResult?.path).toBe(zipFile);
  const reportZip = unzipSync(readFileSync(hwpx)), zip = unzipSync(readFileSync(zipFile));
  expect(Object.keys(reportZip).some(name => name.startsWith('BinData/') && name.endsWith('.png'))).toBe(true);
  const csv = strFromU8(zip[setup.folderRoot + '/파일목록.csv']); expect(csv).toContain('SHA-256');
  for (const entry of setup.entries.filter(e => e.included)) { const bytes = zip[`${setup.folderRoot}/${entry.folder}/${entry.fileName}`]; expect(bytes).toBeDefined(); expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sourceSha256); expect(csv).toContain(entry.fileName); }
  await page.reload(); await expect(page.getByRole('heading', { name: '월말 정산 업무 · 예시', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '업무 이관', exact: true }).first().click(); await page.getByRole('button', { name: '인수인계서 다운로드', exact: true }).click();
  await expect(page.getByLabel('인수인계서 본문 (Markdown)', { exact: true })).toHaveValue(/자료 기반 종합/);
  await page.screenshot({ path: path.join(artifacts, 'native-report.png') });
  await page.getByRole('button', { name: '폴더정리 다운로드', exact: true }).click(); await expect(page.getByLabel('최상위 폴더 이름', { exact: true })).toHaveValue(setup.folderRoot);
  await page.screenshot({ path: path.join(artifacts, 'native-folders.png') });
  await desktop.close(); desktop = await launch(); expect(realpathSync(await desktop.evaluate(({app})=>app.getPath('userData')))).toBe(realpathSync(profile)); page = await desktop.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await expect(page.getByRole('heading', { name: '월말 정산 업무 · 예시', exact: true })).toBeVisible();
  const persisted = await page.evaluate(id => window.workpack!.getExportWorkspace(id), setup.id); expect(persisted.report?.snapshot).toBe(setup.snapshot); expect(persisted.folders?.entries).toEqual(setup.entries); expect(persisted.reportStale).toBe(false);
  const stale = await page.evaluate(async id => { const api = window.workpack!, d = await api.getWork(id); await api.updateWork(id, { ...d.work, purpose: d.work.purpose + ' 합성 변경', steps: d.steps }); const view = await api.getExportWorkspace(id); let blocked = false; try { await api.exportHandoverDocument(id); } catch { blocked = true; } return { report: view.reportStale, folders: view.foldersStale, blocked }; }, setup.id);
  expect(stale).toEqual({ report: true, folders: true, blocked: true }); expect(errors).toEqual([]);
  writeFileSync(path.join(artifacts, 'exports-smoke.json'), JSON.stringify({ syntheticAiRequests: calls.length, aiMode: setup.aiMode, reportBytes: readFileSync(hwpx).length, zipBytes: readFileSync(zipFile).length, sourceHashes: setup.entries.map(e => e.sourceSha256), persistence: true, stale, errors }, null, 2));
  console.log(JSON.stringify({ ok: true, artifacts }));
} finally { await desktop?.close(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(profile, { recursive: true, force: true }); }
