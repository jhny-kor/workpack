import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

// Browser plugin not available. Use the repository Playwright workflow and an
// explicitly supplied installed browser when its managed Chromium is absent.
if (process.env.WORKPACK_BROWSER_PATH) test.use({ launchOptions: { executablePath: process.env.WORKPACK_BROWSER_PATH } });
const APP_VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version as string;
const errors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const messages: string[] = [];errors.set(page, messages);
  page.on('pageerror', error => messages.push(error.message));
  page.on('console', message => { if (message.type() === 'error') messages.push(message.text()); });
  await page.goto('/');
  await expect(page).toHaveTitle('WorkPack');
  await expect(page.getByRole('heading', { name: '월말 정산 업무 (예시)', exact: true })).toBeVisible();
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  await expect(page.getByText('디자인 미리보기', { exact: false }).first()).toBeVisible();
});
test.afterEach(async ({ page }) => {
  expect(errors.get(page)).toEqual([]);
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
});

async function ask(page: Page, question: string, expectedCount: number) {
  await page.getByLabel('질문 입력').fill(question);
  await page.getByRole('button', { name: '질문하기', exact: true }).last().click();
  await expect(page.getByText(`이전 질문 ${expectedCount}건`, { exact: true })).toBeVisible();
}

test('점검표는 담당자와 확인자를 입력해야 완료되고 편집·완료 취소를 보존한다', async ({ page }) => {
  const checklist = page.getByRole('region', { name: '인수인계 완료 점검표', exact: true });
  await expect(checklist).toContainText('0 / 4 완료');
  await checklist.getByRole('button', { name: '인계할 문서를 검토했습니다. 완료 확인', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '점검 항목 편집', exact: true });
  await expect(editor.getByRole('button', { name: '점검 항목 저장', exact: true })).toBeDisabled();
  await editor.getByLabel('담당자', { exact: true }).fill('합성 인계자');
  await editor.getByLabel('완료 확인자', { exact: true }).fill('합성 확인자');
  await editor.getByLabel('확인 내용·메모', { exact: true }).fill('문서 원본과 추출문을 직접 비교했습니다.');
  await editor.getByRole('button', { name: '점검 항목 저장', exact: true }).click();
  await expect(editor).toHaveCount(0);await expect(checklist).toContainText('1 / 4 완료');
  await expect(checklist).toContainText('확인자: 합성 확인자');
  await checklist.getByRole('button', { name: '인계할 문서를 검토했습니다. 수정', exact: true }).click();
  await editor.getByLabel('점검 항목', { exact: true }).fill('문서 원본과 추출문 대조 완료');
  await editor.getByRole('button', { name: '점검 항목 저장', exact: true }).click();
  await checklist.getByRole('button', { name: '문서 원본과 추출문 대조 완료 완료 취소', exact: true }).click();
  await expect(checklist).toContainText('0 / 4 완료');
  await page.getByRole('button', { name: '업무 자료', exact: true }).click();
  await page.getByRole('button', { name: '업무 홈', exact: true }).click();
  await expect(checklist).toContainText('문서 원본과 추출문 대조 완료');
  await expect(checklist).toContainText('0 / 4 완료');
  await page.screenshot({ path: '/tmp/workpack-evolution-checklist.png' });
});

test('앞선 질문에 이어 대화하고 기록에서 다시 열며 새 대화는 문맥을 분리한다', async ({ page }) => {
  await page.getByRole('button', { name: '검색·질문', exact: true }).click();
  await ask(page, '금액 차이', 1);
  await expect(page.getByText('앞선 질문에 이어 대화합니다.', { exact: true })).toBeVisible();
  await ask(page, '그중 예외는 어떻게 처리해?', 2);
  const trail = page.getByLabel('이어지는 대화 기록', { exact: true });
  await expect(trail).toContainText('금액 차이');
  await expect(page.getByText(/앞선 질문 ‘금액 차이’의 문맥을 이어/)).toBeVisible();
  await trail.scrollIntoViewIfNeeded();
  await page.screenshot({ path: '/tmp/workpack-evolution-conversation.png' });
  await page.getByRole('button', { name: '업무 홈', exact: true }).click();
  await page.getByRole('button', { name: '검색·질문', exact: true }).click();
  await page.getByText('이전 질문 2건', { exact: true }).click();
  await page.getByRole('list', { name: '이전 질문 목록' }).getByRole('button', { name: /그중 예외는 어떻게 처리해/ }).click();
  await expect(trail).toContainText('금액 차이');
  await page.getByRole('button', { name: '새 대화', exact: true }).click();
  await expect(trail).toHaveCount(0);await expect(page.getByText('새 대화로 질문합니다.', { exact: true })).toBeVisible();
  await ask(page, '거래처별 합계', 3);
  await expect(trail).toHaveCount(0);
});

