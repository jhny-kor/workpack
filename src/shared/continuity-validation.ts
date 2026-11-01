import type { Citation, WorkDetail } from './contracts';
import type { Continuity, DueSpec, HandoverEntry, Milestone, ReceiptRecord, ReviewRecord, ScheduleItem } from './continuity';

const fail = (message = '인수인계 항목 형식이 올바르지 않습니다.'): never => { throw new Error(message); };
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail();
const text = (value: unknown): string => typeof value === 'string' ? value : fail();
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : fail();
const boolean = (value: unknown): boolean => typeof value === 'boolean' ? value : fail();
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu;
const uuid = (value: unknown): string => { const id = text(value); return uuidPattern.test(id) ? id : fail('인수인계 식별자가 올바르지 않습니다.'); };
const stamp = (value: unknown): string => { const s = text(value); return Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s ? s : fail('기록 시각이 올바르지 않습니다.'); };
const oneOf = <T extends string>(value: unknown, choices: readonly T[]): T => typeof value === 'string' && choices.includes(value as T) ? value as T : fail();
const nonempty = (value: unknown, clean: (value: string) => string) => { const s = clean(text(value)).trim(); return s || fail('제목·확인자·기록 사유를 입력하세요.'); };
const validDay = (value: string) => /^\d{4}-\d{2}-\d{2}$/u.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00+09:00')) && new Date(Date.parse(value + 'T00:00:00+09:00') + 9 * 3600_000).toISOString().slice(0, 10) === value;

/** Exact dates are Korea-local. Month/relative/unknown/conflict never acquire an invented day. */
export function validateDue(value: unknown, clean: (value: string) => string = v => v): DueSpec {
  const v = object(value), precision = oneOf(v.precision, ['datetime', 'date', 'month', 'relative', 'unknown', 'conflict'] as const), raw = text(v.value), note = clean(text(v.note));
  if (precision === 'date' && !validDay(raw)) fail('날짜는 실제 존재하는 YYYY-MM-DD 형식이어야 합니다.');
  if (precision === 'month' && (!/^\d{4}-(?:0[1-9]|1[0-2])$/u.test(raw) || !validDay(raw + '-01'))) fail('월은 YYYY-MM 형식이어야 합니다.');
  if (precision === 'datetime') {
    const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{3}))?)?\+09:00$/u.exec(raw);
    if (!match || !validDay(match[1]) || +match[2] > 23 || +match[3] > 59 || +(match[4] ?? '0') > 59 || !Number.isFinite(Date.parse(raw))) fail('시각은 한국 시각(+09:00)으로 입력하세요.');
  }
  if (precision === 'unknown' && raw !== '') fail('미정 기한에 확정 날짜를 저장할 수 없습니다.');
  if ((precision === 'relative' || precision === 'conflict') && !raw.trim() && !note.trim()) fail('반복·상대 기한의 기준이나 충돌 내용을 남기세요.');
  return { precision, value: precision === 'relative' || precision === 'conflict' ? clean(raw) : raw, note };
}

function citation(value: unknown, clean: (value: string) => string): Citation {
  const c = object(value), documentId = text(c.documentId), suffix = documentId.replace(/^(?:confirmation|scenario)-/u, '');
  if (!uuidPattern.test(suffix)) fail('출처 문서 식별자가 올바르지 않습니다.');
  const result: Citation = { id: text(c.id), documentId, name: clean(text(c.name)), location: clean(text(c.location)), text: clean(text(c.text)) };
  if (!result.id || !result.name.trim() || !result.location.trim()) fail('출처 이름과 원문 위치를 입력하세요.');
  if (c.sourceFingerprint !== undefined) { const fingerprint = text(c.sourceFingerprint); if (!/^[a-f0-9]{64}$/u.test(fingerprint)) fail('출처 버전 지문이 올바르지 않습니다.'); result.sourceFingerprint = fingerprint; }
  if (c.sourceType !== undefined) result.sourceType = oneOf(c.sourceType, ['document', 'confirmation', 'scenario'] as const);
  if (c.sourceId !== undefined) result.sourceId = uuid(c.sourceId);
  if (result.sourceType && result.sourceType !== (documentId.startsWith('confirmation-') ? 'confirmation' : documentId.startsWith('scenario-') ? 'scenario' : 'document') || result.sourceId && result.sourceId !== suffix) fail('출처 종류와 식별자가 일치하지 않습니다.');
  if (c.score !== undefined) { const score=c.score; if (typeof score !== 'number' || !Number.isFinite(score)) fail(); result.score = score as number; }
  return result;
}

