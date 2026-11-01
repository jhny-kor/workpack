import type {WorkDetail} from './contracts';
import type {OfficeFormValues,OfficeHandover,OfficeSection} from './office-handover';
import {OFFICE_SECTION_LABEL} from './office-handover';
import {validateDue,validateContinuityCitation} from './continuity-validation';
const fail=(message='사무인수인계서 데이터 형식이 올바르지 않습니다.'):never=>{throw new Error(message);};
const obj=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))fail();return v as Record<string,unknown>;};
const str=(v:unknown,max=30000):string=>{if(typeof v!=='string'||v.length>max)fail();return v as string;};
const list=(v:unknown):unknown[]=>{if(!Array.isArray(v)||v.length>10000)fail();return v as unknown[];};
const uuid=(v:unknown)=>{const s=str(v);if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(s))fail();return s;};
const stamp=(v:unknown)=>{const s=str(v);if(!Number.isFinite(Date.parse(s)))fail();return s;};
const hash=(v:unknown,optional=false)=>{const s=str(v);if((!optional||s)&&!/^[a-f0-9]{64}$/u.test(s))fail();return s;};
const status=(v:unknown)=>{if(!['draft','reviewed','needs-review'].includes(String(v)))fail();return v as 'draft'|'reviewed'|'needs-review';};
export function validateOfficeForm(value:unknown,clean:(s:string)=>string=s=>s):OfficeFormValues{
  const v=obj(value);const text=(key:string,max?:number)=>clean(str(v[key],max));
  const result:OfficeFormValues={organization:text('organization',1000),department:text('department',1000),handoverDate:str(v.handoverDate),sender:text('sender',1000),receiver:text('receiver',1000),scopePeriod:text('scopePeriod',2000),progressSummary:text('progressSummary'),progressAsOf:str(v.progressAsOf),progressEvidence:list(v.progressEvidence).map(c=>validateContinuityCitation(c,clean)),notApplicable:{}};
  for(const day of [result.handoverDate,result.progressAsOf])if(day)validateDue({precision:'date',value:day,note:''});
  for(const [key,reason] of Object.entries(obj(v.notApplicable))){if(!Object.hasOwn(OFFICE_SECTION_LABEL,key))fail('해당 없음 항목을 확인하세요.');const safe=clean(str(reason,3000)).trim();if(!safe)fail('해당 없음으로 표시하려면 사유가 필요합니다.');result.notApplicable[key as OfficeSection]=safe;}
  return result;
}
export function validateOfficeHandover(value:unknown,detail?:WorkDetail,clean:(s:string)=>string=s=>s):OfficeHandover{
  const v=obj(value),form=validateOfficeForm(v,clean),r=obj(v.review),reviewStatus=status(r.status);
  if(!Number.isSafeInteger(v.revision)||Number(v.revision)<0)fail();
  const review={status:reviewStatus,reviewer:clean(str(r.reviewer,1000)),at:str(r.at),fingerprint:hash(r.fingerprint,true),...(r.documentFingerprint!==undefined?{documentFingerprint:hash(r.documentFingerprint,true)}:{})};
  if(review.at)stamp(review.at);if(review.status==='reviewed'&&(!review.reviewer.trim()||!review.at||!review.fingerprint||!review.documentFingerprint))fail('문서 검토 완료 기록이 올바르지 않습니다.');
  const history=list(v.history).map(value=>{const a=obj(value),actor=clean(str(a.actor,1000)).trim(),reason=clean(str(a.reason,4000)).trim();if(!actor||!reason)fail('문서 기록자와 변경 사유가 필요합니다.');const snapshot=(raw:unknown):string=>{const text=str(raw,2_000_000);if(!text)return '';try{return JSON.stringify(validateOfficeForm(JSON.parse(text),clean));}catch{return fail('문서 변경 전후 기록이 손상되었습니다.');}};return {id:uuid(a.id),actor,at:stamp(a.at),reason,before:snapshot(a.before),after:snapshot(a.after),reviewStatus:status(a.reviewStatus)};});
  if(new Set(history.map(a=>a.id)).size!==history.length)fail('문서 검토 기록의 식별자가 중복되었습니다.');
  if(detail&&review.status==='reviewed'){const known=new Set([...detail.documents.map(d=>d.id),...detail.confirmations.map(c=>'confirmation-'+c.id)]);if(form.progressEvidence.some(c=>!known.has(c.documentId)))fail('현황 근거 자료를 찾을 수 없습니다.');}
  return {...form,revision:Number(v.revision),updatedAt:stamp(v.updatedAt),review,history};
}
