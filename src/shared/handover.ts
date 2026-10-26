export type HandoverRole = 'sender' | 'receiver';

export interface HandoverItem {
  id: string;
  title: string;
  role: HandoverRole;
  assignee: string;
  note: string;
  done: boolean;
  updatedAt: string;
  checkedAt?: string;
  checkedBy?: string;
}

export interface HandoverChecklist { items: HandoverItem[]; }
export interface HandoverItemInput {
  id?: string;
  title: string;
  role: HandoverRole;
  assignee: string;
  note: string;
  done: boolean;
  checkedBy?: string;
}

export const HANDOVER_ROLE_LABELS: Record<HandoverRole, string> = { sender: '인계자', receiver: '인수자' };
const DEFAULTS = [
  { id: '867ae4cb-4a87-4c5b-98b0-86bf778e8101', title: '인계할 문서를 검토했습니다.', role: 'sender' },
  { id: '867ae4cb-4a87-4c5b-98b0-86bf778e8102', title: '업무에 필요한 권한 신청을 완료했습니다.', role: 'receiver' },
  { id: '867ae4cb-4a87-4c5b-98b0-86bf778e8103', title: '업무 시스템 접속을 직접 확인했습니다.', role: 'receiver' },
  { id: '867ae4cb-4a87-4c5b-98b0-86bf778e8104', title: '첫 업무를 직접 수행했습니다.', role: 'receiver' },
] as const;

/** 아직 저장한 점검표가 없으면 모두 미완료인 기본 항목을 제안합니다. */
export function getHandoverChecklist(detail: { handover?: HandoverChecklist; work?: { updatedAt: string } }): HandoverChecklist {
  return detail.handover ?? { items: DEFAULTS.map(item => ({ ...item, assignee: '', note: '', done: false, updatedAt: detail.work?.updatedAt ?? '1970-01-01T00:00:00.000Z' })) };
}

export function handoverProgress(checklist: HandoverChecklist) {
  return { completed: checklist.items.filter(item => item.done).length, total: checklist.items.length };
}

const fail = (): never => { throw new Error('인수인계 점검표 형식이 올바르지 않습니다.'); };
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  return value as Record<string, unknown>;
}
function string(value: unknown): string { return typeof value === 'string' ? value : fail(); }
function identifier(value: unknown): string {
  const id = string(value);
  return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(id) ? id : fail();
}
function timestamp(value: unknown): string {
  const date = string(value);
  if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString() !== date) return fail();
  return date;
}

/** 패키지에서 읽을 때 임의 속성을 버리고 완료 확인자·시각까지 검사합니다. */
export function validateHandover(value: unknown, clean: (text: string) => string = text => text): HandoverChecklist {
  const data = record(value);
  if (!Array.isArray(data.items)) return fail();
  const seen = new Set<string>();
  return { items: data.items.map(value => {
    const item = record(value), id = identifier(item.id);
    if (seen.has(id)) return fail();
    seen.add(id);
    if (!['sender', 'receiver'].includes(string(item.role)) || typeof item.done !== 'boolean') return fail();
    const title = clean(string(item.title)), assignee = clean(string(item.assignee)), note = clean(string(item.note));
    if (!title.trim()) return fail();
    const updatedAt = timestamp(item.updatedAt);
    if (item.done) {
      const checkedBy = clean(string(item.checkedBy)), checkedAt = timestamp(item.checkedAt);
      if (!assignee.trim() || !checkedBy.trim()) return fail();
      return { id, title, role: item.role as HandoverRole, assignee, note, done: true, updatedAt, checkedAt, checkedBy };
    }
    if (item.checkedBy !== undefined || item.checkedAt !== undefined) return fail();
    return { id, title, role: item.role as HandoverRole, assignee, note, done: false, updatedAt };
  }) };
}

/** 새 비밀값을 등록한 경우 기존 점검표의 메모·이름에도 같은 가림을 적용합니다. */
export function redactHandover(checklist: HandoverChecklist, clean: (text: string) => string): HandoverChecklist {
  return validateHandover(checklist, clean);
}
