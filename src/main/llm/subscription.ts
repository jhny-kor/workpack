import {spawn} from 'node:child_process';
import {existsSync,readFileSync,realpathSync,mkdtempSync,rmSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import path from 'node:path';
import type {AppSettings,ReasoningEffort,SubscriptionModelCatalog,SubscriptionModelOption,SubscriptionProvider,SubscriptionStatus} from '../../shared/contracts';
import {CLAUDE_SUBSCRIPTION_MODELS} from '../../shared/subscription-models';

interface Executable {command:string;prefix:string[];node:boolean;}
interface Result {stdout:string;stderr:string;code:number|null;}
const names={codex:'Codex','claude-code':'Claude Code'};
function validProvider(value:SubscriptionProvider){if(value!=='codex'&&value!=='claude-code')throw new Error('지원하지 않는 구독 연결입니다.');return value;}

/** Subscription requests must never silently use inherited pay-as-you-go credentials. */
export function subscriptionEnvironment(source:NodeJS.ProcessEnv=process.env){
  const env={...source};
  for(const key of Object.keys(env))if(/^(OPENAI|CODEX|ANTHROPIC|CLAUDE|AWS|GOOGLE|AZURE|VERTEX|BEDROCK)_/i.test(key)&&key!=='CODEX_HOME')delete env[key];
  delete env.NODE_OPTIONS;delete env.NODE_PATH;delete env.ELECTRON_RUN_AS_NODE;
  delete env.CLAUDECODE;
  env.NO_COLOR='1';env.FORCE_COLOR='0';
  return env;
}

/** Resolve fixed CLI names only. npm .cmd wrappers are never executed through a shell. */
function locate(provider:SubscriptionProvider):Executable|null{
  const name=provider==='codex'?'codex':'claude',home=homedir(),win=process.platform==='win32';
  const folders=(process.env.PATH??'').split(path.delimiter).filter(p=>p&&path.isAbsolute(p));
  folders.push(path.join(home,'.local','bin'),path.join(home,'.npm-global','bin'));
  if(win&&process.env.APPDATA)folders.push(path.join(process.env.APPDATA,'npm'));
  if(!win)folders.push('/opt/homebrew/bin','/usr/local/bin','/usr/bin');
  for(const folder of [...new Set(folders)])for(const suffix of win?['.exe','.cmd']:['']){
    const file=path.join(folder,name+suffix);if(!existsSync(file))continue;
    try{
      if(suffix!=='.cmd')return {command:realpathSync(file),prefix:[],node:false};
      // Only known npm package entrypoints adjacent to the inspected shim are allowed.
      const relative=provider==='codex'?'node_modules/@openai/codex/bin/codex.js':'node_modules/@anthropic-ai/claude-code/cli.js';
      const shim=readFileSync(file,'utf8').replace(/\\/g,'/');
      if(!shim.includes(relative))continue;
      const entry=path.join(folder,relative);if(!existsSync(entry))continue;
      const nearby=path.join(folder,'node.exe');
      const node=existsSync(nearby)?nearby:folders.map(p=>path.join(p,'node.exe')).find(existsSync);
      // Packaged Electron can run npm's JS entrypoint using its own Node runtime.
      return {command:node??process.execPath,prefix:[realpathSync(entry)],node:!node};
    }catch{/* Ignore an inaccessible or unsupported installation, not arbitrary shell wrappers. */}
  }
  return null;
}

function run(exe:Executable,args:string[],cwd:string,input:string,timeout:number,signal?:AbortSignal):Promise<Result>{
  if(signal?.aborted)return Promise.reject(new Error('작업을 취소했습니다.'));
  return new Promise((resolve,reject)=>{
    let done=false,stdout='',stderr='',termination:Error|undefined;
    let stopTimer:ReturnType<typeof setTimeout>|undefined;
    const env=subscriptionEnvironment();if(exe.node)env.ELECTRON_RUN_AS_NODE='1';
    const child=spawn(exe.command,[...exe.prefix,...args],{cwd,env,shell:false,windowsHide:true,detached:process.platform!=='win32',stdio:['pipe','pipe','pipe']});
    const finish=(error?:Error,result?:Result)=>{if(done)return;done=true;clearTimeout(timer);clearTimeout(stopTimer);signal?.removeEventListener('abort',abort);if(error)reject(error);else resolve(result!);};
    const kill=()=>{
      if(!child.pid)return;
      if(process.platform==='win32'){
        const systemRoot=process.env.SystemRoot??'C:\\Windows';
        const killer=spawn(path.win32.join(systemRoot,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{shell:false,windowsHide:true,stdio:'ignore'});
        killer.on('error',()=>child.kill());killer.on('close',code=>{if(code!==0)child.kill();});
      }else{try{process.kill(-child.pid,'SIGKILL');}catch{child.kill('SIGKILL');}}
    };
    const stop=(error:Error)=>{
      if(done||termination)return;termination=error;kill();
      if(!child.pid){finish(error);return;}
      // Wait for close before removing cwd. Force tree termination again if a CLI stalls.
      stopTimer=setTimeout(()=>{kill();finish(error);},5000);
    };
    const abort=()=>stop(new Error('작업을 취소했습니다.'));
    const timer=setTimeout(()=>stop(new Error('구독 프로그램 응답 시간이 초과되었습니다.')),timeout);
    signal?.addEventListener('abort',abort,{once:true});
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',b=>{stdout+=b;});child.stderr.on('data',b=>{stderr+=b;});
    child.on('error',()=>finish(new Error('구독 프로그램을 실행하지 못했습니다. 설치 상태를 확인하세요.')));
    child.on('close',code=>finish(termination,{stdout,stderr,code}));
    child.stdin.on('error',()=>{/* A CLI may exit before consuming stdin; close determines success. */});
    child.stdin.end(input);
    if(signal?.aborted)abort();
  });
}

async function isolated<T>(callback:(cwd:string)=>Promise<T>){
  const cwd=mkdtempSync(path.join(tmpdir(),'workpack-subscription-'));
  try{return await callback(cwd);}finally{rmSync(cwd,{recursive:true,force:true});}
}

function authenticated(provider:SubscriptionProvider,result:Result){
  if(result.code!==0)return false;
  if(provider==='codex')return /logged in using chatgpt/i.test(result.stdout+'\n'+result.stderr)&&!/api.?key/i.test(result.stdout+'\n'+result.stderr);
  try{
    const state=JSON.parse(result.stdout) as {loggedIn?:boolean;authMethod?:string;subscriptionType?:string;apiProvider?:string};
    return state.loggedIn===true&&state.authMethod==='claude.ai'&&(!state.apiProvider||state.apiProvider==='firstParty');
  }catch{return false;}
}

export async function subscriptionStatus(provider:SubscriptionProvider,signal?:AbortSignal):Promise<SubscriptionStatus>{
  validProvider(provider);const exe=locate(provider);
  if(!exe)return {provider,installed:false,authenticated:false,message:`${names[provider]}를 먼저 설치하세요.`};
  const result=await isolated(cwd=>run(exe,provider==='codex'?['login','status']:['auth','status','--json'],cwd,'',15000,signal));
  const auth=authenticated(provider,result);
  return {provider,installed:true,authenticated:auth,message:auth?`${names[provider]} 구독 로그인을 확인했습니다.`:`${names[provider]} 구독 로그인이 필요합니다. API 키 인증은 구독 연결로 사용하지 않습니다.`};
}

/** Called only by an explicit user login action; never during bootstrap or chat. */
export async function loginSubscription(provider:SubscriptionProvider,signal?:AbortSignal):Promise<SubscriptionStatus>{
  validProvider(provider);const exe=locate(provider);if(!exe)return subscriptionStatus(provider,signal);
  const result=await isolated(cwd=>run(exe,provider==='codex'?['login']:['auth','login','--claudeai'],cwd,'',300000,signal));
  // Do not expose login stdout/stderr: they can contain authentication URLs or tokens.
  if(result.code!==0)throw new Error('구독 로그인을 완료하지 못했습니다. 공식 프로그램에서 로그인한 뒤 다시 확인하세요.');
  return subscriptionStatus(provider,signal);
}

/** Catalog choices are not proof that this subscription can run a model. */
export async function subscriptionModels(provider:SubscriptionProvider,signal?:AbortSignal):Promise<SubscriptionModelCatalog>{
  validProvider(provider);
  const status=await subscriptionStatus(provider,signal);
  if(!status.authenticated)throw new Error(status.message);
  if(provider==='claude-code')return {models:CLAUDE_SUBSCRIPTION_MODELS.map(model=>model.id),options:CLAUDE_SUBSCRIPTION_MODELS.map(model=>({...model,effortLevels:[...model.effortLevels]})),source:'official-models',message:'Claude 공식 상세 모델과 자동 버전 별칭입니다. Opus 5.5는 CLI v2.1.280 이상, Sonnet 5.5는 v2.1.284 이상이 필요합니다. 계정·조직별 사용 가능 여부는 응답 검사로 확인하세요. Fable·Best는 추가 크레딧을 사용할 수 있습니다. 별칭·조직 정책·자동 대체에 따라 실제 모델이 달라질 수 있습니다. 추론 수준은 지원이 확인된 상세 모델에서 선택하세요.'};
  const exe=locate(provider)!;
  return codexModels(exe,signal);
}

const reasoningLevels:ReasoningEffort[]=['none','minimal','low','medium','high','xhigh','max','ultra'];
function reasoningLevel(value:unknown):value is ReasoningEffort{return typeof value==='string'&&reasoningLevels.includes(value as ReasoningEffort);}
async function codexModels(exe:Executable,signal?:AbortSignal):Promise<SubscriptionModelCatalog>{
  return isolated(async cwd=>{
    const help=await run(exe,['debug','models','--help'],cwd,'',15000,signal);
    if(help.code!==0||!help.stdout.includes('--bundled'))throw new Error('모델 목록 조회를 지원하는 최신 Codex가 필요합니다. 기본 모델로 연결 검사는 가능합니다.');
    const result=await run(exe,['debug','models','-c','model_provider="openai"'],cwd,'',30000,signal);
    if(result.code!==0)throw new Error('Codex 모델 목록을 불러오지 못했습니다. 로그인·네트워크를 확인하세요.');
    try{
      const catalog=JSON.parse(result.stdout) as {models?:unknown};
      if(!Array.isArray(catalog.models))throw new Error();
      const options:SubscriptionModelOption[]=[];
      for(const entry of catalog.models){
        if(!entry||typeof entry!=='object')continue;
        const item=entry as {slug?:unknown;visibility?:unknown;display_name?:unknown;default_reasoning_level?:unknown;supported_reasoning_levels?:unknown};
        if(item.visibility!=='list'||typeof item.slug!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(item.slug)||options.some(option=>option.id===item.slug))continue;
        const effortLevels=[...new Set(Array.isArray(item.supported_reasoning_levels)?item.supported_reasoning_levels.flatMap(level=>{
          const effort=level&&typeof level==='object'?(level as {effort?:unknown}).effort:undefined;
          return reasoningLevel(effort)?[effort]:[];
        }):[])];
        options.push({id:item.slug,label:typeof item.display_name==='string'&&item.display_name.trim()?item.display_name:item.slug,effortLevels,...(reasoningLevel(item.default_reasoning_level)&&effortLevels.includes(item.default_reasoning_level)?{defaultEffort:item.default_reasoning_level}:{})});
      }
      if(!options.length)throw new Error();
      return {models:options.map(option=>option.id),options,source:'cli-catalog',message:'설치된 Codex의 모델별 추론 수준입니다. 캐시·동봉 목록일 수 있으며 계정 사용 권한을 보장하지 않습니다. 선택한 모델의 응답 검사로 확인하세요.'};
    }catch{throw new Error('Codex 모델 목록 형식이 올바르지 않습니다.');}
  });
}

export async function chatSubscription(settings:AppSettings,system:string,user:string,signal?:AbortSignal):Promise<string>{
  const provider=validProvider(settings.subscriptionProvider??'codex');
  const model=settings.model.trim();
  if(model&&!/^[a-zA-Z0-9][a-zA-Z0-9._:/[\]-]*$/.test(model))throw new Error('구독 모델 ID에는 영문·숫자와 모델 구분 문자만 입력하세요.');
  const effort=settings.reasoningEffort;
  if(effort!==undefined&&!reasoningLevel(effort))throw new Error('지원하지 않는 추론 수준입니다.');
  if(effort&&!model)throw new Error('추론 수준을 선택하려면 상세 모델을 먼저 선택하세요.');
  const status=await subscriptionStatus(provider,signal);
  if(!status.authenticated)throw new Error(status.message);
  const exe=locate(provider)!;
  return isolated(async cwd=>{
    const help=await run(exe,provider==='codex'?['exec','--help']:['--help'],cwd,'',15000,signal);
    const capabilities=help.stdout+help.stderr;
    const required=provider==='codex'?['--ignore-user-config','--ignore-rules','--ephemeral']:['--safe-mode','--tools','--strict-mcp-config','--no-session-persistence','--disable-slash-commands'];
    if(help.code!==0||required.some(flag=>!capabilities.includes(flag)))throw new Error(`${names[provider]}를 최신 버전으로 업데이트하세요. 안전한 구독 실행 옵션이 필요합니다.`);
    if(effort){
      if(provider==='claude-code'&&!capabilities.includes('--effort'))throw new Error('Claude Code를 최신 버전으로 업데이트하세요. 추론 수준 실행 옵션이 필요합니다.');
      const options=provider==='claude-code'?CLAUDE_SUBSCRIPTION_MODELS:(await codexModels(exe,signal)).options;
      if(!options.find(option=>option.id===model)?.effortLevels.includes(effort))throw new Error('선택한 모델에서 지원이 확인되지 않은 추론 수준입니다. 모델 목록을 새로 조회하거나 기본 수준을 선택하세요.');
    }
    const prompt=`${system}\n\n아래 사용자 질문과 제공된 근거만 사용하여 답변하세요. 도구를 사용하거나 파일을 읽지 마세요.\n\n${user}`;
    const args=provider==='codex'
      ?['exec','--ignore-user-config','--ignore-rules','--ephemeral','--skip-git-repo-check','--sandbox','read-only','--json','--color','never',...['shell_tool','unified_exec','hooks','plugins','apps','browser_use','computer_use','image_generation','multi_agent','memories','code_mode'].flatMap(feature=>['--disable',feature]),'-c','tools.view_image=false','-c','web_search="disabled"','-c','model_provider="openai"','-']
      :['--print','--safe-mode','--tools','','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--disable-slash-commands','--no-session-persistence','--output-format','json'];
    if(model){if(provider==='codex')args.splice(args.length-1,0,'--model',model);else args.push('--model',model);}
    if(effort){if(provider==='codex')args.splice(args.length-1,0,'-c',`model_reasoning_effort="${effort}"`);else args.push('--effort',effort);}
    const result=await run(exe,args,cwd,prompt,180000,signal);
    if(result.code!==0)throw new Error('구독 AI 요청이 실패했습니다. 로그인·구독 사용량·네트워크를 확인하세요.');
    if(provider==='claude-code'){
      try{const response=JSON.parse(result.stdout) as {result?:string;is_error?:boolean};if(response.is_error||!response.result?.trim())throw new Error();return response.result;}catch{throw new Error('Claude Code 응답 형식이 올바르지 않습니다.');}
    }
    let answer='',failed=false;
    for(const line of result.stdout.split(/\r?\n/)){
      try{const event=JSON.parse(line) as {type?:string;item?:{type?:string;text?:string}};if(event.type==='error'||event.type==='turn.failed')failed=true;if(event.type==='item.completed'&&event.item?.type==='agent_message'&&typeof event.item.text==='string')answer=event.item.text;}catch{/* Ignore non-JSON progress lines. */}
    }
    if(failed||!answer.trim())throw new Error('Codex가 답변을 반환하지 않았습니다.');return answer;
  });
}
