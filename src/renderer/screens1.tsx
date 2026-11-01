import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowRight, ArrowUp, Copy, ExternalLink, Flag, Link2, MessageSquarePlus, MessageSquareText, Package, Pencil, Plus, Send, TriangleAlert } from 'lucide-react';
import type { Answer, Confirmation, Document, QuestionRecord, WorkDetail } from '../shared/contracts';
import { useCtx } from './ctx';
import {DOCUMENT_FORMAT_LABEL} from '../shared/document-formats';
import { aiConfigured } from '../shared/ai-providers';
import { Badge, Busy, DocBadge, Field, MdText, Modal, Note, useRun } from './ui';
import { CONFIRMATION_LABEL, SCENARIO_LABEL, docExt, fmtDate, fmtDateTime, similarConfirmations, summarize } from './util';
import { IndexStatus, OperationStatus, SourceLink, WorkEditor } from './features';
import { DocumentDetails, DocumentFailure } from './document-details';
import {ConversationTrail,QuestionFreshnessNote} from './question-freshness';
import {HandoverChecklistPanel} from './handover-checklist';
import {FolderMonitorPanel} from './folder-monitor';
import {ContinuityHome} from './continuity-home';

function NoWork() {
  return <div className="empty">선택된 업무가 없습니다.</div>;
}

export function confTone(s: Confirmation['status']) {
  return s === 'pending' ? 'warn' : s === 'answered' ? 'info' : 'ok';
}

/** 원본 외부 열기: 평문 임시 파일이 생길 수 있음을 확인한 뒤 실행 */
export function OpenOriginal({ doc, label = '원본 파일 열기' }: { doc: Document; label?: string }) {
  const c = useCtx();
  const [ask, setAsk] = useState(false);
  const { busy, error, run } = useRun();
  return (
    <>
      <button className="btn" onClick={() => setAsk(true)} disabled={busy !== null}><ExternalLink size={16} aria-hidden="true" />{label}</button>
      {ask && (
        <Modal title="원본 파일 열기" onClose={() => setAsk(false)}>
          <Note tone="warn">원본을 외부 프로그램으로 열면 이 PC에 암호화되지 않은 임시 파일이 만들어질 수 있습니다. 공용 PC에서는 사용을 피하고, 작업 후 임시 파일이 남지 않았는지 확인하세요.</Note>
          {error && <Note tone="fail">{error}</Note>}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setAsk(false)}>취소</button>
            <button className="btn pri" disabled={busy !== null} onClick={async () => {
              if (!c.detail) return;
              const ok = await run('open', async () => { await c.api.openDocument(c.detail!.work.id, doc.id); return true; });
              if (ok) setAsk(false);
            }}><Busy on={busy === 'open'}>열기</Busy></button>
          </div>
        </Modal>
      )}
    </>
  );
}

