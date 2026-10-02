import { useEffect, useState } from 'react';
import type { Citation, Operation, WorkDetail, WorkInput, WorkStep } from '../shared/contracts';
import { useCtx } from './ctx';
import { Busy, Field, Modal, Note, useRun } from './ui';

/** 실행 중인 작업만 폴링하며 화면 전환 후에는 결과를 반영하지 않습니다. */
export function OperationStatus({ workId, active, onCancel }: { workId?: string; active: boolean; onCancel?: () => void }) {
  const { api } = useCtx();
  const [op, setOp] = useState<Operation | null>(null);
  const { busy, error, run } = useRun();
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { const next = await api.getOperation(workId); if (alive) setOp(next); } catch { /* 실제 실행 요청에서 오류를 표시합니다. */ }
      if (alive) timer = setTimeout(() => { void poll(); }, 300);
    };
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [api, workId, active]);
  if (!active) return null;
  return <div className="card stack" aria-label="작업 진행 상태" aria-live="polite">
    <div className="row"><Busy on>{op?.message || '작업을 준비하고 있습니다.'}</Busy></div>
    {op?.file && <small className="sub" style={{ overflowWrap: 'anywhere' }}>{op.file}</small>}
    {op && <span>{op.completed.toLocaleString()}{op.total !== undefined ? ` / ${op.total.toLocaleString()}` : ''} 처리</span>}
    <progress aria-label="작업 진행률" max={op?.total || undefined} value={op?.total ? op.completed : undefined} style={{ width: '100%' }} />
    <div><button className="btn sm" disabled={busy !== null} onClick={() => run('cancel', async () => { onCancel?.(); await api.cancelOperation(workId); })}>작업 취소</button></div>
    {error && <Note tone="fail">{error}</Note>}
  </div>;
}

export function PendingPackages({ selected, onSelect, disabled = false }: { selected: string; onSelect: (id: string) => void; disabled?: boolean }) {
  const c = useCtx();
  const { error, run } = useRun();
  if (!c.pendingPackages.length) return null;
  return <section className="stack" aria-label="열기 요청된 업무 파일">
    <Note tone="info">탐색기에서 연 파일입니다. 암호가 틀려도 목록에 남으며 다시 시도할 수 있습니다.</Note>
    <Field id="pending-package" label="가져올 업무 파일"><select id="pending-package" value={selected} disabled={disabled} onChange={e => onSelect(e.target.value)}><option value="">다른 파일 직접 선택</option>{c.pendingPackages.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
    {selected && <div><button className="btn sm" disabled={disabled} onClick={() => run('dismiss', async () => { await c.api.dismissPackage(selected); onSelect(''); await c.reload(); })}>열기 요청 닫기</button></div>}
    {error && <Note tone="fail">{error}</Note>}
  </section>;
}

export function IndexStatus({ detail }: { detail: WorkDetail }) {
  const state = detail.indexStatus;
  return <Note tone={state?.state === 'failed' ? 'warn' : state?.state === 'ready' || detail.embedding ? 'ok' : 'info'}>
    {state?.message || (detail.embedding ? `의미검색 준비됨 · ${detail.embedding.provider === 'local' ? '로컬' : '사내'} 모델 ${detail.embedding.model}` : '검색 자료가 아직 준비되지 않았습니다. 문서 검토 완료 후 검색 데이터를 자동으로 만듭니다.')}
  </Note>;
}

export function SourceLink({ source }: { source: Citation }) {
  const c = useCtx();
  const type = source.sourceType ?? (source.documentId.startsWith('confirmation-') ? 'confirmation' : source.documentId.startsWith('scenario-') ? 'scenario' : 'document');
  const id = source.sourceId ?? source.documentId.replace(/^(confirmation|scenario)-/, '');
  const exists = type === 'document' ? c.detail?.documents.some(x => x.id === id) : type === 'confirmation' ? c.detail?.confirmations.some(x => x.id === id) : c.detail?.scenarios.some(x => x.id === id);
  return <button className="btn ghost" disabled={!exists} onClick={() => {
    if (type === 'confirmation') { c.setFocusConfirm(id); c.go('confirm'); }
    else if (type === 'scenario') { c.setManualFilter(''); c.setFocusScenario(id); c.go('manual'); }
    else { c.setFocusDoc(id); c.go('docs'); }
  }}>{!exists ? '원본 항목이 삭제됨' : type === 'confirmation' ? '확인 답변에서 보기' : type === 'scenario' ? '매뉴얼에서 보기' : '문서함에서 보기'}</button>;
}

export function WorkEditor({ detail: d, onClose }: { detail: WorkDetail; onClose: () => void }) {
  const c = useCtx();
  const [input, setInput] = useState<WorkInput>({ ...d.work });
  const [steps, setSteps] = useState<WorkStep[]>(d.steps.map(s => ({ ...s })));
  const { busy, error, run } = useRun();
  const field = (name: keyof WorkInput, value: string) => setInput(prior => ({ ...prior, [name]: value }));
  const step = (i: number, name: keyof WorkStep, value: string) => setSteps(prior => prior.map((s, n) => n === i ? { ...s, [name]: value } : s));
  const move = (i: number, delta: number) => setSteps(prior => { const next = [...prior]; [next[i], next[i + delta]] = [next[i + delta], next[i]]; return next; });
  return <Modal title="업무 정보·수행 순서 편집" onClose={onClose}>
    <form className="form" onSubmit={async e => { e.preventDefault(); const result = await run('save', () => c.api.updateWork(d.work.id, { ...input, title: input.title.trim(), steps })); if (result) { c.setDetail(result); onClose(); } }}>
      {([['title','업무 이름'],['purpose','업무 목적'],['owner','담당자'],['cycle','주기'],['inputs','입력 자료'],['outputs','산출물'],['systems','사용 시스템']] as const).map(([key, label]) => <Field key={key} id={`work-${key}`} label={label}><input id={`work-${key}`} value={input[key] ?? ''} onChange={e => field(key, e.target.value)} /></Field>)}
      <h3>수행 순서</h3>
      {steps.map((s, i) => <section className="card form" key={i} aria-label={`${i + 1}단계 편집`}>
        <div className="row"><b>{i + 1}단계</b><button className="btn sm" type="button" disabled={i === 0} onClick={() => move(i, -1)}>위로</button><button className="btn sm" type="button" disabled={i === steps.length - 1} onClick={() => move(i, 1)}>아래로</button><button className="btn sm" type="button" onClick={() => setSteps(prior => prior.filter((_, n) => n !== i))}>단계 삭제</button></div>
        {([['title','단계 이름'],['description','설명'],['inputs','단계 입력'],['outputs','단계 산출물'],['system','사용 시스템']] as const).map(([key,label]) => <Field key={key} id={`step-${i}-${key}`} label={label}><input id={`step-${i}-${key}`} value={s[key] ?? ''} onChange={e => step(i, key, e.target.value)} /></Field>)}
      </section>)}
      <div><button className="btn" type="button" onClick={() => setSteps(prior => [...prior, { title: '', description: '' }])}>단계 추가</button></div>
      {error && <Note tone="fail">{error}</Note>}
      <div className="row"><button className="btn pri" type="submit" disabled={busy !== null || !input.title.trim() || steps.some(s => !s.title.trim())}><Busy on={busy === 'save'}>업무 정보 저장</Busy></button><button className="btn" type="button" onClick={onClose}>취소</button></div>
    </form>
  </Modal>;
}