function item(value: unknown, clean: (value: string) => string): HandoverEntry {
  const v = object(value);
  return { id: uuid(v.id), kind: oneOf(v.kind, ['procedure', 'role', 'issue', 'first-task'] as const), title: nonempty(v.title, clean), content: clean(text(v.content)), assignee: clean(text(v.assignee)), nextCheck: validateDue(v.nextCheck, clean), reviewStatus: oneOf(v.reviewStatus, ['pending', 'reviewed', 'needs-review'] as const), resolution: oneOf(v.resolution, ['open', 'resolved'] as const), evidence: list(v.evidence).map(c => citation(c, clean)), generatedBy: oneOf(v.generatedBy, ['ai', 'manual'] as const), updatedAt: stamp(v.updatedAt) };
}
function schedule(value: unknown, clean: (value: string) => string): ScheduleItem {
  const v = object(value), done = boolean(v.done), result: ScheduleItem = { id: uuid(v.id), title: nonempty(v.title, clean), assignee: clean(text(v.assignee)), due: validateDue(v.due, clean), task: clean(text(v.task)), requiredMaterials: clean(text(v.requiredMaterials)), reviewStatus: oneOf(v.reviewStatus, ['pending', 'reviewed', 'needs-review'] as const), evidence: list(v.evidence).map(c => citation(c, clean)), done, updatedAt: stamp(v.updatedAt) };
  if (v.itemId !== undefined) result.itemId = uuid(v.itemId);
  if (v.milestoneId !== undefined) result.milestoneId = uuid(v.milestoneId);
  if (done) { if (typeof v.completedBy !== 'string' || !v.completedBy.trim()) fail('일정 완료 확인자를 입력하세요.'); result.completedBy = nonempty(v.completedBy, clean); result.completedAt = stamp(v.completedAt); }
  return result;
}
function milestone(value: unknown, clean: (value: string) => string): Milestone {
  const v = object(value), status = oneOf(v.status, ['pending', 'blocked', 'done'] as const), result: Milestone = { id: uuid(v.id), title: nonempty(v.title, clean), assignee: clean(text(v.assignee)), target: validateDue(v.target, clean), output: clean(text(v.output)), completionCriteria: clean(text(v.completionCriteria)), dependsOn: list(v.dependsOn).map(uuid), status, updatedAt: stamp(v.updatedAt) };
  if (status === 'done') {
    if (!result.assignee.trim() || !result.output.trim() || !result.completionCriteria.trim()) fail('완료하려면 담당자·산출물·완료 조건을 입력하세요.');
    result.confirmedBy = nonempty(v.confirmedBy, clean); result.confirmedAt = stamp(v.confirmedAt);
  }
  return result;
}
function review(value: unknown, clean: (value: string) => string): ReviewRecord {
  const v = object(value), target = oneOf(v.target, ['item', 'schedule', 'milestone'] as const), targetId = uuid(v.targetId);
  const snapshot = (raw: unknown) => {
    const s = text(raw); if (!s) return '';
    let parsed: unknown; try { parsed = JSON.parse(s); } catch { return fail('수정 전후 이력 형식이 올바르지 않습니다.'); }
    const entry = target === 'item' ? item(parsed, clean) : target === 'schedule' ? schedule(parsed, clean) : milestone(parsed, clean);
    if (entry.id !== targetId) fail('수정 이력의 대상 식별자가 일치하지 않습니다.');
    return JSON.stringify(entry);
  };
  if (!text(v.before) && !text(v.after)) fail('수정 전후 이력에 변경 내용을 남기세요.');
  return { id: uuid(v.id), target, targetId, actor: nonempty(v.actor, clean), at: stamp(v.at), reason: nonempty(v.reason, clean), before: snapshot(v.before), after: snapshot(v.after) };
}
function receipt(value: unknown, clean: (value: string) => string): ReceiptRecord {
  const v = object(value), snapshot = text(v.snapshot);
  if (!/^[a-f0-9]{64}$/u.test(snapshot)) fail('인계 묶음 버전을 확인하지 못했습니다.');
  const r: ReceiptRecord = { id: uuid(v.id), kind: oneOf(v.kind, ['exported', 'delivered', 'received'] as const), actor: nonempty(v.actor, clean), at: stamp(v.at), snapshot, notes: clean(text(v.notes)), readDocuments: boolean(v.readDocuments), accessStatus: oneOf(v.accessStatus, ['pending', 'requested', 'verified'] as const), acknowledgedIssueIds: list(v.acknowledgedIssueIds).map(uuid) };
  if (r.kind === 'received' && !r.readDocuments) fail('문서를 열어 확인한 뒤 인수 확인을 기록하세요.');
  if (new Set(r.acknowledgedIssueIds).size !== r.acknowledgedIssueIds.length) fail('인지한 현안 식별자가 중복되었습니다.');
  return r;
}