export function Home() {
  const c = useCtx();
  const d = c.detail;
  const { busy, error, run } = useRun();
  const [editing, setEditing] = useState(false);
  const [copying, setCopying] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteTitle, setDeleteTitle] = useState('');
  if (!d) return <NoWork />;
  const s = summarize(d);
  const recent = [...d.documents].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 4);
  const open = d.confirmations.filter((x) => x.status !== 'reviewed').slice(0, 3);
  const addDocs = () => run('add', async () => { c.setDetail(await c.api.addDocuments(d.work.id)); });
  const forStep = (t: string) => d.scenarios.filter((sc) => t && (sc.title.includes(t) || sc.condition.includes(t) || t.includes(sc.title)));
  return (
    <>
      <div className="page-head">
        <div style={{ minWidth: 0, flex: '1 1 320px' }}>
          <div className="eyebrow"><span>업무 홈</span><Badge tone="neu">개정 {d.work.revision}</Badge></div>
          <h1>{d.work.title}</h1>
          <p className="lead">{d.work.purpose || '업무 목적이 입력되지 않았습니다.'}</p>
          <dl className="meta">
            <div><dt>주기</dt><dd>{d.work.cycle || '-'}</dd></div>
            <div><dt>담당자</dt><dd>{d.work.owner || '-'}</dd></div>
            <div><dt>마지막 정리</dt><dd>{fmtDate(d.work.updatedAt)}</dd></div>
          </dl>
        </div>
        <div className="row">
          <button className="btn" onClick={addDocs} disabled={busy !== null}><Busy on={busy === 'add'}><Plus size={17} aria-hidden="true" /></Busy>문서 추가</button>
          <button className="btn" onClick={() => c.go('transfer')}><Package size={17} aria-hidden="true" />업무 이관</button>
        </div>
      </div>
      <ContinuityHome />
      <div className="row" style={{ marginTop: -12 }}>
        <button className="btn sm" onClick={() => setEditing(true)}><Pencil size={15} aria-hidden="true" />업무 정보 편집</button>
        <button className="btn sm" disabled={busy !== null} onClick={() => setCopying(true)}><Copy size={15} aria-hidden="true" />업무 복제</button>
        <button className="btn sm" disabled={busy !== null} onClick={() => { setDeleteTitle('');setDeleting(true); }}>업무 삭제</button>
        <button className="btn sm" disabled={busy !== null} onClick={() => run('missing', async () => { c.setDetail(await c.api.generateMissingQuestions(d.work.id)); c.setFocusConfirm(''); c.go('confirm'); })}><Busy on={busy === 'missing'}><MessageSquarePlus size={15} aria-hidden="true" /></Busy>누락 정보 질문 만들기</button>
      </div>
      {error && <Note tone="fail">{error}</Note>}
      {editing && <WorkEditor detail={d} onClose={() => setEditing(false)} />}
      {deleting && <Modal title="업무 삭제 확인" onClose={() => { if (busy !== 'delete') setDeleting(false); }}>
        <Note tone="warn">이 PC에 등록된 업무와 문서 원본·첨부·담당자 답변·매뉴얼·검색 색인·업무 인증정보를 삭제합니다. 앱에서 되돌릴 수 없습니다. 복구하려면 먼저 업무 이관에서 .workpack 파일로 내보내세요. 이미 내보낸 파일과 다른 업무·개인 API 설정은 삭제하지 않습니다.</Note>
        <p>삭제 대상: <b>{d.work.title}</b></p>
        <Field id="delete-work-title" label="삭제할 업무 이름"><input id="delete-work-title" value={deleteTitle} onChange={event => setDeleteTitle(event.target.value)} autoComplete="off" autoFocus disabled={busy === 'delete'} /></Field>
        {error && <Note tone="fail">{error}</Note>}
        <div className="row"><button className="btn" disabled={busy === 'delete'} onClick={() => setDeleting(false)}>취소</button>
          <button className="btn danger" disabled={busy !== null || deleteTitle !== d.work.title} onClick={() => run('delete', async () => { await c.api.deleteWork(d.work.id, deleteTitle);await c.removeWork(d.work.id); })}><Busy on={busy === 'delete'}>영구 삭제</Busy></button>
        </div>
      </Modal>}
      {copying && <Modal title="업무 복제 확인" onClose={() => setCopying(false)}><Note>문서·확인 답변·매뉴얼·업무 인증정보를 별도 업무로 복제합니다. 원래 업무는 바뀌지 않으며 개인 AI API 키는 복제하지 않습니다.</Note><div className="row"><button className="btn" onClick={() => setCopying(false)}>취소</button><button className="btn pri" disabled={busy !== null} onClick={async () => { const copied = await run('copy', () => c.api.duplicateWork(d.work.id)); if (copied) { c.setDetail(copied); setCopying(false); } }}><Busy on={busy === 'copy'}>업무 복제 확인</Busy></button></div>{error && <Note tone="fail">{error}</Note>}</Modal>}
      <IndexStatus detail={d} />
      <OperationStatus workId={d.work.id} active={busy !== null} />
      <HandoverChecklistPanel />

      <section>
        <div className="row" style={{ alignItems: 'baseline', marginBottom: 12 }}>
          <h2 style={{ fontSize: 17 }}>업무 수행 순서</h2>
          <span className="sub" style={{ fontSize: 14 }}>단계마다 연결된 매뉴얼을 확인합니다.</span>
        </div>
        {d.steps.length === 0 ? (
          <div className="empty">등록된 업무 단계가 없습니다. [업무 정보 편집]에서 이 업무의 수행 순서를 정리하세요.</div>
        ) : (
          <div className="scroll-x"><ol className="steps">
            {d.steps.map((st, i) => {
              const scs = forStep(st.title);
              return (
                <li key={`${st.title}-${i}`} style={{ display: 'contents' }}>
                  {i > 0 && <span className="step-arrow" aria-hidden="true"><ArrowRight size={20} /></span>}
                  <div className={`step${i === 0 ? ' first' : ''}`}>
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <span className="sub" style={{ fontWeight: 600, fontSize: 13, color: i === 0 ? '#1D4F91' : undefined }}>{i + 1}단계</span>
                      {i === 0 && <span className="badge" style={{ background: '#1D4F91', color: '#fff' }}><Flag size={13} aria-hidden="true" />시작 지점</span>}
                    </div>
                    <h3>{st.title}</h3>
                    <p>{st.description}</p>
                    {(st.inputs || st.outputs || st.system) && <small className="sub">{[st.inputs && `입력: ${st.inputs}`, st.outputs && `산출물: ${st.outputs}`, st.system && `시스템: ${st.system}`].filter(Boolean).join(' · ')}</small>}
                    <div className="tags">
                      {scs.length === 0 && <Badge tone="neu">연결된 매뉴얼 없음</Badge>}
                      {scs.map((sc) => <Badge key={sc.id} tone={sc.status === 'approved' ? 'ok' : sc.status === 'draft' ? 'ai' : 'warn'}>{sc.status === 'approved' ? '승인된 매뉴얼' : SCENARIO_LABEL[sc.status]}</Badge>)}
                    </div>
                    <button className={`btn${i === 0 ? ' pri' : ''}`} onClick={() => { c.setManualFilter(st.title); c.go('manual'); }}>
                      {i === 0 ? '이 단계 시작하기' : '단계 열기'}{i === 0 && <ArrowRight size={16} aria-hidden="true" />}
                    </button>
                  </div>
                </li>
              );
            })}
          </ol></div>
        )}
      </section>

      <div className="grid2">
        <div className="stack" style={{ gap: 16 }}>
          <section className="card">
            <h2>주요 입력 자료와 산출물</h2>
            {d.work.systems && <p className="sub">사용 시스템 · {d.work.systems}</p>}
            <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 24 }}>
              <div>
                <div className="sub io-head"><ArrowDown size={14} aria-hidden="true" />입력 자료 (문서함 {s.documents}건)</div>
                {d.work.inputs && <p>{d.work.inputs}</p>}
                <ul className="stack" style={{ marginTop: 8, gap: 6, fontSize: 14 }}>
                  {d.documents.slice(0, 4).map((x) => <li key={x.id} className="mono" style={{ fontSize: 13, overflowWrap: 'anywhere' }}>{x.name}</li>)}
                  {d.documents.length === 0 && <li className="sub">아직 추가된 문서가 없습니다.</li>}
                </ul>
              </div>
              <div>
                <div className="sub io-head"><ArrowUp size={14} aria-hidden="true" />산출물 (승인된 매뉴얼 {s.approved}건)</div>
                {d.work.outputs && <p>{d.work.outputs}</p>}
                <ul className="stack" style={{ marginTop: 8, gap: 6, fontSize: 14 }}>
                  {d.scenarios.filter((x) => x.status === 'approved').slice(0, 4).map((x) => <li key={x.id}>{x.title}</li>)}
                  {s.approved === 0 && <li className="sub">승인된 매뉴얼이 없습니다.</li>}
                </ul>
              </div>
            </div>
          </section>
          <section className="card">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <h2>최근 문서</h2>
              <a href="#docs" onClick={(e) => { e.preventDefault(); c.go('docs'); }}>문서함 열기 →</a>
            </div>
            {recent.length === 0 ? <div className="empty">문서가 없습니다. [문서 추가]로 업무 자료를 등록하세요.</div> : (
              <ul className="list">
                {recent.map((x) => (
                  <li key={x.id} className="doc-row">
                    <span className="ext" aria-hidden="true">{docExt(x.name)}</span>
                    <div style={{ minWidth: 0 }}><b>{x.name}</b><small>{x.pages ? `${x.pages}쪽 · ` : ''}{fmtDate(x.createdAt)} 추가{x.error ? ` · ${x.error}` : ''}</small></div>
                    <DocBadge doc={x} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <section className="card">
          <div className="row"><h2>추가 확인이 필요한 항목</h2><Badge tone="neu" >{d.confirmations.length}건</Badge></div>
          <p className="sub" style={{ margin: '6px 0 8px', fontSize: 13.5 }}>문서에 없어 기존 담당자에게 직접 물어봐야 하는 내용입니다.</p>
          {open.length === 0 ? <div className="empty">검토가 끝나지 않은 확인 항목이 없습니다.</div> : (
            <ul className="list">
              {open.map((x) => (
                <li key={x.id} className="conf-row">
                  {x.status === 'pending' ? <TriangleAlert size={18} color="#8A4B00" aria-hidden="true" /> : <MessageSquareText size={18} color="#1D4F91" aria-hidden="true" />}
                  <div className="stack" style={{ gap: 4, minWidth: 0 }}>
                    <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap', alignItems: 'flex-start' }}>
                      <b>{x.question}</b><Badge tone={confTone(x.status)}>{CONFIRMATION_LABEL[x.status]}</Badge>
                    </div>
                    <span style={{ fontSize: 13, color: '#475467' }}>
                      {x.assignee ? `담당자 ${x.assignee} 지정` : '담당자 미지정'}{x.status === 'pending' ? ' · 아직 답변 없음' : ` · ${fmtDateTime(x.updatedAt)}`}
                      {' '}<a href="#confirm" className="inline-link" onClick={(e) => { e.preventDefault(); c.setFocusConfirm(x.id); c.go('confirm'); }}>{x.status === 'answered' ? '답변 검토하기' : x.assignee ? '답변 입력' : '담당자 지정'}</a>
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div style={{ marginTop: 8 }}><Note>담당자를 지정해도 메시지는 발송되지 않습니다. 직접 물어본 뒤 받은 답변을 입력하세요.</Note></div>
          <a href="#confirm" style={{ display: 'inline-block', marginTop: 12 }} onClick={(e) => { e.preventDefault(); c.go('confirm'); }}>추가 확인 전체 보기 →</a>
        </section>
      </div>
    </>
  );
}

export function SearchScreen() {
  const c = useCtx();
  const d = c.detail;
  const { busy, error, run, invalidate } = useRun({ ignoreAfterUnmount: true, cancelOnUnmount: () => c.api.cancelOperation(d?.work.id) });
  const [q, setQ] = useState('');
  const [asked, setAsked] = useState('');
  const [mode, setMode] = useState<'ask' | 'search'>('ask');
  const [ans, setAns] = useState<Answer | null>(null);
  const [sel, setSel] = useState(0);
  const [msg, setMsg] = useState('');
  const [history, setHistory] = useState<QuestionRecord[]>([]);
  const [historyError, setHistoryError] = useState('');
  const [historyDate, setHistoryDate] = useState('');
  const [visibleHistory, setVisibleHistory] = useState(50);
  const [parentId,setParentId]=useState<string>();
  const [currentRecordId,setCurrentRecordId]=useState('');
  const historyRequest = useRef(0);
  const workId = d?.work.id;
  const refreshHistory = useCallback(async () => {
    if (!workId) return;
    const request = ++historyRequest.current;
    try {
      const records = await c.api.listQuestions(workId);
      if (request === historyRequest.current) { setHistory(records);setHistoryError('');return records; }
    } catch { if (request === historyRequest.current) setHistoryError('이전 질문 기록을 읽지 못했습니다. 다시 불러오세요.'); }
  }, [c.api, workId]);
  useEffect(() => { void refreshHistory();return () => { historyRequest.current++; }; }, [refreshHistory,d?.work.revision]);
  if (!d) return <NoWork />;
  const cites = ans?.citations ?? [];
  const cur = cites[sel];
  const curDoc = cur ? d.documents.find((x) => x.id === cur.documentId) : undefined;
  const similar = ans && ans.gaps.length ? similarConfirmations(d.confirmations, `${asked} ${ans.gaps.join(' ')}`) : [];

  const submit = async (retryQuery?:string,asNew=false) => {
    const query = (retryQuery??q).trim();
    if (!query) return;
    setMsg(''); setAns(null); setAsked('');setHistoryDate('');
    const r = await run<Answer>('q', async () => mode === 'ask'
      ? c.api.ask(d.work.id, query, !asNew&&parentId?{parentId}:undefined)
      : { text: '', citations: await c.api.search(d.work.id, query), gaps: [], mode: 'keyword' });
    if (r) { setAns(r); setAsked(query); setSel(0);if (mode === 'ask') {const records=await refreshHistory();const saved=records?.find(record=>record.question===query);setCurrentRecordId(saved?.id??'');setParentId(saved?.id);setQ('');} }
  };
  const register = () => run('reg', async () => {
    const questions = [...new Set(ans?.gaps.length ? ans.gaps : [asked])];
    let result = d;
    for (const question of questions) {
      if (result.confirmations.some(item => item.question === question)) continue;
      result = await c.api.saveConfirmation(d.work.id, { question, assignee: '', answer: '', status: 'pending' });
    }
    c.setDetail(result);
    setMsg('확인 질문으로 등록했습니다. 담당자 지정과 메시지 발송은 이루어지지 않았습니다.');
  });

  return (
    <div className="search-wrap">
      <section className="qa" aria-label="질문과 답변">
        <div className="qa-head">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h1 style={{ fontSize: 22 }}>검색·질문</h1>
            <div className="seg" role="group" aria-label="찾는 방식">
              <button disabled={busy !== null} aria-pressed={mode === 'ask'} onClick={() => setMode('ask')}>질문하기</button>
              <button disabled={busy !== null} aria-pressed={mode === 'search'} onClick={() => setMode('search')}>키워드 검색</button>
            </div>
          </div>
          <div className="sub" style={{ fontSize: 13 }}>찾는 범위 · {d.work.title}의 문서 {d.documents.length}건, 검토 완료 확인 답변 {d.confirmations.filter((x) => x.status === 'reviewed').length}건, 승인된 매뉴얼 {d.scenarios.filter((x) => x.status === 'approved').length}건</div>
          {c.settings && !aiConfigured(c.settings) && mode === 'ask' && <Note tone="warn">AI가 설정되지 않았습니다. 질문은 키워드 결과로 대체될 수 있습니다. 설정에서 연결하세요.</Note>}
          <IndexStatus detail={d} />
          <details className="card" style={{ marginTop: 12 }}>
            <summary>이전 질문 {history.length.toLocaleString()}건</summary>
            <p className="sub" style={{ marginTop: 8 }}>이 업무의 질문과 대화를 저장합니다. 기록을 열어 이어서 질문할 수 있으며, 답변 근거는 현재 검토된 자료에서 다시 찾습니다.</p>
            {historyError && <Note tone="warn">{historyError}</Note>}
            <button className="btn sm" onClick={() => { void refreshHistory(); }}>기록 새로고침</button>
            {!history.length && <p className="sub">저장된 질문이 없습니다.</p>}
            <ul className="list" aria-label="이전 질문 목록" style={{ maxHeight: 220, overflowY: 'auto' }}>{history.slice(0, visibleHistory).map(record => <li key={record.id}>
              <button className="btn ghost" style={{ height: 'auto', whiteSpace: 'normal', textAlign: 'left', padding: '10px 0' }} disabled={busy !== null} onClick={() => { setAns(record.answer);setAsked(record.question);setQ('');setSel(0);setHistoryDate(record.createdAt);setParentId(record.id);setCurrentRecordId(record.id);setMsg(''); }}>
                <span>{record.question}<small className="sub" style={{ display: 'block' }}>{fmtDateTime(record.createdAt)} · {record.answer.mode === 'ai' ? 'AI 답변' : '키워드 결과'}{record.parentId?' · 이어지는 질문':''}{record.freshness?.state==='changed'?' · 근거 변경됨':''}</small></span>
              </button>
            </li>)}</ul>
            {visibleHistory < history.length && <button className="btn sm" onClick={() => setVisibleHistory(count => count + 50)}>이전 질문 더 보기</button>}
          </details>
        </div>
        <div className="qa-body" aria-live="polite">
          {error && <Note tone="fail">{error}</Note>}
          {msg && <Note tone="ok">{msg}</Note>}
          {historyDate && <Note tone="info">{fmtDateTime(historyDate)}에 저장한 답변입니다.</Note>}
          {currentRecordId&&<ConversationTrail history={history} currentId={currentRecordId} />}
          {history.find(record=>record.id===currentRecordId)&&<QuestionFreshnessNote record={history.find(record=>record.id===currentRecordId)!} disabled={busy!==null} onAskAgain={()=>void submit(asked,true)} />}
          <OperationStatus workId={d.work.id} active={busy === 'q'} onCancel={invalidate} />
          {!ans && busy !== 'q' && <div className="empty">질문이나 키워드를 입력하세요. 답변은 이 업무의 문서에서 찾은 근거와 함께 표시됩니다.</div>}
          {ans && (
            <>
              <p style={{ fontWeight: 600, fontSize: 15 }}>{asked}</p>
              <article className="card stack" style={{ gap: 12 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  {ans.mode === 'ai' ? <Badge tone="ai">AI 답변 · 검토 전</Badge> : <Badge tone="neu">키워드 검색 결과 · AI 답변 아님</Badge>}
                  <span className="sub" style={{ fontSize: 13 }}>근거 {cites.length}건 · 추가 확인 {ans.gaps.length}건</span>
                </div>
                {ans.text && <p style={{ fontSize: 15, lineHeight: 1.65, whiteSpace: 'pre-wrap' }}>{ans.text}</p>}
                {ans.mode === 'ai' && <Note tone="info">AI가 만든 답변은 담당자가 검토하기 전까지 검토 완료로 취급되지 않습니다.</Note>}
                {cites.length === 0 && <p className="sub">찾은 근거가 없습니다.</p>}
                <div className="row" style={{ alignItems: 'stretch' }}>
                  {cites.map((ci, i) => (
                    <button key={ci.id} className="chip" aria-pressed={sel === i} onClick={() => setSel(i)} aria-label={`근거 ${i + 1} 보기: ${ci.name}`}>
                      <b>{i + 1}</b><span style={{ fontWeight: 600 }}>{ci.name}</span><span className="sub">{ci.location}</span>
                    </button>
                  ))}
                </div>
                {ans.gaps.length > 0 && (
                  <div className="note warn" role="note" style={{ flexDirection: 'column' }}>
                    <b>추가 확인 필요</b>
                    {ans.gaps.map((g, i) => <p key={i} style={{ fontSize: 15, fontWeight: 600 }}>{g}</p>)}
                    <div className="row">
                      <button className="btn pri sm" onClick={register} disabled={busy !== null}><Busy on={busy === 'reg'}><Plus size={15} aria-hidden="true" /></Busy>확인 질문으로 등록</button>
                    </div>
                    {similar.length > 0 && (
                      <div className="stack" style={{ gap: 6 }}>
                        <span style={{ fontSize: 13 }}>비슷한 확인 항목이 이미 있습니다:</span>
                        {similar.map((x) => (
                          <button key={x.id} className="btn sm" onClick={() => { c.setFocusConfirm(x.id); c.go('confirm'); }}><Link2 size={15} aria-hidden="true" />‘{x.question}’ · {CONFIRMATION_LABEL[x.status]} 항목에 연결</button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            </>
          )}
        </div>
        <div className="qa-input">
          {mode==='ask'&&<div className="row" style={{justifyContent:'space-between',paddingBottom:8}}><span className="sub">{parentId?'앞선 질문에 이어 대화합니다.':'새 대화로 질문합니다.'}</span><button className="btn sm" disabled={busy!==null} onClick={()=>{setParentId(undefined);setCurrentRecordId('');setAns(null);setAsked('');setHistoryDate('');setQ('');}}>새 대화</button></div>}
          <div className="qa-box">
            <textarea aria-label="질문 입력" rows={2} value={q} placeholder="이 업무에 대해 질문하거나 키워드를 입력하세요." onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void submit(); } }} />
            <button className="btn pri" onClick={()=>void submit()} disabled={busy !== null || !q.trim()}><Busy on={busy === 'q'}><Send size={16} aria-hidden="true" /></Busy>{mode === 'ask' ? '질문하기' : '검색'}</button>
          </div>
          <div className="sub" style={{ fontSize: 12.5 }}>이 업무의 문서와 검토 완료된 답변에서만 찾습니다. Ctrl+Enter로 전송합니다. 계정·인증정보의 비밀값은 AI에 전달되지 않습니다.</div>
        </div>
      </section>
      <aside className="src" aria-label="원문 확인">
        <div className="src-head"><h2>원문 확인</h2></div>
        {cites.length > 0 && (
          <div className="tabs" role="tablist" aria-label="근거 목록">
            {cites.map((ci, i) => <button key={ci.id} role="tab" aria-selected={sel === i} title={`${ci.name} · ${ci.location}`} onClick={() => setSel(i)}><b>{i + 1}</b> {ci.name.replace(/\.[^.]+$/, '')}{ci.location && <span className="tab-loc"> · {ci.location}</span>}</button>)}
          </div>
        )}
        {cur ? (
          <>
            <div style={{ padding: '16px 20px 0' }} className="stack">
              <div className="row"><span className="ext" style={{ width: 44, height: 28 }} aria-hidden="true">{docExt(cur.name)}</span><b>{cur.name}</b></div>
              <div style={{ fontSize: 13.5, color: '#475467' }}>{cur.location || '위치 정보를 확보하지 못했습니다'}</div>
              <div><Badge tone="info">원문 근거</Badge></div>
            </div>
            <div className="src-body"><MdText className="quote" aria-label="원문 발췌" text={cur.text} /></div>
            <div className="src-foot">
              {curDoc && <OpenOriginal doc={curDoc} />}
              <SourceLink source={cur} />
            </div>
          </>
        ) : <div style={{ padding: 20 }}><div className="empty">답변의 근거를 선택하면 원문이 여기에 표시됩니다.</div></div>}
      </aside>
    </div>
  );
}

const DOCUMENT_CATEGORY={official:'공문·공식 기준',procedure:'업무 절차',record:'수행 기록',memo:'개인 메모',other:'기타'};
function DocumentClassification({doc}:{doc:Document}){
  const c=useCtx(),{busy,error,run}=useRun(),[category,setCategory]=useState<NonNullable<Document['category']>>(doc.category??'other'),[version,setVersion]=useState(doc.versionLabel??''),[year,setYear]=useState(doc.applicableYear??''),[edition,setEdition]=useState<'unknown'|'draft'|'final'>(doc.editionStatus??'unknown');
  return <form className="form" aria-label="자료 성격과 버전" onSubmit={async e=>{e.preventDefault();if(!c.detail)return;const result=await run('classify',()=>c.api.saveDocumentClassification(c.detail!.work.id,doc.id,category,version,{applicableYear:year,editionStatus:edition}));if(result)c.setDetail(result);}}><div className="grid2"><Field id="doc-category" label="자료 성격"><select id="doc-category" value={category} onChange={e=>setCategory(e.target.value as NonNullable<Document['category']>)}>{Object.entries(DOCUMENT_CATEGORY).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></Field><Field id="doc-version" label="자료 버전·기준일 (선택)"><input id="doc-version" placeholder="예: 2026-11 확정본" value={version} onChange={e=>setVersion(e.target.value)} /></Field><Field id="doc-year" label="적용 연도 (선택)"><input id="doc-year" inputMode="numeric" pattern="(?:19|20|21)[0-9]{2}" placeholder="예: 2026" value={year} onChange={e=>setYear(e.target.value)} /></Field><Field id="doc-edition" label="확정본 여부"><select id="doc-edition" value={edition} onChange={e=>setEdition(e.target.value as typeof edition)}><option value="unknown">확인 필요</option><option value="draft">잠정·초안</option><option value="final">확정본 (담당자 확인)</option></select></Field></div><p className="sub">자료 성격과 버전을 바꾸면 연결된 인계 항목·일정은 재검토 대상이 됩니다. 추출 성공과 내용 검토는 별도입니다.</p><div><button className="btn" disabled={busy!==null}><Busy on={busy!==null}>자료 정보 저장</Busy></button></div>{error&&<Note tone="fail">{error}</Note>}</form>;
}

export function Docs() {
  const c = useCtx();
  const d = c.detail;
  const { busy, error, run } = useRun();
  const [red, setRed] = useState('');
  const [categoryFilter,setCategoryFilter]=useState('all');
  const [msg, setMsg] = useState('');
  const [confirmAction, setConfirmAction] = useState<'delete'|'replace'|null>(null);
  const [dropError, setDropError] = useState('');
  if (!d) return <NoWork />;
  const documents=d.documents.filter(x=>categoryFilter==='all'||(x.category??'other')===categoryFilter);
  const doc = c.focusDoc ? d.documents.find((x) => x.id === c.focusDoc) : documents[0];
  const perform = (key: string, action: () => Promise<WorkDetail>) => run(key, async () => { const result = await action(); c.setDetail(result); setMsg(result.indexStatus?.message ?? '문서 목록을 갱신했습니다.'); });
  return (
    <>
      <div className="page-head">
        <div><h1>업무 자료</h1><p className="lead">등록된 문서의 처리 상태와 추출문을 확인합니다.</p></div>
        <div className="row"><button className="btn" disabled={busy !== null} onClick={() => perform('folder', () => c.api.addDocumentFolder(d.work.id))}>폴더 추가</button><button className="btn pri" disabled={busy !== null} onClick={() => perform('add', () => c.api.addDocuments(d.work.id))}><Busy on={busy === 'add'}><Plus size={17} aria-hidden="true" /></Busy>파일 추가</button></div>
      </div>
      {error && <Note tone="fail">{error}</Note>}
      {dropError && <Note tone="fail">{dropError}</Note>}
      <p className="sub" aria-label="지원 문서 형식">지원 형식: {DOCUMENT_FORMAT_LABEL}. HTML은 실행 없이 본문만 추출합니다.</p>
<Field id="category-filter" label="자료 성격별 보기"><select id="category-filter" value={categoryFilter} onChange={e=>{setCategoryFilter(e.target.value);c.setFocusDoc('');}}><option value="all">전체 자료</option>{Object.entries(DOCUMENT_CATEGORY).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></Field>
      <FolderMonitorPanel key={d.work.id} />
      {msg && <Note tone="ok">{msg}</Note>}
      <IndexStatus detail={d} />
      <OperationStatus workId={d.work.id} active={busy !== null} />
      <div className="empty" aria-label="문서 드롭 영역" onDragOver={e => e.preventDefault()} onDrop={e => {
        e.preventDefault(); if (busy !== null) return; setDropError('');
        try {
          const files = Array.from(e.dataTransfer.files);
          const paths = window.workpackFiles?.paths(files);
          if (!paths?.length && !c.preview) { setDropError('파일 경로를 확인하지 못했습니다. 파일 추가 또는 폴더 추가를 사용하세요.'); return; }
          void perform('drop', () => c.api.addDocuments(d.work.id, paths));
        } catch { setDropError('끌어 놓은 파일을 읽지 못했습니다. 파일 추가를 사용하세요.'); }
      }}>파일을 여기에 끌어 놓거나 파일·폴더 추가를 선택하세요. 대용량 자료는 PC의 저장 공간과 처리 시간이 필요합니다.</div>
      {c.focusDoc && !doc && <Note tone="warn">선택한 문서가 삭제되었거나 이 업무에 없습니다. 목록에서 문서를 선택하세요.</Note>}
      {d.documents.length === 0 ? <div className="empty">등록된 문서가 없습니다. [파일 추가]로 업무 자료를 선택하세요.</div> : (
        <div className="split">
          <ul className="stack" aria-label="문서 목록">
            {documents.map((x) => (
              <li key={x.id}><button className="pick" aria-current={doc?.id === x.id} onClick={() => { c.setFocusDoc(x.id); setRed(''); setMsg(''); }}>
                <b className="mono" style={{ fontSize: 13.5, overflowWrap: 'anywhere' }}>{x.name}</b>
                <span><DocBadge doc={x} /> · {DOCUMENT_CATEGORY[x.category??'other']}{x.versionLabel&&' · '+x.versionLabel}{x.applicableYear&&' · '+x.applicableYear+'년'}{x.editionStatus&&' · '+({unknown:'확정 여부 확인 필요',draft:'잠정·초안',final:'확정본'})[x.editionStatus]}</span>
                <small>{x.pages ? `${x.pages}쪽 · ` : ''}{fmtDate(x.createdAt)} 추가</small>
              </button></li>
            ))}
          </ul>
          {doc && (
            <section className="card stack" style={{ gap: 14 }} aria-label="문서 상세">
              <div className="row" style={{ justifyContent: 'space-between' }}><h2 style={{ overflowWrap: 'anywhere' }}>{doc.name}</h2><DocBadge doc={doc} /></div>
              <DocumentClassification key={`${doc.id}-${doc.category}-${doc.versionLabel}-${doc.applicableYear}-${doc.editionStatus}`} doc={doc} />
              <DocumentFailure key={`failure-${doc.id}`} doc={doc} workId={d.work.id} disabled={busy !== null} />
              {doc.secretReviewRequired ? (
                <form className="form" onSubmit={async (e) => {
                  e.preventDefault();
                  const list = red.split('\n').map((v) => v.trim()).filter(Boolean);
                  const r = await run('rev', () => c.api.reviewDocument(d.work.id, doc.id, list));
                  if (r) { c.setDetail(r); setRed(''); setMsg(`담당자 검토를 기록했습니다. 입력한 값은 가려진 상태로 저장되었습니다. ${r.indexStatus?.message ?? ''}`); }
                }}>
                  <Note tone="warn">모든 새 문서는 비밀값 검토가 필요합니다. 아래 추출문을 이 PC에서 확인하고 가릴 값을 입력하세요. 검토 완료 전에는 검색·AI에 사용하지 않습니다. 자동 탐지가 모든 비밀값을 찾는 것은 아닙니다.</Note>
                  <details><summary>이 PC에서 추출문 검토하기</summary><div className="paper" tabIndex={0} aria-label="검토 전 추출문">{doc.markdown || '추출문이 없습니다. 원본과 처리 상태를 확인하세요.'}</div></details>
                  <Field id="redact" label="가려야 할 값 (한 줄에 하나)" hint="문서에서 가려질 값을 그대로 입력하세요. 가릴 값이 없다면 비워 둔 채 수기 검토를 완료할 수 있습니다. 마스킹 목록은 원본 재검토를 위해 암호화 저장되며 업무 이관에도 포함됩니다.">
                    <textarea id="redact" rows={4} value={red} onChange={(e) => setRed(e.target.value)} autoComplete="off" spellCheck={false} />
                  </Field>
                  <div><button className="btn pri" type="submit" disabled={busy !== null || doc.status === 'failed' || doc.status === 'processing'}><Busy on={busy === 'rev'}>{red.trim() ? '값 가리고 검토 완료' : '담당자 수기 검토 완료'}</Busy></button></div>
                </form>
              ) : doc.markdown ? (
                <div><div className="sub" style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>추출문</div><MdText aria-label="추출문" text={doc.markdown} /></div>
              ) : <div className="empty">표시할 추출문이 없습니다.</div>}
              <DocumentDetails key={`structure-${doc.id}-${doc.createdAt}-${doc.status}`} doc={doc} workId={d.work.id} />
              <div className="row"><OpenOriginal doc={doc} label="원본 외부 열기" /><button className="btn" disabled={busy !== null} onClick={() => setConfirmAction('replace')}>문서 교체</button><button className="btn" disabled={busy !== null} onClick={() => setConfirmAction('delete')}>문서 삭제</button></div>
            </section>
          )}
        </div>
      )}
      {confirmAction && doc && <Modal title={confirmAction === 'delete' ? '문서 삭제 확인' : '문서 교체 확인'} onClose={() => setConfirmAction(null)}>
        <Note tone="warn">{doc.name} 문서의 현재 추출문과 검색 데이터가 제거됩니다. 이 문서를 근거로 하는 매뉴얼은 재검토 대상이 됩니다. {confirmAction === 'delete' ? '원본도 이 업무에서 삭제됩니다.' : '새 파일을 선택하고 비밀값 검토를 다시 진행합니다.'}</Note>
        <div className="row"><button className="btn" onClick={() => setConfirmAction(null)}>취소</button><button className="btn pri" disabled={busy !== null} onClick={async () => {
          const action = confirmAction; const result = await run(action, () => action === 'delete' ? c.api.deleteDocument(d.work.id, doc.id) : c.api.replaceDocument(d.work.id, doc.id));
          if (result) { c.setDetail(result); if (action === 'delete') c.setFocusDoc(''); setRed(''); setConfirmAction(null); }
        }}>{confirmAction === 'delete' ? '삭제 확인' : '교체할 파일 선택'}</button></div>{error && <Note tone="fail">{error}</Note>}
      </Modal>}
    </>
  );
}

function ConfForm({ item, onDone }: { item: Confirmation | null; onDone: () => void }) {
  const c = useCtx();
  const { busy, error, run } = useRun();
  const [q, setQ] = useState(item?.question ?? '');
  const [who, setWho] = useState(item?.assignee ?? '');
  const [ans, setAns] = useState(item?.answer ?? '');
  const [st, setSt] = useState<Confirmation['status']>(item?.status ?? 'pending');
  const [local, setLocal] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!c.detail) return;
    if (!q.trim()) { setLocal('질문을 입력하세요.'); return; }
    if (st === 'reviewed' && (!ans.trim() || !who.trim())) { setLocal('검토 완료로 저장하려면 답변과 담당자가 모두 필요합니다.'); return; }
    if (st === 'answered' && !ans.trim()) { setLocal('답변 완료로 저장하려면 답변을 입력하세요.'); return; }
    setLocal('');
    const r = await run('save', () => c.api.saveConfirmation(c.detail!.work.id, { id: item?.id, question: q.trim(), assignee: who.trim(), answer: ans.trim(), status: st }));
    if (r) { c.setDetail(r); onDone(); }
  };
  return (
    <form className="card form" onSubmit={submit} aria-label="추가 확인 편집">
      <h2>{item ? '확인 항목 편집' : '새 확인 항목'}</h2>
      <Field id="cq" label="질문"><input id="cq" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
      <Field id="cw" label="담당자" hint="담당자를 지정해도 메시지나 메일은 발송되지 않습니다. 직접 물어본 뒤 받은 답변을 입력하세요."><input id="cw" value={who} onChange={(e) => setWho(e.target.value)} /></Field>
      <Field id="ca" label="답변"><textarea id="ca" rows={4} value={ans} onChange={(e) => setAns(e.target.value)} /></Field>
      <Field id="cs" label="상태" hint="검토 완료는 사람이 답변을 확인했을 때만 선택하세요. AI 결과는 자동으로 검토 완료가 되지 않습니다.">
        <select id="cs" value={st} onChange={(e) => setSt(e.target.value as Confirmation['status'])}>
          <option value="pending">확인 필요</option><option value="answered">답변 완료 · 검토 전</option><option value="reviewed">검토 완료</option>
        </select>
      </Field>
      {(local || error) && <Note tone="fail">{local || error}</Note>}
      <div className="row"><button className="btn pri" type="submit" disabled={busy !== null}><Busy on={busy === 'save'}>저장</Busy></button><button className="btn" type="button" onClick={onDone}>닫기</button></div>
    </form>
  );
}

export function Confirm() {
  const c = useCtx();
  const d = c.detail;
  const [edit, setEdit] = useState<string | 'new' | null>(c.focusConfirm || null);
  if (!d) return <NoWork />;
  const item = edit && edit !== 'new' ? d.confirmations.find((x) => x.id === edit) ?? null : null;
  return (
    <>
      <div className="page-head">
        <div><h1>추가 확인</h1><p className="lead">문서에 없어 사람에게 확인해야 하는 질문을 관리합니다.</p></div>
        <button className="btn pri" onClick={() => { setEdit('new'); c.setFocusConfirm(''); }}><Plus size={17} aria-hidden="true" />새 질문</button>
      </div>
      <Note>담당자 지정은 질문에 담당자를 연결하는 기록일 뿐 메시지·메일을 보내지 않습니다.</Note>
      <div className="split">
        <div>
          {d.confirmations.length === 0 ? <div className="empty">등록된 확인 항목이 없습니다.</div> : (
            <ul className="stack" aria-label="확인 항목 목록">
              {d.confirmations.map((x) => (
                <li key={x.id}><button className="pick" aria-current={edit === x.id} onClick={() => setEdit(x.id)}>
                  <b>{x.question}</b><span><Badge tone={confTone(x.status)}>{CONFIRMATION_LABEL[x.status]}</Badge></span>
                  <small>{x.assignee ? `담당자 ${x.assignee}` : '담당자 미지정'} · {fmtDateTime(x.updatedAt)}</small>
                </button></li>
              ))}
            </ul>
          )}
        </div>
        {edit ? <ConfForm key={edit} item={item} onDone={() => { setEdit(null); c.setFocusConfirm(''); }} /> : <div className="empty">항목을 선택하거나 [새 질문]을 누르세요.</div>}
      </div>
    </>
  );
}
