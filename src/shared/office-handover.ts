import type {Citation,WorkDetail} from './contracts';
export const OFFICE_CHAPTERS=['인계 기본정보','소관 업무 개요','주요 처리 절차','추진 현황','현안·미결사항','향후 일정·단계','관계자·시스템·자료','확인·첨부·근거'] as const;
export type OfficeSection='overview'|'procedure'|'progress'|'issues'|'schedule'|'resources';
export const OFFICE_SECTION_LABEL:Record<OfficeSection,string>={overview:'소관 업무 개요',procedure:'주요 처리 절차',progress:'추진 현황',issues:'현안·미결사항',schedule:'향후 일정·단계',resources:'관계자·시스템·자료'};
export interface OfficeFormValues {
  organization:string;department:string;handoverDate:string;sender:string;receiver:string;scopePeriod:string;
  progressSummary:string;progressAsOf:string;progressEvidence:Citation[];
  notApplicable:Partial<Record<OfficeSection,string>>;
}
export interface OfficeAudit {id:string;actor:string;at:string;reason:string;before:string;after:string;reviewStatus:'draft'|'reviewed'|'needs-review';}
export interface OfficeHandover extends OfficeFormValues {
  revision:number;updatedAt:string;
  review:{status:'draft'|'reviewed'|'needs-review';reviewer:string;at:string;fingerprint:string;documentFingerprint?:string;};
  history:OfficeAudit[];
}
export interface OfficeInput extends OfficeFormValues {actor:string;reason:string;reviewStatus:'draft'|'reviewed';}
export const emptyOfficeForm=():OfficeFormValues=>({organization:'',department:'',handoverDate:'',sender:'',receiver:'',scopePeriod:'',progressSummary:'',progressAsOf:'',progressEvidence:[],notApplicable:{}});
export const getOfficeHandover=(detail:{officeHandover?:OfficeHandover}):OfficeHandover=>detail.officeHandover??{...emptyOfficeForm(),revision:0,updatedAt:'',review:{status:'draft',reviewer:'',at:'',fingerprint:''},history:[]};
export function officeQuestions(detail:WorkDetail):string[]{
  const form=getOfficeHandover(detail),questions:string[]=[];
  for(const [key,label] of [['organization','기관'],['department','부서'],['handoverDate','실제 인계 기준일'],['sender','인계자'],['receiver','인수자']] as const)if(!form[key].trim())questions.push(`${label}을 확인해 주세요.`);
  if(!form.notApplicable.progress){if(!form.progressSummary.trim())questions.push('현재 추진 현황·실적을 확인해 주세요. 지침은 현재 진행 상황의 근거가 아닙니다.');if(!form.progressAsOf)questions.push('추진 현황의 기준일을 확인해 주세요.');}
  if(!form.notApplicable.issues&&!detail.continuity?.items.some(i=>i.kind==='issue'))questions.push('현안·미결사항이 없는지 담당자에게 확인해 주세요. 자료가 없다는 이유로 미결 없음으로 판단하지 않습니다.');
  if(!form.scopePeriod.trim()&&detail.documents.some(d=>d.status==='ready'&&!d.applicableYear))questions.push('자료의 적용 연도 또는 이번 인계의 적용 기간을 확인해 주세요.');
  const years=new Set(detail.documents.map(d=>d.applicableYear).filter(Boolean));if(years.size>1&&!form.scopePeriod.trim())questions.push('서로 다른 적용 연도의 자료가 있습니다. 이번 인계에 적용할 기간과 최신 기준을 확인해 주세요.');
  return questions;
}
/** Excludes audit/receipt/index bookkeeping so review does not invalidate itself. */
export function officeSnapshotData(detail:WorkDetail){
  const o=getOfficeHandover(detail);
  return {work:{title:detail.work.title,purpose:detail.work.purpose,owner:detail.work.owner,cycle:detail.work.cycle,inputs:detail.work.inputs,outputs:detail.work.outputs,systems:detail.work.systems},steps:detail.steps,documents:detail.documents.map(d=>({id:d.id,name:d.name,markdown:d.markdown,status:d.status,secretReviewRequired:d.secretReviewRequired,category:d.category,versionLabel:d.versionLabel,applicableYear:d.applicableYear,editionStatus:d.editionStatus,sourceSha256:d.parseInfo?.sourceSha256})),confirmations:detail.confirmations,scenarios:detail.scenarios,continuity:detail.continuity?{items:detail.continuity.items,schedules:detail.continuity.schedules,milestones:detail.continuity.milestones}:undefined,form:{organization:o.organization,department:o.department,handoverDate:o.handoverDate,sender:o.sender,receiver:o.receiver,scopePeriod:o.scopePeriod,progressSummary:o.progressSummary,progressAsOf:o.progressAsOf,progressEvidence:o.progressEvidence.map(({id:_id,...source})=>source),notApplicable:o.notApplicable}};
}

export function officeDocumentContent(draft:{templateId?:string;sourceIds:string[];markdown:string}){return JSON.stringify({templateId:draft.templateId,sourceIds:draft.sourceIds,markdown:draft.markdown.replace(/^문서 검토 상태:.*$/gmu,'')});}
