import type {QuestionRecord} from '../shared/contracts';
import {Note} from './ui';

const SOURCE_LABEL={changed:'내용 변경',removed:'근거 삭제',unreviewed:'재검토 필요',unknown:'변경 여부 미확인',current:'일치'};

export function QuestionFreshnessNote({record,onAskAgain,disabled}:{record:QuestionRecord;onAskAgain:()=>void;disabled:boolean}) {
  const state=record.freshness?.state??'unknown';
  return <div className="stack" style={{gap:8}} aria-label="답변 근거 최신성">
    <Note tone={state==='changed'?'warn':state==='current'?'ok':'info'}>
      <div>{state==='changed'?'이 답변의 근거가 변경되었습니다.':state==='current'?'저장 당시의 근거가 유지되고 있습니다.':'이전 답변의 근거 변경 여부를 확인할 수 없습니다.'}
        {record.freshness?.sources.filter(source=>source.state!=='current').map(source=><div key={source.documentId}>{source.name} · {SOURCE_LABEL[source.state]}</div>)}
      </div>
    </Note>
    <div><button className="btn sm" disabled={disabled} onClick={onAskAgain}>최신 근거로 다시 질문</button></div>
  </div>;
}

export function ConversationTrail({history,currentId}:{history:QuestionRecord[];currentId:string}) {
  const records=new Map(history.map(record=>[record.id,record])),trail:QuestionRecord[]=[];
  const seen=new Set<string>();let record=records.get(currentId);
  while(record?.parentId&&trail.length<6&&!seen.has(record.parentId)) {
    seen.add(record.parentId);record=records.get(record.parentId);
    if(record)trail.unshift(record);
  }
  if(!trail.length)return null;
  return <details className="card stack" aria-label="이어지는 대화 기록" open>
    <summary>이 대화의 앞선 질문 {trail.length}개</summary>
    {trail.map(item=><div className="stack" key={item.id} style={{gap:8,padding:'12px 0',borderBottom:'1px solid #E8ECF0'}}>
      <b>{item.question}</b><p style={{whiteSpace:'pre-wrap'}}>{item.answer.text}</p>
      {item.freshness?.state==='changed'&&<span className="sub">근거 변경됨 · 현재 답변의 근거로 사용하지 않습니다.</span>}
    </div>)}
  </details>;
}
