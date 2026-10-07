import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {mkdtempSync,writeFileSync,rmSync,existsSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {DEFAULT_SETTINGS} from '../src/main/storage/store';

const fake=vi.hoisted(()=>({responses:[] as {stdout?:string;stderr?:string;code?:number;hold?:boolean}[],calls:[] as {command:string;args:string[];options:Record<string,unknown>;input:string}[]}));
vi.mock('node:child_process',()=>({spawn:(command:string,args:string[],options:Record<string,unknown>)=>{
  const response=fake.responses.shift()??{};
  const child=Object.assign(new EventEmitter(),{pid:undefined as number|undefined,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:vi.fn()});
  const call={command,args,options,input:''};fake.calls.push(call);
  child.stdin.on('data',chunk=>{call.input+=chunk.toString();});
  if(!response.hold)setImmediate(()=>{child.stdout.write(response.stdout??'');child.stderr.write(response.stderr??'');child.emit('close',response.code??0);});
  return child;
}}));
import {chatSubscription,loginSubscription,subscriptionEnvironment,subscriptionModels,subscriptionStatus} from '../src/main/llm/subscription';

let root:string;
const platform=process.platform;
beforeEach(()=>{
  root=mkdtempSync(join(tmpdir(),'workpack-subscription-mock-'));fake.responses=[];fake.calls=[];
  for(const name of process.platform==='win32'?['codex.exe','claude.exe']:['codex','claude'])writeFileSync(join(root,name),'synthetic executable; never executed');
  vi.stubEnv('PATH',root);
});
afterEach(()=>{Object.defineProperty(process,'platform',{value:platform});vi.unstubAllEnvs();vi.useRealTimers();rmSync(root,{recursive:true,force:true});});
describe('구독 공식 CLI 연결의 인증·실행 경계',()=>{
  it('Codex 카탈로그의 표시용 모델만 반환하며 모델 조회로 질문·로그인을 실행하지 않는다',async()=>{
    fake.responses=[{stderr:'Logged in using ChatGPT'},{stdout:'--bundled'},{stdout:JSON.stringify({models:[{slug:'gpt-model',visibility:'list'},{slug:'hidden-model',visibility:'hide'},{slug:'gpt-model',visibility:'list'},{slug:'--bad-option',visibility:'list'},{slug:'token\nsecret',visibility:'list'}]})}];
    expect(await subscriptionModels('codex')).toMatchObject({models:['gpt-model'],source:'cli-catalog'});
    expect(fake.calls[2].args).toEqual(['debug','models','-c','model_provider="openai"']);
    expect(fake.calls.every(call=>call.input===''&&call.options.shell===false)).toBe(true);
    expect(fake.calls.every(call=>!existsSync(call.options.cwd as string))).toBe(true);
  });
  it('Claude 공식 별칭은 구독 인증 뒤 반환하며 실제 사용 권한으로 표시하지 않는다',async()=>{
    fake.responses=[{stdout:'{"loggedIn":true,"authMethod":"claude.ai"}'}];
    const result=await subscriptionModels('claude-code');expect(result.source).toBe('official-models');expect(result.models).toContain('claude-opus-5-5');expect(result.models).toContain('sonnet');expect(result.options.find(model=>model.id==='claude-opus-5-5')).toMatchObject({label:'Claude Opus 5.5',effortLevels:['low','medium','high','xhigh','max'],defaultEffort:'medium'});expect(result.options.find(model=>model.id==='claude-haiku-4-5-20251001')?.effortLevels).toEqual([]);expect(result.message).toContain('응답 검사');expect(result.message).toContain('크레딧');expect(fake.calls).toHaveLength(1);
  });
  it('Codex 모델마다 카탈로그에 명시된 수준만 반환하고 알 수 없는 수준은 제외한다',async()=>{
    fake.responses=[{stderr:'Logged in using ChatGPT'},{stdout:'--bundled'},{stdout:JSON.stringify({models:[{slug:'light',display_name:'Light model',visibility:'list',default_reasoning_level:'medium',supported_reasoning_levels:[{effort:'low'},{effort:'medium'},{effort:'unknown'},{effort:'low'}]},{slug:'deep',visibility:'list',default_reasoning_level:'max',supported_reasoning_levels:[{effort:'high'},{effort:'max'}]}]})}];
    expect((await subscriptionModels('codex')).options).toEqual([{id:'light',label:'Light model',effortLevels:['low','medium'],defaultEffort:'medium'},{id:'deep',label:'deep',effortLevels:['high','max'],defaultEffort:'max'}]);
  });
  it('Claude 상세 모델의 추론 수준을 --effort로 전달한다',async()=>{
    fake.responses=[{stdout:'{"loggedIn":true,"authMethod":"claude.ai"}'},{stdout:'--safe-mode --tools --strict-mcp-config --no-session-persistence --disable-slash-commands --effort'},{stdout:'{"result":"OK"}'}];
    expect(await chatSubscription({...DEFAULT_SETTINGS,subscriptionProvider:'claude-code',model:'claude-opus-5-5',reasoningEffort:'xhigh'},'system','question')).toBe('OK');
    expect(fake.calls[2].args.slice(-4)).toEqual(['--model','claude-opus-5-5','--effort','xhigh']);
  });
  it('Codex의 선택 모델 지원 수준을 다시 확인하고 설정 인자로 전달한다',async()=>{
    fake.responses=[{stderr:'Logged in using ChatGPT'},{stdout:'--ignore-user-config --ignore-rules --ephemeral'},{stdout:'--bundled'},{stdout:JSON.stringify({models:[{slug:'gpt-deep',visibility:'list',supported_reasoning_levels:[{effort:'high'}]}]})},{stdout:'{"type":"item.completed","item":{"type":"agent_message","text":"OK"}}'}];
    expect(await chatSubscription({...DEFAULT_SETTINGS,model:'gpt-deep',reasoningEffort:'high'},'system','question')).toBe('OK');
    expect(fake.calls[4].args).toContain('model_reasoning_effort="high"');expect(fake.calls[2].input).toBe('');expect(fake.calls[3].input).toBe('');
  });
  it('모델 미지정·잘못된 수준은 실행 전에 거부하고 미지원 모델·별칭 수준은 질문 전에 거부한다',async()=>{
    await expect(chatSubscription({...DEFAULT_SETTINGS,model:'',reasoningEffort:'high'},'system','question')).rejects.toThrow('상세 모델');
    await expect(chatSubscription({...DEFAULT_SETTINGS,reasoningEffort:'bad' as 'high'},'system','question')).rejects.toThrow('지원하지 않는 추론');expect(fake.calls).toHaveLength(0);
    for(const model of ['claude-haiku-4-5-20251001','sonnet','unknown-model']){
      fake.calls=[];fake.responses=[{stdout:'{"loggedIn":true,"authMethod":"claude.ai"}'},{stdout:'--safe-mode --tools --strict-mcp-config --no-session-persistence --disable-slash-commands --effort'}];
      await expect(chatSubscription({...DEFAULT_SETTINGS,subscriptionProvider:'claude-code',model,reasoningEffort:'high'},'system','question')).rejects.toThrow('지원이 확인되지');expect(fake.calls).toHaveLength(2);expect(fake.calls.every(call=>!call.input)).toBe(true);
    }
  });
  it('Claude 구버전 추론 플래그 누락은 질문 실행 전에 거부한다',async()=>{
    fake.responses=[{stdout:'{"loggedIn":true,"authMethod":"claude.ai"}'},{stdout:'--safe-mode --tools --strict-mcp-config --no-session-persistence --disable-slash-commands'}];
    await expect(chatSubscription({...DEFAULT_SETTINGS,subscriptionProvider:'claude-code',model:'claude-opus-5-5',reasoningEffort:'high'},'system','question')).rejects.toThrow('추론 수준 실행 옵션');expect(fake.calls).toHaveLength(2);
  });
  it('Codex의 누락된 모델·지원하지 않는 수준은 추론 요청 없이 거부한다',async()=>{
    for(const model of ['gpt-light','unknown-model']){
      fake.calls=[];fake.responses=[{stderr:'Logged in using ChatGPT'},{stdout:'--ignore-user-config --ignore-rules --ephemeral'},{stdout:'--bundled'},{stdout:JSON.stringify({models:[{slug:'gpt-light',visibility:'list',supported_reasoning_levels:[{effort:'low'}]}]})}];
      await expect(chatSubscription({...DEFAULT_SETTINGS,model,reasoningEffort:'max'},'system','question')).rejects.toThrow('지원이 확인되지');expect(fake.calls).toHaveLength(4);expect(fake.calls.every(call=>!call.input)).toBe(true);
    }
  });
  it('인증 실패·구버전·손상된 카탈로그는 추론이나 민감한 원문 노출 없이 거부한다',async()=>{
    fake.responses=[{stderr:'Logged in using an API key'}];await expect(subscriptionModels('codex')).rejects.toThrow('구독 로그인');expect(fake.calls).toHaveLength(1);
    fake.responses=[{stderr:'Logged in using ChatGPT'},{stdout:'old CLI'}];await expect(subscriptionModels('codex')).rejects.toThrow('최신 Codex');
    for(const stdout of ['sensitive token','{"models":{}}','{"models":[]}']){
      fake.responses=[{stderr:'Logged in using ChatGPT'},{stdout:'--bundled'},{stdout}];
      await expect(subscriptionModels('codex')).rejects.toThrow('모델 목록 형식');
    }
  });
  it('모델 목록 시간 초과와 취소는 임시 경로를 정리한다',async()=>{
    vi.useFakeTimers();fake.responses=[{stderr:'Logged in using ChatGPT'},{stdout:'--bundled'},{hold:true}];
    const pending=subscriptionModels('codex');const rejected=expect(pending).rejects.toThrow('초과');await vi.advanceTimersByTimeAsync(30001);await rejected;
    expect(fake.calls.every(call=>!existsSync(call.options.cwd as string))).toBe(true);
    vi.useRealTimers();fake.calls=[];fake.responses=[{stderr:'Logged in using ChatGPT'},{stdout:'--bundled'},{hold:true}];
    const controller=new AbortController();const cancelled=subscriptionModels('codex',controller.signal);const abortResult=expect(cancelled).rejects.toThrow('취소');
    while(fake.calls.length<3)await new Promise<void>(resolve=>setImmediate(resolve));
    controller.abort();await abortResult;expect(fake.calls.every(call=>!existsSync(call.options.cwd as string))).toBe(true);
  });
  it.each(['codex','claude-code'] as const)('선택 모델을 %s의 고정 인자로 전달하고 빈 모델은 CLI 기본값을 유지한다',async provider=>{
    const auth=provider==='codex'?{stderr:'Logged in using ChatGPT'}:{stdout:'{"loggedIn":true,"authMethod":"claude.ai"}'};
    const help={stdout:'--ignore-user-config --ignore-rules --ephemeral --safe-mode --tools --strict-mcp-config --no-session-persistence --disable-slash-commands'};
    const answer=provider==='codex'?{stdout:'{"type":"item.completed","item":{"type":"agent_message","text":"OK"}}'}:{stdout:'{"result":"OK"}'};
    for(const model of ['selected-model','']){
      fake.responses=[auth,help,answer];fake.calls=[];
      expect(await chatSubscription({...DEFAULT_SETTINGS,subscriptionProvider:provider,model},'system','question')).toBe('OK');
      const args=fake.calls[2].args;
      if(model)expect(args[args.indexOf('--model')+1]).toBe(model);else expect(args).not.toContain('--model');
    }
  });
  it('모델의 제어 문자·옵션 주입을 어떤 CLI 실행 전에도 거부한다',async()=>{
    for(const model of ['--settings=secret','model\n--tools','model\u0000','$(command)','model with space'])await expect(chatSubscription({...DEFAULT_SETTINGS,model},'system','question')).rejects.toThrow('모델 ID');
    expect(fake.calls).toHaveLength(0);
  });
  it('API 키와 토큰·제공사 덮어쓰기는 제거하고 공식 인증 저장소 위치는 유지한다',()=>{
    const env=subscriptionEnvironment({PATH:'fixed',CODEX_HOME:'auth-location',OPENAI_API_KEY:'secret',ANTHROPIC_API_KEY:'secret',CLAUDE_CODE_OAUTH_TOKEN:'secret',ANTHROPIC_BASE_URL:'bad',NODE_OPTIONS:'--require bad',AZURE_OPENAI_ENDPOINT:'bad',AWS_SECRET_ACCESS_KEY:'secret'});
    expect(env).toMatchObject({PATH:'fixed',CODEX_HOME:'auth-location'});
    expect(JSON.stringify(env)).not.toContain('secret');expect(env.NODE_OPTIONS).toBeUndefined();expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
  });
  it('Codex ChatGPT 공식 상태만 구독으로 인정하며 상태 검사로 로그인하지 않는다',async()=>{
    fake.responses=[{stderr:'Logged in using ChatGPT'}];
    expect(await subscriptionStatus('codex')).toMatchObject({installed:true,authenticated:true});
    expect(fake.calls[0].args).toEqual(['login','status']);expect(fake.calls[0].options.shell).toBe(false);
    expect(existsSync(fake.calls[0].options.cwd as string)).toBe(false);
    fake.responses=[{stderr:'Logged in using an API key'}];expect((await subscriptionStatus('codex')).authenticated).toBe(false);
  });
  it('Windows npm shim은 shell 없이 고정 패키지 진입점을 Electron Node로 실행한다',async()=>{
    Object.defineProperty(process,'platform',{value:'win32'});
    for(const name of ['codex.exe','claude.exe'])rmSync(join(root,name),{force:true});
    const fs=await import('node:fs');fs.mkdirSync(join(root,'node_modules','@openai','codex','bin'),{recursive:true});
    writeFileSync(join(root,'codex.cmd'),'@node "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*');
    const entry=join(root,'node_modules','@openai','codex','bin','codex.js');writeFileSync(entry,'synthetic entry; never executed');
    fake.responses=[{stderr:'Logged in using ChatGPT'}];expect((await subscriptionStatus('codex')).authenticated).toBe(true);
    expect(fake.calls[0].args).toEqual([realpathSync(entry),'login','status']);expect(fake.calls[0].options.shell).toBe(false);
    expect(fake.calls[0].options.env).toMatchObject({ELECTRON_RUN_AS_NODE:'1'});
    expect(fake.calls[0].command).not.toMatch(/\.cmd$/);
  });
  it('Claude API 인증·알 수 없는 상태·비정상 종료는 구독 인증으로 인정하지 않는다',async()=>{
    for(const response of [{stdout:'{"loggedIn":true,"authMethod":"api_key"}'},{stdout:'{"loggedIn":true,"authMethod":"claude.ai"}',code:1},{stdout:'unknown status'}]){
      fake.responses=[response];expect((await subscriptionStatus('claude-code')).authenticated).toBe(false);
    }
    fake.responses=[{stdout:'{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}'}];expect((await subscriptionStatus('claude-code')).authenticated).toBe(true);
  });
  it('명시적 로그인만 공식 구독 로그인 명령을 실행하고 인증 URL은 반환하지 않는다',async()=>{
    fake.responses=[{stdout:'sensitive callback URL'},{stdout:'{"loggedIn":true,"authMethod":"claude.ai"}'}];
    const result=await loginSubscription('claude-code');expect(result.authenticated).toBe(true);expect(JSON.stringify(result)).not.toContain('callback');
    expect(fake.calls[0].args).toEqual(['auth','login','--claudeai']);
  });
  it('Claude는 도구·MCP·커스텀설정·세션저장을 끄고 질문은 stdin으로만 전달한다',async()=>{
    const question='synthetic " & $(not-a-shell-command)';
    fake.responses=[{stdout:'{"loggedIn":true,"authMethod":"claude.ai"}'},{stdout:'--safe-mode --tools --strict-mcp-config --no-session-persistence --disable-slash-commands'},{stdout:'{"result":"모의 답변","is_error":false}'}];
    expect(await chatSubscription({...DEFAULT_SETTINGS,subscriptionProvider:'claude-code'},'synthetic system',question)).toBe('모의 답변');
    const call=fake.calls[2];expect(call.args).toContain('--safe-mode');expect(call.args).toContain('--disable-slash-commands');expect(call.args[call.args.indexOf('--tools')+1]).toBe('');
    expect(call.args.join(' ')).not.toContain(question);expect(call.input).toContain(question);expect(call.options.shell).toBe(false);expect(existsSync(call.options.cwd as string)).toBe(false);
  });
  it('Codex는 사용자 설정·규칙·도구를 끄고 JSONL의 최종 텍스트만 읽는다',async()=>{
    fake.responses=[{stderr:'Logged in using ChatGPT'},{stdout:'--ignore-user-config --ignore-rules --ephemeral'},{stdout:'{"type":"item.completed","item":{"type":"agent_message","text":"모의 답변"}}\n'}];
    expect(await chatSubscription({...DEFAULT_SETTINGS,subscriptionProvider:'codex'},'system','question')).toBe('모의 답변');
    const call=fake.calls[2];expect(call.args).toContain('--ignore-user-config');expect(call.args).toContain('tools.view_image=false');expect(call.args).toContain('shell_tool');expect(call.args[call.args.indexOf('--sandbox')+1]).toBe('read-only');
  });
  it('안전 옵션이 없는 구버전은 실제 질문을 실행하기 전에 거부한다',async()=>{
    fake.responses=[{stderr:'Logged in using ChatGPT'},{stdout:'old CLI help'}];
    await expect(chatSubscription(DEFAULT_SETTINGS,'system','question')).rejects.toThrow('업데이트');expect(fake.calls).toHaveLength(2);
  });
  it('취소와 시간 초과는 실패 처리하며 임시 폴더를 정리한다',async()=>{
    fake.responses=[{hold:true}];const controller=new AbortController();
    const pending=subscriptionStatus('codex',controller.signal);const rejected=expect(pending).rejects.toThrow('취소');controller.abort();await rejected;
    expect(existsSync(fake.calls[0].options.cwd as string)).toBe(false);
    vi.useFakeTimers();fake.responses=[{hold:true}];const timeout=subscriptionStatus('codex');const timed=expect(timeout).rejects.toThrow('초과');await vi.advanceTimersByTimeAsync(15001);await timed;
  });
  it('비정상 생성 응답은 인증 정보가 담긴 원문을 노출하지 않는다',async()=>{
    fake.responses=[{stdout:'{"loggedIn":true,"authMethod":"claude.ai"}'},{stdout:'--safe-mode --tools --strict-mcp-config --no-session-persistence --disable-slash-commands'},{stdout:'sensitive token',code:1}];
    await expect(chatSubscription({...DEFAULT_SETTINGS,subscriptionProvider:'claude-code'},'system','question')).rejects.toThrow('구독 AI 요청이 실패');
  });
});
