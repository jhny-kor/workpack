import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { CircleCheck, Eye, EyeOff, LoaderCircle, Building2, ChevronRight, RefreshCw } from 'lucide-react';
import openaiIcon from './assets/providers/openai.png';
import anthropicIcon from './assets/providers/anthropic.png';
import googleIcon from './assets/providers/google.ico';
import type { ApiProvider, ReasoningEffort, SubscriptionModelOption, SubscriptionProvider, SubscriptionStatus } from '../shared/contracts';
import { API_PROVIDERS, apiBaseUrl, apiProvider, requiresExternalConsent, subscriptionMode } from '../shared/ai-providers';
import type { Draft } from './onboarding';
import { useCtx } from './ctx';
import { Busy, Field, Note } from './ui';
import { OperationStatus } from './features';
import { errMsg } from './util';

const SUBSCRIPTIONS = [{ id: 'codex', label: 'Codex' }, { id: 'claude-code', label: 'Claude Code' }] as const;
const PROVIDER_ICONS = { openai: openaiIcon, anthropic: anthropicIcon, google: googleIcon };
const EFFORT_LABELS: Record<ReasoningEffort,string> = { none:'없음',minimal:'최소',low:'낮음',medium:'보통',high:'높음',xhigh:'매우 높음',max:'최대',ultra:'최상' };

