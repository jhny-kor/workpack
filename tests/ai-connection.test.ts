import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer,type Server} from 'node:http';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {Store,DEFAULT_SETTINGS} from '../src/main/storage/store';
import {SCHEMA_VERSION} from '../src/main/storage/migrations';
import {seal} from '../src/main/storage/vault';
import {Service,type Host} from '../src/main/service';
import type {AppSettings} from '../src/shared/contracts';
import {chatSubscription,loginSubscription,subscriptionStatus} from '../src/main/llm/subscription';
import {aiConfigured} from '../src/shared/ai-providers';
vi.mock('../src/main/llm/subscription',()=>({
  subscriptionStatus:vi.fn(async provider=>({provider,installed:true,authenticated:true,message:'합성 구독 인증'})),
  subscriptionModels:vi.fn(async()=>({models:['synthetic-subscription-model'],options:[{id:'synthetic-subscription-model',label:'합성 모델',effortLevels:['low','medium','high']}],source:'cli-catalog',message:'합성 목록 · 접근 미확인'})),
  loginSubscription:vi.fn(async provider=>({provider,installed:true,authenticated:true,message:'합성 로그인'})),
  chatSubscription:vi.fn(async()=>JSON.stringify({answer:'정산 자료를 대조합니다. [1]',usedCitationIds:['1'],missing:[]})),
}));
const roots:string[]=[],stores:Store[]=[],servers:Server[]=[];
const host:Host={platform:'test',chooseDocuments:async()=>[],saveFile:async()=>null,choosePackage:async()=>null,openPlaintext:async()=>{},runtimeChecks:async()=>[]};
function fixture(){const root=mkdtempSync(join(tmpdir(),'workpack-ai-profile-'));roots.push(root);const store=new Store(root,{encrypt:s=>Buffer.from(s),decrypt:b=>Buffer.from(b).toString()});stores.push(store);return {root,store,service:new Service(store,host)};}
function document(store:Store){const detail=store.createWork({title:'합성 업무',purpose:'검증',owner:'합성 담당자',cycle:'매월'}),id=randomUUID();detail.documents.push({id,name:'근거.txt',status:'ready',markdown:'정산 자료를 대조합니다.',createdAt:new Date().toISOString(),secretReviewRequired:false});store.saveWork(detail);store.replaceChunks(detail.work.id,id,[{id:randomUUID(),documentId:id,text:'정산 자료를 대조합니다.',location:'본문'}]);return detail.work.id;}
afterEach(async()=>{vi.clearAllMocks();await Promise.all(servers.splice(0).map(server=>new Promise<void>(r=>{server.close(()=>r());server.closeAllConnections();})));for(const store of stores.splice(0))store.close();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
describe('제공사별 개인 키와 실제 서비스 분기',()=>{
  it('구독 추론 수준을 저장·전달하며 변경 시 연결 확인을 무효화하고 API에는 적용하지 않는다',async()=>{
    const {service,store}=fixture();const input:AppSettings={...DEFAULT_SETTINGS,connectionMode:'subscription',subscriptionProvider:'codex',model:'synthetic-subscription-model',allowExternalAi:true,reasoningEffort:'medium'};
    await service.saveSettings(input);expect(store.getSettings().reasoningEffort).toBe('medium');await service.testConnection(input);expect(chatSubscription).toHaveBeenCalledWith(expect.objectContaining({reasoningEffort:'medium'}),expect.any(String),expect.any(String),expect.any(AbortSignal));expect((await service.bootstrap()).settings.connectionCheck?.state).toBe('verified');
    await service.saveSettings({...input,reasoningEffort:'high'});expect((await service.bootstrap()).settings.connectionCheck?.state).toBe('unverified');await service.saveSettings({...input,reasoningEffort:undefined});expect(store.getSettings().reasoningEffort).toBeUndefined();
    await expect(service.saveSettings({...input,reasoningEffort:'bad' as 'high'})).rejects.toThrow('추론 수준');await expect(service.saveSettings({...input,connectionMode:'api'})).rejects.toThrow('구독 연결');
  });
  it('구독 목록 조회는 응답 생성 없이 반환하고 잘못된 제공사는 거부한다',async()=>{
    const {service}=fixture();expect(await service.subscriptionModels('codex')).toMatchObject({models:['synthetic-subscription-model']});expect(chatSubscription).not.toHaveBeenCalled();expect((await service.bootstrap()).settings.connectionCheck?.state).toBe('unverified');
    await expect(service.subscriptionModels('bad' as 'codex')).rejects.toThrow('구독 서비스');
  });
  it('모델을 입력하지 않아도 목록을 조회하고 응답 생성 확인 상태는 바꾸지 않는다',async()=>{
    const {store,service}=fixture();const requests:string[]=[];
    const server=createServer((req,res)=>{requests.push(req.url??'');res.end(JSON.stringify({data:[{id:'synthetic-chat-model'}]}));});servers.push(server);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const address=server.address();if(!address||typeof address==='string')throw new Error();
    const input:AppSettings={...DEFAULT_SETTINGS,apiProvider:'local',baseUrl:`http://127.0.0.1:${address.port}/v1`,model:''};
    await service.saveSettings(input);expect(await service.getModels(input)).toEqual({models:['synthetic-chat-model']});expect(requests).toEqual(['/v1/models']);expect((await service.bootstrap()).settings.connectionCheck?.state).toBe('unverified');expect(store.getSettings().model).toBe('');
    await expect(service.getModels({...input,apiProvider:'openai',allowExternalAi:false,apiKey:'synthetic-key'})).rejects.toThrow('동의');expect(requests).toHaveLength(1);
  });
  it('선택 ID를 보존하고 ID 변경은 이전 연결 확인을 무효화하며 제어 문자는 거부한다',async()=>{
    const {store,service}=fixture();const input:AppSettings={...DEFAULT_SETTINGS,apiProvider:'openai',model:'synthetic',allowExternalAi:true,openaiOrganizationId:'org_synthetic',openaiProjectId:'proj_synthetic'};
    await service.saveSettings(input);expect(store.getSettings()).toMatchObject({openaiOrganizationId:'org_synthetic',openaiProjectId:'proj_synthetic'});
    const subscription={...input,connectionMode:'subscription' as const,subscriptionProvider:'codex' as const};await service.saveSettings(subscription);await service.testConnection(subscription);expect((await service.bootstrap()).settings.connectionCheck?.state).toBe('verified');
    await service.saveSettings({...subscription,openaiProjectId:'proj_changed'});expect((await service.bootstrap()).settings.connectionCheck?.state).toBe('unverified');
    await expect(service.saveSettings({...input,anthropicWorkspaceId:'bad\r\nheader'})).rejects.toThrow('제어');
  });
  it('제공사·서버 주소별 키를 암호화 보존하고 다른 대상으로 재사용하지 않는다',()=>{
    const {store,root}=fixture();
    const local={...DEFAULT_SETTINGS,apiProvider:'local' as const,baseUrl:'https://internal.example/v1'};
    const openai={...DEFAULT_SETTINGS,apiProvider:'openai' as const};
    store.saveSettings({...local,apiKey:'synthetic-local-key'});store.saveSettings({...openai,apiKey:'synthetic-openai-key'});
    expect(store.apiKey()).toBe('synthetic-openai-key');expect(store.apiKey(local)).toBe('synthetic-local-key');
    expect(store.apiKey({...local,baseUrl:'https://other.example/v1'})).toBe('');
    expect(store.apiKey({...openai,apiProvider:'anthropic'})).toBe('');
    expect(readFileSync(join(root,'knowledge.sqlite')).includes(Buffer.from('synthetic-openai-key'))).toBe(false);
    store.saveSettings({...DEFAULT_SETTINGS,connectionMode:'subscription',subscriptionProvider:'codex',apiKey:'ignored-subscription-key'});
    expect(store.apiKey()).toBe('');expect(store.getSettings().hasApiKey).toBe(false);expect(store.apiKey(openai)).toBe('synthetic-openai-key');
    store.saveSettings({...local,apiKey:''});expect(store.apiKey()).toBe('');expect(store.apiKey(openai)).toBe('synthetic-openai-key');
  });
  it('기존 DB v4의 단일 키를 주소에 연결하고 백업 후 현재 스키마로 이행한다',()=>{
    const f=fixture(),legacy={...DEFAULT_SETTINGS,baseUrl:'https://legacy.example/v1',model:'qwen'};
    f.store.db.prepare('INSERT INTO settings VALUES(1,?,?)').run(JSON.stringify(legacy),seal(Buffer.from('synthetic-legacy-key'),f.store.key));f.store.db.exec('PRAGMA user_version=4');f.store.close();stores.splice(stores.indexOf(f.store),1);
    const reopened=new Store(f.root,{encrypt:s=>Buffer.from(s),decrypt:b=>Buffer.from(b).toString()});stores.push(reopened);
    expect(reopened.db.prepare('PRAGMA user_version').get()).toMatchObject({user_version:SCHEMA_VERSION});expect(readdirSync(join(f.root,'backups')).some(file=>file.startsWith('knowledge-v4-'))).toBe(true);
    expect(reopened.apiKey()).toBe('synthetic-legacy-key');reopened.saveSettings({...legacy,apiProvider:'local'});expect(reopened.apiKey()).toBe('synthetic-legacy-key');
    expect(reopened.apiKey({...legacy,apiProvider:'openai'})).toBe('');
  });
  it('다른 제공사로 전환해도 이전 키를 질문과 답변 근거에서 가린다',()=>{
    const {store}=fixture(),id=document(store);store.saveSettings({...DEFAULT_SETTINGS,apiProvider:'openai',apiKey:'synthetic-old-key'});store.saveSettings({...DEFAULT_SETTINGS,apiProvider:'anthropic',apiKey:'synthetic-new-key'});
    expect(store.sanitize(id,'synthetic-old-key synthetic-new-key')).not.toMatch(/synthetic-(old|new)-key/u);
    store.putQuestion(id,{id:randomUUID(),question:'synthetic-old-key',createdAt:new Date().toISOString(),answer:{text:'synthetic-new-key',mode:'ai',citations:[],gaps:[]}});
    expect(JSON.stringify(store.listQuestions(id))).not.toMatch(/synthetic-(old|new)-key/u);
  });
  it('공식 구독 호출 결과를 기존 근거 검증과 질문 기록에 연결한다',async()=>{
    const {store,service}=fixture(),id=document(store);
    await service.saveSettings({...DEFAULT_SETTINGS,connectionMode:'subscription',subscriptionProvider:'codex',allowExternalAi:true,embeddingProvider:'internal'});
    expect(store.getSettings().embeddingProvider).toBe('local');
    const answer=await service.ask(id,'정산');expect(answer.mode).toBe('ai');expect(answer.citations).toHaveLength(1);expect(store.listQuestions(id)).toHaveLength(1);
    expect(chatSubscription).toHaveBeenCalledWith(expect.objectContaining({subscriptionProvider:'codex'}),expect.any(String),expect.stringContaining('정산'),expect.any(AbortSignal));
    expect((await service.testConnection(store.getSettings())).ok).toBe(true);expect((await service.bootstrap()).settings.connectionCheck?.state).toBe('verified');
  });
  it('로그인은 명시적 호출에서만 실행하고 잘못된 서비스는 호출 전에 거부한다',async()=>{
    const {service}=fixture();await service.bootstrap();expect(loginSubscription).not.toHaveBeenCalled();expect(subscriptionStatus).not.toHaveBeenCalled();
    expect(await service.loginSubscription('claude-code')).toMatchObject({provider:'claude-code',authenticated:true});
    await expect(service.loginSubscription('other' as 'codex')).rejects.toThrow('구독 서비스');expect(loginSubscription).toHaveBeenCalledTimes(1);
  });
  it('외부 전송 미동의와 잘못된 제공사는 외부 호출 전에 거부한다',async()=>{
    const {service}=fixture();await expect(service.testConnection({...DEFAULT_SETTINGS,connectionMode:'subscription',subscriptionProvider:'codex'})).rejects.toThrow('동의');expect(chatSubscription).not.toHaveBeenCalled();
    await expect(service.saveSettings({...DEFAULT_SETTINGS,apiProvider:'unknown' as 'local'})).rejects.toThrow('AI 연결 방식');
    expect(aiConfigured({...DEFAULT_SETTINGS,apiProvider:'openai',model:'synthetic',hasApiKey:true})).toBe(false);
    expect(aiConfigured({...DEFAULT_SETTINGS,apiProvider:'local',baseUrl:'http://127.0.0.1:1',model:'synthetic',hasApiKey:false})).toBe(true);
  });
  it('새 주소의 연결 검사에 저장된 다른 서버 키를 보내지 않는다',async()=>{
    const {store,service}=fixture();let received:string|undefined;
    const server=createServer((req,res)=>{received=req.headers.authorization;req.resume();req.on('end',()=>res.end(JSON.stringify(req.url?.endsWith('/models')?{data:[]}:{choices:[{message:{content:'OK'}}]})));});servers.push(server);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const address=server.address();if(!address||typeof address==='string')throw new Error();
    const input:AppSettings={...DEFAULT_SETTINGS,apiProvider:'local',baseUrl:`http://127.0.0.1:${address.port}/v1`,model:'synthetic'};
    store.saveSettings({...input,baseUrl:'https://previous.example/v1',apiKey:'synthetic-other-key'});await service.testConnection(input);expect(received).toBeUndefined();
  });
});
