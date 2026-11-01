import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import type { AppSettings, PublicSettings, Work, WorkDetail, Chunk, Credential, CredentialInput, WorkInput, QuestionRecord } from '../../shared/contracts';
import { seal, unseal, redact } from './vault';
import { migrateDatabase } from './migrations';
import { decodeVector, encodeVector, type StoredVector } from './vectors';
import {apiProvider,apiBaseUrl,subscriptionMode} from '../../shared/ai-providers';
import {redactHandover} from '../../shared/handover';
import {invalidateContinuity} from '../continuity';
import {invalidateOfficeReview} from '../office-handover';
import {validateOfficeHandover} from '../../shared/office-validation';
import {validateContinuity} from '../../shared/continuity-validation';
export interface KeyProtection {encrypt(text:string):Uint8Array;decrypt(bytes:Uint8Array):string;}
export const DEFAULT_SETTINGS:AppSettings={baseUrl:'',model:'',embeddingProvider:'local',embeddingModel:'Xenova/multilingual-e5-small',setupComplete:false};
export class Store {
  readonly db:DatabaseSync; readonly key:Buffer;
  constructor(readonly root:string,private protection:KeyProtection,options:{memory?:boolean}={}){
    mkdirSync(root,{recursive:true,mode:0o700});const keyPath=path.join(root,'master.key');
    if(existsSync(keyPath))this.key=Buffer.from(protection.decrypt(readFileSync(keyPath)),'base64');
    else {this.key=randomBytes(32);writeFileSync(keyPath,protection.encrypt(this.key.toString('base64')),{flag:'wx',mode:0o600});}
    if(this.key.length!==32)throw new Error('로컬 암호화 키를 열 수 없습니다.');
    this.db=new DatabaseSync(options.memory?':memory:':path.join(root,'knowledge.sqlite'));
    try { migrateDatabase(this.db,root);this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;'); }
    catch(error){this.db.close();throw error;}
  }
  close(){this.db.close();}
  listWorks():Work[]{return (this.db.prepare('SELECT payload FROM works ORDER BY rowid DESC').all() as {payload:string}[]).map(r=>JSON.parse(r.payload).work);}
  getWork(id:string):WorkDetail{const r=this.db.prepare('SELECT payload FROM works WHERE id=?').get(id) as {payload:string}|undefined;if(!r)throw new Error('업무를 찾을 수 없습니다.');return JSON.parse(r.payload);}
  deleteWork(id:string){
    this.getWork(id);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('DELETE FROM chunk_search WHERE work_id=?').run(id);
      // chunks 삭제 트리거가 contentless FTS5 보조 색인에도 삭제 토큰을 기록합니다.
      this.db.prepare('DELETE FROM chunks WHERE work_id=?').run(id);
      this.db.prepare('DELETE FROM assets WHERE work_id=?').run(id);
      this.db.prepare('DELETE FROM secrets WHERE work_id=?').run(id);
      this.db.prepare('DELETE FROM question_history WHERE work_id=?').run(id);
      this.db.prepare('DELETE FROM folder_monitors WHERE work_id=?').run(id);
      this.db.prepare('DELETE FROM export_drafts WHERE work_id=?').run(id);
      this.db.prepare('DELETE FROM works WHERE id=?').run(id);
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  createWork(input:WorkInput):WorkDetail {
    if(!input.title.trim())throw new Error('업무 이름을 입력하세요.');
    const id=randomUUID();
    const value:WorkDetail={work:{...input,id,lineageId:id,revision:0,updatedAt:new Date().toISOString()},steps:[],documents:[],confirmations:[],scenarios:[],credentials:[]};
    this.saveWork(value);return value;
  }
  saveWork(detail:WorkDetail,invalidate=true){
    detail.work.revision++;detail.work.updatedAt=new Date().toISOString();
    if(invalidate)for(const s of detail.scenarios)if(s.status==='approved'&&s.sourceRevision<detail.work.revision){s.status='needs-review';delete s.outputCheck;}
    if(detail.continuity){invalidateContinuity(detail);detail.continuity=validateContinuity(detail.continuity,undefined,value=>this.sanitize(detail.work.id,value));}
    if(detail.officeHandover){invalidateOfficeReview(detail);detail.officeHandover=validateOfficeHandover(detail.officeHandover,undefined,value=>this.sanitize(detail.work.id,value));}
    this.db.prepare('INSERT INTO works VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(detail.work.id,JSON.stringify(detail));
  }
  private keyScope(settings:AppSettings){let address=apiBaseUrl(settings).replace(/\/+$/u,'');try{address=new URL(address).href.replace(/\/+$/u,'');}catch{/* 설정 중 빈 주소도 저장할 수 있습니다. */}return JSON.stringify([apiProvider(settings),address]);}
  private apiKeys():Record<string,string>{
    const row=this.db.prepare('SELECT payload,api_key FROM settings WHERE id=1').get() as {payload:string;api_key:Uint8Array|null}|undefined;
    if(!row?.api_key)return {};
    const plain=unseal(row.api_key,this.key).toString(),prefix='workpack-api-keys/v1:';
    if(!plain.startsWith(prefix))return {[this.keyScope({...DEFAULT_SETTINGS,...JSON.parse(row.payload)})]:plain};
    const keys:unknown=JSON.parse(plain.slice(prefix.length));
    if(!keys||typeof keys!=='object'||Array.isArray(keys)||Object.values(keys).some(value=>typeof value!=='string'))throw new Error('저장된 API 키 형식을 확인하지 못했습니다.');
    return keys as Record<string,string>;
  }
  getSettings():PublicSettings {const row=this.db.prepare('SELECT payload FROM settings WHERE id=1').get() as {payload:string}|undefined;const settings={...DEFAULT_SETTINGS,...(row?JSON.parse(row.payload):{})};return {...settings,hasApiKey:!subscriptionMode(settings)&&!!this.apiKeys()[this.keyScope(settings)]};}
  saveSettings(input:AppSettings & {apiKey?:string}):PublicSettings {
    const {apiKey,...settings}=input,keys=this.apiKeys();
    if(apiKey!==undefined&&!subscriptionMode(settings)){const scope=this.keyScope(settings);if(apiKey)keys[scope]=apiKey;else delete keys[scope];}
    const encoded=Object.keys(keys).length?seal(Buffer.from('workpack-api-keys/v1:'+JSON.stringify(keys)),this.key):null;
    this.db.prepare('INSERT INTO settings VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,api_key=excluded.api_key').run(JSON.stringify(settings),encoded);
    if(apiKey)for(const work of this.listWorks()){
      this.redactQuestions(work.id);const detail=this.getWork(work.id);
      if(detail.handover){detail.handover=redactHandover(detail.handover,value=>this.sanitize(work.id,value));this.db.prepare('UPDATE works SET payload=? WHERE id=?').run(JSON.stringify(detail),work.id);}
    }
    return this.getSettings();
  }
  apiKey(settings:AppSettings=this.getSettings()):string {return subscriptionMode(settings)?'':this.apiKeys()[this.keyScope(settings)]??'';}
  putAsset(workId:string,id:string,name:string,bytes:Uint8Array){this.db.prepare('INSERT INTO assets VALUES(?,?,?,?) ON CONFLICT(work_id,id) DO UPDATE SET cipher=excluded.cipher,name=excluded.name').run(id,workId,name,seal(bytes,this.key));}
  deleteAsset(workId:string,id:string){this.db.prepare('DELETE FROM assets WHERE work_id=? AND id=?').run(workId,id);}
  setIndexStatus(workId:string,status:WorkDetail['indexStatus']){const detail=this.getWork(workId);detail.indexStatus=status;this.db.prepare('UPDATE works SET payload=? WHERE id=?').run(JSON.stringify(detail),workId);}
  getAsset(workId:string,id:string):{name:string;bytes:Buffer}{const r=this.db.prepare('SELECT name,cipher FROM assets WHERE work_id=? AND id=?').get(workId,id) as {name:string;cipher:Uint8Array}|undefined;if(!r)throw new Error('원본 자료를 찾을 수 없습니다.');return {name:r.name,bytes:unseal(r.cipher,this.key)};}
  listAssets(workId:string){return (this.db.prepare('SELECT id,name,cipher FROM assets WHERE work_id=?').all(workId) as {id:string;name:string;cipher:Uint8Array}[]).map(r=>({id:r.id,name:r.name,bytes:unseal(r.cipher,this.key)}));}
  putSecret(workId:string,id:string,secret:string){this.db.prepare('INSERT INTO secrets VALUES(?,?,?) ON CONFLICT(work_id,id) DO UPDATE SET cipher=excluded.cipher').run(id,workId,seal(Buffer.from(secret),this.key));}
  reveal(workId:string,id:string):string{const r=this.db.prepare('SELECT cipher FROM secrets WHERE work_id=? AND id=?').get(workId,id) as {cipher:Uint8Array}|undefined;if(!r)throw new Error('인증정보를 찾을 수 없습니다.');return unseal(r.cipher,this.key).toString();}
  secrets(workId:string):string[]{return (this.db.prepare('SELECT cipher FROM secrets WHERE work_id=?').all(workId) as {cipher:Uint8Array}[]).map(r=>unseal(r.cipher,this.key).toString());}
  assertNoPersonalKey(bytes:Uint8Array){
    const data=Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if(Object.values(this.apiKeys()).some(key=>key&&data.includes(Buffer.from(key))))throw new Error('자료에 개인 API 키가 포함되어 내보내기를 중단했습니다. 원본을 수정하세요.');
  }
  sanitize(workId:string,text:string){return redact(text,[...Object.values(this.apiKeys()),...this.secrets(workId)]);}
  sanitizeQuestion(workId:string,record:QuestionRecord):QuestionRecord {
    const secrets=[...Object.values(this.apiKeys()),...this.secrets(workId)],clean=(value:string)=>redact(value,secrets);
    return {id:record.id,...(record.originId?{originId:record.originId}:{}),...(record.conversationId?{conversationId:record.conversationId}:{}),...(record.parentId?{parentId:record.parentId}:{}),question:clean(record.question),createdAt:record.createdAt,answer:{text:clean(record.answer.text),mode:record.answer.mode,gaps:record.answer.gaps.map(clean),citations:record.answer.citations.map(c=>({...c,name:clean(c.name),text:clean(c.text),location:clean(c.location)}))}};
  }
  putQuestion(workId:string,record:QuestionRecord){this.getWork(workId);const safe=this.sanitizeQuestion(workId,record);this.db.prepare('INSERT INTO question_history VALUES(?,?,?)').run(safe.id,workId,seal(Buffer.from(JSON.stringify(safe)),this.key));}
  listQuestions(workId:string):QuestionRecord[]{this.getWork(workId);return (this.db.prepare('SELECT cipher FROM question_history WHERE work_id=? ORDER BY rowid DESC').all(workId) as {cipher:Uint8Array}[]).map(row=>this.sanitizeQuestion(workId,JSON.parse(unseal(row.cipher,this.key).toString()) as QuestionRecord));}
  private redactQuestions(workId:string){for(const record of this.listQuestions(workId))this.db.prepare('UPDATE question_history SET cipher=? WHERE work_id=? AND id=?').run(seal(Buffer.from(JSON.stringify(record)),this.key),workId,record.id);}
  chunks(workId:string):Chunk[]{return (this.db.prepare('SELECT id,document_id,text,location,vector,provenance FROM chunks WHERE work_id=?').all(workId) as {id:string;document_id:string;text:string;location:string;vector:StoredVector;provenance:string|null}[]).map(r=>({id:r.id,documentId:r.document_id,text:r.text,location:r.location,...(r.vector?{vector:decodeVector(r.vector)}:{}),...(r.provenance?{provenance:JSON.parse(r.provenance)}:{})}));}
  chunkTexts(workId:string):Chunk[]{return (this.db.prepare('SELECT id,document_id,text,location,provenance FROM chunks WHERE work_id=?').all(workId) as {id:string;document_id:string;text:string;location:string;provenance:string|null}[]).map(r=>({id:r.id,documentId:r.document_id,text:r.text,location:r.location,...(r.provenance?{provenance:JSON.parse(r.provenance)}:{})}));}
  deleteChunks(workId:string,documentId:string){const old=this.db.prepare('SELECT id FROM chunks WHERE work_id=? AND document_id=?').all(workId,documentId) as {id:string}[];for(const r of old)this.db.prepare('DELETE FROM chunk_search WHERE id=?').run(r.id);this.db.prepare('DELETE FROM chunks WHERE work_id=? AND document_id=?').run(workId,documentId);}
  replaceChunks(workId:string,documentId:string,chunks:Chunk[]){
    this.db.exec('BEGIN');try{const old=this.db.prepare('SELECT id FROM chunks WHERE work_id=? AND document_id=?').all(workId,documentId) as {id:string}[];for(const r of old)this.db.prepare('DELETE FROM chunk_search WHERE id=?').run(r.id);this.db.prepare('DELETE FROM chunks WHERE work_id=? AND document_id=?').run(workId,documentId);
      for(const c of chunks){this.db.prepare('INSERT INTO chunks VALUES(?,?,?,?,?,?,?)').run(c.id,workId,documentId,c.text,c.location,encodeVector(c.vector),c.provenance?JSON.stringify(c.provenance):null);this.db.prepare('INSERT INTO chunk_search VALUES(?,?,?)').run(c.id,workId,c.text);}this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  putCredential(workId:string,input:CredentialInput):WorkDetail {
    if(!input.system.trim())throw new Error('시스템명을 입력하세요.');const detail=this.getWork(workId),id=input.id??randomUUID();
    if(input.id&&!detail.credentials.some(c=>c.id===id))throw new Error('인증정보를 찾을 수 없습니다.');
    const previous=detail.credentials.find(c=>c.id===id);
    const item:Credential={id,...(previous?.originId?{originId:previous.originId}:{}),system:input.system,username:input.username,note:redact(input.note,[input.secret]),updatedAt:new Date().toISOString(),...(previous?.attachments?{attachments:previous.attachments}:{}),...(input.expiresAt!==undefined?{expiresAt:input.expiresAt}:{}),...(input.deviceBound!==undefined?{deviceBound:input.deviceBound}:{})};
    this.putSecret(workId,id,input.secret);detail.credentials=detail.credentials.filter(c=>c.id!==id).concat(item);
    this.redactQuestions(workId);
    const clean=(value:string)=>this.sanitize(workId,value);
    for(const field of ['title','purpose','owner','cycle','inputs','outputs','systems'] as const)if(detail.work[field]!==undefined)detail.work[field]=clean(detail.work[field]!);
    for(const step of detail.steps)for(const field of ['title','description','inputs','outputs','system'] as const)if(step[field]!==undefined)step[field]=clean(step[field]!);
    for(const d of detail.documents){d.markdown=clean(d.markdown);if(d.error)d.error=clean(d.error);}
    const grouped=new Map<string,Chunk[]>();for(const c of this.chunkTexts(workId)){const group=grouped.get(c.documentId)??[];group.push({...c,text:clean(c.text),location:clean(c.location),vector:undefined,...(c.provenance?{provenance:{...c.provenance,breadcrumb:c.provenance.breadcrumb.map(clean)}}:{})});grouped.set(c.documentId,group);}for(const [source,chunks] of grouped)this.replaceChunks(workId,source,chunks);
    for(const q of detail.confirmations){q.question=clean(q.question);q.answer=clean(q.answer);q.assignee=clean(q.assignee);}
    for(const item of detail.handover?.items??[]){item.title=clean(item.title);item.assignee=clean(item.assignee);item.note=clean(item.note);if(item.checkedBy)item.checkedBy=clean(item.checkedBy);}
    for(const s of detail.scenarios){s.title=clean(s.title);s.condition=clean(s.condition);s.content=clean(s.content);if(s.approvedBy)s.approvedBy=clean(s.approvedBy);if(s.sources)s.sources=s.sources.map(c=>({...c,name:clean(c.name),text:clean(c.text),location:clean(c.location)}));}
    delete detail.embedding;this.saveWork(detail);return detail;
  }
}
