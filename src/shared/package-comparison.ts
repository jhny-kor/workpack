export type PackageChangeCategory = 'work'|'steps'|'documents'|'confirmations'|'scenarios'|'credentials'|'questions'|'handover'|'continuity'|'office';
export type PackageChangeKind = 'add'|'update'|'remove';
export interface PackageComparisonChange {
  key:string;
  category:PackageChangeCategory;
  kind:PackageChangeKind;
  label:string;
  before?:string;
  after?:string;
}
export interface PackageComparisonPreview {
  token:string;
  targetId:string;
  targetRevision:number;
  incomingTitle:string;
  incomingRevision:number;
  expiresAt:string;
  changes:PackageComparisonChange[];
  warnings:string[];
}
export const PACKAGE_CATEGORY_LABEL:Record<PackageChangeCategory,string>={work:'업무 정보',steps:'수행 순서',documents:'문서',confirmations:'담당자 확인',scenarios:'매뉴얼',credentials:'인증정보',questions:'질문 기록',handover:'인수인계 점검표',office:'사무인수인계서 기본정보·검토',continuity:'인수인계서·일정·마일스톤·인수 기록'};
export const PACKAGE_CHANGE_LABEL:Record<PackageChangeKind,string>={add:'추가',update:'변경',remove:'삭제 후보'};
