import type {
  Answer, AppSettings, Bootstrap, Citation, Confirmation, Credential, Document, Operation, PublicSettings, QuestionRecord, Scenario, Work, WorkDetail, WorkPackApi,
} from '../shared/contracts';
import { SCENARIO_TEMPLATES } from '../shared/templates';
import { apiBaseUrl, apiProvider } from '../shared/ai-providers';
import { CLAUDE_SUBSCRIPTION_MODELS } from '../shared/subscription-models';
import { makeContinuitySample } from '../shared/continuity-sample';
import { getContinuity, EMPTY_DUE, koreaToday, dueLabel, REVIEW_LABEL, type Continuity, type ContinuityProposal, type HandoverEntry, type ScheduleItem, type ReviewRecord } from '../shared/continuity';
import { validateContinuity } from '../shared/continuity-validation';
import { getOfficeHandover, officeSnapshotData, officeDocumentContent, officeQuestions, OFFICE_CHAPTERS, type OfficeHandover } from '../shared/office-handover';
import { validateOfficeForm, validateOfficeHandover } from '../shared/office-validation';
import { getHandoverChecklist, validateHandover } from '../shared/handover';
import type { FolderMonitor } from '../shared/folder-monitor';
import type { PackageComparisonPreview } from '../shared/package-comparison';
import type { ExportSource, FolderPlan, HandoverDraft } from '../shared/export-documents';

/** 브라우저 미리보기 전용 예시 어댑터. 모든 값은 소스 내 합성 데이터이며 메모리에만 존재합니다. */
const PV = '[디자인 미리보기 · 예시 데이터]';
const wait = (ms = 250) => new Promise<void>((r) => setTimeout(r, ms));
const nid = (_prefix: string) => crypto.randomUUID();
const iso = (d: string) => new Date(d).toISOString();
const nowIso = () => new Date().toISOString();
const clone = <T,>(v: T): T => structuredClone(v);

function previewOfficeMarkdown(detail: WorkDetail, sources: ExportSource[], createdAt: string) {
  const office = getOfficeHandover(detail), continuity = getContinuity(detail);
  const cell = (value: string) => (value || '확인 필요').replace(/\|/gu, '\\|').replace(/\r?\n/gu, ' / ');
  const section = (key: keyof typeof office.notApplicable, body: string) => office.notApplicable[key] ? `해당 없음 · 사유: ${office.notApplicable[key]}` : body || '확인 필요';
  const evidence = (citations: Citation[]) => citations.map(source => `${source.name} · ${source.location}${detail.documents.some(doc => doc.id === source.documentId && doc.status === 'ready' && !doc.secretReviewRequired) || detail.confirmations.some(answer => 'confirmation-' + answer.id === source.documentId && answer.status === 'reviewed') || detail.scenarios.some(scenario => 'scenario-' + scenario.id === source.documentId && scenario.status === 'approved') ? '' : ' · 재검토 필요 — 과거 연결 기록 보존'}`).join(' / ') || '연결 근거 확인 필요';
  const pending = [...continuity.items, ...continuity.schedules].filter(item => item.reviewStatus !== 'reviewed');
  const historical = [...office.progressEvidence, ...continuity.items.flatMap(item => item.evidence), ...continuity.schedules.flatMap(item => item.evidence)].filter(source => !sources.some(selected => selected.id === source.documentId));
  const questions = [...officeQuestions(detail), ...pending.map(item => `${item.title}: ${REVIEW_LABEL[item.reviewStatus]} 내용을 확인해 주세요.`), ...(historical.length ? ['변경·삭제되었거나 버전 확인이 필요한 근거가 있습니다. 기존 기록은 보존했으며 재검토가 필요합니다.'] : [])];
  const catalog = sources.map((source, index) => { const doc = detail.documents.find(doc => doc.id === source.id); return `[${index + 1}] ${source.name} · 검토된 합성 자료${doc ? `\n자료 성격: ${doc.category || '확인 필요'} · 적용 연도: ${doc.applicableYear || '확인 필요'} · 판본: ${doc.editionStatus === 'final' ? '확정' : doc.editionStatus === 'draft' ? '초안' : '확인 필요'}` : ''}`; }).concat([...new Map(historical.map(source => [source.documentId + ':' + source.location, source])).values()].map(source => `과거 연결 근거: ${source.name} · ${source.location} · 재검토 필요 — 과거 연결 기록 보존`)).join('\n\n');
  const chapters = [
    `| 항목 | 내용 |\n|---|---|\n| 업무명 | ${cell(detail.work.title)} |\n| 기관 | ${cell(office.organization)} |\n| 부서 | ${cell(office.department)} |\n| 실제 인계 기준일 | ${cell(office.handoverDate)} |\n| 인계자 | ${cell(office.sender)} |\n| 인수자 | ${cell(office.receiver)} |\n| 이번 인계 적용 기간 | ${cell(office.scopePeriod)} |`,
    section('overview', `${detail.work.purpose || '업무 목적 확인 필요'}\n\n업무 주기: ${detail.work.cycle || '확인 필요'}`),
    section('procedure', continuity.items.filter(item => item.kind === 'procedure').map(item => `${item.title}\n${item.content}\n담당: ${item.assignee || '확인 필요'} · ${REVIEW_LABEL[item.reviewStatus]} · ${evidence(item.evidence)}`).join('\n\n') || detail.steps.map((step, index) => `${index + 1}. ${step.title}: ${step.description}`).join('\n\n')),
    section('progress', `현황 기준일: ${office.progressAsOf || '확인 필요'}\n\n${office.progressSummary || '현재 추진 현황·실적 확인 필요. 지침을 현재 실적으로 해석하지 않았습니다.'}\n\n현황 근거: ${evidence(office.progressEvidence)}`),
    section('issues', continuity.items.filter(item => item.kind === 'issue').map(item => `${item.title} · ${item.resolution === 'open' ? '미결 유지' : '해결 기록 있음'} · ${REVIEW_LABEL[item.reviewStatus]}\n${item.content}\n확인할 사람: ${item.assignee || '확인 필요'}\n다음 확인: ${dueLabel(item.nextCheck)}\n근거: ${evidence(item.evidence)}`).join('\n\n') || '현안·미결사항 유무 확인 필요. 자료가 없다는 이유로 미결 없음으로 판단하지 않았습니다.'),
    section('schedule', continuity.schedules.map(item => `${item.title} · ${dueLabel(item.due)}\n담당: ${item.assignee || '확인 필요'}\n${item.task}\n${item.done ? '수행 확인됨' : '미완료'} · ${evidence(item.evidence)}`).concat(continuity.milestones.map(stage => `${stage.title} · ${stage.status === 'done' ? '완료 확인됨' : '진행 확인 필요'}\n산출물: ${stage.output || '확인 필요'}\n완료 조건: ${stage.completionCriteria || '확인 필요'}`)).join('\n\n') || '향후 일정과 단계 확인 필요'),
    section('resources', continuity.items.filter(item => item.kind === 'role' || item.kind === 'first-task').map(item => `${item.title}\n${item.content}\n${evidence(item.evidence)}`).join('\n\n') || '관계자 역할·권한 신청 경로·자료 보관 위치 확인 필요. 비밀번호·토큰을 포함하지 않습니다.'),
    `확인 필요 사항\n${questions.map(question => '- ' + question).join('\n') || '기본정보와 현황의 확인 질문을 보완했습니다. 문서와 원문 대조는 별도입니다.'}\n\n첨부·근거 목록\n${catalog || '선택한 근거 없음'}\n\n문서 내용 검토·현안 해결·업무 수행·전달·인수 확인을 각각 기록합니다. 서명·날인·결재 완료를 생성하지 않았습니다.`,
  ];
  return `# 사무인수인계서\n\n문서 검토 상태: 검토 전 초안\n\n문서 작성일: ${new Date(createdAt).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' })}\n\n${PV} 실제 문서 파일은 생성하지 않은 합성 미리보기입니다.\n\n범용 양식이며 특정 기관의 지정 서식으로 확인하지 않았습니다.\n\n${OFFICE_CHAPTERS.map((title, index) => `## ${index + 1}. ${title}\n\n${chapters[index]}`).join('\n\n')}`;
}

