import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {Service,type Host} from '../src/main/service';
import {Store,DEFAULT_SETTINGS} from '../src/main/storage/store';
import {chat} from '../src/main/llm/client';
import {conversationAncestors,questionFreshness,sourceFingerprint} from '../src/main/questions';
import type {QuestionRecord} from '../src/shared/contracts';
vi.mock('../src/main/llm/client',async original=>({...await original<typeof import('../src/main/llm/client')>(),chat:vi.fn()}));
vi.mock('../src/main/embedding/local',()=>({getLocalModelStatus:()=>({ready:false,detail:'합성 시험'}),embedLocal:vi.fn().mockRejectedValue(new Error('합성 시험은 키워드 검색만 사용합니다.'))}));

const roots:string[]=[],stores:Store[]=[],services:Service[]=[];
const protection={encrypt:(value:string)=>Buffer.from(value),decrypt:(value:Uint8Array)=>Buffer.from(value).toString()};
function fixture(){const root=mkdtempSync(join(tmpdir(),'workpack-conversation-'));roots.push(root);const store=new Store(root,protection);stores.push(store);const file=join(root,'업무.workpack');const host:Host={platform:'test',chooseDocuments:async()=>[],saveFile:async()=>file,choosePackage:async()=>file,openPlaintext:async()=>{}};const service=new Service(store,host);services.push(service);return {root,store,service,file};}
function configureAi(store:Store){store.saveSettings({...DEFAULT_SETTINGS,baseUrl:'https://synthetic.invalid/v1',model:'synthetic-model',apiKey:'synthetic-test-key'});vi.mocked(chat).mockResolvedValue(JSON.stringify({answer:'정산 자료에서 확인합니다. [1]',usedCitationIds:['1'],missing:[]}));}
afterEach(()=>{for(const service of services.splice(0))service.dispose();for(const store of stores.splice(0))store.close();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});vi.clearAllMocks();});

