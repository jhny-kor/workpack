import { test, expect, type Locator, type Page } from '@playwright/test';

if (process.env.WORKPACK_BROWSER_PATH) test.use({ launchOptions: { executablePath: process.env.WORKPACK_BROWSER_PATH } });
const errors = new WeakMap<Page, string[]>();
const today = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
test.beforeEach(async ({ page }) => {
  const messages: string[] = []; errors.set(page, messages);
  page.on('pageerror', error => messages.push(error.message));
  page.on('console', message => { if (message.type() === 'error') messages.push(message.text()); });
  await page.goto('/'); await page.getByRole('button', { name: '원격협진 예시 불러오기', exact: true }).click();
  await expect(page.getByRole('heading', { name: /^원격협진.*합성 예시$/ })).toBeVisible();
});
test.afterEach(async ({ page }) => { expect(errors.get(page)).toEqual([]); await expect(page.locator('vite-error-overlay')).toHaveCount(0); });
const form = (page: Page) => page.getByRole('form', { name: '인계 기본정보·현황 보완', exact: true });
const documentSpace = (page: Page) => page.getByRole('region', { name: '사무인수인계서 문서 작업공간', exact: true });
async function office(page: Page) { await page.getByRole('button', { name: '사무인수인계서 만들기', exact: true }).click(); await expect(page.getByRole('tab', { name: 'HWPX 문서', exact: true })).toHaveAttribute('aria-selected', 'true'); }
async function audit(target: Locator, reason: string) { await target.getByLabel('문서 기록자·검토자').fill('합성 문서 검토자'); await target.getByLabel('문서 변경·확인 사유').fill(reason); }
async function fillBasic(page: Page) {
  const editor = form(page);
  await editor.getByLabel('기관명', { exact: true }).fill('합성 기관'); await editor.getByLabel('부서명', { exact: true }).fill('합성 부서');
  await editor.getByLabel('인계자', { exact: true }).fill('합성 인계자'); await editor.getByLabel('인수자', { exact: true }).fill('합성 인수자');
  await editor.getByLabel('실제 인계 기준일', { exact: true }).fill(today());
}
async function saveBasic(page: Page, reason: string) { await audit(form(page), reason); await form(page).getByRole('button', { name: '기본정보·현황 저장', exact: true }).click(); await expect(form(page).getByText('기본정보와 현재 추진 현황을 초안으로 저장했습니다.', { exact: true })).toBeVisible(); }
async function generate(page: Page) { await documentSpace(page).getByRole('button', { name: '인수인계서 초안 만들기', exact: true }).click(); await expect(documentSpace(page).getByLabel('인수인계서 본문 (Markdown)', { exact: true })).toBeVisible(); }

test('홈 대표 행동은 보조 업무이관을 거치지 않고 실제 문서 작업공간을 연다', async ({ page }) => {
  await office(page);
  await expect(documentSpace(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'HWPX 출력 미리보기', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '폴더정리 다운로드', exact: true })).toHaveCount(0);
  await expect(form(page).getByLabel('실제 인계 기준일', { exact: true })).toHaveValue('');
  await expect(form(page).getByLabel('인계자', { exact: true })).toHaveValue('');
  await expect(form(page).getByLabel('인수자', { exact: true })).toHaveValue('');
  await expect(page.getByRole('list', { name: '기본 문서 8개 장' }).getByRole('listitem')).toHaveCount(8);
  await expect(page.getByText('특정 기관의 지정 서식으로 확인된 양식은 아닙니다.', { exact: false }).first()).toBeVisible();
  await page.screenshot({ path: '/tmp/workpack-office-primary.png', fullPage: true });
});