function seed(): { detail: WorkDetail; secrets: Record<string, string> } {
  const work: Work = {
    id: 'pv-work-1', title: '월말 정산 업무 (예시)', owner: '정하늘 (예시 인물)', cycle: '매월 말일 ~ 다음 달 3영업일',
    purpose: '거래처별 정산 금액을 회계 기록과 대조하고, 승인받은 결과를 보관하는 매월 업무입니다. (예시 데이터)',
    revision: 3, updatedAt: iso('2026-09-28T10:00:00'),
  };
  const documents: Document[] = [
    { id: '00000000-0000-4000-8000-000000000001', name: '월말정산_절차.hwpx', status: 'ready', pages: 12, createdAt: iso('2026-09-25T09:00:00'), secretReviewRequired: false,
      markdown: '# 월말 정산 업무 절차\n\n## 4. 금액 대조\n\n4.1 회계 시스템에서 내려받은 거래처별 거래 내역과 은행 입금 내역을 정산_검토표의 ‘대조’ 시트에 붙여 넣는다.\n\n4.2 금액이 일치하지 않으면 먼저 거래일자를 확인한다. 월말 마감 전후에 입금된 건은 다음 달 내역에 포함되어 차이가 생길 수 있다.\n\n4.3 거래일자를 맞춘 뒤에도 차이가 남는 건은 ‘차이 사유’ 열에 사유와 금액을 기록한다.\n\n4.4 차이 사유가 확인되지 않는 건은 정산 예외처리 절차에 따라 처리한다.\n\n## 5. 검토 요청\n\n5.1 대조가 끝난 검토표를 전자결재로 상신하고, 차이 사유가 있는 건은 별도 목록으로 첨부한다.\n\n5.2 검토자는 차이 사유와 증빙을 확인한 뒤 승인 또는 반려한다.' },
    { id: '00000000-0000-4000-8000-000000000002', name: '정산_예외처리.pdf', status: 'review-needed', pages: 8, createdAt: iso('2026-09-25T11:00:00'), secretReviewRequired: false,
      error: '스캔 문서입니다. 글자 인식 결과 2쪽의 확인이 필요합니다.',
      markdown: '# 정산 예외처리\n\n사유를 확인할 수 없는 차이는 예외 처리 대상으로 표시하고 검토 요청 때 함께 넘긴다.\n\n예외 처리 대상 목록에는 거래처, 금액, 확인한 날짜를 적는다.' },
    { id: '00000000-0000-4000-8000-000000000003', name: '정산_검토표.xlsx', status: 'ready', pages: 4, createdAt: iso('2026-09-26T09:30:00'), secretReviewRequired: false,
      markdown: '# 정산_검토표\n\n‘대조’ 시트 F열: 차이 사유와 금액을 입력한다.\n\n‘요약’ 시트: 거래처별 합계를 확인한다.' },
    { id: '00000000-0000-4000-8000-000000000004', name: '9월_거래내역.xlsx', status: 'processing', createdAt: iso('2026-10-01T09:00:00'), secretReviewRequired: false, markdown: '' },
    { id: '00000000-0000-4000-8000-000000000005', name: '시스템_접속안내.docx', status: 'review-needed', createdAt: iso('2026-09-27T09:00:00'), secretReviewRequired: true,
      markdown: '회계 시스템 접속 안내 (합성 문서)\n\n임시 값: 예시-합성-비밀값-0000 을 입력한다.' },
    { id: '00000000-0000-4000-8000-000000000006', name: '깨진_파일.hwp', status: 'failed', createdAt: iso('2026-09-27T10:00:00'), secretReviewRequired: false,
      error: '파일을 읽지 못했습니다. 다른 형식(HWPX·PDF)으로 저장한 뒤 다시 추가해 보세요.', markdown: '' },
  ];
  const confirmations: Confirmation[] = [
    { id: '00000000-0000-4000-8000-000000000101', question: '금액 차이의 허용 기준', assignee: '박지훈 (예시 인물)', answer: '', status: 'pending', updatedAt: iso('2026-09-27T10:00:00') },
    { id: '00000000-0000-4000-8000-000000000102', question: '최종 승인 기준', assignee: '박지훈 (예시 인물)', answer: '재무팀장 결재 후 확정한다. (예시)', status: 'answered', updatedAt: iso('2026-09-28T14:10:00') },
    { id: '00000000-0000-4000-8000-000000000103', question: '담당자 부재 시 대체 연락처', assignee: '', answer: '', status: 'pending', updatedAt: iso('2026-09-28T15:00:00') },
  ];
  const scenarios: Scenario[] = [
    { id: '00000000-0000-4000-8000-000000000201', title: '자료 수집', condition: '월말 마감 직후 자료를 모을 때', content: '1. 회계 시스템에서 거래 내역을 내려받는다.\n2. 은행 입금 내역을 조회한다. (예시)', status: 'approved', approvedBy: '정하늘 (예시 인물)', approvedAt: iso('2026-09-28T09:00:00'), sourceRevision: 3 },
    { id: '00000000-0000-4000-8000-000000000202', title: '금액 대조', condition: '거래 내역과 입금 내역의 금액이 다를 때', content: '[예시 초안]\n거래일자를 먼저 확인하고 남는 차이는 사유 열에 기록한다.', status: 'draft', sourceRevision: 3 },
    { id: '00000000-0000-4000-8000-000000000203', title: '검토 요청', condition: '대조를 끝내고 승인을 요청할 때', content: '전자결재로 상신한다. (예시)', status: 'needs-review', sourceRevision: 2 },
    { id: '00000000-0000-4000-8000-000000000204', title: '결과 보관', condition: '승인을 받은 뒤', content: '승인된 검토표를 공유 폴더에 보관한다. (예시)', status: 'approved', approvedBy: '정하늘 (예시 인물)', approvedAt: iso('2026-09-28T09:10:00'), sourceRevision: 3 },
  ];
  const credentials: Credential[] = [{ id: '00000000-0000-4000-8000-000000000301', system: '예시 회계 시스템', username: 'example-user', note: '합성 계정입니다. 실제 시스템과 무관합니다.', updatedAt: iso('2026-09-20T09:00:00') }];
  return {
    detail: {
      work,
      steps: [
        { title: '자료 수집', description: '회계 시스템 거래 내역과 은행 입금 내역을 모읍니다.' },
        { title: '금액 대조', description: '거래처별 금액을 검토표에 옮겨 차이를 찾습니다.' },
        { title: '검토 요청', description: '차이 사유를 정리해 검토자에게 승인을 요청합니다.' },
        { title: '결과 보관', description: '승인된 검토표와 증빙을 공유 폴더에 보관합니다.' },
      ],
      documents, confirmations, scenarios, credentials,
      continuity: monthlyContinuity(documents[0]),
    },
    secrets: { '00000000-0000-4000-8000-000000000301': '예시-합성-비밀값' },
  };
}

function monthlyContinuity(document: Document): Continuity {
  const date = (offset: number) => koreaToday(new Date(Date.now() + offset * 86400_000));
  const evidence: Citation[] = [{ id: document.id + '-step', documentId: document.id, sourceType: 'document', sourceId: document.id, name: document.name, location: '4. 금액 대조', text: document.markdown.split('\n\n')[2] }];
  const first: HandoverEntry = { id: crypto.randomUUID(), kind: 'first-task', title: '거래 내역과 은행 입금 내역 대조', content: '검토표의 대조 시트를 열고 거래처별 금액 차이를 확인합니다. 예시 일정이며 실제 업무 기한이 아닙니다.', assignee: '후임 담당자 (예시)', nextCheck: { precision: 'date', value: date(1), note: '합성 예시 · 실제 기한 아님' }, reviewStatus: 'pending', resolution: 'open', evidence, generatedBy: 'manual', updatedAt: nowIso() };
  const issue: HandoverEntry = { id: crypto.randomUUID(), kind: 'issue', title: '금액 차이의 허용 기준 확인', content: '자료에 허용 기준이 없어 기존 담당자에게 확인해야 합니다. 검토 여부와 현안 해결 여부는 별개로 기록합니다.', assignee: '정하늘 (예시 인물)', nextCheck: { precision: 'date', value: date(2), note: '합성 예시 확인일' }, reviewStatus: 'pending', resolution: 'open', evidence: [], generatedBy: 'manual', updatedAt: nowIso() };
  const milestoneId = crypto.randomUUID();
  return { items: [first, issue], schedules: [{ id: crypto.randomUUID(), title: first.title, assignee: first.assignee, due: first.nextCheck, task: '검토표에 금액 차이와 차이 사유를 남깁니다.', requiredMaterials: '월말정산_절차.hwpx · 정산_검토표.xlsx', reviewStatus: 'pending', evidence, itemId: first.id, milestoneId, done: false, updatedAt: nowIso() }, { id: crypto.randomUUID(), title: '정산 허용 기준 회신 확인', assignee: issue.assignee, due: issue.nextCheck, task: '회신을 받고 근거 자료에 기준을 기록합니다.', requiredMaterials: '기존 담당자 확인 답변', reviewStatus: 'pending', evidence: [], itemId: issue.id, done: false, updatedAt: nowIso() }], milestones: [{ id: milestoneId, title: '정산 검토표 승인', assignee: '검토자 (예시)', target: { precision: 'date', value: date(5), note: '합성 예시 · 실제 승인일 아님' }, output: '승인된 정산 검토표', completionCriteria: '차이 사유를 확인하고 검토자의 승인을 기록함', dependsOn: [], status: 'pending', updatedAt: nowIso() }], reviews: [], receipts: [] };
}

