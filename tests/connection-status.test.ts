import {createServer,type Server,type ServerResponse} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it} from 'vitest';
import {Service,type Host} from '../src/main/service';
import {Store,DEFAULT_SETTINGS} from '../src/main/storage/store';
import type {AppSettings} from '../src/shared/contracts';

const roots:string[]=[],stores:Store[]=[],servers:Server[]=[];
const key='synthetic-connection-key';
const host:Host={platform:'test',chooseDocuments:async()=>[],saveFile:async()=>null,choosePackage:async()=>null,openPlaintext:async()=>{},runtimeChecks:async()=>[]};
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'workpack-connection-status-'));roots.push(root);
  const store=new Store(root,{encrypt:s=>Buffer.from(s),decrypt:b=>Buffer.from(b).toString()});stores.push(store);
  return {store,service:new Service(store,host)};
}
function reply(res:ServerResponse,value:unknown){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));}
async function api(){
  let fail=false,hold=false,release:undefined|(()=>void),received:undefined|(()=>void);
  const server=createServer((req,res)=>{
    req.resume();req.on('end',()=>{
      if(req.url==='/v1/models'){reply(res,{data:[{id:'synthetic-model'}]});return;}
      const respond=()=>{if(fail){res.statusCode=401;reply(res,{error:'synthetic error'});}else reply(res,{choices:[{message:{content:'OK'}}]});};
      if(hold){release=respond;received?.();}else respond();
    });
  });servers.push(server);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();if(!address||typeof address==='string')throw new Error('합성 서버 주소 오류');
  const settings:AppSettings={...DEFAULT_SETTINGS,baseUrl:`http://127.0.0.1:${address.port}/v1`,model:'synthetic-model'};
  return {settings,fail:()=>{fail=true;},hold:()=>{hold=true;return new Promise<void>(resolve=>{received=resolve;});},release:()=>release?.()};
}
afterEach(async()=>{
  await Promise.all(servers.splice(0).map(server=>new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();})));
  for(const store of stores.splice(0))store.close();
  for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});
});
describe('사내 AI 연결 확인의 현재 설정·세션 경계',()=>{
  it('저장된 설정의 성공을 시각과 함께 반환하되 키와 확인 상태를 영구 저장하지 않는다',async()=>{
    const {service,store}=fixture(),server=await api();await service.saveSettings({...server.settings,apiKey:key});
    expect((await service.bootstrap()).settings.connectionCheck).toEqual({state:'unverified'});
    await service.testConnection(server.settings);
    const settings=(await service.bootstrap()).settings;
    expect(settings.connectionCheck).toMatchObject({state:'verified',checkedAt:expect.any(String)});
    expect(Number.isFinite(Date.parse(settings.connectionCheck!.checkedAt!))).toBe(true);
    expect(JSON.stringify(settings)).not.toContain(key);
    expect(store.getSettings().connectionCheck).toBeUndefined();
    expect((await new Service(store,host).bootstrap()).settings.connectionCheck).toEqual({state:'unverified'});
  });
  it('현재 설정을 다시 검사해 실패하면 이전 성공 대신 실패를 표시한다',async()=>{
    const {service}=fixture(),server=await api();await service.saveSettings({...server.settings,apiKey:key});await service.testConnection(server.settings);
    server.fail();await expect(service.testConnection(server.settings)).rejects.toThrow('API 키');
    expect((await service.bootstrap()).settings.connectionCheck).toMatchObject({state:'failed',checkedAt:expect.any(String)});
  });
  it('검사를 취소하면 성공이나 실패로 표시하지 않는다',async()=>{
    const {service}=fixture(),server=await api();await service.saveSettings({...server.settings,apiKey:key});await service.testConnection(server.settings);
    const received=server.hold(),pending=service.testConnection(server.settings),rejected=expect(pending).rejects.toThrow('취소');
    await received;await service.cancelOperation('settings');await rejected;
    expect((await service.bootstrap()).settings.connectionCheck).toEqual({state:'unverified'});
  });
  it('미저장 초안의 성공은 저장된 설정에 적용하지 않으며 같은 초안을 저장할 때 적용한다',async()=>{
    const {service}=fixture(),server=await api();await service.saveSettings({...server.settings,apiKey:key});
    const draft={...server.settings,model:'synthetic-draft-model',apiKey:'synthetic-draft-key'};await service.testConnection(draft);
    expect((await service.bootstrap()).settings.connectionCheck).toEqual({state:'unverified'});
    expect((await service.saveSettings(draft)).connectionCheck?.state).toBe('verified');
  });
  it.each(['model','baseUrl','apiKey','caPath'] as const)('%s 변경과 원상복구로 과거 성공이 부활하지 않는다',async(field)=>{
    const {service}=fixture(),server=await api(),original={...server.settings,apiKey:key};await service.saveSettings(original);await service.testConnection(server.settings);
    const values={model:'synthetic-other-model',baseUrl:server.settings.baseUrl+'/other',apiKey:'synthetic-other-key',caPath:join(tmpdir(),'synthetic-unused-ca.pem')};
    expect((await service.saveSettings({...original,[field]:values[field]})).connectionCheck).toEqual({state:'unverified'});
    expect((await service.saveSettings({...original,caPath:''})).connectionCheck).toEqual({state:'unverified'});
  });
  it('검색 설정이나 첫 설정 단계만 저장하면 같은 채팅 설정의 확인 결과를 유지한다',async()=>{
    const {service}=fixture(),server=await api();await service.saveSettings({...server.settings,apiKey:key});await service.testConnection(server.settings);
    const check=(await service.bootstrap()).settings.connectionCheck;
    const saved=await service.saveSettings({...server.settings,embeddingProvider:'internal',embeddingModel:'synthetic-embedding',embeddingBaseUrl:server.settings.baseUrl+'/embedding',setupComplete:true,setupStep:4});
    expect(saved.connectionCheck).toEqual(check);
  });
  it('실행 중 키를 바꾸면 늦게 도착한 성공이 현재 설정이나 원상복구 설정을 확인하지 않는다',async()=>{
    const {service}=fixture(),server=await api();await service.saveSettings({...server.settings,apiKey:key});
    const received=server.hold(),pending=service.testConnection(server.settings);await received;
    await service.saveSettings({...server.settings,apiKey:'synthetic-new-key'});server.release();await pending;
    expect((await service.bootstrap()).settings.connectionCheck).toEqual({state:'unverified'});
    expect((await service.saveSettings({...server.settings,apiKey:key})).connectionCheck).toEqual({state:'unverified'});
  });
});
