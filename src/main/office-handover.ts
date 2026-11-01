import {createHash,randomUUID} from 'node:crypto';
import {sourceFingerprint} from './questions';
import type {Store} from './storage/store';
import type {WorkDetail} from '../shared/contracts';
import type {OfficeInput,OfficeFormValues} from '../shared/office-handover';
import type {ExportWorkspace,HandoverDraft} from '../shared/export-documents';
import {getOfficeHandover,officeSnapshotData,officeDocumentContent} from '../shared/office-handover';
import {validateOfficeForm,validateOfficeHandover} from '../shared/office-validation';
const ordered=(v:unknown):unknown=>Array.isArray(v)?v.map(ordered):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,ordered(x)])):v;
const hash=(value:unknown)=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(ordered(value))).digest('hex');
export const officeFingerprint=(detail:WorkDetail)=>hash(officeSnapshotData(detail));
export function invalidateOfficeReview(detail:WorkDetail){const o=detail.officeHandover;if(o?.review.status==='reviewed'&&o.review.fingerprint!==officeFingerprint(detail))o.review.status='needs-review';}
export function invalidateOfficeBodyReview(store:Store,id:string,draft:HandoverDraft){const d=store.getWork(id),o=d.officeHandover;if(draft.templateId==='office-v1'&&o?.review.status==='reviewed'&&o.review.documentFingerprint!==hash(officeDocumentContent(draft))){o.review.status='needs-review';o.history.push({id:randomUUID(),actor:'시스템 · 문서 편집 감지',at:new Date().toISOString(),reason:'검토한 HWPX 문서 본문이 변경되어 다시 검토해야 합니다.',before:JSON.stringify(validateOfficeForm(o)),after:JSON.stringify(validateOfficeForm(o)),reviewStatus:'needs-review'});store.saveWork(d,false);}}
export function saveOfficeHandover(store:Store,id:string,input:OfficeInput,workspace:ExportWorkspace):WorkDetail{
  const d=store.getWork(id),previous=getOfficeHandover(d),clean=(v:string)=>store.sanitize(id,v);
  if(!input||typeof input!=='object'||typeof input.actor!=='string'||typeof input.reason!=='string'||!['draft','reviewed'].includes(input.reviewStatus))throw new Error('문서 입력을 확인하세요.');
  const actor=clean(input.actor).trim(),reason=clean(input.reason).trim();if(!actor||!reason)throw new Error('기록자와 변경·검토 사유를 입력하세요.');
  const form=validateOfficeForm(input,clean),now=new Date().toISOString();
  for(const source of form.progressEvidence){
    const doc=d.documents.find(doc=>doc.id===source.documentId),confirmation=d.confirmations.find(c=>'confirmation-'+c.id===source.documentId),prior=previous.progressEvidence.some(c=>hash(c)===hash(source));
    const eligible=doc?doc.status==='ready'&&!doc.secretReviewRequired&&doc.category==='record':confirmation?.status==='reviewed';
    const fingerprint=sourceFingerprint(d,source.documentId);
    if((!eligible||source.sourceFingerprint&&source.sourceFingerprint!==fingerprint)&&prior&&input.reviewStatus==='draft')continue;
    if(!eligible||source.sourceFingerprint&&source.sourceFingerprint!==fingerprint)throw new Error('현황 근거 자료의 상태·버전이 변경되었습니다. 최신 수행 기록 또는 검토 답변을 다시 선택하세요.');
    const body=doc?.markdown??confirmation?.answer??'';if(!source.text.trim()||!body.includes(source.text))throw new Error('현황 발췌를 원문에서 확인하지 못했습니다.');
    source.name=doc?.name??confirmation!.question;source.sourceType=doc?'document':'confirmation';source.sourceId=doc?.id??confirmation!.id;source.sourceFingerprint=fingerprint;
    source.location=sourceLocation(store,id,source.documentId,source.text,doc?'검토된 수행 기록 본문':'담당자 확인 · '+confirmation!.assignee,source.id,source.location);
  }
  d.officeHandover={...form,revision:previous.revision+1,updatedAt:now,review:{status:'draft',reviewer:'',at:'',fingerprint:''},history:[...previous.history]};
  if(input.reviewStatus==='reviewed'){
    if([form.organization,form.department,form.handoverDate,form.sender,form.receiver].some(v=>!v.trim()))throw new Error('기관·부서·인계 기준일·인계자·인수자를 먼저 확인하세요.');
    if([...d.continuity?.items??[],...d.continuity?.schedules??[]].some(i=>i.reviewStatus!=='reviewed'))throw new Error('검토 전·재검토 항목과 일정을 먼저 확인하세요. 미결의 해결 여부는 별도입니다.');
    const c=d.continuity;const conflicts={progress:!!form.progressSummary.trim(),procedure:!!d.steps.length||!!c?.items.some(i=>i.kind==='procedure'),issues:!!c?.items.some(i=>i.kind==='issue'),schedule:!!c?.schedules.length||!!c?.milestones.length,resources:!!d.work.systems||!!c?.items.some(i=>i.kind==='role')};
    if(Object.entries(conflicts).some(([key,present])=>present&&form.notApplicable[key as keyof typeof conflicts]))throw new Error('해당 없음 사유와 등록된 내용이 충돌합니다. 항목을 확인한 뒤 문서를 검토하세요.');
    if(!workspace.report||workspace.report.templateId!=='office-v1'||workspace.reportStale||officeFingerprint(d)!==officeFingerprint(store.getWork(id)))throw new Error('기본정보를 저장한 뒤 최신 문서 초안을 생성·저장하고 미리보기를 확인하세요.');
    d.officeHandover.review={status:'reviewed',reviewer:actor,at:now,fingerprint:officeFingerprint(d),documentFingerprint:hash(officeDocumentContent(workspace.report))};
  }
  const snapshot=(f:OfficeFormValues)=>JSON.stringify(validateOfficeForm(f));
  d.officeHandover.history.push({id:randomUUID(),actor,at:now,reason,before:snapshot(previous),after:snapshot(form),reviewStatus:input.reviewStatus});
  d.officeHandover=validateOfficeHandover(d.officeHandover,d,clean);store.saveWork(d,false);return store.getWork(id);
}

function sourceLocation(store:Store,id:string,documentId:string,text:string,fallback:string,sourceId:string,location:string){const chunks=store.chunkTexts(id).filter(chunk=>chunk.documentId===documentId&&chunk.text.includes(text));return (chunks.find(c=>c.id===sourceId&&c.location===location)??chunks.find(c=>c.location===location)??chunks[0])?.location??fallback;}
