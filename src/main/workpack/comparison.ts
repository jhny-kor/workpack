import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {chmodSync,mkdirSync,mkdtempSync,rmSync,statSync} from 'node:fs';
import path from 'node:path';
import type {Citation,Document,QuestionRecord,WorkDetail} from '../../shared/contracts';
import type {PackageChangeCategory,PackageComparisonChange,PackageComparisonPreview} from '../../shared/package-comparison';
import {PACKAGE_CATEGORY_LABEL} from '../../shared/package-comparison';
import {Store} from '../storage/store';
import {getOfficeHandover} from '../../shared/office-handover';
import {validateOfficeForm,validateOfficeHandover} from '../../shared/office-validation';
import {validateContinuity} from '../../shared/continuity-validation';
import {dueLabel,type Continuity} from '../../shared/continuity';
import {seal,unseal} from '../storage/vault';
import {checkTransferCancelled,type TransferHooks} from './container';
import {importWork} from './transfer';

type Collection = 'documents'|'confirmations'|'scenarios'|'credentials'|'questions';
type Item = {id:string;originId?:string};
interface Change extends PackageComparisonChange {beforeId?:string;afterId?:string;}
interface Session {
  store:Store;
  root:string;
  protectionKey:Buffer;
  targetId:string;
  fingerprint:string;
  sourcePath:string;
  sourceSignature:string;
  incomingId:string;
  expires:number;
  changes:Change[];
  timer:ReturnType<typeof setTimeout>;
}
const lifetime=15*60*1000;
const identity=(item:Item)=>item.originId??item.id;
const hash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex');
function ordered(value:unknown):unknown {
  if(Array.isArray(value))return value.map(ordered);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([,child])=>child!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([key,child])=>[key,ordered(child)]));
  return value;
}
const stable=(value:unknown)=>JSON.stringify(ordered(value));
const signature=(source:string)=>{try{const stat=statSync(source,{bigint:true});return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');}catch{throw new Error('비교한 업무 파일을 찾을 수 없습니다. 다시 선택하세요.');}};
const workInfo=(detail:WorkDetail)=>{const {title,purpose,owner,cycle,inputs,outputs,systems}=detail.work;return {title,purpose,owner,cycle,inputs,outputs,systems};};
const belongsToDocument=(assetId:string,documentId:string)=>assetId===documentId||['parsed-','markdown-','redactions-','ir-'].some(prefix=>assetId===prefix+documentId)||assetId.startsWith('image-'+documentId+'-');
function sourceIdentity(detail:WorkDetail,id:string):string {
  if(id.startsWith('confirmation-')){const item=detail.confirmations.find(item=>'confirmation-'+item.id===id);return item?'confirmation-'+identity(item):id;}
  if(id.startsWith('scenario-')){const item=detail.scenarios.find(item=>'scenario-'+item.id===id);return item?'scenario-'+identity(item):id;}
  const item=detail.documents.find(item=>item.id===id);return item?identity(item):id;
}
function normalizedCitation(detail:WorkDetail,citation:Citation){return {source:sourceIdentity(detail,citation.documentId),name:citation.name,location:citation.location,text:citation.text,sourceFingerprint:citation.sourceFingerprint};}
function normalizedContinuity(detail:WorkDetail):unknown {
  if(!detail.continuity)return undefined;
  const graph=structuredClone(detail.continuity);
  return {...graph,items:graph.items.map(item=>({...item,evidence:item.evidence.map(citation=>normalizedCitation(detail,citation))})),schedules:graph.schedules.map(item=>({...item,evidence:item.evidence.map(citation=>normalizedCitation(detail,citation))}))};
}
function normalizedOffice(detail:WorkDetail){const o=detail.officeHandover;return o?{...o,progressEvidence:o.progressEvidence.map(c=>normalizedCitation(detail,c))}:undefined;}
function mergeLedger<T extends {id:string}>(before:T[],after:T[]):T[] {
  const entries=new Map(before.map(entry=>[entry.id,entry]));
  for(const entry of after){const existing=entries.get(entry.id);if(existing&&stable(existing)!==stable(entry))throw new Error('기존 검토·인수 이력과 같은 식별자의 내용이 다릅니다. 이력을 덮어쓸 수 없습니다.');if(!existing)entries.set(entry.id,entry);}
  return [...entries.values()];
}
function normalizedItem(store:Store,detail:WorkDetail,category:Collection,item:Item,records:QuestionRecord[]):unknown {
  switch(category){
    case 'documents':{const doc=item as Document;const parse=doc.parseInfo?{...doc.parseInfo,parsedAt:undefined}:undefined;return {name:doc.name,status:doc.status,markdown:doc.markdown,secretReviewRequired:doc.secretReviewRequired,error:doc.error,errorCode:doc.errorCode,pages:doc.pages,parseInfo:parse,category:doc.category,versionLabel:doc.versionLabel,applicableYear:doc.applicableYear,editionStatus:doc.editionStatus,sourceSha256:hash(store.getAsset(detail.work.id,doc.id).bytes),images:doc.images?.map(image=>({name:image.name,mimeType:image.mimeType,bytes:image.bytes,sha256:image.sha256}))};}
    case 'confirmations':{const q=detail.confirmations.find(value=>value.id===item.id)!;return {question:q.question,answer:q.answer,assignee:q.assignee,status:q.status};}
    case 'scenarios':{const s=detail.scenarios.find(value=>value.id===item.id)!;return {title:s.title,condition:s.condition,content:s.content,status:s.status,approvedBy:s.approvedBy,approvedAt:s.approvedAt,templateId:s.templateId,outputCheck:s.outputCheck,sources:s.sources?.map(c=>normalizedCitation(detail,c))};}
    case 'credentials':{const c=detail.credentials.find(value=>value.id===item.id)!;return {system:c.system,username:c.username,note:c.note,expiresAt:c.expiresAt,deviceBound:c.deviceBound,attachments:c.attachments?.map(a=>({name:a.name,bytes:a.bytes,sha256:a.sha256})),secretHash:hash(store.reveal(detail.work.id,c.id))};}
    case 'questions':{const q=item as QuestionRecord;const parent=records.find(value=>value.id===q.parentId),canonical=q.conversationId??q.id,thread=records.find(value=>(value.conversationId??value.id)===canonical&&!value.parentId);return {question:q.question,createdAt:q.createdAt,parent:parent?identity(parent):q.parentId,conversation:thread?identity(thread):canonical,answer:{...q.answer,citations:q.answer.citations.map(c=>normalizedCitation(detail,c))}};}
  }
}
function label(category:Collection,item:Item,detail:WorkDetail):string {
  switch(category){
    case 'documents':return (item as Document).name;
    case 'confirmations':return detail.confirmations.find(value=>value.id===item.id)!.question;
    case 'scenarios':return detail.scenarios.find(value=>value.id===item.id)!.title;
    case 'credentials':{const c=detail.credentials.find(value=>value.id===item.id)!;return c.system+(c.username?' · '+c.username:'');}
    case 'questions':return (item as QuestionRecord).question;
  }
}
function printable(value:unknown,category:PackageChangeCategory):string {
  const item=value as Record<string,any>;
  const status=(value:string)=>({ready:'검토 완료',pending:'대기',processing:'처리 중','review-needed':'검토 필요',failed:'처리 실패',answered:'답변 검토 전',reviewed:'검토 완료',approved:'승인 완료','needs-review':'재검토 필요',draft:'초안'} as Record<string,string>)[value]??value;
  const citations=(sources:any[]|undefined)=>(sources??[]).map((source,index)=>`${index+1}. ${source.name} · ${source.location}\n${source.text}`).join('\n\n');
  switch(category){
    case 'work':return [`업무 이름: ${item.title}`,`목적: ${item.purpose||'-'}`,`담당자: ${item.owner||'-'}`,`주기: ${item.cycle||'-'}`,`입력 자료: ${item.inputs||'-'}`,`산출물: ${item.outputs||'-'}`,`사용 시스템: ${item.systems||'-'}`].join('\n');
    case 'steps':return (value as WorkDetail['steps']).map((step,index)=>`${index+1}. ${step.title}\n${step.description}${step.inputs?'\n입력 자료: '+step.inputs:''}${step.outputs?'\n산출물: '+step.outputs:''}${step.system?'\n사용 시스템: '+step.system:''}`).join('\n\n')||'등록된 수행 순서가 없습니다.';
    case 'documents':return [`파일 이름: ${item.name}`,`상태: ${status(item.status)}`,`비밀값 검토: ${item.secretReviewRequired?'필요':'완료'}`,...(item.pages?[`쪽 수: ${item.pages}`]:[]),...(item.error?[`안내: ${item.error}`]:[]),'',item.markdown].join('\n');
    case 'confirmations':return [`질문: ${item.question}`,`담당자: ${item.assignee||'-'}`,`상태: ${status(item.status)}`,'',item.answer||'아직 답변이 없습니다.'].join('\n');
    case 'scenarios':return [`제목: ${item.title}`,`적용 상황: ${item.condition}`,`상태: ${status(item.status)}`,...(item.approvedBy?[`승인자: ${item.approvedBy}`]:[]),'',item.content,...(item.sources?.length?['','참조 근거',citations(item.sources)]:[])].join('\n');
    case 'credentials':return [`시스템: ${item.system}`,`계정: ${item.username||'-'}`,`사용법: ${item.note||'-'}`,`만료일: ${item.expiresAt||'미지정'}`,`이 PC에 종속: ${item.deviceBound?'예':'아니요'}`,'비밀값: [비교 화면에 표시하지 않습니다]',`첨부 파일: ${(item.attachments??[]).map((file:{name:string;bytes:number})=>file.name+' ('+file.bytes.toLocaleString()+'바이트)').join(', ')||'없음'}`].join('\n');
    case 'questions':return [`질문: ${item.question}`,`기록 시각: ${item.createdAt}`,`이전 질문 연결: ${item.parent?'있음':'없음'}`,'',item.answer.text,...(item.answer.citations?.length?['','당시 근거',citations(item.answer.citations)]:[])].join('\n');
    case 'office':{const o=value as NonNullable<WorkDetail['officeHandover']>;return `기관: ${o.organization} · 부서: ${o.department}\n인계자: ${o.sender} · 인수자: ${o.receiver}\n인계 기준일: ${o.handoverDate||'확인 필요'} · 현황 기준일: ${o.progressAsOf||'확인 필요'}\n적용 기간: ${o.scopePeriod||'확인 필요'}\n${o.progressSummary}\n검토: ${o.review.status} · 이력 ${o.history.length}건`; }
    case 'continuity':{const c=value as Continuity;return [
      '인수인계 항목',...c.items.map((entry,index)=>`${index+1}. ${entry.title} · ${entry.reviewStatus} · ${entry.resolution}\n담당: ${entry.assignee||'미정'} · 다음 확인: ${dueLabel(entry.nextCheck)}\n${entry.content}\n${citations(entry.evidence)}`),
      '', '업무 일정',...c.schedules.map((entry,index)=>`${index+1}. ${entry.title} · ${entry.done?'수행 완료':'미완료'} · ${entry.reviewStatus}\n기한: ${dueLabel(entry.due)} · 담당: ${entry.assignee||'미정'}\n${entry.task}\n필요 자료: ${entry.requiredMaterials}\n${citations(entry.evidence)}`),
      '', '마일스톤',...c.milestones.map((entry,index)=>`${index+1}. ${entry.title} · ${entry.status}\n목표: ${dueLabel(entry.target)} · 담당: ${entry.assignee||'미정'}\n산출물: ${entry.output}\n완료 조건: ${entry.completionCriteria}\n선행 단계: ${entry.dependsOn.map(id=>c.milestones.find(m=>m.id===id)?.title??id).join(', ')||'없음'}`),
      '', `검토 이력 ${c.reviews.length}건`,...c.reviews.map(entry=>`${entry.at} · ${entry.actor} · ${entry.reason}\n변경 전: ${entry.before}\n변경 후: ${entry.after}`),
      '', `인계·인수 기록 ${c.receipts.length}건`,...c.receipts.map(entry=>`${entry.at} · ${entry.kind==='exported'?'내보냄':entry.kind==='delivered'?'전달함':'인수 확인'} · ${entry.actor}\n문서 읽음: ${entry.readDocuments?'확인':'미확인'} · 권한: ${entry.accessStatus}\n묶음 버전: ${entry.snapshot}\n${entry.notes}`),
    ].join('\n\n');}
    case 'handover':return (item.items??[]).map((entry:{title:string;role:string;assignee:string;done:boolean;checkedBy?:string;note:string},index:number)=>`${index+1}. ${entry.title}\n${entry.role==='sender'?'인계자':'인수자'} · 담당: ${entry.assignee||'미지정'} · ${entry.done?'완료':'미완료'}${entry.checkedBy?'\n확인자: '+entry.checkedBy:''}${entry.note?'\n메모: '+entry.note:''}`).join('\n\n')||'등록된 점검 항목이 없습니다.';
  }
}
function targetFingerprint(store:Store,id:string):string {
  const digest=createHash('sha256').update(stable(store.getWork(id))).update(stable(store.listQuestions(id)));
  for(const row of store.db.prepare('SELECT id,name,cipher FROM assets WHERE work_id=? ORDER BY id').iterate(id) as Iterable<{id:string;name:string;cipher:Uint8Array}>)digest.update(row.id).update(row.name).update(row.cipher);
  for(const row of store.db.prepare('SELECT id,cipher FROM secrets WHERE work_id=? ORDER BY id').iterate(id) as Iterable<{id:string;cipher:Uint8Array}>)digest.update(row.id).update(row.cipher);
  return digest.digest('hex');
}
function collections(detail:WorkDetail,questions:QuestionRecord[]):Record<Collection,Item[]>{return {documents:detail.documents,confirmations:detail.confirmations,scenarios:detail.scenarios,credentials:detail.credentials,questions};}
function compare(store:Store,target:WorkDetail,incomingStore:Store,incoming:WorkDetail):Change[] {
  const changes:Change[]=[],currentQuestions=store.listQuestions(target.work.id),incomingQuestions=incomingStore.listQuestions(incoming.work.id);
  for(const [category,before,after] of [['work',workInfo(target),workInfo(incoming)],['steps',target.steps,incoming.steps],['handover',target.handover,incoming.handover],['continuity',target.continuity,incoming.continuity],['office',target.officeHandover,incoming.officeHandover]] as const){
    if(category==='continuity'?stable(normalizedContinuity(target))===stable(normalizedContinuity(incoming)):category==='office'?stable(normalizedOffice(target))===stable(normalizedOffice(incoming)):stable(before)===stable(after))continue;
    changes.push({key:category,category,kind:before===undefined?'add':after===undefined?'remove':'update',label:PACKAGE_CATEGORY_LABEL[category],...(before!==undefined?{before:printable(before,category)}:{}),...(after!==undefined?{after:printable(after,category)}:{})});
  }
  const oldCollections=collections(target,currentQuestions),nextCollections=collections(incoming,incomingQuestions);
  for(const category of Object.keys(oldCollections) as Collection[]){
    const oldItems=new Map(oldCollections[category].map(item=>[identity(item),item])),nextItems=new Map(nextCollections[category].map(item=>[identity(item),item]));
    for(const origin of new Set([...oldItems.keys(),...nextItems.keys()])){
      const old=oldItems.get(origin),next=nextItems.get(origin),before=old?normalizedItem(store,target,category,old,currentQuestions):undefined,after=next?normalizedItem(incomingStore,incoming,category,next,incomingQuestions):undefined;
      if(stable(before)===stable(after))continue;
      changes.push({key:category+':'+origin,category,kind:old?next?'update':'remove':'add',label:label(category,(next??old)!,next?incoming:target)+(category==='credentials'&&before&&after&&(before as {secretHash:string}).secretHash!==(after as {secretHash:string}).secretHash?' · 비밀값 변경됨':''),...(old?{beforeId:old.id,before:printable(before,category)}:{}),...(next?{afterId:next.id,after:printable(after,category)}:{})});
    }
  }
  return changes;
}
function invalidatedScenarios(detail:WorkDetail,changed:Set<string>){
  if(!changed.size)return;
  let repeat=true;while(repeat){repeat=false;for(const scenario of detail.scenarios){const id='scenario-'+scenario.id;if(scenario.status!=='approved'||changed.has(id))continue;if(scenario.sources===undefined||scenario.sources.some(c=>changed.has(c.documentId))){scenario.status='needs-review';delete scenario.outputCheck;changed.add(id);repeat=true;}}}
}
function sanitizeDetail(store:Store,detail:WorkDetail,changed:Set<string>){
  const clean=(value:string)=>store.sanitize(detail.work.id,value);
  for(const field of ['title','purpose','owner','cycle','inputs','outputs','systems'] as const)if(detail.work[field]!==undefined)detail.work[field]=clean(detail.work[field]!);
  for(const step of detail.steps)for(const field of ['title','description','inputs','outputs','system'] as const)if(step[field]!==undefined)step[field]=clean(step[field]!);
  for(const doc of detail.documents){const markdown=clean(doc.markdown);if(markdown!==doc.markdown)changed.add(doc.id);doc.markdown=markdown;if(doc.error)doc.error=clean(doc.error);}
  for(const q of detail.confirmations){const answer=clean(q.answer),question=clean(q.question);if(answer!==q.answer||question!==q.question)changed.add('confirmation-'+q.id);q.answer=answer;q.question=question;q.assignee=clean(q.assignee);}
  for(const s of detail.scenarios){const content=clean(s.content),title=clean(s.title),condition=clean(s.condition);if(content!==s.content||title!==s.title||condition!==s.condition){changed.add('scenario-'+s.id);if(s.status==='approved'){s.status='needs-review';delete s.outputCheck;}}s.content=content;s.title=title;s.condition=condition;if(s.approvedBy)s.approvedBy=clean(s.approvedBy);if(s.sources)s.sources=s.sources.map(c=>({...c,name:clean(c.name),location:clean(c.location),text:clean(c.text)}));}
  for(const c of detail.credentials){c.note=clean(c.note);c.system=clean(c.system);c.username=clean(c.username);}
  if(detail.handover)for(const item of detail.handover.items){item.title=clean(item.title);item.assignee=clean(item.assignee);item.note=clean(item.note);if(item.checkedBy)item.checkedBy=clean(item.checkedBy);}
}

function disposeTemporary(store:Store|undefined,root:string,protectionKey:Buffer){
  // The target commit is independent of temporary cleanup. A Windows file lock may
  // leave encrypted temporary files for the OS to reclaim, but cannot undo a save.
  try{store?.close();}catch{/* Continue zeroing keys even if the temporary DB cannot close. */}
  finally{store?.key.fill(0);protectionKey.fill(0);try{rmSync(root,{recursive:true,force:true});}catch{/* Any leftover assets remain encrypted with discarded temporary keys. */}}
}

/** Keeps validated incoming snapshots in memory until explicit selection is applied. */
export class PackageComparisons {
  private sessions=new Map<string,Session>();
  constructor(private store:Store){}
  async preview(id:string,password:string,sourcePath:string,hooks:TransferHooks={}):Promise<PackageComparisonPreview>{
    this.expire();for(const [token,session] of this.sessions)if(session.targetId===id)this.dismiss(token);const target=this.store.getWork(id),fingerprint=targetFingerprint(this.store,id),sourceSignature=signature(sourcePath);
    const root=mkdtempSync(path.join(this.store.root,'comparison-')),protectionKey=randomBytes(32);let incomingStore:Store|undefined;
    try{
      incomingStore=new Store(root,{encrypt:value=>seal(Buffer.from(value),protectionKey),decrypt:value=>unseal(value,protectionKey).toString()},{memory:true});
      const incoming=await importWork(incomingStore,{saveFile:async()=>null,choosePackage:async()=>sourcePath},password,hooks,{preserveSnapshot:true});
      if(!incoming)throw new Error('비교할 업무 파일을 선택하세요.');checkTransferCancelled(hooks);
      if(signature(sourcePath)!==sourceSignature)throw new Error('비교 중 업무 파일이 변경되었습니다. 다시 선택하세요.');
      if(targetFingerprint(this.store,id)!==fingerprint)throw new Error('비교 중 현재 업무가 변경되었습니다. 다시 비교하세요.');
      const sameLineage=(target.work.lineageId??target.work.id)===incoming.work.lineageId;
      const oldOrigins=new Set([...target.documents,...target.confirmations,...target.scenarios,...target.credentials].map(identity));
      const legacyMatch=!target.work.lineageId&&[...incoming.documents,...incoming.confirmations,...incoming.scenarios,...incoming.credentials].some(item=>oldOrigins.has(identity(item)));
      if(!sameLineage&&!legacyMatch)throw new Error('다른 업무의 패키지입니다. 새 업무로 가져오거나 같은 업무에서 내보낸 파일을 선택하세요.');
      const changes=compare(this.store,target,incomingStore,incoming),token=randomUUID(),expires=Date.now()+lifetime,timer=setTimeout(()=>this.dismiss(token),lifetime);timer.unref();
      this.sessions.set(token,{store:incomingStore,root,protectionKey,targetId:id,fingerprint,sourcePath,sourceSignature,incomingId:incoming.work.id,expires,changes,timer});
      const clean=(value:string)=>this.store.sanitize(id,incomingStore!.sanitize(incoming.work.id,value));
      return {token,targetId:id,targetRevision:target.work.revision,incomingTitle:clean(incoming.work.title),incomingRevision:incoming.work.revision,expiresAt:new Date(expires).toISOString(),changes:changes.map(({beforeId:_beforeId,afterId:_afterId,...change})=>({...change,label:clean(change.label),...(change.before!==undefined?{before:clean(change.before)}:{}),...(change.after!==undefined?{after:clean(change.after)}:{})})),warnings:['선택한 항목만 반영합니다. 현재 업무에만 있는 항목은 삭제 후보이며 선택하지 않으면 유지됩니다.','변경 문서는 문서함에서 다시 검토한 뒤 검색에 반영됩니다. 변경된 근거를 사용하는 매뉴얼도 재검토가 필요합니다.','인수인계서·일정·마일스톤은 함께 비교합니다. 연결된 새 자료도 선택해야 하며, 검토·인수 이력은 기존 기록과 함께 보존됩니다.', '인증정보를 선택하면 해당 비밀값과 첨부도 함께 반영됩니다. 비밀값은 비교 화면에 표시하지 않습니다.','반영 전에 이 PC의 자료를 백업합니다. 비교 결과는 15분 동안 유효합니다.',...(legacyMatch?['이전 형식의 업무를 공통 자료 식별자로 연결했습니다. 변경 내용을 확인하세요.']:[])]};
    }catch(error){disposeTemporary(incomingStore,root,protectionKey);throw error;}
  }
  private expire(){for(const [token,session] of this.sessions)if(session.expires<=Date.now())this.dismiss(token);}
  dismiss(token:string){const session=this.sessions.get(token);if(!session)return;this.sessions.delete(token);clearTimeout(session.timer);disposeTemporary(session.store,session.root,session.protectionKey);}
  dispose(){for(const token of this.sessions.keys())this.dismiss(token);}
  apply(id:string,token:string,selectedKeys:string[]):WorkDetail {
    this.expire();const session=this.sessions.get(token);if(!session||session.targetId!==id)throw new Error('비교 결과가 만료되었거나 현재 업무와 다릅니다. 다시 비교하세요.');
    if(!Array.isArray(selectedKeys)||!selectedKeys.length||selectedKeys.some(key=>typeof key!=='string')||new Set(selectedKeys).size!==selectedKeys.length)throw new Error('반영할 변경 항목을 선택하세요.');
    const selected=session.changes.filter(change=>selectedKeys.includes(change.key));if(selected.length!==selectedKeys.length)throw new Error('비교 결과에 없는 항목입니다. 다시 비교하세요.');
    if(signature(session.sourcePath)!==session.sourceSignature)throw new Error('비교한 업무 파일이 변경되었습니다. 다시 비교하세요.');
    if(targetFingerprint(this.store,id)!==session.fingerprint)throw new Error('현재 업무가 변경되었습니다. 다시 비교한 뒤 반영하세요.');
    const target=this.store.getWork(id),incoming=session.store.getWork(session.incomingId),incomingQuestions=session.store.listQuestions(incoming.work.id),currentQuestions=this.store.listQuestions(id),oldCollections=collections(target,currentQuestions),newCollections=collections(incoming,incomingQuestions);
    const idMap=new Map<string,string>(),questionMap=new Map<string,string>(),changed=new Set<string>();
    for(const category of Object.keys(oldCollections) as Collection[])for(const item of newCollections[category]){const old=oldCollections[category].find(value=>identity(value)===identity(item));const finalId=old?.id??randomUUID();if(category==='questions')questionMap.set(item.id,finalId);else idMap.set((category==='confirmations'?'confirmation-':category==='scenarios'?'scenario-':category==='credentials'?'credential-':'')+item.id,(category==='confirmations'?'confirmation-':category==='scenarios'?'scenario-':'')+finalId);}
    const mapSource=(sourceId:string)=>idMap.get(sourceId)??sourceId;
    let citationChunks:ReturnType<Store['chunkTexts']>|undefined;
    const mapCitation=(citation:Citation):Citation=>{const documentId=mapSource(citation.documentId),sourceType=citation.sourceType??(documentId.startsWith('confirmation-')?'confirmation':documentId.startsWith('scenario-')?'scenario':'document'),sourceId=sourceType==='document'?documentId:documentId.slice(sourceType.length+1);const chunk=(citationChunks??=this.store.chunkTexts(id)).find(chunk=>chunk.documentId===documentId&&chunk.text===citation.text&&chunk.location===citation.location);return {...citation,documentId,sourceType,sourceId,id:chunk?.id??citation.id};};
    const selectedSet=new Set(selectedKeys),backupRoot=path.join(this.store.root,'backups'),backupPath=path.join(backupRoot,`before-merge-${Date.now()}-${randomUUID()}.sqlite`);mkdirSync(backupRoot,{recursive:true,mode:0o700});this.store.db.prepare('VACUUM INTO ?').run(backupPath);chmodSync(backupPath,0o600);
    this.store.db.exec('BEGIN IMMEDIATE');
    try{
      if(selectedSet.has('work'))Object.assign(target.work,workInfo(incoming));
      if(selectedSet.has('steps'))target.steps=structuredClone(incoming.steps);
      if(selectedSet.has('handover')){if(incoming.handover)target.handover=structuredClone(incoming.handover);else delete target.handover;}
      target.work.lineageId??=incoming.work.lineageId??target.work.id;
      // Copy credentials first so all subsequently copied text is sanitized with their secrets.
      for(const change of selected.filter(change=>change.category==='credentials')){
        const old=target.credentials.find(item=>item.id===change.beforeId),next=incoming.credentials.find(item=>item.id===change.afterId);
        if(old){for(const file of old.attachments??[])this.store.deleteAsset(id,'credential-'+file.id);this.store.db.prepare('DELETE FROM secrets WHERE work_id=? AND id=?').run(id,old.id);target.credentials=target.credentials.filter(item=>item.id!==old.id);}
        if(next){const finalId=idMap.get('credential-'+next.id)!,credential=structuredClone(next);credential.id=finalId;credential.originId=identity(next);credential.updatedAt=new Date().toISOString();this.store.putSecret(id,finalId,session.store.reveal(incoming.work.id,next.id));if(credential.attachments)for(const file of credential.attachments){const asset=session.store.getAsset(incoming.work.id,'credential-'+file.id);file.id=randomUUID();try{this.store.putAsset(id,'credential-'+file.id,asset.name,asset.bytes);}finally{asset.bytes.fill(0);}}target.credentials.push(credential);}
      }
      for(const change of selected.filter(change=>change.category==='documents')){
        const old=target.documents.find(item=>item.id===change.beforeId),next=incoming.documents.find(item=>item.id===change.afterId);
        if(old){for(const asset of this.store.db.prepare('SELECT id FROM assets WHERE work_id=?').all(id) as {id:string}[])if(belongsToDocument(asset.id,old.id))this.store.deleteAsset(id,asset.id);this.store.deleteChunks(id,old.id);target.documents=target.documents.filter(item=>item.id!==old.id);changed.add(old.id);}
        if(next){const finalId=idMap.get(next.id)!,doc=structuredClone(next);doc.id=finalId;doc.originId=identity(next);doc.secretReviewRequired=true;if(doc.status==='ready')doc.status='review-needed';if(doc.irAssetId)doc.irAssetId='ir-'+finalId;for(const row of session.store.db.prepare('SELECT id FROM assets WHERE work_id=?').all(incoming.work.id) as {id:string}[])if(belongsToDocument(row.id,next.id)){const asset=session.store.getAsset(incoming.work.id,row.id),mapped=row.id.replace(next.id,finalId);try{this.store.putAsset(id,mapped,asset.name,asset.bytes);}finally{asset.bytes.fill(0);}}target.documents.push(doc);changed.add(finalId);}
      }
      for(const change of selected.filter(change=>change.category==='confirmations')){
        const old=target.confirmations.find(item=>item.id===change.beforeId),next=incoming.confirmations.find(item=>item.id===change.afterId);
        if(old){changed.add('confirmation-'+old.id);this.store.deleteChunks(id,'confirmation-'+old.id);target.confirmations=target.confirmations.filter(item=>item.id!==old.id);}
        if(next){const finalId=idMap.get('confirmation-'+next.id)!.slice('confirmation-'.length);target.confirmations.push({...structuredClone(next),id:finalId,originId:identity(next)});changed.add('confirmation-'+finalId);}
      }
      for(const change of selected.filter(change=>change.category==='scenarios')){
        const old=target.scenarios.find(item=>item.id===change.beforeId),next=incoming.scenarios.find(item=>item.id===change.afterId);
        if(old){changed.add('scenario-'+old.id);this.store.deleteChunks(id,'scenario-'+old.id);target.scenarios=target.scenarios.filter(item=>item.id!==old.id);}
        if(next){const finalId=idMap.get('scenario-'+next.id)!.slice('scenario-'.length),scenario={...structuredClone(next),id:finalId,originId:identity(next),status:'needs-review' as const,sourceRevision:target.work.revision};delete scenario.outputCheck;if(scenario.sources)scenario.sources=scenario.sources.map(mapCitation);target.scenarios.push(scenario);changed.add('scenario-'+finalId);}
      }
      const conversationMap=new Map<string,string>();
      for(const record of incomingQuestions)if(record.conversationId){const old=currentQuestions.find(item=>identity(item)===identity(record));if(old)conversationMap.set(record.conversationId,old.conversationId??old.id);}
      for(const record of incomingQuestions)if(record.conversationId&&!conversationMap.has(record.conversationId))conversationMap.set(record.conversationId,randomUUID());
      for(const change of selected.filter(change=>change.category==='questions'))if(change.beforeId)this.store.db.prepare('DELETE FROM question_history WHERE work_id=? AND id=?').run(id,change.beforeId);
      const existingIds=new Set((this.store.db.prepare('SELECT id FROM question_history WHERE work_id=?').all(id) as {id:string}[]).map(row=>row.id));for(const change of selected.filter(change=>change.category==='questions'&&change.afterId))existingIds.add(questionMap.get(change.afterId!)!);
      for(const change of [...selected].reverse().filter(change=>change.category==='questions'&&change.afterId)){
        const record=incomingQuestions.find(record=>record.id===change.afterId)!,mapped=structuredClone(record);mapped.id=questionMap.get(record.id)!;mapped.originId=identity(record);if(record.conversationId)mapped.conversationId=conversationMap.get(record.conversationId)!;if(record.parentId){const parentId=questionMap.get(record.parentId);if(parentId&&existingIds.has(parentId))mapped.parentId=parentId;else delete mapped.parentId;}mapped.answer.citations=mapped.answer.citations.map(mapCitation);this.store.putQuestion(id,mapped);
      }
      // A removed parent must not leave a broken thread pointer on retained records.
      for(const record of this.store.listQuestions(id)){if(record.parentId&&!existingIds.has(record.parentId))delete record.parentId;this.store.db.prepare('UPDATE question_history SET cipher=? WHERE work_id=? AND id=?').run(seal(Buffer.from(JSON.stringify(this.store.sanitizeQuestion(id,record))),this.store.key),id,record.id);}
      if(selectedSet.has('continuity')){
        const prior=target.continuity,next=incoming.continuity?structuredClone(incoming.continuity):{items:[],schedules:[],milestones:[],reviews:[],receipts:[]};
        for(const entry of [...next.items,...next.schedules])entry.evidence=entry.evidence.map(mapCitation);
        next.reviews=mergeLedger(prior?.reviews??[],next.reviews);next.receipts=mergeLedger(prior?.receipts??[],next.receipts);
        // A removed current issue can still be named by a preserved receipt. Record
        // the explicit removal so its identity remains verifiable in the ledger.
        if(prior)for(const [targetType,beforeEntries,afterEntries] of [['item',prior.items,next.items],['schedule',prior.schedules,next.schedules],['milestone',prior.milestones,next.milestones]] as const){
          for(const entry of beforeEntries)if(!afterEntries.some(value=>value.id===entry.id))next.reviews.push({id:randomUUID(),target:targetType,targetId:entry.id,actor:'인계 묶음 선택 반영',at:new Date().toISOString(),reason:'업무 패키지 비교에서 인수인계 변경을 선택하여 기존 항목 제거',before:JSON.stringify(entry),after:''});
        }
        // Validate before Store invalidation: an unselected incoming dependency must
        // not become an unnoticed orphan merely because save marks it for review.
        target.continuity=validateContinuity(next,target,value=>this.store.sanitize(id,value));
      }
      if(selectedSet.has('office')){
        const prior=target.officeHandover,next=structuredClone(incoming.officeHandover??getOfficeHandover({}));
        next.progressEvidence=next.progressEvidence.map(mapCitation);next.history=mergeLedger(prior?.history??[],next.history);
        if(!incoming.officeHandover&&prior){next.revision=prior.revision+1;next.updatedAt=new Date().toISOString();next.history.push({id:randomUUID(),actor:'인계 묶음 선택 반영',at:next.updatedAt,reason:'사무인수인계서 변경에서 기본정보 제거를 명시적으로 선택',before:JSON.stringify(validateOfficeForm(prior)),after:JSON.stringify(validateOfficeForm(next)),reviewStatus:'draft'});}
        if(incoming.officeHandover)next.review.status='needs-review';if(!next.updatedAt)next.updatedAt=new Date().toISOString();
        target.officeHandover=validateOfficeHandover(next,target,value=>this.store.sanitize(id,value));
      }
      sanitizeDetail(this.store,target,changed);
      for(const row of this.store.chunkTexts(id)){const safe=this.store.sanitize(id,row.text),location=this.store.sanitize(id,row.location);if(safe!==row.text||location!==row.location){this.store.db.prepare('UPDATE chunks SET text=?,location=?,vector=NULL WHERE work_id=? AND id=?').run(safe,location,id,row.id);this.store.db.prepare('UPDATE chunk_search SET text=? WHERE work_id=? AND id=?').run(safe,id,row.id);changed.add(row.documentId);}}
      invalidatedScenarios(target,changed);
      for(const sourceId of changed)if(sourceId.startsWith('scenario-'))this.store.deleteChunks(id,sourceId);
      if(changed.size){delete target.embedding;target.indexStatus={state:'pending',message:'선택한 변경을 저장했습니다. 문서는 다시 검토한 뒤 검색에 반영됩니다.'};}
      this.store.saveWork(target,false);this.store.db.exec('COMMIT');
    }catch(error){this.store.db.exec('ROLLBACK');throw error;}
    this.dismiss(token);return this.store.getWork(id);
  }
}
