import { _electron, expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';

// Current native renderer, preload and business APIs; all data is synthetic.
// Never connect an account or run this against an existing user's profile.
const profile = mkdtempSync(path.join(tmpdir(), 'workpack-docs-profile-'));
const exportDirectory = mkdtempSync(path.join(tmpdir(), 'workpack-docs-files-'));
const output = path.resolve('out/documentation/current');
mkdirSync(output, { recursive: true });
rmSync(path.join(output, 'capture-failure.json'), { force: true });
const env = Object.fromEntries(Object.entries(process.env).filter((item): item is [string, string] => item[1] !== undefined));
env.WORKPACK_TEST_USER_DATA = profile;
delete env.ELECTRON_RUN_AS_NODE; delete env.WORKPACK_DEV_URL; delete env.WORKPACK_DEMO;
const errors: string[] = [], captures: { file: string; description: string; sha256: string }[] = [];
const consoleMessages: { type: string; text: string }[] = [];
const exportedFiles: { format: string; bytes: number; sha256: string }[] = [];
let desktop: Awaited<ReturnType<typeof _electron.launch>> | undefined;
let page: Page;
async function capture(name: string, description: string) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect(page.locator('#root')).not.toBeEmpty();
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  await page.mouse.move(1405, 30);
  const file = `workpack-${name}-0.6.png`, destination = path.join(output, file);
  await page.screenshot({ path: destination, scale: 'css' });
  captures.push({ file, description, sha256: createHash('sha256').update(readFileSync(destination)).digest('hex') });
  console.log('Captured ' + file);
}
async function navigate(label: string) {
  await page.getByRole('button', { name: label, exact: true }).first().click();
  await expect(page.getByRole('heading', { name: label === '설정' ? 'AI 연결 설정' : label, exact: true }).first()).toBeVisible();
}
try {
  desktop = await _electron.launch({ args: ['.', '--user-data-dir=' + profile, ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], env, timeout: 40_000 });
  expect(realpathSync(await desktop.evaluate(({ app }) => app.getPath('userData')))).toBe(realpathSync(profile));
  expect(path.basename(realpathSync(profile))).toMatch(/^workpack-docs-profile-/u);
  page = await desktop.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) consoleMessages.push({ type: message.type(), text: message.text() }); });
  await page.setViewportSize({ width: 1440, height: 1040 });
  await page.waitForFunction(() => !!window.workpack);
  await expect(page).toHaveTitle('WorkPack');
  await expect(page).toHaveURL(/\/dist\/renderer\/index\.html$/u);
  await expect(page.getByRole('heading', { name: '구성요소 확인', exact: true })).toBeVisible();
  await capture('runtime', '첫 실행 구성요소 확인');
  await page.getByRole('button', { name: '다음: AI 연결 설정', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'AI 연결 설정', exact: true })).toBeVisible();
  await capture('onboarding', '첫 실행 AI 연결 설정 · 키와 주소 미입력');
  await page.getByRole('button', { name: 'AI 없이 계속하기', exact: true }).click();
  await page.getByRole('button', { name: '다음: 업무 시작', exact: true }).click();
  await page.getByLabel('업무 이름', { exact: true }).fill('연습용 업무 · 합성 예시');
  await page.getByRole('form', { name: '새 업무 만들기' }).getByRole('button', { name: '새 업무 만들기', exact: true }).click();
  await expect(page.getByRole('heading', { name: '연습용 업무 · 합성 예시', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '원격협진 예시 불러오기', exact: true }).click();
  await expect(page.getByRole('heading', { name: '원격협진 지원사업 · 합성 예시', exact: true })).toBeVisible();
  const id = await page.evaluate(async () => {
    const boot = await window.workpack!.bootstrap();
    const sample = boot.works.find(work => work.title === '원격협진 지원사업 · 합성 예시');
    if (!sample) throw new Error('합성 업무가 없습니다.');
    return sample.id;
  });
  await page.evaluate(id => window.workpack!.rebuildIndex(id), id);
  await page.reload();
  await expect(page.getByRole('heading', { name: '원격협진 지원사업 · 합성 예시', exact: true })).toBeVisible();
  await capture('home', '인계자 업무 홈 · 예시 자료의 검토·미결·첫 주 일정');
  await navigate('업무 자료'); await capture('documents', '등록된 합성 문서와 추출 내용 검토');
  await navigate('인수인계서');
  await page.getByRole('tab', { name: '내용 검토', exact: true }).click();
  await capture('handover', '내용 검토 · 미결과 원문 근거');
  await navigate('업무 달력');
  const monthly = page.getByRole('tab', { name: '월간', exact: true });
  await monthly.click();
  await expect(monthly).toHaveAttribute('aria-selected', 'true');
  await capture('calendar', '같은 일정의 월간 보기와 날짜 확인 필요 항목');
  await navigate('마일스톤'); await capture('milestones', '단계별 산출물과 완료 조건');

  await page.evaluate(async id => {
    const api = window.workpack!;
    let detail = await api.getWork(id);
    for (const [index, doc] of detail.documents.entries()) {
      await api.saveDocumentClassification(id, doc.id, index === 0 ? 'official' : index === 1 ? 'procedure' : 'record', '합성 예시 v1', { applicableYear: '2026', editionStatus: 'final' });
    }
    detail = await api.getWork(id);
    for (const item of detail.continuity!.items) await api.saveContinuityItem(id, { ...item, evidence: item.evidence.map(({ sourceFingerprint: _old, ...citation }) => citation), reviewStatus: 'reviewed', actor: '합성 검토자', reason: '문서 촬영용 예시 · 미결 해결 상태는 유지' });
    detail = await api.getWork(id);
    for (const schedule of detail.continuity!.schedules) await api.saveSchedule(id, { ...schedule, evidence: schedule.evidence.map(({ sourceFingerprint: _old, ...citation }) => citation), reviewStatus: 'reviewed', actor: '합성 검토자', reason: '문서 촬영용 예시 · 날짜 미정과 수행 상태는 유지' });
    detail = await api.getWork(id);
    const record = detail.documents[2];
    await api.saveOfficeHandover(id, {
      organization: '합성 기관', department: '사업 지원부 · 합성 예시', sender: '합성 인계자', receiver: '합성 인수자',
      handoverDate: '', scopePeriod: '2026년 사업 · 합성 예시', progressSummary: '자료 취합 중입니다. 미회신 건은 잠정 상태로 남기고 담당자에게 확인합니다. 아래 내용은 사용법을 위한 합성 자료입니다.', progressAsOf: '',
      progressEvidence: [{ id: record.id, documentId: record.id, sourceType: 'document', sourceId: record.id, name: record.name, location: '합성 수행 기록', text: record.markdown }],
      notApplicable: {}, actor: '합성 기록자', reason: '사용 안내 촬영을 위한 기본정보 입력', reviewStatus: 'draft',
    });
    const workspace = await api.getExportWorkspace(id), options = { sourceIds: workspace.sources.filter(source => source.ready).map(source => source.id), useAi: false };
    await api.generateHandoverDraft(id, options);
    await api.generateFolderPlan(id, options);
  }, id);
  await page.reload(); await expect(page.getByRole('heading', { name: '원격협진 지원사업 · 합성 예시', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '사무인수인계서 만들기', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'HWPX 문서', exact: true })).toHaveAttribute('aria-selected', 'true');
  await capture('office-form', 'HWPX 기본정보·현황 입력 · 미정 날짜 보존');
  const preview = page.getByLabel('인수인계서 내용 미리보기', { exact: true });
  await preview.getByRole('table').first().scrollIntoViewIfNeeded();
  await expect(preview.getByRole('table').first()).toBeVisible();
  await capture('office', '현재 디자인의 HWPX 내용 표 미리보기');
  const handoverFile = path.join(exportDirectory, 'documentation-example.hwpx');
  await desktop.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, handoverFile);
  await page.getByRole('button', { name: 'HWPX 저장', exact: true }).click();
  await expect(page.getByText('저장 위치: ' + handoverFile, { exact: false })).toBeVisible();
  const handoverBytes = readFileSync(handoverFile);
  expect(strFromU8(unzipSync(handoverBytes).mimetype)).toContain('application/hwp+zip');
  exportedFiles.push({ format: 'hwpx', bytes: handoverBytes.length, sha256: createHash('sha256').update(handoverBytes).digest('hex') });
  await navigate('업무 이관');
  await page.getByRole('heading', { name: '인계 묶음 내보내기', exact: true }).scrollIntoViewIfNeeded();
  await capture('transfer', '암호화 인계 묶음 내보내기와 가져오기');
  await page.getByRole('button', { name: '폴더정리 다운로드', exact: true }).click();
  await page.getByLabel('최상위 폴더 이름', { exact: true }).fill('원격협진_인수인계자료_합성예시');
  for (const [index, folder] of ['01_업무개요', '02_처리절차', '03_미결사항'].entries()) await page.getByLabel('분류 폴더', { exact: true }).nth(index).fill(folder);
  await page.getByLabel('ZIP 폴더 구조', { exact: true }).scrollIntoViewIfNeeded();
  await capture('folder-tree', '업무 목적에 맞게 직접 수정한 ZIP 폴더 구조');
  await page.getByLabel('분류 폴더', { exact: true }).last().scrollIntoViewIfNeeded();
  await capture('folders', '직접 수정할 분류 폴더·파일명과 원본 포함 동의');
  const folderFile = path.join(exportDirectory, 'documentation-example.zip');
  await desktop.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, folderFile);
  await page.getByRole('checkbox', { name: '선택한 원본의 내용을 검토했으며 ZIP에 포함하는 데 동의합니다.', exact: true }).check();
  await page.getByRole('button', { name: 'ZIP 저장', exact: true }).click();
  await expect(page.getByText('저장 위치: ' + folderFile, { exact: false })).toBeVisible();
  const folderBytes = readFileSync(folderFile), entries = Object.keys(unzipSync(folderBytes));
  expect(entries.some(name => name.endsWith('/파일목록.csv'))).toBe(true);
  expect(entries.some(name => name.includes('/01_업무개요/'))).toBe(true);
  exportedFiles.push({ format: 'zip', bytes: folderBytes.length, sha256: createHash('sha256').update(folderBytes).digest('hex') });
  await navigate('검색·질문');
  await page.getByRole('button', { name: '키워드 검색', exact: true }).click();
  await page.getByLabel('질문 입력', { exact: true }).fill('미제출');
  await page.getByRole('button', { name: '검색', exact: true }).click();
  await expect(page.getByText('키워드 검색 결과 · AI 답변 아님', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^근거 1 보기:/u })).toBeVisible();
  await capture('search', 'AI 없이 실제 키워드 검색과 원문 근거 확인');
  await page.getByRole('button', { name: '후임자', exact: true }).click();
  await navigate('이어받은 업무'); await capture('receiver', '후임자 첫 주 일정과 인수 확인');
  await page.getByRole('button', { name: '인계자', exact: true }).click();
  await navigate('설정'); await capture('settings', '제공사별 API·구독 설정 · 실제 키 미입력');
  expect(errors).toEqual([]);
  expect(consoleMessages.filter(message => message.type === 'error')).toEqual([]);
  writeFileSync(path.join(output, 'capture-manifest.json'), JSON.stringify({ version: '0.6.0', capturedAt: new Date().toISOString(), platform: process.platform, nativeElectron: true, browserPath: 'Native Electron via Playwright (Browser plugin not available)', isolatedSyntheticProfile: true, mockKeychain: process.platform === 'darwin', externalAiCalled: false, viewport: { width: 1440, height: 1040 }, errors, consoleMessages, exportedFiles, captures }, null, 2));
  console.log(JSON.stringify({ ok: true, output, screenshots: captures.length }));
} catch (error) {
  writeFileSync(path.join(output, 'capture-failure.json'), JSON.stringify({ error: String(error), stack: error instanceof Error ? error.stack : '', errors, captures }, null, 2));
  throw error;
} finally {
  await desktop?.close();
  rmSync(profile, { recursive: true, force: true });
  rmSync(exportDirectory, { recursive: true, force: true });
}
