import { useEffect, useRef, useState } from 'react';
import { FolderSync, Plus, RefreshCw } from 'lucide-react';
import type { FolderChange, FolderMonitor } from '../shared/folder-monitor';
import { FOLDER_CHANGE_LABEL } from '../shared/folder-monitor';
import { useCtx } from './ctx';
import { Badge, Busy, Modal, Note, useRun } from './ui';
import { fmtDateTime } from './util';

export function FolderMonitorPanel() {
  const c = useCtx();
  const workId = c.detail?.work.id;
  const [monitors, setMonitors] = useState<FolderMonitor[]>([]);
  const [deleting, setDeleting] = useState<{ monitorId: string; change: FolderChange } | null>(null);
  const [message, setMessage] = useState('');
  const { busy, error, run } = useRun({ ignoreAfterUnmount: true });
  const currentWork = useRef(workId);
  currentWork.current = workId;
  const refresh = useRef<() => void>(() => undefined);
  refresh.current = () => {
    if (!workId) return;
    void run('scan', async () => {
      const result = await c.api.scanFolderMonitors(workId);
      if (currentWork.current === workId) setMonitors(result);
    });
  };

  useEffect(() => {
    if (!workId) return;
    currentWork.current = workId;
    let alive = true;
    void c.api.listFolderMonitors(workId).then(result => {
      if (alive) { setMonitors(result); refresh.current(); }
    }).catch(() => { if (alive) refresh.current(); });
    const timer = window.setInterval(() => refresh.current(), 30_000);
    return () => { alive = false; currentWork.current = undefined; window.clearInterval(timer); };
  }, [c.api, workId]);

  if (!workId) return null;
  const apply = async (monitorId: string, change: FolderChange) => {
    await run('apply-' + change.id, async () => {
      const detail = await c.api.applyFolderChange(workId, monitorId, change.id);
      if (currentWork.current !== workId) return;
      c.setDetail(detail);
      setDeleting(null);
      const result = await c.api.listFolderMonitors(workId);
      if (currentWork.current !== workId) return;
      setMonitors(result);
      setMessage(change.kind === 'deleted' ? '선택한 문서 삭제를 반영했습니다.' : '변경한 원본을 가져왔습니다. 문서에서 비밀값과 추출 내용을 검토한 뒤 검색에 반영하세요.');
    });
  };

  return <section className="card stack" aria-label="문서 폴더 변경 확인" style={{ marginBottom: 18 }}>
    <div className="row" style={{ justifyContent: 'space-between' }}>
      <div><h2 style={{ fontSize: 17 }}><FolderSync size={18} aria-hidden="true" /> 문서 폴더 변경 확인</h2><p className="sub" style={{ marginTop: 6 }}>앱을 사용하는 동안 현재 업무의 폴더를 30초마다 확인합니다. 변경 가져오기 후 문서를 검토해야 검색에 반영됩니다.</p></div>
      <div className="row">
        <button className="btn sm" disabled={busy !== null} onClick={() => { setMessage(''); void run('add-folder', async () => { const result = await c.api.addFolderMonitor(workId); if (currentWork.current === workId) setMonitors(result); }); }}><Busy on={busy === 'add-folder'}><Plus size={15} aria-hidden="true" /></Busy>폴더 연결</button>
        <button className="btn sm" disabled={busy !== null || monitors.length === 0} onClick={() => refresh.current()}><Busy on={busy === 'scan'}>{busy !== 'scan' && <RefreshCw size={15} aria-hidden="true" />}</Busy>지금 확인</button>
      </div>
    </div>
    {error && <Note tone="fail">{error}</Note>}
    {message && <Note tone="ok">{message}</Note>}
    {!monitors.length && <p className="sub">원본 문서를 보관하는 폴더를 연결하세요. 폴더 연결 정보는 이 PC에만 저장되며 업무 패키지로 이관되지 않습니다.</p>}
    {monitors.map(monitor => <div key={monitor.id} className="stack" style={{ borderTop: '1px solid #E8ECF0', paddingTop: 12 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}><div><b>{monitor.name}</b> <Badge tone={monitor.error ? 'warn' : monitor.changes.length ? 'info' : 'ok'}>{monitor.changes.length ? `변경 ${monitor.changes.length}건` : monitor.error ? '확인 필요' : '변경 없음'}</Badge>{monitor.checkedAt && <small className="sub" style={{ display: 'block', marginTop: 4 }}>마지막 확인 {fmtDateTime(monitor.checkedAt)}</small>}</div>
        <button className="btn ghost sm" disabled={busy !== null} onClick={() => { void run('remove-' + monitor.id, async () => { const result = await c.api.removeFolderMonitor(workId, monitor.id); if (currentWork.current === workId) setMonitors(result); }); }}>연결 해제</button>
      </div>
      {monitor.error && <Note tone="warn">{monitor.error}</Note>}
      {monitor.changes.length > 0 && <ul className="list">{monitor.changes.map(change => <li key={change.id}><div className="row" style={{ justifyContent: 'space-between', gap: 10 }}><div><Badge tone={change.kind === 'deleted' ? 'warn' : 'info'}>{FOLDER_CHANGE_LABEL[change.kind]}</Badge> <b>{change.name}</b><small className="sub" style={{ display: 'block', overflowWrap: 'anywhere', marginTop: 4 }}>{change.relativePath}</small></div>
        <button className="btn sm" disabled={busy !== null || !!monitor.error} onClick={() => change.kind === 'deleted' ? setDeleting({ monitorId: monitor.id, change }) : void apply(monitor.id, change)}><Busy on={busy === 'apply-' + change.id}>{change.kind === 'deleted' ? '삭제 반영…' : '변경 가져오기'}</Busy></button>
      </div></li>)}</ul>}
    </div>)}
    {deleting && <Modal title="원본 삭제 반영" onClose={() => { if (busy === null) setDeleting(null); }}><p><b>{deleting.change.name}</b> 원본이 연결한 폴더에서 사라졌습니다. 이 업무에 보관한 문서도 삭제할지 선택하세요.</p><Note tone="warn">문서를 삭제하면 해당 문서를 근거로 하는 매뉴얼은 재검토가 필요해집니다. 보관하려면 취소하세요.</Note><div className="row"><button className="btn" disabled={busy !== null} onClick={() => setDeleting(null)}>취소</button><button className="btn danger" disabled={busy !== null} onClick={() => { void apply(deleting.monitorId, deleting.change); }}><Busy on={busy !== null}>문서 삭제 반영</Busy></button></div></Modal>}
  </section>;
}
