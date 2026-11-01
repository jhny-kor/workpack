import {test,expect,type Page} from '@playwright/test';
import type { Bootstrap, PackageOpenRequest, WorkPackApi } from '../../src/shared/contracts';
import { readFileSync } from 'node:fs';
const APP_VERSION = JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')).version as string;

/** 실제 파일·API 없이 preload 계약과 재시작을 재현하는 테스트 전용 브리지입니다. */
async function fixtureBridge(page: Page, options: { setup?: boolean; pending?: boolean; passwordDoc?: boolean; lateReply?: boolean } = {}) {
  await page.addInitScript(opts => {
    const fixture = window as unknown as { fixtureState: { keySaves: number; passwordAttempts: number; lastRequest?: string } };
    fixture.fixtureState = { keySaves: 0, passwordAttempts: 0 };
    let pending: PackageOpenRequest[] = opts.pending ? [{ id: 'pending-1', name: '받은_업무.workpack' }] : [];
    window.workpackEvents = { onPackageOpen(callback) { const listener = (event: Event) => { const item = (event as CustomEvent<PackageOpenRequest>).detail; pending.push(item); callback(item); }; window.addEventListener('fixture-package-open', listener); return () => window.removeEventListener('fixture-package-open', listener); } };
    const modulePath = '/src/renderer/preview.ts';
    const api = import(modulePath).then(module => {
      const preview = module.createPreviewApi() as WorkPackApi;
      const originalBootstrap = preview.bootstrap.bind(preview);
      const originalSave = preview.saveSettings.bind(preview);
      const originalGet = preview.getWork.bind(preview);
      const originalRetry = preview.retryDocument.bind(preview);
      const originalImport = preview.importWork.bind(preview);
      let unlocked = false;
      preview.bootstrap = async () => { const result: Bootstrap = await originalBootstrap(); if (opts.setup) result.settings = { ...result.settings, setupComplete: false, setupStep: 2, ...JSON.parse(sessionStorage.getItem('fixture-settings') ?? '{}') }; return { ...result, pendingPackages: [...pending] }; };
      preview.saveSettings = async input => { if (input.apiKey) fixture.fixtureState.keySaves++; const result = await originalSave(input); if (opts.setup) sessionStorage.setItem('fixture-settings', JSON.stringify(result)); return result; };
      preview.getWork = async id => { const result = await originalGet(id); if (opts.passwordDoc && !unlocked) Object.assign(result.documents[0], { status: 'failed', errorCode: 'password-required', error: '암호가 필요한 문서입니다.', markdown: '' }); return result; };
      preview.retryDocument = async (id, documentId, input) => { if (opts.passwordDoc) { fixture.fixtureState.passwordAttempts++; if (input?.password !== 'synthetic-doc-password') throw new Error('문서 암호가 올바르지 않습니다.'); unlocked = true; } return originalRetry(id, documentId, input); };
      preview.importWork = async (password, requestId) => { fixture.fixtureState.lastRequest = requestId; if (password !== 'synthetic-package-password') throw new Error('파일 암호가 올바르지 않습니다.'); const result = await originalImport(password, requestId); pending = pending.filter(item => item.id !== requestId); return result; };
      preview.dismissPackage = async id => { pending = pending.filter(item => item.id !== id); };
      if (opts.lateReply) preview.ask = async () => { await new Promise(resolve => setTimeout(resolve, 700)); return { mode: 'ai', text: '취소 뒤 도착한 오래된 답변', citations: [], gaps: [] }; };
      return preview;
    });
    window.workpack = new Proxy({} as WorkPackApi, { get: (_target, key) => (...args: unknown[]) => api.then(instance => (instance[key as keyof WorkPackApi] as (...values: unknown[]) => unknown)(...args)) });
  }, options);
  await page.reload();
}
test.beforeEach(async({page})=>{await page.goto('/');await expect(page.getByRole('heading',{name:'월말 정산 업무 (예시)',exact:true})).toBeVisible();});

