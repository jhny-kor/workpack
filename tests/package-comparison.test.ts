import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it,vi} from 'vitest';
import type {Continuity} from '../src/shared/continuity';
import {EMPTY_DUE} from '../src/shared/continuity';
import type {QuestionRecord,WorkDetail} from '../src/shared/contracts';
import {Store,DEFAULT_SETTINGS} from '../src/main/storage/store';
import {PackageComparisons} from '../src/main/workpack/comparison';
import {Service} from '../src/main/service';
import {conversationAncestors,sourceFingerprint} from '../src/main/questions';
import {exportWork,importWork} from '../src/main/workpack/transfer';
import {readWorkpack,writeWorkpack} from '../src/main/workpack/container';
vi.mock('node:fs',async original=>{const actual=await original<typeof import('node:fs')>();return {...actual,rmSync:vi.fn(actual.rmSync)};});

const roots:string[]=[],stores:Store[]=[],comparisons:PackageComparisons[]=[];
const password='synthetic-comparison-password',protection={encrypt:(value:string)=>Buffer.from(value),decrypt:(value:Uint8Array)=>Buffer.from(value).toString()};
function storeFixture(){const root=mkdtempSync(join(tmpdir(),'workpack-compare-tests-'));roots.push(root);const store=new Store(root,protection);stores.push(store);return store;}
function addDocument(store:Store,detail:WorkDetail,name:string,markdown:string){const id=randomUUID(),chunkId=randomUUID();detail.documents.push({id,name,markdown,status:'ready',secretReviewRequired:false,createdAt:new Date().toISOString()});store.putAsset(detail.work.id,id,name,Buffer.from(markdown));store.putAsset(detail.work.id,'markdown-'+id,'document.md',Buffer.from(markdown));store.putAsset(detail.work.id,'parsed-'+id,'blocks.json',Buffer.from(JSON.stringify([{id:chunkId,documentId:id,text:markdown,location:'본문'}])));store.replaceChunks(detail.work.id,id,[{id:chunkId,documentId:id,text:markdown,location:'본문'}]);store.saveWork(detail,false);return {id,chunkId};}
async function fixture(){
  const source=storeFixture(),target=storeFixture(),detail=source.createWork({title:'합성 업무',purpose:'업무 비교',owner:'검토자',cycle:'월말'}),doc=addDocument(source,detail,'절차.txt','초기 정산 절차');
  const file=join(source.root,'baseline.workpack');await exportWork(source,{saveFile:async()=>file,choosePackage:async()=>file},detail.work.id,password);
  const received=(await importWork(target,{saveFile:async()=>null,choosePackage:async()=>file},password))!;
  const manager=new PackageComparisons(target);comparisons.push(manager);
  let index=0;
  const publish=async()=>{const path=join(source.root,`update-${index++}.workpack`);await exportWork(source,{saveFile:async()=>path,choosePackage:async()=>null},detail.work.id,password);return path;};
  return {source,target,detail,doc,received,manager,publish};
}
function question(docId:string,chunkId:string,text='정산 절차'):QuestionRecord{return {id:randomUUID(),conversationId:randomUUID(),question:text,createdAt:new Date().toISOString(),answer:{text:'합성 답변 [1]',citations:[{id:chunkId,documentId:docId,name:'절차.txt',location:'본문',text:'초기 정산 절차',sourceType:'document',sourceId:docId,sourceFingerprint:'a'.repeat(64)}],gaps:[],mode:'ai'}};}
function continuityFor(detail:WorkDetail,documentId:string,chunkId:string,title='인계 내용'):Continuity {
  const at=new Date().toISOString(),itemId=randomUUID(),milestoneId=randomUUID(),doc=detail.documents.find(d=>d.id===documentId)!;
  const entry={id:itemId,kind:'issue' as const,title,content:'회신을 확인하고 원문에 기록합니다.',assignee:'인수 담당',nextCheck:{...EMPTY_DUE},reviewStatus:'reviewed' as const,resolution:'open' as const,evidence:[{id:chunkId,documentId,sourceId:documentId,sourceType:'document' as const,name:doc.name,location:'본문',text:doc.markdown,sourceFingerprint:sourceFingerprint(detail,documentId)}],generatedBy:'manual' as const,updatedAt:at};
  return {items:[entry],schedules:[{id:randomUUID(),title:'회신 확인',assignee:'인수 담당',due:{...EMPTY_DUE},task:'회신 요청',requiredMaterials:doc.name,reviewStatus:'reviewed',evidence:structuredClone(entry.evidence),itemId,milestoneId,done:false,updatedAt:at}],milestones:[{id:milestoneId,title:'기준 확정',assignee:'기관 담당',target:{...EMPTY_DUE},output:'회신',completionCriteria:'기관 회신 확인',dependsOn:[],status:'pending',updatedAt:at}],reviews:[{id:randomUUID(),target:'item',targetId:itemId,actor:'원 검토자',at,reason:'원문 검토',before:'',after:JSON.stringify(entry)}],receipts:[{id:randomUUID(),kind:'delivered',actor:'전달 담당',at,snapshot:'a'.repeat(64),notes:'전달 기록',readDocuments:false,accessStatus:'pending',acknowledgedIssueIds:[]}]};
}

