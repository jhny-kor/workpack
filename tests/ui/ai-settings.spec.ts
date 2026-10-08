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
  await providers.getByRole('button',{name:'Google Gemini',exact:true}).click();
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

test('키 입력 후 모델 ID 없이 목록을 조회하고 회사별 선택 ID를 저장한다',async({page})=>{
  const providers=page.getByRole('region',{name:'AI 제공사',exact:true});
  await providers.getByRole('button',{name:'OpenAI',exact:true}).click();
  const lookup=page.getByRole('button',{name:'모델 목록 조회',exact:true});
  await expect(lookup).toBeDisabled();
  await page.getByLabel('API 키',{exact:true}).fill('synthetic-key-without-provider-prefix');
  await page.getByLabel('외부 AI로 질문과 선택한 문서 근거를 전송하는 데 동의합니다.').check();
  await expect(page.getByLabel('채팅 모델 ID',{exact:true})).toHaveValue('');
  await expect(lookup).toBeEnabled();
  await expect(page.getByRole('button',{name:'연결 테스트',exact:true})).toBeDisabled();
  await page.getByText('고급 설정 · API 주소 및 계정 ID',{exact:true}).click();
  await page.getByLabel('조직 ID (선택)',{exact:true}).fill('org-synthetic');
  await page.getByLabel('프로젝트 ID (선택)',{exact:true}).fill('proj_synthetic');
  await lookup.click();
  await expect(page.getByText(/미리보기: 예시 모델 목록입니다/)).toBeVisible();
  await expect(page.locator('#model-list option')).toHaveAttribute('value','preview-openai-model');
  await page.getByLabel('채팅 모델 ID',{exact:true}).fill('preview-openai-model');
  await expect(page.locator('#model-list option')).toHaveCount(1);
  await page.getByRole('button',{name:'설정 저장',exact:true}).click();
  await expect(page.getByText('설정을 저장했습니다.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'업무 홈',exact:true}).click();
  await page.getByRole('button',{name:'설정',exact:true}).click();
  await page.getByText('고급 설정 · API 주소 및 계정 ID',{exact:true}).click();
  await expect(page.getByLabel('조직 ID (선택)',{exact:true})).toHaveValue('org-synthetic');
  await expect(page.getByLabel('프로젝트 ID (선택)',{exact:true})).toHaveValue('proj_synthetic');
  await providers.getByRole('button',{name:'Anthropic',exact:true}).click();
  await expect(page.getByLabel('조직 ID (선택)',{exact:true})).toHaveCount(0);
  await expect(page.getByLabel('워크스페이스 ID (선택)',{exact:true})).toHaveValue('');
  await page.getByLabel('워크스페이스 ID (선택)',{exact:true}).fill('wrkspc_synthetic');
  await page.getByRole('button',{name:'설정 저장',exact:true}).click();
  await expect(page.getByText('설정을 저장했습니다.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'업무 홈',exact:true}).click();
  await page.getByRole('button',{name:'설정',exact:true}).click();
  await page.getByText('고급 설정 · API 주소 및 계정 ID',{exact:true}).click();
  await expect(page.getByLabel('워크스페이스 ID (선택)',{exact:true})).toHaveValue('wrkspc_synthetic');
  await providers.getByRole('button',{name:'Google Gemini',exact:true}).click();
  await expect(page.getByLabel('워크스페이스 ID (선택)',{exact:true})).toHaveCount(0);
  await expect(page.getByText(/Google AI Studio에서 Gemini API 키/)).toBeVisible();
});

test('모델 목록 조회 취소 후 이전 제공사의 목록을 적용하지 않는다',async({page})=>{
  await page.getByLabel('사내 API 주소',{exact:true}).fill('http://localhost:1234/v1');
  await page.getByRole('button',{name:'모델 목록 조회',exact:true}).click();
  await page.getByRole('button',{name:'작업 취소',exact:true}).click();
  await expect(page.getByText(/연결 작업을 취소했습니다/)).toBeVisible();
  await page.getByRole('region',{name:'AI 제공사',exact:true}).getByRole('button',{name:'OpenAI',exact:true}).click();
  await expect(page.getByLabel('채팅 모델 ID',{exact:true})).toHaveValue('');
  await expect(page.locator('#model-list option')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'모델 목록 조회',exact:true})).toBeDisabled();
});

test('작은 창에서 API 제공사와 로그인 선택 화면이 가로로 넘치지 않는다',async({page})=>{
  await page.setViewportSize({width:900,height:650});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(900);
  await page.getByRole('tab',{name:'구독 로그인',exact:true}).click();
  await expect(page.getByRole('button',{name:'Claude Code 로그인',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(900);
});

test('구독 모델을 명시적으로 조회하고 서비스 변경 시 이전 모델을 비운다',async({page})=>{
  await page.getByLabel('채팅 모델 ID',{exact:true}).fill('synthetic-api-model');
  await page.getByRole('tab',{name:'구독 로그인',exact:true}).click();
  const model=page.getByLabel('구독 채팅 모델 ID (선택)',{exact:true});
  const lookup=page.getByRole('button',{name:'구독 모델 목록 조회',exact:true});
  await expect(model).toHaveValue('');
  await expect(model).toHaveAttribute('placeholder','비우면 CLI 기본 모델');
  await expect(lookup).toBeDisabled();
  await expect(page.locator('#subscription-model-list option')).toHaveCount(0);
  await page.getByLabel('외부 AI로 질문과 선택한 문서 근거를 전송하는 데 동의합니다.').check();
  await lookup.click();
  await expect(page.getByText(/합성 구독 모델 목록입니다/)).toBeVisible();
  await expect(page.locator('#subscription-model-list option')).toHaveAttribute('value','preview-codex-model');
  await model.fill('preview-codex-model');
  await page.getByRole('button',{name:'연결 테스트',exact:true}).click();
  await expect(page.getByText(/실제 AI에 연결하지 않았습니다/)).toBeVisible();
  await expect(page.locator('#subscription-model-list option')).toHaveCount(1);
  await expect(page.getByText('로그인 확인됨',{exact:true})).toHaveCount(0);
  await page.getByRole('radio',{name:/Claude Code/}).check();
  await expect(model).toHaveValue('');
  await expect(page.locator('#subscription-model-list option')).toHaveCount(0);
  await lookup.click();
  await expect(page.locator('#subscription-model-list option[value="claude-opus-5-5"]')).toHaveCount(1);
});

test('구독 상세 모델별 추론 범위를 표시하고 변경 시 초기화한다',async({page})=>{
  await page.getByRole('tab',{name:'구독 로그인',exact:true}).click();
  const choice=page.getByLabel('구독 채팅 모델 선택',{exact:true});
  const effort=page.getByLabel('추론 수준',{exact:true});
  const lookup=page.getByRole('button',{name:'구독 모델 목록 조회',exact:true});
  await expect(effort).toBeDisabled();
  await page.getByLabel('외부 AI로 질문과 선택한 문서 근거를 전송하는 데 동의합니다.').check();
  await lookup.click();
  await choice.selectOption('preview-codex-model');
  await expect(effort).toBeEnabled();
  await expect(effort.locator('option')).toHaveText(['자동 (CLI 기본값)','낮음 · low','보통 · medium','높음 · high','매우 높음 · xhigh']);
  await effort.selectOption('xhigh');
  await page.getByLabel('구독 채팅 모델 ID (선택)',{exact:true}).fill('unknown-user-model');
  await expect(effort).toBeDisabled();
  await expect(effort).toHaveValue('');
  await page.getByRole('radio',{name:/Claude Code/}).check();
  await lookup.click();
  await expect(choice.locator('option[value="claude-opus-5-5"]')).toHaveText('Claude Opus 5.5 · claude-opus-5-5');
  await choice.selectOption('claude-opus-5-5');
  await expect(effort.locator('option')).toHaveText(['자동 (CLI 기본값)','낮음 · low','보통 · medium','높음 · high','매우 높음 · xhigh','최대 · max']);
  await effort.selectOption('max');
  await choice.selectOption('opus');
  await expect(effort).toBeDisabled();
  await expect(effort).toHaveValue('');
  await choice.selectOption('claude-opus-5-5');
  await effort.selectOption('high');
  await page.getByRole('tab',{name:'API 키 입력',exact:true}).click();
  await page.getByRole('tab',{name:'구독 로그인',exact:true}).click();
  await expect(page.getByLabel('구독 채팅 모델 ID (선택)',{exact:true})).toHaveValue('');
  await expect(effort).toHaveValue('');
});

test('구독 모델과 추론 수준을 저장하고 재조회까지 저장된 선택을 보존한다',async({page})=>{
  await page.getByRole('tab',{name:'구독 로그인',exact:true}).click();
  await page.getByLabel('외부 AI로 질문과 선택한 문서 근거를 전송하는 데 동의합니다.').check();
  await page.getByRole('button',{name:'구독 모델 목록 조회',exact:true}).click();
  await page.getByLabel('구독 채팅 모델 선택',{exact:true}).selectOption('preview-codex-model');
  await page.getByLabel('추론 수준',{exact:true}).selectOption('high');
  await page.getByRole('button',{name:'설정 저장',exact:true}).click();
  await expect(page.getByText('설정을 저장했습니다.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'업무 홈',exact:true}).click();
  await page.getByRole('button',{name:'설정',exact:true}).click();
  await expect(page.getByLabel('구독 채팅 모델 ID (선택)',{exact:true})).toHaveValue('preview-codex-model');
  await expect(page.getByText(/저장된 추론 수준: 높음 · high/)).toBeVisible();
  await page.getByRole('button',{name:'구독 모델 목록 조회',exact:true}).click();
  await expect(page.getByLabel('추론 수준',{exact:true})).toHaveValue('high');
  await page.getByRole('radio',{name:/Claude Code/}).check();
  await expect(page.getByLabel('추론 수준',{exact:true})).toHaveValue('');
});

for (const provider of ['Codex','Claude Code']) test(`${provider} 구독 모델 조회 중 로딩 원은 하나만 표시한다`,async({page})=>{
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.getByRole('tab',{name:'구독 로그인',exact:true}).click();
  await page.getByRole('radio',{name:new RegExp(provider)}).check();
  await page.getByLabel('외부 AI로 질문과 선택한 문서 근거를 전송하는 데 동의합니다.').check();
  await page.getByRole('button',{name:'구독 모델 목록 조회',exact:true}).click();
  const form=page.getByRole('region',{name:'AI 연결 설정',exact:true});
  await expect(page.getByRole('button',{name:'구독 모델 목록 조회 중…',exact:true})).toBeDisabled();
  await expect(form.locator('svg.spin')).toHaveCount(1);
  await expect(page.getByRole('button',{name:'작업 취소',exact:true})).toBeVisible();
  await page.screenshot({path:`/tmp/workpack-model-loading-${provider==='Codex'?'codex':'claude'}.png`,fullPage:true});
  await expect(page.getByText(/합성 구독 모델 목록입니다/)).toBeVisible();
  await expect(form.locator('svg.spin')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'구독 모델 목록 조회',exact:true})).toBeEnabled();
  expect(errors).toEqual([]);
});

for (const mode of ['구독','API']) test(`${mode} 연결 테스트 중 로딩 원을 하나만 표시한다`,async({page})=>{
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  if(mode==='구독'){
    await page.getByRole('tab',{name:'구독 로그인',exact:true}).click();
    await page.getByLabel('외부 AI로 질문과 선택한 문서 근거를 전송하는 데 동의합니다.').check();
  }else{
    await page.getByLabel('사내 API 주소',{exact:true}).fill('http://127.0.0.1:1234/v1');
    await page.getByLabel('채팅 모델 ID',{exact:true}).fill('synthetic-local');
  }
  await page.getByRole('button',{name:'연결 테스트',exact:true}).click();
  const button=page.getByRole('button',{name:'테스트 중…',exact:true});
  const form=page.getByRole('region',{name:'AI 연결 설정',exact:true});
  await expect(button).toBeDisabled();
  await expect(form.locator('svg.spin')).toHaveCount(1);
  await expect(button).toBeVisible();
  await expect(button.locator('svg.spin')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'작업 취소',exact:true})).toBeVisible();
  await page.screenshot({path:`/tmp/workpack-connection-loading-${mode==='구독'?'subscription':'api'}.png`,fullPage:true});
  await expect(page.getByText(/실제 AI에 연결하지 않았습니다/)).toBeVisible();
  await expect(form.locator('svg.spin')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('구독 모델 조회 취소 후 이전 목록을 다시 적용하지 않는다',async({page})=>{
  await page.getByRole('tab',{name:'구독 로그인',exact:true}).click();
  await page.getByLabel('외부 AI로 질문과 선택한 문서 근거를 전송하는 데 동의합니다.').check();
  await page.getByRole('button',{name:'구독 모델 목록 조회',exact:true}).click();
  await page.getByRole('button',{name:'작업 취소',exact:true}).click();
  await expect(page.getByText(/연결 작업을 취소했습니다/)).toBeVisible();
  await page.getByRole('radio',{name:/Claude Code/}).check();
  await expect(page.locator('#subscription-model-list option')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'구독 모델 목록 조회',exact:true})).toBeEnabled();
});
