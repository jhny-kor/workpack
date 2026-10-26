import { useEffect, useRef, useState } from 'react';
import { getHandoverChecklist, handoverProgress, HANDOVER_ROLE_LABELS, type HandoverItem, type HandoverItemInput, type HandoverRole } from '../shared/handover';
import { useCtx } from './ctx';
import { Badge, Busy, Field, Modal, Note, useRun } from './ui';
import { fmtDateTime } from './util';

const newItem = (): HandoverItemInput => ({ title: '', role: 'receiver', assignee: '', note: '', done: false });
const editItem = (item: HandoverItem): HandoverItemInput => ({ id: item.id, title: item.title, role: item.role, assignee: item.assignee, note: item.note, done: item.done, ...(item.checkedBy ? { checkedBy: item.checkedBy } : {}) });

export function HandoverChecklistPanel() {
  const c = useCtx(), detail = c.detail;
  const [draft, setDraft] = useState<HandoverItemInput | null>(null);
  const [removing, setRemoving] = useState<HandoverItem | null>(null);
  const { busy, error, run, clear } = useRun({ ignoreAfterUnmount: true });
  const currentWork = useRef(detail?.work.id);
  currentWork.current = detail?.work.id;
  useEffect(() => { setDraft(null);setRemoving(null); }, [detail?.work.id]);
  if (!detail) return null;
  const checklist = getHandoverChecklist(detail), progress = handoverProgress(checklist), workId = detail.work.id;
  const edit = (item?: HandoverItem, completing = false) => {
    clear();setDraft(item ? { ...editItem(item), ...(completing ? { done: true } : {}) } : newItem());
  };
  const save = async (input: HandoverItemInput) => {
    const result = await run('save', () => c.api.saveHandoverItem(workId, input));
    if (result && currentWork.current === workId) { c.setDetail(result);setDraft(null); }
  };
  return <section className="card stack" aria-label="인수인계 완료 점검표">
    <div className="row" style={{ justifyContent: 'space-between' }}>
      <h2>인수인계 완료 점검표</h2>
      <Badge tone={progress.total > 0 && progress.completed === progress.total ? 'ok' : 'neu'}>{progress.completed} / {progress.total} 완료</Badge>
    </div>
    <p className="sub">직접 확인한 항목만 완료로 표시하세요. 담당자·확인자·완료 시각과 메모를 업무 파일에 함께 보관합니다.</p>
    {error && !draft && !removing && <Note tone="fail">{error}</Note>}
    {(['sender', 'receiver'] as const).map(role => {
      const items = checklist.items.filter(item => item.role === role);
      return <section key={role} className="stack" aria-label={`${HANDOVER_ROLE_LABELS[role]} 점검`}>
        <h3>{HANDOVER_ROLE_LABELS[role]} 점검 · {items.filter(item => item.done).length} / {items.length}</h3>
        {items.length === 0 && <p className="sub">등록한 점검 항목이 없습니다.</p>}
        <ul className="list">{items.map(item => <li key={item.id} style={{ padding: '10px 0' }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div className="stack" style={{ flex: '1 1 250px', gap: 6 }}>
              <div className="row"><Badge tone={item.done ? 'ok' : 'neu'}>{item.done ? '완료' : '미완료'}</Badge><b>{item.title}</b></div>
              <small className="sub">담당자: {item.assignee || '미지정'}{item.done && <> · 확인자: {item.checkedBy} · {fmtDateTime(item.checkedAt!)}</>}</small>
              {item.note && <p style={{ whiteSpace: 'pre-wrap' }}>{item.note}</p>}
            </div>
            <div className="row">
              <button className="btn sm" disabled={busy !== null} onClick={() => item.done ? void save({ ...editItem(item), done: false, checkedBy: undefined }) : edit(item, true)} aria-label={`${item.title} ${item.done ? '완료 취소' : '완료 확인'}`}>{item.done ? '완료 취소' : '완료 확인'}</button>
              <button className="btn sm" disabled={busy !== null} onClick={() => edit(item)} aria-label={`${item.title} 수정`}>수정</button>
              <button className="btn sm" disabled={busy !== null} onClick={() => { clear();setRemoving(item); }} aria-label={`${item.title} 삭제`}>삭제</button>
            </div>
          </div>
        </li>)}</ul>
      </section>;
    })}
    <div><button className="btn" disabled={busy !== null} onClick={() => edit()}>점검 항목 추가</button></div>
    {draft && <Modal title={draft.id ? '점검 항목 편집' : '점검 항목 추가'} onClose={() => { if (!busy) setDraft(null); }}>
      <div className="form">
        <Field id="handover-title" label="점검 항목"><input id="handover-title" value={draft.title} disabled={busy !== null} onChange={event => setDraft({ ...draft, title: event.target.value })} /></Field>
        <Field id="handover-role" label="점검 역할"><select id="handover-role" value={draft.role} disabled={busy !== null} onChange={event => setDraft({ ...draft, role: event.target.value as HandoverRole })}><option value="sender">인계자</option><option value="receiver">인수자</option></select></Field>
        <Field id="handover-assignee" label="담당자" hint="완료 처리할 때 담당자를 입력해야 합니다."><input id="handover-assignee" value={draft.assignee} disabled={busy !== null} onChange={event => setDraft({ ...draft, assignee: event.target.value })} /></Field>
        <Field id="handover-note" label="확인 내용·메모"><textarea id="handover-note" rows={3} value={draft.note} disabled={busy !== null} onChange={event => setDraft({ ...draft, note: event.target.value })} /></Field>
        <label className="row"><input type="checkbox" checked={draft.done} disabled={busy !== null} onChange={event => setDraft({ ...draft, done: event.target.checked, ...(!event.target.checked ? { checkedBy: undefined } : {}) })} />직접 확인하여 완료로 표시합니다.</label>
        {draft.done && <Field id="handover-checker" label="완료 확인자"><input id="handover-checker" value={draft.checkedBy ?? ''} disabled={busy !== null} onChange={event => setDraft({ ...draft, checkedBy: event.target.value })} /></Field>}
        {error && <Note tone="fail">{error}</Note>}
        <div className="row"><button className="btn" disabled={busy !== null} onClick={() => setDraft(null)}>취소</button><button className="btn pri" disabled={busy !== null || !draft.title.trim() || draft.done && (!draft.assignee.trim() || !draft.checkedBy?.trim())} onClick={() => void save(draft)}><Busy on={busy === 'save'}>점검 항목 저장</Busy></button></div>
      </div>
    </Modal>}
    {removing && <Modal title="점검 항목 삭제" onClose={() => { if (!busy) setRemoving(null); }}>
      <p><b>{removing.title}</b> 항목과 확인 기록을 삭제합니다.</p>
      {error && <Note tone="fail">{error}</Note>}
      <div className="row"><button className="btn" disabled={busy !== null} onClick={() => setRemoving(null)}>취소</button><button className="btn danger" disabled={busy !== null} onClick={async () => {
        const result = await run('delete', () => c.api.deleteHandoverItem(workId, removing.id));
        if (result && currentWork.current === workId) { c.setDetail(result);setRemoving(null); }
      }}><Busy on={busy === 'delete'}>점검 항목 삭제</Busy></button></div>
    </Modal>}
  </section>;
}