test('개발자 정보가 작은 창의 앱 상단과 설정 및 첫 설정에 표시된다', async ({ page }) => {
  const failures: string[] = [];
  page.on('pageerror', error => failures.push(error.message));
  page.on('console', message => { if(message.type()==='error') failures.push(message.text()); });
  await expect(page).toHaveTitle('WorkPack');
  await page.setViewportSize({ width: 900, height: 650 });
  const credit = page.locator('.developer-credit');
  const icon = page.locator('.titlebar img.logo');
  await expect(icon).toBeVisible();
  await expect.poll(() => icon.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(credit).toHaveText('개발자 · SSIS 김대리');
  const box = await credit.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x + box!.width).toBeLessThanOrEqual(900);
  await page.getByRole('button', { name: '설정', exact: true }).click();
  const info = page.getByRole('region', { name: '프로그램 정보' });
  await expect(info).toContainText('SSIS 김대리');
  await expect(info).toContainText(`버전 ${APP_VERSION}`);
  await page.screenshot({path:'/tmp/workpack-developer-credit.png'});
  await page.getByRole('button', { name: '첫 실행 화면 보기', exact: true }).click();
  await expect(page.getByRole('heading', { name: '구성요소 확인', exact: true })).toBeVisible();
  await expect(credit).toBeVisible();
  await expect(credit).toHaveText('개발자 · SSIS 김대리');
  await expect.poll(() => icon.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  expect(failures).toEqual([]);
});
test('완료한 질문은 업무별 이전 질문 목록에서 화면 전환 후 다시 열 수 있다', async ({ page }) => {
  const errors: string[] = [];page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '검색·질문', exact: true }).click();
  await page.getByLabel('질문 입력').fill('금액 차이');
  await page.getByRole('button', { name: '질문하기', exact: true }).last().click();
  await expect(page.getByText('이전 질문 1건', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '업무 홈', exact: true }).click();
  await page.getByRole('button', { name: '검색·질문', exact: true }).click();
  await page.getByText('이전 질문 1건', { exact: true }).click();
  await page.getByRole('list', { name: '이전 질문 목록' }).getByRole('button', { name: /금액 차이/ }).click();
  await expect(page.getByLabel('원문 발췌')).toBeVisible();
  await expect(page.getByText(/에 저장한 답변입니다/)).toBeVisible();
  await page.screenshot({ path: '/tmp/workpack-question-history.png' });
  expect(errors).toEqual([]);
});
test('업무 삭제는 이름 확인과 취소를 지원하고 마지막 삭제 후 새 업무 등록으로 돌아간다', async ({ page }) => {
  const errors: string[] = [];page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await expect(page).toHaveTitle('WorkPack');
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  await page.getByRole('button', { name: '업무 삭제', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: '업무 삭제 확인' });
  await expect(dialog.getByRole('button', { name: '영구 삭제' })).toBeDisabled();
  await dialog.getByLabel('삭제할 업무 이름').fill('다른 이름');
  await expect(dialog.getByRole('button', { name: '영구 삭제' })).toBeDisabled();
  await dialog.getByRole('button', { name: '취소' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('heading', { name: '월말 정산 업무 (예시)', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '업무 삭제', exact: true }).click();
  dialog = page.getByRole('dialog', { name: '업무 삭제 확인' });
  await dialog.getByLabel('삭제할 업무 이름').fill('월말 정산 업무 (예시)');
  await expect(dialog.getByRole('button', { name: '영구 삭제' })).toBeEnabled();
  await page.screenshot({ path: '/tmp/workpack-work-delete-confirm.png' });
  await dialog.getByRole('button', { name: '영구 삭제' }).click();
  await expect(page.getByRole('heading', { name: '월말 정산 업무 (예시)', exact: true })).not.toBeVisible();
  await expect(page.getByLabel('업무 이름', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
test('업무 삭제 후 남아 있는 다른 업무를 선택한다', async ({ page }) => {
  await page.getByRole('button', { name: '업무 복제', exact: true }).click();
  await page.getByRole('dialog', { name: '업무 복제 확인' }).getByRole('button', { name: '업무 복제 확인', exact: true }).click();
  await expect(page.getByRole('heading', { name: '월말 정산 업무 (예시) (복사본)', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '업무 삭제', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '업무 삭제 확인' });
  await dialog.getByLabel('삭제할 업무 이름').fill('월말 정산 업무 (예시) (복사본)');
  await dialog.getByRole('button', { name: '영구 삭제' }).click();
  await expect(page.getByRole('heading', { name: '월말 정산 업무 (예시)', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: '월말 정산 업무 (예시) (복사본)', exact: true })).toHaveCount(0);
});
test('시안 화면·검색 근거와 원문을 연결한다',async({page})=>{
  await expect(page.getByText('디자인 미리보기 · 예시 데이터',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'검색·질문',exact:true}).click();await page.getByLabel('질문 입력').fill('금액 차이');await page.getByRole('button',{name:'질문하기',exact:true}).last().click();
  await expect(page.getByText('키워드 검색 결과 · AI 답변 아님',{exact:true})).toBeVisible();await expect(page.getByLabel('원문 발췌')).toBeVisible();
});
test('문서를 수기 검토하고 마스킹된 추출문을 표시한다',async({page})=>{
  await page.getByRole('button',{name:'업무 자료',exact:true}).click();await page.getByRole('button',{name:/시스템_접속안내.docx/}).click();
  await page.getByText('이 PC에서 추출문 검토하기',{exact:true}).click();await expect(page.getByLabel('검토 전 추출문')).toContainText('예시-합성-비밀값-0000');
  await page.getByLabel('가려야 할 값 (한 줄에 하나)').fill('예시-합성-비밀값-0000');await page.getByRole('button',{name:'값 가리고 검토 완료',exact:true}).click();await expect(page.getByLabel('추출문',{exact:true})).not.toContainText('예시-합성-비밀값-0000');
});
test('새 매뉴얼 저장 후 같은 항목을 승인·출력한다',async({page})=>{
  await page.getByRole('button',{name:'상황별 매뉴얼',exact:true}).click();await page.getByRole('button',{name:'새 매뉴얼',exact:true}).click();const editor=page.getByRole('region',{name:'매뉴얼 편집'});
  await editor.getByLabel('제목',{exact:true}).fill('테스트 매뉴얼');await editor.getByLabel('적용 상황',{exact:true}).fill('합성 상황');await editor.getByLabel('본문',{exact:true}).fill('담당자에게 확인한다.');await editor.getByRole('button',{name:'저장',exact:true}).click();
  await expect(editor.getByRole('button',{name:'MD 출력',exact:true})).toBeEnabled();await editor.getByLabel('승인자',{exact:true}).fill('합성 검토자');await editor.getByRole('button',{name:'승인으로 저장',exact:true}).click();
  await expect(page.getByRole('list',{name:'매뉴얼 목록'}).getByRole('button',{name:/테스트 매뉴얼/})).toHaveCount(1);await expect(editor.getByText('승인됨',{exact:true})).toBeVisible();
});
test('미리보기 금고는 실제 입력 비밀값을 보관하지 않는다',async({page})=>{
  await page.getByRole('button',{name:'계정·인증정보',exact:true}).click();await page.getByLabel('시스템',{exact:true}).fill('합성 테스트 시스템');await page.getByLabel('계정',{exact:true}).fill('synthetic-user');await page.getByLabel('비밀값',{exact:true}).fill('do-not-retain-input-secret');await page.getByRole('button',{name:'저장',exact:true}).click();const item=page.getByRole('list',{name:'계정 목록'}).locator('li').filter({hasText:'합성 테스트 시스템'});await item.getByRole('button',{name:'비밀값 조회',exact:true}).click();await expect(item).toContainText('예시-합성-비밀값');await expect(item).not.toContainText('do-not-retain-input-secret');await item.getByRole('button',{name:'숨기기',exact:true}).click();await expect(item.getByLabel('숨김')).toBeVisible();
});
test('새 업무 진입과 최소 창 크기에서 탐색이 가능하다',async({page})=>{
  await page.setViewportSize({width:900,height:650});await page.getByRole('button',{name:'새 업무 / 가져오기',exact:true}).click();await page.getByLabel('업무 이름',{exact:true}).fill('새 합성 업무');await page.getByRole('button',{name:'새 업무 만들기',exact:true}).click();await expect(page.getByRole('heading',{name:'새 합성 업무',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'업무 이관',exact:true}).first()).toBeVisible();
});
test('업무를 바꾸면 이전 업무의 질문과 결과를 지운다',async({page})=>{
  await page.getByRole('button',{name:'새 업무 / 가져오기',exact:true}).click();await page.getByLabel('업무 이름',{exact:true}).fill('별도 합성 업무');await page.getByRole('button',{name:'새 업무 만들기',exact:true}).click();await expect(page.getByRole('heading',{name:'별도 합성 업무',exact:true})).toBeVisible();
  await page.getByRole('combobox',{name:'현재 업무'}).selectOption({label:'월말 정산 업무 (예시)'});await expect(page.getByRole('heading',{name:'월말 정산 업무 (예시)',exact:true})).toBeVisible();await page.getByRole('button',{name:'검색·질문',exact:true}).click();await page.getByLabel('질문 입력').fill('금액 차이');await page.getByRole('button',{name:'질문하기',exact:true}).last().click();await expect(page.getByLabel('원문 발췌')).toBeVisible();
  await page.getByRole('combobox',{name:'현재 업무'}).selectOption({label:'별도 합성 업무'});await expect(page.getByLabel('질문 입력')).toHaveValue('');await expect(page.getByLabel('원문 발췌')).toHaveCount(0);
});
test('업무 정보와 단계 순서를 편집하고 누락 정보 질문을 중복 없이 만든다',async({page})=>{
  await page.getByRole('button',{name:'업무 정보 편집',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'업무 정보·수행 순서 편집'});
  await dialog.getByLabel('입력 자료',{exact:true}).fill('민원 신청서');
  await dialog.getByLabel('산출물',{exact:true}).fill('처리 결과 통지서');
  await dialog.getByLabel('사용 시스템',{exact:true}).first().fill('사내 접수 시스템');
  const first=dialog.getByRole('region',{name:'1단계 편집',exact:true});
  await first.getByLabel('단계 이름',{exact:true}).fill('신청 접수');
  await first.getByRole('button',{name:'아래로',exact:true}).click();
  await dialog.getByRole('button',{name:'단계 추가',exact:true}).click();
  await dialog.getByRole('region',{name:'5단계 편집',exact:true}).getByLabel('단계 이름',{exact:true}).fill('종료 점검');
  await dialog.getByRole('button',{name:'업무 정보 저장',exact:true}).click();
  await expect(dialog).toHaveCount(0);await expect(page.getByText('민원 신청서',{exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'신청 접수',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'새 업무 / 가져오기',exact:true}).click();await page.getByLabel('업무 이름',{exact:true}).fill('빈 업무');await page.getByRole('button',{name:'새 업무 만들기',exact:true}).click();
  await page.getByRole('button',{name:'누락 정보 질문 만들기',exact:true}).click();await expect(page.getByRole('heading',{name:'추가 확인',exact:true})).toBeVisible();
  const count=await page.getByRole('list',{name:'확인 항목 목록'}).locator('li').count();expect(count).toBeGreaterThan(0);
  await page.getByRole('button',{name:'업무 홈',exact:true}).click();await page.getByRole('button',{name:'누락 정보 질문 만들기',exact:true}).click();await expect(page.getByRole('list',{name:'확인 항목 목록'}).locator('li')).toHaveCount(count);
});
test('문서 재시도·교체·삭제와 폴더 추가를 확인 절차로 수행한다',async({page})=>{
  await page.getByRole('button',{name:'업무 자료',exact:true}).click();await page.getByRole('button',{name:/깨진_파일.hwp/}).click();await page.getByRole('button',{name:'처리 다시 시도',exact:true}).click();
  await expect(page.getByRole('button',{name:'담당자 수기 검토 완료',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'문서 교체',exact:true}).click();await page.getByRole('button',{name:'교체할 파일 선택',exact:true}).click();await expect(page.getByRole('heading',{name:'교체된_예시문서.txt',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'담당자 수기 검토 완료',exact:true}).click();await expect(page.getByText(/문서 검토 후 자동 색인 동작 예시/).first()).toBeVisible();
  await page.getByRole('button',{name:'문서 삭제',exact:true}).click();await page.getByRole('button',{name:'삭제 확인',exact:true}).click();await expect(page.getByRole('button',{name:/교체된_예시문서.txt/})).toHaveCount(0);
  await page.getByRole('button',{name:'폴더 추가',exact:true}).click();await expect(page.getByRole('button',{name:/예시_폴더문서.txt/})).toBeVisible();
});
test('담당자 확인 답변 출처는 문서함이 아니라 실제 답변으로 이동한다',async({page})=>{
  await page.getByRole('button',{name:'추가 확인',exact:true}).click();await page.getByRole('button',{name:'새 질문',exact:true}).click();
  const form=page.getByRole('form',{name:'추가 확인 편집'});await form.getByLabel('질문',{exact:true}).fill('보라색 접수함 확인 방법');await form.getByLabel('담당자',{exact:true}).fill('합성 검토자');await form.getByLabel('답변',{exact:true}).fill('보라색 접수함은 검토자가 확인한다.');await form.getByLabel('상태',{exact:true}).selectOption('reviewed');await form.getByRole('button',{name:'저장',exact:true}).click();
  await page.getByRole('button',{name:'검색·질문',exact:true}).click();await page.getByLabel('질문 입력').fill('보라색 접수함');await page.getByRole('button',{name:'질문하기',exact:true}).last().click();await page.getByRole('button',{name:'확인 답변에서 보기',exact:true}).click();
  await expect(page.getByRole('heading',{name:'추가 확인',exact:true})).toBeVisible();await expect(page.getByLabel('답변',{exact:true})).toHaveValue('보라색 접수함은 검토자가 확인한다.');
});
test('매뉴얼 양식·선택 근거·출력 미리보기와 실제 매뉴얼 출처를 연결한다',async({page})=>{
  await page.getByRole('button',{name:'상황별 매뉴얼',exact:true}).click();
  const generation=page.getByRole('region',{name:'AI 초안 만들기'});await generation.getByLabel('초안 양식',{exact:true}).selectOption('outage');await expect(generation.getByLabel('초안 양식',{exact:true}).locator('option')).toHaveCount(8);
  await generation.getByLabel('제목',{exact:true}).fill('청록색 장애 대응');await generation.getByRole('checkbox',{name:'문서 · 월말정산_절차.hwpx',exact:true}).check();await generation.getByRole('button',{name:'초안 생성',exact:true}).click();
  const editor=page.getByRole('region',{name:'매뉴얼 편집'});await expect(editor.getByLabel('매뉴얼 양식',{exact:true})).toHaveValue('outage');await expect(editor.getByRole('region',{name:'매뉴얼 근거'})).toContainText('월말정산_절차.hwpx');
  await editor.getByRole('button',{name:'HWPX 변환 검사·미리보기',exact:true}).click();await expect(editor.getByRole('region',{name:'출력 미리보기'})).toContainText('실제 HWPX 변환 검사는 데스크톱 앱');
  await editor.getByLabel('승인자',{exact:true}).fill('합성 검토자');await editor.getByRole('button',{name:'승인으로 저장',exact:true}).click();await expect(editor.getByText('승인됨',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'검색·질문',exact:true}).click();await page.getByLabel('질문 입력').fill('청록색 장애 대응');await page.getByRole('button',{name:'질문하기',exact:true}).last().click();await page.getByRole('button',{name:'매뉴얼에서 보기',exact:true}).click();await expect(page.getByRole('region',{name:'매뉴얼 편집'}).getByLabel('제목',{exact:true})).toHaveValue('청록색 장애 대응');
});
test('인증서 파일은 메타데이터만 표시하며 저장·삭제 전에 확인한다',async({page})=>{
  await page.getByRole('button',{name:'계정·인증정보',exact:true}).click();await page.getByLabel('시스템',{exact:true}).fill('인증서 보관 시스템');await page.getByLabel('만료일 (선택)',{exact:true}).fill('2028-01-31');await page.getByRole('checkbox',{name:'이 PC에 종속된 인증정보',exact:true}).check();await page.getByRole('button',{name:'저장',exact:true}).click();
  const item=page.getByRole('list',{name:'계정 목록'}).locator('li').filter({has:page.getByText('인증서 보관 시스템',{exact:true})}).first();await expect(item).toContainText('2028. 1. 31.');await expect(item).toContainText('이 PC에 종속된 인증정보');
  await item.getByRole('button',{name:'인증서 파일 첨부',exact:true}).click();await expect(item).toContainText('합성_인증서.pfx');await item.getByRole('button',{name:'파일 저장',exact:true}).click();await expect(page.getByRole('dialog',{name:'인증서 파일 저장 확인'})).toBeVisible();await page.getByRole('button',{name:'파일 저장 확인',exact:true}).click();await expect(page.getByText(/실제 인증서 파일을 저장하지 않았습니다/)).toBeVisible();
  await item.getByRole('button',{name:'첨부 삭제',exact:true}).click();await page.getByRole('button',{name:'첨부 삭제 확인',exact:true}).click();await expect(item.getByText(/합성_인증서.pfx/)).toHaveCount(0);
});
test('화면 상태와 콘솔을 확인하고 결과 화면을 기록한다',async({page})=>{
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error'||message.type()==='warning')errors.push(message.text());});
  await page.reload();await expect(page).toHaveTitle(/WorkPack/);await expect(page.getByRole('heading',{name:'월말 정산 업무 (예시)',exact:true})).toBeVisible();await expect(page.locator('vite-error-overlay')).toHaveCount(0);await page.getByRole('button',{name:'설정',exact:true}).click();await page.getByRole('button',{name:'검색 모델 검사',exact:true}).click();await expect(page.getByText(/실제 임베딩 모델을 실행하지 않았습니다/)).toBeVisible();
  await page.locator('main').evaluate(node=>{node.scrollTop=0;});await page.screenshot({path:'/tmp/workpack-ui-desktop.png'});await page.setViewportSize({width:900,height:650});await page.getByRole('button',{name:'업무 홈',exact:true}).click();await expect(page.getByRole('button',{name:'업무 정보 편집',exact:true})).toBeVisible();const heading=page.getByRole('heading',{name:'월말 정산 업무 (예시)',exact:true});await expect(heading).toBeInViewport();expect((await heading.boundingBox())!.width).toBeGreaterThan(300);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(await page.locator('main').evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);await page.screenshot({path:'/tmp/workpack-ui-small.png'});expect(errors).toEqual([]);
});
test('문서 드롭과 실행 중 취소가 동작하며 취소 자료는 추가하지 않는다',async({page})=>{
  await page.getByRole('button',{name:'업무 자료',exact:true}).click();
  await expect(page.locator('[aria-label="지원 문서 형식"]')).toContainText('PPTX');
  await expect(page.locator('[aria-label="지원 문서 형식"]')).toContainText('HTML');
  await expect(page.locator('[aria-label="지원 문서 형식"]')).toContainText('HML/XML');
  await page.screenshot({path:'/tmp/workpack-supported-formats.png'});
  const transfer=await page.evaluateHandle(()=>{const value=new DataTransfer();value.items.add(new File(['합성 자료'],'drop-example.txt',{type:'text/plain'}));return value;});
  await page.getByLabel('문서 드롭 영역',{exact:true}).dispatchEvent('drop',{dataTransfer:transfer});await expect(page.getByRole('button',{name:/예시_추가문서_7.txt/})).toBeVisible();await transfer.dispose();
  await page.getByRole('button',{name:'파일 추가',exact:true}).click();await page.getByRole('button',{name:'작업 취소',exact:true}).click();await expect(page.getByRole('alert')).toContainText('작업을 취소했습니다.');await expect(page.getByRole('button',{name:/예시_추가문서_8.txt/})).toHaveCount(0);
});

test('업무 복제는 복사본을 선택하며 원래 업무를 보존한다', async ({ page }) => {
  await page.getByRole('button', { name: '업무 복제', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '업무 복제 확인' });
  await expect(dialog).toContainText('개인 AI API 키는 복제하지 않습니다.');
  await dialog.getByRole('button', { name: '업무 복제 확인', exact: true }).click();
  await expect(page.getByRole('heading', { name: '월말 정산 업무 (예시) (복사본)', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: '현재 업무' }).locator('option')).toHaveCount(2);
});

test('질문 취소 후 늦게 도착한 답변은 표시하지 않으며 재시도할 수 있다', async ({ page }) => {
  await fixtureBridge(page, { lateReply: true });
  await page.getByRole('button', { name: '검색·질문', exact: true }).click();
  await page.getByLabel('질문 입력').fill('취소 테스트');
  await page.getByRole('button', { name: '질문하기', exact: true }).last().click();
  await page.getByRole('button', { name: '작업 취소', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('작업을 취소했습니다.');
  await expect(page.getByRole('button', { name: '질문하기', exact: true }).last()).toBeEnabled();
  await expect(page.getByText('취소 뒤 도착한 오래된 답변', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '질문하기', exact: true }).last().click();
  await expect(page.getByText('취소 뒤 도착한 오래된 답변', { exact: true })).toBeVisible();
});

test('AI 초안·연결·검색 모델 검사를 취소하고 다시 실행할 수 있다', async ({ page }) => {
  await page.getByRole('button', { name: '상황별 매뉴얼', exact: true }).click();
  const generation = page.getByRole('region', { name: 'AI 초안 만들기' });
  await generation.getByLabel('제목', { exact: true }).fill('취소할 초안');
  await generation.getByRole('button', { name: '초안 생성', exact: true }).click();
  await generation.getByRole('button', { name: '작업 취소', exact: true }).click();
  await expect(generation.getByRole('button', { name: '초안 생성', exact: true })).toBeEnabled();
  await expect(page.getByRole('list', { name: '매뉴얼 목록' }).getByText('취소할 초안')).toHaveCount(0);
  await page.getByRole('button', { name: '설정', exact: true }).click();
  await page.getByLabel('사내 API 주소',{exact:true}).fill('https://synthetic.local/v1');
  await page.getByLabel('채팅 모델 ID',{exact:true}).fill('synthetic-model');
  await page.getByRole('button', { name: '연결 테스트', exact: true }).click();
  await page.getByRole('button', { name: '작업 취소', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('연결 작업을 취소했습니다.');
  await page.getByRole('button', { name: '검색 모델 검사', exact: true }).click();
  await page.getByRole('button', { name: '작업 취소', exact: true }).click();
  await expect(page.getByRole('button', { name: '검색 모델 검사', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '검색 모델 검사', exact: true }).click();
  await expect(page.getByText(/실제 임베딩 모델을 실행하지 않았습니다/)).toBeVisible();
});

test('첫 설정 재시작은 단계·비밀 아닌 입력만 복원하고 API 키는 자동 저장하지 않는다', async ({ page }) => {
  await fixtureBridge(page, { setup: true });
  await expect(page.getByRole('heading', { name: 'AI 연결 설정', exact: true })).toBeVisible();
  await page.getByLabel('사내 API 주소', { exact: true }).fill('https://intranet.example/v1');
  await page.getByLabel('채팅 모델 ID', { exact: true }).fill('사내-시험-모델');
  await page.getByLabel('개인 API 키 (선택)', { exact: true }).fill('never-autosave-synthetic-key');
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('fixture-settings') ?? '{}').model)).toBe('사내-시험-모델');
  expect(await page.evaluate(() => (window as unknown as { fixtureState: { keySaves: number } }).fixtureState.keySaves)).toBe(0);
  expect(await page.evaluate(() => sessionStorage.getItem('fixture-settings'))).not.toContain('never-autosave-synthetic-key');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'AI 연결 설정', exact: true })).toBeVisible();
  await expect(page.getByLabel('사내 API 주소', { exact: true })).toHaveValue('https://intranet.example/v1');
  await expect(page.getByLabel('개인 API 키 (선택)', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: '다음: 검색 방식 선택', exact: true }).click();
  await expect(page.getByRole('heading', { name: '검색 방식 선택', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: '검색 방식 선택', exact: true })).toBeVisible();
});

test('탐색기 파일 열기 요청은 가져오기 화면으로 이동하며 잘못된 암호 후 재시도한다', async ({ page }) => {
  await fixtureBridge(page);
  await expect(page.getByRole('heading', { name: '월말 정산 업무 (예시)', exact: true })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-package-open', { detail: { id: 'event-file', name: '탐색기_파일.workpack' } })));
  await expect(page.getByRole('heading', { name: '업무 이관', exact: true })).toBeVisible();
  await expect(page.getByLabel('가져올 업무 파일', { exact: true })).toHaveValue('event-file');
  await page.getByLabel('파일 암호', { exact: true }).fill('wrong-password');
  await page.getByRole('button', { name: '가져오기', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('파일 암호가 올바르지 않습니다.');
  await expect(page.getByLabel('가져올 업무 파일', { exact: true })).toHaveValue('event-file');
  await page.getByLabel('파일 암호', { exact: true }).fill('synthetic-package-password');
  await page.getByRole('button', { name: '가져오기', exact: true }).click();
  await expect(page.getByRole('heading', { name: '가져온 업무 (예시)', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { fixtureState: { lastRequest?: string } }).fixtureState.lastRequest)).toBe('event-file');
});

test('시작 시 받은 파일을 유지하고 열기 요청만 닫을 수 있다', async ({ page }) => {
  await fixtureBridge(page, { pending: true });
  await expect(page.getByRole('heading', { name: '업무 이관', exact: true })).toBeVisible();
  await expect(page.getByLabel('가져올 업무 파일', { exact: true })).toHaveValue('pending-1');
  await page.getByRole('button', { name: '열기 요청 닫기', exact: true }).click();
  await expect(page.getByRole('region', { name: '열기 요청된 업무 파일' })).toHaveCount(0);
});

test('문서 구조·메타데이터와 추출 이미지의 확인 안내를 제공한다', async ({ page }) => {
  await page.getByRole('button', { name: '업무 자료', exact: true }).click();
  await page.getByRole('button', { name: '문서 구조·이미지 확인', exact: true }).click();
  const details = page.getByRole('region', { name: '문서 구조와 추출 이미지' });
  await expect(details).toContainText('kordoc');
  await details.getByText('문서 구조 블록 1개', { exact: true }).click();
  await expect(page.getByLabel('문서 구조 블록', { exact: true })).toContainText('paragraph');
  await details.getByRole('button', { name: '이미지 보기: 합성_도표.png', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '추출 이미지 보기 확인' })).toContainText('마스킹되지 않은 비밀값');
  await page.getByRole('button', { name: '이 PC에서 이미지 보기', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '추출 이미지', exact: true }).getByRole('img', { name: '합성_도표.png' })).toBeVisible();
  await page.getByRole('button', { name: '이미지 닫기', exact: true }).click();
});

test('암호 문서는 이번 처리만 암호를 사용하고 실패 후 입력을 지워 다시 시도한다', async ({ page }) => {
  await fixtureBridge(page, { passwordDoc: true });
  await page.getByRole('button', { name: '업무 자료', exact: true }).click();
  const password = page.getByLabel('문서 열기 암호 (이번 처리만 사용)', { exact: true });
  await password.fill('wrong-password');
  await page.getByRole('button', { name: '처리 다시 시도', exact: true }).click();
  await expect(page.getByText('문서 암호가 올바르지 않습니다.', { exact: true })).toBeVisible();
  await expect(password).toHaveValue('');
  await password.fill('synthetic-doc-password');
  await page.getByRole('button', { name: '처리 다시 시도', exact: true }).click();
  await expect(password).toHaveCount(0);
  await expect(page.getByRole('button', { name: '담당자 수기 검토 완료', exact: true })).toBeEnabled();
});
