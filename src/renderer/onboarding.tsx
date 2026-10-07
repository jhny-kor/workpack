import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { CircleCheck, TriangleAlert, ArrowRight } from 'lucide-react';
import type { AppSettings, WorkDetail } from '../shared/contracts';
import { useCtx } from './ctx';
import { Busy, Field, Note, useRun } from './ui';
import { errMsg } from './util';
import { OperationStatus, PendingPackages } from './features';
import { AiConnectionForm } from './ai-connection-form';
import { requiresExternalConsent } from '../shared/ai-providers';

export type Draft = AppSettings & { apiKey: string };
export const AiForm = AiConnectionForm;

export function SearchForm({ draft, setDraft }: { draft: Draft; setDraft: Dispatch<SetStateAction<Draft>> }) {
  const c = useCtx();
  const { busy, error, run, invalidate } = useRun({ ignoreAfterUnmount: true, cancelOnUnmount: () => c.api.cancelOperation('settings') });
  const [result, setResult] = useState('');
  const latest = useRef(draft); latest.current = draft;
  const check = async () => {
    const snapshot = draft;
    setResult('');
    const checked = await run('embedding', () => c.api.testEmbedding({ ...snapshot, apiKey: snapshot.apiKey || undefined }));
    if (!checked || latest.current !== snapshot) return;
    setResult(checked.message);
    if (checked.ok && checked.fallback) setDraft(prior => ({ ...prior, embeddingProvider: checked.provider, embeddingModel: checked.model }));
  };
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const localCheck = c.checks.find((k) => /로컬|검색 모델/.test(k.name));
  const external = requiresExternalConsent(draft);
  useEffect(()=>{if(external&&draft.embeddingProvider!=='local')setDraft(old=>({...old,embeddingProvider:'local',embeddingModel:'Xenova/multilingual-e5-small'}));},[external,draft.embeddingProvider,setDraft]);
  useEffect(()=>{if(draft.embeddingProvider==='local'&&draft.embeddingModel!=='Xenova/multilingual-e5-small')setDraft(d=>({...d,embeddingModel:'Xenova/multilingual-e5-small'}));},[draft.embeddingProvider,draft.embeddingModel,setDraft]);
  return (
    <div className="form" style={{ maxWidth: 640 }}>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="stack">
        <legend style={{ fontWeight: 600, fontSize: 14, marginBottom: 6 }}>검색 모델</legend>
        <label className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
          <input type="radio" name="emb" checked={draft.embeddingProvider === 'local'} onChange={() => set('embeddingProvider', 'local')} />
          <span><b>이 PC의 로컬 검색 모델</b><br /><small className="sub">인터넷 없이 사용합니다.</small></span>
        </label>
        {!external && <label className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
          <input type="radio" name="emb" checked={draft.embeddingProvider === 'internal'} onChange={() => set('embeddingProvider', 'internal')} />
          <span><b>사내 검색 모델</b><br /><small className="sub">사내 API의 검색(임베딩) 모델을 사용합니다.</small></span>
        </label>}
      </fieldset>
      {draft.embeddingProvider === 'local' && localCheck && !localCheck.ready && (
        <Note tone="warn">로컬 검색 모델이 준비되지 않았습니다. {localCheck.detail} 준비되기 전에는 키워드 검색 위주로 동작할 수 있습니다.</Note>
      )}
      <Field id="em" label="검색 모델 ID" hint={draft.embeddingProvider==='local'?'앱에 동봉된 모델입니다. 사내 모델을 선택할 때만 ID를 변경합니다.':undefined}><input id="em" className="mono" readOnly={draft.embeddingProvider==='local'} value={draft.embeddingModel} onChange={(e) => set('embeddingModel', e.target.value)} spellCheck={false} /></Field>
      {draft.embeddingProvider === 'internal' && (
        <Field id="eb" label="검색 API 주소 (비우면 사내 API 주소 사용)"><input id="eb" className="mono" value={draft.embeddingBaseUrl ?? ''} onChange={(e) => set('embeddingBaseUrl', e.target.value)} spellCheck={false} /></Field>
      )}
      <Note>{external?'구독·외부 API와 별개로 동봉 로컬 모델을 사용합니다.':'사내 임베딩을 지원하지 않는 경우 동봉 로컬 모델로 전환합니다.'} 채팅 연결 검사와 별도로 검색 모델 응답을 확인합니다.</Note>
      <div><button className="btn" type="button" disabled={busy !== null} onClick={check}><Busy on={busy === 'embedding'}>검색 모델 검사</Busy></button></div>
      <OperationStatus workId="settings" active={busy === 'embedding'} onCancel={invalidate} />
      {error && <Note tone="fail">{error}</Note>}
      {result && <Note tone="info">{result}</Note>}
    </div>
  );
}

