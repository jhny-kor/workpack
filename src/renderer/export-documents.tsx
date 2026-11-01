import { useEffect, useRef, useState } from 'react';
import { Download, FileText, FolderTree } from 'lucide-react';
import type { ExportWorkspace, FolderPlan, FolderPlanEntry, HandoverDraft } from '../shared/export-documents';
import { useCtx } from './ctx';
import { OperationStatus } from './features';
import { Busy, Field, Note, useRun } from './ui';
import { DocumentPreview } from './document-preview';

/** Both downloads share a work snapshot, but neither depends on the other. */
export function ExportDocuments({ disabled = false, onBusyChange, reportOnly = false }: { disabled?: boolean; onBusyChange?: (busy: boolean) => void; reportOnly?: boolean }) {
  const c = useCtx(), { api, detail, preview } = c;
  const id = detail!.work.id;
  const alive = useRef(true);
  const initialized = useRef(false);
  const [workspaceRevision, setWorkspaceRevision] = useState<number | null>(null);
  const { busy, error, run, invalidate } = useRun({ ignoreAfterUnmount: true, cancelOnUnmount: () => api.cancelOperation(id) });
  const [workspace, setWorkspace] = useState<ExportWorkspace | null>(null);
  const [report, setReport] = useState<HandoverDraft | null>(null);
  const [folders, setFolders] = useState<FolderPlan | null>(null);
  const [tab, setTab] = useState<'report' | 'folders' | null>(reportOnly ? 'report' : null);
  const [useAi, setUseAi] = useState(false);
  const [sourceIds, setSourceIds] = useState<string[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [message, setMessage] = useState('');
  const [loadError, setLoadError] = useState('');
  const locked = busy !== null || disabled;
  const reportStale = !!report && (workspace?.reportStale || report.snapshot !== workspace?.snapshot);
  const foldersStale = !!folders && (workspaceRevision !== detail!.work.revision || workspace?.foldersStale || folders.snapshot !== workspace?.snapshot);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { onBusyChange?.(busy !== null); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  useEffect(() => {
    let current = true;
    api.getExportWorkspace(id).then(result => {
      if (!current) return;
      setWorkspace(result); setWorkspaceRevision(detail!.work.revision); setLoadError(''); setAcknowledged(false);
      const eligible = (ids: string[]) => ids.filter(id => result.sources.some(source => source.id === id && source.ready));
      if (!initialized.current) {
        setReport(result.report); setFolders(result.folders);
        setSourceIds(eligible(result.report?.sourceIds ?? result.sources.map(source => source.id)));
        setUseAi(result.aiReady); initialized.current = true;
      } else {
        // Preserve unsaved text/paths while removing deleted or no-longer-reviewed sources.
        setSourceIds(prior => eligible(prior));
        if (!result.aiReady) setUseAi(false);
        // The review line is controlled by the saved whole-document review. Do
        // not replace independently edited text when a review record changes.
        setReport(prior => {
          if (!prior || !result.report || prior.snapshot !== result.report.snapshot) return prior;
          const body = (text: string) => text.replace(/^문서 검토 상태:.*$/gmu, '');
          return body(prior.markdown) === body(result.report.markdown) ? result.report : prior;
        });
      }
    }).catch(reason => { if (current) setLoadError(reason instanceof Error ? reason.message : '다운로드 자료를 불러오지 못했습니다.'); });
    return () => { current = false; };
  }, [api, id, detail!.work.revision]);

  async function reload() {
    const result = await run('reload', () => api.getExportWorkspace(id));
    if (!result) return;
    setWorkspace(result); setWorkspaceRevision(detail!.work.revision); setReport(result.report); setFolders(result.folders); setLoadError(''); setAcknowledged(false);
    setSourceIds((result.report?.sourceIds ?? result.sources.map(source => source.id)).filter(id => result.sources.some(source => source.id === id && source.ready)));
    setUseAi(result.aiReady);
  }
  async function recoverPartial() {
    try {
      const result = await api.getExportWorkspace(id);
      if (alive.current) { setWorkspace(result); setSourceIds(prior => prior.filter(id => result.sources.some(source => source.id === id && source.ready))); if (result.report) setReport(prior => prior ?? result.report); }
    } catch { /* The primary operation error remains visible. */ }
  }
  async function createReport() {
    setMessage('');
    const result = await run('report-create', () => api.generateHandoverDraft(id, { sourceIds: sourceIds.filter(id => workspace?.sources.some(source => source.id === id && source.ready)), useAi: useAi && !!workspace?.aiReady }));
    if (!alive.current) return;
    if (result) { setReport(result); setWorkspaceRevision(detail!.work.revision); setWorkspace(prior => prior ? { ...prior, report: result, snapshot: result.snapshot, reportStale: false } : prior); setMessage('인수인계서 초안을 저장했습니다. 본문과 출처를 확인한 뒤 HWPX로 저장하세요.'); const latest = await api.getWork(id).catch(() => null); if (latest && alive.current) c.setDetail(latest); }
    else await recoverPartial();
  }
  async function saveReport(download: boolean) {
    if (!report) return;
    setMessage('');
    const result = await run(download ? 'report-download' : 'report-save', async () => {
      const saved = await api.saveHandoverDraft(id, report);
      const file = download ? await api.exportHandoverDocument(id) : undefined;
      return { saved, file };
    });
    if (!result) { await recoverPartial(); return; }
    setReport(result.saved);
    const latest = await api.getWork(id).catch(() => null); if (latest && alive.current) c.setDetail(latest);
    setMessage(!download ? '인수인계서 편집 내용을 저장했습니다.' : result.file ? `저장 위치: ${result.file.path}${result.file.warnings.length ? '\n' + result.file.warnings.join('\n') : ''}` : '저장을 취소했습니다. 편집 내용은 보관했습니다.');
  }
  async function createFolders() {
    setMessage(''); setAcknowledged(false);
    const result = await run('folders-create', () => api.generateFolderPlan(id, { sourceIds: sourceIds.filter(id => workspace?.sources.some(source => source.id === id && source.ready)), useAi: useAi && !!workspace?.aiReady }));
    if (result) { setFolders(result); setWorkspace(prior => prior ? { ...prior, folders: result, snapshot: result.snapshot, foldersStale: false } : prior); setMessage('폴더 정리안을 저장했습니다. 경로와 포함 파일을 확인하세요.'); }
    else if (alive.current) { const next = await api.getExportWorkspace(id).catch(() => null); if (next && alive.current) setWorkspace(next); }
  }
  async function saveFolders(download: boolean) {
    if (!folders || download && !acknowledged) return;
    setMessage('');
    const result = await run(download ? 'folders-download' : 'folders-save', async () => {
      const saved = await api.saveFolderPlan(id, folders);
      const file = download ? await api.exportFolderPlan(id, { acknowledgeOriginals: acknowledged }) : undefined;
      return { saved, file };
    });
    if (!result) { if (alive.current) { const next = await api.getExportWorkspace(id).catch(() => null); if (next && alive.current) setWorkspace(next); } return; }
    setFolders(result.saved);
    setMessage(!download ? '폴더 정리안을 저장했습니다.' : result.file ? `저장 위치: ${result.file.path}${result.file.warnings.length ? '\n' + result.file.warnings.join('\n') : ''}` : '저장을 취소했습니다. 정리안은 보관했습니다.');
  }
  function editEntry(documentId: string, patch: Partial<FolderPlanEntry>) {
    setAcknowledged(false);
    setFolders(prior => prior ? { ...prior, entries: prior.entries.map(entry => entry.documentId === documentId ? { ...entry, ...patch } : entry) } : prior);
  }

  return <section className="stack" aria-label={reportOnly ? '사무인수인계서 문서 작업공간' : '인수인계 문서·자료 다운로드'}>
    {!reportOnly && <div className="grid2">
      <section className="card form"><h2><FileText size={17} aria-hidden="true" /> 인수인계서</h2><p>검토된 자료로 목적·절차·예외·점검표·출처를 담은 HWPX 한 파일을 만듭니다.</p><div><button className="btn pri" disabled={locked} aria-expanded={tab === 'report'} onClick={() => { setTab('report'); setMessage(''); }}><Download size={16} aria-hidden="true" />인수인계서 다운로드</button></div></section>
      <section className="card form"><h2><FolderTree size={17} aria-hidden="true" /> 업무 자료 정리</h2><p>폴더와 파일명을 확인·수정하고 선택한 원본을 최상위 폴더 하나의 ZIP으로 저장합니다.</p><div><button className="btn" disabled={locked} aria-expanded={tab === 'folders'} onClick={() => { setTab('folders'); setMessage(''); }}><Download size={16} aria-hidden="true" />폴더정리 다운로드</button></div></section>
    </div>}
    {loadError && <Note tone="fail">{loadError}<button className="btn sm" disabled={locked} onClick={() => void reload()}>자료 다시 불러오기</button></Note>}
    {tab && <section className="card form" aria-label={tab === 'report' ? '인수인계서 작성' : '폴더 정리안 편집'}>
      <h2>{tab === 'report' ? '인수인계서 작성' : '폴더 정리안 편집'}</h2>
      {preview && <Note tone="info">디자인 미리보기에서는 합성 데이터만 사용하며 실제 HWPX·ZIP 파일은 만들지 않습니다.</Note>}
      {!workspace && !loadError && <p role="status">자료를 불러오고 있습니다.</p>}
      {workspace && <>
        <label className="row"><input type="checkbox" checked={useAi && workspace.aiReady} disabled={locked || !workspace.aiReady} onChange={event => setUseAi(event.target.checked)} />설정된 AI로 {tab === 'report' ? '종합 작성' : '분류 제안'}</label>
        {!workspace.aiReady && <Note tone="info">AI 연결이 설정되지 않았습니다. 등록 내용 취합과 수동 폴더 정리로 진행할 수 있습니다.</Note>}
        {workspace.aiReady && useAi && <Note tone="info">선택한 검토 자료를 현재 AI 연결 설정으로 보냅니다. 실제 응답 가능 여부는 실행할 때 확인합니다. 외부 AI는 설정에서 동의한 경우에만 사용합니다.</Note>}
        <details><summary>작성·분류에 사용할 근거 선택 ({sourceIds.filter(id => workspace.sources.some(source => source.id === id && source.ready)).length}건)</summary>
          <fieldset disabled={locked} className="stack" style={{ border: 0, padding: '12px 0' }}><legend className="sr-only">검토 자료 선택</legend>
            {workspace.sources.map(source => <label className="row" key={source.id}><input type="checkbox" checked={source.ready && sourceIds.includes(source.id)} disabled={!source.ready} onChange={event => setSourceIds(prior => event.target.checked ? [...prior, source.id] : prior.filter(id => id !== source.id))} />{source.name}<small className="sub">{source.status}</small></label>)}
            {!workspace.sources.length && <p>등록된 근거 자료가 없습니다. 업무 정보와 확인 필요 항목으로 기본 양식을 만듭니다.</p>}
          </fieldset>
        </details>
        {error && <Note tone="fail">{error}</Note>}
        <OperationStatus workId={id} onCancel={invalidate} active={busy?.endsWith('create') === true || busy?.endsWith('download') === true} />
        {tab === 'report' ? <>
          {reportStale && <Note tone="warn">초안 작성 후 업무 자료가 변경되었습니다. 현황·검토 상태 변경도 확인해야 합니다. 편집한 기존 본문을 보존했습니다. 최신 자료로 초안을 다시 작성한 뒤 비교·검토해야 HWPX로 저장할 수 있습니다. 저장 버튼에서 내용을 자동 재생성하지 않습니다.</Note>}
          <div><button className="btn" disabled={locked} onClick={() => void createReport()}><Busy on={busy === 'report-create'}>{report ? '인수인계서 초안 다시 작성' : '인수인계서 초안 만들기'}</Busy></button></div>
          {report && <>
            <div className="office-document-dates"><span>문서 작성일 · {new Date(report.createdAt).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' })}</span><span>실제 인계 기준일 · {detail!.officeHandover?.handoverDate || '확인 필요'}</span><span>양식 · {report.templateId === 'office-v1' ? '범용 사무인수인계서 · 8개 장' : '기존 자유 편집 초안'}</span></div>
            <Note tone="warn">{report.mode === 'ai' ? 'AI가 작성한 초안입니다.' : '등록 내용을 취합한 초안입니다.'} 담당자가 본문·출처·확인 필요 사항을 검토하세요. HWPX 쪽 배치는 한글에서 별도로 확인해야 합니다.</Note>
            {report.warnings.length > 0 && <Note tone="warn">{report.warnings.map((warning, index) => <div key={index}>{warning}</div>)}</Note>}
            <Field id="handover-report-body" label="인수인계서 본문 (Markdown)"><textarea id="handover-report-body" rows={18} value={report.markdown} disabled={locked} onChange={event => setReport(prior => prior ? { ...prior, markdown: event.target.value } : prior)} /></Field>
            <details open={reportOnly || undefined}><summary>인수인계서 내용 미리보기</summary><p className="sub office-preview-warning">저장할 본문 내용을 확인하는 화면입니다. 한글의 실제 쪽 배치·표 나눔을 재현하는 미리보기는 아닙니다.</p><DocumentPreview text={report.markdown} /></details>
            <div className="row"><button className="btn" disabled={locked || reportStale} onClick={() => void saveReport(false)}><Busy on={busy === 'report-save'}>인수인계서 초안 저장</Busy></button><button className="btn pri" disabled={locked || reportStale || !report.markdown.trim()} onClick={() => void saveReport(true)}><Busy on={busy === 'report-download'}>HWPX 저장</Busy></button></div>
          </>}
        </> : <>
          {foldersStale && <Note tone="warn">정리안 작성 후 업무 자료가 변경되었습니다. 최신 자료로 정리안을 다시 만들어야 다운로드할 수 있습니다.</Note>}
          <div><button className="btn" disabled={locked} onClick={() => void createFolders()}><Busy on={busy === 'folders-create'}>{folders ? '폴더 정리안 다시 만들기' : '폴더 정리안 만들기'}</Busy></button></div>
          {folders && <>
            <Field id="export-root-name" label="최상위 폴더 이름"><input id="export-root-name" value={folders.rootName} disabled={locked} onChange={event => { setAcknowledged(false); setFolders(prior => prior ? { ...prior, rootName: event.target.value } : prior); }} /></Field>
            {folders.warnings.length > 0 && <Note tone="warn">{folders.warnings.map((warning, index) => <div key={index}>{warning}</div>)}</Note>}
            <details open><summary>ZIP 폴더 구조 미리보기</summary><pre aria-label="ZIP 폴더 구조" className="paper" style={{ fontFamily: 'inherit' }}>{folders.rootName + '/\n' + folders.entries.filter(entry => entry.included).map(entry => '  └ ' + (entry.folder ? entry.folder + '/' : '') + entry.fileName).join('\n') + '\n  └ 파일목록.csv'}</pre></details>
            <div className="stack" aria-label="정리할 파일 목록">
              {folders.entries.map((entry, index) => {
                const source = workspace.sources.find(source => source.id === entry.documentId);
                return <fieldset className="card form" key={entry.documentId} disabled={locked} style={{ minWidth: 0 }}><legend>{source?.name ?? entry.fileName}</legend>
                  <label className="row"><input type="checkbox" checked={entry.included} onChange={event => editEntry(entry.documentId, { included: event.target.checked })} />ZIP에 포함 · {source?.status ?? '원본 자료'}</label>
                  <div className="grid2"><Field id={`export-folder-${index}`} label="분류 폴더"><input id={`export-folder-${index}`} value={entry.folder} onChange={event => editEntry(entry.documentId, { folder: event.target.value })} /></Field><Field id={`export-file-${index}`} label="정리한 파일명"><input id={`export-file-${index}`} value={entry.fileName} onChange={event => editEntry(entry.documentId, { fileName: event.target.value })} /></Field></div>
                  <small className="sub">{entry.reason}</small><code style={{ overflowWrap: 'anywhere' }}>{folders.rootName}/{entry.folder ? entry.folder + '/' : ''}{entry.fileName}</code>
                </fieldset>;
              })}
              {!folders.entries.length && <p>정리할 문서 원본이 없습니다. 문서함에서 파일을 추가하세요.</p>}
            </div>
            <Note tone="warn">원본 파일에는 가림 처리 전 비밀값이나 개인정보가 남아 있을 수 있습니다. ZIP은 암호화되지 않으며 계정 비밀번호·인증서 첨부는 포함하지 않습니다. 포함할 파일을 직접 확인하세요.</Note>
            <label className="row"><input type="checkbox" checked={acknowledged} disabled={locked || foldersStale} onChange={event => setAcknowledged(event.target.checked)} />선택한 원본의 내용을 검토했으며 ZIP에 포함하는 데 동의합니다.</label>
            <div className="row"><button className="btn" disabled={locked || foldersStale} onClick={() => void saveFolders(false)}><Busy on={busy === 'folders-save'}>폴더 정리안 저장</Busy></button><button className="btn pri" disabled={locked || foldersStale || !acknowledged || !folders.entries.some(entry => entry.included)} onClick={() => void saveFolders(true)}><Busy on={busy === 'folders-download'}>ZIP 저장</Busy></button></div>
          </>}
        </>}
        <div><button className="btn ghost sm" disabled={locked} onClick={() => void reload()}>저장된 초안·자료 상태 다시 불러오기</button></div>
      </>}
      {message && <Note tone="info"><span style={{ whiteSpace: 'pre-wrap' }}>{message}</span></Note>}
    </section>}
  </section>;
}
