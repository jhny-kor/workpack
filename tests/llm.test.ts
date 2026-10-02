import {createServer, type Server, type RequestListener} from 'node:http';
import {afterEach, describe, expect, it} from 'vitest';
import {chat, embeddings, requestApi} from '../src/main/llm/client';
import {DEFAULT_SETTINGS} from '../src/main/storage/store';
const servers:Server[]=[];
afterEach(async()=>{await Promise.all(servers.splice(0).map(s=>new Promise<void>(r=>{s.close(()=>r());s.closeAllConnections();})));});
async function mockApi(handler:RequestListener) {
  const server=createServer(handler);servers.push(server);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const address=server.address();if(!address||typeof address==='string')throw new Error('테스트 서버 주소 오류');
  return {...DEFAULT_SETTINGS,baseUrl:`http://127.0.0.1:${address.port}/v1`,model:'사내 모델 ID',embeddingModel:'사내 임베딩 ID'};
}
describe('OpenAI 호환 사내 API 경계',()=>{
  it('채팅을 취소하면 실제 HTTP 요청을 닫고 응답 시간 제한을 기다리지 않는다',async()=>{
    let entered!:()=>void;const received=new Promise<void>(r=>{entered=r;});const settings=await mockApi((req,_res)=>{req.resume();req.on('end',()=>entered());});const controller=new AbortController();const pending=chat(settings,'synthetic-key','검사','검사',controller.signal);const rejected=expect(pending).rejects.toThrow('취소');await received;controller.abort();await rejected;
  });
  it('설정한 모델과 개인 키로 실제 HTTP 요청을 보낸다',async()=>{
    let received:unknown,authorization:string|undefined;
    const settings=await mockApi((req,res)=>{authorization=req.headers.authorization;let raw='';req.on('data',b=>raw+=b);req.on('end',()=>{received=JSON.parse(raw);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:'연결 확인'}}]}));});});
    expect(await chat(settings,'synthetic-test-key','시스템','질문')).toBe('연결 확인');
    expect(authorization).toBe('Bearer synthetic-test-key');expect(received).toMatchObject({model:'사내 모델 ID',messages:[{role:'system',content:'시스템'},{role:'user',content:'질문'}]});
  });
  it('인증 실패 응답의 원문과 비밀값을 오류에 포함하지 않는다',async()=>{
    const settings=await mockApi((_req,res)=>{res.statusCode=401;res.end('synthetic-test-key');});
    await expect(requestApi(settings,'synthetic-test-key','models')).rejects.toThrow('API 키 또는 모델 사용 권한');
  });
  it('리디렉션을 따라가 개인 키를 다른 서버에 보내지 않는다',async()=>{
    let called=false;const other=await mockApi((_req,res)=>{called=true;res.end('{}');});
    const settings=await mockApi((_req,res)=>{res.statusCode=302;res.setHeader('Location',other.baseUrl);res.end();});
    await expect(requestApi(settings,'synthetic-test-key','models')).rejects.toThrow();expect(called).toBe(false);
  });
  it('순서가 뒤바뀐 임베딩 응답을 index 기준으로 정렬한다',async()=>{
    const settings=await mockApi((_req,res)=>res.end(JSON.stringify({data:[{index:1,embedding:[0,1]},{index:0,embedding:[1,0]}]})));
    expect((await embeddings(settings,'synthetic-test-key',['가','나'])).vectors).toEqual([[1,0],[0,1]]);
  });
  it('중복 index와 차원 불일치를 거부한다',async()=>{
    const settings=await mockApi((_req,res)=>res.end(JSON.stringify({data:[{index:0,embedding:[1,0]},{index:0,embedding:[1]}]})));
    await expect(embeddings(settings,'synthetic-test-key',['가','나'])).rejects.toThrow('임베딩 차원');
  });
  it('자격증명이 주소에 들어가거나 헤더 개행이 있으면 송신 전에 거부한다',async()=>{
    await expect(requestApi({...DEFAULT_SETTINGS,baseUrl:'https://user:pass@example.test'},'test','models')).rejects.toThrow('HTTP(S)');
    await expect(requestApi({...DEFAULT_SETTINGS,baseUrl:'http://127.0.0.1:1'},'key\r\ninjected','models')).rejects.toThrow('API 키 형식');
  });
});
