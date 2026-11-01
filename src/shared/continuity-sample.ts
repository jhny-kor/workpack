import type { Citation, Work, WorkDetail } from './contracts';
import type { DueSpec, HandoverEntry, ScheduleItem } from './continuity';
import { EMPTY_DUE, koreaToday } from './continuity';

/** Synthetic exercise only. Relative dates keep the first-week exercise usable later. */
export function makeContinuitySample(work: Work, ids: () => string, now = new Date()): WorkDetail {
  const at = now.toISOString(), day = (offset: number) => new Date(Date.parse(koreaToday(now) + 'T00:00:00Z') + offset * 86400_000).toISOString().slice(0, 10);
  const due = (offset: number, time: string): DueSpec => ({ precision: 'datetime', value: `${day(offset)}T${time}:00+09:00`, note: '실제 운영 기한이 아닌 합성 연습 일정' });
  const texts = [
    '# 사업개요와 인계요약\n\n원격협진 지원사업의 실적을 취합하고 미결사항을 다음 담당자에게 인계합니다. 기관·인물·건수·일정은 모두 가상입니다. 실제 의료적 판단이나 운영 기준으로 사용하지 않습니다.\n\n후임자가 처음 할 일: 월별실적 취합절차를 읽고, 필요한 시스템 권한을 신청하고, 미결사항 두 건을 담당자에게 확인합니다.',
    `# 월별실적 취합절차\n\n${day(1)} 10:00: 실적 제출 안내 초안을 확인합니다.\n${day(3)} 18:00: 자료 접수 상태를 확인합니다. 미제출은 0건으로 바꾸지 않습니다.\n${day(4)} 16:00: 중복·누락·합계를 점검한 내부 검토본을 작성합니다.\n${day(5)} 14:00: 승인 결과를 확인한 뒤 확정본을 보관합니다.\n담당: 인수담당 B. 예외·허용 기준은 담당자에게 확인합니다.`,
    `# 미결사항과 다음일정\n\n미결 1: 바다보건진료소 보류 2건의 집계 기준과 완료 22건의 최종 회신은 미확인입니다. 기관담당 E에게 ${day(2)} 15:00에 확인합니다. 공식 집계 기준을 추측하지 않습니다.\n\n미결 2: 협력기관 최종 운영일은 미정입니다. 협력담당 F에게 ${day(3)} 11:00에 회신 여부를 확인합니다. 회신 확인일을 실제 운영일로 바꾸지 않습니다.\n11월 또는 매월이라는 표현만으로 새 회차를 확정하지 않습니다.`,
  ];
  const names = ['01_사업개요와_인계요약.md', '02_월별실적_취합절차.md', '05_미결사항과_다음일정.md'];
  const documents = texts.map((markdown, i) => ({ id: ids(), name: names[i], markdown, status: 'ready' as const, secretReviewRequired: false, createdAt: at, category: (i === 2 ? 'memo' : 'procedure') as 'memo' | 'procedure', versionLabel: '합성 예시 v1' }));
  const evidence = (index: number): Citation[] => [{ id: ids(), documentId: documents[index].id, name: documents[index].name, location: index === 1 ? '가상 마감 일정 · 1~4번째 항목' : index === 2 ? '미결사항 · 1~2번째 항목' : '후임자가 처음 할 일', text: documents[index].markdown }];
  const items: HandoverEntry[] = [
    { id: ids(), kind: 'procedure', title: '월별 실적 취합과 검토본 작성', content: `${day(4)} 16시까지 검토본을 만들고 ${day(5)} 14시 승인 여부를 확인합니다.`, assignee: '인수담당 B', nextCheck: due(4, '16:00'), reviewStatus: 'pending', resolution: 'open', evidence: evidence(1), generatedBy: 'manual', updatedAt: at },
    { id: ids(), kind: 'issue', title: '집계 기준과 회신 미확인', content: '보류 2건의 처리 기준과 완료 22건의 최종 회신은 확인되지 않았습니다.', assignee: '기관담당 E', nextCheck: due(2, '15:00'), reviewStatus: 'reviewed', resolution: 'open', evidence: evidence(2), generatedBy: 'manual', updatedAt: at },
    { id: ids(), kind: 'issue', title: '협력기관 운영일 미정', content: '회신 확인일과 실제 운영일을 구분합니다. 최종 운영일은 아직 알 수 없습니다.', assignee: '협력담당 F', nextCheck: due(3, '11:00'), reviewStatus: 'pending', resolution: 'open', evidence: evidence(2), generatedBy: 'manual', updatedAt: at },
    { id: ids(), kind: 'first-task', title: '절차 읽기와 권한 신청', content: '월별 실적 절차를 읽고 필요한 시스템 권한을 담당자에게 신청합니다. 읽음과 업무 완료를 별도로 확인합니다.', assignee: '인수담당 B', nextCheck: due(1, '09:00'), reviewStatus: 'reviewed', resolution: 'open', evidence: evidence(0), generatedBy: 'manual', updatedAt: at },
  ];
  const schedule = (title: string, date: DueSpec, index: number, reviewed = false): ScheduleItem => ({ id: ids(), title, assignee: items[index].assignee, due: date, task: items[index].content, requiredMaterials: items[index].evidence.map(e => e.name).join(', '), reviewStatus: reviewed ? 'reviewed' : 'pending', evidence: items[index].evidence.map(e => ({ ...e })), itemId: items[index].id, done: false, updatedAt: at });
  const schedules = [schedule('실적 제출 안내 초안 확인', due(1, '10:00'), 0, true), schedule('바다보건진료소 미결 확인', due(2, '15:00'), 1, true), schedule('협력기관 일정 회신 확인', due(3, '11:00'), 2), schedule('자료 접수 상태 확인', due(3, '18:00'), 0, true), schedule('내부 검토본 작성', due(4, '16:00'), 0), schedule('승인 결과 확인·확정본 보관', due(5, '14:00'), 0, true), schedule('협력기관 실제 운영', { ...EMPTY_DUE, note: '회신 확인일과 별개이며 실제 운영일 미정' }, 2)];
  const milestoneIds = Array.from({ length: 4 }, ids);
  return { work: { ...work, title: '원격협진 지원사업 · 합성 예시', purpose: '가상 기관의 자료·미결사항·일정을 인계하는 연습입니다. 실제 운영 기준이나 의료적 판단에 사용하지 않습니다.', owner: '인계담당 A → 인수담당 B', cycle: '월별 · 실제 회차는 담당자 확인' }, steps: [{ title: '자료 취합', description: '미제출과 누락을 구분해 취합합니다.' }, { title: '검토본 작성', description: '중복·누락·합계를 대조합니다.' }, { title: '승인 확인', description: '승인 여부와 확인자를 기록합니다.' }, { title: '후임 인수 확인', description: '자료 열림·권한·미결 인지를 별도로 확인합니다.' }], documents, confirmations: [], scenarios: [], credentials: [], continuity: { items, schedules, milestones: ['자료 취합', '검토본 작성', '승인 확인', '후임 인수 확인'].map((title, i) => ({ id: milestoneIds[i], title, assignee: '인수담당 B', target: i === 3 ? { ...EMPTY_DUE } : due(i === 0 ? 3 : i === 1 ? 4 : 5, i === 0 ? '18:00' : i === 1 ? '16:00' : '14:00'), output: ['취합 목록', '잠정 표시 검토본', '승인 기록과 확정본', '인수 확인 기록'][i], completionCriteria: ['누락·미제출을 구분해 기록', '중복·누락·합계 검토 기록', '승인자와 결과 확인', '자료 열람·권한·미결 인지 확인'][i], dependsOn: i ? [milestoneIds[i - 1]] : [], status: 'pending', updatedAt: at })), reviews: items.filter(i => i.reviewStatus === 'reviewed').map(item => ({ id: ids(), target: 'item', targetId: item.id, actor: '합성 검토자', at, reason: '모의 사례를 위한 합성 검토 기록', before: '', after: JSON.stringify(item) })), receipts: [] } };
}
