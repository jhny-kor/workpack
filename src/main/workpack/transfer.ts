import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {Chunk,Citation,Document,DocumentParseInfo,WorkDetail,QuestionRecord} from '../../shared/contracts';
import {Store} from '../storage/store';
import {encodeVector} from '../storage/vectors';
import {seal,unseal} from '../storage/vault';
import {checkTransferCancelled,openWorkpack,writeWorkpack,type TransferHooks,type WorkpackEntry,type WorkpackSource} from './container';
import {isSupportedDocument} from '../../shared/document-formats';
import {officeQuestions,getOfficeHandover} from '../../shared/office-handover';
import {validateOfficeHandover} from '../../shared/office-validation';
import {validateHandover} from '../../shared/handover';
import {validateContinuity} from '../../shared/continuity-validation';
import type {ReceiptRecord} from '../../shared/continuity';
import type {ExportWorkspace} from '../../shared/export-documents';
import {ExportDocuments} from '../exports/workspace';
import {normalizeFolderPlan} from '../exports/folders';

export interface TransferHost {saveFile(name:string,extension:string):Promise<string|null>;choosePackage():Promise<string|null>;}
export const READER_VERSION='0.6.0';
export interface HandoverExportOptions {workspace:ExportWorkspace;report:Uint8Array;receipt:ReceiptRecord;}
export interface ImportOptions {preserveSnapshot?:boolean;}
const json=(value:unknown)=>Buffer.from(JSON.stringify(value));
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(value);
const text=(value:unknown):string=>{if(typeof value!=='string')throw new Error('업무 데이터의 문자열 형식이 올바르지 않습니다.');return value;};
const object=(value:unknown):void=>{if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('업무 데이터의 객체 형식이 올바르지 않습니다.');};
const containsKey=(value:unknown,key:string):boolean=>typeof value==='string'?value.includes(key):!!value&&typeof value==='object'&&Object.entries(value).some(([name,child])=>name.includes(key)||containsKey(child,key));
function fileName(value:unknown):string {
  const name=text(value);if(!name||name.length>255||/[<>:"/\\|?*\x00-\x1f\x7f]/u.test(name)||/[. ]$/u.test(name)||/^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/iu.test(name))throw new Error('Windows에서 안전하게 열 수 없는 파일명입니다.');return name;
}
function documentName(value:unknown):string {const name=fileName(value);if(!isSupportedDocument(name))throw new Error('지원하는 업무 문서 파일명이 아닙니다.');return name;}
const digest=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/u.test(value);
function parseMetadata(doc:Document):void {
  if(doc.errorCode!==undefined&&!['password-required','drm','unsupported','corrupt','ocr-unavailable','ocr-failed','empty','cancelled','unknown'].includes(doc.errorCode))throw new Error('문서 오류 분류가 올바르지 않습니다.');
  if(doc.irAssetId!==undefined&&doc.irAssetId!=='ir-'+doc.id)throw new Error('문서 구조 참조가 올바르지 않습니다.');
  if(doc.parseInfo){
    const p=doc.parseInfo;object(p);if(!['kordoc','workpack-text','workpack-html'].includes(p.parser)||!digest(p.sourceSha256)||!Number.isSafeInteger(p.blockCount)||p.blockCount<0||p.pageMode!==undefined&&!['layout','section'].includes(p.pageMode)||doc.irAssetId!=='ir-'+doc.id)throw new Error('문서 추출 메타데이터가 올바르지 않습니다.');
    text(p.version);text(p.format);text(p.parsedAt);object(p.options);if(Object.entries(p.options).some(([key,value])=>!['ocr','formulaOcr','plain','images','layoutTables','keepTrailingEmptyCols','keepEmptyParagraphs','encoding'].includes(key)||!['string','boolean','number'].includes(typeof value)||typeof value==='number'&&!Number.isFinite(value)))throw new Error('문서 추출 옵션이 올바르지 않습니다.');
    if(!Array.isArray(p.warnings))throw new Error('문서 추출 경고가 올바르지 않습니다.');for(const warning of p.warnings){object(warning);text(warning.code);text(warning.message);if(warning.page!==undefined&&(!Number.isSafeInteger(warning.page)||warning.page<1))throw new Error('문서 경고 위치가 올바르지 않습니다.');}
    doc.parseInfo={parser:p.parser,version:p.version,format:p.format,sourceSha256:p.sourceSha256,parsedAt:p.parsedAt,blockCount:p.blockCount,...(p.pageMode?{pageMode:p.pageMode}:{}),options:{...p.options},warnings:p.warnings.map(w=>({code:w.code,message:w.message,...(w.page?{page:w.page}:{})}))} satisfies DocumentParseInfo;
  }
  if(doc.images!==undefined){
    if(!Array.isArray(doc.images)||!unique(doc.images)||!doc.irAssetId)throw new Error('문서 이미지 목록이 올바르지 않습니다.');
    doc.images=doc.images.map(image=>{object(image);fileName(image.name);if(!Number.isSafeInteger(image.bytes)||image.bytes<0||!digest(image.sha256)||typeof image.mimeType!=='string'||!/^(?:image\/[a-z0-9.+-]+|application\/octet-stream)$/iu.test(image.mimeType))throw new Error('문서 이미지 메타데이터가 올바르지 않습니다.');if(image.sourceName!==undefined)text(image.sourceName);return {id:image.id,name:image.name,mimeType:image.mimeType,bytes:image.bytes,sha256:image.sha256,...(image.sourceName!==undefined?{sourceName:image.sourceName}:{})};});
  }
}
function chunkProvenance(chunk:Chunk,doc?:Document):void {
  const p=chunk.provenance;if(!p)return;object(p);const range=(value:unknown)=>Array.isArray(value)&&value.length===2&&value.every(n=>Number.isSafeInteger(n)&&n>=0)&&value[0]<=value[1];
  if(!range(p.blockRange)||!range(p.charRange)||!Array.isArray(p.breadcrumb)||p.breadcrumb.some(item=>typeof item!=='string')||p.page!==undefined&&(!Number.isSafeInteger(p.page)||p.page<1)||p.pageMode!==undefined&&!['layout','section'].includes(p.pageMode)||doc?.parseInfo&&p.blockRange[1]>=doc.parseInfo.blockCount)throw new Error('문서 청크의 원본 위치가 올바르지 않습니다.');
  chunk.provenance={blockRange:[...p.blockRange],charRange:[...p.charRange],breadcrumb:[...p.breadcrumb],...(p.page?{page:p.page}:{}),...(p.pageMode?{pageMode:p.pageMode}:{})};
}
function validateStructure(bytes:Uint8Array,doc:Document):void {
  const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as {schemaVersion?:number;blocks?:unknown[]};object(value);
  if(value.schemaVersion!==1||!Array.isArray(value.blocks)||doc.parseInfo&&value.blocks.length!==doc.parseInfo.blockCount)throw new Error('보존한 문서 구조가 메타데이터와 일치하지 않습니다.');
  const images=new Set(doc.images?.map(image=>image.id));const stack:unknown[]=[value];
  while(stack.length){const current=stack.pop();if(Array.isArray(current)){for(const child of current)stack.push(child);continue;}if(current&&typeof current==='object'){for(const [key,child] of Object.entries(current)){if(key==='imageId'&&(typeof child!=='string'||!images.has(child)))throw new Error('문서 구조의 이미지 참조가 올바르지 않습니다.');if(child&&typeof child==='object')stack.push(child);}}}
}
function versionSupported(value:unknown):void {
  if(typeof value!=='string'||!/^\d+\.\d+\.\d+$/u.test(value))throw new Error('최소 앱 버전 정보가 올바르지 않습니다.');
  const required=value.split('.').map(BigInt),current=READER_VERSION.split('.').map(BigInt);
  for(let index=0;index<3;index++){if(required[index]>current[index])throw new Error(`이 업무 파일에는 WorkPack ${value} 이상이 필요합니다.`);if(required[index]<current[index])return;}
}
function unique(items:{id:string}[]):boolean {return items.every(x=>x&&typeof x==='object'&&uuid(x.id))&&new Set(items.map(x=>x.id)).size===items.length;}
function knownSource(detail:WorkDetail,documentId:string,active:boolean):boolean {
  const doc=detail.documents.find(item=>item.id===documentId);if(doc)return !active||(!doc.secretReviewRequired&&doc.status==='ready');
  const question=detail.confirmations.find(item=>'confirmation-'+item.id===documentId);if(question)return !active||question.status==='reviewed';
  const scenario=detail.scenarios.find(item=>'scenario-'+item.id===documentId);return !!scenario&&(!active||scenario.status==='approved');
}
function validateCitation(detail:WorkDetail,citation:Citation,active:boolean):void {
  object(citation);for(const value of [citation.id,citation.documentId,citation.name,citation.location,citation.text])text(value);
  if(citation.sourceFingerprint!==undefined&&!digest(citation.sourceFingerprint))throw new Error('답변 근거의 지문이 올바르지 않습니다.');
  if(citation.score!==undefined&&!Number.isFinite(citation.score))throw new Error('매뉴얼 근거 점수가 올바르지 않습니다.');
  if(citation.sourceType!==undefined&&!['document','confirmation','scenario'].includes(citation.sourceType))throw new Error('매뉴얼 근거 종류가 올바르지 않습니다.');
  if(citation.sourceId!==undefined&&!uuid(citation.sourceId))throw new Error('매뉴얼 근거 식별자가 올바르지 않습니다.');
  const inferred=citation.documentId.startsWith('confirmation-')?'confirmation':citation.documentId.startsWith('scenario-')?'scenario':'document';
  const sourceId=inferred==='document'?citation.documentId:citation.documentId.slice(inferred.length+1);
  if(!uuid(sourceId)||citation.sourceType&&citation.sourceType!==inferred||citation.sourceId&&citation.sourceId!==sourceId||active&&!knownSource(detail,citation.documentId,true))throw new Error('승인된 매뉴얼의 근거 참조가 올바르지 않습니다.');
}

export async function exportWork(store:Store,host:TransferHost,id:string,password:string,hooks:TransferHooks={},handover?:HandoverExportOptions):Promise<{path:string;warnings:string[]}|null> {
  text(password);checkTransferCancelled(hooks);const detail=store.getWork(id),chunks=store.chunks(id),questions=store.listQuestions(id),secretRows=detail.credentials.map(c=>({id:c.id,secret:store.reveal(id,c.id)}));
  if(handover){detail.credentials=[];secretRows.length=0;detail.continuity??={items:[],schedules:[],milestones:[],reviews:[],receipts:[]};detail.continuity.receipts.push(handover.receipt);detail.continuity=validateContinuity(detail.continuity,detail);}
  const initialApiKey=store.apiKey(),revision=detail.work.revision;
  const guard=()=>{checkTransferCancelled(hooks);if(store.getWork(id).work.revision!==revision)throw new Error('내보내기 중 업무가 변경되었습니다. 다시 내보내세요.');};
  const checkKey=(asset?:{id:string;name:string;bytes:Uint8Array})=>{guard();for(const key of new Set([initialApiKey,store.apiKey()].filter(Boolean)))if(containsKey({detail,chunks,questions,secretRows,exportWorkspace:handover?.workspace},key)||asset&&(asset.id.includes(key)||asset.name.includes(key)||Buffer.from(asset.bytes.buffer,asset.bytes.byteOffset,asset.bytes.byteLength).includes(Buffer.from(key))))throw new Error('업무 자료 또는 인증정보에 현재 개인 API 키가 포함되어 내보내기를 중단했습니다. 원본을 수정하거나 개인 키가 없는 자료로 교체하세요.');};
  checkKey();const target=await host.saveFile(detail.work.title.replace(/[<>:"/\\|?*]/gu,'_').slice(0,180)+'.workpack','workpack');if(!target)return null;checkKey();
  const warnings=detail.documents.filter(d=>d.status!=='ready').map(d=>d.name+': 미검토 또는 처리 실패').concat(detail.confirmations.filter(q=>q.status!=='reviewed').map(q=>q.question+': 추가 확인 필요'));
  for(const credential of detail.credentials){if(credential.deviceBound)warnings.push(credential.system+': 장치에 귀속된 인증정보는 파일을 옮겨도 다른 PC에서 사용되지 않을 수 있습니다. 재발급 또는 장치 등록을 확인하세요.');if(credential.expiresAt&&Number.isFinite(Date.parse(credential.expiresAt))&&Date.parse(credential.expiresAt)<Date.now())warnings.push(credential.system+': 인증정보 유효기간이 지났습니다. 갱신 여부를 확인하세요.');}
  if(detail.officeHandover||handover?.workspace.report?.templateId==='office-v1'){warnings.push(...officeQuestions(detail));const state=getOfficeHandover(detail).review.status;if(state!=='reviewed')warnings.push('사무인수인계서: '+(state==='needs-review'?'재검토 필요 초안':'검토 전 초안'));}
  if(handover)warnings.push('로그인 정보·계정 금고·인증서 첨부·마스킹 비밀 목록을 제외했습니다. 원본 문서 자체의 민감정보는 담당자가 확인해야 합니다.','내보냄은 전달·인수 완료를 뜻하지 않습니다.');
  const modern=!!detail.continuity||!!detail.work.lineageId||detail.handover!==undefined||[...detail.documents,...detail.confirmations,...detail.scenarios,...detail.credentials,...questions].some(item=>item.originId!==undefined)||questions.some(record=>record.conversationId!==undefined||record.parentId!==undefined||record.answer.citations.some(citation=>citation.sourceFingerprint!==undefined))||detail.scenarios.some(scenario=>scenario.sources?.some(citation=>citation.sourceFingerprint!==undefined));
  const manifest={formatVersion:2,schemaVersion:1,appVersion:READER_VERSION,minReaderVersion:detail.officeHandover||detail.documents.some(doc=>doc.applicableYear!==undefined||doc.editionStatus!==undefined)||handover?.workspace.report?.templateId==='office-v1'?'0.6.0':detail.continuity||handover?'0.5.0':modern?'0.4.0':'0.3.3',workId:id,snapshotId:randomUUID(),revision,title:detail.work.title,owner:detail.work.owner,exportedAt:new Date().toISOString(),containsCredentials:!!detail.credentials.length,counts:{documents:detail.documents.length,questions:detail.confirmations.length,questionHistory:questions.length,scenarios:detail.scenarios.length},unresolvedItems:warnings};
  const metadata=(store.db.prepare('SELECT id,name FROM assets WHERE work_id=?').all(id) as {id:string;name:string}[]).filter(asset=>!handover||!asset.id.startsWith('credential-')&&!asset.id.startsWith('redactions-'));
  function* entries():Generator<WorkpackSource> {
      yield {name:'manifest.json',data:json(manifest)};yield {name:'knowledge.json',data:()=>{checkKey();return json({detail,chunks,questions,...(handover?{exportWorkspace:handover.workspace}:{})});}};
      yield {name:'questions/questions.jsonl',data:()=>Buffer.from(detail.confirmations.map(q=>JSON.stringify(q)).join('\n'))};yield {name:'knowledge/confirmed.jsonl',data:()=>Buffer.from(detail.confirmations.filter(q=>q.status==='reviewed').map(q=>JSON.stringify(q)).join('\n'))};
      yield {name:'export-report.json',data:json({warnings,personalApiKeyIncluded:false,personalApiKeyCheck:'현재 설정 및 시작 시 개인 키를 업무 문자열·원본 바이트와 비교. 압축·인코딩된 원본 내부의 전수 탐지 보장은 아님'})};
      if(handover)yield {name:'handover/report.hwpx',data:handover.report};
      for(const asset of metadata){guard();yield {name:`sources/${asset.id}/${fileName(asset.name)}`,data:()=>{const value=store.getAsset(id,asset.id);try{checkKey({id:asset.id,...value});return value.bytes;}catch(error){value.bytes.fill(0);throw error;}}};}
      for(const scenario of detail.scenarios)yield {name:`scenarios/${scenario.id}/content.md`,data:()=>Buffer.from(scenario.content)};
      const vaultKey=randomUUID()+randomUUID(),key=createHash('sha256').update(vaultKey).digest();try{yield {name:'credentials/vault.enc',data:seal(json(secretRows),key)};}finally{key.fill(0);}yield {name:'credentials/key.json',data:()=>json({key:vaultKey})};
      guard();
  }
  // 정규화한 JSON과 청크로 수신 SQLite를 다시 구성하므로 평문 임시 DB가 필요 없습니다.
  await writeWorkpack(target,entries(),password,hooks);return {path:target,warnings};
}

export async function importWork(store:Store,host:TransferHost,password:string,hooks:TransferHooks={},options:ImportOptions={}):Promise<WorkDetail|null> {
  text(password);checkTransferCancelled(hooks);const source=await host.choosePackage();if(!source)return null;const archive=await openWorkpack(source,password,hooks);
  try {
    const files=new Map(archive.entries.map(entry=>[entry.name,entry]));
    const required=(name:string)=>{const entry=files.get(name);if(!entry)throw new Error('업무 패키지에 필요한 파일이 없습니다: '+name);return entry;};
    const parse=(name:string):unknown=>{const bytes=archive.read(required(name));try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}finally{bytes.fill(0);}};
    const manifest=parse('manifest.json') as {schemaVersion:number;formatVersion:number;minReaderVersion:string;workId:string;snapshotId:string};object(manifest);versionSupported(manifest.minReaderVersion);
    const data=parse('knowledge.json') as {detail:WorkDetail;chunks:Chunk[];questions?:QuestionRecord[];exportWorkspace?:ExportWorkspace};object(data);const d=data.detail;
    const keyData=parse('credentials/key.json') as {key:string};object(keyData);const vaultKey=createHash('sha256').update(text(keyData.key)).digest();let secretRows:{id:string;secret:string}[];const vault=archive.read(required('credentials/vault.enc'));
    try{const plaintext=unseal(vault,vaultKey);try{secretRows=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plaintext));}finally{plaintext.fill(0);}}finally{vault.fill(0);vaultKey.fill(0);}
    if(![1,2].includes(manifest.formatVersion)||manifest.schemaVersion!==1||!uuid(manifest.workId)||!uuid(manifest.snapshotId)||!d?.work||d.work.id!==manifest.workId||!Number.isSafeInteger(d.work.revision)||d.work.revision<0||!Array.isArray(d.documents)||!Array.isArray(data.chunks)||!Array.isArray(d.confirmations)||!Array.isArray(d.scenarios)||!Array.isArray(d.credentials)||!Array.isArray(d.steps)||!Array.isArray(secretRows))throw new Error('지원하지 않거나 손상된 업무 스키마입니다.');
    if(!unique(d.documents)||!unique(d.confirmations)||!unique(d.scenarios)||!unique(d.credentials)||!unique(data.chunks)||!unique(secretRows))throw new Error('패키지 식별자가 중복되거나 잘못되었습니다.');
    const questions=data.questions===undefined?[]:data.questions;if(!Array.isArray(questions)||!unique(questions))throw new Error('질문 기록 목록이 올바르지 않습니다.');
    if(d.work.lineageId!==undefined&&!uuid(d.work.lineageId))throw new Error('업무 계보 식별자가 올바르지 않습니다.');
    for(const items of [d.documents,d.confirmations,d.scenarios,d.credentials,questions]){const origins=new Set<string>();for(const item of items){const origin=item.originId??item.id;if(!uuid(origin)||origins.has(origin))throw new Error('업무 원본 식별자가 중복되거나 잘못되었습니다.');origins.add(origin);}}
    const byQuestionId=new Map(questions.map(record=>[record.id,record])),completeQuestions=new Set<string>();
    for(const record of questions){
      const parent=record.parentId?byQuestionId.get(record.parentId):undefined;
      if(record.conversationId!==undefined&&!uuid(record.conversationId)||record.parentId!==undefined&&(!record.conversationId||!uuid(record.parentId)||!parent||(parent.conversationId??parent.id)!==(record.conversationId??record.id)||record.parentId===record.id))throw new Error('대화 연결 정보가 올바르지 않습니다.');
      const pending=new Set<string>();let current:QuestionRecord|undefined=record;
      while(current&&!completeQuestions.has(current.id)){if(pending.has(current.id))throw new Error('대화 연결이 순환합니다.');pending.add(current.id);current=current.parentId?byQuestionId.get(current.parentId):undefined;}
      for(const id of pending)completeQuestions.add(id);
    }
    if(d.handover!==undefined)d.handover=validateHandover(d.handover);
    if(d.continuity!==undefined)d.continuity=validateContinuity(d.continuity,d);
    if(d.officeHandover!==undefined)d.officeHandover=validateOfficeHandover(d.officeHandover,d);
    const sourceRevision=d.work.revision,sourceUpdatedAt=d.work.updatedAt;
    for(const record of questions){object(record);text(record.question);text(record.createdAt);if(!Number.isFinite(Date.parse(record.createdAt)))throw new Error('질문 기록 시간이 올바르지 않습니다.');object(record.answer);text(record.answer.text);if(!['ai','keyword'].includes(record.answer.mode)||!Array.isArray(record.answer.gaps)||!Array.isArray(record.answer.citations))throw new Error('질문 답변 기록 형식이 올바르지 않습니다.');for(const gap of record.answer.gaps)text(gap);for(const citation of record.answer.citations)validateCitation(d,citation,false);}
    for(const value of [d.work.title,d.work.purpose,d.work.owner,d.work.cycle,d.work.updatedAt])text(value);for(const value of [d.work.inputs,d.work.outputs,d.work.systems])if(value!==undefined)text(value);
    for(const step of d.steps){object(step);text(step.title);text(step.description);for(const value of [step.inputs,step.outputs,step.system])if(value!==undefined)text(value);}
    for(const doc of d.documents){if(doc.applicableYear!==undefined&&doc.applicableYear!==''&&!/^(?:19|20|21)\d{2}$/u.test(text(doc.applicableYear))||doc.editionStatus!==undefined&&!['unknown','draft','final'].includes(doc.editionStatus))throw new Error('자료 적용 연도·확정 상태가 올바르지 않습니다.');if(doc.category!==undefined&&!['official','procedure','record','memo','other'].includes(doc.category))throw new Error('자료 성격이 올바르지 않습니다.');if(doc.versionLabel!==undefined)text(doc.versionLabel);documentName(doc.name);text(doc.markdown);text(doc.createdAt);if(doc.error!==undefined)text(doc.error);if(doc.pages!==undefined&&(!Number.isSafeInteger(doc.pages)||doc.pages<1))throw new Error('문서 쪽 수가 잘못되었습니다.');if(!['pending','processing','ready','review-needed','failed'].includes(doc.status)||typeof doc.secretReviewRequired!=='boolean')throw new Error('문서 상태가 잘못되었습니다.');parseMetadata(doc);}
    for(const q of d.confirmations){text(q.question);text(q.answer);text(q.assignee);text(q.updatedAt);if(!['pending','answered','reviewed'].includes(q.status)||q.status==='reviewed'&&(!q.answer.trim()||!q.assignee.trim()))throw new Error('확인 답변 상태가 잘못되었습니다.');}
    for(const s of d.scenarios){text(s.title);text(s.condition);text(s.content);if(s.approvedBy!==undefined)text(s.approvedBy);if(s.approvedAt!==undefined)text(s.approvedAt);if(s.templateId!==undefined)text(s.templateId);if(!Number.isSafeInteger(s.sourceRevision)||s.sourceRevision<0||s.sourceRevision>d.work.revision||!['draft','approved','needs-review'].includes(s.status)||s.status==='approved'&&(!s.approvedBy?.trim()||!s.approvedAt))throw new Error('매뉴얼 승인 상태가 잘못되었습니다.');if(s.sources!==undefined){if(!Array.isArray(s.sources))throw new Error('매뉴얼 근거 목록이 올바르지 않습니다.');for(const citation of s.sources)validateCitation(d,citation,s.status==='approved');}if(s.outputCheck!==undefined){object(s.outputCheck);if(typeof s.outputCheck.validated!=='boolean'||typeof s.outputCheck.previewed!=='boolean')throw new Error('매뉴얼 출력 검토 상태가 올바르지 않습니다.');text(s.outputCheck.checkedAt);}}
    for(const chunk of data.chunks){text(chunk.text);text(chunk.location);if(!knownSource(d,chunk.documentId,false)||chunk.vector&&(!Array.isArray(chunk.vector)||!chunk.vector.length||!chunk.vector.every(Number.isFinite)))throw new Error('출처 또는 검색 벡터가 올바르지 않습니다.');chunkProvenance(chunk,d.documents.find(doc=>doc.id===chunk.documentId));}
    const attachmentIds=new Set<string>();
    for(const credential of d.credentials){for(const value of [credential.system,credential.username,credential.note,credential.updatedAt])text(value);if(credential.expiresAt!==undefined)text(credential.expiresAt);if(credential.deviceBound!==undefined&&typeof credential.deviceBound!=='boolean')throw new Error('인증정보 장치 상태가 올바르지 않습니다.');if(credential.attachments!==undefined){if(!Array.isArray(credential.attachments))throw new Error('인증정보 첨부 목록이 올바르지 않습니다.');for(const attachment of credential.attachments){object(attachment);fileName(attachment.name);if(!uuid(attachment.id)||attachmentIds.has(attachment.id)||!Number.isSafeInteger(attachment.bytes)||attachment.bytes<0||typeof attachment.sha256!=='string'||!/^[a-f0-9]{64}$/u.test(attachment.sha256))throw new Error('인증정보 첨부 메타데이터가 올바르지 않습니다.');attachmentIds.add(attachment.id);}}}
    for(const row of secretRows)text(row.secret);if(d.credentials.length!==secretRows.length||secretRows.some(row=>!d.credentials.some(item=>item.id===row.id)))throw new Error('인증정보 참조가 올바르지 않습니다.');
    const assets:{id:string;name:string;entry:WorkpackEntry}[]=[],assetIds=new Set<string>();
    for(const entry of archive.entries){const parts=entry.name.split('/');if(parts[0]!=='sources')continue;if(parts.length!==3)throw new Error('원본 자료 경로가 잘못되었습니다.');const [,assetId,name]=parts;if(assetIds.has(assetId))throw new Error('원본 자료 식별자가 중복되었습니다.');
      if(assetId.startsWith('credential-')){const attachmentId=assetId.slice('credential-'.length),attachment=d.credentials.flatMap(item=>item.attachments??[]).find(item=>item.id===attachmentId);if(!attachment||name!==attachment.name||entry.bytes!==attachment.bytes||entry.sha256!==attachment.sha256)throw new Error('인증정보 첨부 원본이 메타데이터와 일치하지 않습니다.');}
      else if(assetId.startsWith('image-')){const match=/^image-([a-f0-9-]{36})-([a-f0-9-]{36})$/iu.exec(assetId),doc=d.documents.find(item=>item.id===match?.[1]),image=doc?.images?.find(item=>item.id===match?.[2]);if(!image||image.name!==name||image.bytes!==entry.bytes||image.sha256!==entry.sha256)throw new Error('문서 이미지 원본이 메타데이터와 일치하지 않습니다.');}
      else {const match=/^(?:(parsed|markdown|redactions|ir)-)?(.+)$/u.exec(assetId),kind=match?.[1],documentId=match?.[2];if(!uuid(documentId))throw new Error('원본 자료 식별자가 잘못되었습니다.');const doc=d.documents.find(item=>item.id===documentId);if(!doc)throw new Error('원본 자료의 문서 참조가 올바르지 않습니다.');if(kind){if(name!==({parsed:'blocks.json',markdown:'document.md',redactions:'redactions.json',ir:'structure.json'} as Record<string,string>)[kind]||kind==='ir'&&doc.irAssetId!==assetId)throw new Error('문서 처리 자료의 파일명이 잘못되었습니다.');}else if(documentName(name)!==doc.name||doc.parseInfo&&doc.parseInfo.sourceSha256!==entry.sha256)throw new Error('문서와 원본 파일 정보가 일치하지 않습니다.');}
      assetIds.add(assetId);assets.push({id:assetId,name,entry});
    }
    if(d.documents.some(doc=>!assetIds.has(doc.id))||[...attachmentIds].some(id=>!assetIds.has('credential-'+id)))throw new Error('패키지에 문서 또는 인증정보 첨부 원본이 누락되었습니다.');
    if(d.documents.some(doc=>doc.irAssetId&&!assetIds.has(doc.irAssetId)||doc.images?.some(image=>!assetIds.has(`image-${doc.id}-${image.id}`))))throw new Error('패키지에 문서 구조 또는 이미지가 누락되었습니다.');
    // 스키마에서 허용한 값만 새 업무로 복사합니다. 로컬 설정/개인 API 키는 이관하지 않습니다.
    const pickOptional=<T extends object>(value:T,keys:(keyof T)[])=>Object.fromEntries(keys.filter(key=>value[key]!==undefined).map(key=>[key,value[key]]));
    d.work={id:randomUUID(),lineageId:d.work.lineageId??d.work.id,title:d.work.title+(options.preserveSnapshot?'':' · 가져온 사본'),purpose:d.work.purpose,owner:d.work.owner,cycle:d.work.cycle,revision:d.work.revision,updatedAt:d.work.updatedAt,...pickOptional(d.work,['inputs','outputs','systems'])};
    d.steps=d.steps.map(item=>({title:item.title,description:item.description,...pickOptional(item,['inputs','outputs','system'])}));
    d.documents=d.documents.map(item=>({id:item.id,originId:item.originId??item.id,name:item.name,status:item.status,markdown:item.markdown,createdAt:item.createdAt,secretReviewRequired:item.secretReviewRequired,...pickOptional(item,['pages','error','errorCode','parseInfo','irAssetId','images','category','versionLabel','applicableYear','editionStatus'])}));
    d.confirmations=d.confirmations.map(item=>({id:item.id,originId:item.originId??item.id,question:item.question,answer:item.answer,assignee:item.assignee,status:item.status,updatedAt:item.updatedAt}));
    const chunkIds=new Map(data.chunks.map(chunk=>[chunk.id,randomUUID()]));
    d.scenarios=d.scenarios.map(item=>({id:item.id,originId:item.originId??item.id,title:item.title,condition:item.condition,content:item.content,status:item.status,sourceRevision:item.sourceRevision,...pickOptional(item,['approvedBy','approvedAt','templateId']),...(item.outputCheck?{outputCheck:{validated:item.outputCheck.validated,previewed:item.outputCheck.previewed,checkedAt:item.outputCheck.checkedAt}}:{}),...(item.sources?{sources:item.sources.map(citation=>({id:chunkIds.get(citation.id)??citation.id,documentId:citation.documentId,name:citation.name,location:citation.location,text:citation.text,...pickOptional(citation,['score','sourceType','sourceId','sourceFingerprint'])}))}:{})}));
    if(d.continuity)for(const entry of [...d.continuity.items,...d.continuity.schedules])for(const citation of entry.evidence)citation.id=chunkIds.get(citation.id)??citation.id;
    if(d.officeHandover)for(const citation of d.officeHandover.progressEvidence)citation.id=chunkIds.get(citation.id)??citation.id;
    const drafts=data.exportWorkspace;
    if(drafts){object(drafts);if(!digest(drafts.snapshot)||typeof drafts.reportStale!=='boolean'||typeof drafts.foldersStale!=='boolean')throw new Error('인계 문서 초안 정보가 올바르지 않습니다.');for(const draft of [drafts.report,drafts.folders]){if(draft===null)continue;object(draft);if(!digest(draft.snapshot)||!Number.isFinite(Date.parse(text(draft.createdAt)))||!Number.isFinite(Date.parse(text(draft.updatedAt)))||!['ai','template'].includes(draft.mode)||!Array.isArray(draft.warnings)||draft.warnings.some(w=>typeof w!=='string'))throw new Error('인계 문서 초안 형식이 올바르지 않습니다.');}if(drafts.report){const r=drafts.report;text(r.markdown);if(!Array.isArray(r.sourceIds)||r.sourceIds.some(source=>typeof source!=='string'||!drafts.reportStale&&!knownSource(d,source,true))||!drafts.reportStale&&r.snapshot!==drafts.snapshot)throw new Error('인수인계서 출처 목록이 올바르지 않습니다.');if(r.templateId!==undefined&&r.templateId!=='office-v1')throw new Error('지원하지 않는 인수인계서 양식입니다.');drafts.report={...(r.templateId?{templateId:r.templateId}:{}),snapshot:r.snapshot,createdAt:r.createdAt,updatedAt:r.updatedAt,mode:r.mode,sourceIds:r.sourceIds,markdown:r.markdown,warnings:r.warnings};}if(drafts.folders){if(!drafts.foldersStale&&drafts.folders.snapshot!==drafts.snapshot)throw new Error('폴더 정리안의 자료 버전이 다릅니다.');drafts.folders=normalizeFolderPlan(d,drafts.folders);}}
    d.credentials=d.credentials.map(item=>({id:item.id,originId:item.originId??item.id,system:item.system,username:item.username,note:item.note,updatedAt:item.updatedAt,...pickOptional(item,['expiresAt','deviceBound']),...(item.attachments?{attachments:item.attachments.map(a=>({id:a.id,name:a.name,bytes:a.bytes,sha256:a.sha256}))}:{})}));
    for(const key of Object.keys(d))if(!['work','steps','documents','confirmations','scenarios','credentials','embedding','handover','continuity','officeHandover'].includes(key))delete (d as unknown as Record<string,unknown>)[key];
    if(d.embedding&&(!['local','internal'].includes(d.embedding.provider)||typeof d.embedding.fingerprint!=='string'||typeof d.embedding.model!=='string'||!Number.isSafeInteger(d.embedding.dimensions)||d.embedding.dimensions<1||data.chunks.some(chunk=>chunk.vector&&(chunk.vector.length!==d.embedding!.dimensions||!chunk.vector.some(n=>n!==0)))))delete d.embedding;else if(d.embedding)d.embedding={fingerprint:d.embedding.fingerprint,provider:d.embedding.provider,model:d.embedding.model,dimensions:d.embedding.dimensions};
    // 긴 자산 암호화/기록은 별도 DB에서 준비합니다. 공유 Store 트랜잭션 안에서 await하면
    // 다른 IPC의 쓰기까지 함께 롤백될 수 있으므로, 준비 단계에는 공유 트랜잭션을 열지 않습니다.
    // 임시 DB에는 번호와 암호문만 저장하며 원본 내용·파일명·업무 JSON을 평문으로 남기지 않습니다.
    checkTransferCancelled(hooks);const stagingRoot=mkdtempSync(path.join(store.root,'import-stage-')),stagingPath=path.join(stagingRoot,'assets.sqlite'),alias='workpack_import_'+randomUUID().replaceAll('-','');let staging:DatabaseSync|undefined,attached=false;
    try {
      staging=new DatabaseSync(stagingPath);staging.exec('PRAGMA journal_mode=DELETE;CREATE TABLE assets(slot INTEGER PRIMARY KEY,cipher BLOB NOT NULL);');const insert=staging.prepare('INSERT INTO assets VALUES(?,?)');let completed=0;
      for(let slot=0;slot<assets.length;slot++){
        checkTransferCancelled(hooks);const asset=assets[slot],bytes=archive.read(asset.entry);let cipher:Buffer|undefined;
        try{const doc=d.documents.find(item=>item.irAssetId===asset.id);if(doc)validateStructure(bytes,doc);cipher=seal(bytes,store.key);insert.run(slot,cipher);}finally{bytes.fill(0);cipher?.fill(0);}
        completed+=asset.entry.bytes;hooks.onProgress?.({completed,file:asset.name,message:'새 업무에 자료 저장 중'});
        // 실제 화면의 취소 IPC와 다른 업무 요청이 처리될 기회를 파일마다 제공합니다.
        await new Promise<void>(resolve=>setImmediate(resolve));checkTransferCancelled(hooks);
      }
      staging.close();staging=undefined;checkTransferCancelled(hooks);
      store.db.prepare(`ATTACH DATABASE ? AS ${alias}`).run(stagingPath);attached=true;store.db.exec('BEGIN');
      try {
      store.saveWork(d,false);for(const row of secretRows)store.putSecret(d.work.id,row.id,row.secret);
      const recordIds=new Map(questions.map(record=>[record.id,randomUUID()])),conversationIds=new Map([...new Set(questions.map(record=>record.conversationId??record.id))].map(id=>[id,randomUUID()]));
      for(const record of [...questions].reverse())store.putQuestion(d.work.id,{id:recordIds.get(record.id)!,originId:record.originId??record.id,conversationId:conversationIds.get(record.conversationId??record.id)!,...(record.parentId?{parentId:recordIds.get(record.parentId)!}:{}),question:record.question,createdAt:record.createdAt,answer:{text:record.answer.text,mode:record.answer.mode,gaps:record.answer.gaps,citations:record.answer.citations.map(citation=>({id:chunkIds.get(citation.id)??citation.id,documentId:citation.documentId,name:citation.name,location:citation.location,text:citation.text,...pickOptional(citation,['score','sourceType','sourceId','sourceFingerprint'])}))}});
      // JSON 메타데이터 조인으로 SQLite 바인딩 개수 제한 없이 암호문을 한 번에 게시합니다.
      // 이 짧은 원자적 게시 구간에는 await가 없고 전체 자산을 JS 메모리에 다시 적재하지 않습니다.
      const mapping=JSON.stringify(assets.map((asset,slot)=>({slot,id:asset.id,name:asset.name})));
      store.db.prepare(`INSERT INTO assets(id,work_id,name,cipher) SELECT json_extract(m.value,'$.id'),?,json_extract(m.value,'$.name'),a.cipher FROM json_each(?) AS m JOIN ${alias}.assets AS a ON a.slot=json_extract(m.value,'$.slot')`).run(d.work.id,mapping);
      let changed=false;for(const chunk of data.chunks){if(!knownSource(d,chunk.documentId,true)){changed=true;continue;}const id=chunkIds.get(chunk.id)!,safe=store.sanitize(d.work.id,chunk.text),location=store.sanitize(d.work.id,chunk.location);if(safe!==chunk.text)changed=true;const provenance=chunk.provenance?{...chunk.provenance,breadcrumb:chunk.provenance.breadcrumb.map(value=>store.sanitize(d.work.id,value))}:undefined;store.db.prepare('INSERT INTO chunks VALUES(?,?,?,?,?,?,?)').run(id,d.work.id,chunk.documentId,safe,location,chunk.vector&&safe===chunk.text?encodeVector(chunk.vector):null,provenance?JSON.stringify(provenance):null);store.db.prepare('INSERT INTO chunk_search VALUES(?,?,?)').run(id,d.work.id,safe);}
      for(const doc of d.documents){doc.markdown=store.sanitize(d.work.id,doc.markdown);if(doc.parseInfo)for(const warning of doc.parseInfo.warnings)warning.message=store.sanitize(d.work.id,warning.message);if(doc.images)for(const image of doc.images)if(image.sourceName)image.sourceName=store.sanitize(d.work.id,image.sourceName);}for(const q of d.confirmations){q.question=store.sanitize(d.work.id,q.question);q.answer=store.sanitize(d.work.id,q.answer);}for(const s of d.scenarios){s.content=store.sanitize(d.work.id,s.content);if(s.sources)for(const citation of s.sources){citation.name=store.sanitize(d.work.id,citation.name);citation.location=store.sanitize(d.work.id,citation.location);citation.text=store.sanitize(d.work.id,citation.text);}}
      if(d.handover)for(const item of d.handover.items){item.title=store.sanitize(d.work.id,item.title);item.assignee=store.sanitize(d.work.id,item.assignee);item.note=store.sanitize(d.work.id,item.note);if(item.checkedBy)item.checkedBy=store.sanitize(d.work.id,item.checkedBy);}
      if(changed)delete d.embedding;const settings=store.getSettings(),matches=!!d.embedding&&d.embedding.provider===settings.embeddingProvider&&d.embedding.model===settings.embeddingModel;d.indexStatus=matches?{state:'ready',message:'이관된 검색 데이터 준비됨'}:{state:'pending',message:d.embedding?'현재 PC의 검색 모델과 달라 재생성이 필요합니다.':'검색 데이터 재생성 필요'};checkTransferCancelled(hooks);store.saveWork(d,false);if(options.preserveSnapshot){d.work.revision=sourceRevision;d.work.updatedAt=sourceUpdatedAt;store.db.prepare('UPDATE works SET payload=? WHERE id=?').run(JSON.stringify(d),d.work.id);}if(drafts){const snapshot=new ExportDocuments(store,host).snapshot(d.work.id);for(const kind of ['report','folders'] as const){const draft=drafts[kind];if(!draft)continue;const stale=kind==='report'?drafts.reportStale:drafts.foldersStale;const restored={...draft,snapshot:stale?draft.snapshot:snapshot};store.db.prepare('INSERT INTO export_drafts(work_id,kind,cipher) VALUES(?,?,?)').run(d.work.id,kind,seal(json(restored),store.key));}}store.db.exec('COMMIT');
      }catch(error){store.db.exec('ROLLBACK');throw error;}return d;
    }finally{staging?.close();if(attached)store.db.exec(`DETACH DATABASE ${alias}`);rmSync(stagingRoot,{recursive:true,force:true});}
  }finally{await archive.dispose();}
}
