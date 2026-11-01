import { useEffect, useState } from 'react';
import { Copy, Eye, EyeOff, Plus, Sparkles } from 'lucide-react';
import type { AppSettings, Citation, Credential, Scenario, WorkDetail } from '../shared/contracts';
import { SCENARIO_TEMPLATES } from '../shared/templates';
import { APP_DEVELOPER, APP_VERSION } from '../shared/app-info';
import { useCtx } from './ctx';
import { Badge, Busy, Field, MdText, Modal, Note, useRun } from './ui';
import { SCENARIO_LABEL, fmtDate, summarize } from './util';
import { AiForm, SearchForm, type Draft } from './onboarding';
import { IndexStatus, OperationStatus, PendingPackages, SourceLink } from './features';
import {PackageComparisonPanel} from './package-comparison';
import { ExportDocuments } from './export-documents';

function NoWork() {
  return <div className="empty">선택된 업무가 없습니다.</div>;
}

function availableSources(d: WorkDetail, except?: string): Citation[] {
  return [
    ...d.documents.filter(doc => !doc.secretReviewRequired && doc.status === 'ready').map(doc => ({ id: doc.id, documentId: doc.id, sourceId: doc.id, sourceType: 'document' as const, name: doc.name, location: '검토 완료 추출문', text: doc.markdown })),
    ...d.confirmations.filter(item => item.status === 'reviewed').map(item => ({ id: `confirmation-${item.id}`, documentId: `confirmation-${item.id}`, sourceId: item.id, sourceType: 'confirmation' as const, name: item.question, location: '담당자 확인 답변', text: item.answer })),
    ...d.scenarios.filter(item => item.status === 'approved' && item.id !== except).map(item => ({ id: `scenario-${item.id}`, documentId: `scenario-${item.id}`, sourceId: item.id, sourceType: 'scenario' as const, name: item.title, location: '승인된 매뉴얼', text: item.content })),
  ];
}

