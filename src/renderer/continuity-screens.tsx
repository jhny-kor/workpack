import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, CalendarDays, Check, ChevronLeft, ChevronRight, Flag, History, Plus, Sparkles } from 'lucide-react';
import type { Citation, WorkDetail } from '../shared/contracts';
import type { ContinuityProposal, DueSpec, HandoverEntry, ItemInput, Milestone, MilestoneInput, ReceiptInput, ReviewRecord, ScheduleInput, ScheduleItem } from '../shared/continuity';
import { dueLabel, EMPTY_DUE, exactDay, getContinuity, KIND_LABEL, koreaToday, REVIEW_LABEL } from '../shared/continuity';
import { aiConfigured } from '../shared/ai-providers';
import { useCtx } from './ctx';
import { Badge, Busy, Field, Modal, Note, useRun } from './ui';
import { OperationStatus, SourceLink } from './features';
import { consumeOfficeDocument, OfficeHandoverPanel } from './office-handover';
import './continuity.css';

const tone = (state: HandoverEntry['reviewStatus']) => state === 'reviewed' ? 'ok' as const : 'warn' as const;
const addDays = (date: string, count: number) => new Date(Date.parse(date + 'T00:00:00+09:00') + count * 86400_000 + 9 * 3600_000).toISOString().slice(0, 10);
const timeLabel = (value: string) => value ? new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false }) : '';
const exactItems = (items: ScheduleItem[]) => [...items].filter(item => exactDay(item.due)).sort((a, b) => a.due.value.localeCompare(b.due.value));