const STEPS = [
  { t: '구성요소 확인', d: '문서 변환, 글자 인식, 검색 데이터 저장소, 로컬 검색 모델' },
  { t: 'AI 연결 설정', d: '구독 로그인 또는 제공사별 API 키 연결' },
  { t: '검색 방식 선택', d: '사내 검색 모델 또는 이 PC의 로컬 검색 모델' },
  { t: '업무 시작', d: '새 업무 만들기 또는 .workpack 가져오기' },
];

export function Onboarding({ onDone, initialStep=1 }: { onDone: (d: WorkDetail | null) => void; initialStep?:number }) {
  const c = useCtx();
  const s = c.settings;
  const [step, setStep] = useState(initialStep);
  const [draft, setDraft] = useState<Draft>(() => ({
    connectionMode:s?.connectionMode??'api',apiProvider:s?.apiProvider??'local',subscriptionProvider:s?.subscriptionProvider??'codex',reasoningEffort:s?.reasoningEffort,allowExternalAi:s?.allowExternalAi??false,
    openaiOrganizationId:s?.openaiOrganizationId??'',openaiProjectId:s?.openaiProjectId??'',anthropicWorkspaceId:s?.anthropicWorkspaceId??'',
    baseUrl: s?.baseUrl ?? '', model: s?.model ?? '', embeddingProvider: s?.embeddingProvider ?? 'local', embeddingModel: s?.embeddingModel ?? '',
    embeddingBaseUrl: s?.embeddingBaseUrl ?? '', caPath: s?.caPath ?? '', setupComplete: s?.setupComplete ?? false, apiKey: '',
  }));
  const { busy, error, run } = useRun();
  const [w, setW] = useState({ title: '', purpose: '', owner: '', cycle: '' });
  const [ipw, setIpw] = useState('');
  const [selectedPackage, setSelectedPackage] = useState(c.pendingPackages[0]?.id ?? '');
  const pendingId = c.pendingPackages.at(-1)?.id;
  useEffect(() => { if (pendingId) setSelectedPackage(pendingId); }, [pendingId]);
  const [info, setInfo] = useState('');
  const [draftError, setDraftError] = useState('');
  const saves = useRef<Promise<unknown>>(Promise.resolve());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const queueSave = (value: AppSettings & { apiKey?: string }) => {
    const next = saves.current.catch(() => undefined).then(() => c.api.saveSettings(value));
    saves.current = next;
    return next;
  };
  useEffect(() => {
    const { apiKey: _apiKey, ...nonsecret } = draft;
    saveTimer.current = setTimeout(() => {
      void queueSave({ ...nonsecret, setupStep: step as 1|2|3|4 }).then(() => setDraftError(''), e => setDraftError(`설정 임시 저장 실패: ${errMsg(e)}`));
    }, 350);
    return () => clearTimeout(saveTimer.current);
  }, [draft.baseUrl, draft.model, draft.reasoningEffort, draft.embeddingProvider, draft.embeddingModel, draft.embeddingBaseUrl, draft.caPath, draft.setupComplete, draft.connectionMode, draft.apiProvider, draft.subscriptionProvider, draft.allowExternalAi, draft.openaiOrganizationId, draft.openaiProjectId, draft.anthropicWorkspaceId, step]);
  const notReady = c.checks.filter((k) => !k.ready);

  const persist = async (next: number, complete = draft.setupComplete, includeKey = true): Promise<boolean> => {
    clearTimeout(saveTimer.current);
    const { apiKey, ...rest } = draft;
    const r = await run('save', () => queueSave({ ...rest, setupStep: next as 1|2|3|4, setupComplete: complete, apiKey: includeKey ? apiKey || undefined : undefined }));
    if (r) { setDraft((x) => ({ ...x, setupComplete: complete, ...(includeKey ? { apiKey: '' } : {}) })); await c.reload(); return true; }
    return false;
  };
  const navigate = async (next: number, includeKey = true) => { await c.api.cancelOperation('settings'); if (await persist(next, draft.setupComplete, includeKey)) setStep(next); };
  const skipAi = async () => { await c.api.cancelOperation('settings'); if (await persist(3, draft.setupComplete, false)) { setDraft((x) => ({ ...x, apiKey: '' })); setStep(3); } };
  const finish = async (result: WorkDetail) => { if (await persist(4, true)) onDone(result); };
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!w.title.trim()) return;
    const r = await run('create', () => c.api.createWork({ title: w.title.trim(), purpose: w.purpose.trim(), owner: w.owner.trim(), cycle: w.cycle.trim() }));
    if (r) await finish(r);
  };
  const sample = async () => { const r = await run('sample', () => c.api.loadSampleWork()); if (r) await finish(r); };
  const imp = async () => {
    if (!ipw) { setInfo('파일 암호를 입력하세요.'); return; }
    setInfo('');
    const r = await run('imp', () => c.api.importWork(ipw, selectedPackage || undefined));
    if (r === undefined) return;
    setIpw('');
    if (r) await finish(r); else setInfo('가져오기를 취소했습니다.');
  };

  return (
    <div className="body" style={{ background: '#fff' }}>
      <aside className="ob-side">
        <div style={{ padding: '0 4px' }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: '#1D4F91' }}>처음 설정</span>
          <h2>WorkPack을 쓸 준비를 합니다</h2>
          <p className="sub" style={{ fontSize: 14, lineHeight: 1.6, marginTop: 6 }}>네 단계를 마치면 새 업무를 만들거나 받은 업무를 가져올 수 있습니다.</p>
        </div>
        <ol aria-label="설정 단계" className="stack" style={{ gap: 6 }}>
          {STEPS.map((x, i) => {
            const n = i + 1;
            const done = n < step || (n === 1 && step > 1);
            return (
              <li key={x.t} className="ob-step" aria-current={n === step ? 'step' : undefined}>
                <span className={`ob-dot${done ? ' done' : n === step ? ' cur' : ''}`} aria-hidden="true">{done ? <CircleCheck size={15} /> : n}</span>
                <div className="stack" style={{ gap: 3 }}>
                  <span style={{ fontSize: 15, fontWeight: n === step ? 700 : 600, color: n === step ? '#1D4F91' : '#344054' }}>{x.t}</span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: done ? '#17663F' : n === step ? '#1D4F91' : '#5F6B7A' }}>{done ? (n === 1 ? (notReady.length ? `확인함 · ${notReady.length}개 준비 안 됨` : '완료') : '완료') : n === step ? '지금 단계' : '대기'}</span>
                  <span className="sub" style={{ fontSize: 13, lineHeight: 1.5 }}>{x.d}</span>
                </div>
              </li>
            );
          })}
        </ol>
        <p className="sub" style={{ marginTop: 'auto', padding: '0 4px', fontSize: 13, lineHeight: 1.6 }}>모든 설정은 나중에 [설정]에서 바꿀 수 있습니다.</p>
      </aside>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <main className="ob-main">
          <div style={{ maxWidth: 760 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: '#1D4F91' }}>{step}단계 / 4단계</span>
            <h1 style={{ marginTop: 8 }}>{step === 1 ? '구성요소 확인' : STEPS[step - 1].t}</h1>
            <p className="lead">
              {step === 1 && '앱이 쓰는 구성요소가 이 PC에 준비되어 있는지 확인한 결과입니다.'}
              {step === 2 && '구독 로그인 또는 API로 AI에 연결합니다. 연결하지 않아도 문서 열기, 키워드 검색, 승인된 매뉴얼 보기는 그대로 쓸 수 있습니다.'}
              {step === 3 && '문서 검색에 쓸 모델을 고릅니다.'}
              {step === 4 && '새 업무를 만들거나, 받은 .workpack 파일을 가져옵니다.'}
            </p>
          </div>
          {error && <Note tone="fail">{error}</Note>}
          {draftError && <Note tone="warn">{draftError}</Note>}
          <small className="sub">주소·모델·현재 단계는 이 PC에 임시 저장합니다. 입력한 API 키는 [다음]을 누를 때만 암호화 저장하며, 자동 임시 저장에는 포함하지 않습니다.</small>
          {step === 1 && (
            <div className="stack" style={{ maxWidth: 640 }}>
              {c.checks.length === 0 && <Note tone="warn">구성요소 검사 결과를 받지 못했습니다. 준비 상태를 확인할 수 없습니다.</Note>}
              <ul className="card">
                {c.checks.map((k) => (
                  <li key={k.name} className="test-row">
                    {k.ready ? <CircleCheck size={18} color="#17663F" aria-hidden="true" /> : <TriangleAlert size={18} color="#8A4B00" aria-hidden="true" />}
                    <div style={{ flex: 1 }}><b style={{ fontSize: 14 }}>{k.name}</b><div className="sub" style={{ fontSize: 13 }}>{k.detail}</div></div>
                    <span style={{ fontSize: 13, fontWeight: 600, color: k.ready ? '#17663F' : '#8A4B00' }}>{k.ready ? '준비됨' : '준비 안 됨'}</span>
                  </li>
                ))}
              </ul>
              {notReady.length > 0 && <Note tone="warn">준비되지 않은 구성요소가 있습니다. 해당 기능은 제한될 수 있습니다. 계속 진행해도 되지만 준비 완료로 간주하지 않습니다.</Note>}
            </div>
          )}
          {step === 2 && <AiForm draft={draft} setDraft={setDraft} hasKey={s?.hasApiKey} />}
          {step === 3 && <SearchForm draft={draft} setDraft={setDraft} />}
          {step === 4 && (
            <div className="ob-cols">
              <form className="form" onSubmit={create} aria-label="새 업무 만들기">
                <Field id="wt" label="업무 이름"><input id="wt" value={w.title} onChange={(e) => setW({ ...w, title: e.target.value })} /></Field>
                <Field id="wp" label="업무 목적"><textarea id="wp" rows={3} value={w.purpose} onChange={(e) => setW({ ...w, purpose: e.target.value })} /></Field>
                <Field id="wo" label="담당자"><input id="wo" value={w.owner} onChange={(e) => setW({ ...w, owner: e.target.value })} /></Field>
                <Field id="wc" label="주기"><input id="wc" value={w.cycle} onChange={(e) => setW({ ...w, cycle: e.target.value })} /></Field>
                <div className="row">
                  <button className="btn pri" type="submit" disabled={busy !== null || !w.title.trim()}><Busy on={busy === 'create'}>새 업무 만들기</Busy></button>
                  <button className="btn" type="button" onClick={sample} disabled={busy !== null}><Busy on={busy === 'sample'}>예시 업무 불러오기</Busy></button>
                </div>
              </form>
              <section className="card form" aria-label="업무 가져오기">
                <h2>.workpack 가져오기</h2>
                <PendingPackages selected={selectedPackage} onSelect={setSelectedPackage} disabled={busy !== null} />
                <Field id="ipw" label="파일 암호" hint="암호를 입력한 뒤 파일 선택 창에서 파일을 고릅니다."><input id="ipw" type="password" value={ipw} onChange={(e) => setIpw(e.target.value)} autoComplete="off" /></Field>
                {info && <Note>{info}</Note>}
                <OperationStatus active={busy === 'imp'} />
                <div><button className="btn" onClick={imp} disabled={busy !== null}><Busy on={busy === 'imp'}>가져오기</Busy></button></div>
              </section>
            </div>
          )}
        </main>
        <div className="ob-foot">
          <button className="btn" onClick={() => navigate(Math.max(1, step - 1), false)} disabled={step === 1 || busy !== null}>이전</button>
          <div className="row">
            {step === 2 && <button className="btn ghost" disabled={busy !== null} onClick={skipAi}>AI 없이 계속하기</button>}
            {step === 1 && <button className="btn pri" disabled={busy !== null} onClick={() => navigate(2, false)}>다음: AI 연결 설정<ArrowRight size={16} aria-hidden="true" /></button>}
            {step === 2 && <button className="btn pri" disabled={busy !== null} onClick={() => navigate(3)}>다음: 검색 방식 선택<ArrowRight size={16} aria-hidden="true" /></button>}
            {step === 3 && <button className="btn pri" onClick={() => navigate(4)} disabled={busy !== null}><Busy on={busy === 'save'}>다음: 업무 시작</Busy></button>}
          </div>
        </div>
      </div>
    </div>
  );
}