test('현황의 기준일이 없으면 확인 질문과 초안에 남기고 수기 현황·본문을 보존한다', async ({ page }) => {
  await office(page);
  await form(page).getByLabel('현재 추진 현황·실적').fill('합성 수기 현황: 잠정 7건, 미회신 2건. 지침의 목표를 실적으로 쓰지 않음.');
  await saveBasic(page, '담당자가 현재 상황을 직접 입력했으나 기준일은 아직 미확인');
  await expect(page.getByRole('complementary', { name: '사무인수인계서 확인 질문' })).toContainText('추진 현황의 기준일을 확인해 주세요.');
  await generate(page);
  const body = documentSpace(page).getByLabel('인수인계서 본문 (Markdown)', { exact: true });
  await expect(body).toHaveValue(/현황 기준일: 확인 필요/); await expect(body).toHaveValue(/잠정 7건, 미회신 2건/);
  for (const chapter of ['1. 인계 기본정보', '4. 추진 현황', '5. 현안·미결사항', '8. 확인·첨부·근거']) expect(await body.inputValue()).toContain('## ' + chapter);
  await expect(body).toHaveValue(/실제 인계 기준일 \| 확인 필요/); await expect(body).toHaveValue(/문서 검토 상태: 검토 전 초안/);
  await body.fill((await body.inputValue()) + '\n\n## 합성 추가 수기 메모\n원문 대조 후 직접 보완한 본문입니다.');
  await documentSpace(page).getByRole('button', { name: '인수인계서 초안 저장', exact: true }).click();
  await expect(documentSpace(page).getByText('인수인계서 편집 내용을 저장했습니다.', { exact: true })).toBeVisible();
  await expect(documentSpace(page).getByLabel('인수인계서 내용 미리보기', { exact: true })).toContainText('원문 대조 후 직접 보완한 본문입니다.');
  await expect(documentSpace(page).getByText(/실제 쪽 배치·표 나눔을 재현하는 미리보기는 아닙니다/)).toBeVisible();
  await documentSpace(page).getByRole('button', { name: 'HWPX 저장', exact: true }).click();
  await expect(documentSpace(page).getByText(/미리보기: 실제 HWPX를 저장하지 않았습니다/)).toBeVisible();
  await page.getByRole('button', { name: '업무 홈', exact: true }).click(); await office(page);
  await expect(form(page).getByLabel('현재 추진 현황·실적')).toHaveValue(/잠정 7건, 미회신 2건/); await expect(body).toHaveValue(/합성 추가 수기 메모/);
  await page.screenshot({ path: '/tmp/workpack-office-preserved-body.png', fullPage: true });
});

test('검토 완료 시 기본정보·연결 항목 검토를 확인하고 실패해도 입력을 지우지 않는다', async ({ page }) => {
  await office(page); await fillBasic(page);
  await form(page).getByLabel('현재 추진 현황·실적').fill('합성 수기 현황 · 실패해도 보존할 입력');
  await form(page).getByLabel('문서 전체 검토').selectOption('reviewed'); await audit(form(page), '문서 전체 검토 완료 시도');
  await form(page).getByRole('button', { name: '기본정보·현황 저장', exact: true }).click();
  await expect(form(page).getByRole('alert')).toContainText('검토 전·재검토 항목과 일정을 먼저 확인하세요.');
  await expect(form(page).getByLabel('현재 추진 현황·실적')).toHaveValue('합성 수기 현황 · 실패해도 보존할 입력');
  await expect(form(page).getByLabel('기관명', { exact: true })).toHaveValue('합성 기관');
  await form(page).getByLabel('문서 전체 검토').selectOption('draft'); await saveBasic(page, '필수 보완을 초안으로 먼저 저장');
  await expect(page.getByText('문서 전체 검토 완료', { exact: true })).toHaveCount(0);
});

test('해당 없음은 사유를 입력하고 저장하며 모르는 현황과 구분한다', async ({ page }) => {
  await office(page); const editor = form(page);
  await editor.getByText('이 업무에 해당 없는 항목과 사유 기록', { exact: true }).click();
  await editor.getByRole('checkbox', { name: '추진 현황 · 해당 없음', exact: true }).check();
  await expect(editor.getByLabel('현재 추진 현황·실적')).toBeDisabled();
  await editor.getByLabel('추진 현황 해당 없음 사유').fill('신규 인계 범위는 절차 문서 정비이며 별도 집행 실적이 없는 업무임을 담당자가 확인');
  await saveBasic(page, '해당 없음을 담당자에게 확인하고 사유 기록'); await generate(page);
  await expect(documentSpace(page).getByLabel('인수인계서 본문 (Markdown)', { exact: true })).toHaveValue(/해당 없음 · 사유: 신규 인계 범위/);
  await expect(page.getByRole('complementary', { name: '사무인수인계서 확인 질문' })).not.toContainText('추진 현황의 기준일을 확인해 주세요.');
});

