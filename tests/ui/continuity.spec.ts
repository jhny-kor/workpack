import { test, expect, type Locator, type Page } from '@playwright/test';

if (process.env.WORKPACK_BROWSER_PATH) test.use({ launchOptions: { executablePath: process.env.WORKPACK_BROWSER_PATH } });
const browserErrors = new WeakMap<Page, string[]>();
const koreaToday = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);

test.beforeEach(async ({ page }) => {
  const errors: string[] = []; browserErrors.set(page, errors);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/');
  await page.getByRole('button', { name: '원격협진 예시 불러오기', exact: true }).click();
  await expect(page.getByRole('heading', { name: /^원격협진.*합성 예시$/ })).toBeVisible();
});

test.afterEach(async ({ page }) => { expect(browserErrors.get(page)).toEqual([]); await expect(page.locator('vite-error-overlay')).toHaveCount(0); });

async function record(editor: Locator, reason: string) {
  await editor.getByLabel('기록자·검토자', { exact: true }).fill('합성 검토자');
  await editor.getByLabel('변경·확인 사유', { exact: true }).fill(reason);
}

test('원문과 내용 검토를 연결하고 검토 완료와 미결 해결은 분리하여 보존한다', async ({ page }) => {
  await page.getByRole('button', { name: '인수인계서', exact: true }).click();
  await page.getByRole('button', { name: '항목 추가', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '인수인계 항목 추가' });
  await editor.getByLabel('항목 구분').selectOption('issue');
  await editor.getByLabel('항목 제목').fill('합성 현안 · 승인 경로 확인');
  await editor.getByLabel('인수인계 내용').fill('승인 경로가 다른 두 원본을 확인한 뒤 담당자에게 질문합니다.');
  await editor.getByLabel('담당·확인할 사람').fill('합성 담당자');
  await editor.getByLabel('내용 검토 상태').selectOption('reviewed');
  await editor.getByRole('group', { name: '연결 근거', exact: true }).getByRole('checkbox').first().check();
  await record(editor, '근거를 읽었으나 담당자 답변은 아직 받지 못했습니다.');
  await editor.getByRole('button', { name: '항목 저장', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const item = page.locator('.continuity-review-item').filter({ has: page.getByRole('heading', { name: '합성 현안 · 승인 경로 확인', exact: true }) });
  await expect(item).toContainText('검토 완료');
  await expect(item).toContainText('미결 유지');
  await item.getByRole('button', { name: '원문 근거 확인', exact: true }).click();
  await expect(page.getByRole('complementary', { name: '원문 근거', exact: true }).locator('blockquote')).not.toBeEmpty();
  await page.getByRole('button', { name: '검토 기록', exact: true }).click();
  const history = page.getByRole('dialog', { name: '수정·검토 기록', exact: true });
  await expect(history).toContainText('합성 검토자');
  await expect(history).toContainText('근거를 읽었으나 담당자 답변은 아직 받지 못했습니다.');
  const review = history.locator('article').filter({ hasText: '근거를 읽었으나 담당자 답변은 아직 받지 못했습니다.' });
  await review.getByText('변경 전·후', { exact: true }).click();
  await expect(review.locator('pre').last()).toContainText('합성 현안 · 승인 경로 확인');
  await history.getByRole('button', { name: '닫기', exact: true }).click();
  await page.getByRole('button', { name: '업무 홈', exact: true }).click();
  await page.getByRole('button', { name: '인수인계서', exact: true }).click();
  await expect(item).toContainText('미결 유지');
  await page.screenshot({ path: '/tmp/workpack-continuity-handover.png', fullPage: true });
});

test('월 단위 기한을 날짜 격자에 추정 배치하지 않으며 날짜를 확정하면 목록·월간·연간에 같은 일정을 표시한다', async ({ page }) => {
  const today = koreaToday();
  await page.getByRole('button', { name: '업무 달력', exact: true }).click();
  await page.getByRole('button', { name: '일정 추가', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '업무 일정 추가', exact: true });
  await editor.getByLabel('일정 제목').fill('합성 일정 · 월 단위 검토');
  await editor.getByLabel('일정 담당자').fill('합성 담당자');
  await editor.getByLabel('기한 정확도', { exact: true }).selectOption('month');
  await editor.getByLabel('해당 월', { exact: true }).fill(today.slice(0, 7));
  await editor.getByLabel('기한 근거·확인할 내용').fill('월만 알려져 있으며 일자는 담당자 확인 필요');
  await editor.getByLabel('해야 할 일·완료 조건').fill('확정 날짜를 확인하고 검토본을 남깁니다.');
  await record(editor, '원문에 월만 표시되어 있습니다.');
  await editor.getByRole('button', { name: '일정 저장', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const undated = page.getByRole('region', { name: '날짜 미정·기준일 필요 일정', exact: true });
  await expect(undated).toContainText('합성 일정 · 월 단위 검토');
  await page.getByRole('tab', { name: '월간', exact: true }).click();
  await expect(page.locator('.continuity-calendar')).not.toContainText('합성 일정 · 월 단위 검토');
  await undated.locator('article').filter({ hasText: '합성 일정 · 월 단위 검토' }).getByRole('button', { name: '근거·할 일 확인', exact: true }).click();
  const update = page.getByRole('dialog', { name: '업무 일정 수정·검토', exact: true });
  await update.getByLabel('기한 정확도', { exact: true }).selectOption('date');
  await update.getByLabel('기한 날짜', { exact: true }).fill(today);
  await record(update, '담당자 확인 후 오늘로 확정했습니다.');
  await update.getByRole('button', { name: '일정 저장', exact: true }).click();
  await expect(update).toHaveCount(0);
  await expect(undated).not.toContainText('합성 일정 · 월 단위 검토');
  await expect(page.locator('.continuity-calendar')).toContainText('합성 일정 · 월 단위 검토');
  await page.getByRole('button', { name: new RegExp('^' + today + ' 일정') }).click();
  await expect(page.locator('.continuity-day-detail')).toContainText('합성 일정 · 월 단위 검토');
  await page.getByRole('tab', { name: '연간', exact: true }).click();
  await expect(page.getByRole('region', { name: '연간 업무 일정' })).toContainText('합성 일정 · 월 단위 검토');
  await page.getByRole('tab', { name: '목록', exact: true }).click();
  await expect(page.getByRole('region', { name: '업무 일정 목록' })).toContainText('합성 일정 · 월 단위 검토');
  await page.screenshot({ path: '/tmp/workpack-continuity-calendar.png', fullPage: true });
});

test('마일스톤은 결과물·완료 조건·확인자를 명시해야 완료되며 앞 단계 미완료 경고를 남긴다', async ({ page }) => {
  await page.getByRole('button', { name: '마일스톤', exact: true }).click();
  await page.getByRole('button', { name: '단계 추가', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '마일스톤 추가', exact: true });
  await editor.getByLabel('단계 이름').fill('합성 단계 · 최종 확인');
  await editor.getByLabel('단계 담당자').fill('합성 담당자');
  await editor.getByRole('group', { name: '선행 단계', exact: true }).getByRole('checkbox').last().check();
  await editor.getByLabel('단계 상태').selectOption('done');
  await record(editor, '결과물과 조건을 확인했습니다.');
  await editor.getByRole('button', { name: '단계 저장', exact: true }).click();
  await expect(editor).toBeVisible(); // Native required fields block a premature completion.
  await editor.getByLabel('산출물·확인 기록').fill('합성 최종 검토본');
  await editor.getByLabel('완료 조건').fill('담당자가 검토본 내용과 근거를 비교했습니다.');
  await editor.getByLabel('완료 확인자').fill('합성 확인자');
  await editor.getByRole('button', { name: '단계 저장', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const stage = page.locator('.continuity-stage').filter({ has: page.getByRole('heading', { name: '합성 단계 · 최종 확인', exact: true }) });
  await expect(stage).toContainText('합성 확인자');
  await expect(stage).toContainText('선행 단계가 완료되지 않았습니다.');
  await expect(stage).toContainText('합성 최종 검토본');
  await page.screenshot({ path: '/tmp/workpack-continuity-milestones.png', fullPage: true });
});

test('후임 수신 확인은 파일 저장·전달과 분리하고 읽음 및 미결 확인 뒤 직접 기록한다', async ({ page }) => {
  await page.getByRole('button', { name: '후임자', exact: true }).click();
  await expect(page.getByText('이어받은 뒤, 먼저 할 일', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '이어받은 업무', exact: true }).click();
  const received = page.getByRole('button', { name: '인수 확인 기록', exact: true });
  await expect(received).toBeDisabled();
  await page.getByLabel('전달·인수 기록자').fill('합성 후임자');
  await page.getByLabel('필요 권한 상태').selectOption('requested');
  await page.getByRole('checkbox', { name: '인수인계서와 필요한 원본 자료를 직접 열어 읽었습니다', exact: true }).check();
  await expect(received).toBeDisabled();
  const issues = page.locator('.continuity-issue-check input[type=checkbox]');
  for (const issue of await issues.all()) await issue.check();
  await received.click();
  await expect(page.getByText('인수 확인을 기록했습니다. 미결사항은 해결 상태로 바뀌지 않습니다.', { exact: true })).toBeVisible();
  const state = page.locator('.continuity-receipt-states');
  await expect(state).toContainText('합성 후임자');
  await expect(state.locator('>div').nth(0)).toContainText('아직 기록되지 않았습니다.');
  await expect(state.locator('>div').nth(1)).toContainText('아직 기록되지 않았습니다.');
  await page.getByRole('button', { name: '전달 기록 남기기', exact: true }).click();
  await expect(state.locator('>div').nth(1)).toContainText('합성 후임자');
  await page.screenshot({ path: '/tmp/workpack-continuity-receiver.png', fullPage: true });
});

test('합성 AI 미리보기는 현재 내용을 먼저 보존하고 선택한 제안만 반영한다', async ({ page }) => {
  await page.getByRole('button', { name: '설정', exact: true }).click();
  await page.getByLabel('사내 API 주소', { exact: true }).fill('http://127.0.0.1:1234/v1');
  await page.getByLabel('채팅 모델 ID', { exact: true }).fill('synthetic-continuity-model');
  await page.getByRole('button', { name: '설정 저장', exact: true }).click();
  await expect(page.getByText('설정을 저장했습니다.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '인수인계서', exact: true }).click();
  const initialCount = await page.locator('.continuity-review-item').count();
  const content = await page.locator('.continuity-review-item .continuity-text').first().innerText();
  const ai = page.locator('.continuity-ai');
  await ai.getByText('선택한 자료로 AI 초안 만들기', { exact: true }).click();
  await ai.getByRole('checkbox').first().check();
  await ai.getByRole('button', { name: '출처 있는 초안 제안', exact: true }).click();
  await page.getByRole('button', { name: '작업 취소', exact: true }).click();
  await expect(page.getByText('작업을 취소했습니다. 다시 실행할 수 있습니다.', { exact: true })).toBeVisible();
  await expect(ai.getByRole('button', { name: '출처 있는 초안 제안', exact: true })).toBeEnabled();
  await expect(page.getByRole('dialog', { name: 'AI 초안 변경 비교', exact: true })).toHaveCount(0);
  await expect(page.locator('.continuity-review-item')).toHaveCount(initialCount);
  await expect(page.locator('.continuity-review-item .continuity-text').first()).toHaveText(content);
  await ai.getByRole('button', { name: '출처 있는 초안 제안', exact: true }).click();
  const comparison = page.getByRole('dialog', { name: 'AI 초안 변경 비교', exact: true });
  await expect(comparison).toContainText('실제 AI를 실행하지 않았으며');
  await expect(comparison.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(comparison.getByRole('button', { name: '선택한 제안 반영', exact: true })).toBeDisabled();
  await expect(page.locator('.continuity-review-item')).toHaveCount(initialCount);
  await expect(page.locator('.continuity-review-item .continuity-text').first()).toHaveText(content);
  await comparison.getByRole('checkbox').first().check();
  const proposedTitle = await comparison.locator('.continuity-proposals article b').first().innerText();
  await comparison.getByRole('button', { name: '선택한 제안 반영', exact: true }).click();
  await expect(comparison).toHaveCount(0);
  await expect(page.locator('.continuity-review-item')).toHaveCount(initialCount + 1);
  await expect(page.locator('.continuity-review-item .continuity-text').first()).toHaveText(content);
  await expect(page.getByRole('heading', { name: proposedTitle, exact: true })).toBeVisible();
  await page.screenshot({ path: '/tmp/workpack-continuity-selected-proposal.png', fullPage: true });
});

test('일반 창·125퍼센트 상당 창·좁은 창에서도 메뉴와 주 작업을 사용할 수 있다', async ({ page }) => {
  for (const [width, height] of [[1366, 768], [1093, 614], [900, 650], [760, 820]]) {
    await page.setViewportSize({ width, height });
    const menu = page.getByRole('button', { name: '메뉴 열기', exact: true });
    if (await menu.isVisible()) await menu.click();
    await page.getByRole('button', { name: '업무 달력', exact: true }).click();
    await expect(page.getByRole('heading', { name: '업무 달력', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole('button', { name: '일정 추가', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '업무 일정 추가', exact: true })).toBeVisible();
    await page.getByRole('dialog', { name: '업무 일정 추가', exact: true }).getByRole('button', { name: '취소', exact: true }).click();
    await page.screenshot({ path: `/tmp/workpack-continuity-${width}x${height}.png`, fullPage: true });
  }
});
