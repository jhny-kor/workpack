import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ContinuityManager, invalidateContinuity } from '../src/main/continuity';
import { Store } from '../src/main/storage/store';
import { EMPTY_DUE, exactDay, getContinuity, koreaToday, type DueSpec, type ItemInput, type MilestoneInput, type ScheduleInput } from '../src/shared/continuity';
import { validateContinuity, validateDue } from '../src/shared/continuity-validation';

const roots: string[] = [], stores: Store[] = [];
const protection = { encrypt: (s: string) => Buffer.from(s), decrypt: (b: Uint8Array) => Buffer.from(b).toString() };
function fixture(text = '2026년 11월 5일 16시 검토본을 작성합니다.') {
  const root = mkdtempSync(path.join(tmpdir(), 'workpack-continuity-')); roots.push(root);
  const store = new Store(root, protection); stores.push(store);
  const detail = store.createWork({ title: '합성 인계 업무', purpose: '일정과 현안을 후임자에게 넘깁니다.', owner: '인계자', cycle: '매월' }), documentId = randomUUID();
  detail.documents.push({ id: documentId, name: '가상절차.md', status: 'ready', markdown: text, secretReviewRequired: false, createdAt: new Date().toISOString() });
  store.saveWork(detail, false);
  const manager = new ContinuityManager(store);
  const evidence = [{ id: documentId, documentId, name: '가상절차.md', location: '추출 본문', text }];
  const item: ItemInput = { kind: 'issue', title: '기준 회신 미확인', content: '담당자에게 기준을 확인합니다.', assignee: '합성 담당자', nextCheck: { precision: 'month', value: '2026-11', note: '운영일 미정' }, reviewStatus: 'pending', resolution: 'open', evidence, actor: '합성 기록자', reason: '현안 등록' };
  const schedule: ScheduleInput = { title: '검토본 작성', assignee: '합성 담당자', due: { precision: 'datetime', value: '2026-11-05T16:00:00+09:00', note: '한국 시각' }, task: '정산표와 근거를 대조합니다.', requiredMaterials: '가상절차.md', reviewStatus: 'pending', evidence, done: false, actor: '합성 기록자', reason: '일정 등록' };
  const milestone: MilestoneInput = { title: '검토본 작성', assignee: '', target: { ...EMPTY_DUE }, output: '', completionCriteria: '', dependsOn: [], status: 'pending', actor: '합성 기록자', reason: '단계 등록' };
  return { root, store, manager, id: detail.work.id, documentId, item, schedule, milestone };
}
afterEach(() => { for (const store of stores.splice(0)) store.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const aiItem = (id: string) => ({ kind: 'issue', title: '기준 회신 미확인', content: '새로운 원문 기반 후보', assignee: '합성 담당자', nextCheck: { ...EMPTY_DUE }, sourceIds: [id] });
const aiSchedule = (id: string, due: DueSpec = { precision: 'date', value: '2026-11-05', note: '검토 전 기한 후보' }) => ({ title: '검토본 작성', assignee: '합성 담당자', due, task: '근거를 대조합니다.', requiredMaterials: '가상절차.md', sourceIds: [id] });

describe('통합 인수인계 검토·일정·단계', () => {
  it('정확 날짜·월·상대기한·미정·충돌을 구분하고 한국 시각 기준을 유지한다', () => {
    expect(validateDue({ precision: 'date', value: '2028-02-29', note: '' }).value).toBe('2028-02-29');
    expect(() => validateDue({ precision: 'date', value: '2026-02-29', note: '' })).toThrow('실제 존재');
    expect(() => validateDue({ precision: 'datetime', value: '2026-11-05T24:00+09:00', note: '' })).toThrow('한국 시각');
    expect(() => validateDue({ precision: 'datetime', value: '2026-11-05T16:00:00Z', note: '' })).toThrow('한국 시각');
    expect(() => validateDue({ precision: 'unknown', value: '2026-11-05', note: '' })).toThrow('미정');
    for (const due of [{ precision: 'month', value: '2026-11', note: '' }, { precision: 'relative', value: '매월 말', note: '휴일 처리 확인 필요' }, { precision: 'conflict', value: '5일 / 6일', note: '문서·메모 충돌' }, EMPTY_DUE] as DueSpec[]) expect(exactDay(validateDue(due))).toBeUndefined();
    expect(koreaToday(new Date('2026-11-01T16:00:00Z'))).toBe('2026-11-02');
  });

  it('미결 현안을 검토 완료해도 해결 상태를 바꾸지 않고 전후·기록자·사유를 남긴다', () => {
    const { manager, id, item } = fixture();
    const first = manager.saveItem(id, item).continuity!, entry = first.items[0];
    const result = manager.saveItem(id, { ...entry, actor: '검토 담당자', reason: '미해결 내용과 다음 확인일 대조', reviewStatus: 'reviewed' }).continuity!;
    expect(result.items[0]).toMatchObject({ reviewStatus: 'reviewed', resolution: 'open' });
    expect(result.reviews).toHaveLength(2); expect(JSON.parse(result.reviews[1].before).reviewStatus).toBe('pending'); expect(JSON.parse(result.reviews[1].after).reviewStatus).toBe('reviewed'); expect(result.reviews[1]).toMatchObject({ actor: '검토 담당자', reason: '미해결 내용과 다음 확인일 대조' });
    expect(() => manager.saveItem(id, { ...entry, actor: '', reason: '' })).toThrow('기록자');
  });

  it('일정 검토와 실제 수행 완료를 분리하고 완료 확인자 없이는 완료하지 않는다', () => {
    const { manager, id, schedule } = fixture();
    const first = manager.saveSchedule(id, { ...schedule, reviewStatus: 'reviewed' }).continuity!.schedules[0];
    expect(first.done).toBe(false); expect(first.reviewStatus).toBe('reviewed');
    expect(() => manager.saveSchedule(id, { ...schedule, id: first.id, done: true })).toThrow('확인자');
    const complete = manager.saveSchedule(id, { ...schedule, id: first.id, done: true, completedBy: '실제 수행자' }).continuity!.schedules[0]; expect(complete.completedAt).toBeDefined(); expect(complete.done).toBe(true);
  });

  it('기한이 지나도 마일스톤을 완료하지 않고 산출물·조건·담당·확인자를 요구한다', () => {
    const { manager, id, milestone } = fixture();
    const first = manager.saveMilestone(id, { ...milestone, target: { precision: 'date', value: '2020-01-01', note: '' } }).continuity!.milestones[0]; expect(first.status).toBe('pending');
    expect(() => manager.saveMilestone(id, { ...milestone, id: first.id, status: 'done', confirmedBy: '확인자' })).toThrow('담당자');
    const completed = manager.saveMilestone(id, { ...milestone, id: first.id, assignee: '담당자', output: '검토본.hwpx', completionCriteria: '누락·중복 확인', status: 'done', confirmedBy: '확인자' }).continuity!.milestones[0]; expect(completed.confirmedBy).toBe('확인자'); expect(completed.confirmedAt).toBeDefined();
  });

  it('선행 단계 순환을 거부하고 삭제는 연결과 삭제 전 기록을 남긴다', () => {
    const { manager, id, milestone, item, schedule } = fixture();
    const a = manager.saveMilestone(id, milestone).continuity!.milestones[0], b = manager.saveMilestone(id, { ...milestone, title: '승인', dependsOn: [a.id] }).continuity!.milestones[1];
    expect(() => manager.saveMilestone(id, { ...milestone, id: a.id, dependsOn: [b.id] })).toThrow('순환');
    const i = manager.saveItem(id, item).continuity!.items[0]; manager.saveSchedule(id, { ...schedule, itemId: i.id, milestoneId: a.id });
    const after = manager.deleteEntry(id, 'item', i.id, '인계자', '중복 현안 정리').continuity!;
    expect(after.items).toEqual([]); expect(after.schedules[0].itemId).toBeUndefined(); expect(after.schedules[0].reviewStatus).toBe('needs-review'); expect(after.reviews.at(-1)?.before).toContain(i.title); expect(after.reviews.at(-1)?.after).toBe('');
  });

  it('원문 수정·삭제·검토 취소는 항목을 재검토로 남기며 미결·완료 기록을 보존한다', () => {
    const { manager, store, id, item, schedule, documentId } = fixture(); manager.saveItem(id, { ...item, reviewStatus: 'reviewed' }); manager.saveSchedule(id, { ...schedule, done: true, completedBy: '후임자', reviewStatus: 'reviewed' });
    const detail = store.getWork(id); detail.documents = detail.documents.filter(d => d.id !== documentId); invalidateContinuity(detail);
    expect(detail.continuity!.items[0]).toMatchObject({ reviewStatus: 'needs-review', resolution: 'open' }); expect(detail.continuity!.schedules[0]).toMatchObject({ reviewStatus: 'needs-review', done: true, completedBy: '후임자' });
    expect(validateContinuity(detail.continuity, detail).items).toHaveLength(1);
    store.saveWork(detail, false);
    const stale = detail.continuity!.items[0], edited = manager.saveItem(id, { ...stale, actor: '검토자', reason: '원문 삭제 후 담당 변경', assignee: '새 담당' }).continuity!.items[0];
    expect(edited).toMatchObject({ assignee: '새 담당', reviewStatus: 'needs-review', resolution: 'open' }); expect(edited.evidence).toEqual(stale.evidence);
    expect(() => manager.saveItem(id, { ...edited, actor: '검토자', reason: '원문 없이 검토 승격', reviewStatus: 'reviewed' })).toThrow('검토 완료');
  });

  it('전달과 인수 확인은 별도이며 미결 인지·문서 확인을 빠뜨릴 수 없다', () => {
    const { manager, id, item } = fixture(), issue = manager.saveItem(id, item).continuity!.items[0];
    const input = { kind: 'received' as const, actor: '후임자', notes: '권한 신청 진행 중', readDocuments: true, accessStatus: 'requested' as const, acknowledgedIssueIds: [] as string[] };
    expect(() => manager.saveReceipt(id, { ...input, kind: 'exported' })).toThrow('실제 묶음'); expect(() => manager.saveReceipt(id, input)).toThrow('모든 미결');
    expect(() => manager.saveReceipt(id, { ...input, readDocuments: false, acknowledgedIssueIds: [issue.id] })).toThrow('문서를 열어');
    const delivered = manager.saveReceipt(id, { ...input, kind: 'delivered', readDocuments: false }).continuity!; expect(delivered.receipts.map(r => r.kind)).toEqual(['delivered']);
    const received = manager.saveReceipt(id, { ...input, acknowledgedIssueIds: [issue.id] }).continuity!; expect(received.items[0].resolution).toBe('open'); expect(received.receipts.map(r => r.kind)).toEqual(['delivered', 'received']);
  });

  it('계정 비밀값은 본문·담당·전후 이력에서 가리고 UUID와 해시는 보존한다', () => {
    const { store, manager, id, item } = fixture(); store.putSecret(id, 'test-secret', 'SYNTHETIC_SECRET');
    const result = manager.saveItem(id, { ...item, title: 'SYNTHETIC_SECRET 확인', content: '비밀 SYNTHETIC_SECRET', actor: 'SYNTHETIC_SECRET' }).continuity!;
    expect(JSON.stringify(result)).not.toContain('SYNTHETIC_SECRET'); expect(result.items[0].id).toMatch(/^[a-f0-9-]{36}$/u); expect(result.items[0].evidence[0].sourceFingerprint).toMatch(/^[a-f0-9]{64}$/u);
  });

  it('재시작 후 같은 일정·현안·수정 이력이 복원된다', () => {
    const { store, manager, root, id, item, schedule } = fixture(); manager.saveItem(id, item); const before = manager.saveSchedule(id, schedule); store.close(); stores.splice(stores.indexOf(store), 1);
    const reopened = new Store(root, protection); stores.push(reopened); expect(reopened.getWork(id).continuity).toEqual(before.continuity);
  });

  it('AI 재생성은 기존 수동 편집을 즉시 바꾸지 않고 선택한 변경만 반영한다', async () => {
    const { manager, store, id, item, documentId } = fixture(); const before = manager.saveItem(id, { ...item, content: '사람이 편집한 내용', resolution: 'resolved', reviewStatus: 'reviewed' }).continuity!.items[0];
    const proposal = await manager.preview(id, [documentId], { signal: new AbortController().signal, respond: async () => JSON.stringify({ items: [aiItem(documentId)], schedules: [aiSchedule(documentId)] }) });
    expect(proposal.items[0].id).toBe(before.id); expect(store.getWork(id).continuity!.items[0].content).toBe('사람이 편집한 내용');
    const applied = manager.apply(id, proposal.token, ['schedule:' + proposal.schedules[0].id]).continuity!; expect(applied.items[0].content).toBe('사람이 편집한 내용'); expect(applied.schedules).toHaveLength(1); expect(applied.items[0].resolution).toBe('resolved');
    expect(() => manager.apply(id, proposal.token, ['item:' + before.id])).toThrow('만료');
  });

  it('AI 일정 수정 반영은 재검토 초안이 되어도 이미 확인한 수행 완료 기록을 보존한다', async () => {
    const { manager, id, schedule, documentId } = fixture();
    const original = manager.saveSchedule(id, { ...schedule, done: true, completedBy: '실제 수행 확인자', reviewStatus: 'reviewed' }).continuity!.schedules[0];
    const proposal = await manager.preview(id, [documentId], { signal: new AbortController().signal, respond: async () => JSON.stringify({ items: [], schedules: [{ ...aiSchedule(documentId), task: 'AI가 새로 정리한 다음 확인 절차' }] }) });
    expect(proposal.schedules[0].id).toBe(original.id);
    const updated = manager.apply(id, proposal.token, ['schedule:' + original.id]).continuity!;
    expect(updated.schedules[0]).toMatchObject({ done: true, completedBy: original.completedBy, completedAt: original.completedAt, reviewStatus: 'pending', task: 'AI가 새로 정리한 다음 확인 절차' });
    expect(JSON.parse(updated.reviews.at(-1)!.before).done).toBe(true); expect(JSON.parse(updated.reviews.at(-1)!.after).done).toBe(true);
  });

  it.each([
    ['2026년 사업 기록입니다. 다음 확인은 11월 5일입니다.', { precision: 'date', value: '2026-11-05', note: '' }],
    ['2026년 10월 5일은 이전 회의입니다. 다음 확인은 11월 5일입니다.', { precision: 'date', value: '2026-11-05', note: '' }],
    ['2026년 사업 기록입니다. 확인 월은 11월입니다.', { precision: 'month', value: '2026-11', note: '' }],
    ['2026년 11월 5일 확인합니다. 시각은 미정입니다.', { precision: 'datetime', value: '2026-11-05T16:30:00+09:00', note: '' }],
    ['2026년 11월 5일 오후 4시 30분 확인합니다.', { precision: 'datetime', value: '2026-11-05T04:30:00+09:00', note: '' }],
  ] as [string, DueSpec][])('원문의 다른 연도·날짜로 모호한 기한을 보충하지 않는다: %s', async (source, due) => {
    const { manager, id, documentId } = fixture(source);
    const proposal = await manager.preview(id, [documentId], { signal: new AbortController().signal, respond: async () => JSON.stringify({ items: [], schedules: [aiSchedule(documentId, due)] }) });
    expect(proposal.schedules[0].due.precision).toBe('unknown'); expect(proposal.schedules[0].due.note).toContain('확인 필요'); expect(proposal.warnings).not.toHaveLength(0);
  });

  it.each([
    ['2026-11-05 검토합니다.', { precision: 'date', value: '2026-11-05', note: '' }],
    ['2026년 11월 5일 검토합니다.', { precision: 'date', value: '2026-11-05', note: '' }],
    ['2026-11 검토 회차입니다.', { precision: 'month', value: '2026-11', note: '' }],
    ['2026년 11월 검토 회차입니다.', { precision: 'month', value: '2026-11', note: '' }],
    ['2026-11-05 16:30 검토합니다.', { precision: 'datetime', value: '2026-11-05T16:30:00+09:00', note: '' }],
    ['2026년 11월 5일 16시 30분 검토합니다.', { precision: 'datetime', value: '2026-11-05T16:30:00+09:00', note: '' }],
  ] as [string, DueSpec][])('현재 원문 구간에 명시된 연월일·시각만 AI 정밀 기한으로 유지한다: %s', async (source, due) => {
    const { manager, id, documentId } = fixture(source);
    const proposal = await manager.preview(id, [documentId], { signal: new AbortController().signal, respond: async () => JSON.stringify({ items: [], schedules: [aiSchedule(documentId, due)] }) });
    expect(proposal.schedules[0].due).toEqual(due); expect(proposal.warnings).toEqual([]);
  });

  it('구간 끝을 빠뜨리지 않으며 모르는 연도는 추정하지 않는다', async () => {
    const raw = '가'.repeat(13500) + '11월 5일 검토본 — 마지막 표식', { manager, id, documentId } = fixture(raw), sent: string[] = [];
    const proposal = await manager.preview(id, [documentId], { signal: new AbortController().signal, respond: async (_system, user) => { sent.push(JSON.parse(user).source.text); return JSON.stringify({ items: [], schedules: [aiSchedule(documentId)] }); } });
    expect(sent.join('')).toBe(raw); expect(proposal.schedules).toHaveLength(1); expect(proposal.schedules[0].due.precision).toBe('unknown'); expect(proposal.warnings.join('')).toContain('연도');
  });

  it('서로 다른 출처의 동일 일정 기한은 자동 선택하지 않고 충돌로 보존한다', async () => {
    const { manager, store, id, documentId } = fixture(); const detail = store.getWork(id), second = randomUUID(); detail.documents.push({ ...detail.documents[0], id: second, name: '개인메모.md', category: 'memo', markdown: '2026년 11월 6일 검토본' }); store.saveWork(detail, false);
    const proposal = await manager.preview(id, [documentId, second], { signal: new AbortController().signal, respond: async (_system, user) => { const source = JSON.parse(user).source; return JSON.stringify({ items: [], schedules: [aiSchedule(source.id, { precision: 'date', value: source.id === documentId ? '2026-11-05' : '2026-11-06', note: '' })] }); } });
    expect(proposal.schedules[0].due).toMatchObject({ precision: 'conflict', value: '2026-11-05 / 2026-11-06' }); expect(exactDay(proposal.schedules[0].due)).toBeUndefined(); expect(proposal.schedules[0].evidence).toHaveLength(2);
  });

  it('검토 전 자료·위조 출처·원문에 없는 문구를 받아들이지 않는다', async () => {
    const { manager, store, id, item, documentId } = fixture();
    expect(() => manager.saveItem(id, { ...item, evidence: [{ ...item.evidence[0], text: '원문에 없는 내용' }] })).toThrow('원문에 없는');
    await expect(manager.preview(id, [documentId], { signal: new AbortController().signal, respond: async () => JSON.stringify({ items: [aiItem(randomUUID())], schedules: [] }) })).rejects.toThrow('제공되지 않은');
    const d = store.getWork(id); d.documents[0].secretReviewRequired = true; store.saveWork(d, false);
    await expect(manager.preview(id, [documentId], { signal: new AbortController().signal, respond: async () => '{}' })).rejects.toThrow('검토 완료');
  });

  it('AI 실패·취소·생성 후 업무 변경 때 저장된 편집을 보존한다', async () => {
    const { manager, store, id, item, documentId } = fixture(); manager.saveItem(id, item); const before = store.getWork(id);
    await expect(manager.preview(id, [documentId], { signal: new AbortController().signal, respond: async () => { throw new Error('모의 연결 실패'); } })).rejects.toThrow('모의 연결 실패'); expect(store.getWork(id)).toEqual(before);
    const controller = new AbortController(); await expect(manager.preview(id, [documentId], { signal: controller.signal, respond: async () => { controller.abort(); return '{}'; } })).rejects.toThrow('취소'); expect(store.getWork(id)).toEqual(before);
    const proposal = await manager.preview(id, [documentId], { signal: new AbortController().signal, respond: async () => JSON.stringify({ items: [aiItem(documentId)], schedules: [] }) });
    manager.saveItem(id, { ...before.continuity!.items[0], actor: '사람', reason: '검토 중 편집', content: '새로운 수동 편집' }); expect(() => manager.apply(id, proposal.token, ['item:' + proposal.items[0].id])).toThrow('변경'); expect(store.getWork(id).continuity!.items[0].content).toBe('새로운 수동 편집');
  });

  it('가져오기 검증은 중복 ID·누락 참조를 거부하고 알 수 없는 속성을 버린다', () => {
    const { manager, id, item, schedule } = fixture(); manager.saveItem(id, item); const detail = manager.saveSchedule(id, schedule), c = structuredClone(getContinuity(detail));
    c.schedules[0].itemId = randomUUID(); expect(() => validateContinuity(c, detail)).toThrow('연결 항목'); delete c.schedules[0].itemId;
    c.schedules[0].id = c.items[0].id; expect(() => validateContinuity(c, detail)).toThrow('중복');
    expect(validateContinuity({ ...getContinuity(detail), surprise: 'discard' }, detail)).not.toHaveProperty('surprise');
  });

  it('과거 기록의 식별자·해시는 가림 대상에서 제외하고 삭제된 현안 인지는 유지한다', () => {
    const { manager, id, item } = fixture(); const entry = manager.saveItem(id, item).continuity!.items[0];
    manager.saveReceipt(id, { kind: 'received', actor: '후임', notes: '', readDocuments: true, accessStatus: 'pending', acknowledgedIssueIds: [entry.id] });
    const deleted = manager.deleteEntry(id, 'item', entry.id, '담당', '중복 현안 삭제');
    const checked = validateContinuity(deleted.continuity, deleted, text => text.replaceAll(entry.id, '[가림]').replaceAll(entry.evidence[0].sourceFingerprint!, '[가림]'));
    expect(checked.receipts[0].acknowledgedIssueIds).toEqual([entry.id]);
    const old = JSON.parse(checked.reviews.at(-1)!.before); expect(old.id).toBe(entry.id); expect(old.evidence[0].sourceFingerprint).toBe(entry.evidence[0].sourceFingerprint);
    const corrupted = structuredClone(checked); corrupted.reviews[0].targetId = randomUUID(); expect(() => validateContinuity(corrupted)).toThrow('대상 식별자');
    const unknownIssue = structuredClone(checked); unknownIssue.receipts[0].acknowledgedIssueIds = [randomUUID()]; expect(() => validateContinuity(unknownIssue)).toThrow('현안의 기록');
  });
});