test('업무 내용이 바뀌면 기존 수기 문서를 보존하고 자동 재생성 없이 재검토를 요구한다', async ({ page }) => {
  await office(page); await generate(page);
  const body = documentSpace(page).getByLabel('인수인계서 본문 (Markdown)', { exact: true });
  await body.fill((await body.inputValue()) + '\n\n수기 편집 보존 · 원문 변경 뒤 자동 대체 금지');
  await documentSpace(page).getByRole('button', { name: '인수인계서 초안 저장', exact: true }).click();
  await expect(documentSpace(page).getByText('인수인계서 편집 내용을 저장했습니다.', { exact: true })).toBeVisible();
  const original = await body.inputValue();
  await page.getByRole('tab', { name: '내용 검토', exact: true }).click();
  await page.locator('.continuity-review-item').first().getByRole('button', { name: '수정·검토', exact: true }).click();
  const modal = page.getByRole('dialog', { name: '인수인계 항목 수정·검토', exact: true });
  await modal.getByLabel('인수인계 내용').fill('합성 변경: 최신 담당자 회신에 따라 처리 범위를 추가 확인합니다.');
  await modal.getByLabel('기록자·검토자', { exact: true }).fill('합성 내용 수정자'); await modal.getByLabel('변경·확인 사유', { exact: true }).fill('본문 작성 뒤 현재 업무 내용을 수정');
  await modal.getByRole('button', { name: '항목 저장', exact: true }).click(); await expect(modal).toHaveCount(0);
  await page.getByRole('tab', { name: 'HWPX 문서', exact: true }).click();
  await expect(documentSpace(page).getByText(/편집한 기존 본문을 보존했습니다/)).toBeVisible(); await expect(body).toHaveValue(original);
  await expect(documentSpace(page).getByRole('button', { name: 'HWPX 저장', exact: true })).toBeDisabled();
  await page.screenshot({ path: '/tmp/workpack-office-stale-preserved.png', fullPage: true });
});

test('현재 본문까지 확인한 전체 검토만 완료되며 본문을 다시 수정하면 검토를 다시 요구한다', async ({ page }) => {
  await page.getByRole('button', { name: '인수인계서', exact: true }).click();
  await page.getByLabel('인수인계 항목 필터').selectOption('pending');
  for (let count = 0; count < 10 && await page.locator('.continuity-review-item').count(); count++) {
    await page.locator('.continuity-review-item').first().getByRole('button', { name: '수정·검토', exact: true }).click();
    const item = page.getByRole('dialog', { name: '인수인계 항목 수정·검토', exact: true });
    await item.getByLabel('내용 검토 상태').selectOption('reviewed');
    await item.getByLabel('기록자·검토자', { exact: true }).fill('합성 내용 검토자'); await item.getByLabel('변경·확인 사유', { exact: true }).fill('원문과 대조한 내용 검토이며 미결은 유지');
    await item.getByRole('button', { name: '항목 저장', exact: true }).click(); await expect(item).toHaveCount(0);
  }
  await expect(page.locator('.continuity-review-item')).toHaveCount(0);
  await page.getByRole('button', { name: '업무 달력', exact: true }).click(); await page.getByLabel('일정 검토 필터').selectOption('pending');
  for (let count = 0; count < 10 && await page.locator('.continuity-schedule').count(); count++) {
    await page.locator('.continuity-schedule').first().getByRole('button', { name: '근거·할 일 확인', exact: true }).click();
    const schedule = page.getByRole('dialog', { name: '업무 일정 수정·검토', exact: true });
    await schedule.getByLabel('일정 검토 상태').selectOption('reviewed');
    await schedule.getByLabel('기록자·검토자', { exact: true }).fill('합성 일정 검토자'); await schedule.getByLabel('변경·확인 사유', { exact: true }).fill('날짜 정확도와 근거를 직접 대조');
    await schedule.getByRole('button', { name: '일정 저장', exact: true }).click(); await expect(schedule).toHaveCount(0);
  }
  await expect(page.locator('.continuity-schedule')).toHaveCount(0);
  await page.getByRole('button', { name: '인수인계서', exact: true }).click(); await page.getByRole('button', { name: 'HWPX 출력 미리보기', exact: true }).click();
  await fillBasic(page); await saveBasic(page, '기본정보를 초안으로 먼저 저장');
  await form(page).getByLabel('문서 전체 검토').selectOption('reviewed'); await audit(form(page), '본문 생성 이전 전체 검토 차단 확인');
  await form(page).getByRole('button', { name: '기본정보·현황 저장', exact: true }).click(); await expect(form(page).getByRole('alert')).toContainText('최신 문서 초안을 생성·저장');
  await generate(page);
  await audit(form(page), '생성한 본문과 원문을 대조하고 미결을 유지한 채 전체 검토');
  await form(page).getByLabel('문서 전체 검토').selectOption('reviewed'); await form(page).getByRole('button', { name: '기본정보·현황 저장', exact: true }).click();
  await expect(page.getByText('문서 전체 검토 완료', { exact: true })).toBeVisible();
  const body = documentSpace(page).getByLabel('인수인계서 본문 (Markdown)', { exact: true });
  await expect(body).toHaveValue(/문서 검토 상태: 검토 완료/); await expect(body).toHaveValue(/미결 유지/);
  await body.fill((await body.inputValue()) + '\n\n합성 검토 후 추가 편집 · 다시 검토할 내용');
  await documentSpace(page).getByRole('button', { name: '인수인계서 초안 저장', exact: true }).click();
  await expect(page.getByText('자료 변경 · 재검토 필요', { exact: true })).toBeVisible();
  await expect(body).toHaveValue(/문서 검토 상태: 재검토 필요 초안/); await expect(body).toHaveValue(/합성 검토 후 추가 편집/);
  await page.screenshot({ path: '/tmp/workpack-office-body-review-binding.png', fullPage: true });
});

