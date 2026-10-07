import { expect, test } from '@playwright/test';
import type { AppSettings, ConnectionCheck, WorkPackApi } from '../../src/shared/contracts';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const modulePath = '/src/renderer/preview.ts';
    const api = import(modulePath).then(module => {
      const instance = module.createPreviewApi() as WorkPackApi;
      const bootstrap = instance.bootstrap.bind(instance), save = instance.saveSettings.bind(instance);
      let current: AppSettings | undefined, check: ConnectionCheck = { state: 'unverified' }, cancelled = false;
      const signature = (s: AppSettings) => JSON.stringify([s.baseUrl, s.model, s.caPath ?? '']);
      instance.bootstrap = async () => { const result = await bootstrap(); current ??= { ...result.settings, baseUrl:'https://synthetic.local/v1',model:'synthetic-model' }; return { ...result, settings: { ...current, hasApiKey: true, connectionCheck: check } }; };
      instance.saveSettings = async input => { if (!current || signature(input) !== signature(current) || input.apiKey) check = { state: 'unverified' }; current = input; return { ...(await save(input)), hasApiKey: true, connectionCheck: check }; };
      instance.testConnection = async input => {
        check = { state: 'unverified' }; cancelled = false;
        await new Promise(resolve => setTimeout(resolve, input.model === 'slow-fixture' ? 1600 : 150));
        if (cancelled) throw new Error('작업을 취소했습니다.');
        const failed = input.model === 'failure-fixture';
        if (current && signature(input) === signature(current)) check = { state: failed ? 'failed' : 'verified', checkedAt: new Date().toISOString() };
        if (failed) throw new Error('합성 연결 실패');
        return { ok: true, message: '합성 연결 검사 성공', models: [] };
      };
      instance.getOperation = async () => ({ kind: 'connection', status: cancelled ? 'cancelled' : 'running', completed: 0 });
      instance.cancelOperation = async () => { cancelled = true; check = { state: 'unverified' }; };
      return instance;
    });
    window.workpack = new Proxy({} as WorkPackApi, { get: (_target, key) => (...args: unknown[]) => api.then(instance => (instance[key as keyof WorkPackApi] as (...values: unknown[]) => unknown)(...args)) });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '월말 정산 업무 (예시)', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '설정', exact: true }).click();
});

test('연결 성공을 하단에 반영하고 저장·화면 전환 후 유지하며 키 변경·재시작은 미확인으로 바꾼다', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await expect(page.locator('.ai-state')).toContainText('연결 미확인');
  await page.getByRole('button', { name: '연결 테스트', exact: true }).click();
  await expect(page.locator('.ai-state')).toContainText('연결 확인됨');
  await page.getByRole('button', { name: '설정 저장', exact: true }).click();
  await page.getByRole('button', { name: '업무 홈', exact: true }).click();
  await expect(page.locator('.ai-state')).toContainText('연결 확인됨');
  await page.getByRole('button', { name: '설정', exact: true }).click();
  await page.getByLabel('개인 API 키 (선택)', { exact: true }).fill('synthetic-new-key');
  await page.getByRole('button', { name: '설정 저장', exact: true }).click();
  await expect(page.locator('.ai-state')).toContainText('연결 미확인');
  await page.getByRole('button', { name: '연결 테스트', exact: true }).click();
  await expect(page.locator('.ai-state')).toContainText('연결 확인됨');
  await page.screenshot({ path: '/tmp/workpack-connection-confirmed.png' });
  await expect(page).toHaveTitle('WorkPack');
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  expect(errors).toEqual([]);
  await page.reload();
  await expect(page.locator('.ai-state')).toContainText('연결 미확인');
});

test('저장한 접속 정보의 실패는 하단에 표시하고 취소는 연결 성공으로 취급하지 않는다', async ({ page }) => {
  await page.getByLabel('채팅 모델 ID', { exact: true }).fill('failure-fixture');
  await page.getByRole('button', { name: '설정 저장', exact: true }).click();
  await page.getByRole('button', { name: '연결 테스트', exact: true }).click();
  await expect(page.locator('.ai-state')).toContainText('연결 확인 실패');
  await page.getByLabel('채팅 모델 ID', { exact: true }).fill('slow-fixture');
  await page.getByRole('button', { name: '설정 저장', exact: true }).click();
  await page.getByRole('button', { name: '연결 테스트', exact: true }).click();
  await page.getByRole('button', { name: '작업 취소', exact: true }).click();
  await expect(page.locator('.ai-state')).toContainText('연결 미확인');
  await expect(page.locator('.ai-state')).not.toContainText('연결 확인됨');
});
