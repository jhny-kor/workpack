import {createServer,type Server,type IncomingHttpHeaders} from 'node:http';
import {afterEach,describe,expect,it} from 'vitest';
import {chat,embeddings,listModels,requestApi} from '../src/main/llm/client';
import {DEFAULT_SETTINGS} from '../src/main/storage/store';
import type {AppSettings,ApiProvider} from '../src/shared/contracts';
const servers:Server[]=[];
afterEach(async()=>{await Promise.all(servers.splice(0).map(server=>new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();})));});
async function mock(provider:ApiProvider,response:unknown,status=200){
  const received:{path?:string;headers?:IncomingHttpHeaders;body?:any}={};
  const server=createServer((req,res)=>{received.path=req.url;received.headers=req.headers;let raw='';req.on('data',data=>raw+=data);req.on('end',()=>{received.body=raw?JSON.parse(raw):undefined;res.statusCode=status;res.end(JSON.stringify(response));});});
  servers.push(server);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw new Error('모의 서버 주소 오류');
  const settings:AppSettings={...DEFAULT_SETTINGS,apiProvider:provider,connectionMode:'api',allowExternalAi:true,baseUrl:`http://127.0.0.1:${address.port}/v1`,model:'sample-model'};
  return {received,settings};
}
describe('회사별 API 모의 서버 연결',()=>{
  it('OpenAI는 Bearer와 채팅 규격을 사용하며 키는 본문에 넣지 않는다',async()=>{
    const {settings,received}=await mock('openai',{choices:[{message:{content:'OpenAI 답변'}}]});
    expect(await chat(settings,'synthetic-provider-key','시스템','질문')).toBe('OpenAI 답변');
    expect(received.path).toBe('/v1/chat/completions');expect(received.headers?.authorization).toBe('Bearer synthetic-provider-key');
    expect(received.body).toMatchObject({model:'sample-model',max_completion_tokens:1800,messages:[{role:'system',content:'시스템'},{role:'user',content:'질문'}]});
    expect(JSON.stringify(received.body)).not.toContain('synthetic-provider-key');expect(received.body.temperature).toBeUndefined();
  });
  it('Anthropic은 x-api-key와 버전 헤더 및 별도 시스템 필드를 사용한다',async()=>{
    const {settings,received}=await mock('anthropic',{content:[{type:'thinking',thinking:'비공개'},{type:'text',text:'Claude 답변'}]});
    expect(await chat(settings,'synthetic-provider-key','시스템','질문')).toBe('Claude 답변');
    expect(received.path).toBe('/v1/messages');expect(received.headers?.['x-api-key']).toBe('synthetic-provider-key');expect(received.headers?.['anthropic-version']).toBe('2023-06-01');expect(received.headers?.authorization).toBeUndefined();
    expect(received.body).toEqual({model:'sample-model',system:'시스템',messages:[{role:'user',content:'질문'}],max_tokens:1800});
  });
  it('Google은 키를 URL 대신 헤더로 보내고 사고 과정을 답변에서 제외한다',async()=>{
    const {settings,received}=await mock('google',{candidates:[{content:{parts:[{thought:true,text:'비공개'},{text:'Gemini 답변'}]}}]});
    settings.model='models/gemini-test';
    expect(await chat(settings,'synthetic-provider-key','시스템','질문')).toBe('Gemini 답변');
    expect(received.path).toBe('/v1/models/gemini-test:generateContent');expect(received.headers?.['x-goog-api-key']).toBe('synthetic-provider-key');expect(received.path).not.toContain('key');
    expect(received.body).toMatchObject({systemInstruction:{parts:[{text:'시스템'}]},contents:[{role:'user',parts:[{text:'질문'}]}]});
  });
  it('명시적 로컬 서버는 키 없이 연결하고 기존 설정은 키 요구를 유지한다',async()=>{
    const {settings,received}=await mock('local',{choices:[{message:{content:'로컬 답변'}}]});
    expect(await chat(settings,'','시스템','질문')).toBe('로컬 답변');expect(received.headers?.authorization).toBeUndefined();
    const legacy={...settings,apiProvider:undefined};await expect(chat(legacy,'','시스템','질문')).rejects.toThrow('API 키');expect(received.body).toMatchObject({temperature:0.1,max_tokens:1800});
  });
  it.each(['openai','anthropic','google'] as const)('%s는 키 또는 외부 전송 동의가 없으면 송신하지 않는다',async provider=>{
    const {settings,received}=await mock(provider,{});
    await expect(chat(settings,'','시스템','질문')).rejects.toThrow('API 키');await expect(chat({...settings,allowExternalAi:false},'synthetic-provider-key','시스템','질문')).rejects.toThrow('동의');
    expect(received.path).toBeUndefined();
  });
  it.each(['openai','anthropic'] as const)('%s 모델 목록 ID를 공통 목록으로 변환한다',async provider=>{
    const {settings,received}=await mock(provider,{data:[{id:'model-a'},{id:'model-a'},{id:'model-b'}]});
    expect(await listModels(settings,'synthetic-provider-key')).toEqual(['model-a','model-b']);expect(received.path).toBe('/v1/models');
  });
  it('Google 모델 목록은 생성 가능한 모델만 반환한다',async()=>{
    const {settings}=await mock('google',{models:[{name:'models/gemini-test',supportedGenerationMethods:['generateContent']},{name:'models/embedding-test',supportedGenerationMethods:['embedContent']}]});
    expect(await listModels(settings,'synthetic-provider-key')).toEqual(['gemini-test']);
  });
  it('회사별 오류 원문·키·업무 내용을 사용자 오류에 노출하지 않는다',async()=>{
    const {settings}=await mock('anthropic',{error:{message:'synthetic-provider-key 비밀 업무'}},400);
    await expect(chat(settings,'synthetic-provider-key','시스템','질문')).rejects.toThrow('AI API 요청 설정');try{await chat(settings,'synthetic-provider-key','시스템','질문');}catch(error){expect(String(error)).not.toContain('비밀 업무');expect(String(error)).not.toContain('synthetic-provider-key');}
  });
  it('구독과 외부 제공사는 내부 임베딩에 개인 채팅 키를 전달하지 않는다',async()=>{
    const {settings,received}=await mock('openai',{});
    await expect(embeddings(settings,'synthetic-provider-key',['문서'])).rejects.toThrow('로컬 검색 모델');
    await expect(requestApi({...settings,connectionMode:'subscription'},'synthetic-provider-key','models')).rejects.toThrow('공식 로그인');
    expect(received.path).toBeUndefined();
  });
  it('주소 자격증명·쿼리·상대 경로와 Google 모델 경로 주입을 송신 전에 거부한다',async()=>{
    const {settings,received}=await mock('google',{});
    await expect(chat({...settings,model:'../other'},'synthetic-provider-key','시스템','질문')).rejects.toThrow('모델 ID');
    await expect(requestApi({...settings,baseUrl:settings.baseUrl+'?key=secret'},'synthetic-provider-key','models')).rejects.toThrow('HTTP(S)');
    await expect(requestApi(settings,'synthetic-provider-key','../models')).rejects.toThrow('경로');expect(received.path).toBeUndefined();
  });
  it('외부 회사 API는 루프백 모의 서버 외에는 평문 HTTP를 거부한다',async()=>{
    await expect(requestApi({...DEFAULT_SETTINGS,apiProvider:'openai',allowExternalAi:true,baseUrl:'http://example.test/v1'},'synthetic-provider-key','models')).rejects.toThrow('HTTPS');
  });
  it('잘못된 응답과 비ASCII 키를 원문 노출 없이 거부한다',async()=>{
    const {settings,received}=await mock('anthropic',null);
    await expect(chat(settings,'synthetic-provider-key','시스템','질문')).rejects.toThrow('응답 형식');
    received.path=undefined;
    await expect(chat(settings,'비밀키','시스템','질문')).rejects.toThrow('API 키 형식');expect(received.path).toBeUndefined();
  });
  it.each(['google','anthropic'] as const)('%s 모델 목록 다음 페이지를 읽고 키를 쿼리로 전달하지 않는다',async provider=>{
    const paths:string[]=[];const server=createServer((req,res)=>{paths.push(req.url??'');const next=req.url?.includes('?');res.end(JSON.stringify(provider==='google'?{models:[{name:next?'models/b':'models/a',supportedGenerationMethods:['generateContent']}],...(!next?{nextPageToken:'next token'}:{})}:{data:[{id:next?'b':'a'}],has_more:!next,last_id:'a'}));});
    servers.push(server);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw new Error('모의 서버 주소 오류');
    expect(await listModels({...DEFAULT_SETTINGS,apiProvider:provider,allowExternalAi:true,baseUrl:`http://127.0.0.1:${address.port}/v1`},'synthetic-provider-key')).toEqual(['a','b']);
    expect(paths).toHaveLength(2);expect(paths[1]).toContain(provider==='google'?'pageToken=next+token':'after_id=a');expect(paths.join('')).not.toContain('synthetic-provider-key');
  });
  it('OpenAI 조직·프로젝트 ID는 공식 헤더에만 전달한다',async()=>{
    const {settings,received}=await mock('openai',{data:[{id:'sample-model'}]});
    settings.openaiOrganizationId='org-synthetic';settings.openaiProjectId='proj_synthetic';
    await listModels(settings,'not-a-fixed-prefix-key');
    expect(received.headers?.['openai-organization']).toBe('org-synthetic');expect(received.headers?.['openai-project']).toBe('proj_synthetic');
    expect(received.body).toBeUndefined();expect(received.path).toBe('/v1/models');
  });
  it('Anthropic 다중 워크스페이스 ID를 공식 헤더로 전달한다',async()=>{
    const {settings,received}=await mock('anthropic',{content:[{type:'text',text:'답변'}]});
    settings.anthropicWorkspaceId='wrkspc_synthetic';await chat(settings,'not-a-fixed-prefix-key','시스템','질문');
    expect(received.headers?.['anthropic-workspace-id']).toBe('wrkspc_synthetic');expect(JSON.stringify(received.body)).not.toContain('wrkspc_synthetic');
  });
  it.each(['openaiOrganizationId','openaiProjectId','anthropicWorkspaceId'] as const)('%s 헤더 주입·비ASCII 값은 송신 전에 거부한다',async field=>{
    const {settings,received}=await mock(field==='anthropicWorkspaceId'?'anthropic':'openai',{});
    for(const value of ['synthetic\r\nInjected: value','한글ID','with space'])await expect(listModels({...settings,[field]:value},'synthetic-provider-key')).rejects.toThrow('ID');
    expect(received.path).toBeUndefined();
  });
  it('다른 제공사의 부가 ID는 전달하지 않는다',async()=>{
    const {settings,received}=await mock('local',{choices:[{message:{content:'답변'}}]});
    await chat({...settings,openaiOrganizationId:'org-synthetic',openaiProjectId:'proj_synthetic',anthropicWorkspaceId:'wrkspc_synthetic'},'','시스템','질문');
    for(const header of ['openai-organization','openai-project','anthropic-workspace-id'])expect(received.headers?.[header]).toBeUndefined();
  });
  it.each([
    [401,{code:'invalid_api_key'},'API 키가 유효'],
    [403,{type:'permission_error'},'사용 권한'],
    [429,{code:'insufficient_quota'},'잔액·결제'],
    [429,{type:'rate_limit_error'},'요청 속도'],
    [400,{status:'INVALID_ARGUMENT'},'요청 설정'],
    [404,{code:'model_not_found'},'채팅 모델 ID'],
    [400,{details:[{reason:'API_KEY_INVALID'}]},'API 키가 유효'],
    [500,{code:'synthetic-secret-code'},'요청이 실패'],
  ])('HTTP %s 오류를 원문 없이 구분한다',async(status,error,message)=>{
    const {settings}=await mock('openai',{error:{...error,message:'synthetic-provider-key 비밀 업무'}},status as number);
    try{await chat(settings,'synthetic-provider-key','시스템','질문');expect.fail('오류 응답을 성공으로 처리함');}catch(result){expect(String(result)).toContain(message);expect(String(result)).not.toContain('비밀 업무');expect(String(result)).not.toContain('synthetic-provider-key');expect((result as {code?:string}).code).not.toBe('synthetic-secret-code');}
  });
  it.each(['o1','o1-2024-12-17','o3-mini','o4-mini','gpt-5','gpt-5.1'])('%s OpenAI 모델은 developer 지시문을 사용한다',async model=>{
    const {settings,received}=await mock('openai',{choices:[{message:{content:'답변'}}]});
    await chat({...settings,model},'synthetic-provider-key','시스템','질문');expect(received.body.messages[0]).toEqual({role:'developer',content:'시스템'});
  });
  it.each(['gpt-4o','o1-preview','o1-mini','sample-model'])('%s 구형·알 수 없는 모델은 system 지시문을 보존한다',async model=>{
    const {settings,received}=await mock('openai',{choices:[{message:{content:'답변'}}]});
    await chat({...settings,model},'synthetic-provider-key','시스템','질문');expect(received.body.messages[0].role).toBe('system');
  });
  it('로컬의 OpenAI 모양 모델 ID는 기존 프로토콜을 보존한다',async()=>{
    const {settings,received}=await mock('local',{choices:[{message:{content:'답변'}}]});
    await chat({...settings,model:'gpt-5'},'','시스템','질문');expect(received.body.messages[0].role).toBe('system');expect(received.body.max_tokens).toBe(1800);expect(received.body.max_completion_tokens).toBeUndefined();
  });
});