function Header({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  return <div className="page-head continuity-heading"><div><h1>{title}</h1><p className="lead">{description}</p></div><div className="row">{children}</div></div>;
}

function DueEditor({ value, onChange, prefix }: { value: DueSpec; onChange: (next: DueSpec) => void; prefix: string }) {
  const type = value.precision === 'datetime' ? 'datetime-local' : value.precision === 'date' ? 'date' : value.precision === 'month' ? 'month' : 'text';
  return <div className="continuity-due form">
    <Field id={prefix + '-precision'} label="기한 정확도"><select id={prefix + '-precision'} value={value.precision} onChange={event => onChange({ precision: event.target.value as DueSpec['precision'], value: '', note: value.note })}>
      <option value="unknown">날짜 미정</option><option value="datetime">정확한 날짜·시각</option><option value="date">날짜만</option><option value="month">월만</option><option value="relative">반복·상대 기한</option><option value="conflict">기한 충돌</option>
    </select></Field>
    {value.precision !== 'unknown' && <Field id={prefix + '-date'} label={value.precision === 'datetime' ? '기한 (한국 시각)' : value.precision === 'month' ? '해당 월' : value.precision === 'date' ? '기한 날짜' : '기한 표현'} hint={value.precision === 'relative' ? '예: 매월 말 / 승인 후 3일 이내. 기준일을 확인하기 전에는 날짜로 확정하지 않습니다.' : undefined}>
      <input id={prefix + '-date'} type={type} value={value.precision === 'datetime' && value.value && Number.isFinite(Date.parse(value.value)) ? new Date(Date.parse(value.value) + 9 * 3600_000).toISOString().slice(0, 16) : value.value} onChange={event => onChange({ ...value, value: value.precision === 'datetime' && event.target.value ? event.target.value + ':00+09:00' : event.target.value })} />
    </Field>}
    <Field id={prefix + '-date-note'} label="기한 근거·확인할 내용"><input id={prefix + '-date-note'} value={value.note} placeholder="해당 연도, 기준일, 충돌한 자료, 휴일 처리 등을 기록하세요." onChange={event => onChange({ ...value, note: event.target.value })} /></Field>
  </div>;
}

function availableEvidence(detail: WorkDetail): Citation[] {
  return [
    ...detail.documents.filter(doc => doc.status === 'ready' && !doc.secretReviewRequired).map(doc => ({ id: doc.id, documentId: doc.id, name: doc.name, location: '추출 본문', text: doc.markdown.slice(0, 1200) })),
    ...detail.confirmations.filter(item => item.status === 'reviewed').map(item => ({ id: item.id, documentId: 'confirmation-' + item.id, name: item.question, location: '담당자 확인 · ' + item.assignee, text: item.answer })),
    ...detail.scenarios.filter(item => item.status === 'approved').map(item => ({ id: item.id, documentId: 'scenario-' + item.id, name: item.title, location: '승인된 매뉴얼', text: item.content.slice(0, 1200) })),
  ];
}

function EvidenceEditor({ value, onChange }: { value: Citation[]; onChange: (citations: Citation[]) => void }) {
  const c = useCtx(), [query, setQuery] = useState(''), [found, setFound] = useState<Citation[]>([]);
  const { busy, error, run } = useRun({ ignoreAfterUnmount: true });
  const candidates = [...new Map([...value, ...found, ...availableEvidence(c.detail!)].map(source => [source.documentId + ':' + source.location, source])).values()];
  return <fieldset className="continuity-evidence-picker"><legend>연결 근거</legend>
    <div className="row"><input aria-label="근거 검색어" value={query} onChange={event => setQuery(event.target.value)} placeholder="페이지·문단 근거 검색" /><button type="button" className="btn sm" disabled={!query.trim() || busy !== null} onClick={() => void run('search', async () => { setFound(await c.api.search(c.detail!.work.id, query)); })}>근거 검색</button></div>
    {error && <Note tone="fail">{error}</Note>}
    <div className="continuity-evidence-options">{candidates.map(source => { const key = source.documentId + ':' + source.location, selected = value.some(v => v.documentId + ':' + v.location === key); return <label className="row" key={key}><input type="checkbox" checked={selected} onChange={event => onChange(event.target.checked ? [...value, source] : value.filter(v => v.documentId + ':' + v.location !== key))} /><span>{source.name}<small className="sub"> · {source.location}</small></span></label>; })}</div>
    {!candidates.length && <p className="sub">검토 완료된 자료가 없습니다. 원본 근거를 확인한 뒤 연결하세요.</p>}
  </fieldset>;
}

function ReviewFields({ actor, reason, onActor, onReason }: { actor: string; reason: string; onActor: (value: string) => void; onReason: (value: string) => void }) {
  return <div className="grid2"><Field id="continuity-actor" label="기록자·검토자"><input id="continuity-actor" value={actor} onChange={event => onActor(event.target.value)} required /></Field><Field id="continuity-reason" label="변경·확인 사유"><input id="continuity-reason" value={reason} onChange={event => onReason(event.target.value)} required /></Field></div>;
}

function EvidencePane({ evidence }: { evidence: Citation[] }) {
  const [selected, setSelected] = useState(0), source = evidence[Math.min(selected, Math.max(evidence.length - 1, 0))];
  return <aside className="continuity-source" aria-label="원문 근거"><h2>원문 근거</h2>
    {source ? <><div className="row">{evidence.map((item, index) => <button className="btn sm" key={item.id + ':' + index} aria-pressed={selected === index} onClick={() => setSelected(index)}>근거 {index + 1}</button>)}</div><h3>{source.name}</h3><p className="sub">{source.location}</p><blockquote>{source.text}</blockquote><SourceLink source={source} /><small className="sub">연결 당시 저장한 근거 발췌입니다. 자료가 바뀌면 최신 원문을 열어 다시 검토하세요.</small></> : <Note tone="warn">연결된 근거가 없습니다. 내용과 출처를 확인해 주세요.</Note>}
  </aside>;
}

function snapshotText(value: string) {
  if (!value) return '';
  try {
    const entry = JSON.parse(value) as Record<string, unknown>;
    const lines: string[] = [];
    for (const [key, label] of [['title', '제목'], ['kind', '항목 구분'], ['content', '인수인계 내용'], ['assignee', '담당자'], ['task', '해야 할 일'], ['requiredMaterials', '필요 자료'], ['output', '산출물'], ['completionCriteria', '완료 조건'], ['confirmedBy', '완료 확인자'], ['completedBy', '수행 확인자']] as const) {
      if (typeof entry[key] === 'string' && entry[key]) lines.push(`${label}: ${key === 'kind' ? KIND_LABEL[entry[key] as HandoverEntry['kind']] ?? entry[key] : entry[key]}`);
    }
    if (entry.reviewStatus) lines.push('내용 검토: ' + (REVIEW_LABEL[entry.reviewStatus as HandoverEntry['reviewStatus']] ?? entry.reviewStatus));
    if (entry.resolution) lines.push('현안 해결: ' + (entry.resolution === 'open' ? '미해결·열린 항목' : '해결됨'));
    if (typeof entry.done === 'boolean') lines.push('실제 수행: ' + (entry.done ? '수행 확인됨' : '미완료'));
    if (entry.status) lines.push('단계 상태: ' + (entry.status === 'done' ? '완료 확인됨' : entry.status === 'blocked' ? '진행 막힘' : '진행 전·진행 중'));
    for (const key of ['nextCheck', 'due', 'target']) if (entry[key] && typeof entry[key] === 'object') { const due = entry[key] as DueSpec; lines.push('기한: ' + dueLabel(due) + (due.note ? '\n기한 근거: ' + due.note : '')); }
    if (Array.isArray(entry.evidence)) lines.push('연결 근거: ' + (entry.evidence.length ? (entry.evidence as Citation[]).map(source => `${source.name} · ${source.location}`).join(', ') : '없음'));
    return lines.join('\n\n') || '표시할 내용이 없습니다.';
  } catch { return value; }
}

function HistoryDialog({ records, onClose }: { records: ReviewRecord[]; onClose: () => void }) {
  return <Modal title="수정·검토 기록" onClose={onClose}><div className="continuity-history">{records.length ? [...records].reverse().map(record => <article className="card" key={record.id}><b>{record.actor} · {timeLabel(record.at)}</b><p>{record.reason}</p><details><summary>변경 전·후</summary><div className="continuity-diff"><div><small>변경 전</small><pre>{snapshotText(record.before) || '신규 항목'}</pre></div><div><small>변경 후</small><pre>{snapshotText(record.after) || '삭제됨'}</pre></div></div></details></article>) : <p>저장된 수정·검토 기록이 없습니다.</p>}</div><button className="btn" onClick={onClose}>닫기</button></Modal>;
}

function ItemEditor({ item, onClose }: { item?: HandoverEntry; onClose: () => void }) {
  const c = useCtx();
  const [value, setValue] = useState<ItemInput>({ ...(item ?? { title: '', kind: 'procedure', content: '', assignee: '', nextCheck: { ...EMPTY_DUE }, reviewStatus: 'pending', resolution: 'open', evidence: [] }), actor: '', reason: '' });
  const { busy, error, run } = useRun({ ignoreAfterUnmount: true });
  const set = <K extends keyof ItemInput>(key: K, v: ItemInput[K]) => setValue(prior => ({ ...prior, [key]: v }));
  async function save(event: FormEvent) { event.preventDefault(); const result = await run('save', () => c.api.saveContinuityItem(c.detail!.work.id, value)); if (result) { c.setDetail(result); onClose(); } }
  return <Modal title={item ? '인수인계 항목 수정·검토' : '인수인계 항목 추가'} onClose={onClose}><div className="continuity-editor-layout"><form className="form" onSubmit={event => void save(event)}>
    <Field id="handover-kind" label="항목 구분"><select id="handover-kind" value={value.kind} onChange={event => set('kind', event.target.value as ItemInput['kind'])}>{Object.entries(KIND_LABEL).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></Field>
    <Field id="handover-title" label="항목 제목"><input id="handover-title" value={value.title} onChange={event => set('title', event.target.value)} required /></Field>
    <Field id="handover-content" label="인수인계 내용"><textarea id="handover-content" rows={7} value={value.content} onChange={event => set('content', event.target.value)} required /></Field>
    <Field id="handover-assignee" label="담당·확인할 사람"><input id="handover-assignee" value={value.assignee} onChange={event => set('assignee', event.target.value)} /></Field>
    <DueEditor prefix="handover" value={value.nextCheck} onChange={next => set('nextCheck', next)} />
    <div className="grid2"><Field id="handover-review" label="내용 검토 상태"><select id="handover-review" value={value.reviewStatus} onChange={event => set('reviewStatus', event.target.value as ItemInput['reviewStatus'])}>{Object.entries(REVIEW_LABEL).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field><Field id="handover-resolution" label="현안 해결 상태"><select id="handover-resolution" value={value.resolution} onChange={event => set('resolution', event.target.value as ItemInput['resolution'])}><option value="open">미해결·열린 항목</option><option value="resolved">해결됨</option></select></Field></div>
    <Note tone="info">내용을 검토했다고 현안이 해결되거나 업무가 완료되는 것은 아닙니다.</Note><EvidenceEditor value={value.evidence} onChange={next => set('evidence', next)} />
    <ReviewFields actor={value.actor} reason={value.reason} onActor={next => set('actor', next)} onReason={next => set('reason', next)} />
    {error && <Note tone="fail">{error}</Note>}<div className="row"><button className="btn pri" disabled={busy !== null} type="submit"><Busy on={busy !== null}>항목 저장</Busy></button><button className="btn" type="button" onClick={onClose}>취소</button></div>
  </form><EvidencePane evidence={value.evidence} /></div></Modal>;
}

export function HandoverScreen() {
  const c = useCtx(), d = c.detail!, data = getContinuity(d);
  const [officeView, setOfficeView] = useState(() => consumeOfficeDocument(d.work.id));
  const [reportFocus, setReportFocus] = useState(0);
  useEffect(() => { if (officeView && reportFocus) document.getElementById('office-document-workspace')?.scrollIntoView({ block: 'start' }); }, [officeView, reportFocus]);
  const [selected, setSelected] = useState(''), [editor, setEditor] = useState<HandoverEntry | 'new' | null>(null), [history, setHistory] = useState(false);
  const [sourceIds, setSourceIds] = useState<string[]>([]), [proposal, setProposal] = useState<ContinuityProposal | null>(null), [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [filter, setFilter] = useState('all');
  const { busy, error, run, invalidate } = useRun({ ignoreAfterUnmount: true, cancelOnUnmount: () => c.api.cancelOperation(d.work.id) });
  const sources = availableEvidence(d), configured = !!c.settings && aiConfigured(c.settings);
  useEffect(() => { setSourceIds(prior => prior.filter(id => sources.some(source => source.documentId === id))); }, [d.work.revision]); // Preserve intentionally empty choices.
  const items = data.items.filter(item => filter === 'all' || (filter === 'issues' ? item.kind === 'issue' && item.resolution === 'open' : item.reviewStatus !== 'reviewed'));
  const focused = items.find(item => item.id === selected) ?? items[0];
  async function generate() { const result = await run('generate', () => c.api.previewContinuity(d.work.id, sourceIds)); if (result) { setProposal(result); setSelectedKeys([]); } }
  async function apply() { if (!proposal) return; const result = await run('apply', () => c.api.applyContinuity(d.work.id, proposal.token, selectedKeys)); if (result) { c.setDetail(result); setProposal(null); } }
  return <>
    <Header title="인수인계서" description="원문을 보며 내용을 검토하고, HWPX 사무인수인계서를 기본 결과물로 만듭니다.">{!officeView && <><button className="btn" onClick={() => setHistory(true)}><History size={16} />검토 기록</button><button className="btn" onClick={() => setEditor('new')}><Plus size={16} />항목 추가</button></>}<button className="btn pri" onClick={() => { setOfficeView(true); setReportFocus(value => value + 1); }}>HWPX 출력 미리보기<ArrowRight size={16} /></button></Header>
    <div className="continuity-tabs" role="tablist" aria-label="인수인계서 작업"><button role="tab" aria-selected={!officeView} onClick={() => setOfficeView(false)}>내용 검토</button><button role="tab" aria-selected={officeView} onClick={() => setOfficeView(true)}>HWPX 문서</button></div>
    <div hidden={!officeView} className="office-workspace-container"><OfficeHandoverPanel /></div>
    <div hidden={officeView} className="office-review-container stack">
    <div className="continuity-toolbar"><div className="row"><Badge tone="ai">근거 기반 초안 · 사람의 검토</Badge><span>검토 {data.items.filter(item => item.reviewStatus === 'reviewed').length} / {data.items.length}</span><Badge tone="warn">미결 {data.items.filter(item => item.kind === 'issue' && item.resolution === 'open').length}건 유지</Badge></div><select aria-label="인수인계 항목 필터" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">모든 항목</option><option value="pending">검토할 내용</option><option value="issues">미결 현안</option></select></div>
    <details className="card continuity-ai"><summary>선택한 자료로 AI 초안 만들기</summary><p>새 제안은 현재 내용과 비교한 뒤 선택한 항목만 반영합니다. 기존 편집 내용은 자동으로 덮어쓰지 않습니다.</p><fieldset disabled={busy !== null || editor !== null}><legend>AI로 보낼 검토 완료 자료</legend>{sources.map(source => <label className="row" key={source.documentId}><input type="checkbox" checked={sourceIds.includes(source.documentId)} onChange={event => setSourceIds(prior => event.target.checked ? [...prior, source.documentId] : prior.filter(id => id !== source.documentId))} />{source.name}</label>)}</fieldset><button className="btn pri" disabled={!configured || !sourceIds.length || busy !== null || editor !== null} onClick={() => void generate()}><Busy on={busy === 'generate'}><Sparkles size={16} /></Busy>출처 있는 초안 제안</button>{!configured && <p className="sub">AI 연결을 설정하면 종합 초안을 제안받을 수 있습니다. 직접 작성·검토와 기존 자료 열람은 계속 사용할 수 있습니다.</p>}</details>
    <OperationStatus workId={d.work.id} active={busy === 'generate' || busy === 'apply'} onCancel={invalidate} />{error && <Note tone="fail">{error}</Note>}
    <div className="continuity-review-layout"><section className="continuity-review-list" aria-label="인수인계 항목 목록">{items.length ? items.map((item, index) => <article key={item.id} className={'continuity-review-item ' + (focused?.id === item.id ? 'selected' : '')}><div className="row"><span className="continuity-number">{String(index + 1).padStart(2, '0')}</span><Badge tone={tone(item.reviewStatus)}>{REVIEW_LABEL[item.reviewStatus]}</Badge>{item.kind === 'issue' && <Badge tone={item.resolution === 'open' ? 'warn' : 'ok'}>{item.resolution === 'open' ? '미결 유지' : '해결됨'}</Badge>}<small className="sub">{KIND_LABEL[item.kind]} · {item.generatedBy === 'ai' ? 'AI 제안' : '직접 작성'}</small></div><h2>{item.title}</h2><p className="continuity-text">{item.content}</p><p className="sub">담당 · {item.assignee || '확인 필요'} / 다음 확인 · {dueLabel(item.nextCheck)}</p><div className="row"><button className="btn sm" onClick={() => setSelected(item.id)}>원문 근거 확인</button><button className="btn sm" onClick={() => setEditor(item)}>수정·검토</button></div></article>) : <div className="empty"><h2>인수인계 내용을 정리해 주세요</h2><p>검토한 자료로 AI 초안을 제안받거나 업무 절차·역할·미결 현안을 직접 추가할 수 있습니다.</p><button className="btn" onClick={() => setEditor('new')}>첫 항목 추가</button></div>}</section><EvidencePane key={focused?.id ?? 'empty'} evidence={focused?.evidence ?? []} /></div>
    {editor && <ItemEditor key={editor === 'new' ? 'new' : editor.id} item={editor === 'new' ? undefined : editor} onClose={() => setEditor(null)} />}
    {history && <HistoryDialog records={data.reviews} onClose={() => setHistory(false)} />}
    {proposal && <Modal title="AI 초안 변경 비교" onClose={() => { void c.api.dismissContinuity(proposal.token); setProposal(null); }}><Note tone="warn">선택한 제안만 반영합니다. 반영한 항목은 다시 검토해야 하며, 미결 상태를 자동 해결하지 않습니다.</Note>{proposal.warnings.map((warning, index) => <Note key={index} tone="warn">{warning}</Note>)}<div className="continuity-proposals">{[...proposal.items.map(item => ({ key: 'item:' + item.id, title: item.title, before: data.items.find(current => current.id === item.id)?.content, after: item.content })), ...proposal.schedules.map(item => ({ key: 'schedule:' + item.id, title: item.title, before: data.schedules.find(current => current.id === item.id)?.task, after: `${dueLabel(item.due)}\n${item.task}` }))].map(item => <article className="card" key={item.key}><label className="row"><input type="checkbox" checked={selectedKeys.includes(item.key)} onChange={event => setSelectedKeys(prior => event.target.checked ? [...prior, item.key] : prior.filter(key => key !== item.key))} /><b>{item.title}</b></label><div className="continuity-diff"><div><small>현재 내용</small><pre>{item.before ?? '새 항목'}</pre></div><div><small>AI 제안</small><pre>{item.after}</pre></div></div></article>)}</div>{error && <Note tone="fail">{error}</Note>}<div className="row"><button className="btn pri" disabled={!selectedKeys.length || busy !== null} onClick={() => void apply()}>선택한 제안 반영</button><button className="btn" disabled={busy !== null} onClick={() => { void c.api.dismissContinuity(proposal.token); setProposal(null); }}>비교 닫기</button></div></Modal>}
    </div>
  </>;
}

function ScheduleEditor({ item, onClose }: { item?: ScheduleItem; onClose: () => void }) {
  const c = useCtx(), continuity = getContinuity(c.detail!);
  const [value, setValue] = useState<ScheduleInput>({ ...(item ?? { title: '', assignee: '', due: { ...EMPTY_DUE }, task: '', requiredMaterials: '', reviewStatus: 'pending', evidence: [], done: false }), actor: '', reason: '' });
  const { busy, error, run } = useRun({ ignoreAfterUnmount: true });
  const set = <K extends keyof ScheduleInput>(key: K, v: ScheduleInput[K]) => setValue(prior => ({ ...prior, [key]: v }));
  return <Modal title={item ? '업무 일정 수정·검토' : '업무 일정 추가'} onClose={onClose}><form className="form" onSubmit={event => { event.preventDefault(); void run('save', async () => { const result = await c.api.saveSchedule(c.detail!.work.id, value); c.setDetail(result); onClose(); }); }}>
    <Field id="schedule-title" label="일정 제목"><input id="schedule-title" value={value.title} required onChange={event => set('title', event.target.value)} /></Field><Field id="schedule-assignee" label="일정 담당자"><input id="schedule-assignee" value={value.assignee} onChange={event => set('assignee', event.target.value)} /></Field><DueEditor prefix="schedule" value={value.due} onChange={next => set('due', next)} />
    <Field id="schedule-task" label="해야 할 일·완료 조건"><textarea id="schedule-task" rows={4} value={value.task} required onChange={event => set('task', event.target.value)} /></Field><Field id="schedule-materials" label="필요한 자료"><input id="schedule-materials" value={value.requiredMaterials} onChange={event => set('requiredMaterials', event.target.value)} /></Field>
    <div className="grid2"><Field id="schedule-item" label="연결 인수인계 항목"><select id="schedule-item" value={value.itemId ?? ''} onChange={event => set('itemId', event.target.value || undefined)}><option value="">연결 없음</option>{continuity.items.map(entry => <option value={entry.id} key={entry.id}>{entry.title}</option>)}</select></Field><Field id="schedule-milestone" label="연결 마일스톤"><select id="schedule-milestone" value={value.milestoneId ?? ''} onChange={event => set('milestoneId', event.target.value || undefined)}><option value="">연결 없음</option>{continuity.milestones.map(entry => <option value={entry.id} key={entry.id}>{entry.title}</option>)}</select></Field></div>
    <Field id="schedule-review" label="일정 검토 상태"><select id="schedule-review" value={value.reviewStatus} onChange={event => set('reviewStatus', event.target.value as ScheduleInput['reviewStatus'])}>{Object.entries(REVIEW_LABEL).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></Field><EvidenceEditor value={value.evidence} onChange={next => set('evidence', next)} />
    <label className="row"><input type="checkbox" checked={value.done} onChange={event => set('done', event.target.checked)} />이 업무를 실제로 수행했습니다</label>{value.done && <Field id="schedule-completedBy" label="수행 확인자"><input id="schedule-completedBy" required value={value.completedBy ?? ''} onChange={event => set('completedBy', event.target.value)} /></Field>}
    <ReviewFields actor={value.actor} reason={value.reason} onActor={next => set('actor', next)} onReason={next => set('reason', next)} />{error && <Note tone="fail">{error}</Note>}<div className="row"><button className="btn pri" type="submit" disabled={busy !== null}><Busy on={busy !== null}>일정 저장</Busy></button><button className="btn" type="button" onClick={onClose}>취소</button></div>
  </form></Modal>;
}

function ScheduleCard({ item, onEdit }: { item: ScheduleItem; onEdit: () => void }) {
  return <article className="continuity-schedule"><div className="row"><span className="continuity-date">{dueLabel(item.due)}</span><Badge tone={tone(item.reviewStatus)}>{REVIEW_LABEL[item.reviewStatus]}</Badge>{item.done && <Badge tone="ok">수행 완료</Badge>}</div><h3>{item.title}</h3><p>담당 · {item.assignee || '확인 필요'}</p><p>{item.task}</p>{item.requiredMaterials && <small>필요 자료 · {item.requiredMaterials}</small>}{item.due.note && <p className="sub">기한 근거 · {item.due.note}</p>}{!item.evidence.length && <Badge tone="warn">출처 누락</Badge>}<div className="row"><button className="btn sm" onClick={onEdit}>근거·할 일 확인</button></div></article>;
}

export function CalendarScreen() {
  const c = useCtx(), d = c.detail!, data = getContinuity(d), today = koreaToday();
  const [view, setView] = useState<'list' | 'month' | 'year'>('list'), [month, setMonth] = useState(today.slice(0, 7)), [day, setDay] = useState(today), [range, setRange] = useState('30'), [review, setReview] = useState('all');
  const [editing, setEditing] = useState<ScheduleItem | 'new' | null>(null), [history, setHistory] = useState(false);
  const items = data.schedules.filter(item => review === 'all' || (review === 'reviewed' ? item.reviewStatus === 'reviewed' : item.reviewStatus !== 'reviewed'));
  const exact = exactItems(items), undated = items.filter(item => !exactDay(item.due));
  const list = exact.filter(item => range === 'all' || exactDay(item.due)! >= today && exactDay(item.due)! <= addDays(today, Number(range) - 1));
  const monthNumber = Number(month.slice(5)), year = Number(month.slice(0, 4)), first = new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay(), last = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const move = (delta: number) => { const date = new Date(Date.UTC(year, monthNumber - 1 + delta, 1)); const value = date.toISOString().slice(0, 7); setMonth(value); setDay(value + '-01'); };
  return <>
    <Header title="업무 달력" description="기한·담당·근거와 해야 할 일을 같은 일정 데이터로 확인합니다. 날짜 미정은 임의 날짜에 넣지 않습니다."><button className="btn" onClick={() => setHistory(true)}><History size={16} />일정 변경 기록</button><button className="btn pri" onClick={() => setEditing('new')}><Plus size={16} />일정 추가</button></Header>
    <div className="continuity-toolbar"><div className="continuity-tabs" role="tablist" aria-label="일정 보기">{([['list', '목록'], ['month', '월간'], ['year', '연간']] as const).map(([value, label]) => <button role="tab" key={value} aria-selected={view === value} onClick={() => setView(value)}>{label}</button>)}</div><select aria-label="일정 검토 필터" value={review} onChange={event => setReview(event.target.value)}><option value="all">모든 검토 상태</option><option value="reviewed">검토 완료</option><option value="pending">검토 전·재검토 필요</option></select></div>
    {view === 'list' && <section aria-label="업무 일정 목록"><div className="row continuity-range" aria-label="일정 기간">{[['7', '첫 주 일정'], ['30', '다음 30일'], ['all', '전체 일정']].map(([value, label]) => <button className="btn sm" key={value} aria-pressed={range === value} onClick={() => setRange(value)}>{label}</button>)}<small className="sub">기준일 {today} · 한국 시각</small></div>{list.length ? <div className="continuity-schedule-list">{list.map(item => <ScheduleCard key={item.id} item={item} onEdit={() => setEditing(item)} />)}</div> : <div className="empty">선택한 기간의 정확한 날짜 일정이 없습니다. 날짜 미정 항목도 아래에서 확인하세요.</div>}</section>}
    {view === 'month' && <section aria-label="월간 업무 달력"><div className="continuity-month-toolbar"><button className="btn sm" aria-label="이전 달" onClick={() => move(-1)}><ChevronLeft size={18} /></button><label><span className="sr-only">표시할 월</span><input type="month" aria-label="표시할 월" value={month} onChange={event => { if (event.target.value) { setMonth(event.target.value); setDay(event.target.value + '-01'); } }} /></label><button className="btn sm" aria-label="다음 달" onClick={() => move(1)}><ChevronRight size={18} /></button></div><div className="continuity-calendar-layout"><div className="continuity-calendar"><div className="continuity-calendar-grid">{['일', '월', '화', '수', '목', '금', '토'].map(name => <div className="continuity-weekday" key={name}>{name}</div>)}{Array.from({ length: Math.ceil((first + last) / 7) * 7 }, (_, index) => { const number = index - first + 1; if (number < 1 || number > last) return <span className="continuity-day empty" key={index} />; const date = month + '-' + String(number).padStart(2, '0'), matching = exact.filter(item => exactDay(item.due) === date); return <button className={'continuity-day ' + (day === date ? 'selected' : '')} key={index} aria-label={`${date} 일정 ${matching.length}건`} aria-pressed={day === date} onClick={() => setDay(date)}><b>{number}</b><span className="continuity-dots">{matching.slice(0, 4).map(item => <span key={item.id} className={item.reviewStatus === 'reviewed' ? 'reviewed' : 'pending'} />)}</span>{matching.length > 0 && <small>{matching[0].title}{matching.length > 1 ? ` 외 ${matching.length - 1}건` : ''}</small>}</button>; })}</div></div><div className="continuity-day-detail"><h2>{day} 할 일</h2>{exact.filter(item => exactDay(item.due) === day).map(item => <ScheduleCard key={item.id} item={item} onEdit={() => setEditing(item)} />)}{!exact.some(item => exactDay(item.due) === day) && <p className="sub">등록된 일정이 없습니다.</p>}</div></div></section>}
    {view === 'year' && <section aria-label="연간 업무 일정"><div className="row"><button className="btn sm" aria-label="이전 연도" onClick={() => setMonth(String(year - 1) + '-01')}><ChevronLeft size={18} /></button><h2>{year}년 업무 분포</h2><button className="btn sm" aria-label="다음 연도" onClick={() => setMonth(String(year + 1) + '-01')}><ChevronRight size={18} /></button></div><div className="continuity-year">{Array.from({ length: 12 }, (_, index) => { const value = `${year}-${String(index + 1).padStart(2, '0')}`, matching = items.filter(item => (exactDay(item.due) ?? (item.due.precision === 'month' ? item.due.value : '')).startsWith(value)); return <article className="continuity-year-month" key={value}><h3><button className="link" onClick={() => { setMonth(value); setDay(value + '-01'); setView('month'); }}>{index + 1}월</button></h3>{matching.length ? matching.map(item => <button key={item.id} className="continuity-year-item" onClick={() => setEditing(item)}>{item.title}<small>{item.due.precision === 'month' ? '날짜 미정' : dueLabel(item.due)}</small></button>) : <p className="sub">일정 미등록</p>}</article>; })}</div></section>}
    <section className="continuity-undated" aria-label="날짜 미정·기준일 필요 일정"><h2>날짜 미정·기준일 필요</h2><p className="sub">월 단위·반복·상대 기한·충돌은 정확한 날짜와 별도로 보존합니다.</p>{undated.length ? <div className="continuity-schedule-list">{undated.map(item => <ScheduleCard item={item} key={item.id} onEdit={() => setEditing(item)} />)}</div> : <p className="sub">날짜 미정 일정이 없습니다.</p>}</section>
    {editing && <ScheduleEditor key={editing === 'new' ? 'new' : editing.id} item={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}{history && <HistoryDialog records={data.reviews.filter(record => record.target === 'schedule')} onClose={() => setHistory(false)} />}
  </>;
}

function MilestoneEditor({ item, initialTitle, onClose }: { item?: Milestone; initialTitle?: string; onClose: () => void }) {
  const c = useCtx(), data = getContinuity(c.detail!);
  const [value, setValue] = useState<MilestoneInput>({ ...(item ?? { title: initialTitle ?? '', assignee: '', target: { ...EMPTY_DUE }, output: '', completionCriteria: '', dependsOn: [], status: 'pending' }), actor: '', reason: '' });
  const { busy, error, run } = useRun({ ignoreAfterUnmount: true }); const set = <K extends keyof MilestoneInput>(key: K, v: MilestoneInput[K]) => setValue(prior => ({ ...prior, [key]: v }));
  return <Modal title={item ? '마일스톤 수정·확인' : '마일스톤 추가'} onClose={onClose}><form className="form" onSubmit={event => { event.preventDefault(); void run('save', async () => { const result = await c.api.saveMilestone(c.detail!.work.id, value); c.setDetail(result); onClose(); }); }}>
    <Field id="milestone-title" label="단계 이름"><input id="milestone-title" value={value.title} required onChange={event => set('title', event.target.value)} /></Field><Field id="milestone-assignee" label="단계 담당자"><input id="milestone-assignee" value={value.assignee} onChange={event => set('assignee', event.target.value)} required={value.status === 'done'} /></Field><DueEditor prefix="milestone" value={value.target} onChange={next => set('target', next)} />
    <Field id="milestone-output" label="산출물·확인 기록"><textarea id="milestone-output" rows={3} value={value.output} onChange={event => set('output', event.target.value)} required={value.status === 'done'} /></Field><Field id="milestone-criteria" label="완료 조건"><textarea id="milestone-criteria" rows={3} value={value.completionCriteria} onChange={event => set('completionCriteria', event.target.value)} required={value.status === 'done'} /></Field>
    <fieldset className="continuity-evidence-picker"><legend>선행 단계</legend>{data.milestones.filter(stage => stage.id !== item?.id).map(stage => <label className="row" key={stage.id}><input type="checkbox" checked={value.dependsOn.includes(stage.id)} onChange={event => set('dependsOn', event.target.checked ? [...value.dependsOn, stage.id] : value.dependsOn.filter(id => id !== stage.id))} />{stage.title}</label>)}</fieldset>
    <Field id="milestone-status" label="단계 상태"><select id="milestone-status" value={value.status} onChange={event => set('status', event.target.value as MilestoneInput['status'])}><option value="pending">진행 전·진행 중</option><option value="blocked">진행 막힘</option><option value="done">사람이 확인한 완료</option></select></Field>{value.status === 'done' && <Field id="milestone-confirmedBy" label="완료 확인자"><input id="milestone-confirmedBy" value={value.confirmedBy ?? ''} required onChange={event => set('confirmedBy', event.target.value)} /></Field>}
    <Note tone="info">목표일이 지나도 자동 완료되지 않습니다. 실제 산출물과 완료 조건을 확인한 사람이 기록해야 합니다.</Note><ReviewFields actor={value.actor} reason={value.reason} onActor={next => set('actor', next)} onReason={next => set('reason', next)} />{error && <Note tone="fail">{error}</Note>}<div className="row"><button type="submit" className="btn pri" disabled={busy !== null}><Busy on={busy !== null}>단계 저장</Busy></button><button className="btn" type="button" onClick={onClose}>취소</button></div>
  </form></Modal>;
}

export function MilestonesScreen() {
  const c = useCtx(), data = getContinuity(c.detail!); const [editing, setEditing] = useState<Milestone | string | null>(null), [history, setHistory] = useState(false);
  return <><Header title="마일스톤" description="업무가 어디까지 끝났는지 산출물·완료 조건·확인 기록으로 판단합니다."><button className="btn" onClick={() => setHistory(true)}><History size={16} />단계 변경 기록</button><button className="btn pri" onClick={() => setEditing('')}><Plus size={16} />단계 추가</button></Header><Note tone="info">일정은 ‘언제’, 마일스톤은 ‘어디까지’입니다. 인수 확인은 내보내기나 전달 완료와 별도로 기록합니다.</Note>
    {data.milestones.length ? <ol className="continuity-stages">{data.milestones.map((stage, index) => { const predecessors = stage.dependsOn.map(id => data.milestones.find(item => item.id === id)).filter((item): item is Milestone => !!item), blocked = predecessors.filter(item => item.status !== 'done'); return <li className={'continuity-stage ' + stage.status} key={stage.id} id={'stage-' + stage.id}><div className="continuity-stage-number">{stage.status === 'done' ? <Check size={22} /> : String(index + 1).padStart(2, '0')}</div><div className="grow"><div className="row"><h2>{stage.title}</h2><Badge tone={stage.status === 'done' ? 'ok' : stage.status === 'blocked' ? 'warn' : 'info'}>{stage.status === 'done' ? '완료 확인됨' : stage.status === 'blocked' ? '진행 막힘' : '진행 전·진행 중'}</Badge></div><p>담당 · {stage.assignee || '확인 필요'} / 목표 · {dueLabel(stage.target)}</p><div className="grid2"><div><h3>산출물</h3><p>{stage.output || '아직 등록되지 않았습니다.'}</p></div><div><h3>완료 조건</h3><p>{stage.completionCriteria || '완료 조건을 입력하세요.'}</p></div></div>{stage.confirmedBy && <small className="sub">확인 · {stage.confirmedBy} · {timeLabel(stage.confirmedAt ?? '')}</small>}{blocked.length > 0 && <Note tone="warn">진행 주의 · 선행 단계가 완료되지 않았습니다.{blocked.map(previous => <button key={previous.id} className="btn sm" onClick={() => document.getElementById('stage-' + previous.id)?.scrollIntoView({ block: 'center', behavior: 'smooth' })}>{previous.title} 확인</button>)}</Note>}</div><button className="btn sm" onClick={() => setEditing(stage)}>완료 조건·상태 수정</button></li>; })}</ol> : <section className="card form"><h2>이 업무에 맞는 단계를 정해 주세요</h2><p>다음은 시작하기 위한 제안이며, 추가하기 전에는 업무 데이터로 저장되지 않습니다.</p><div className="continuity-stage-suggestions">{['자료 취합', '검토본 작성', '승인 확인', '후임 인수 확인'].map((title, index) => <button className="btn" key={title} onClick={() => setEditing(title)}><Flag size={18} /><span>{index + 1}. {title}</span><Plus size={16} /></button>)}</div></section>}
    {editing !== null && <MilestoneEditor key={typeof editing === 'string' ? editing : editing.id} item={typeof editing === 'string' ? undefined : editing} initialTitle={typeof editing === 'string' ? editing : undefined} onClose={() => setEditing(null)} />}{history && <HistoryDialog records={data.reviews.filter(record => record.target === 'milestone')} onClose={() => setHistory(false)} />}</>;
}

export function ReceiverScreen() {
  const c = useCtx(), d = c.detail!, data = getContinuity(d), today = koreaToday(), issues = data.items.filter(item => item.kind === 'issue' && item.resolution === 'open');
  const [actor, setActor] = useState(''), [notes, setNotes] = useState(''), [read, setRead] = useState(false), [access, setAccess] = useState<ReceiptInput['accessStatus']>('pending'), [ack, setAck] = useState<string[]>([]), [message, setMessage] = useState('');
  const { busy, error, run } = useRun({ ignoreAfterUnmount: true });
  const tasks = exactItems(data.schedules).filter(item => exactDay(item.due)! >= today && exactDay(item.due)! <= addDays(today, 6));
  async function record(kind: 'received' | 'delivered') { const result = await run(kind, () => c.api.saveReceipt(d.work.id, { kind, actor, notes, readDocuments: read, accessStatus: access, acknowledgedIssueIds: ack.filter(id => issues.some(item => item.id === id)) })); if (result) { c.setDetail(result); setMessage(kind === 'received' ? '인수 확인을 기록했습니다. 미결사항은 해결 상태로 바뀌지 않습니다.' : '전달 기록을 저장했습니다. 인수 확인은 별도입니다.'); } }
  const receipt = (kind: 'exported' | 'delivered' | 'received') => [...data.receipts].reverse().find(item => item.kind === kind);
  return <><Header title="이어받은 업무" description="첫 주 일정과 남은 질문을 확인하고, 자료 열람·권한 상태·미결 인지를 따로 기록합니다."><button className="btn" onClick={() => c.go('handover')}>인수인계서 읽기<ArrowRight size={16} /></button></Header>
    <div className="continuity-receipt-states">{([['exported', '내보냄'], ['delivered', '전달함'], ['received', '인수 확인']] as const).map(([kind, label]) => <div className={receipt(kind) ? 'recorded' : ''} key={kind}><span>{receipt(kind) ? <Check size={18} /> : <span className="continuity-state-circle" />}{label}</span><small>{receipt(kind) ? `${receipt(kind)!.actor} · ${timeLabel(receipt(kind)!.at)}` : '아직 기록되지 않았습니다.'}</small></div>)}</div>
    <div className="grid2"><section className="card form"><h2><CalendarDays size={18} /> 첫 주에 할 일</h2>{tasks.length ? tasks.map(item => <div className="continuity-first-task" key={item.id}><b>{item.title}</b><small>{dueLabel(item.due)} · {item.assignee || '담당 확인 필요'}</small><p>{item.task}</p></div>) : <p>앞으로 일주일의 정확한 날짜 일정이 없습니다. 날짜 미정 현안도 아래에서 확인하세요.</p>}<button className="btn" onClick={() => c.go('calendar')}>일정·미정 기한 확인</button></section><section className="card form"><h2>오늘 읽을 자료·확인할 권한</h2>{data.items.filter(item => item.kind === 'first-task' || item.kind === 'role').map(item => <div key={item.id}><b>{item.title}</b><p>{item.content}</p>{item.evidence.map((source, index) => <SourceLink key={index} source={source} />)}</div>)}{!data.items.some(item => item.kind === 'first-task' || item.kind === 'role') && <p>첫 업무와 역할·권한 신청 경로를 인수인계 항목에 등록하세요. 비밀번호·인증서 자체는 인계 묶음에 넣지 않습니다.</p>}<button className="btn" onClick={() => c.go('docs')}>업무 자료 읽기</button></section></div>
    <section className="card form" aria-label="미결사항 인지"><h2>미결사항을 함께 이어받습니다</h2>{issues.length ? issues.map(item => <label className="continuity-issue-check" key={item.id}><input type="checkbox" checked={ack.includes(item.id)} onChange={event => setAck(prior => event.target.checked ? [...prior, item.id] : prior.filter(id => id !== item.id))} /><span><b>{item.title}</b><span>{item.content}</span><small>담당 · {item.assignee || '확인 필요'} / 다음 확인 · {dueLabel(item.nextCheck)}</small></span></label>) : <p>등록된 미결 현안이 없습니다. 인수자가 실제 업무와 미확인 질문을 확인하세요.</p>}</section>
    <section className="card form" aria-label="인수 확인 기록"><h2>읽은 것과 수행한 것은 다릅니다</h2><div className="grid2"><Field id="receipt-actor" label="전달·인수 기록자"><input id="receipt-actor" value={actor} onChange={event => setActor(event.target.value)} /></Field><Field id="receipt-access" label="필요 권한 상태"><select id="receipt-access" value={access} onChange={event => setAccess(event.target.value as ReceiptInput['accessStatus'])}><option value="pending">아직 확인하지 않음</option><option value="requested">권한 신청 중</option><option value="verified">직접 접속 확인함</option></select></Field></div><label className="row"><input type="checkbox" checked={read} onChange={event => setRead(event.target.checked)} />인수인계서와 필요한 원본 자료를 직접 열어 읽었습니다</label><Field id="receipt-note" label="인계·인수 메모"><textarea id="receipt-note" rows={3} value={notes} onChange={event => setNotes(event.target.value)} placeholder="남은 권한 신청, 확인할 사람, 다음 확인 행동을 남기세요." /></Field><Note tone="info">내보내기는 전달·인수 확인의 증거가 아닙니다. 미결 인지는 해결을 뜻하지 않으며 실제 업무 수행은 일정·마일스톤에서 확인합니다.</Note>{error && <Note tone="fail">{error}</Note>}{message && <Note tone="ok">{message}</Note>}<div className="row"><button className="btn" disabled={!actor.trim() || busy !== null} onClick={() => void record('delivered')}>전달 기록 남기기</button><button className="btn pri" disabled={!actor.trim() || !read || issues.some(item => !ack.includes(item.id)) || busy !== null} onClick={() => void record('received')}><Busy on={busy === 'received'}>인수 확인 기록</Busy></button></div></section>
  </>;
}