test('문서 미리보기는 기본정보와 편집한 표를 읽을 수 있는 안전한 표로 표시한다', async ({ page }) => {
  await office(page); await generate(page);
  const preview = documentSpace(page).getByLabel('인수인계서 내용 미리보기', { exact: true }), first = preview.getByRole('table', { name: '본문 표 1', exact: true });
  await expect(first.getByRole('columnheader')).toHaveCount(2);
  await expect(first.getByRole('columnheader', { name: '항목', exact: true })).toHaveAttribute('scope', 'col');
  await expect(first.getByRole('columnheader', { name: '내용', exact: true })).toBeVisible();
  await expect(first.getByRole('row').filter({ hasText: '실제 인계 기준일' })).toContainText('확인 필요');
  await first.scrollIntoViewIfNeeded();
  await page.screenshot({ path: '/tmp/workpack-office-generated-table.png' });
  const body = documentSpace(page).getByLabel('인수인계서 본문 (Markdown)', { exact: true });
  const payload = '<img src=x onerror="globalThis.__officePayloadRan=true">';
  const table = '\n\n## 합성 표 검증\n\n| 구분 | 내용 |\n|---|---|\n| 한글 \\| 특수문자 | A &amp; B <확인> |\n| 빈 셀 | |\n| 초과 셀 | 두 번째 | 삭제하지 않을 세 번째 |\n| 안전한 HTML 문자열 | ' + payload + ' |\n\n표 밖 설명도 그대로 보존합니다.\n\n| 열 1 | 열 2 | 열 3 | 열 4 | 열 5 | 열 6 | 열 7 | 열 8 |\n|---|---|---|---|---|---|---|---|\n| 한글 | 자료 | 기한 | 담당 | 현황 | 근거 | 확인 | 추가 자료 |';
  await body.fill((await body.inputValue()) + table);
  const edited = preview.getByRole('table', { name: '본문 표 2', exact: true });
  await expect(edited.getByRole('columnheader')).toHaveCount(3);
  await expect(edited.getByRole('cell', { name: '한글 | 특수문자', exact: true })).toBeVisible();
  await expect(edited.getByRole('cell', { name: 'A & B <확인>', exact: true })).toBeVisible();
  const empty = edited.getByRole('row').filter({ hasText: '빈 셀' });
  await expect(empty.getByRole('cell')).toHaveCount(3); await expect(empty.getByRole('cell').nth(1)).toHaveText('');
  await expect(edited.getByRole('cell', { name: '삭제하지 않을 세 번째', exact: true })).toBeVisible();
  await expect(edited.getByRole('cell', { name: payload, exact: true })).toBeVisible();
  await expect(preview.locator('img, script')).toHaveCount(0); expect(await page.evaluate(() => '__officePayloadRan' in globalThis)).toBe(false);
  await expect(preview).toContainText('표 밖 설명도 그대로 보존합니다.');
  await page.setViewportSize({ width: 900, height: 650 });
  const wide = preview.getByRole('region', { name: '본문 표 3 가로 스크롤', exact: true });
  await wide.scrollIntoViewIfNeeded();
  expect(await wide.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '/tmp/workpack-office-readable-tables-900.png' });
  await page.setViewportSize({ width: 1440, height: 1024 }); await edited.scrollIntoViewIfNeeded();
  await page.screenshot({ path: '/tmp/workpack-office-readable-tables.png' });
});