/** Import boundary: discard unknown fields; never redact structural IDs, hashes, or timestamps. */
export function validateContinuity(value: unknown, detail?: WorkDetail, clean: (value: string) => string = v => v): Continuity {
  const v = object(value), result: Continuity = { items: list(v.items).map(x => item(x, clean)), schedules: list(v.schedules).map(x => schedule(x, clean)), milestones: list(v.milestones).map(x => milestone(x, clean)), reviews: list(v.reviews).map(x => review(x, clean)), receipts: list(v.receipts).map(x => receipt(x, clean)) };
  const all = [...result.items, ...result.schedules, ...result.milestones, ...result.reviews, ...result.receipts], ids = new Set(all.map(x => x.id));
  if (ids.size !== all.length) fail('인수인계 식별자가 중복되었습니다.');
  const itemIds = new Set(result.items.map(x => x.id)), milestoneIds = new Set(result.milestones.map(x => x.id));
  for (const s of result.schedules) if (s.itemId && !itemIds.has(s.itemId) || s.milestoneId && !milestoneIds.has(s.milestoneId)) fail('일정의 연결 항목을 찾을 수 없습니다.');
  const issueIds = new Set(result.items.filter(x => x.kind === 'issue').map(x => x.id));
  for (const r of result.reviews.filter(x => x.target === 'item')) for (const snapshot of [r.before, r.after]) if (snapshot && JSON.parse(snapshot).kind === 'issue') issueIds.add(r.targetId);
  for (const r of result.receipts) if (r.acknowledgedIssueIds.some(id => !issueIds.has(id))) fail('인지한 현안의 기록을 찾을 수 없습니다.');
  const byId = new Map(result.milestones.map(x => [x.id, x])), visited = new Set<string>(), visiting = new Set<string>();
  const visit = (id: string) => { if (visiting.has(id)) fail('마일스톤 선행 단계가 순환합니다.'); if (visited.has(id)) return; visiting.add(id); const m = byId.get(id)!; if (new Set(m.dependsOn).size !== m.dependsOn.length) fail('선행 단계가 중복되었습니다.'); for (const parent of m.dependsOn) { if (!milestoneIds.has(parent)) fail('선행 마일스톤을 찾을 수 없습니다.'); visit(parent); } visiting.delete(id); visited.add(id); };
  for (const m of result.milestones) visit(m.id);
  if (detail) {
    const known = new Set([...detail.documents.map(d => d.id), ...detail.confirmations.map(c => 'confirmation-' + c.id), ...detail.scenarios.map(s => 'scenario-' + s.id)]);
    for (const x of [...result.items, ...result.schedules]) if (x.reviewStatus !== 'needs-review' && x.evidence.some(c => !known.has(c.documentId))) fail('원문 출처가 누락되었습니다. 연결 항목을 재검토하세요.');
  }
  return result;
}

export {citation as validateContinuityCitation};
