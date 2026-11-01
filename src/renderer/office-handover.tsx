import { useEffect, useState, type FormEvent } from 'react';
import { FileText, History, Save } from 'lucide-react';
import type { Citation, WorkDetail } from '../shared/contracts';
import { getContinuity } from '../shared/continuity';
import { getOfficeHandover, OFFICE_CHAPTERS, OFFICE_SECTION_LABEL, officeQuestions, type OfficeFormValues, type OfficeSection } from '../shared/office-handover';
import { useCtx } from './ctx';
import { ExportDocuments } from './export-documents';
import { Badge, Busy, Field, Note, useRun } from './ui';
import './office-handover.css';

const intentKey = (id: string) => 'workpack-office-document-' + id;
/** One-shot navigation intent, scoped to this work; carries no document content. */
export function requestOfficeDocument(id: string) { try { sessionStorage.setItem(intentKey(id), 'open'); } catch { /* Direct HWPX tab remains available. */ } }
export function consumeOfficeDocument(id: string) { try { const open = sessionStorage.getItem(intentKey(id)) === 'open'; sessionStorage.removeItem(intentKey(id)); return open; } catch { return false; } }
function valuesOf(detail: WorkDetail): OfficeFormValues {
  const o = getOfficeHandover(detail);
  return { organization: o.organization, department: o.department, handoverDate: o.handoverDate, sender: o.sender, receiver: o.receiver, scopePeriod: o.scopePeriod, progressSummary: o.progressSummary, progressAsOf: o.progressAsOf, progressEvidence: o.progressEvidence, notApplicable: o.notApplicable };
}
function evidenceChoices(detail: WorkDetail): Citation[] {
  return [
    ...detail.documents.filter(doc => doc.status === 'ready' && !doc.secretReviewRequired && doc.category === 'record').map(doc => ({ id: doc.id, documentId: doc.id, sourceType: 'document' as const, sourceId: doc.id, name: doc.name, location: '검토한 수행 기록', text: doc.markdown.slice(0, 1200) })),
    ...detail.confirmations.filter(item => item.status === 'reviewed').map(item => ({ id: item.id, documentId: 'confirmation-' + item.id, sourceType: 'confirmation' as const, sourceId: item.id, name: item.question, location: '담당자 확인 · ' + item.assignee, text: item.answer.slice(0, 1200) })),
  ];
}

