import { useState } from 'react';
import type { Document, DocumentErrorCode, DocumentImage, DocumentStructure } from '../shared/contracts';
import { useCtx } from './ctx';
import { Busy, Field, Modal, Note, useRun } from './ui';
import { OperationStatus } from './features';

const GUIDANCE: Record<DocumentErrorCode, string> = {
  'password-required': '문서 열기 암호가 필요합니다. 아래 암호는 이번 처리에만 사용하고 저장하지 않습니다.',
  drm: '회사 문서보안(DRM) 정책으로 읽을 수 없습니다. 권한이 있는 담당자에게 승인된 반출·변환본을 요청하세요. 앱은 DRM을 우회하지 않습니다.',
  unsupported: '지원하지 않는 문서 형식입니다. 원본 프로그램에서 HWPX·PDF·DOCX·PPTX·HTML·TXT 중 지원 형식으로 저장하세요.',
  corrupt: '파일 구조가 손상되었거나 형식과 확장자가 맞지 않습니다. 원본 프로그램에서 열리는지 확인하고 다시 저장한 파일로 교체하세요.',
  'ocr-unavailable': '글자 인식 구성요소가 준비되지 않았습니다. 설정의 구성요소 상태를 확인하고 OCR이 포함된 설치 파일로 복구하세요.',
  'ocr-failed': '글자 인식에 실패했습니다. 문서 해상도와 회전 방향을 확인하거나 텍스트가 포함된 PDF로 교체하세요.',
  empty: '추출된 글자가 없습니다. 원본이 빈 문서인지, 이미지나 스캔 자료인지 확인하세요.',
  cancelled: '문서 처리를 취소했습니다. 원본은 남아 있으므로 다시 시도할 수 있습니다.',
  unknown: '처리 원인을 확인하지 못했습니다. 원본이 정상적으로 열리는지 확인한 뒤 다시 시도하거나 문서를 교체하세요.',
};

export function DocumentFailure({ doc, workId, disabled }: { doc: Document; workId: string; disabled: boolean }) {
  const c = useCtx();
  const [password, setPassword] = useState('');
  const { busy, error, run } = useRun();
  if (doc.status !== 'failed') return doc.error ? <Note tone="warn">{doc.error}</Note> : null;
  return <section className="form" aria-label="문서 처리 문제 해결">
    <Note tone="fail">{doc.error || '문서 처리에 실패했습니다.'}</Note>
    <Note>{GUIDANCE[doc.errorCode ?? 'unknown']}</Note>
    <OperationStatus workId={workId} active={busy === 'retry'} />
    {doc.errorCode === 'password-required' && <Field id="document-password" label="문서 열기 암호 (이번 처리만 사용)"><input id="document-password" type="password" autoComplete="off" value={password} onChange={event => setPassword(event.target.value)} /></Field>}
    {doc.errorCode !== 'drm' && <div><button className="btn" disabled={disabled || busy !== null || (doc.errorCode === 'password-required' && !password)} onClick={async () => {
      try { const result = await run('retry', () => c.api.retryDocument(workId, doc.id, password ? { password } : undefined)); if (result) c.setDetail(result); }
      finally { setPassword(''); }
    }}><Busy on={busy !== null}>처리 다시 시도</Busy></button></div>}
    {error && <Note tone="fail">{error}</Note>}
  </section>;
}

export function DocumentDetails({ doc, workId }: { doc: Document; workId: string }) {
  const c = useCtx();
  const { busy, error, run } = useRun({ ignoreAfterUnmount: true });
  const [structure, setStructure] = useState<DocumentStructure | null>(null);
  const [requestedImage, setRequestedImage] = useState<DocumentImage | null>(null);
  const [image, setImage] = useState<{ dataUrl: string; name: string } | null>(null);
  return <section className="stack" aria-label="문서 구조와 추출 이미지">
    <div><button className="btn" disabled={busy !== null} onClick={async () => { const result = await run('structure', () => c.api.getDocumentStructure(workId, doc.id)); if (result) setStructure(result); }}><Busy on={busy === 'structure'}>{structure ? '문서 구조 새로고침' : '문서 구조·이미지 확인'}</Busy></button></div>
    {error && <Note tone="fail">{error}</Note>}
    {structure && <>
      {structure.legacy && <Note tone="warn">이전 버전 문서로 구조 정보가 없습니다. 원본을 다시 처리하면 구조·이미지를 추출합니다.</Note>}
      {structure.parseInfo && <><dl className="meta"><div><dt>변환기</dt><dd>{structure.parseInfo.parser} {structure.parseInfo.version}</dd></div><div><dt>문서 형식</dt><dd>{structure.parseInfo.format}</dd></div><div><dt>구조 블록</dt><dd>{structure.parseInfo.blockCount.toLocaleString()}개</dd></div></dl><small className="mono" style={{ overflowWrap: 'anywhere' }}>원본 SHA-256: {structure.parseInfo.sourceSha256}</small>{structure.parseInfo.warnings.map((warning, index) => <Note key={index} tone="warn">{warning.page ? `${warning.page}쪽 · ` : ''}{warning.message}</Note>)}</>}
      <details><summary>문서 구조 블록 {structure.blocks.length}개</summary><pre className="paper" tabIndex={0} aria-label="문서 구조 블록" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(structure.blocks, null, 2)}</pre></details>
      <details><summary>문서 메타데이터</summary><pre className="paper" tabIndex={0} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify(structure.metadata, null, 2)}</pre></details>
      <h3>추출 이미지 {structure.images.length}개</h3>
      {structure.images.length === 0 ? <p className="sub">추출된 이미지가 없습니다.</p> : <><Note tone="warn">이미지 속 글자·비밀값은 자동으로 가려지지 않습니다. 내용은 이 PC에서만 확인하며 AI 검색 근거로 보내지 않습니다.</Note><ul className="stack">{structure.images.map(item => <li key={item.id} className="row"><span className="grow" style={{ overflowWrap: 'anywhere' }}>{item.name} · {item.bytes.toLocaleString()}바이트</span><button className="btn sm" onClick={() => setRequestedImage(item)}>이미지 보기: {item.name}</button></li>)}</ul></>}
    </>}
    {requestedImage && <Modal title="추출 이미지 보기 확인" onClose={() => setRequestedImage(null)}><Note tone="warn">이미지에는 마스킹되지 않은 비밀값이 들어 있을 수 있습니다. 화면이 공유되고 있지 않은지 확인하세요. 안전한 이미지 형식 변환은 내용의 비밀값 제거를 뜻하지 않습니다.</Note><div className="row"><button className="btn" onClick={() => setRequestedImage(null)}>취소</button><button className="btn pri" disabled={busy !== null} onClick={async () => { const result = await run('image', () => c.api.getDocumentImage(workId, doc.id, requestedImage.id)); if (result && /^data:image\/(png|jpeg|webp|gif);base64,/.test(result.dataUrl)) { setImage(result); setRequestedImage(null); } }}>이 PC에서 이미지 보기</button></div>{error && <Note tone="fail">{error}</Note>}</Modal>}
    {image && <Modal title="추출 이미지" onClose={() => setImage(null)}><img src={image.dataUrl} alt={image.name} style={{ maxWidth: '100%', maxHeight: '65vh', objectFit: 'contain' }} /><button className="btn" onClick={() => setImage(null)}>이미지 닫기</button></Modal>}
  </section>;
}
