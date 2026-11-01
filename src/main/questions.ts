import {createHash} from 'node:crypto';
import type {AnswerFreshness,QuestionRecord,WorkDetail} from '../shared/contracts';

/** Content fingerprints exclude local IDs and timestamps so exports retain their meaning. */
export function sourceFingerprint(detail:WorkDetail,documentId:string):string|undefined {
  let content:unknown;
  if(documentId.startsWith('confirmation-')) {
    const item=detail.confirmations.find(item=>'confirmation-'+item.id===documentId);
    if(item)content=['confirmation',item.question,item.answer,item.assignee,item.status];
  } else if(documentId.startsWith('scenario-')) {
    const item=detail.scenarios.find(item=>'scenario-'+item.id===documentId);
    if(item)content=['scenario',item.title,item.condition,item.content,item.status];
  } else {
    const item=detail.documents.find(item=>item.id===documentId);
    if(item)content=['document',item.name,item.markdown,item.status,item.secretReviewRequired,item.parseInfo?.sourceSha256??'',item.category??'',item.versionLabel??'',item.applicableYear??'',item.editionStatus??''];
  }
  return content===undefined?undefined:createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

export function questionFreshness(detail:WorkDetail,record:QuestionRecord):AnswerFreshness {
  const citations=record.answer.citations.map(citation=>{
    const id=citation.documentId,current=sourceFingerprint(detail,id);
    const approved=id.startsWith('confirmation-')?detail.confirmations.some(item=>'confirmation-'+item.id===id&&item.status==='reviewed'):
      id.startsWith('scenario-')?detail.scenarios.some(item=>'scenario-'+item.id===id&&item.status==='approved'):
      detail.documents.some(item=>item.id===id&&item.status==='ready'&&!item.secretReviewRequired);
    const state:AnswerFreshness['sources'][number]['state']=!current?'removed':!approved?'unreviewed':!citation.sourceFingerprint?'unknown':citation.sourceFingerprint===current?'current':'changed';
    return {documentId:id,name:citation.name,state};
  });
  const severity={current:0,unknown:1,changed:2,unreviewed:3,removed:4},bySource=new Map<string,AnswerFreshness['sources'][number]>();
  for(const source of citations){const prior=bySource.get(source.documentId);if(!prior||severity[source.state]>severity[prior.state])bySource.set(source.documentId,source);}
  const sources=[...bySource.values()];
  const state:AnswerFreshness['state']=sources.some(item=>['removed','unreviewed','changed'].includes(item.state))?'changed':sources.length&&sources.every(item=>item.state==='current')?'current':'unknown';
  return {state,sources};
}

export function conversationAncestors(records:QuestionRecord[],parentId?:string):QuestionRecord[] {
  if(!parentId)return [];
  const byId=new Map(records.map(record=>[record.id,record])),seen=new Set<string>(),chain:QuestionRecord[]=[];
  let current=byId.get(parentId);
  if(!current)throw new Error('이 업무의 이전 질문을 찾을 수 없습니다. 새 대화로 시작하세요.');
  // Keep the last six turns; every record comes from this work's encrypted history.
  while(current&&chain.length<6) {
    if(seen.has(current.id))throw new Error('대화 기록의 연결이 올바르지 않습니다. 새 대화로 시작하세요.');
    seen.add(current.id);chain.unshift(current);
    if(!current.parentId)break;
    const parent=byId.get(current.parentId);
    if(!parent||(parent.conversationId??parent.id)!==(current.conversationId??current.id))throw new Error('대화 기록의 연결을 확인하지 못했습니다. 새 대화로 시작하세요.');
    current=parent;
  }
  return chain;
}