export function OfficeHandoverPanel() {
  const c = useCtx(), detail = c.detail!, saved = getOfficeHandover(detail);
  const [value, setValue] = useState<OfficeFormValues>(() => valuesOf(detail));
  const [actor, setActor] = useState(''), [reason, setReason] = useState(''), [reviewStatus, setReviewStatus] = useState<'draft' | 'reviewed'>(() => saved.review.status === 'reviewed' ? 'reviewed' : 'draft'), [message, setMessage] = useState('');
  const { busy, error, run } = useRun({ ignoreAfterUnmount: true });
  const dirty = JSON.stringify(value) !== JSON.stringify(valuesOf(detail));
  useEffect(() => { if (!dirty) { setValue(valuesOf(detail)); setReviewStatus(saved.review.status === 'reviewed' ? 'reviewed' : 'draft'); } }, [saved.revision, saved.review.status]);
  const set = <K extends keyof OfficeFormValues>(key: K, next: OfficeFormValues[K]) => { setValue(previous => ({ ...previous, [key]: next })); setReviewStatus('draft'); setMessage(''); };
  const live = { ...detail, officeHandover: { ...saved, ...value } };
  const questions = officeQuestions(live).filter(question => !value.notApplicable.issues || !question.startsWith('현안·미결사항'));
  const continuity = getContinuity(detail), pending = [...continuity.items, ...continuity.schedules].filter(item => item.reviewStatus !== 'reviewed').length;
  const candidates = [...new Map([...value.progressEvidence, ...evidenceChoices(detail)].map(source => [source.documentId, source])).values()];
  async function save(event: FormEvent) {
    event.preventDefault(); setMessage('');
    const result = await run('save', () => c.api.saveOfficeHandover(detail.work.id, { ...value, actor, reason, reviewStatus }));
    if (!result) return;
    c.setDetail(result); setValue(valuesOf(result)); setActor(''); setReason(''); setMessage(reviewStatus === 'reviewed' ? '사무인수인계서의 저장한 문서 본문까지 직접 검토한 것으로 기록했습니다. 본문·출처와 HWPX를 이어서 확인하세요.' : '기본정보와 현재 추진 현황을 초안으로 저장했습니다.');
  }
  return <section className="office-workspace stack" aria-label="사무인수인계서 만들기">
    <div className="office-intro"><div><span className="office-kicker"><FileText size={17} /> 기본 결과물 · 한글에서 편집 가능한 HWPX</span><h2>사무인수인계서 만들기</h2><p>기본정보와 현재 업무 상황을 보완한 뒤, 검토한 내용과 근거를 한 부의 문서로 저장합니다.</p></div><Badge tone={saved.review.status === 'reviewed' ? 'ok' : 'warn'}>{saved.review.status === 'reviewed' ? '문서 전체 검토 완료' : saved.review.status === 'needs-review' ? '자료 변경 · 재검토 필요' : '검토 전 초안'}</Badge></div>
    <Note tone="info">8개 장으로 구성한 범용 사무인수인계서 양식입니다. 특정 기관의 지정 서식으로 확인된 양식은 아닙니다. 기관 지정 서식이 있으면 항목과 표 구조를 별도로 대조하세요. 서명·날인·결재 완료를 자동 생성하지 않습니다.</Note>
    <ol className="office-chapters" aria-label="기본 문서 8개 장">{OFFICE_CHAPTERS.map((title, index) => <li key={title}><b>{index + 1}</b>{title}</li>)}</ol>
    <div className="office-form-layout" id="office-basic-fields"><form className="card form" onSubmit={event => void save(event)} aria-label="인계 기본정보·현황 보완">
      <h3>1. 인계 기본정보</h3><p className="sub">빈 칸은 ‘확인 필요’로 출력됩니다. 업무 담당자 이름이나 오늘 날짜로 대신 채우지 않습니다.</p>
      <div className="grid2">{([['organization', '기관명'], ['department', '부서명'], ['sender', '인계자'], ['receiver', '인수자']] as const).map(([key, label]) => <Field key={key} id={'office-' + key} label={label}><input id={'office-' + key} value={value[key]} onChange={event => set(key, event.target.value)} placeholder="확인한 내용을 입력하세요" /></Field>)}</div>
      <Field id="office-handover-date" label="실제 인계 기준일" hint="문서 작성일과 별개입니다. 실제 인계일을 확인한 경우에만 입력하세요."><input id="office-handover-date" type="date" value={value.handoverDate} onChange={event => set('handoverDate', event.target.value)} /></Field>
      <Field id="office-scope" label="이번 인계의 적용 기간 (선택)"><input id="office-scope" value={value.scopePeriod} onChange={event => set('scopePeriod', event.target.value)} placeholder="예: 2026년 사업 (2025년 자료는 비교용)" /></Field>
      <h3>4. 추진 현황</h3><Note tone="warn">사업 지침은 처리 방법의 근거이며 현재 실적·진행률을 뜻하지 않습니다. 잠정·미회신 표기를 유지하고 확인한 기준일과 기록을 연결하세요.</Note>
      <Field id="office-progress" label="현재 추진 현황·실적"><textarea id="office-progress" rows={5} value={value.progressSummary} disabled={value.notApplicable.progress !== undefined} onChange={event => set('progressSummary', event.target.value)} placeholder="완료·진행 중·미착수, 잠정 수치, 미회신 상태 등 현재 확인한 상황" /></Field>
      <Field id="office-progress-date" label="현황 기준일" hint="비워 두면 기준일 확인 필요로 남습니다."><input id="office-progress-date" type="date" value={value.progressAsOf} disabled={value.notApplicable.progress !== undefined} onChange={event => set('progressAsOf', event.target.value)} /></Field>
      <fieldset className="office-evidence" disabled={value.notApplicable.progress !== undefined}><legend>현황을 확인한 자료·담당자 답변</legend>{candidates.length ? candidates.map(source => <label key={source.documentId}><input type="checkbox" checked={value.progressEvidence.some(existing => existing.documentId === source.documentId)} onChange={event => set('progressEvidence', event.target.checked ? [...value.progressEvidence, source] : value.progressEvidence.filter(existing => existing.documentId !== source.documentId))} /><span>{source.name}<small>{source.location}</small></span></label>) : <p className="sub">검토 완료된 근거 자료가 없습니다. 확인하지 않은 실적을 채우지 마세요.</p>}</fieldset>
      <details className="office-not-applicable"><summary>이 업무에 해당 없는 항목과 사유 기록</summary><p className="sub">자료가 없거나 모르는 경우에는 선택하지 않습니다. 해당 없음을 직접 확인한 경우에만 사유를 남기세요.</p>{(Object.entries(OFFICE_SECTION_LABEL) as [OfficeSection, string][]).map(([section, label]) => <div key={section}><label className="row"><input type="checkbox" checked={value.notApplicable[section] !== undefined} onChange={event => { const next = { ...value.notApplicable }; if (event.target.checked) next[section] = ''; else delete next[section]; set('notApplicable', next); }} />{label} · 해당 없음</label>{value.notApplicable[section] !== undefined && <Field id={'office-na-' + section} label={label + ' 해당 없음 사유'}><input id={'office-na-' + section} required value={value.notApplicable[section]} onChange={event => set('notApplicable', { ...value.notApplicable, [section]: event.target.value })} /></Field>}</div>)}</details>
      <div className="grid2"><Field id="office-actor" label="문서 기록자·검토자"><input id="office-actor" required value={actor} onChange={event => setActor(event.target.value)} /></Field><Field id="office-reason" label="문서 변경·확인 사유"><input id="office-reason" required value={reason} onChange={event => setReason(event.target.value)} /></Field></div>
      <Field id="office-review" label="문서 전체 검토" hint="기본정보를 초안으로 저장 → 최신 문서 초안 생성·본문 저장 → 미리보기와 원문 대조 후, 문서 전체 검토 완료를 기록합니다."><select id="office-review" value={reviewStatus} onChange={event => setReviewStatus(event.target.value as 'draft' | 'reviewed')}><option value="draft">검토 전 초안으로 저장</option><option value="reviewed">저장한 문서 본문까지 직접 검토 완료</option></select></Field>
      {pending > 0 && <Note tone="warn">인계 항목·일정 {pending}건의 검토가 남아 있습니다. 문서 내용 검토 완료는 해당 항목의 검토를 마친 후 기록할 수 있습니다. 미결 현안은 해결하지 않아도 그대로 인계합니다.</Note>}
      {error && <Note tone="fail">{error}</Note>}{message && <Note tone="ok">{message}</Note>}<div><button type="submit" className="btn pri" disabled={busy !== null}><Busy on={busy !== null}><Save size={16} /></Busy>기본정보·현황 저장</button></div>
    </form><aside className="office-questions card form" aria-label="사무인수인계서 확인 질문"><h3>문서에 남길 확인 필요 사항</h3>{questions.length ? <ul>{questions.map(question => <li key={question}>{question}</li>)}</ul> : <p>기본정보와 현황의 확인 질문을 보완했습니다. 연결된 원문·일정 검토도 확인하세요.</p>}<p>실제 인계 기준일 · <b>{value.handoverDate || '확인 필요'}</b></p><p>현황 기준일 · <b>{value.progressAsOf || '확인 필요'}</b></p><p className="sub">문서 작성일은 초안을 만든 시점으로 별도 기록합니다. 문서 내용 검토·현안 해결·업무 수행·후임 인수 확인은 각각 기록합니다.</p>{dirty && <Note tone="warn">보완 중인 입력이 있습니다. 문서 초안을 만들기 전에 기본정보·현황을 저장하세요.</Note>}
      {saved.history.length > 0 && <details><summary><History size={15} /> 기본정보·현황 변경 기록 ({saved.history.length}건)</summary><div className="office-audit">{[...saved.history].reverse().map(entry => <article key={entry.id}><b>{entry.actor}</b><small>{new Date(entry.at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}</small><p>{entry.reason}</p></article>)}</div></details>}
    </aside></div>
    <div id="office-document-workspace" className="stack"><div className="office-document-heading"><h3>사무인수인계서 본문·HWPX 저장</h3><button className="btn" onClick={() => document.getElementById('office-basic-fields')?.scrollIntoView({ block: 'start' })}>기본정보·현황 보완으로 이동</button></div><ExportDocuments reportOnly disabled={dirty || busy !== null} /></div>
    <div className="office-secondary"><p>원본 자료·일정·검토 이력까지 함께 넘길 때는 업무 묶음을 추가로 저장할 수 있습니다.</p><button className="btn" onClick={() => c.go('transfer')}>업무 묶음·자료 ZIP 추가 저장</button></div>
  </section>;
}
