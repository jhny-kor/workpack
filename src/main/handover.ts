import { randomUUID } from 'node:crypto';
import type { WorkDetail } from '../shared/contracts';
import { getHandoverChecklist, validateHandover, type HandoverItem, type HandoverItemInput } from '../shared/handover';
import type { Store } from './storage/store';

export function saveHandoverItem(store: Store, workId: string, input: HandoverItemInput): WorkDetail {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('점검 항목을 입력하세요.');
  if (typeof input.title !== 'string' || !input.title.trim()) throw new Error('점검 항목의 제목을 입력하세요.');
  if (!['sender', 'receiver'].includes(input.role) || typeof input.assignee !== 'string' || typeof input.note !== 'string' || typeof input.done !== 'boolean') throw new Error('점검 항목의 입력 형식이 올바르지 않습니다.');
  if (input.checkedBy !== undefined && typeof input.checkedBy !== 'string') throw new Error('완료 확인자를 입력하세요.');
  const detail = store.getWork(workId), checklist = getHandoverChecklist(detail);
  const previous = input.id === undefined ? undefined : checklist.items.find(item => item.id === input.id);
  if (input.id !== undefined && !previous) throw new Error('점검 항목을 찾을 수 없습니다.');
  if (input.done && (!input.assignee.trim() || !input.checkedBy?.trim())) throw new Error('완료 처리하려면 담당자와 완료 확인자를 입력하세요.');
  const now = new Date().toISOString(), clean = (text: string) => store.sanitize(workId, text);
  const sameCompletion = previous?.done && input.done && previous.title === input.title.trim() && previous.role === input.role && previous.assignee === input.assignee.trim() && previous.note === input.note && previous.checkedBy === input.checkedBy?.trim();
  const item: HandoverItem = {
    id: previous?.id ?? randomUUID(), title: clean(input.title.trim()), role: input.role,
    assignee: clean(input.assignee.trim()), note: clean(input.note), done: input.done, updatedAt: now,
    ...(input.done ? { checkedBy: clean(input.checkedBy!.trim()), checkedAt: sameCompletion ? previous!.checkedAt! : now } : {}),
  };
  detail.handover = validateHandover({ items: previous ? checklist.items.map(existing => existing.id === item.id ? item : existing) : [...checklist.items, item] }, clean);
  store.saveWork(detail, false);
  return detail;
}

export function deleteHandoverItem(store: Store, workId: string, itemId: string): WorkDetail {
  const detail = store.getWork(workId), checklist = getHandoverChecklist(detail);
  if (typeof itemId !== 'string' || !checklist.items.some(item => item.id === itemId)) throw new Error('점검 항목을 찾을 수 없습니다.');
  detail.handover = { items: checklist.items.filter(item => item.id !== itemId) };
  store.saveWork(detail, false);
  return detail;
}