function find(d: WorkDetail, query: string): Citation[] {
  const grams = new Set<string>();
  const s = query.replace(/\s+/g, '');
  for (let i = 0; i < s.length - 1; i += 1) grams.add(s.slice(i, i + 2));
  const out: Citation[] = [];
  for (const doc of d.documents) {
    if (doc.secretReviewRequired || doc.status !== 'ready' || !doc.markdown) continue;
    doc.markdown.split(/\n{2,}/).forEach((p, i) => {
      const score = [...grams].filter((g) => p.replace(/\s+/g,'').includes(g)).length;
      if (score >= Math.max(1, Math.ceil(grams.size * 0.4))) out.push({ id: `${doc.id}-${i}`, documentId: doc.id, sourceType: 'document', sourceId: doc.id, name: doc.name, location: `추출문 문단 ${i + 1}`, text: p, score });
    });
  }
  for (const item of d.confirmations.filter(x => x.status === 'reviewed')) {
    const score = [...grams].filter(g => `${item.question}${item.answer}`.replace(/\s/g,'').includes(g)).length;
    if (score) out.push({ id: `confirmation-${item.id}`, documentId: `confirmation-${item.id}`, sourceType: 'confirmation', sourceId: item.id, name: item.question, location: '담당자 확인 답변', text: item.answer, score });
  }
  for (const item of d.scenarios.filter(x => x.status === 'approved')) {
    const score = [...grams].filter(g => `${item.title}${item.content}`.replace(/\s/g,'').includes(g)).length;
    if (score) out.push({ id: `scenario-${item.id}`, documentId: `scenario-${item.id}`, sourceType: 'scenario', sourceId: item.id, name: item.title, location: '승인된 매뉴얼', text: item.content, score });
  }
  return out.sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 5);
}