afterEach(()=>{vi.mocked(rmSync).mockReset();vi.restoreAllMocks();for(const manager of comparisons.splice(0))manager.dispose();for(const store of stores.splice(0))store.close();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});

describe('업무 패키지 버전 비교와 선택 반영',()=>{
  it('검증된 비교만 만들고 현재 업무·자산·질문을 변경하지 않으며 임시 메타데이터는 디스크에 쓰지 않는다',async()=>{
    const f=await fixture(),before=f.target.getWork(f.received.work.id),count=f.target.listWorks().length;
    const d=f.source.getWork(f.detail.work.id);d.work.purpose='새 목적';f.source.saveWork(d,false);const preview=await f.manager.preview(f.received.work.id,password,await f.publish());
    expect(preview.changes.some(c=>c.category==='work')).toBe(true);expect(f.target.getWork(f.received.work.id)).toEqual(before);expect(f.target.listWorks()).toHaveLength(count);
    const temporary=readdirSync(f.target.root).find(name=>name.startsWith('comparison-'))!;expect(temporary).toBeTruthy();expect(readdirSync(join(f.target.root,temporary))).toEqual(['master.key']);expect(readFileSync(join(f.target.root,temporary,'master.key')).includes(Buffer.from('새 목적'))).toBe(false);
    f.manager.dismiss(preview.token);expect(readdirSync(f.target.root).some(name=>name.startsWith('comparison-'))).toBe(false);
  });
  it('새 패키지의 추가·변경·삭제 후보를 비교하며 선택한 문서만 검토 대기로 반영한다',async()=>{
    const f=await fixture();const old=f.source.getWork(f.detail.work.id);old.documents[0].markdown='변경된 정산 절차';f.source.putAsset(old.work.id,f.doc.id,'절차.txt',Buffer.from('변경된 정산 절차'));f.source.putAsset(old.work.id,'markdown-'+f.doc.id,'document.md',Buffer.from('변경된 정산 절차'));f.source.saveWork(old,false);
    const added=addDocument(f.source,old,'예외.txt','새 예외 절차');const local=f.target.getWork(f.received.work.id),localDoc=addDocument(f.target,local,'로컬.txt','현재 PC에서만 유지');
    const preview=await f.manager.preview(f.received.work.id,password,await f.publish());
    expect(preview.changes.filter(c=>c.category==='documents').map(c=>c.kind).sort()).toEqual(['add','remove','update']);
    const selected=preview.changes.find(c=>c.category==='documents'&&c.kind==='add')!;const result=f.manager.apply(local.work.id,preview.token,[selected.key]);
    expect(result.documents.find(d=>d.id===f.doc.id)!.markdown).toBe('초기 정산 절차');expect(result.documents.some(d=>d.id===localDoc.id)).toBe(true);
    const newDoc=result.documents.find(d=>d.originId===added.id)!;expect(newDoc.id).not.toBe(added.id);expect(newDoc.status).toBe('review-needed');expect(newDoc.secretReviewRequired).toBe(true);expect(f.target.getAsset(local.work.id,newDoc.id).bytes.toString()).toBe('새 예외 절차');expect(f.target.getAsset(local.work.id,'parsed-'+newDoc.id).bytes.toString()).toContain('새 예외 절차');expect(f.target.chunks(local.work.id).some(c=>c.documentId===newDoc.id)).toBe(false);expect(readdirSync(join(f.target.root,'backups')).some(name=>name.startsWith('before-merge-'))).toBe(true);
  });
  it('삭제 후보는 명시적으로 선택해야 삭제되며 연결된 승인 매뉴얼도 재검토 상태로 바뀐다',async()=>{
    const f=await fixture(),local=f.target.getWork(f.received.work.id),scenarioId=randomUUID();local.scenarios.push({id:scenarioId,title:'승인 절차',condition:'정산',content:'원본을 따른다',status:'approved',approvedBy:'담당자',approvedAt:new Date().toISOString(),sourceRevision:local.work.revision+1,sources:[{id:f.doc.chunkId,documentId:f.doc.id,name:'절차.txt',text:'초기 정산 절차',location:'본문'}]});f.target.saveWork(local,false);
    const source=f.source.getWork(f.detail.work.id);source.documents=[];f.source.deleteAsset(source.work.id,f.doc.id);f.source.deleteAsset(source.work.id,'parsed-'+f.doc.id);f.source.deleteAsset(source.work.id,'markdown-'+f.doc.id);f.source.deleteChunks(source.work.id,f.doc.id);f.source.saveWork(source,false);
    const preview=await f.manager.preview(local.work.id,password,await f.publish()),removal=preview.changes.find(c=>c.category==='documents'&&c.kind==='remove')!;
    expect(()=>f.manager.apply(local.work.id,preview.token,[])).toThrow('선택');const result=f.manager.apply(local.work.id,preview.token,[removal.key]);expect(result.documents).toEqual([]);expect(result.scenarios[0].status).toBe('needs-review');expect(()=>f.target.getAsset(local.work.id,f.doc.id)).toThrow('원본');
  });
  it('업무 정보만 선택 반영하면 변경하지 않은 매뉴얼의 승인은 유지한다',async()=>{
    const f=await fixture(),local=f.target.getWork(f.received.work.id);local.scenarios.push({id:randomUUID(),title:'현재 승인',condition:'정산',content:'검토 완료 본문',status:'approved',approvedBy:'검토자',approvedAt:new Date().toISOString(),sourceRevision:local.work.revision+1});f.target.saveWork(local,false);
    const preview=await f.manager.preview(local.work.id,password,await f.publish()),result=f.manager.apply(local.work.id,preview.token,['work']);expect(result.scenarios[0].status).toBe('approved');expect(result.scenarios[0].content).toBe('검토 완료 본문');
  });
  it('이미 가져온 기록은 새 질문 ID와 청크 ID 때문에 변경으로 오인하지 않는다',async()=>{
    const f=await fixture(),record=question(f.doc.id,f.doc.chunkId);f.source.putQuestion(f.detail.work.id,record);const initial=await f.publish(),received=(await importWork(f.target,{saveFile:async()=>null,choosePackage:async()=>initial},password))!;
    const preview=await f.manager.preview(received.work.id,password,initial);expect(preview.changes.filter(c=>c.category==='questions'||c.category==='documents')).toEqual([]);expect(f.target.listQuestions(received.work.id)[0].originId).toBe(record.id);expect(f.target.listQuestions(received.work.id)[0].answer.citations[0].sourceFingerprint).toBe('a'.repeat(64));
  });
  it('현재 PC에 남긴 부모 질문과 새 후속 질문의 대화·출처를 연결하고 다시 내보낼 수 있다',async()=>{
    const f=await fixture(),parent=question(f.doc.id,f.doc.chunkId);f.source.putQuestion(f.detail.work.id,parent);const initial=await f.publish(),received=(await importWork(f.target,{saveFile:async()=>null,choosePackage:async()=>initial},password))!,oldParent=f.target.listQuestions(received.work.id)[0];
    const child={...question(f.doc.id,f.doc.chunkId,'그중 예외는?'),conversationId:parent.conversationId,parentId:parent.id};f.source.putQuestion(f.detail.work.id,child);
    const preview=await f.manager.preview(received.work.id,password,await f.publish()),changes=preview.changes.filter(c=>c.category==='questions');expect(changes).toHaveLength(1);expect(changes[0].kind).toBe('add');f.manager.apply(received.work.id,preview.token,[changes[0].key]);
    const records=f.target.listQuestions(received.work.id),newChild=records.find(q=>q.originId===child.id)!;expect(newChild.parentId).toBe(oldParent.id);expect(newChild.conversationId).toBe(oldParent.conversationId);expect(newChild.answer.citations[0].documentId).toBe(f.doc.id);expect(f.target.chunks(received.work.id).some(c=>c.id===newChild.answer.citations[0].id)).toBe(true);
    const out=join(f.target.root,'merged.workpack');await exportWork(f.target,{saveFile:async()=>out,choosePackage:async()=>null},received.work.id,password);const roundTrip=(await importWork(f.source,{saveFile:async()=>null,choosePackage:async()=>out},password))!;expect(f.source.listQuestions(roundTrip.work.id)).toHaveLength(2);
  });
  it('이전 버전의 독립 질문에 후속 질문 두 개를 연결하고 이관 후에도 이어서 질문한다',async()=>{
    const f=await fixture(),legacy=question(f.doc.id,f.doc.chunkId,'정산 초기 질문');delete legacy.conversationId;f.source.putQuestion(f.detail.work.id,legacy);
    const service=new Service(f.source,{platform:'test',chooseDocuments:async()=>[],saveFile:async()=>null,choosePackage:async()=>null,openPlaintext:async()=>{}});
    try{
      await service.ask(f.detail.work.id,'정산 예외는?',{parentId:legacy.id});const first=f.source.listQuestions(f.detail.work.id)[0];await service.ask(f.detail.work.id,'정산 서식은?',{parentId:first.id});
      const file=await f.publish(),received=(await importWork(f.target,{saveFile:async()=>null,choosePackage:async()=>file},password))!,records=f.target.listQuestions(received.work.id),root=records.find(q=>q.originId===legacy.id)!;expect(records).toHaveLength(3);expect(new Set(records.map(q=>q.conversationId)).size).toBe(1);expect(conversationAncestors(records,records[0].id)).toHaveLength(3);expect(root.parentId).toBeUndefined();
      const resumed=new Service(f.target,{platform:'test',chooseDocuments:async()=>[],saveFile:async()=>null,choosePackage:async()=>null,openPlaintext:async()=>{}});try{await resumed.ask(received.work.id,'정산 후속 확인',{parentId:records[0].id});expect(conversationAncestors(f.target.listQuestions(received.work.id),f.target.listQuestions(received.work.id)[0].id)).toHaveLength(4);}finally{resumed.dispose();}
      const compare=await f.manager.preview(received.work.id,password,file);expect(compare.changes.filter(c=>c.category==='questions'&&c.kind==='update')).toEqual([]);
    }finally{service.dispose();}
  });
  it('부모 질문만 삭제할 때 남긴 후속 질문의 끊어진 연결을 정리하고 대화를 보존한다',async()=>{
    const f=await fixture(),parent=question(f.doc.id,f.doc.chunkId,'부모'),child={...question(f.doc.id,f.doc.chunkId,'자식'),conversationId:parent.conversationId,parentId:parent.id},grandchild={...question(f.doc.id,f.doc.chunkId,'손자'),conversationId:parent.conversationId,parentId:child.id};for(const q of [parent,child,grandchild])f.target.putQuestion(f.received.work.id,q);
    const preview=await f.manager.preview(f.received.work.id,password,await f.publish()),removal=preview.changes.find(c=>c.category==='questions'&&c.key==='questions:'+parent.id)!;f.manager.apply(f.received.work.id,preview.token,[removal.key]);const remaining=f.target.listQuestions(f.received.work.id);expect(remaining).toHaveLength(2);expect(remaining.find(q=>q.id===child.id)!.parentId).toBeUndefined();expect(conversationAncestors(remaining,grandchild.id)).toHaveLength(2);expect(new Set(remaining.map(q=>q.conversationId)).size).toBe(1);
    const out=join(f.target.root,'without-parent.workpack');await exportWork(f.target,{saveFile:async()=>out,choosePackage:async()=>null},f.received.work.id,password);expect((await importWork(f.source,{saveFile:async()=>null,choosePackage:async()=>out},password))!.work.lineageId).toBe(f.detail.work.lineageId);
  });
  it('인증정보의 실제 비밀값과 첨부를 함께 반영하고 비교 응답에 비밀값을 노출하지 않는다',async()=>{
    const f=await fixture(),credentialId=randomUUID(),attachmentId=randomUUID(),bytes=Buffer.from('synthetic-certificate-bytes'),source=f.source.getWork(f.detail.work.id);source.credentials.push({id:credentialId,system:'정산 계정',username:'합성',note:'새 인증서',updatedAt:new Date().toISOString(),attachments:[{id:attachmentId,name:'cert.pfx',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}]});f.source.putSecret(source.work.id,credentialId,'synthetic-secret-never-in-preview');f.source.putAsset(source.work.id,'credential-'+attachmentId,'cert.pfx',bytes);f.source.saveWork(source,false);
    const preview=await f.manager.preview(f.received.work.id,password,await f.publish());expect(JSON.stringify(preview)).not.toContain('synthetic-secret-never-in-preview');const change=preview.changes.find(c=>c.category==='credentials')!,result=f.manager.apply(f.received.work.id,preview.token,[change.key]),credential=result.credentials[0];expect(f.target.reveal(result.work.id,credential.id)).toBe('synthetic-secret-never-in-preview');expect(f.target.getAsset(result.work.id,'credential-'+credential.attachments![0].id).bytes).toEqual(bytes);
  });
  it('비교 제목·파일 이름·담당자 등에도 양쪽 저장소의 비밀값을 가린다',async()=>{
    const f=await fixture(),incomingSecret='incoming-private-marker',targetSecret='target-private-key';f.target.saveSettings({...DEFAULT_SETTINGS,apiKey:targetSecret});const source=f.source.getWork(f.detail.work.id),credentialId=randomUUID();source.work.title='업무 '+incomingSecret+' '+targetSecret;source.documents[0].name=incomingSecret+'.txt';f.source.putAsset(source.work.id,f.doc.id,source.documents[0].name,Buffer.from(source.documents[0].markdown));source.confirmations.push({id:randomUUID(),question:'추가 확인',assignee:incomingSecret,answer:'내용 확인',status:'reviewed',updatedAt:new Date().toISOString()});source.scenarios.push({id:randomUUID(),title:incomingSecret,condition:'합성 조건',content:'합성 초안',status:'draft',sourceRevision:source.work.revision});source.credentials.push({id:credentialId,system:'합성 시스템',username:incomingSecret,note:incomingSecret+' '+targetSecret,updatedAt:new Date().toISOString()});f.source.putSecret(source.work.id,credentialId,incomingSecret);f.source.saveWork(source,false);
    const preview=await f.manager.preview(f.received.work.id,password,await f.publish()),shown=JSON.stringify(preview);expect(shown).not.toContain(incomingSecret);expect(shown).not.toContain(targetSecret);expect(preview.incomingTitle).toContain('[비밀값 가림]');expect(preview.changes.some(change=>change.category==='documents'&&change.label.includes('[비밀값 가림]'))).toBe(true);expect(preview.changes.some(change=>change.category==='credentials'&&change.after?.includes('[비밀값 가림]'))).toBe(true);
  });
  it('반영 후 임시 DB 닫기·폴더 삭제가 실패해도 저장 결과를 반환하고 키를 지운다',async()=>{
    const f=await fixture(),preview=await f.manager.preview(f.received.work.id,password,await f.publish()),sessions=(f.manager as unknown as {sessions:Map<string,{store:Store;root:string;protectionKey:Buffer}>}).sessions,temporary=sessions.get(preview.token)!;
    const close=vi.spyOn(temporary.store,'close').mockImplementationOnce(()=>{throw new Error('합성 임시 DB 닫기 오류');}),remove=vi.mocked(rmSync).mockImplementation(()=>{throw Object.assign(new Error('합성 Windows 잠금'),{code:'EPERM'});});
    expect(()=>f.manager.apply(f.received.work.id,preview.token,['work'])).not.toThrow();expect(f.target.getWork(f.received.work.id).work.title).toBe(f.detail.work.title);expect(temporary.store.key.every(value=>value===0)).toBe(true);expect(temporary.protectionKey.every(value=>value===0)).toBe(true);expect(sessions.size).toBe(0);remove.mockReset();close.mockRestore();temporary.store.close();
  });
  it('앱 종료 시 임시 폴더가 잠겨 있어도 나머지 비교 결과를 정리하고 모든 키를 지운다',async()=>{
    const f=await fixture(),file=await f.publish(),other=(await importWork(f.target,{saveFile:async()=>null,choosePackage:async()=>file},password))!;await f.manager.preview(f.received.work.id,password,file);await f.manager.preview(other.work.id,password,file);const sessions=(f.manager as unknown as {sessions:Map<string,{store:Store;protectionKey:Buffer}>}).sessions,temporaries=[...sessions.values()];const remove=vi.mocked(rmSync).mockImplementation(()=>{throw Object.assign(new Error('합성 Windows 잠금'),{code:'EPERM'});});expect(()=>f.manager.dispose()).not.toThrow();expect(sessions.size).toBe(0);for(const temporary of temporaries){expect(temporary.store.key.every(value=>value===0)).toBe(true);expect(temporary.protectionKey.every(value=>value===0)).toBe(true);}remove.mockReset();
  });
  it('현재 업무·질문 또는 패키지가 비교 후 바뀌면 반영을 거부한다',async()=>{
    const f=await fixture(),source=f.source.getWork(f.detail.work.id);source.work.purpose='갱신';f.source.saveWork(source,false);const file=await f.publish(),first=await f.manager.preview(f.received.work.id,password,file),local=f.target.getWork(f.received.work.id);local.work.owner='다른 담당자';f.target.saveWork(local,false);expect(()=>f.manager.apply(local.work.id,first.token,['work'])).toThrow('현재 업무가 변경');
    const second=await f.manager.preview(local.work.id,password,file);f.target.putQuestion(local.work.id,question(f.doc.id,f.doc.chunkId));expect(()=>f.manager.apply(local.work.id,second.token,['work'])).toThrow('현재 업무가 변경');
    const third=await f.manager.preview(local.work.id,password,file);writeFileSync(file,Buffer.concat([readFileSync(file),Buffer.from('tampered')]));expect(()=>f.manager.apply(local.work.id,third.token,['work'])).toThrow('파일이 변경');expect(f.target.getWork(local.work.id).work.owner).toBe('다른 담당자');
  });
  it('저장 실패 시 문서·암호화 자산·업무를 전부 롤백하고 재시도할 수 있다',async()=>{
    const f=await fixture(),source=f.source.getWork(f.detail.work.id),added=addDocument(f.source,source,'추가.txt','새 자료'),preview=await f.manager.preview(f.received.work.id,password,await f.publish()),change=preview.changes.find(c=>c.category==='documents'&&c.kind==='add')!,before=f.target.getWork(f.received.work.id);
    f.target.db.exec("CREATE TEMP TRIGGER block_merge BEFORE INSERT ON assets BEGIN SELECT RAISE(ABORT,'합성 디스크 오류'); END;");expect(()=>f.manager.apply(before.work.id,preview.token,[change.key])).toThrow('합성 디스크 오류');expect(f.target.getWork(before.work.id)).toEqual(before);expect(f.target.getAsset(before.work.id,f.doc.id).bytes.toString()).toBe('초기 정산 절차');f.target.db.exec('DROP TRIGGER block_merge;');expect(f.manager.apply(before.work.id,preview.token,[change.key]).documents.some(d=>d.originId===added.id)).toBe(true);
  });
  it('암호 오류·다른 업무·만료된 토큰·위조 선택을 거부하고 임시 자료를 정리한다',async()=>{
    const f=await fixture(),file=await f.publish();await expect(f.manager.preview(f.received.work.id,'wrong-password',file)).rejects.toThrow('암호');expect(readdirSync(f.target.root).some(name=>name.startsWith('comparison-'))).toBe(false);
    const unrelated=f.target.createWork({title:f.detail.work.title,purpose:'다른 업무',owner:'',cycle:''});await expect(f.manager.preview(unrelated.work.id,password,file)).rejects.toThrow('다른 업무');
    const preview=await f.manager.preview(f.received.work.id,password,file);expect(()=>f.manager.apply(unrelated.work.id,preview.token,['work'])).toThrow('현재 업무와 다릅니다');expect(()=>f.manager.apply(f.received.work.id,preview.token,['forged'])).toThrow('없는 항목');expect(()=>f.manager.apply(f.received.work.id,preview.token,['work','work'])).toThrow('선택');
    const now=Date.now();vi.spyOn(Date,'now').mockReturnValue(now+16*60*1000);expect(()=>f.manager.apply(f.received.work.id,preview.token,['work'])).toThrow('만료');expect(readdirSync(f.target.root).some(name=>name.startsWith('comparison-'))).toBe(false);
  });
  it('인수인계 점검표를 비교·선택 반영하고 호환 버전을 0.4.0으로 기록한다',async()=>{
    const f=await fixture(),source=f.source.getWork(f.detail.work.id);source.handover={items:[{id:randomUUID(),title:'접속 확인',role:'receiver',assignee:'수신자',note:'확인 완료',done:true,updatedAt:new Date().toISOString(),checkedAt:new Date().toISOString(),checkedBy:'수신자'}]};f.source.saveWork(source,false);const file=await f.publish(),files=await readWorkpack(file,password);expect(JSON.parse(Buffer.from(files['manifest.json']).toString()).minReaderVersion).toBe('0.4.0');const preview=await f.manager.preview(f.received.work.id,password,file),change=preview.changes.find(c=>c.category==='handover')!;expect(f.manager.apply(f.received.work.id,preview.token,[change.key]).handover).toEqual(source.handover);
  });
  it('인수인계 그래프 출처를 기존 문서·청크에 연결하고 검토·인수 이력을 합쳐 보존한다',async()=>{
    const f=await fixture(),source=f.source.getWork(f.detail.work.id);source.continuity=continuityFor(source,f.doc.id,f.doc.chunkId);f.source.saveWork(source,false);
    const firstFile=await f.publish(),first=await f.manager.preview(f.received.work.id,password,firstFile),change=first.changes.find(c=>c.category==='continuity')!;
    expect(change.kind).toBe('add');const merged=f.manager.apply(f.received.work.id,first.token,[change.key]),evidence=merged.continuity!.items[0].evidence[0];
    expect(evidence.documentId).toBe(f.doc.id);expect(evidence.sourceId).toBe(f.doc.id);expect(f.target.chunks(merged.work.id).some(c=>c.id===evidence.id)).toBe(true);
    const repeated=await f.manager.preview(merged.work.id,password,firstFile);expect(repeated.changes.filter(c=>c.category==='continuity')).toEqual([]);f.manager.dismiss(repeated.token);
    const localReview={...merged.continuity!.reviews[0],id:randomUUID(),actor:'로컬 검토자',reason:'현지 확인'},localReceipt={...merged.continuity!.receipts[0],id:randomUUID(),actor:'현지 인수자',kind:'received' as const,readDocuments:true,acknowledgedIssueIds:[merged.continuity!.items[0].id]};merged.continuity!.reviews.push(localReview);merged.continuity!.receipts.push(localReceipt);f.target.saveWork(merged,false);
    source.continuity!.items[0].content='추가 회신 확인';f.source.saveWork(source,false);const next=await f.manager.preview(merged.work.id,password,await f.publish()),updated=f.manager.apply(merged.work.id,next.token,['continuity']);
    expect(updated.continuity!.items[0].content).toBe('추가 회신 확인');expect(updated.continuity!.reviews).toContainEqual(localReview);expect(updated.continuity!.reviews).toContainEqual(source.continuity!.reviews[0]);expect(updated.continuity!.receipts).toContainEqual(localReceipt);expect(updated.continuity!.receipts).toContainEqual(source.continuity!.receipts[0]);
  });
  it('연결된 새 문서를 선택하지 않은 인수인계 반영은 거부하며 자료를 함께 선택하면 출처를 다시 연결한다',async()=>{
    const f=await fixture(),source=f.source.getWork(f.detail.work.id),added=addDocument(f.source,source,'새 기준.txt','기관의 새 회신');source.continuity=continuityFor(source,added.id,added.chunkId);f.source.saveWork(source,false);
    const preview=await f.manager.preview(f.received.work.id,password,await f.publish()),change=preview.changes.find(c=>c.category==='documents'&&c.kind==='add')!,before=f.target.getWork(f.received.work.id);
    expect(()=>f.manager.apply(before.work.id,preview.token,['continuity'])).toThrow('출처');expect(f.target.getWork(before.work.id)).toEqual(before);
    const merged=f.manager.apply(before.work.id,preview.token,['continuity',change.key]),document=merged.documents.find(d=>d.originId===added.id)!,entry=merged.continuity!.items[0];
    expect(entry.evidence[0].documentId).toBe(document.id);expect(entry.evidence[0].sourceId).toBe(document.id);expect(entry.reviewStatus).toBe('needs-review');expect(merged.continuity!.schedules[0].itemId).toBe(entry.id);expect(merged.continuity!.schedules[0].milestoneId).toBe(merged.continuity!.milestones[0].id);expect(entry.resolution).toBe('open');
  });
  it('구형 패키지의 인수인계 그래프 삭제는 명시적으로 비교하고 선택해도 과거 검토·인수 기록은 보존한다',async()=>{
    const f=await fixture(),local=f.target.getWork(f.received.work.id),chunk=f.target.chunks(local.work.id).find(c=>c.documentId===f.doc.id)!;local.continuity=continuityFor(local,f.doc.id,chunk.id);f.target.saveWork(local,false);
    const preview=await f.manager.preview(local.work.id,password,await f.publish()),change=preview.changes.find(c=>c.category==='continuity')!;expect(change.kind).toBe('remove');expect(change.before).toContain('인계 내용');expect(change.after).toBeUndefined();
    const merged=f.manager.apply(local.work.id,preview.token,['continuity']);expect(merged.continuity!.items).toEqual([]);expect(merged.continuity!.schedules).toEqual([]);expect(merged.continuity!.milestones).toEqual([]);expect(merged.continuity!.reviews).toEqual(expect.arrayContaining(local.continuity!.reviews));expect(merged.continuity!.reviews).toHaveLength(local.continuity!.reviews.length+3);expect(merged.continuity!.receipts).toEqual(local.continuity!.receipts);
  });
  it('수정 이력이 없던 구형 현안도 명시적 제거 이력을 남겨 인수 확인 기록의 참조를 보존한다',async()=>{
    const f=await fixture(),local=f.target.getWork(f.received.work.id),chunk=f.target.chunks(local.work.id).find(c=>c.documentId===f.doc.id)!;local.continuity=continuityFor(local,f.doc.id,chunk.id);local.continuity.reviews=[];const receipt=local.continuity.receipts[0];receipt.kind='received';receipt.readDocuments=true;receipt.acknowledgedIssueIds=[local.continuity.items[0].id];f.target.saveWork(local,false);
    const preview=await f.manager.preview(local.work.id,password,await f.publish()),merged=f.manager.apply(local.work.id,preview.token,['continuity']);expect(merged.continuity!.items).toEqual([]);expect(merged.continuity!.receipts).toEqual([receipt]);expect(merged.continuity!.reviews.some(r=>r.targetId===receipt.acknowledgedIssueIds[0]&&r.after===''&&JSON.parse(r.before).kind==='issue')).toBe(true);
  });
  it('중복 원본 식별자와 순환 대화 메타데이터는 암호 인증 후에도 거부한다',async()=>{
    const f=await fixture(),a=question(f.doc.id,f.doc.chunkId,'질문 A'),b={...question(f.doc.id,f.doc.chunkId,'질문 B'),conversationId:a.conversationId,parentId:a.id};a.parentId=b.id;f.source.putQuestion(f.detail.work.id,a);f.source.putQuestion(f.detail.work.id,b);const file=await f.publish();await expect(f.manager.preview(f.received.work.id,password,file)).rejects.toThrow('순환');
    const files=await readWorkpack(file,password),data=JSON.parse(Buffer.from(files['knowledge.json']).toString());data.questions=[];data.detail.documents.push({...data.detail.documents[0],id:randomUUID(),originId:data.detail.documents[0].id});files['knowledge.json']=Buffer.from(JSON.stringify(data));const invalid=join(f.source.root,'invalid-origin.workpack');await writeWorkpack(invalid,files,password);await expect(f.manager.preview(f.received.work.id,password,invalid)).rejects.toThrow('원본 식별자');
  });
});
