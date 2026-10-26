import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {Service,type Host} from '../src/main/service';
import {Store,DEFAULT_SETTINGS} from '../src/main/storage/store';
import {chat} from '../src/main/llm/client';
import {openWorkpack,writeWorkpack} from '../src/main/workpack/container';
import type {QuestionRecord} from '../src/shared/contracts';
vi.mock('../src/main/llm/client',async original=>({...await original<typeof import('../src/main/llm/client')>(),chat:vi.fn()}));
const roots:string[]=[],stores:Store[]=[];
const protection={encrypt:(s:string)=>Buffer.from(s),decrypt:(b:Uint8Array)=>Buffer.from(b).toString()};
function fixture(){const root=mkdtempSync(join(tmpdir(),'workpack-questions-'));roots.push(root);const store=new Store(root,protection);stores.push(store);const file=join(root,'업무.workpack');const host:Host={platform:'test',chooseDocuments:async()=>[],saveFile:async()=>file,choosePackage:async()=>file,openPlaintext:async()=>{}};return {root,store,file,service:new Service(store,host)};}
function record(question='합성 질문'):QuestionRecord{return {id:randomUUID(),question,createdAt:new Date().toISOString(),answer:{text:'합성 답변',citations:[],gaps:[],mode:'ai'}};}
afterEach(()=>{vi.resetAllMocks();for(const store of stores.splice(0))store.close();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
describe('업무별 암호화 질문 기록',()=>{
  it('질문·답변·인용·시각을 저장하고 재실행 후 보존하며 다른 업무와 분리한다',async()=>{
    const {root,store,service}=fixture(),work=await service.loadSampleWork(),other=await service.loadSampleWork();
    const answer=await service.ask(work.work.id,'정산 금액');const history=await service.listQuestions(work.work.id);
    expect(history).toHaveLength(1);expect(history[0]).toMatchObject({question:'정산 금액',answer});expect(Number.isFinite(Date.parse(history[0].createdAt))).toBe(true);expect(await service.listQuestions(other.work.id)).toEqual([]);
    const cipher=store.db.prepare('SELECT cipher FROM question_history WHERE work_id=?').get(work.work.id) as {cipher:Uint8Array};expect(Buffer.from(cipher.cipher).includes(Buffer.from('정산 금액'))).toBe(false);
    store.close();stores.splice(stores.indexOf(store),1);const reopened=new Store(root,protection);stores.push(reopened);expect(reopened.listQuestions(work.work.id)).toEqual(history.map(({freshness:_freshness,...record})=>record));
  });
  it('AI 응답과 근거 없는 키워드 응답을 모두 한 번씩 기록하고 업무 승인·색인·revision은 바꾸지 않는다',async()=>{
    const {store,service}=fixture(),work=await service.loadSampleWork();const detail=store.getWork(work.work.id);detail.scenarios.push({id:randomUUID(),title:'승인',condition:'정산',content:'정산 담당자 확인',status:'approved',approvedBy:'담당자',approvedAt:new Date().toISOString(),sourceRevision:detail.work.revision+1});store.saveWork(detail,false);const before=store.getWork(work.work.id);
    store.saveSettings({...DEFAULT_SETTINGS,baseUrl:'https://internal.invalid/v1',model:'synthetic-model',apiKey:'synthetic-key'});
    vi.mocked(chat).mockResolvedValue(JSON.stringify({answer:'정산 확인 [1]',usedCitationIds:['1'],missing:[]}));
    expect((await service.ask(work.work.id,'정산')).mode).toBe('ai');expect((await service.ask(work.work.id,'아무근거없는외계규칙')).mode).toBe('keyword');expect(store.listQuestions(work.work.id)).toHaveLength(2);expect(store.getWork(work.work.id)).toEqual(before);
    expect(await service.search(work.work.id,'아무근거없는외계규칙')).toEqual([]);
  });
  it('형식 실패·취소·진행 중 삭제를 기록하지 않고 삭제 뒤 다시 생성하지 않는다',async()=>{
    const {store,service}=fixture(),work=await service.loadSampleWork();store.saveSettings({...DEFAULT_SETTINGS,baseUrl:'https://internal.invalid/v1',model:'synthetic-model',apiKey:'synthetic-key'});
    vi.mocked(chat).mockResolvedValue('잘못된 형식');await expect(service.ask(work.work.id,'정산')).rejects.toThrow('형식');expect(store.listQuestions(work.work.id)).toEqual([]);
    let resolve!:(value:string)=>void,entered!:()=>void;const waiting=new Promise<void>(r=>{entered=r;});vi.mocked(chat).mockImplementation(()=>{entered();return new Promise(r=>{resolve=r;});});
    const asking=service.ask(work.work.id,'정산');const rejected=expect(asking).rejects.toThrow('취소');await waiting;await expect(service.deleteWork(work.work.id,work.work.title)).rejects.toThrow('처리 중');await service.cancelOperation(work.work.id);resolve(JSON.stringify({answer:'확인 [1]',usedCitationIds:['1'],missing:[]}));await rejected;expect(store.listQuestions(work.work.id)).toEqual([]);
    await service.deleteWork(work.work.id,work.work.title);expect(()=>store.putQuestion(work.work.id,record())).toThrow('업무');expect(store.db.prepare('SELECT count(*) AS n FROM question_history').get()).toEqual({n:0});
  });
  it('새 인증정보·개인 키와 인용·누락 항목을 지속적으로 가리고 평문을 다시 노출하지 않는다',async()=>{
    const {store,service}=fixture(),work=await service.loadSampleWork();const sensitive='synthetic-later-secret',key='synthetic-later-api-key';const item=record(sensitive+' '+key);item.answer={mode:'ai',text:sensitive+' '+key,gaps:[sensitive,key],citations:[{id:randomUUID(),documentId:work.documents[0].id,name:sensitive,location:key,text:sensitive+' '+key}]};store.putQuestion(work.work.id,item);
    store.putCredential(work.work.id,{system:'시스템',username:'합성',note:'',secret:sensitive});store.saveSettings({...DEFAULT_SETTINGS,apiKey:key});
    const shown=await service.listQuestions(work.work.id);expect(JSON.stringify(shown)).not.toContain(sensitive);expect(JSON.stringify(shown)).not.toContain(key);
    store.db.prepare('DELETE FROM secrets WHERE work_id=?').run(work.work.id);store.saveSettings({...DEFAULT_SETTINGS,apiKey:''});expect(JSON.stringify(store.listQuestions(work.work.id))).not.toContain(sensitive);expect(JSON.stringify(store.listQuestions(work.work.id))).not.toContain(key);
  });
  it('내보내기·가져오기·사본으로 기록을 이동하며 청크 인용 ID를 수신 저장소에 맞춘다',async()=>{
    const {store,service,file}=fixture(),work=await service.loadSampleWork();await service.ask(work.work.id,'정산');const original=store.listQuestions(work.work.id)[0];await service.exportWork(work.work.id,'synthetic-password');expect(readFileSync(file).includes(Buffer.from('정산 금액'))).toBe(false);
    const archive=await openWorkpack(file,'synthetic-password');try{const entry=archive.entries.find(e=>e.name==='manifest.json')!;expect(JSON.parse(archive.read(entry).toString()).minReaderVersion).toBe('0.4.0');}finally{await archive.dispose();}
    const imported=await service.importWork('synthetic-password');expect(imported).not.toBeNull();const history=store.listQuestions(imported!.work.id);expect(history[0]).toMatchObject({question:original.question,createdAt:original.createdAt});expect(history[0].id).not.toBe(original.id);expect(history[0].answer.citations[0].id).not.toBe(original.answer.citations[0].id);expect(store.chunks(imported!.work.id).map(c=>c.id)).toContain(history[0].answer.citations[0].id);
    const copy=await service.duplicateWork(work.work.id);expect(store.listQuestions(copy.work.id)[0].answer.text).toBe(original.answer.text);await service.deleteWork(work.work.id,work.work.title);expect(store.listQuestions(copy.work.id)).toHaveLength(1);expect(store.listQuestions(imported!.work.id)).toHaveLength(1);
  });
  it('질문 기록이 없는 이전 업무 패키지는 빈 기록으로 안전하게 가져온다',async()=>{
    const {store,service,file}=fixture(),work=await service.loadSampleWork();await service.exportWork(work.work.id,'synthetic-password');const archive=await openWorkpack(file,'synthetic-password'),legacy=join(store.root,'old.workpack');
    try{await writeWorkpack(legacy,archive.entries.map(entry=>{let bytes=archive.read(entry);if(entry.name==='knowledge.json'){const data=JSON.parse(bytes.toString());delete data.questions;bytes=Buffer.from(JSON.stringify(data));}if(entry.name==='manifest.json'){const data=JSON.parse(bytes.toString());data.minReaderVersion='0.3.0';bytes=Buffer.from(JSON.stringify(data));}return {name:entry.name,data:bytes};}),'synthetic-password');}finally{await archive.dispose();}
    const imported=await new Service(store,{platform:'test',chooseDocuments:async()=>[],saveFile:async()=>null,choosePackage:async()=>legacy,openPlaintext:async()=>{}}).importWork('synthetic-password');expect(store.listQuestions(imported!.work.id)).toEqual([]);
  });
  it('긴 기록을 자르지 않으며 질문 저장 도중 바뀐 업무 내용을 덮어쓰지 않는다',async()=>{
    const {store,service}=fixture(),work=await service.loadSampleWork(),long='합성 긴 내용 '.repeat(200000);const before=store.getWork(work.work.id);before.work.purpose='별도 변경 보존';store.saveWork(before,false);store.putQuestion(work.work.id,record(long));expect((await service.listQuestions(work.work.id))[0].question).toBe(long);expect(store.getWork(work.work.id).work.purpose).toBe('별도 변경 보존');
  });
  it('현재 개인 키가 변경되어 내보내기 대기 중 기존 질문과 겹치면 패키지에 넣지 않는다',async()=>{
    const {store,service,file}=fixture(),work=await service.loadSampleWork(),key='synthetic-racing-api-key';store.putQuestion(work.work.id,record(key));const race=new Service(store,{platform:'test',chooseDocuments:async()=>[],choosePackage:async()=>file,openPlaintext:async()=>{},saveFile:async()=>{store.saveSettings({...DEFAULT_SETTINGS,apiKey:key});return file;}});await expect(race.exportWork(work.work.id,'synthetic-password')).rejects.toThrow('개인 API 키');
  });
  it('확인 답변·매뉴얼 인용과 이후 삭제된 문서의 과거 인용을 사본에도 보존한다',async()=>{
    const {store,service}=fixture(),work=await service.loadSampleWork(),confirmationId=randomUUID(),scenarioId=randomUUID(),removedDocId=randomUUID();const detail=store.getWork(work.work.id);detail.confirmations.push({id:confirmationId,question:'담당자 확인',answer:'확인 답변',assignee:'담당자',status:'reviewed',updatedAt:new Date().toISOString()});detail.scenarios.push({id:scenarioId,title:'매뉴얼',condition:'검사',content:'승인 본문',status:'draft',sourceRevision:detail.work.revision});store.saveWork(detail,false);
    const item=record();item.answer.citations=[{id:randomUUID(),documentId:'confirmation-'+confirmationId,sourceType:'confirmation',sourceId:confirmationId,name:'담당자',location:'확인 답변',text:'확인 답변'},{id:randomUUID(),documentId:'scenario-'+scenarioId,sourceType:'scenario',sourceId:scenarioId,name:'매뉴얼',location:'과거 승인',text:'승인 본문'},{id:randomUUID(),documentId:removedDocId,sourceType:'document',sourceId:removedDocId,name:'삭제된문서.md',location:'과거 본문',text:'보존된 근거'}];store.putQuestion(work.work.id,item);const copy=await service.duplicateWork(work.work.id);expect(store.listQuestions(copy.work.id)[0].answer.citations).toEqual(item.answer.citations);
  });
  it.each(['null','invalid-mode','invalid-citation'])('손상된 질문 기록 %s는 가져오기 전에 거부하고 업무를 추가하지 않는다',async variant=>{
    const {store,service,file}=fixture(),work=await service.loadSampleWork();await service.exportWork(work.work.id,'synthetic-password');const archive=await openWorkpack(file,'synthetic-password'),target=join(store.root,'invalid.workpack');
    try{await writeWorkpack(target,archive.entries.map(entry=>{let bytes=archive.read(entry);if(entry.name==='knowledge.json'){const data=JSON.parse(bytes.toString()),item=record();if(variant==='invalid-mode')(item.answer as unknown as {mode:string}).mode='arbitrary';if(variant==='invalid-citation')item.answer.citations=[{id:randomUUID(),documentId:'../untrusted',name:'위조',location:'검사',text:'본문'}];data.questions=variant==='null'?null:[item];bytes=Buffer.from(JSON.stringify(data));}return {name:entry.name,data:bytes};}),'synthetic-password');}finally{await archive.dispose();}
    const receiving=new Service(store,{platform:'test',chooseDocuments:async()=>[],saveFile:async()=>null,choosePackage:async()=>target,openPlaintext:async()=>{}});await expect(receiving.importWork('synthetic-password')).rejects.toThrow();expect(store.listWorks()).toHaveLength(1);expect(store.listQuestions(work.work.id)).toEqual([]);
  });
  it('최근 질문 순서를 이관 후에도 유지하며 삭제 실패 시 질문 기록을 원자적으로 복구한다',async()=>{
    const {store,service}=fixture(),work=await service.loadSampleWork();store.putQuestion(work.work.id,record('먼저 질문'));store.putQuestion(work.work.id,record('나중 질문'));expect(store.listQuestions(work.work.id).map(q=>q.question)).toEqual(['나중 질문','먼저 질문']);const copy=await service.duplicateWork(work.work.id);expect(store.listQuestions(copy.work.id).map(q=>q.question)).toEqual(['나중 질문','먼저 질문']);
    store.db.exec("CREATE TRIGGER refuse_delete BEFORE DELETE ON works BEGIN SELECT RAISE(ABORT,'synthetic-delete-failure'); END;");await expect(service.deleteWork(work.work.id,work.work.title)).rejects.toThrow('synthetic-delete-failure');expect(store.listQuestions(work.work.id)).toHaveLength(2);expect(store.listQuestions(copy.work.id)).toHaveLength(2);
  });
});
