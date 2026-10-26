import {useEffect,useRef,useState} from 'react';
import type {PackageComparisonPreview} from '../shared/package-comparison';
import {PACKAGE_CATEGORY_LABEL,PACKAGE_CHANGE_LABEL} from '../shared/package-comparison';
import {useCtx} from './ctx';
import {Badge,Busy,Field,Modal,Note,useRun} from './ui';
import {fmtDateTime} from './util';

export function PackageComparisonPanel({requestId}:{requestId?:string}) {
  const c=useCtx(),id=c.detail?.work.id;
  const [password,setPassword]=useState(''),[preview,setPreview]=useState<PackageComparisonPreview|null>(null),[selected,setSelected]=useState<string[]>([]),[message,setMessage]=useState(''),[localError,setLocalError]=useState(''),[confirmDelete,setConfirmDelete]=useState(false);
  const token=useRef<string|null>(null),generation=useRef(0);
  const {busy,error,run}=useRun({ignoreAfterUnmount:true,cancelOnUnmount:()=>c.api.cancelOperation()});
  useEffect(()=>()=>{generation.current++;if(token.current)void c.api.dismissPackageComparison(token.current).catch(()=>{});token.current=null;},[c.api,id]);
  if(!id)return null;
  const close=async()=>{generation.current++;const current=token.current;token.current=null;setPreview(null);setSelected([]);setConfirmDelete(false);if(current)await c.api.dismissPackageComparison(current);};
  const compare=async()=>{
    if(!password){setLocalError('비교할 파일의 암호를 입력하세요.');return;}
    const active=++generation.current;setLocalError('');setMessage('');
    const result=await run('compare',async()=>{if(token.current)await c.api.dismissPackageComparison(token.current);token.current=null;return c.api.previewPackageComparison(id,password,requestId);});
    if(active!==generation.current){if(result)void c.api.dismissPackageComparison(result.token).catch(()=>{});return;}
    if(result){token.current=result.token;setPreview(result);setSelected([]);setPassword('');}else if(result===null)setMessage('파일 선택을 취소했습니다.');
  };
  const apply=async()=>{
    if(!preview)return;const active=generation.current;
    const result=await run('apply',()=>c.api.applyPackageComparison(id,preview.token,selected));
    if(!result||active!==generation.current)return;
    token.current=null;setPreview(null);setSelected([]);setConfirmDelete(false);c.setDetail(result);await c.reload();setMessage('선택한 변경을 반영했습니다. 변경된 문서는 문서함에서 검토하세요.');
  };
  const removals=preview?.changes.filter(change=>selected.includes(change.key)&&change.kind==='remove')??[];
  return <section className="card form" aria-label="업무 버전 비교">
    <div><h2>기존 업무와 버전 비교</h2><p className="sub">같은 업무의 새 .workpack 파일을 비교하고 필요한 변경만 현재 업무에 반영합니다.</p></div>
    <Field id="comparison-password" label="비교할 파일의 암호"><input id="comparison-password" type="password" value={password} onChange={event=>setPassword(event.target.value)} autoComplete="off" disabled={busy!==null}/></Field>
    <div className="row"><button className="btn" disabled={busy!==null||!password} onClick={()=>void compare()}><Busy on={busy==='compare'}>파일 선택·변경 비교</Busy></button>{preview&&<button className="btn" disabled={busy!==null} onClick={()=>void run('close',close)}>비교 닫기</button>}</div>
    {(localError||error)&&<Note tone="fail">{localError||error}</Note>}
    {message&&<Note tone="ok">{message}</Note>}
    {preview&&<>
      <p><b>{preview.incomingTitle}</b> · 받은 개정 {preview.incomingRevision} / 현재 개정 {preview.targetRevision}</p>
      <small className="sub">비교 유효 기한: {fmtDateTime(preview.expiresAt)}</small>
      <Note tone="info">{preview.warnings.join('\n')}</Note>
      {preview.changes.length===0?<Note tone="ok">반영할 변경이 없습니다.</Note>:<>
        <div className="row"><button className="btn sm" disabled={busy!==null} onClick={()=>setSelected(preview.changes.filter(change=>change.kind!=='remove').map(change=>change.key))}>추가·변경 모두 선택</button><button className="btn sm" disabled={busy!==null} onClick={()=>setSelected([])}>선택 해제</button><span className="sub">{selected.length} / {preview.changes.length}건 선택</span></div>
        <ul className="stack" aria-label="패키지 변경 목록">{preview.changes.map(change=><li className="card stack" key={change.key}>
          <label className="row"><input type="checkbox" checked={selected.includes(change.key)} disabled={busy!==null} onChange={event=>setSelected(current=>event.target.checked?[...current,change.key]:current.filter(key=>key!==change.key))}/><Badge tone={change.kind==='remove'?'warn':change.kind==='add'?'ok':'info'}>{PACKAGE_CHANGE_LABEL[change.kind]}</Badge><span>{PACKAGE_CATEGORY_LABEL[change.category]} · {change.label}</span></label>
          <details><summary>변경 내용 확인</summary><div className="grid2" style={{marginTop:10}}><div><h3>현재 업무</h3><pre className="paper" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:320,overflowY:'auto'}}>{change.before??'현재 업무에 없는 항목입니다.'}</pre></div><div><h3>받은 파일</h3><pre className="paper" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:320,overflowY:'auto'}}>{change.after??'받은 파일에 없는 항목입니다. 선택하면 현재 업무에서 삭제합니다.'}</pre></div></div></details>
        </li>)}</ul>
        <div><button className="btn pri" disabled={busy!==null||selected.length===0} onClick={()=>removals.length?setConfirmDelete(true):void apply()}><Busy on={busy==='apply'}>선택 {selected.length}건 반영</Busy></button></div>
      </>}
    </>}
    {confirmDelete&&<Modal title="선택한 항목 삭제 확인" onClose={()=>{if(busy===null)setConfirmDelete(false);}}><Note tone="warn">다음 {removals.length}개 항목을 현재 업무에서 삭제하고 나머지 선택한 변경을 함께 반영합니다. 선택하지 않은 항목은 유지합니다.</Note><ul className="stack">{removals.map(change=><li key={change.key}>{PACKAGE_CATEGORY_LABEL[change.category]} · {change.label}</li>)}</ul><div className="row"><button className="btn" disabled={busy!==null} onClick={()=>setConfirmDelete(false)}>취소</button><button className="btn danger" disabled={busy!==null} onClick={()=>void apply()}><Busy on={busy==='apply'}>삭제 포함하여 반영</Busy></button></div>{error&&<Note tone="fail">{error}</Note>}</Modal>}
  </section>;
}
