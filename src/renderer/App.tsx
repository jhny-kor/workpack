import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { CircleCheck, Menu, TriangleAlert, X } from 'lucide-react';
import type { WorkspaceRole } from '../shared/continuity';
import { NavIcon, type NavIconName, type NavColor } from './nav-icon';
import { HandoverScreen, CalendarScreen, MilestonesScreen, ReceiverScreen } from './continuity-screens';
import type { Bootstrap, WorkDetail } from '../shared/contracts';
import { APP_DEVELOPER } from '../shared/app-info';
import { aiConfigured, apiProvider, API_PROVIDERS, subscriptionMode } from '../shared/ai-providers';
import { CtxR, type Ctx, type View } from './ctx';
import { errMsg, resolveApi } from './util';
import { Note } from './ui';
import { Home, SearchScreen, Docs, Confirm } from './screens1';
import { Manual, Vault, Transfer, Settings } from './screens2';
import { Onboarding } from './onboarding';

const NAV: { group: string; items: { v: View; label: string; icon: NavIconName; color: NavColor }[] }[] = [
  { group: '인수인계 작업 공간', items: [
    { v: 'home', label: '업무 홈', icon: 'home', color: 'blue' },
    { v: 'docs', label: '업무 자료', icon: 'folder', color: 'teal' },
    { v: 'handover', label: '인수인계서', icon: 'doc', color: 'violet' },
    { v: 'calendar', label: '업무 달력', icon: 'calendar', color: 'orange' },
    { v: 'milestones', label: '마일스톤', icon: 'flag', color: 'rose' },
    { v: 'receiver', label: '이어받은 업무', icon: 'handoff', color: 'cyan' },
  ] },
  { group: '자료 활용·관리', items: [
    { v: 'search', label: '검색·질문', icon: 'search', color: 'blue' },
    { v: 'manual', label: '상황별 매뉴얼', icon: 'manual', color: 'violet' },
    { v: 'confirm', label: '추가 확인', icon: 'question', color: 'orange' },
    { v: 'vault', label: '계정·인증정보', icon: 'key', color: 'slate' },
    { v: 'transfer', label: '업무 이관', icon: 'package', color: 'cyan' },
  ] },
];

