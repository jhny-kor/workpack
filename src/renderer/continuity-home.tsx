import { ArrowRight, CalendarDays, FileCheck2, Flag, MessageCircle } from 'lucide-react';
import { dueLabel, exactDay, getContinuity, koreaToday, REVIEW_LABEL } from '../shared/continuity';
import { useCtx } from './ctx';
import { Badge } from './ui';
import { requestOfficeDocument } from './office-handover';
import './continuity.css';

/** Role changes the next action, never the underlying work data or completion state. */
export function ContinuityHome() {
  const c = useCtx(), data = getContinuity(c.detail!), today = koreaToday();
  const end = new Date(Date.parse(today + 'T00:00:00+09:00') + 6 * 86400_000 + 9 * 3600_000).toISOString().slice(0, 10);
  const week = data.schedules.filter(item => !item.done && exactDay(item.due) && exactDay(item.due)! >= today && exactDay(item.due)! <= end).sort((a, b) => a.due.value.localeCompare(b.due.value));
  const issues = data.items.filter(item => item.kind === 'issue' && item.resolution === 'open');
  const review = data.items.filter(item => item.reviewStatus !== 'reviewed').length, receiver = c.role === 'receiver';
  const firstTasks = data.items.filter(item => item.kind === 'first-task' && item.resolution === 'open');
  return <section className="continuity-home" aria-label="인계·인수 다음 행동">
    <div className="continuity-next"><div><span className="continuity-kicker">{receiver ? '이어받은 뒤, 먼저 할 일' : '인계 전, 지금 확인할 내용'}</span><h2>{receiver ? firstTasks[0]?.title || '자료와 남은 질문부터 확인하세요' : '검토한 자료로 사무인수인계서를 만드세요'}</h2><p>{receiver ? '필요한 자료를 읽고, 권한과 첫 주 일정을 확인합니다. 읽은 것과 실제 수행 완료는 별도로 기록합니다.' : `기본 결과물은 한글에서 편집할 수 있는 HWPX 문서입니다. 내용 검토 ${data.items.length - review} / ${data.items.length}건 · 미결 ${issues.length}건을 함께 남깁니다.`}</p></div><div className="row office-primary-actions"><button className="btn pri" onClick={() => { if (!receiver) requestOfficeDocument(c.detail!.work.id); c.go(receiver ? 'receiver' : 'handover'); }}>{receiver ? '후임 첫 업무 확인' : '사무인수인계서 만들기'}<ArrowRight size={17} /></button>{!receiver && <button className="btn" onClick={() => c.go('handover')}>인수인계 내용 검토</button>}</div></div>
    <div className="continuity-home-metrics"><div><span className="continuity-metric-icon violet"><FileCheck2 size={20} /></span><span>검토할 내용<b>{review}건</b></span></div><div><span className="continuity-metric-icon rose"><MessageCircle size={20} /></span><span>함께 넘길 미결<b>{issues.length}건</b></span></div><div><span className="continuity-metric-icon orange"><CalendarDays size={20} /></span><span>다음 첫 주 일정<b>{week.length}건</b></span></div></div>
    <div className="continuity-home-grid"><section className="card form"><h2><CalendarDays size={18} /> 다음 업무 · 첫 주 일정</h2>{week.length ? week.slice(0, 5).map(item => <div className="continuity-home-task" key={item.id}><span className="continuity-home-date">{exactDay(item.due)!.slice(5).replace('-', '/')}</span><div><b>{item.title}</b><small>{dueLabel(item.due)} · {item.assignee || '담당 확인 필요'}</small></div><Badge tone={item.reviewStatus === 'reviewed' ? 'ok' : 'warn'}>{REVIEW_LABEL[item.reviewStatus]}</Badge></div>) : <p className="sub">정확한 날짜의 첫 주 일정이 없습니다. 업무 달력에서 날짜 미정·기준일 필요 항목도 확인하세요.</p>}<button className="continuity-text-link" onClick={() => c.go('calendar')}>업무 달력 전체 보기<ArrowRight size={15} /></button></section><section className="card form"><h2>미결사항을 함께 넘깁니다</h2>{issues.length ? issues.slice(0, 2).map(item => <div className="continuity-home-issue" key={item.id}><Badge tone="warn">{item.title}</Badge><p>{item.content}</p><small>담당 · {item.assignee || '확인 필요'} / 다음 확인 · {dueLabel(item.nextCheck)}</small></div>) : <p className="sub">등록된 미결 현안이 없습니다. 모르는 내용을 확인 없이 해결된 것으로 바꾸지 마세요.</p>}<button className="continuity-text-link" onClick={() => c.go('handover')}>담당·질문·근거 확인<ArrowRight size={15} /></button><div className="continuity-home-stages"><h3><Flag size={16} /> 업무 진행 단계</h3><p>{data.milestones.length ? data.milestones.map(stage => stage.title).join(' → ') : '자료 취합 → 검토본 작성 → 승인 확인 → 후임 인수 확인'}</p><button className="continuity-text-link" onClick={() => c.go('milestones')}>단계별 완료 조건 보기<ArrowRight size={15} /></button></div></section></div>
  </section>;
}
