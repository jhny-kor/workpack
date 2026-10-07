import { test, expect } from '@playwright/test';

test.beforeEach(async({page})=>{await page.goto('/');await page.getByRole('button',{name:'설정',exact:true}).click();await expect(page.getByRole('heading',{name:'AI 연결 설정',exact:true})).toBeVisible();});

test('API 제공사별 필수 입력만 표시하고 예시는 실제 값이 아니다',async({page})=>{
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await expect(page.getByLabel('사내 API 주소',{exact:true})).toHaveValue('');
  await expect(page.getByLabel('개인 API 키 (선택)',{exact:true})).toHaveValue('');
  await page.getByLabel('개인 API 키 (선택)',{exact:true}).fill('synthetic-key');
  await page.getByLabel('채팅 모델 ID',{exact:true}).fill('synthetic-local');
  const providers=page.getByRole('region',{name:'AI 제공사',exact:true});
  await providers.getByRole('button',{name:'Anthropic',exact:true}).click();
  await expect(page.getByLabel('API 키',{exact:true})).toHaveValue('');
  await expect(page.getByLabel('API 키',{exact:true})).toHaveAttribute('placeholder',/sk-ant/);
  await expect(page.getByLabel('채팅 모델 ID',{exact:true})).toHaveValue('');
  await expect(page.getByLabel('API 주소 (선택)',{exact:true})).not.toBeVisible();
  await expect(page.getByRole('button',{name:'연결 테스트',exact:true})).toBeDisabled();
  await page.screenshot({path:'/tmp/workpack-api-settings.png',fullPage:true});
  await page.getByLabel('API 키',{exact:true}).fill('synthetic-anthropic-key');
  await page.getByLabel('채팅 모델 ID',{exact:true}).fill('synthetic-claude');
  await page.getByLabel('외부 AI로 질문과 선택한 문서 근거를 전송하는 데 동의합니다.').check();
  await expect(page.getByRole('button',{name:'연결 테스트',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'연결 테스트',exact:true}).click();
  await expect(page.getByText(/실제 AI에 연결하지 않았습니다/)).toBeVisible();
  await providers.getByRole('button',{name:'Google',exact:true}).click();
  await expect(page.getByLabel('API 키',{exact:true})).toHaveValue('');
  await expect(page.getByLabel('채팅 모델 ID',{exact:true})).toHaveAttribute('placeholder',/Gemini/);
  await expect(page.getByLabel('외부 AI로 질문과 선택한 문서 근거를 전송하는 데 동의합니다.')).not.toBeChecked();
  await providers.getByRole('button',{name:'OpenAI',exact:true}).click();
  await expect(page.getByRole('region',{name:'OpenAI API 설정'})).toBeVisible();
  expect(errors).toEqual([]);
});

test('구독 로그인은 비밀번호를 받지 않고 미리보기에서 인증 성공을 가장하지 않는다',async({page})=>{
  await page.getByRole('tab',{name:'구독 로그인',exact:true}).click();
  await expect(page.getByRole('radio',{name:/Codex/})).toBeChecked();
  await expect(page.getByLabel('API 키',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Codex 로그인',exact:true})).toBeDisabled();
  await page.getByLabel('외부 AI로 질문과 선택한 문서 근거를 전송하는 데 동의합니다.').check();
  await page.getByRole('button',{name:'Codex 로그인',exact:true}).click();
  await expect(page.getByText(/실제 로그인은 실행하지 않았습니다/).first()).toBeVisible();
  await expect(page.getByText('로그인 확인됨',{exact:true})).toHaveCount(0);
  await page.getByRole('radio',{name:/Claude Code/}).check();
  await page.getByRole('button',{name:'로그인 상태 확인',exact:true}).click();
  await expect(page.getByText(/실제 CLI 설치·로그인 상태를 검사하지 않았습니다/).first()).toBeVisible();
  await expect(page.getByRole('button',{name:'로그인 상태 확인',exact:true})).toBeEnabled();
  await page.screenshot({path:'/tmp/workpack-subscription-settings.png',fullPage:true});
});

test('작은 창에서 API 제공사와 로그인 선택 화면이 가로로 넘치지 않는다',async({page})=>{
  await page.setViewportSize({width:900,height:650});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(900);
  await page.getByRole('tab',{name:'구독 로그인',exact:true}).click();
  await expect(page.getByRole('button',{name:'Claude Code 로그인',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(900);
});