export function createPreviewApi(): WorkPackApi {
  const first = seed();
  const works = new Map<string, WorkDetail>([[first.detail.work.id, first.detail]]);
  const questions = new Map<string, QuestionRecord[]>();
  const folders = new Map<string, FolderMonitor[]>();
  const comparisons = new Map<string, { preview: PackageComparisonPreview; baseline: string; incoming: WorkDetail }>();
  const reports = new Map<string, HandoverDraft>();
  const folderPlans = new Map<string, FolderPlan>();
  const continuityProposals = new Map<string, { workId: string; baseline: string; expires: number; proposal: ContinuityProposal }>();
  const sourceState = (detail: WorkDetail) => new Map<string, string>([
    ...detail.documents.map(x => [x.id, JSON.stringify([x.name, x.markdown, x.status, x.secretReviewRequired, x.category, x.versionLabel, x.applicableYear, x.editionStatus])] as const),
    ...detail.confirmations.map(x => ['confirmation-' + x.id, JSON.stringify([x.question, x.answer, x.assignee, x.status])] as const),
    ...detail.scenarios.map(x => ['scenario-' + x.id, JSON.stringify([x.title, x.condition, x.content, x.status])] as const),
  ]);
  const sourceVersions = new Map<string, Map<string, string>>([[first.detail.work.id, sourceState(first.detail)]]);
  const officeReviewedFacts = new Map<string, string>();
  const secrets: Record<string, string> = { ...first.secrets };
  let settings: PublicSettings = {
    baseUrl: '', model: '', embeddingProvider: 'local', embeddingModel: 'Xenova/multilingual-e5-small',connectionMode:'api',apiProvider:'local',subscriptionProvider:'codex',allowExternalAi:false,
    setupComplete: true, hasApiKey: false,
  };
  const get = (id: string): WorkDetail => {
    const d = works.get(id);
    if (!d) throw new Error('예시 업무를 찾지 못했습니다.');
    return d;
  };
  const out = (id: string) => clone(get(id));
  const touch = (d: WorkDetail) => {
    const current = sourceState(d), previous = sourceVersions.get(d.work.id);
    if (previous) for (const item of [...getContinuity(d).items, ...getContinuity(d).schedules]) if (item.evidence.some(citation => previous.get(citation.documentId) !== current.get(citation.documentId))) item.reviewStatus = 'needs-review';
    if (d.officeHandover?.review.status === 'reviewed' && officeReviewedFacts.get(d.work.id) !== JSON.stringify(officeSnapshotData(d))) d.officeHandover.review.status = 'needs-review';
    sourceVersions.set(d.work.id, current); d.work.revision++; d.work.updatedAt = nowIso();
  };
  const operations = new Map<string, Operation>();
  const operation = async (id: string, kind: Operation['kind']) => { operations.set(id, { kind, status: 'running', completed: 0, total: 1, message: `${PV} 처리 동작 예시` }); await wait(500); if (operations.get(id)?.status === 'cancelled') throw new Error('작업을 취소했습니다.'); operations.set(id, { kind, status: 'done', completed: 1, total: 1 }); };
  const index = (d: WorkDetail) => { d.indexStatus = { state: 'ready', message: `${PV} 문서 검토 후 자동 색인 동작 예시 · 실제 모델은 실행하지 않았습니다.` }; };
  const folderList = (id: string) => { get(id);return folders.get(id) ?? []; };
  const source = (detail: WorkDetail, citation: Citation) => {
    const type = citation.sourceType ?? (citation.documentId.startsWith('confirmation-') ? 'confirmation' : citation.documentId.startsWith('scenario-') ? 'scenario' : 'document'), id = citation.sourceId ?? citation.documentId.replace(/^(?:confirmation|scenario)-/u, '');
    if (type === 'confirmation') {
      const item = detail.confirmations.find(item => item.id === id);
      return item ? { reviewed: item.status === 'reviewed', content: ['confirmation', item.question, item.answer, item.assignee, item.status] } : undefined;
    }
    if (type === 'scenario') {
      const item = detail.scenarios.find(item => item.id === id);
      return item ? { reviewed: item.status === 'approved', content: [item.title, item.condition, item.content, item.status] } : undefined;
    }
    const item = detail.documents.find(item => item.id === citation.documentId);
    return item ? { reviewed: item.status === 'ready' && !item.secretReviewRequired, content: ['document', item.name, item.markdown, item.status, item.secretReviewRequired, item.parseInfo?.sourceSha256 ?? '', item.category ?? '', item.versionLabel ?? '', item.applicableYear ?? '', item.editionStatus ?? ''] } : undefined;
  };
  const fingerprint = async (value: unknown) => {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
    return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  };
  const snapshot = (id: string) => JSON.stringify({ detail: get(id), questions: questions.get(id) ?? [] });
  const exportSources = (id: string): ExportSource[] => {
    const detail = get(id);
    return [
      ...detail.documents.map(document => ({ id: document.id, name: document.name, kind: 'document' as const, ready: document.status === 'ready' && !document.secretReviewRequired, status: document.secretReviewRequired ? '비밀값 검토 필요' : document.status === 'ready' ? '검토 완료' : document.status === 'failed' ? '처리 실패' : '검토·처리 필요' })),
      ...detail.confirmations.map(item => ({ id: 'confirmation-' + item.id, name: item.question, kind: 'confirmation' as const, ready: item.status === 'reviewed', status: item.status === 'reviewed' ? '담당자 검토 완료' : '담당자 확인 필요' })),
      ...detail.scenarios.map(item => ({ id: 'scenario-' + item.id, name: item.title, kind: 'scenario' as const, ready: item.status === 'approved', status: item.status === 'approved' ? '승인된 매뉴얼' : '미승인·재검토' })),
    ];
  };
  const exportSnapshot = (id: string) => fingerprint(officeSnapshotData(get(id)));
  const assertExportFresh = async (id: string, expected: string) => { if (await exportSnapshot(id) !== expected) throw new Error('업무 자료가 변경되었습니다. 최신 자료로 다시 생성하세요.'); };

  const continuitySave = (detail: WorkDetail, continuity: Continuity) => {
    detail.continuity = validateContinuity(continuity, detail); touch(detail); works.set(detail.work.id, detail); return clone(detail);
  };
  const history = (continuity: Continuity, target: ReviewRecord['target'], targetId: string, actor: string, reason: string, before: unknown, after: unknown) => {
    if (!actor.trim() || !reason.trim()) throw new Error('기록자와 변경 사유를 입력하세요.');
    continuity.reviews.push({ id: crypto.randomUUID(), target, targetId, actor: actor.trim(), reason: reason.trim(), at: nowIso(), before: before === undefined ? '' : JSON.stringify(before), after: after === undefined ? '' : JSON.stringify(after) });
  };
  const evidenceFor = async (detail: WorkDetail, evidence: Citation[], previous: Citation[] = [], reviewStatus?: HandoverEntry['reviewStatus']) => Promise.all(evidence.map(async citation => {
    const current = source(detail, citation), sourceFingerprint = current ? await fingerprint(current.content) : undefined;
    const historical = previous.find(old => old.documentId === citation.documentId && old.text === citation.text && old.location === citation.location && old.sourceFingerprint === citation.sourceFingerprint);
    const excerptExists = current?.content.some(text => typeof text === 'string' && text.includes(citation.text));
    if (historical && reviewStatus === 'needs-review' && (!current?.reviewed || citation.sourceFingerprint && citation.sourceFingerprint !== sourceFingerprint || !excerptExists)) return clone(historical);
    if (!current?.reviewed) throw new Error('검토 완료된 최신 출처만 연결할 수 있습니다.');
    if (citation.sourceFingerprint && citation.sourceFingerprint !== sourceFingerprint) throw new Error('출처가 변경되었습니다. 최신 원문을 다시 확인하세요.');
    if (!citation.text.trim() || !excerptExists) throw new Error('원문에 없는 출처 문구를 연결할 수 없습니다.');
    return { ...citation, sourceFingerprint };
  }));

  const officeReport = (id: string, draft: HandoverDraft): HandoverDraft => {
    if (draft.templateId !== 'office-v1') return draft;
    const status = getOfficeHandover(get(id)).review.status, line = '문서 검토 상태: ' + (status === 'reviewed' ? '검토 완료' : status === 'needs-review' ? '재검토 필요 초안' : '검토 전 초안'); let found = false;
    const markdown = draft.markdown.replace(/^문서 검토 상태:.*$/gmu, () => { if (found) return ''; found = true; return line; });
    return { ...draft, markdown: found ? markdown : markdown + '\n\n' + line + '\n' };
  };
  const revokeBodyReview = async (id: string, draft: HandoverDraft) => {
    const detail = get(id), office = detail.officeHandover;
    if (draft.templateId === 'office-v1' && office?.review.status === 'reviewed' && office.review.documentFingerprint !== await fingerprint(officeDocumentContent(draft))) {
      office.review.status = 'needs-review'; office.history.push({ id: crypto.randomUUID(), actor: '시스템 · 문서 편집 감지', at: nowIso(), reason: '검토한 문서 본문이 변경되어 다시 검토해야 합니다.', before: JSON.stringify(validateOfficeForm(office)), after: JSON.stringify(validateOfficeForm(office)), reviewStatus: 'needs-review' }); touch(detail);
    }
  };


  return {
    async subscriptionStatus(provider) { await wait(); return { provider,installed:false,authenticated:false,message:`${PV} 실제 CLI 설치·로그인 상태를 검사하지 않았습니다.` }; },
    async loginSubscription(provider) { await wait(); return { provider,installed:false,authenticated:false,message:`${PV} 실제 로그인은 실행하지 않았습니다. 데스크톱 앱에서 공식 CLI로 로그인하세요.` }; },
    async subscriptionModels(provider) { await operation('settings','connection'); const options=provider==='codex'?[{id:'preview-codex-model',label:'Codex 예시 모델',effortLevels:['low','medium','high','xhigh'] as const,defaultEffort:'medium' as const}]:CLAUDE_SUBSCRIPTION_MODELS; return {models:options.map(option=>option.id),options:options.map(option=>({...option,effortLevels:[...option.effortLevels]})),source:provider==='codex'?'cli-catalog':'official-models',message:`${PV} 합성 목록이며 실제 계정의 사용 가능 여부는 확인하지 않았습니다.`}; },
    async bootstrap(): Promise<Bootstrap> {
      await wait(150);
      return {
        settings: clone(settings), works: [...works.values()].map((d) => clone(d.work)), platform: 'preview',
        checks: [
          { name: '문서 변환', ready: true, detail: `${PV} 실제 검사 아님` },
          { name: '글자 인식', ready: true, detail: `${PV} 실제 검사 아님` },
          { name: '검색 데이터 저장소', ready: true, detail: `${PV} 실제 검사 아님` },
          { name: '로컬 검색 모델', ready: false, detail: `${PV} 미리보기에는 모델이 없습니다` },
        ],
      };
    },
    async saveSettings(s: AppSettings & { apiKey?: string }) {
      await wait();
      const { apiKey, ...rest } = s;
      settings = { ...rest, hasApiKey: !!apiKey || settings.hasApiKey && apiProvider(settings)===apiProvider(rest) && apiBaseUrl(settings)===apiBaseUrl(rest) }; // 키 값은 보관하지 않음
      return clone(settings);
    },
    async getModels(input) {
      await operation('settings', 'connection');
      const example = apiProvider(input)==='google'?'preview-gemini-model':apiProvider(input)==='anthropic'?'preview-claude-model':apiProvider(input)==='openai'?'preview-openai-model':'preview-local-model';
      return {models:[example]}; // 합성 목록만 제공하며 실제 API에 요청하지 않음
    },
    async testConnection() {
      await operation('settings', 'connection');
      return { ok: false, message: `${PV} 실제 AI에 연결하지 않았습니다. 연결 성공 여부는 Electron 앱에서만 확인할 수 있습니다.`, models: [] };
    },
    async testEmbedding() { await operation('settings', 'connection'); return { ok: false, provider: settings.embeddingProvider, model: settings.embeddingModel, fallback: false, message: `${PV} 실제 임베딩 모델을 실행하지 않았습니다. 데스크톱 앱에서 확인하세요.` }; },
    async createWork(input) {
      await wait();
      const d: WorkDetail = { work: { id: nid('pv-work'), ...input, revision: 1, updatedAt: nowIso() }, steps: [], documents: [], confirmations: [], scenarios: [], credentials: [], embedding: undefined };
      works.set(d.work.id, d);
      return clone(d);
    },
    async updateWork(id, input) { await wait(); const d = get(id); const { steps, ...work } = input; d.work = { ...d.work, ...work }; d.steps = clone(steps); touch(d); return out(id); },
    async deleteWork(id, expectedTitle) { await wait(); const d = get(id); if (expectedTitle !== d.work.title) throw new Error('삭제할 업무 이름을 정확히 입력하세요.'); if (operations.get(id)?.status === 'running') throw new Error('진행 중인 작업을 마친 뒤 삭제하세요.'); works.delete(id); operations.delete(id);questions.delete(id);folders.delete(id);reports.delete(id);folderPlans.delete(id);for (const [token, comparison] of comparisons) if (comparison.preview.targetId === id) comparisons.delete(token); },
    async duplicateWork(id) { await wait(); const d = out(id); d.work.id = nid('pv-work'); d.work.title += ' (복사본)'; d.work.revision = 1; touch(d); works.set(d.work.id, d);questions.set(d.work.id, clone(questions.get(id) ?? [])); return clone(d); },
    async getWork(id) { await wait(100); return out(id); },
    async loadSampleWork() { await wait(); const s = seed().detail; s.work.id = nid('pv-work'); works.set(s.work.id, s); sourceVersions.set(s.work.id, sourceState(s)); return clone(s); },
    async loadContinuitySample() {
      await wait(); const work: Work = { id: crypto.randomUUID(), title: '원격협진 운영 (예시)', owner: '인계 담당자 (예시)', purpose: '합성 자료로 원격협진 인수인계 흐름을 체험합니다.', cycle: '상시', revision: 1, updatedAt: nowIso() };
      const detail = makeContinuitySample(work, () => crypto.randomUUID()); works.set(work.id, detail); sourceVersions.set(work.id, sourceState(detail)); return clone(detail);
    },
    async addDocuments(id) {
      await operation(id, 'documents');
      const d = get(id);
      const n = d.documents.length + 1;
      d.documents.push({ id: nid('pv-d'), name: `예시_추가문서_${n}.txt`, status: 'review-needed', createdAt: nowIso(), secretReviewRequired: true, markdown: `${PV}\n\n합성 문서 ${n}의 추출문입니다. 실제 파일을 읽지 않았습니다.` });
      touch(d);
      return out(id);
    },
    async addDocumentFolder(id) { await operation(id, 'documents'); const d = get(id); d.documents.push({ id: nid('pv-d'), name: '예시_폴더문서.txt', status: 'review-needed', createdAt: nowIso(), secretReviewRequired: true, markdown: `${PV} 폴더 추가 동작 예시입니다. 실제 파일을 읽지 않았습니다.` }); return out(id); },
    async deleteDocument(id, documentId) { await operation(id, 'documents'); const d = get(id); d.documents = d.documents.filter(x => x.id !== documentId);touch(d); index(d); return out(id); },
    async replaceDocument(id, documentId) { await operation(id, 'documents'); const d = get(id); const doc = d.documents.find(x => x.id === documentId); if (!doc) throw new Error('문서가 없습니다.'); Object.assign(doc, { name: '교체된_예시문서.txt', status: 'review-needed', secretReviewRequired: true, error: undefined, markdown: `${PV} 교체된 예시 추출문입니다.` });touch(d); return out(id); },
    async retryDocument(id, documentId) { await operation(id, 'documents'); const d = get(id); const doc = d.documents.find(x => x.id === documentId); if (!doc) throw new Error('문서가 없습니다.'); Object.assign(doc, { status: 'review-needed', secretReviewRequired: true, error: undefined, markdown: `${PV} 재시도 후 추출문입니다.` }); return out(id); },
    async getOperation(id) { return clone(operations.get(id ?? 'transfer') ?? { kind: 'documents', status: 'idle', completed: 0 }); },
    async cancelOperation(id) { const key = id ?? 'transfer'; const op = operations.get(key); if (op) operations.set(key, { ...op, status: 'cancelled' }); },
    async reviewDocument(id, documentId, redactions) {
      await wait();
      const d = get(id);
      const doc = d.documents.find((x) => x.id === documentId);
      if (!doc) throw new Error('문서를 찾지 못했습니다.');
      for (const r of redactions) if (r) doc.markdown = doc.markdown.split(r).join('●●●●');
      doc.secretReviewRequired = false;
      doc.status = 'ready';
      touch(d);
      index(d);
      return out(id);
    },
    async openDocument() { await wait(100); },
    async getDocumentStructure(id, documentId) { await wait(); const doc = get(id).documents.find(item => item.id === documentId); if (!doc) throw new Error('문서를 찾지 못했습니다.'); return { documentId, parseInfo: { parser: 'kordoc', version: '합성 예시', format: doc.name.split('.').pop() ?? 'text', sourceSha256: '미리보기 · 실제 파일 해시가 아닙니다', parsedAt: nowIso(), blockCount: 1, options: {}, warnings: [] }, blocks: [{ type: 'paragraph', text: doc.markdown }], metadata: { title: doc.name, preview: true }, images: [{ id: 'pv-img', name: '합성_도표.png', mimeType: 'image/png', bytes: 68, sha256: '합성 해시' }], legacy: false }; },
    async getDocumentImage() { await wait(); return { dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2n8AAAAASUVORK5CYII=', mimeType: 'image/png', name: '합성_도표.png' }; },
    async search(id, query) { await wait(300); return find(get(id), query); },
    async ask(id, query, options): Promise<Answer> {
      await operation(id, 'chat');
      const history = questions.get(id) ?? [], parent = options?.parentId ? history.find(record => record.id === options.parentId) : undefined;
      if (options?.parentId && !parent) throw new Error('이 업무의 앞선 질문을 찾지 못했습니다.');
      const combined = [...find(get(id), query), ...(parent ? find(get(id), parent.question) : [])];
      const citations = [...new Map(combined.map(citation => [citation.id, citation])).values()].slice(0, 5);
      for (const citation of citations) citation.sourceFingerprint = await fingerprint(source(get(id), citation)?.content);
      const gaps = /기준|허용/.test(query) ? ['허용하는 차이의 기준은 예시 문서에서 찾지 못했습니다.'] : [];
      if (citations.length === 0 && gaps.length === 0) gaps.push('예시 문서에서 관련 내용을 찾지 못했습니다.');
      const answer: Answer = {
        text: citations.length ? `${PV} 실제 AI가 만든 답변이 아닙니다. ${parent ? `앞선 질문 ‘${parent.question}’의 문맥을 이어 ` : ''}예시 문서에서 찾은 관련 문단을 근거로 표시합니다.` : '',
        citations, gaps, mode: 'keyword',
      };
      const recordId = crypto.randomUUID();
      questions.set(id, [{ id: recordId, conversationId: parent?.conversationId ?? parent?.id ?? recordId, ...(parent ? { parentId: parent.id } : {}), question: query, answer: clone(answer), createdAt: nowIso() }, ...history]);
      return answer;
    },
    async listQuestions(id) {
      await wait(100);const detail = get(id), records = clone(questions.get(id) ?? []);
      for (const record of records) {
        const sources = [...new Map((await Promise.all(record.answer.citations.map(async citation => {
          const current = source(detail, citation);
          const state = !current ? 'removed' : !current.reviewed ? 'unreviewed' : !citation.sourceFingerprint ? 'unknown' : citation.sourceFingerprint === await fingerprint(current.content) ? 'current' : 'changed';
          return { documentId: citation.documentId, name: citation.name, state } as const;
        }))).map(source => [source.documentId, source])).values()];
        record.freshness = { state: sources.some(source => ['changed', 'removed', 'unreviewed'].includes(source.state)) ? 'changed' : !sources.length || sources.some(source => source.state === 'unknown') ? 'unknown' : 'current', sources };
      }
      return records;
    },
    async saveContinuityItem(id, input) {
      await wait(); const detail = out(id), c = getContinuity(detail), prior = input.id ? c.items.find(x => x.id === input.id) : undefined;
      if (input.id && !prior) throw new Error('인수인계 항목을 찾을 수 없습니다.');
      const entry: HandoverEntry = { id: prior?.id ?? crypto.randomUUID(), kind: input.kind, title: input.title, content: input.content, assignee: input.assignee, nextCheck: input.nextCheck, reviewStatus: input.reviewStatus, resolution: input.resolution, evidence: await evidenceFor(detail, input.evidence, prior?.evidence, input.reviewStatus), generatedBy: prior?.generatedBy ?? 'manual', updatedAt: nowIso() };
      history(c, 'item', entry.id, input.actor, input.reason, prior, entry); c.items = prior ? c.items.map(x => x.id === entry.id ? entry : x) : [...c.items, entry]; return continuitySave(detail, c);
    },
    async saveSchedule(id, input) {
      await wait(); const detail = out(id), c = getContinuity(detail), prior = input.id ? c.schedules.find(x => x.id === input.id) : undefined;
      if (input.id && !prior) throw new Error('일정을 찾을 수 없습니다.');
      const { actor, reason, ...fields } = input;
      const entry = { ...fields, id: prior?.id ?? crypto.randomUUID(), evidence: await evidenceFor(detail, input.evidence, prior?.evidence, input.reviewStatus), updatedAt: nowIso(), ...(input.done ? { completedBy: input.completedBy, completedAt: nowIso() } : { completedBy: undefined }) };
      history(c, 'schedule', entry.id, actor, reason, prior, entry); c.schedules = prior ? c.schedules.map(x => x.id === entry.id ? entry : x) : [...c.schedules, entry]; return continuitySave(detail, c);
    },
    async saveMilestone(id, input) {
      await wait(); const detail = out(id), c = getContinuity(detail), prior = input.id ? c.milestones.find(x => x.id === input.id) : undefined;
      if (input.id && !prior) throw new Error('마일스톤을 찾을 수 없습니다.');
      const { actor, reason, ...fields } = input;
      const entry = { ...fields, id: prior?.id ?? crypto.randomUUID(), updatedAt: nowIso(), ...(input.status === 'done' ? { confirmedBy: input.confirmedBy, confirmedAt: nowIso() } : { confirmedBy: undefined }) };
      history(c, 'milestone', entry.id, actor, reason, prior, entry); c.milestones = prior ? c.milestones.map(x => x.id === entry.id ? entry : x) : [...c.milestones, entry]; return continuitySave(detail, c);
    },
    async saveReceipt(id, input) {
      await wait(); if (input.kind === 'exported') throw new Error('내보냄 기록은 실제 묶음 저장 후에만 생성합니다.');
      const detail = out(id), c = getContinuity(detail);
      if (input.kind === 'received' && c.items.some(x => x.kind === 'issue' && x.resolution === 'open' && !input.acknowledgedIssueIds.includes(x.id))) throw new Error('모든 미결 현안을 인지했는지 확인하세요.');
      c.receipts.push({ ...input, id: crypto.randomUUID(), at: nowIso(), snapshot: await fingerprint(detail) }); return continuitySave(detail, c);
    },
    async deleteContinuityEntry(id, target, entryId, actor, reason) {
      await wait(); const detail = out(id), c = getContinuity(detail), entries = target === 'item' ? c.items : target === 'schedule' ? c.schedules : c.milestones, prior = entries.find(x => x.id === entryId);
      if (!prior) throw new Error('삭제할 항목을 찾을 수 없습니다.'); history(c, target, entryId, actor, reason, prior, undefined);
      if (target === 'item') { c.items = c.items.filter(x => x.id !== entryId); for (const item of c.schedules) if (item.itemId === entryId) { delete item.itemId; item.reviewStatus = 'needs-review'; } }
      if (target === 'schedule') c.schedules = c.schedules.filter(x => x.id !== entryId);
      if (target === 'milestone') { c.milestones = c.milestones.filter(x => x.id !== entryId); for (const item of c.milestones) item.dependsOn = item.dependsOn.filter(x => x !== entryId); for (const item of c.schedules) if (item.milestoneId === entryId) { delete item.milestoneId; item.reviewStatus = 'needs-review'; } }
      return continuitySave(detail, c);
    },
    async previewContinuity(id, sourceIds) {
      const baseline = snapshot(id); await operation(id, 'documents'); if (snapshot(id) !== baseline) throw new Error('작성 중 업무가 변경되었습니다. 다시 비교하세요.');
      const detail = get(id), available = exportSources(id), c = getContinuity(detail);
      if (!sourceIds.length || new Set(sourceIds).size !== sourceIds.length || sourceIds.some(sourceId => !available.some(x => x.id === sourceId && x.ready))) throw new Error('검토 완료된 근거 자료를 선택하세요.');
      const items: HandoverEntry[] = [], schedules: ScheduleItem[] = [];
      for (const sourceId of sourceIds) {
        const info = available.find(x => x.id === sourceId)!;
        const original = info.kind === 'document' ? detail.documents.find(x => x.id === sourceId)!.markdown : info.kind === 'confirmation' ? detail.confirmations.find(x => 'confirmation-' + x.id === sourceId)!.answer : detail.scenarios.find(x => 'scenario-' + x.id === sourceId)!.content;
        const excerpt = original.split(/\n{2,}/u).find(line => line.trim() && !line.startsWith('#')) ?? original;
        const citation: Citation = { id: crypto.randomUUID(), documentId: sourceId, sourceType: info.kind, sourceId: sourceId.replace(/^(?:confirmation|scenario)-/u, ''), name: info.name, location: info.kind === 'document' ? '추출 본문' : '담당자 확인·승인 내용', text: excerpt };
        const evidence = await evidenceFor(detail, [citation]), title = info.name + ' 처리 절차';
        items.push({ id: c.items.find(x => x.title === title)?.id ?? crypto.randomUUID(), kind: 'procedure', title, content: excerpt, assignee: '', nextCheck: { ...EMPTY_DUE, note: '예시 검토안 · 기한은 담당자 확인 필요' }, reviewStatus: 'pending', resolution: 'open', evidence, generatedBy: 'manual', updatedAt: nowIso() });
        const scheduleTitle = info.name + ' 업무 확인';
        schedules.push({ id: c.schedules.find(x => x.title === scheduleTitle)?.id ?? crypto.randomUUID(), title: scheduleTitle, assignee: '', due: { ...EMPTY_DUE, note: '원문에서 확정 기한을 추정하지 않았습니다.' }, task: '원문과 담당자를 확인하고 수행할 일을 정리하세요.', requiredMaterials: info.name, reviewStatus: 'pending', evidence, done: false, updatedAt: nowIso() });
      }
      const proposal: ContinuityProposal = { token: crypto.randomUUID(), items, schedules, warnings: [`${PV} 원문에서 발췌한 고정 예시입니다. 실제 AI를 실행하지 않았으며 기한·담당자를 확정하지 않았습니다.`] };
      continuityProposals.set(proposal.token, { workId: id, baseline, expires: Date.now() + 15 * 60_000, proposal }); return clone(proposal);
    },
    async applyContinuity(id, token, selectedKeys) {
      await wait(); const pending = continuityProposals.get(token), detail = out(id), c = getContinuity(detail);
      if (!pending || pending.workId !== id || pending.expires < Date.now()) throw new Error('검토안이 만료되었습니다. 다시 생성하세요.');
      if (snapshot(id) !== pending.baseline) throw new Error('생성 이후 업무가 변경되었습니다. 기존 편집을 보존하고 다시 비교하세요.');
      const available = new Set([...pending.proposal.items.map(x => 'item:' + x.id), ...pending.proposal.schedules.map(x => 'schedule:' + x.id)]);
      if (!selectedKeys.length || new Set(selectedKeys).size !== selectedKeys.length || selectedKeys.some(key => !available.has(key))) throw new Error('제안된 변경 중 반영할 항목을 선택하세요.');
      for (const item of pending.proposal.items.filter(x => selectedKeys.includes('item:' + x.id))) {
        const prior = c.items.find(x => x.id === item.id), value = { ...item, resolution: prior?.resolution ?? item.resolution }; history(c, 'item', item.id, '예시 검토안 선택 반영', '원문과 비교할 검토 전 초안', prior, value); c.items = prior ? c.items.map(x => x.id === item.id ? value : x) : [...c.items, value];
      }
      for (const item of pending.proposal.schedules.filter(x => selectedKeys.includes('schedule:' + x.id))) {
        const prior = c.schedules.find(x => x.id === item.id), value = { ...item, ...(prior?.done ? { done: true, completedBy: prior.completedBy, completedAt: prior.completedAt } : {}), ...(prior?.itemId ? { itemId: prior.itemId } : {}), ...(prior?.milestoneId ? { milestoneId: prior.milestoneId } : {}) }; history(c, 'schedule', item.id, '예시 검토안 선택 반영', '원문과 비교할 검토 전 일정', prior, value); c.schedules = prior ? c.schedules.map(x => x.id === item.id ? value : x) : [...c.schedules, value];
      }
      const result = continuitySave(detail, c); continuityProposals.delete(token); return result;
    },
    async dismissContinuity(token) { continuityProposals.delete(token); },
    async saveOfficeHandover(id, input) {
      await wait();
      if (!input.actor.trim() || !input.reason.trim()) throw new Error('기록자와 변경·검토 사유를 입력하세요.');
      const detail = out(id), previous = getOfficeHandover(detail), form = validateOfficeForm(input), now = nowIso();
      for (const citation of form.progressEvidence) {
        const doc = detail.documents.find(doc => doc.id === citation.documentId), answer = detail.confirmations.find(answer => 'confirmation-' + answer.id === citation.documentId);
        if (doc ? doc.category !== 'record' || doc.status !== 'ready' || doc.secretReviewRequired || !doc.markdown.includes(citation.text) : !answer || answer.status !== 'reviewed' || !answer.answer.includes(citation.text)) throw new Error('현황 근거는 검토 완료된 수행 기록 또는 담당자 답변을 선택하세요.');
      }
      const office: OfficeHandover = { ...form, revision: previous.revision + 1, updatedAt: now, review: { status: 'draft', reviewer: '', at: '', fingerprint: '' }, history: clone(previous.history) };
      detail.officeHandover = office;
      if (input.reviewStatus === 'reviewed') {
        if ([form.organization, form.department, form.handoverDate, form.sender, form.receiver].some(value => !value.trim())) throw new Error('기관·부서·인계 기준일·인계자·인수자를 먼저 확인하세요.');
        if ([...getContinuity(detail).items, ...getContinuity(detail).schedules].some(item => item.reviewStatus !== 'reviewed')) throw new Error('검토 전·재검토 항목과 일정을 먼저 확인하세요. 미결의 해결 여부는 별도입니다.');
        const report = reports.get(id);
        if (!report || report.templateId !== 'office-v1' || report.snapshot !== await exportSnapshot(id) || await fingerprint(officeSnapshotData(detail)) !== await fingerprint(officeSnapshotData(get(id)))) throw new Error('기본정보를 저장한 뒤 최신 문서 초안을 생성·저장하고 미리보기를 확인하세요.');
        office.review = { status: 'reviewed', reviewer: input.actor.trim(), at: now, fingerprint: await fingerprint(officeSnapshotData(detail)), documentFingerprint: await fingerprint(officeDocumentContent(report)) };
      }
      office.history.push({ id: crypto.randomUUID(), actor: input.actor.trim(), at: now, reason: input.reason.trim(), before: JSON.stringify(validateOfficeForm(previous)), after: JSON.stringify(form), reviewStatus: input.reviewStatus });
      detail.officeHandover = validateOfficeHandover(office, detail);
      if (office.review.status === 'reviewed') officeReviewedFacts.set(id, JSON.stringify(officeSnapshotData(detail)));
      touch(detail); works.set(id, detail); return clone(detail);
    },
    async saveDocumentClassification(id, documentId, category, versionLabel, metadata) {
      await wait(); const detail = get(id), document = detail.documents.find(x => x.id === documentId); if (!document) throw new Error('문서를 찾지 못했습니다.');
      if (!['official', 'procedure', 'record', 'memo', 'other'].includes(category)) throw new Error('자료 구분을 선택하세요.');
      document.category = category; document.versionLabel = versionLabel.trim();
      if (metadata) { document.applicableYear = metadata.applicableYear; document.editionStatus = metadata.editionStatus; }
      touch(detail); return out(id);
    },
    async exportHandoverPackage(id) { get(id); await operation(id, 'export'); return { path: '(미리보기: 실제 인계 묶음을 저장하지 않았습니다)', warnings: [`${PV} 실제 ZIP·HWPX·암호화 묶음을 만들지 않았으며 내보냄·인수 완료 기록을 생성하지 않았습니다.`] }; },
    async saveHandoverItem(id, input) {
      await wait();const detail = get(id), checklist = getHandoverChecklist(detail), previous = input.id ? checklist.items.find(item => item.id === input.id) : undefined;
      if (input.id && !previous) throw new Error('점검 항목을 찾을 수 없습니다.');
      if (input.done && (!input.assignee.trim() || !input.checkedBy?.trim())) throw new Error('완료 처리하려면 담당자와 완료 확인자를 입력하세요.');
      const item = { id: previous?.id ?? crypto.randomUUID(), title: input.title.trim(), role: input.role, assignee: input.assignee.trim(), note: input.note, done: input.done, updatedAt: nowIso(), ...(input.done ? { checkedBy: input.checkedBy!.trim(), checkedAt: nowIso() } : {}) };
      detail.handover = validateHandover({ items: previous ? checklist.items.map(existing => existing.id === item.id ? item : existing) : [...checklist.items, item] });touch(detail);return out(id);
    },
    async deleteHandoverItem(id, itemId) {
      await wait();const detail = get(id), checklist = getHandoverChecklist(detail);
      if (!checklist.items.some(item => item.id === itemId)) throw new Error('점검 항목을 찾을 수 없습니다.');
      detail.handover = { items: checklist.items.filter(item => item.id !== itemId) };touch(detail);return out(id);
    },
    async listFolderMonitors(id) { await wait(100);return clone(folderList(id)); },
    async addFolderMonitor(id) {
      await wait();const monitors = folderList(id), firstDoc = get(id).documents.find(doc => doc.status === 'ready');
      monitors.push({ id: crypto.randomUUID(), name: '합성 예시 문서 폴더', checkedAt: nowIso(), changes: [
        { id: crypto.randomUUID(), kind: 'added', name: '폴더_새안내.txt', relativePath: '예시/폴더_새안내.txt' },
        ...(firstDoc ? [{ id: crypto.randomUUID(), kind: 'changed' as const, name: firstDoc.name, relativePath: firstDoc.name, documentId: firstDoc.id }] : []),
      ] });folders.set(id, monitors);return clone(monitors);
    },
    async scanFolderMonitors(id) { await wait(100);const monitors = folderList(id);for (const monitor of monitors) monitor.checkedAt = nowIso();return clone(monitors); },
    async removeFolderMonitor(id, monitorId) { await wait();const monitors = folderList(id).filter(monitor => monitor.id !== monitorId);folders.set(id, monitors);return clone(monitors); },
    async applyFolderChange(id, monitorId, changeId) {
      await operation(id, 'documents');const detail = get(id), monitor = folderList(id).find(monitor => monitor.id === monitorId), change = monitor?.changes.find(change => change.id === changeId);
      if (!monitor || !change) throw new Error('확인할 폴더 변경을 찾지 못했습니다.');
      if (change.kind === 'deleted') detail.documents = detail.documents.filter(doc => doc.id !== change.documentId);
      else {
        const existing = detail.documents.find(doc => doc.id === change.documentId);
        const doc: Document = { id: existing?.id ?? crypto.randomUUID(), name: change.name, createdAt: existing?.createdAt ?? nowIso(), status: 'review-needed', secretReviewRequired: true, markdown: `${PV}\n\n폴더최신화예시(qzfolderdelta93): 정산 업무 변경 안내입니다. 실제 폴더나 원본 파일을 읽지 않았습니다.` };
        if (existing) detail.documents[detail.documents.indexOf(existing)] = doc;else detail.documents.push(doc);
      }
      monitor.changes = monitor.changes.filter(item => item.id !== changeId);touch(detail);index(detail);return out(id);
    },
    async previewPackageComparison(id, password) {
      if (!password) throw new Error('비교할 파일의 암호를 입력하세요.');
      await operation('transfer', 'import');const detail = get(id), incoming = clone(detail), token = crypto.randomUUID();
      incoming.work.purpose += '\n합성 개정: 인계 후 정산 결과를 추가 확인합니다.';
      const changes: PackageComparisonPreview['changes'] = [{ key: 'work:update', category: 'work', kind: 'update', label: '업무 목적', before: detail.work.purpose, after: incoming.work.purpose }];
      if (incoming.documents[0]) { incoming.documents[0].markdown += '\n\n합성 개정: 검토자 확인 절차가 추가되었습니다.';changes.push({ key: `documents:update:${incoming.documents[0].id}`, category: 'documents', kind: 'update', label: incoming.documents[0].name, before: detail.documents[0].markdown, after: incoming.documents[0].markdown }); }
      const added: Document = { id: crypto.randomUUID(), name: '추가_인계문서.txt', status: 'review-needed', secretReviewRequired: true, createdAt: nowIso(), markdown: `${PV} 합성 패키지에 추가된 업무 문서입니다.` };
      incoming.documents.push(added);changes.push({ key: `documents:add:${added.id}`, category: 'documents', kind: 'add', label: added.name, after: added.markdown });
      const removed = detail.documents.at(-1);
      if (removed && removed.id !== detail.documents[0]?.id) { incoming.documents = incoming.documents.filter(doc => doc.id !== removed.id);changes.push({ key: `documents:remove:${removed.id}`, category: 'documents', kind: 'remove', label: removed.name, before: removed.markdown || '예시 문서 메타데이터' }); }
      incoming.work.revision++;
      const preview: PackageComparisonPreview = { token, targetId: id, targetRevision: detail.work.revision, incomingTitle: detail.work.title, incomingRevision: incoming.work.revision, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), changes, warnings: [`${PV} 합성 개정 비교입니다. 실제 .workpack 파일 선택·암호 검사·복호화는 실행하지 않았습니다.`, '처음에는 아무 항목도 선택하지 않습니다. 삭제는 별도로 선택하고 확인하세요.'] };
      comparisons.set(token, { preview, baseline: snapshot(id), incoming });return clone(preview);
    },
    async applyPackageComparison(id, token, selectedKeys) {
      const staged = comparisons.get(token);
      if (!staged || staged.preview.targetId !== id || Date.parse(staged.preview.expiresAt) < Date.now()) throw new Error('비교가 만료되었습니다. 다시 비교하세요.');
      if (snapshot(id) !== staged.baseline) throw new Error('비교 후 업무가 변경되었습니다. 다시 비교하세요.');
      if (!selectedKeys.length || selectedKeys.some(key => !staged.preview.changes.some(change => change.key === key))) throw new Error('반영할 변경을 선택하세요.');
      await operation('transfer', 'import');
      if (snapshot(id) !== staged.baseline) throw new Error('비교 후 업무가 변경되었습니다. 다시 비교하세요.');
      const detail = out(id);
      for (const change of staged.preview.changes.filter(change => selectedKeys.includes(change.key))) {
        if (change.category === 'work') detail.work.purpose = staged.incoming.work.purpose;
        if (change.category === 'documents') {
          const documentId = change.key.split(':').at(-1)!;
          if (change.kind === 'remove') detail.documents = detail.documents.filter(doc => doc.id !== documentId);
          else {
            const doc = clone(staged.incoming.documents.find(doc => doc.id === documentId)!);doc.status = 'review-needed';doc.secretReviewRequired = true;
            const at = detail.documents.findIndex(item => item.id === documentId);if (at >= 0) detail.documents[at] = doc;else detail.documents.push(doc);
          }
        }
      }
      touch(detail);index(detail);works.set(id, detail);comparisons.delete(token);return out(id);
    },
    async dismissPackageComparison(token) { comparisons.delete(token); },
    async saveConfirmation(id, input) {
      await wait();
      const d = get(id);
      if (input.status === 'reviewed' && (!input.answer.trim() || !input.assignee.trim())) throw new Error('검토 완료로 바꾸려면 답변과 담당자가 필요합니다.');
      const item: Confirmation = { id: input.id ?? nid('pv-c'), question: input.question, assignee: input.assignee, answer: input.answer, status: input.status, updatedAt: nowIso() };
      const i = d.confirmations.findIndex((c) => c.id === item.id);
      if (i >= 0) d.confirmations[i] = item; else d.confirmations.push(item);
      touch(d);
      return out(id);
    },
    async generateMissingQuestions(id) { await wait(); const d = get(id); for (const [key, label] of [['purpose','업무 목적'],['inputs','입력 자료'],['outputs','산출물'],['systems','사용 시스템'],['cycle','업무 주기']] as const) { const question = `${label}은 무엇인가요?`; if (!d.work[key] && !d.confirmations.some(x => x.question === question)) d.confirmations.push({ id: nid('pv-c'), question, assignee: d.work.owner, answer: '', status: 'pending', updatedAt: nowIso() }); } if (!d.steps.length && !d.confirmations.some(x => x.question === '업무 수행 순서는 어떻게 되나요?')) d.confirmations.push({ id: nid('pv-c'), question: '업무 수행 순서는 어떻게 되나요?', assignee: d.work.owner, answer: '', status: 'pending', updatedAt: nowIso() }); return out(id); },
    async saveScenario(id, input) {
      await wait();
      const d = get(id);
      const item: Scenario = { ...input, id: input.id ?? nid('pv-s'), sourceRevision: d.work.revision };
      const i = d.scenarios.findIndex((s) => s.id === item.id);
      if (i >= 0) d.scenarios[i] = item; else d.scenarios.push(item);
      touch(d);
      return out(id);
    },
    async generateScenario(id, title, condition, options) {
      await operation(id, 'chat');
      const d = get(id);
      const sources = d.documents.filter(doc => doc.status === 'ready' && !doc.secretReviewRequired && (!options?.sourceIds?.length || options.sourceIds.includes(doc.id))).map(doc => ({ id: `source-${doc.id}`, documentId: doc.id, sourceId: doc.id, sourceType: 'document' as const, name: doc.name, location: '합성 추출문', text: doc.markdown }));
      d.scenarios.push({ id: nid('pv-s'), title, condition, status: 'draft', sourceRevision: d.work.revision, templateId: options?.templateId, sources, content: `${PV}\n실제 AI가 만든 초안이 아닙니다. 승인 전에 직접 작성·검토하세요.\n\n${SCENARIO_TEMPLATES.find(t => t.id === options?.templateId)?.content ?? ''}` });
      return out(id);
    },
    async previewScenario(id, scenarioId) { await wait(); const sc = get(id).scenarios.find(x => x.id === scenarioId); if (!sc) throw new Error('매뉴얼을 찾지 못했습니다.'); return { markdown: sc.content, validated: false, message: `${PV} 내용 미리보기입니다. 실제 HWPX 변환 검사는 데스크톱 앱에서만 실행됩니다.` }; },
    async exportScenario() { await wait(); return { path: '(미리보기: 실제 파일을 저장하지 않았습니다)' }; },
    async saveCredential(id, input) {
      await wait();
      const d = get(id);
      const cid = input.id ?? nid('pv-k');
      secrets[cid] = '예시-합성-비밀값'; // 미리보기에서 사용자 비밀값은 보관하지 않습니다.
      const item: Credential = { id: cid, system: input.system, username: input.username, note: input.note, expiresAt: input.expiresAt, deviceBound: input.deviceBound, attachments: d.credentials.find(cr => cr.id === cid)?.attachments, updatedAt: nowIso() };
      const i = d.credentials.findIndex((c) => c.id === cid);
      if (i >= 0) d.credentials[i] = item; else d.credentials.push(item);
      return out(id);
    },
    async attachCredentialFiles(id, credentialId) { await wait(); const d = get(id); const cr = d.credentials.find(x => x.id === credentialId); if (!cr) throw new Error('계정을 찾지 못했습니다.'); cr.attachments = [...(cr.attachments ?? []), { id: nid('pv-attachment'), name: '합성_인증서.pfx', bytes: 128, sha256: '예시 해시 · 실제 인증서가 아닙니다' }]; return out(id); },
    async exportCredentialFile() { await wait(); return { path: '(미리보기: 실제 인증서 파일을 저장하지 않았습니다)' }; },
    async removeCredentialFile(id, credentialId, attachmentId) { await wait(); const d = get(id); const cr = d.credentials.find(x => x.id === credentialId); if (!cr) throw new Error('계정을 찾지 못했습니다.'); cr.attachments = cr.attachments?.filter(x => x.id !== attachmentId); return out(id); },
    async revealCredential(_id, credentialId) { await wait(200); return secrets[credentialId] ?? ''; },
    async getExportWorkspace(id) {
      await wait(100);
      const snapshot = await exportSnapshot(id), stored = reports.get(id), report = stored ? officeReport(id, stored) : null, plan = folderPlans.get(id) ?? null;
      return clone({ snapshot, aiReady: false, sources: exportSources(id), report, folders: plan, reportStale: !!report && report.snapshot !== snapshot, foldersStale: !!plan && plan.snapshot !== snapshot });
    },
    async generateHandoverDraft(id, options) {
      const baseline = await exportSnapshot(id);
      await operation(id, 'export');
      const detail = get(id), sources = exportSources(id).filter(source => source.ready && options.sourceIds.includes(source.id));
      if (baseline !== await exportSnapshot(id)) throw new Error('초안 작성 중 업무가 변경되었습니다. 기존 본문을 보존했습니다.');
      const now = nowIso(), draft: HandoverDraft = { templateId: 'office-v1', snapshot: baseline, createdAt: now, updatedAt: now, mode: 'template', sourceIds: sources.map(source => source.id), warnings: [`${PV} 실제 AI 작성·HWPX 검증은 하지 않았습니다.`, '범용 사무인수인계서이며 특정 기관의 지정 서식은 아닙니다.'], markdown: previewOfficeMarkdown(detail, sources, now) };
      await revokeBodyReview(id, draft);
      reports.set(id, clone(draft)); return clone(draft);
    },
    async saveHandoverDraft(id, draft) { await wait(); const prior = reports.get(id); if (!prior) throw new Error('초안을 먼저 만드세요.'); await assertExportFresh(id, draft.snapshot); const next = { ...prior, markdown: draft.markdown, updatedAt: nowIso() }; await revokeBodyReview(id, next); const controlled = officeReport(id, next); reports.set(id, controlled); return clone(controlled); },
    async exportHandoverDocument(id) { const report = reports.get(id); if (!report) throw new Error('초안을 먼저 만드세요.'); await assertExportFresh(id, report.snapshot); await operation(id, 'export'); return { path: '(미리보기: 실제 HWPX를 저장하지 않았습니다)', warnings: [`${PV} 실제 문서 생성·검증은 하지 않았습니다.`] }; },
    async generateFolderPlan(id) {
      await operation(id, 'export'); const detail = get(id);
      const plan: FolderPlan = { snapshot: await exportSnapshot(id), createdAt: nowIso(), updatedAt: nowIso(), mode: 'template', rootName: detail.work.title.replace(/[<>:"/\\|?*]/g, '_') + '_인수인계자료_20261027', warnings: [`${PV} 실제 원본을 읽거나 분류하지 않았습니다.`], entries: detail.documents.map(document => ({ documentId: document.id, folder: document.status === 'ready' && !document.secretReviewRequired ? /\.(?:xls|xlsx)$/i.test(document.name) ? '03_서식' : '02_처리절차' : '99_분류확인필요', fileName: document.name, included: document.status === 'ready' && !document.secretReviewRequired, reason: document.status === 'ready' && !document.secretReviewRequired ? '검토된 예시 자료 · 수동 분류 가능' : '검토·처리 필요 · 기본 제외' })) };
      folderPlans.set(id, clone(plan)); return clone(plan);
    },
    async saveFolderPlan(id, plan) { await wait(); await assertExportFresh(id, plan.snapshot); const next = { ...clone(plan), updatedAt: nowIso() }; folderPlans.set(id, next); return clone(next); },
    async exportFolderPlan(id, options) { if (!options.acknowledgeOriginals) throw new Error('선택한 원본 검토에 동의하세요.'); const plan = folderPlans.get(id); if (!plan || !plan.entries.some(entry => entry.included)) throw new Error('포함할 문서를 선택하세요.'); await assertExportFresh(id, plan.snapshot); await operation(id, 'export'); return { path: '(미리보기: 실제 ZIP을 저장하지 않았습니다)', warnings: [`${PV} 원본 파일을 내보내지 않았습니다.`] }; },
    async exportWork() { await operation('transfer', 'export'); return { path: '(미리보기: 실제 파일을 만들지 않았습니다)', warnings: ['디자인 미리보기에서는 암호화 파일을 만들지 않습니다.'] }; },
    async importWork() {
      await operation('transfer', 'import');
      const s = seed().detail;
      s.work.id = nid('pv-work');
      s.work.title = '가져온 업무 (예시)';
      works.set(s.work.id, s);
      return clone(s);
    },
    async dismissPackage() { await wait(); },
    async rebuildIndex(id) { await operation(id, 'index'); index(get(id)); return out(id); },
  };
}