test('저장 답변의 근거 교체를 표시하고 최신 근거로 다시 질문할 수 있다', async ({ page }) => {
  await page.getByRole('button', { name: '검색·질문', exact: true }).click();
  await ask(page, '금액 차이', 1);
  await expect(page.getByLabel('답변 근거 최신성')).toContainText('저장 당시의 근거가 유지되고 있습니다.');
  await page.getByRole('button', { name: '업무 자료', exact: true }).click();
  await page.getByRole('button', { name: /월말정산_절차.hwpx/ }).click();
  await page.getByRole('button', { name: '문서 교체', exact: true }).click();
  await page.getByRole('button', { name: '교체할 파일 선택', exact: true }).click();
  await expect(page.getByRole('heading', { name: '교체된_예시문서.txt', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '검색·질문', exact: true }).click();
  await page.getByText('이전 질문 1건', { exact: true }).click();
  await page.getByRole('list', { name: '이전 질문 목록' }).getByRole('button', { name: /금액 차이/ }).click();
  const freshness = page.getByLabel('답변 근거 최신성');
  await expect(freshness).toContainText('이 답변의 근거가 변경되었습니다.');
  await expect(freshness).toContainText('재검토 필요');
  await freshness.scrollIntoViewIfNeeded();
  await page.screenshot({ path: '/tmp/workpack-evolution-freshness.png' });
  await freshness.getByRole('button', { name: '최신 근거로 다시 질문', exact: true }).click();
  await expect(page.getByText('이전 질문 2건', { exact: true })).toBeVisible();
  await expect(page.getByLabel('이어지는 대화 기록')).toHaveCount(0);
});

test('폴더 변경 가져오기 후 검토 전에는 검색에서 제외하고 검토 뒤 반영한다', async ({ page }) => {
  await page.getByRole('button', { name: '업무 자료', exact: true }).click();
  const monitor = page.getByRole('region', { name: '문서 폴더 변경 확인', exact: true });
  await monitor.getByRole('button', { name: '폴더 연결', exact: true }).click();
  await expect(monitor).toContainText('합성 예시 문서 폴더');
  await expect(monitor).toContainText('변경 2건');
  const added = monitor.locator('li').filter({ has: page.getByText('폴더_새안내.txt', { exact: true }) });
  await added.getByRole('button', { name: '변경 가져오기', exact: true }).click();
  await expect(page.getByRole('button', { name: /폴더_새안내.txt/ })).toBeVisible();
  await page.getByRole('button', { name: '검색·질문', exact: true }).click();
  await ask(page, 'qzfolderdelta93', 1);
  await expect(page.getByText('찾은 근거가 없습니다.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '업무 자료', exact: true }).click();
  await page.getByRole('button', { name: /폴더_새안내.txt/ }).click();
  await expect(page.getByLabel('검토 전 추출문')).toHaveCount(1);
  await page.getByRole('button', { name: '담당자 수기 검토 완료', exact: true }).click();
  await page.getByRole('button', { name: '검색·질문', exact: true }).click();
  await ask(page, 'qzfolderdelta93', 2);
  await expect(page.getByLabel('원문 발췌')).toContainText('qzfolderdelta93');
  await page.getByRole('button', { name: '업무 자료', exact: true }).click();
  await monitor.getByRole('button', { name: '연결 해제', exact: true }).click();
  await expect(monitor.getByText('합성 예시 문서 폴더', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /폴더_새안내.txt/ })).toBeVisible();
  await page.screenshot({ path: '/tmp/workpack-evolution-folder.png' });
});

test('버전 비교는 처음 모두 미선택이며 선택한 추가·삭제만 확인 후 반영한다', async ({ page }) => {
  await page.getByRole('button', { name: '업무 이관', exact: true }).first().click();
  const comparison = page.getByRole('region', { name: '업무 버전 비교', exact: true });
  await comparison.getByLabel('비교할 파일의 암호').fill('synthetic-password');
  await comparison.getByRole('button', { name: '파일 선택·변경 비교', exact: true }).click();
  await expect(comparison).toContainText('합성 개정 비교입니다.');
  await expect(comparison.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(comparison.getByRole('button', { name: '선택 0건 반영', exact: true })).toBeDisabled();
  await comparison.getByRole('button', { name: '선택 0건 반영', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: '/tmp/workpack-evolution-comparison-preview.png' });
  await page.getByRole('button', { name: '업무 자료', exact: true }).click();
  await expect(page.getByRole('button', { name: /추가_인계문서.txt/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /깨진_파일.hwp/ })).toBeVisible();
  await page.getByRole('button', { name: '업무 이관', exact: true }).first().click();
  await comparison.getByLabel('비교할 파일의 암호').fill('synthetic-password');
  await comparison.getByRole('button', { name: '파일 선택·변경 비교', exact: true }).click();
  await expect(comparison.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await comparison.getByRole('checkbox', { name: '추가 문서 · 추가_인계문서.txt', exact: true }).check();
  await comparison.getByRole('checkbox', { name: '삭제 후보 문서 · 깨진_파일.hwp', exact: true }).check();
  await comparison.getByRole('button', { name: '선택 2건 반영', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: '선택한 항목 삭제 확인', exact: true });
  await expect(confirm).toContainText('깨진_파일.hwp');
  await confirm.getByRole('button', { name: '취소', exact: true }).click();
  await comparison.getByRole('button', { name: '선택 2건 반영', exact: true }).click();
  await confirm.getByRole('button', { name: '삭제 포함하여 반영', exact: true }).click();
  await expect(comparison).toContainText('선택한 변경을 반영했습니다.');
  await page.getByRole('button', { name: '업무 자료', exact: true }).click();
  await expect(page.getByRole('button', { name: /추가_인계문서.txt/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /깨진_파일.hwp/ })).toHaveCount(0);
  await page.getByRole('button', { name: /월말정산_절차.hwpx/ }).click();
  await expect(page.getByLabel('추출문', { exact: true })).not.toContainText('합성 개정: 검토자 확인 절차가 추가되었습니다.');
  await page.screenshot({ path: '/tmp/workpack-evolution-comparison.png' });
  await page.getByRole('button', { name: '설정', exact: true }).click();
  await expect(page.getByRole('region', { name: '프로그램 정보' })).toContainText(`버전 ${APP_VERSION}`);
});
