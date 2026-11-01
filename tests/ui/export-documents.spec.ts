import { test, expect, type Page } from '@playwright/test';

if (process.env.WORKPACK_BROWSER_PATH) test.use({ launchOptions: { executablePath: process.env.WORKPACK_BROWSER_PATH } });
const errors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const messages: string[] = []; errors.set(page, messages);
  page.on('pageerror', error => messages.push(error.message));
  page.on('console', message => { if (message.type() === 'error') messages.push(message.text()); });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '월말 정산 업무 (예시)', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '업무 이관', exact: true }).first().click();
});
test.afterEach(async ({ page }) => { expect(errors.get(page)).toEqual([]); });

test('두 다운로드를 독립적으로 열고 AI 없이 인수인계서를 편집·저장한다', async ({ page }) => {
  await expect(page.getByRole('button', { name: '인수인계서 다운로드', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '폴더정리 다운로드', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '인수인계서 다운로드', exact: true }).click();
  const editor = page.getByRole('region', { name: '인수인계서 작성', exact: true });
  await expect(editor.getByText('AI 연결이 설정되지 않았습니다.', { exact: false })).toBeVisible();
  await expect(editor.getByLabel('설정된 AI로 종합 작성', { exact: true })).toBeDisabled();
  await editor.getByRole('button', { name: '인수인계서 초안 만들기', exact: true }).click();
  const body = editor.getByLabel('인수인계서 본문 (Markdown)', { exact: true });
  await expect(body).toHaveValue(/업무 개요/);
  await body.fill((await body.inputValue()) + '\n\n## 합성 추가 메모\n실제 업무자료가 아닌 UI 검증입니다.');
  await editor.getByRole('button', { name: '인수인계서 초안 저장', exact: true }).click();
  await expect(editor.getByText('인수인계서 편집 내용을 저장했습니다.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '업무 홈', exact: true }).click();
  await page.getByRole('button', { name: '업무 이관', exact: true }).first().click();
  await page.getByRole('button', { name: '인수인계서 다운로드', exact: true }).click();
  await expect(body).toHaveValue(/합성 추가 메모/);
  await editor.getByText('인수인계서 내용 미리보기', { exact: true }).click();
  await expect(editor.getByLabel('인수인계서 내용 미리보기', { exact: true })).toContainText('합성 추가 메모');
  await editor.getByRole('button', { name: 'HWPX 저장', exact: true }).click();
  await expect(editor.getByText(/저장 위치: \(미리보기: 실제 HWPX를 저장하지 않았습니다\)/)).toBeVisible();
  await page.screenshot({ path: '/tmp/workpack-export-report-preview.png' });
});

test('인수인계서 없이 폴더 정리·미검토 원본 선택·동의 후 ZIP 저장을 제공한다', async ({ page }) => {
  await page.getByRole('button', { name: '폴더정리 다운로드', exact: true }).click();
  const editor = page.getByRole('region', { name: '폴더 정리안 편집', exact: true });
  await editor.getByRole('button', { name: '폴더 정리안 만들기', exact: true }).click();
  const root = editor.getByLabel('최상위 폴더 이름', { exact: true });
  await expect(root).toBeVisible(); await root.fill('합성_업무_인수인계자료');
  const reviewed = editor.getByRole('group', { name: '월말정산_절차.hwpx', exact: true });
  const unreviewed = editor.getByRole('group', { name: '정산_예외처리.pdf', exact: true });
  await expect(reviewed.getByRole('checkbox')).toBeChecked();
  await expect(unreviewed.getByRole('checkbox')).not.toBeChecked();
  await reviewed.getByLabel('분류 폴더', { exact: true }).fill('01_업무안내');
  await reviewed.getByLabel('정리한 파일명', { exact: true }).fill('01_월말정산.hwpx');
  await expect(editor.getByLabel('ZIP 폴더 구조', { exact: true })).toContainText('01_업무안내/01_월말정산.hwpx');
  const download = editor.getByRole('button', { name: 'ZIP 저장', exact: true });
  await expect(download).toBeDisabled();
  await editor.getByLabel('선택한 원본의 내용을 검토했으며 ZIP에 포함하는 데 동의합니다.', { exact: true }).check();
  await expect(download).toBeEnabled();
  await unreviewed.getByRole('checkbox').check();
  await expect(download).toBeDisabled();
  await editor.getByLabel('선택한 원본의 내용을 검토했으며 ZIP에 포함하는 데 동의합니다.', { exact: true }).check();
  await download.click();
  await expect(editor.getByText(/저장 위치: \(미리보기: 실제 ZIP을 저장하지 않았습니다\)/)).toBeVisible();
  await expect(page.getByLabel('인수인계서 본문 (Markdown)', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: '/tmp/workpack-export-folder-preview.png' });
});

test('검토되지 않은 자료는 인수인계서 AI 근거로 선택할 수 없다', async ({ page }) => {
  await page.getByRole('button', { name: '인수인계서 다운로드', exact: true }).click();
  const editor = page.getByRole('region', { name: '인수인계서 작성', exact: true });
  await editor.getByText(/작성·분류에 사용할 근거 선택/).click();
  await expect(editor.getByRole('checkbox', { name: /월말정산_절차.hwpx/ })).toBeChecked();
  await expect(editor.getByRole('checkbox', { name: /정산_예외처리.pdf/ })).toBeDisabled();
  await expect(editor.getByRole('checkbox', { name: /시스템_접속안내.docx/ })).toBeDisabled();
});

test('업무가 바뀌면 저장된 인수인계서 초안과 ZIP 정리안 모두 재생성을 요구한다', async ({ page }) => {
  await page.getByRole('button', { name: '인수인계서 다운로드', exact: true }).click();
  await page.getByRole('button', { name: '인수인계서 초안 만들기', exact: true }).click();
  await expect(page.getByLabel('인수인계서 본문 (Markdown)', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '폴더정리 다운로드', exact: true }).click();
  await page.getByRole('button', { name: '폴더 정리안 만들기', exact: true }).click();
  await expect(page.getByLabel('최상위 폴더 이름', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '업무 홈', exact: true }).click();
  await page.getByRole('button', { name: '업무 정보 편집', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '업무 정보·수행 순서 편집', exact: true });
  await dialog.getByLabel('업무 목적', { exact: true }).fill('원래 자료와 달라진 합성 검증 목적');
  await dialog.getByRole('button', { name: '업무 정보 저장', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: '업무 이관', exact: true }).first().click();
  await page.getByRole('button', { name: '인수인계서 다운로드', exact: true }).click();
  await expect(page.getByText('초안 작성 후 업무 자료가 변경되었습니다.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'HWPX 저장', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '폴더정리 다운로드', exact: true }).click();
  await expect(page.getByText('정리안 작성 후 업무 자료가 변경되었습니다.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'ZIP 저장', exact: true })).toBeDisabled();
});


test('저장한 근거 문서를 삭제해도 남은 자료로 초안을 다시 만들 수 있다', async ({ page }) => {
  await page.getByRole('button', { name: '인수인계서 다운로드', exact: true }).click();
  await page.getByRole('button', { name: '인수인계서 초안 만들기', exact: true }).click();
  await expect(page.getByLabel('인수인계서 본문 (Markdown)', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '업무 자료', exact: true }).click();
  await page.getByRole('button', { name: /월말정산_절차.hwpx/ }).first().click();
  await page.getByRole('button', { name: '문서 삭제', exact: true }).click();
  await page.getByRole('dialog', { name: '문서 삭제 확인', exact: true }).getByRole('button', { name: '삭제 확인', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '문서 삭제 확인', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '업무 이관', exact: true }).first().click();
  await page.getByRole('button', { name: '인수인계서 다운로드', exact: true }).click();
  await page.getByRole('button', { name: '인수인계서 초안 다시 작성', exact: true }).click();
  await expect(page.getByRole('button', { name: 'HWPX 저장', exact: true })).toBeEnabled();
  await expect(page.getByRole('group',{name:'검토 자료 선택',exact:true}).getByRole('checkbox',{name:/월말정산_절차.hwpx/})).toHaveCount(0);
  await expect(page.getByLabel('인수인계서 본문 (Markdown)', { exact: true })).toHaveValue(/과거|재검토|변경|삭제/);
});

test('작성 취소 후 완료 메시지를 표시하지 않고 다시 작성할 수 있다', async ({ page }) => {
  await page.getByRole('button', { name: '인수인계서 다운로드', exact: true }).click();
  await page.getByRole('button', { name: '인수인계서 초안 만들기', exact: true }).click();
  await page.getByRole('button', { name: '작업 취소', exact: true }).click();
  await expect(page.getByText('작업을 취소했습니다.', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('인수인계서 초안을 저장했습니다.', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '인수인계서 초안 만들기', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '인수인계서 초안 만들기', exact: true }).click();
  await expect(page.getByLabel('인수인계서 본문 (Markdown)', { exact: true })).toBeVisible();
});