describe('업무별 이어지는 대화와 답변 근거 최신성',()=>{
  it('이전 질문에 이어 질문하고 현재 근거를 다시 검색하며 새 대화는 분리한다',async()=>{
    const {store,service}=fixture(),work=await service.loadSampleWork();configureAi(store);
    await service.ask(work.work.id,'정산 금액');const first=(await service.listQuestions(work.work.id))[0];
    await service.ask(work.work.id,'그중 예외는?',{parentId:first.id});const second=(await service.listQuestions(work.work.id))[0];
    expect(second.parentId).toBe(first.id);expect(second.conversationId).toBe(first.conversationId);expect(second.answer.mode).toBe('ai');
    const prompt=JSON.parse(vi.mocked(chat).mock.calls.at(-1)![3]);expect(prompt.question).toBe('그중 예외는?');expect(prompt.conversation).toEqual([{question:first.question,answer:first.answer.text,contextOnly:true}]);expect(prompt.sources.length).toBeGreaterThan(0);expect(prompt.sources[0]).not.toHaveProperty('contextOnly');
    await service.ask(work.work.id,'정산');const fresh=(await service.listQuestions(work.work.id))[0];expect(fresh.parentId).toBeUndefined();expect(fresh.conversationId).not.toBe(first.conversationId);expect(JSON.parse(vi.mocked(chat).mock.calls.at(-1)![3])).not.toHaveProperty('conversation');
  });
  it('다른 업무·잘못된 식별자의 기록을 대화 맥락으로 사용할 수 없다',async()=>{
    const {store,service}=fixture(),work=await service.loadSampleWork(),other=await service.loadSampleWork();configureAi(store);
    await service.ask(work.work.id,'정산');const first=(await service.listQuestions(work.work.id))[0];
    await expect(service.ask(other.work.id,'그중 예외는?',{parentId:first.id})).rejects.toThrow('이 업무');
    await expect(service.ask(work.work.id,'정산',{parentId:'../other'})).rejects.toThrow('식별자');expect(store.listQuestions(other.work.id)).toHaveLength(0);
  });
  it('근거가 바뀐 과거 AI 답변을 맥락에 다시 보내지 않으며 현재 문서만 인용한다',async()=>{
    const {store,service}=fixture(),work=await service.loadSampleWork();configureAi(store);await service.ask(work.work.id,'정산');const first=(await service.listQuestions(work.work.id))[0];
    const detail=store.getWork(work.work.id);detail.documents[0].markdown+='\n새 정산 규칙';store.replaceChunks(work.work.id,detail.documents[0].id,[{id:randomUUID(),documentId:detail.documents[0].id,text:'새 정산 규칙을 담당자에게 확인한다.',location:'새 근거'}]);store.saveWork(detail,false);
    expect((await service.listQuestions(work.work.id))[0].freshness?.state).toBe('changed');await service.ask(work.work.id,'그 규칙은?',{parentId:first.id});
    const prompt=JSON.parse(vi.mocked(chat).mock.calls.at(-1)![3]);expect(prompt.conversation[0].answer).toBe('');expect(prompt.conversation[0].question).toBe('정산');expect(prompt.sources[0].text).toContain('새 정산 규칙');
  });
  it('내용이 유지되면 점검표 수정·재색인·날짜 갱신으로 답변을 오래된 것으로 표시하지 않는다',async()=>{
    const {store,service}=fixture(),work=await service.loadSampleWork();await service.ask(work.work.id,'정산');const first=(await service.listQuestions(work.work.id))[0];expect(first.freshness?.state).toBe('current');
    const detail=store.getWork(work.work.id);detail.documents[0].createdAt=new Date().toISOString();detail.work.owner='다른 담당자';store.saveWork(detail,false);store.setIndexStatus(work.work.id,{state:'pending',message:'재색인'});
    await service.saveHandoverItem(work.work.id,{title:'실제 시스템 접속',role:'receiver',assignee:'받는 사람',note:'',done:false});expect((await service.listQuestions(work.work.id))[0].freshness?.state).toBe('current');
  });
  it('삭제·검토 취소·변경 지문 없는 옛 기록을 구분하고 이전 답변 본문은 유지한다',async()=>{
    const {store,service}=fixture(),work=await service.loadSampleWork();await service.ask(work.work.id,'정산');const first=store.listQuestions(work.work.id)[0];
    const detail=store.getWork(work.work.id);detail.documents[0].secretReviewRequired=true;store.saveWork(detail,false);expect((await service.listQuestions(work.work.id))[0].freshness?.sources[0].state).toBe('unreviewed');
    detail.documents=[];store.saveWork(detail,false);expect((await service.listQuestions(work.work.id))[0]).toMatchObject({answer:{text:first.answer.text},freshness:{state:'changed',sources:[{state:'removed'}]}});
    const legacy:QuestionRecord={...first,id:randomUUID(),answer:{...first.answer,citations:[]}};store.putQuestion(work.work.id,legacy);expect((await service.listQuestions(work.work.id))[0].freshness?.state).toBe('unknown');
  });
  it('담당자 답변·승인 매뉴얼의 변경도 같은 기준으로 감지한다',async()=>{
    const {store,service}=fixture(),work=await service.loadSampleWork(),detail=store.getWork(work.work.id),confirmationId=randomUUID(),scenarioId=randomUUID();
    detail.confirmations.push({id:confirmationId,question:'정산 예외',answer:'정산 담당자 검토',assignee:'담당자',status:'reviewed',updatedAt:new Date().toISOString()});detail.scenarios.push({id:scenarioId,title:'정산 매뉴얼',condition:'예외',content:'직접 확인',status:'approved',approvedBy:'담당자',sourceRevision:detail.work.revision});
    const ids=['confirmation-'+confirmationId,'scenario-'+scenarioId],record:QuestionRecord={id:randomUUID(),question:'정산',createdAt:new Date().toISOString(),answer:{text:'기록',mode:'keyword',gaps:[],citations:ids.map(id=>({id:randomUUID(),documentId:id,name:'근거',text:'근거',location:'합성',sourceFingerprint:sourceFingerprint(detail,id)}))}};
    expect(questionFreshness(detail,record).state).toBe('current');detail.confirmations.at(-1)!.answer='변경';detail.scenarios.at(-1)!.status='needs-review';expect(questionFreshness(detail,record).sources.map(source=>source.state)).toEqual(['changed','unreviewed']);
  });
  it('대화와 최신성 지문을 재시작·암호화 패키지·업무 사본에 보존한다',async()=>{
    const {root,store,service}=fixture(),work=await service.loadSampleWork();await service.ask(work.work.id,'정산');const first=(await service.listQuestions(work.work.id))[0];await service.ask(work.work.id,'그중 예외는?',{parentId:first.id});
    await service.exportWork(work.work.id,'synthetic-password');const received=await service.importWork('synthetic-password');expect(received).not.toBeNull();const history=await service.listQuestions(received!.work.id);expect(history).toHaveLength(2);expect(history[0].parentId).toBe(history[1].id);expect(history[0].conversationId).toBe(history[1].conversationId);expect(history[0].id).not.toBe(first.id);expect(history.map(record=>record.freshness?.state)).toEqual(['current','current']);
    const copy=await service.duplicateWork(received!.work.id);const copied=await service.listQuestions(copy.work.id);expect(copied[0].parentId).toBe(copied[1].id);expect(copied[0].freshness?.state).toBe('current');
    service.dispose();store.close();stores.splice(stores.indexOf(store),1);const reopened=new Store(root,protection);stores.push(reopened);expect(reopened.listQuestions(work.work.id)[0].parentId).toBe(first.id);
  });
  it('대화 순환을 거부하고 보낼 이전 기록은 최근 여섯 차례로 제한한다',()=>{
    const records:QuestionRecord[]=[],conversationId=randomUUID();for(let i=0;i<9;i++)records.push({id:randomUUID(),conversationId,...(i?{parentId:records[i-1].id}:{}),question:String(i),answer:{text:'',citations:[],gaps:[],mode:'keyword'},createdAt:new Date().toISOString()});
    expect(conversationAncestors(records,records.at(-1)!.id).map(record=>record.question)).toEqual(['3','4','5','6','7','8']);records[0].parentId=records[1].id;expect(()=>conversationAncestors(records,records[0].id)).toThrow('연결');
  });
  it('대화 맥락에도 새로 등록한 비밀값을 가리고 실패·취소된 후속 질문은 저장하지 않는다',async()=>{
    const {store,service}=fixture(),work=await service.loadSampleWork(),secret='synthetic-future-secret';configureAi(store);await service.ask(work.work.id,'정산 '+secret);const parent=(await service.listQuestions(work.work.id))[0];store.putCredential(work.work.id,{system:'시스템',username:'담당자',note:'',secret});
    vi.mocked(chat).mockResolvedValue('형식 오류');await expect(service.ask(work.work.id,'그중 예외는?',{parentId:parent.id})).rejects.toThrow('형식');expect(JSON.stringify(vi.mocked(chat).mock.calls.at(-1))).not.toContain(secret);expect(store.listQuestions(work.work.id)).toHaveLength(1);
  });
});