export function AiConnectionForm({ draft, setDraft, hasKey }: { draft: Draft; setDraft: Dispatch<SetStateAction<Draft>>; hasKey?: boolean }) {
  const c = useCtx();
  const [show, setShow] = useState(false);
  const [state, setState] = useState<'idle'|'run'|'ok'|'fail'>('idle');
  const [message, setMessage] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [subscriptionOptions, setSubscriptionOptions] = useState<SubscriptionModelOption[]>([]);
  const [modelState, setModelState] = useState<'idle'|'run'|'ok'|'fail'>('idle');
  const [modelMessage, setModelMessage] = useState('');
  const modelGeneration = useRef(0);
  const [statuses, setStatuses] = useState<Partial<Record<SubscriptionProvider,SubscriptionStatus>>>({});
  const [loginBusy, setLoginBusy] = useState<SubscriptionProvider | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const generation = useRef(0);
  const running = useRef(false);
  const loginGeneration = useRef(0);
  const subscription = subscriptionMode(draft);
  const provider = apiProvider(draft);
  const info = API_PROVIDERS[provider];
  const saved = c.settings;
  const savedKey = hasKey && saved && !subscriptionMode(saved) && !subscription && apiProvider(saved) === provider && apiBaseUrl(saved) === apiBaseUrl(draft);
  const set = <K extends keyof Draft>(key:K,value:Draft[K]) => setDraft(old => ({...old,[key]:value}));
  const selectedModel = subscriptionOptions.find(option=>option.id===draft.model);
  const chooseModel = (model:string) => setDraft(old=>({...old,model,reasoningEffort:undefined}));
  useEffect(() => { generation.current++; setState('idle'); setMessage(''); }, [draft.baseUrl,draft.model,draft.reasoningEffort,draft.apiKey,draft.caPath,draft.connectionMode,draft.apiProvider,draft.subscriptionProvider,draft.allowExternalAi,draft.openaiOrganizationId,draft.openaiProjectId,draft.anthropicWorkspaceId]);
  useEffect(() => { modelGeneration.current++; setModelState('idle'); setModelMessage(''); setModels([]); setSubscriptionOptions([]); }, [draft.baseUrl,draft.apiKey,draft.caPath,draft.connectionMode,draft.apiProvider,draft.subscriptionProvider,draft.allowExternalAi,draft.openaiOrganizationId,draft.openaiProjectId,draft.anthropicWorkspaceId]);
  useEffect(() => () => { generation.current++; modelGeneration.current++; loginGeneration.current++; if(running.current) void c.api.cancelOperation('settings').catch(() => undefined); }, [c.api]);
  useEffect(() => { if(!subscription) return; let live = true; setStatusBusy(true); void Promise.all(SUBSCRIPTIONS.map(async item => [item.id,await c.api.subscriptionStatus(item.id)] as const)).then(entries => { if(live) setStatuses(Object.fromEntries(entries)); },error => { if(live) setMessage(errMsg(error)); }).finally(() => { if(live) setStatusBusy(false); }); return () => { live = false; }; }, [c.api,subscription]);
  const chooseProvider = (next:ApiProvider) => { if(next===provider) return; setShow(false); setDraft(old => ({...old,apiProvider:next,apiKey:'',baseUrl:'',model:'',reasoningEffort:undefined,caPath:'',allowExternalAi:false,openaiOrganizationId:'',openaiProjectId:'',anthropicWorkspaceId:''})); };
  const chooseMode = (mode:'api'|'subscription') => { loginGeneration.current++; setDraft(old => ({...old,connectionMode:mode,apiKey:'',model:old.connectionMode===mode?old.model:'',reasoningEffort:old.connectionMode===mode?old.reasoningEffort:undefined,subscriptionProvider:old.subscriptionProvider??'codex'})); };
  const chooseSubscription = (next:SubscriptionProvider) => { if(next===(draft.subscriptionProvider??'codex')) return; setDraft(old=>({...old,subscriptionProvider:next,model:'',reasoningEffort:undefined})); };
  const login = async (next:SubscriptionProvider) => { const token=++loginGeneration.current; running.current=true; chooseSubscription(next); setLoginBusy(next); setMessage(''); try { const status=await c.api.loginSubscription(next); if(token!==loginGeneration.current) return; setStatuses(old=>({...old,[next]:status})); setMessage(status.message); } catch(error) { if(token===loginGeneration.current) setMessage(errMsg(error)); } finally { running.current=false; if(token===loginGeneration.current) setLoginBusy(null); } };
  const refresh = async () => { setStatusBusy(true); try { const entries=await Promise.all(SUBSCRIPTIONS.map(async item=>[item.id,await c.api.subscriptionStatus(item.id)] as const)); setStatuses(Object.fromEntries(entries)); } catch(error) { setMessage(errMsg(error)); } finally { setStatusBusy(false); } };
  const test = async () => { const token=++generation.current; running.current=true; setState('run'); setMessage(''); try { const {apiKey,...rest}=draft; const result=await c.api.testConnection({...rest,apiKey:apiKey||undefined}); if(token!==generation.current) return; setState(result.ok?'ok':'fail'); setMessage(result.message); if(!subscription) setModels(result.models); } catch(error) { if(token===generation.current) { setState('fail'); setMessage(errMsg(error)); } } finally { running.current=false; await c.reload(); } };
  const getSubscriptionModels = async () => {
    const token=++modelGeneration.current; running.current=true; setModelState('run'); setModelMessage('');
    try {
      const result=await c.api.subscriptionModels(draft.subscriptionProvider??'codex');
      if(token!==modelGeneration.current) return;
      setModels(result.models); setSubscriptionOptions(result.options);
      setDraft(old=>old.reasoningEffort&&!result.options.find(option=>option.id===old.model)?.effortLevels.includes(old.reasoningEffort)?{...old,reasoningEffort:undefined}:old);
      setModelState('ok');
      setModelMessage(c.preview?'미리보기: 합성 구독 모델 목록입니다. 실제 로그인·모델 조회·답변 생성은 하지 않았습니다.':`${result.source==='cli-catalog'?'CLI 모델 카탈로그':result.source==='official-models'?'공식 모델 버전·별칭':'공식 모델 별칭'} · ${result.models.length}개. ${result.message} 목록에 있어도 계정 사용 가능 여부는 미확인입니다. 선택 후 연결 테스트로 실제 응답을 확인하세요.`);
    } catch(error) { if(token===modelGeneration.current) { setModelState('fail'); setModelMessage(errMsg(error)); } }
    finally { running.current=false; }
  };
  const getModels = async () => { const token=++modelGeneration.current; running.current=true; setModelState('run'); setModelMessage(''); try { const {apiKey,...rest}=draft; const result=await c.api.getModels({...rest,apiKey:apiKey||undefined}); if(token!==modelGeneration.current) return; setModels(result.models); setModelState('ok'); setModelMessage(c.preview?'미리보기: 예시 모델 목록입니다. 실제 API 조회나 답변 생성은 하지 않았습니다.':`모델 목록 조회 완료 · ${result.models.length}개. 목록 조회는 답변 생성 성공을 의미하지 않습니다.`); } catch(error) { if(token===modelGeneration.current) { setModelState('fail'); setModelMessage(errMsg(error)); } } finally { running.current=false; } };
  const external = requiresExternalConsent(draft);
  const blocked = state==='run'||modelState==='run'||loginBusy!==null;
  const apiReady = !!apiBaseUrl(draft) && (provider==='local'||!!draft.apiKey.trim()||!!savedKey) && (!external||draft.allowExternalAi===true);
  return <section className="ai-connection" aria-label="AI 연결 설정">
    <div className="ai-tabs" role="tablist" aria-label="AI 연결 방식">
      <button type="button" role="tab" aria-selected={subscription} disabled={blocked} onClick={()=>chooseMode('subscription')}>구독 로그인</button>
      <button type="button" role="tab" aria-selected={!subscription} disabled={blocked} onClick={()=>chooseMode('api')}>API 키 입력</button>
    </div>
    {subscription ? <div className="stack">
      <div className="row" style={{justifyContent:'space-between'}}><h2>로그인할 서비스 선택</h2><button type="button" className="btn sm" disabled={blocked||statusBusy} onClick={refresh}><RefreshCw size={15} aria-hidden="true"/>로그인 상태 확인</button></div>
      <div className="subscription-list" role="group" aria-label="구독 서비스">
        {SUBSCRIPTIONS.map(item => { const status=statuses[item.id]; return <div className="subscription-row" key={item.id}>
          <label className="subscription-choice"><input type="radio" name="subscription-provider" disabled={blocked} checked={(draft.subscriptionProvider??'codex')===item.id} onChange={()=>chooseSubscription(item.id)}/><span className="provider-icon"><img src={item.id==='codex'?openaiIcon:anthropicIcon} alt=""/></span><span><b>{item.label}</b><small>이 PC의 {item.label} CLI를 통해 공식 로그인합니다.</small></span></label>
          <span className={`badge ${status?.authenticated?'ok':'info'}`}>{statusBusy?'확인 중':c.preview?'미리보기 · 미확인':status?.authenticated?'로그인 확인됨':status?.installed?'로그인 전':status?'CLI 미설치':'미확인'}</span>
          <button type="button" className={`btn ${item.id===(draft.subscriptionProvider??'codex')?'pri':''}`} disabled={blocked||!draft.allowExternalAi} onClick={()=>login(item.id)}><Busy on={loginBusy===item.id}>{item.label} 로그인</Busy></button>
          {status && <small className="subscription-status">{status.message}</small>}
        </div>; })}
      </div>
      <Note tone="info"><b>WorkPack은 비밀번호를 직접 받지 않습니다.</b> 서비스의 공식 로그인에서 인증합니다. CLI는 이 PC에 별도로 설치되어 있어야 하며, 로그인 후 상태를 다시 확인하세요.</Note>
      <div><button type="button" className="btn" disabled={blocked||!draft.allowExternalAi} onClick={getSubscriptionModels}><Busy on={modelState==='run'}>{modelState==='run'?'구독 모델 목록 조회 중…':'구독 모델 목록 조회'}</Busy></button></div>
      {modelMessage && <Note tone={modelState==='fail'?'fail':'info'}>{modelMessage}</Note>}
      <Field id="subscriptionModelChoice" label="구독 채팅 모델 선택" hint="목록 조회 후 상세 버전 또는 최신 모델 별칭을 선택하세요. 계정 사용 가능 여부는 연결 테스트로 확인합니다."><select id="subscriptionModelChoice" disabled={blocked} value={selectedModel?.id??(draft.model?'custom':'')} onChange={event=>{if(event.target.value!=='custom')chooseModel(event.target.value);}}><option value="">CLI 기본 모델 (자동)</option>{subscriptionOptions.map(option=><option key={option.id} value={option.id}>{option.label} · {option.id}</option>)}{draft.model&&!selectedModel&&<option value="custom">직접 입력 · {draft.model}</option>}</select></Field>
      <Field id="subscriptionModel" label="구독 채팅 모델 ID (선택)" hint="직접 입력도 가능합니다. 비우면 CLI 기본 모델을 사용합니다."><input id="subscriptionModel" className="mono" disabled={blocked} list="subscription-model-list" value={draft.model} placeholder="비우면 CLI 기본 모델" onChange={event=>chooseModel(event.target.value)} spellCheck={false}/><datalist id="subscription-model-list">{models.map(model=><option key={model} value={model}/>)}</datalist></Field>
      <Field id="reasoningEffort" label="추론 수준" hint={selectedModel?.effortLevels.length?`선택한 모델에서 확인된 수준만 표시합니다. 자동은 CLI 기본값${selectedModel.defaultEffort?` (${EFFORT_LABELS[selectedModel.defaultEffort]})`:''}을 사용하며 높은 수준은 응답 시간·사용량이 늘 수 있습니다.`:'모델 목록에서 지원 범위가 확인된 모델을 선택하면 추론 수준을 지정할 수 있습니다. 기본·미확인 모델은 자동만 사용합니다.'}><select id="reasoningEffort" disabled={blocked||!selectedModel?.effortLevels.length} value={draft.reasoningEffort??''} onChange={event=>set('reasoningEffort',event.target.value?event.target.value as ReasoningEffort:undefined)}><option value="">자동 (CLI 기본값)</option>{selectedModel?.effortLevels.map(effort=><option key={effort} value={effort}>{EFFORT_LABELS[effort]} · {effort}</option>)}</select></Field>
      {draft.reasoningEffort&&!selectedModel && <small className="sub">저장된 추론 수준: {EFFORT_LABELS[draft.reasoningEffort]} · {draft.reasoningEffort}. 모델 목록을 조회해 지원 범위를 다시 확인하세요. 저장된 값은 조회 전까지 유지됩니다.</small>}
      <small className="sub">연결 테스트는 선택한 모델 하나에만 실제 요청을 보냅니다. 구독 사용량이 차감될 수 있으며, 계정의 추가 사용·크레딧 설정과 모델별 이용 조건을 확인하세요.</small>
      <details className="ai-advanced"><summary>API로 연결하려면</summary><p className="sub">[API 키 입력]에서 제공사를 선택하면 필요한 입력란만 표시됩니다.</p><input disabled placeholder="예: 발급받은 API 키 입력" aria-label="API 입력 예시"/></details>
    </div> : <div className="ai-provider-layout">
      <section className="ai-provider-list" aria-label="AI 제공사"><h2>AI 제공사</h2>{(Object.keys(API_PROVIDERS) as ApiProvider[]).map(item=><button type="button" key={item} className="ai-provider" aria-pressed={provider===item} disabled={blocked} onClick={()=>chooseProvider(item)}>{item==='local'?<Building2 size={23} aria-hidden="true"/>:<img className="api-provider-icon" src={PROVIDER_ICONS[item]} alt=""/>}<span>{API_PROVIDERS[item].label}</span><ChevronRight size={17} aria-hidden="true"/></button>)}</section>
      <section className="ai-provider-form form" aria-label={`${info.label} API 설정`}>
        <div><h2>{info.label}{provider==='local'?' 서버 연결':' API'}</h2><p className="sub">{provider==='local'?'사내 Qwen·LM Studio 등 OpenAI 호환 서버에 연결합니다.':'인증 헤더와 요청 규격은 WorkPack이 자동으로 맞춥니다.'}</p></div>
        {provider==='local' && <Field id="apiUrl" label="사내 API 주소" hint="사내 또는 로컬 서버의 OpenAI 호환 기본 주소를 입력하세요. 일반적으로 /v1까지 포함합니다."><input id="apiUrl" disabled={blocked} className="mono" value={draft.baseUrl} placeholder="예: http://localhost:1234/v1" onChange={event=>set('baseUrl',event.target.value)} spellCheck={false}/></Field>}
        <div className="fld"><label htmlFor="apiKey">{provider==='local'?'개인 API 키':'API 키'}{provider==='local'?' (선택)':''}</label><div className="row ai-secret"><input id="apiKey" className="mono in" disabled={blocked} type={show?'text':'password'} value={draft.apiKey} placeholder={savedKey?'저장된 키 유지 · 변경하려면 새 키 입력':info.keyExample} onChange={event=>set('apiKey',event.target.value)} autoComplete="off" spellCheck={false}/><button type="button" className="btn" aria-label={show?'API 키 숨기기':'API 키 표시'} onClick={()=>setShow(old=>!old)}>{show?<EyeOff size={16} aria-hidden="true"/>:<Eye size={16} aria-hidden="true"/>}</button></div>{savedKey && <small>저장된 키가 있습니다. 비우면 같은 제공사·주소의 키만 유지합니다.</small>}</div>
        {provider==='google' && <Note tone="info">Google AI Studio에서 Gemini API 키를 발급받으세요. 키의 API 제한·사용 권한을 확인하세요. 이 설정은 Vertex AI용이 아닙니다.</Note>}
        <div><button type="button" className="btn" disabled={blocked||!apiReady} onClick={getModels}><Busy on={modelState==='run'}>{modelState==='run'?'모델 목록 조회 중…':'모델 목록 조회'}</Busy></button><small className="sub"> 모델 ID 없이 조회할 수 있습니다. 외부 API는 키 입력과 전송 동의가 필요합니다.</small></div>
        {modelMessage && <Note tone={modelState==='fail'?'fail':'info'}>{modelMessage}</Note>}
        <Field id="model" label="채팅 모델 ID" hint="모델 목록을 먼저 조회한 뒤 선택하거나 사용 가능한 모델 ID를 직접 입력하세요."><input id="model" className="mono" disabled={blocked} list="model-list" value={draft.model} placeholder={info.modelExample} onChange={event=>set('model',event.target.value)} spellCheck={false}/><datalist id="model-list">{models.map(model=><option key={model} value={model}/>)}</datalist></Field>
        <details className="ai-advanced"><summary>고급 설정 · API 주소 및 계정 ID</summary><div className="form">
          {provider!=='local' && <Field id="apiUrl" label="API 주소 (선택)" hint="비우면 제공사의 기본 주소를 사용합니다."><input id="apiUrl" className="mono" disabled={blocked} value={draft.baseUrl} placeholder={info.baseUrl} onChange={event=>set('baseUrl',event.target.value)} spellCheck={false}/></Field>}
          {provider==='openai' && <><Field id="organization" label="조직 ID (선택)" hint="여러 조직을 사용하거나 계정에서 지정하도록 안내받은 경우만 입력하세요."><input id="organization" disabled={blocked} value={draft.openaiOrganizationId??''} placeholder="예: org-…" onChange={event=>set('openaiOrganizationId',event.target.value)} spellCheck={false}/></Field><Field id="project" label="프로젝트 ID (선택)" hint="사용할 OpenAI 프로젝트를 명시해야 하는 경우만 입력하세요."><input id="project" disabled={blocked} value={draft.openaiProjectId??''} placeholder="예: proj_…" onChange={event=>set('openaiProjectId',event.target.value)} spellCheck={false}/></Field></>}
          {provider==='anthropic' && <Field id="workspace" label="워크스페이스 ID (선택)" hint="일반 키는 비워 둡니다. 여러 워크스페이스를 지원하는 키에만 대상 ID를 입력하세요."><input id="workspace" disabled={blocked} value={draft.anthropicWorkspaceId??''} placeholder="예: wrkspc_…" onChange={event=>set('anthropicWorkspaceId',event.target.value)} spellCheck={false}/></Field>}
          <Field id="ca" label="회사 인증서 경로 (선택)" hint="인증서가 필요한 서버에만 입력하세요."><input id="ca" className="mono" disabled={blocked} value={draft.caPath??''} placeholder="예: C:\인증서\company-ca.pem" onChange={event=>set('caPath',event.target.value)} spellCheck={false}/></Field>
        </div></details>
        <Note tone="info">회색 예시는 입력 안내이며 실제 값이 아닙니다. 개인 API 키는 이 PC에만 암호화 저장하고 업무 이관 파일에 포함하지 않습니다.</Note>
      </section>
    </div>}
    {external && <label className="ai-consent"><input type="checkbox" checked={draft.allowExternalAi===true} disabled={blocked} onChange={event=>set('allowExternalAi',event.target.checked)}/><span><b>외부 AI로 질문과 선택한 문서 근거를 전송하는 데 동의합니다.</b><small>업무 자료의 반출 정책을 확인하세요. 다른 제공사로 자동 전환하지 않습니다.</small></span></label>}
    <div className="ai-test-bar"><span className="sub">연결 테스트는 실제 답변 생성을 확인합니다. 검색용 임베딩은 별도로 설정합니다.</span><button type="button" className="btn pri" onClick={test} disabled={blocked||(external&&!draft.allowExternalAi)||(!subscription&&(!draft.model.trim()||!apiReady))}><Busy on={state==='run'}>{state==='run'?<LoaderCircle size={16} className="spin" aria-hidden="true"/>:state==='ok'?<CircleCheck size={16} aria-hidden="true"/>:null}{state==='run'?'테스트 중…':state==='fail'?'다시 시도':'연결 테스트'}</Busy></button></div>
    <OperationStatus workId="settings" active={state==='run'||modelState==='run'||loginBusy!==null} onCancel={()=>{generation.current++;modelGeneration.current++;loginGeneration.current++;setLoginBusy(null);setModelState('idle');setState('fail');setMessage('연결 작업을 취소했습니다. 다시 시도할 수 있습니다.');}}/>
    {message && <Note tone={state==='ok'?'ok':state==='fail'?'fail':'info'}>{message}</Note>}
  </section>;
}
