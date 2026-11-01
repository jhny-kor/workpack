import type { Citation } from './contracts';

export type WorkspaceRole = 'sender' | 'receiver';
export type ReviewStatus = 'pending' | 'reviewed' | 'needs-review';
export interface DueSpec {
  precision: 'datetime' | 'date' | 'month' | 'relative' | 'unknown' | 'conflict';
  value: string;
  note: string;
}
export interface HandoverEntry {
  id: string;
  kind: 'procedure' | 'role' | 'issue' | 'first-task';
  title: string;
  content: string;
  assignee: string;
  nextCheck: DueSpec;
  reviewStatus: ReviewStatus;
  resolution: 'open' | 'resolved';
  evidence: Citation[];
  generatedBy: 'ai' | 'manual';
  updatedAt: string;
}
export interface ScheduleItem {
  id: string;
  title: string;
  assignee: string;
  due: DueSpec;
  task: string;
  requiredMaterials: string;
  reviewStatus: ReviewStatus;
  evidence: Citation[];
  itemId?: string;
  milestoneId?: string;
  done: boolean;
  completedBy?: string;
  completedAt?: string;
  updatedAt: string;
}
export interface Milestone {
  id: string;
  title: string;
  assignee: string;
  target: DueSpec;
  output: string;
  completionCriteria: string;
  dependsOn: string[];
  status: 'pending' | 'blocked' | 'done';
  confirmedBy?: string;
  confirmedAt?: string;
  updatedAt: string;
}
export interface ReviewRecord {
  id: string;
  target: 'item' | 'schedule' | 'milestone';
  targetId: string;
  actor: string;
  at: string;
  reason: string;
  before: string;
  after: string;
}
export interface ReceiptRecord {
  id: string;
  kind: 'exported' | 'delivered' | 'received';
  actor: string;
  at: string;
  snapshot: string;
  notes: string;
  readDocuments: boolean;
  accessStatus: 'pending' | 'requested' | 'verified';
  acknowledgedIssueIds: string[];
}
export interface Continuity {
  items: HandoverEntry[];
  schedules: ScheduleItem[];
  milestones: Milestone[];
  reviews: ReviewRecord[];
  receipts: ReceiptRecord[];
}
export interface ContinuityProposal { token:string; items:HandoverEntry[]; schedules:ScheduleItem[]; warnings:string[]; }
export type ItemInput = Omit<HandoverEntry, 'id' | 'updatedAt' | 'generatedBy'> & { id?: string; actor: string; reason: string; };
export type ScheduleInput = Omit<ScheduleItem, 'id' | 'updatedAt' | 'completedAt'> & { id?: string; actor: string; reason: string; };
export type MilestoneInput = Omit<Milestone, 'id' | 'updatedAt' | 'confirmedAt'> & { id?: string; actor: string; reason: string; };
export type ReceiptInput = Omit<ReceiptRecord, 'id' | 'at' | 'snapshot'>;
export const EMPTY_DUE: DueSpec = { precision: 'unknown', value: '', note: '' };
export const getContinuity = (detail: { continuity?: Continuity }): Continuity => detail.continuity ?? { items: [], schedules: [], milestones: [], reviews: [], receipts: [] };
export const REVIEW_LABEL: Record<ReviewStatus, string> = { pending: '검토 전', reviewed: '검토 완료', 'needs-review': '재검토 필요' };
export const KIND_LABEL: Record<HandoverEntry['kind'], string> = { procedure: '처리 절차', role: '역할·협의', issue: '미결 현안', 'first-task': '첫 업무' };

export function dueLabel(due: DueSpec): string {
  if (due.precision === 'datetime') return due.value.replace('T', ' ').replace(/:00\+09:00$/u, '').replace(/\+09:00$/u, '') + ' (한국 시각)';
  if (due.precision === 'date') return due.value;
  if (due.precision === 'month') return due.value + ' · 날짜 미정';
  if (due.precision === 'relative') return '기준일 필요 · ' + (due.note || due.value);
  if (due.precision === 'conflict') return '기한 충돌 · 확인 필요';
  return '날짜 미정';
}

export function koreaToday(now = new Date()): string { return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10); }
export function exactDay(due: DueSpec): string | undefined { return due.precision === 'datetime' || due.precision === 'date' ? due.value.slice(0, 10) : undefined; }