function ScenarioEditor({ sc, onSaved }: { sc: Scenario | null; onSaved: (id:string)=>void }) {
  const c = useCtx();
  const d = c.detail!;
  const { busy, error, run } = useRun();
  const [title, setTitle] = useState(sc?.title ?? '');
  const [cond, setCond] = useState(sc?.condition ?? '');
  const [body, setBody] = useState(sc?.content ?? '');
  const [by, setBy] = useState(sc?.approvedBy ?? '');
  const [msg, setMsg] = useState('');
  const [local, setLocal] = useState('');
  const [template, setTemplate] = useState(sc?.templateId ?? 'normal');
  const [sources, setSources] = useState<Citation[]>(sc?.sources ?? []);
  const [preview, setPreview] = useState<{ markdown: string; validated: boolean; message: string } | null>(null);
  const changed = !sc || title !== sc.title || cond !== sc.condition || body !== sc.content || template !== (sc.templateId ?? 'normal') || sources.map(s => s.documentId).join('|') !== (sc.sources ?? []).map(s => s.documentId).join('|');
  const save = (status: Scenario['status'], approvedBy?: string) => run('save', async () => {
    const r = await c.api.saveScenario(d.work.id, {
      id: sc?.id, title: title.trim(), condition: cond.trim(), content: body, status,
      approvedBy: status === 'approved' ? approvedBy ?? sc?.approvedBy : undefined, approvedAt: status === 'approved' ? approvedBy ? new Date().toISOString() : sc?.approvedAt : undefined,
      sources, templateId: template, outputCheck: changed ? undefined : sc?.outputCheck,
    });
    c.setDetail(r);
    const saved = sc ? r.scenarios.find(s=>s.id===sc.id) : r.scenarios.find(s=>!d.scenarios.some(old=>old.id===s.id));
    if (saved) onSaved(saved.id);
    setMsg(status === 'approved' ? '승인으로 저장했습니다.' : '저장했습니다.');
  });
  const onSave = () => {
    if (!title.trim()) { setLocal('제목을 입력하세요.'); return; }
    setLocal('');
    // 승인된 내용을 고치면 다시 검토가 필요하다
    void save(sc?.status === 'approved' && changed ? 'needs-review' : sc?.status ?? 'draft');
  };
  const onApprove = () => {
    if (!title.trim() || !body.trim()) { setLocal('제목과 본문을 입력해야 승인할 수 있습니다.'); return; }
    if (!by.trim()) { setLocal('승인자를 입력하세요.'); return; }
    setLocal('');
    void save('approved', by.trim());
  };
  const out = async (f: 'md' | 'hwpx') => {
    if (!sc) return;
    const r = await run('exp', () => c.api.exportScenario(d.work.id, sc.id, f));
    setMsg(r === undefined ? '' : r ? `저장 위치: ${r.path}` : '저장을 취소했습니다. 파일을 만들지 않았습니다.');
  };
  return (
    <section className="card form" aria-label="매뉴얼 편집">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2>{sc ? '매뉴얼 편집' : '새 매뉴얼'}</h2>
        {sc && <Badge tone={sc.status === 'approved' ? 'ok' : sc.status === 'draft' ? 'ai' : 'warn'}>{SCENARIO_LABEL[sc.status]}</Badge>}
      </div>
      {sc?.status === 'approved' && <Note tone="ok">{sc.approvedBy} 승인{sc.approvedAt ? ` · ${fmtDate(sc.approvedAt)}` : ''}. 내용을 고치면 다시 확인이 필요한 상태로 바뀝니다.</Note>}
      {sc && sc.sourceRevision < d.work.revision && <Note tone="warn">이 매뉴얼은 업무 개정 {sc.sourceRevision} 기준입니다(현재 {d.work.revision}). 최신 내용과 맞는지 확인하세요.</Note>}
      <Field id="mt" label="제목"><input id="mt" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Field id="mc" label="적용 상황"><input id="mc" value={cond} onChange={(e) => setCond(e.target.value)} /></Field>
      <Field id="manual-template" label="매뉴얼 양식"><select id="manual-template" value={template} onChange={e => setTemplate(e.target.value)}>{SCENARIO_TEMPLATES.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</select></Field>
      {!sc && <div><button className="btn sm" onClick={() => setBody(SCENARIO_TEMPLATES.find(t => t.id === template)?.content ?? '')}>선택 양식으로 본문 채우기</button></div>}
      <Field id="mb" label="본문"><textarea id="mb" rows={10} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
      <details><summary>근거 연결 편집</summary><div className="stack" style={{ marginTop: 8 }}>{availableSources(d, sc?.id).map(source => <label className="row" key={source.documentId}><input type="checkbox" checked={sources.some(item => item.documentId === source.documentId)} onChange={e => setSources(prior => e.target.checked ? [...prior, source] : prior.filter(item => item.documentId !== source.documentId))} />{source.name} · {source.location}</label>)}</div></details>
      {sc?.sources && <section className="stack" aria-label="매뉴얼 근거"><h3>참조 근거 {sc.sources.length}건</h3>{sc.sources.map((source, i) => <details key={`${source.id}-${i}`}><summary>{source.name} · {source.location}</summary><p className="paper">{source.text}</p><SourceLink source={source} /></details>)}</section>}
      {(local || error) && <Note tone="fail">{local || error}</Note>}
      {msg && <Note tone="ok">{msg}</Note>}
      <div className="row">
        <button className="btn" onClick={onSave} disabled={busy !== null}><Busy on={busy === 'save'}>저장</Busy></button>
        {sc && <>
          <button className="btn" onClick={() => out('md')} disabled={busy !== null || changed}>MD 출력</button>
          <button className="btn" onClick={() => out('hwpx')} disabled={busy !== null || changed}>HWPX 출력</button>
          <button className="btn" disabled={busy !== null || changed} onClick={async () => { const result = await run('preview', () => c.api.previewScenario(d.work.id, sc.id)); if (result) { setPreview(result); const updated = await run('refresh', () => c.api.getWork(d.work.id)); if (updated) c.setDetail(updated); } }}>HWPX 변환 검사·미리보기</button>
          {changed && <span className="sub" style={{ fontSize: 13 }}>저장한 뒤 출력할 수 있습니다.</span>}
        </>}
      </div>
      {preview && <section className="stack" aria-label="출력 미리보기"><Note tone={preview.validated ? 'ok' : 'warn'}>{preview.message}</Note><MdText text={preview.markdown} /><button className="btn sm" onClick={() => setPreview(null)}>미리보기 닫기</button></section>}
      {sc && (
        <div className="row" style={{ alignItems: 'flex-end', borderTop: '1px solid #E8ECF0', paddingTop: 14 }}>
          <div className="fld" style={{ flex: 1, minWidth: 200 }}>
            <label htmlFor="mby">승인자</label>
            <input id="mby" value={by} onChange={(e) => setBy(e.target.value)} placeholder="내용을 직접 확인한 사람" />
          </div>
          <button className="btn pri" onClick={onApprove} disabled={busy !== null || changed}>승인으로 저장</button>
        </div>
      )}
    </section>
  );
}

export function Manual() {
  const c = useCtx();
  const d = c.detail;
  const { busy, error, run, invalidate } = useRun({ ignoreAfterUnmount: true, cancelOnUnmount: () => c.api.cancelOperation(d?.work.id) });
  const [sel, setSel] = useState<string | 'new' | null>(c.focusScenario || null);
  const [gt, setGt] = useState('');
  const [gc, setGc] = useState('');
  const [template, setTemplate] = useState('normal');
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  useEffect(() => { if (c.focusScenario) setSel(c.focusScenario); }, [c.focusScenario]);
  if (!d) return <NoWork />;
  const f = c.manualFilter;
  const list = f ? d.scenarios.filter((s) => s.title.includes(f) || s.condition.includes(f) || f.includes(s.title)) : d.scenarios;
  const cur = sel && sel !== 'new' ? d.scenarios.find((s) => s.id === sel) ?? null : null;
  const gen = async () => {
    if (!gt.trim()) return;
    const before = new Set(d.scenarios.map((s) => s.id));
    const r = await run('gen', () => c.api.generateScenario(d.work.id, gt.trim(), gc.trim(), { templateId: template, sourceIds: sourceIds.length ? sourceIds : undefined }));
    if (r) { c.setDetail(r); setSel(r.scenarios.find((s) => !before.has(s.id))?.id ?? null); setGt(''); setGc(''); }
  };
  return (
    <>
      <div className="page-head">
        <div><h1>상황별 매뉴얼</h1><p className="lead">상황에 맞는 처리 방법을 정리합니다. 승인되기 전의 매뉴얼은 초안이며 확정된 절차가 아닙니다.</p></div>
        <div className="row">
          {sel && <button className="btn" onClick={() => { setSel(null); c.setFocusScenario(''); }}><Sparkles size={17} aria-hidden="true" />AI로 초안 만들기</button>}
          <button className="btn pri" onClick={() => { setSel('new'); c.setFocusScenario(''); }}><Plus size={17} aria-hidden="true" />새 매뉴얼</button>
        </div>
      </div>
      {f && <div className="row"><Badge tone="info">‘{f}’ 단계 관련만 표시</Badge><button className="btn ghost sm" onClick={() => c.setManualFilter('')}>필터 해제</button></div>}
      {error && <Note tone="fail">{error}</Note>}
      <div className="split">
        <div className="stack" style={{ gap: 14 }}>
          {list.length === 0 ? <div className="empty">표시할 매뉴얼이 없습니다.</div> : (
            <ul className="stack" aria-label="매뉴얼 목록">
              {list.map((s) => (
                <li key={s.id}><button className="pick" aria-current={sel === s.id} onClick={() => setSel(s.id)}>
                  <b>{s.title}</b><span><Badge tone={s.status === 'approved' ? 'ok' : s.status === 'draft' ? 'ai' : 'warn'}>{SCENARIO_LABEL[s.status]}</Badge></span><small>{s.condition}</small>
                </button></li>
              ))}
            </ul>
          )}
        </div>
        {sel ? <ScenarioEditor key={sel} sc={cur} onSaved={setSel} /> : (
          <section className="card form" aria-label="AI 초안 만들기">
            <div><h2 style={{ fontSize: 15 }}>AI로 초안 만들기</h2><p className="sub" style={{ fontSize: 13.5, marginTop: 4 }}>목록에서 매뉴얼을 고르면 편집 화면이 열립니다. 직접 쓰려면 [새 매뉴얼]을 누르세요.</p></div>
            <OperationStatus workId={d.work.id} active={busy === 'gen'} onCancel={invalidate} />
            <Field id="gt" label="제목"><input id="gt" value={gt} onChange={(e) => setGt(e.target.value)} /></Field>
            <Field id="gc" label="적용 상황" hint="사내 AI 연결이 필요합니다. 만들어진 초안은 검토 전 상태로 저장됩니다."><textarea id="gc" rows={3} value={gc} onChange={(e) => setGc(e.target.value)} /></Field>
            <Field id="generation-template" label="초안 양식"><select id="generation-template" value={template} onChange={e => setTemplate(e.target.value)}>{SCENARIO_TEMPLATES.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</select></Field>
            <fieldset className="form" style={{ border: '1px solid #DCE1E7', borderRadius: 8, padding: 12 }}><legend>참조 근거 선택</legend><small className="sub">선택하지 않으면 이 업무의 검토 완료 자료에서 찾습니다.</small>
              {[
                ...d.documents.filter(doc => !doc.secretReviewRequired && doc.status === 'ready').map(doc => ({ id: doc.id, name: `문서 · ${doc.name}` })),
                ...d.confirmations.filter(item => item.status === 'reviewed').map(item => ({ id: `confirmation-${item.id}`, name: `확인 답변 · ${item.question}` })),
                ...d.scenarios.filter(item => item.status === 'approved').map(item => ({ id: `scenario-${item.id}`, name: `매뉴얼 · ${item.title}` })),
              ].map(source => <label className="row" key={source.id}><input type="checkbox" checked={sourceIds.includes(source.id)} onChange={e => setSourceIds(prior => e.target.checked ? [...prior, source.id] : prior.filter(id => id !== source.id))} />{source.name}</label>)}
            </fieldset>
            <div><button className="btn" onClick={gen} disabled={busy !== null || !gt.trim()}><Busy on={busy === 'gen'}>초안 생성</Busy></button></div>
          </section>
        )}
      </div>
    </>
  );
}

export function Vault() {
  const c = useCtx();
  const d = c.detail;
  const { busy, error, run } = useRun();
  const [shown, setShown] = useState<{ id: string; value: string } | null>(null);
  const [msg, setMsg] = useState('');
  const [editId, setEditId] = useState<string | undefined>();
  const [sys, setSys] = useState('');
  const [user, setUser] = useState('');
  const [secret, setSecret] = useState('');
  const [note, setNote] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [deviceBound, setDeviceBound] = useState(false);
  const [fileAction, setFileAction] = useState<{ credential: Credential; attachmentId: string; kind: 'export'|'remove' } | null>(null);
  const [local, setLocal] = useState('');
  useEffect(() => {
    if (!shown) return undefined;
    const t = setTimeout(() => setShown(null), 30000);
    return () => clearTimeout(t);
  }, [shown]);
  if (!d) return <NoWork />;
  const reveal = async (cr: Credential) => {
    setMsg('');
    const v = await run('rev-' + cr.id, () => c.api.revealCredential(d.work.id, cr.id));
    if (v !== undefined) setShown({ id: cr.id, value: v });
  };
  const copy = async () => {
    if (!shown) return;
    try {
      await navigator.clipboard.writeText(shown.value);
      setMsg('클립보드에 복사했습니다. 사용한 뒤 클립보드를 비워 주세요.');
    } catch {
      setMsg('복사하지 못했습니다. 이 환경에서는 클립보드를 쓸 수 없습니다. 표시된 값을 직접 입력하세요.');
    }
  };
  const reset = () => { setEditId(undefined); setSys(''); setUser(''); setSecret(''); setNote(''); setExpiresAt(''); setDeviceBound(false); setLocal(''); };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sys.trim()) { setLocal('시스템을 입력하세요.'); return; }
    setLocal('');
    const r = await run('save', () => c.api.saveCredential(d.work.id, { id: editId, system: sys.trim(), username: user.trim(), note: note.trim(), secret, preserveSecret: !!editId && !secret, expiresAt: expiresAt || undefined, deviceBound }));
    if (r) { c.setDetail(r); reset(); setMsg('저장했습니다.'); }
  };
  return (
    <>
      <div className="page-head"><div><h1>계정·인증정보</h1><p className="lead">업무 시스템의 계정과 사용법을 암호화 저장소에 보관합니다. 목록에는 비밀값이 표시되지 않습니다.</p></div></div>
      {error && <Note tone="fail">{error}</Note>}
      {msg && <Note tone="info">{msg}</Note>}
      <div className="split">
        <div>
          {d.credentials.length === 0 ? <div className="empty">등록된 계정이 없습니다.</div> : (
            <ul className="stack" aria-label="계정 목록">
              {d.credentials.map((cr) => {
                const on = shown?.id === cr.id;
                return (
                  <li key={cr.id} className="card stack" style={{ gap: 6 }}>
                    <b>{cr.system}</b>
                    <span style={{ fontSize: 13.5 }}>계정 <span className="mono">{cr.username || '-'}</span></span>
                    <span style={{ fontSize: 13.5 }}>비밀값 <span className="mono" aria-label={on ? '표시 중' : '숨김'}>{on ? shown.value : '••••••••'}</span></span>
                    {cr.note && <span className="sub" style={{ fontSize: 13 }}>{cr.note}</span>}
                    {cr.expiresAt && <span className="sub">만료일 · {fmtDate(cr.expiresAt)}{new Date(cr.expiresAt).getTime() < Date.now() ? ' · 만료됨' : ''}</span>}
                    {cr.deviceBound && <Note tone="warn">이 PC에 종속된 인증정보입니다. 이관 후 받는 PC에서 재발급·재등록이 필요할 수 있습니다.</Note>}
                    <div className="row">
                      {on ? (
                        <>
                          <button className="btn sm" onClick={() => setShown(null)}><EyeOff size={15} aria-hidden="true" />숨기기</button>
                          <button className="btn sm" onClick={copy}><Copy size={15} aria-hidden="true" />복사</button>
                          <span className="sub" style={{ fontSize: 12.5 }}>30초 뒤 자동으로 숨깁니다.</span>
                        </>
                      ) : <button className="btn sm" disabled={busy !== null} onClick={() => reveal(cr)}><Busy on={busy === 'rev-' + cr.id}><Eye size={15} aria-hidden="true" /></Busy>비밀값 조회</button>}
                      <button className="btn sm ghost" onClick={() => { setEditId(cr.id); setSys(cr.system); setUser(cr.username); setNote(cr.note); setExpiresAt(cr.expiresAt?.slice(0,10) ?? ''); setDeviceBound(!!cr.deviceBound); setSecret(''); }}>수정</button>
                      <button className="btn sm" disabled={busy !== null} onClick={() => run('attach', async () => { c.setDetail(await c.api.attachCredentialFiles(d.work.id, cr.id)); setMsg('첨부 파일을 암호화 보관했습니다. 내용은 검색·AI에 전달되지 않습니다.'); })}>인증서 파일 첨부</button>
                    </div>
                    {(cr.attachments?.length ?? 0) > 0 && <ul className="stack" aria-label={`${cr.system} 첨부 파일`}>{cr.attachments!.map(file => <li className="stack" key={file.id} style={{ gap: 4 }}><span style={{ overflowWrap: 'anywhere' }}>{file.name} · {file.bytes.toLocaleString()}바이트</span><small className="mono" style={{ overflowWrap: 'anywhere' }}>SHA-256 · {file.sha256}</small><div className="row"><button className="btn sm" onClick={() => setFileAction({ credential: cr, attachmentId: file.id, kind: 'export' })}>파일 저장</button><button className="btn sm" onClick={() => setFileAction({ credential: cr, attachmentId: file.id, kind: 'remove' })}>첨부 삭제</button></div></li>)}</ul>}
                    <small className="sub">수정 {fmtDate(cr.updatedAt)}</small>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <form className="card form" onSubmit={submit} aria-label="계정 등록">
          <h2>{editId ? '계정 수정' : '새 계정 등록'}</h2>
          <Field id="vs" label="시스템"><input id="vs" value={sys} onChange={(e) => setSys(e.target.value)} /></Field>
          <Field id="vu" label="계정"><input id="vu" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" /></Field>
          <Field id="vp" label="비밀값" hint={editId ? '비워 두면 기존 비밀값을 유지합니다.' : '인증서 파일만 보관할 때는 비워 둘 수 있습니다. 파일은 계정 등록 후 첨부하세요.'}><input id="vp" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" /></Field>
          <Field id="vn" label="사용법"><textarea id="vn" rows={4} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <Field id="ve" label="만료일 (선택)"><input id="ve" type="date" value={expiresAt} onChange={e => setExpiresAt(e.target.value)} /></Field>
          <label className="row"><input type="checkbox" checked={deviceBound} onChange={e => setDeviceBound(e.target.checked)} />이 PC에 종속된 인증정보</label>
          <Note>{c.preview ? '디자인 미리보기에서는 입력한 비밀값을 보관하지 않고 고정된 합성 값만 사용합니다. 실제 인증정보를 입력하지 마세요.' : '이 정보는 업무 이관 파일에 포함됩니다. 암호가 있어야 열 수 있습니다. 개인 AI 키는 이곳에 입력하지 마세요.'}</Note>
          {local && <Note tone="fail">{local}</Note>}
          <div className="row"><button className="btn pri" type="submit" disabled={busy !== null}><Busy on={busy === 'save'}>저장</Busy></button>{editId && <button className="btn" type="button" onClick={reset}>취소</button>}</div>
        </form>
      </div>
      {fileAction && <Modal title={fileAction.kind === 'export' ? '인증서 파일 저장 확인' : '첨부 파일 삭제 확인'} onClose={() => setFileAction(null)}>
        <Note tone="warn">{fileAction.kind === 'export' ? '암호화를 해제한 인증서 파일이 선택한 위치에 저장됩니다. 안전한 위치를 선택하고 사용 후 관리하세요.' : '업무의 암호화 저장소에서 이 첨부 파일을 삭제합니다. 다른 곳에 저장한 원본은 삭제되지 않습니다.'}</Note>
        <div className="row"><button className="btn" onClick={() => setFileAction(null)}>취소</button><button className="btn pri" disabled={busy !== null} onClick={async () => {
          const action = fileAction;
          const ok = await run('file', async () => {
            if (action.kind === 'remove') { c.setDetail(await c.api.removeCredentialFile(d.work.id, action.credential.id, action.attachmentId)); setMsg('첨부 파일을 삭제했습니다.'); }
            else { const result = await c.api.exportCredentialFile(d.work.id, action.credential.id, action.attachmentId); setMsg(result ? `저장 위치: ${result.path}` : '저장을 취소했습니다.'); }
            return true;
          });
          if (ok) setFileAction(null);
        }}>{fileAction.kind === 'export' ? '파일 저장 확인' : '첨부 삭제 확인'}</button></div>{error && <Note tone="fail">{error}</Note>}
      </Modal>}
    </>
  );
}

export function Transfer() {
  const c = useCtx();
  const d = c.detail;
  const { busy, error, run } = useRun();
  const [documentBusy, setDocumentBusy] = useState(false);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [legacyExport,setLegacyExport]=useState(false);
  const [ipw, setIpw] = useState('');
  const [selectedPackage, setSelectedPackage] = useState(c.pendingPackages[0]?.id ?? '');
  const pendingId = c.pendingPackages.at(-1)?.id;
  useEffect(() => { if (pendingId) setSelectedPackage(pendingId); }, [pendingId]);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'warn' | 'info'; text: string; warnings?: string[] } | null>(null);
  const [local, setLocal] = useState('');
  if (!d) return <NoWork />;
  const s = summarize(d);
  const unconfirmed = s.pending + s.answered + s.unapproved + s.secretPending + s.notReady;
  const exportIt = async () => {
    if (pw.length < 10) { setLocal('암호는 10자 이상이어야 합니다.'); return; }
    if (pw !== pw2) { setLocal('암호와 재입력이 일치하지 않습니다.'); return; }
    setLocal(''); setMsg(null);
    const r = await run('exp', () => legacyExport?c.api.exportWork(d.work.id,pw):c.api.exportHandoverPackage(d.work.id,pw));
    if (r === undefined) return;
    setPw(''); setPw2('');if(r){await c.selectWork(d.work.id);}
    setMsg(r ? { tone: 'ok', text: `저장 위치: ${r.path}`, warnings: r.warnings } : { tone: 'info', text: '저장을 취소했습니다. 파일을 만들지 않았습니다.' });
  };
  const importIt = async () => {
    if (!ipw) { setLocal('가져올 파일의 암호를 입력하세요.'); return; }
    setLocal(''); setMsg(null);
    const r = await run('imp', () => c.api.importWork(ipw, selectedPackage || undefined));
    if (r === undefined) return;
    setIpw('');
    if (r) { c.go('home'); c.setDetail(r); await c.reload(); } else setMsg({ tone: 'info', text: '가져오기를 취소했습니다.' });
  };
  return (
    <>
      <div className="page-head"><div><h1>업무 이관</h1><p className="lead">업무 전체를 암호화된 .workpack 파일 하나로 넘기거나 받은 파일을 가져옵니다.</p></div></div>
      <ExportDocuments key={'exports-' + d.work.id} disabled={busy !== null} onBusyChange={setDocumentBusy} />
      {error && <Note tone="fail">{error}</Note>}
      <OperationStatus active={busy === 'exp' || busy === 'imp'} />
      <div className="grid2">
        <section className="card form">
          <h2>인계 묶음 내보내기</h2>
          <ul className="stack" style={{ gap: 4, fontSize: 14 }} aria-label="포함 항목">
            <li>문서 {s.documents}건 · 확인 항목 {d.confirmations.length}건 · 매뉴얼 {d.scenarios.length}건{legacyExport&&<> · 계정 {s.credentials}건</>}</li>
            <li>{legacyExport?'업무 시스템 인증정보와 인증서 첨부도 포함합니다.':'인수인계서 HWPX · 일정 · 미결 · 검토 이력 · 전달·인수 기록을 함께 보관합니다. 계정 금고와 인증서 첨부는 제외합니다.'}</li>
          </ul>
          <Note tone="info">개인 AI API 키는 포함되지 않습니다. 받는 사람이 본인의 키를 직접 입력합니다.</Note>
          <Note>원본과 추출 자료가 함께 들어갑니다. 대용량 업무를 옮길 때는 저장 공간과 처리 시간을 확인하세요. 자료에 현재 개인 API 키가 발견되면 내보내기를 중단합니다.</Note>
          {unconfirmed > 0 && (
            <Note tone="warn">
              아직 확인되지 않은 항목이 있습니다: 확인 필요 {s.pending}건, 답변 검토 전 {s.answered}건, 승인되지 않은 매뉴얼 {s.unapproved}건, 비밀값 검토 필요 문서 {s.secretPending}건, 처리가 끝나지 않은 문서 {s.notReady}건. 그대로 넘기면 받는 사람에게 미확인 상태로 전달됩니다.
            </Note>
          )}
          <label className="check"><input type="checkbox" checked={legacyExport} onChange={e=>setLegacyExport(e.target.checked)} />기존 전체 이관 사용 — 업무 인증정보도 포함</label>
          <Field id="tp" label="암호 (10자 이상)"><input id="tp" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" /></Field>
          <Field id="tp2" label="암호 재입력"><input id="tp2" type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" /></Field>
          <Note tone="warn">암호를 잃어버리면 복구할 수 없습니다. 암호는 파일과 별도로 안전하게 전달하세요. 같은 이름의 기존 파일을 덮어쓰지 않습니다.</Note>
          <div><button className="btn pri" onClick={exportIt} disabled={busy !== null || documentBusy}><Busy on={busy === 'exp'}>내보내기</Busy></button></div>
        </section>
        <section className="card form">
          <h2>가져오기</h2>
          <PendingPackages selected={selectedPackage} onSelect={setSelectedPackage} disabled={busy !== null || documentBusy} />
          <Field id="ip" label="파일 암호" hint="암호를 입력한 뒤 파일 선택 창에서 .workpack 파일을 고릅니다."><input id="ip" type="password" value={ipw} onChange={(e) => setIpw(e.target.value)} autoComplete="off" /></Field>
          <div><button className="btn" onClick={importIt} disabled={busy !== null || documentBusy}><Busy on={busy === 'imp'}>가져오기</Busy></button></div>
        </section>
      </div>
      {local && <Note tone="fail">{local}</Note>}
      {msg && <Note tone={msg.tone}>{msg.text}{msg.warnings?.map((w, i) => <div key={i}>{w}</div>)}</Note>}
      <PackageComparisonPanel key={d.work.id} requestId={selectedPackage||undefined} />
    </>
  );
}

export function Settings() {
  const c = useCtx();
  const { busy, error, run } = useRun();
  const s = c.settings;
  const [draft, setDraft] = useState<Draft>(() => ({
    connectionMode:s?.connectionMode??'api',apiProvider:s?.apiProvider??'local',subscriptionProvider:s?.subscriptionProvider??'codex',reasoningEffort:s?.reasoningEffort,allowExternalAi:s?.allowExternalAi??false,
    openaiOrganizationId:s?.openaiOrganizationId??'',openaiProjectId:s?.openaiProjectId??'',anthropicWorkspaceId:s?.anthropicWorkspaceId??'',
    baseUrl: s?.baseUrl ?? '', model: s?.model ?? '', embeddingProvider: s?.embeddingProvider ?? 'local', embeddingModel: s?.embeddingModel ?? '',
    embeddingBaseUrl: s?.embeddingBaseUrl ?? '', caPath: s?.caPath ?? '', setupComplete: true, apiKey: '',
  }));
  const [msg, setMsg] = useState('');
  const save = async () => {
    setMsg('');
    const { apiKey, ...rest } = draft;
    const payload: AppSettings & { apiKey?: string } = { ...rest, setupComplete: true, apiKey: apiKey || undefined };
    const r = await run('save', () => c.api.saveSettings(payload));
    if (r) { setDraft((x) => ({ ...x, apiKey: '' })); await c.reload(); setMsg('설정을 저장했습니다.'); }
  };
  const rebuild = async () => {
    if (!c.detail) return;
    const r = await run('idx', () => c.api.rebuildIndex(c.detail!.work.id));
    if (r) { c.setDetail(r); setMsg('검색 데이터를 다시 만들었습니다.'); }
  };
  return (
    <>
      <div className="page-head"><div><h1>AI 연결 설정</h1><p className="lead">구독 또는 API 중 연결 방식을 선택하세요.</p></div></div>
      {error && <Note tone="fail">{error}</Note>}
      {msg && <Note tone="ok">{msg}</Note>}
      <OperationStatus workId={c.detail?.work.id} active={busy === 'idx'} />
      <div className="card"><AiForm draft={draft} setDraft={setDraft} hasKey={!!s?.hasApiKey} /></div>
      <div className="row">
        <button className="btn pri" onClick={save} disabled={busy !== null}><Busy on={busy === 'save'}>설정 저장</Busy></button>
        <button className="btn" onClick={rebuild} disabled={busy !== null || !c.detail}><Busy on={busy === 'idx'}>검색 데이터 다시 만들기</Busy></button>
      </div>
      <div className="card form"><h2>검색 방식</h2><SearchForm draft={draft} setDraft={setDraft} /></div>
      {c.detail && <IndexStatus detail={c.detail} />}
      <Note>문서를 검토하면 검색 데이터를 자동으로 갱신합니다. 검색 설정을 바꾼 후에는 현재 업무의 검색 데이터를 다시 만들 수 있습니다. 키 입력란을 비워 두면 같은 제공사·주소에 저장된 키만 유지합니다.</Note>
      <section className="card" aria-label="프로그램 정보"><h2>프로그램 정보</h2><p>WorkPack · 버전 {APP_VERSION}</p><p>개발자 · {APP_DEVELOPER}</p></section>
    </>
  );
}