export default function App() {
  const [{ api, preview }] = useState(resolveApi);
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [detail, setDetailRaw] = useState<WorkDetail | null>(null);
  const [view, setView] = useState<View>('home');
  const [role, setRoleRaw] = useState<WorkspaceRole>(() => { try { return localStorage.getItem('workpack-workspace-role') === 'receiver' ? 'receiver' : 'sender'; } catch { return 'sender'; } });
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [sampleLoading, setSampleLoading] = useState(false);
  const setRole = useCallback((next: WorkspaceRole) => { setRoleRaw(next); try { localStorage.setItem('workpack-workspace-role', next); } catch { /* Role remains available for this run. */ } }, []);
  const [onboard, setOnboard] = useState(false);
  const [onboardingStart, setOnboardingStart] = useState(1);
  const [error, setError] = useState('');
  const [manualFilter, setManualFilter] = useState('');
  const [focusConfirm, setFocusConfirm] = useState('');
  const [focusDoc, setFocusDoc] = useState('');
  const [focusScenario, setFocusScenario] = useState('');
  const [loading, setLoading] = useState(true);
  const [folderChanges,setFolderChanges]=useState(0);
  const activeWork = useRef<string | null>(null);
  const knownWorks = useRef(new Set<string>());
  const deletedWorks = useRef(new Set<string>());
  const selection = useRef(0);

  const load = useCallback(async (): Promise<Bootstrap | null> => {
    try {
      const b = await api.bootstrap();
      b.works = b.works.filter(work => !deletedWorks.current.has(work.id));
      b.works.forEach(w => knownWorks.current.add(w.id));
      setBoot(b);
      setError('');
      return b;
    } catch (e) {
      setError(errMsg(e));
      return null;
    }
  }, [api]);

  const selectWork = useCallback(async (id: string) => {
    if (deletedWorks.current.has(id)) return;
    const token = ++selection.current;
    activeWork.current = id;
    try {
      const next = await api.getWork(id);
      if (selection.current !== token || activeWork.current !== id) return;
      setDetailRaw(next);
      setError('');
    } catch (e) {
      if (selection.current === token) setError(errMsg(e));
    }
  }, [api]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const b = await load();
      if (!alive) return;
      if (b) {
        if (b.works.length === 0 || !b.settings.setupComplete) { setOnboardingStart(b.settings.setupComplete ? 4 : b.settings.setupStep ?? 1); setOnboard(true); }
        else if (b.pendingPackages?.length) setView('transfer');
        if (b.works.length > 0) await selectWork(b.works[0].id);
      }
      setLoading(false);
    })();
    return () => { alive = false; };
  }, [load, selectWork]);

  useEffect(() => window.workpackEvents?.onPackageOpen(request => {
    setBoot(prior => prior ? { ...prior, pendingPackages: [...(prior.pendingPackages ?? []).filter(item => item.id !== request.id), request] } : prior);
    setView('transfer');
  }), []);

  const monitoredWorkId=detail?.work.id,monitoredRevision=detail?.work.revision;
  useEffect(()=>{
    if(!monitoredWorkId)return;
    let alive=true,running=false;
    const scan=async()=>{if(running)return;running=true;try{const monitors=await api.scanFolderMonitors(monitoredWorkId);if(alive)setFolderChanges(monitors.reduce((count,monitor)=>count+monitor.changes.length,0));}catch{/* 문서함에서 연결·권한 오류를 확인할 수 있습니다. */}finally{running=false;}};
    setFolderChanges(0);void scan();const timer=window.setInterval(()=>{void scan();},30_000);
    return ()=>{alive=false;window.clearInterval(timer);};
  },[api,monitoredWorkId,monitoredRevision]);

  const setDetail = useCallback((d: WorkDetail) => {
    if (deletedWorks.current.has(d.work.id)) return;
    const differentExistingWork = knownWorks.current.has(d.work.id) && activeWork.current !== null && activeWork.current !== d.work.id;
    knownWorks.current.add(d.work.id);
    if (!differentExistingWork) {
      activeWork.current = d.work.id;
      selection.current++;
      setDetailRaw(prior => prior?.work.id === d.work.id && prior.work.revision > d.work.revision ? prior : d);
    }
    setBoot((b) => (b ? { ...b, works: b.works.some((w) => w.id === d.work.id) ? b.works.map((w) => (w.id === d.work.id ? d.work : w)) : [...b.works, d.work] } : b));
  }, []);

  const removeWork = useCallback(async (id: string) => {
    deletedWorks.current.add(id);
    setBoot(prior => prior ? { ...prior, works: prior.works.filter(work => work.id !== id) } : prior);
    if (activeWork.current !== id) return;
    selection.current++;
    activeWork.current = null;
    setOnboardingStart(4);
    setDetailRaw(null);
    setFocusDoc('');setFocusScenario('');setFocusConfirm('');setManualFilter('');setView('home');
    const next = await load();
    if (next?.works.length) await selectWork(next.works[0].id);
    else { setOnboardingStart(4);setOnboard(true); }
  }, [load, selectWork]);

  const ctx: Ctx = useMemo(() => ({
    api, role, setRole, preview, settings: boot?.settings ?? null, checks: boot?.checks ?? [], pendingPackages: boot?.pendingPackages ?? [], works: boot?.works ?? [], detail, setDetail, selectWork, removeWork,
    reload: async () => { await load(); }, view, go: (v) => { if (!detail || activeWork.current === detail.work.id) setView(v); setNavigationOpen(false); }, manualFilter, setManualFilter, focusConfirm, setFocusConfirm, focusDoc, setFocusDoc, focusScenario, setFocusScenario,
  }), [api, role, setRole, preview, boot, detail, setDetail, selectWork, removeWork, load, view, manualFilter, focusConfirm, focusDoc, focusScenario]);

  const banner = boot?.demoMode ? <div className="preview-banner" role="status"><span>실제 구독 연결 데모 · 임시 업무 프로필</span><span style={{fontWeight:400}}>이 PC의 공식 CLI 계정을 사용합니다. 연결 테스트는 실제 요청이며 구독 사용량·추가 크레딧을 소모할 수 있습니다. 기존 업무 DB는 변경하지 않습니다.</span></div> : preview && (
    <div className="preview-banner" role="status">
      <span>디자인 미리보기 · 예시 데이터</span>
      <span style={{ fontWeight: 400 }}>Electron 연결이 없어 합성 데이터만 표시합니다. 실제 AI 연결·파일 저장은 수행되지 않습니다.</span>
      <button className="btn sm" onClick={() => { setOnboardingStart(1); setOnboard((v) => !v); }}>{onboard ? '업무 화면 보기' : '첫 실행 화면 보기'}</button>
    </div>
  );

  if (loading) return <div className="shell">{banner}<p style={{ padding: 24 }} role="status">불러오는 중입니다…</p></div>;
  if (!boot && error) return <main style={{padding:32}}><h1>앱을 시작하지 못했습니다</h1><Note tone="fail">{error}</Note><button className="btn" onClick={() => window.location.reload()}>다시 시작</button></main>;

  if (onboard || !detail) {
    return (
      <CtxR.Provider value={ctx}>
        <div className="shell">
          {banner}
          <div className="titlebar"><img className="logo" src="./workpack-icon.png" alt="" /><b>WorkPack</b><span className="sub">/</span><span className="titlebar-context">처음 설정</span><small className="developer-credit">개발자 · {APP_DEVELOPER}</small></div>
          {error && <div style={{ padding: '8px 14px' }}><Note tone="fail">{error}</Note></div>}
          <Onboarding initialStep={onboardingStart} onDone={(d) => { if (d) { activeWork.current = d.work.id; setDetail(d); } void load().then(next => { setView(next?.pendingPackages?.length ? 'transfer' : 'home'); }); setOnboard(false); }} />
        </div>
      </CtxR.Provider>
    );
  }

  const s = boot?.settings;
  const processing = detail.documents.filter((d) => d.status === 'pending' || d.status === 'processing').length;
  const pending = detail.confirmations.filter((c) => c.status === 'pending').length;
  const configured = !!(s && aiConfigured(s));
  const aiLabel = s && subscriptionMode(s) ? s.subscriptionProvider === 'claude-code' ? 'Claude Code' : 'Codex' : s && apiProvider(s) !== 'local' ? API_PROVIDERS[apiProvider(s)].label : '사내 AI';
  const connectionState = s?.connectionCheck?.state ?? 'unverified';
  const connected = configured && connectionState === 'verified';
  const screens: Record<View, ReactElement> = {
    home: <Home />, handover: <HandoverScreen />, calendar: <CalendarScreen />, milestones: <MilestonesScreen />, receiver: <ReceiverScreen />, search: <SearchScreen />, docs: <Docs />, confirm: <Confirm />, manual: <Manual />, vault: <Vault />, transfer: <Transfer />, settings: <Settings />,
  };

  return (
    <CtxR.Provider value={ctx} key={detail.work.id}>
      <div className="shell">
        {banner}
        <header className="titlebar workspace-titlebar"><button className="menu-toggle" aria-label={navigationOpen ? '메뉴 닫기' : '메뉴 열기'} aria-expanded={navigationOpen} onClick={() => setNavigationOpen(value => !value)}>{navigationOpen ? <X size={20} /> : <Menu size={20} />}</button><img className="logo" src="./workpack-icon.png" alt="" /><b>WorkPack</b><span className="sub">/</span><span className="titlebar-context">{detail.work.title}</span><div className="role-switch" role="group" aria-label="업무 보기 역할"><button aria-pressed={role === 'sender'} onClick={() => setRole('sender')}>인계자</button><button aria-pressed={role === 'receiver'} onClick={() => setRole('receiver')}>후임자</button></div><small className="developer-credit">개발자 · {APP_DEVELOPER}</small></header>
        <div className="body">
          <nav className="nav" data-open={navigationOpen} aria-label="주 메뉴">
            <div className="work-select">
              <span id="ws">현재 업무</span>
              <select aria-labelledby="ws" value={detail.work.id} onChange={(e) => { void selectWork(e.target.value); }}>
                {ctx.works.map((w) => <option key={w.id} value={w.id}>{w.title}</option>)}
              </select>
              <button className="btn sm" style={{marginTop:8}} onClick={()=>{setOnboardingStart(4);setOnboard(true);}}>새 업무 / 가져오기</button>
              <button className="btn sm sample-load" disabled={sampleLoading} onClick={() => { setSampleLoading(true); void api.loadContinuitySample().then(next => { setDetail(next); setView('home'); setNavigationOpen(false); }).catch(e => setError(errMsg(e))).finally(() => setSampleLoading(false)); }}>{sampleLoading ? '예시를 불러오는 중…' : '원격협진 예시 불러오기'}</button>
            </div>
            {NAV.map((g) => (
              <div key={g.group}>
                <div className="nav-group">{g.group}</div>
                {g.items.map((it) => (
                  <button key={it.v} className="nav-item" aria-label={it.label} aria-current={view === it.v ? 'page' : undefined} onClick={() => { setView(it.v); setNavigationOpen(false); }}>
                    <NavIcon name={it.icon} color={it.color} />
                    <span className="grow">{it.label}</span>
                    {it.v === 'docs' && processing > 0 && <span className="badge info">처리 중 {processing}</span>}
                    {it.v === 'docs' && folderChanges > 0 && <span className="badge warn" aria-label="연결 폴더 변경">변경 {folderChanges}</span>}
                    {it.v === 'confirm' && pending > 0 && <span className="badge warn">확인 필요 {pending}</span>}
                  </button>
                ))}
              </div>
            ))}
            <div className="nav-foot">
              <div className="ai-state">
                {connected ? <CircleCheck size={18} color="#17663F" aria-hidden="true" /> : <TriangleAlert size={18} color="#8A4B00" aria-hidden="true" />}
                <div>
                  <b title="현재 저장된 접속 정보로 이번 앱 실행 중 수행한 마지막 테스트 결과입니다. 실시간 접속 상태를 보장하지 않습니다.">{!configured ? `${aiLabel} 미설정` : connected ? `${aiLabel} · 연결 확인됨` : connectionState === 'failed' ? `${aiLabel} · 연결 확인 실패` : `${aiLabel} 설정됨 · 연결 미확인`}</b>
                  <small>답변 {s && subscriptionMode(s) ? '구독 기본 모델' : s?.model || '모델 미지정'} · 검색 {s?.embeddingProvider === 'internal' ? '사내 모델' : '로컬 모델'}</small>
                </div>
              </div>
              <button className="nav-item" aria-current={view === 'settings' ? 'page' : undefined} onClick={() => { setView('settings'); setNavigationOpen(false); }}>
                <NavIcon name="settings" color="slate" />설정
              </button>
            </div>
          </nav>
          {view === 'search' ? screens.search : (
            <main className="main" key={view}>
              {error && <Note tone="fail">{error}</Note>}
              {screens[view]}
            </main>
          )}
        </div>
      </div>
    </CtxR.Provider>
  );
}
