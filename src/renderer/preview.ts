import type {
  Answer, AppSettings, Bootstrap, Citation, Confirmation, Credential, Document, Operation, PublicSettings, QuestionRecord, Scenario, Work, WorkDetail, WorkPackApi,
} from '../shared/contracts';
import { SCENARIO_TEMPLATES } from '../shared/templates';
import { apiBaseUrl, apiProvider } from '../shared/ai-providers';
import { CLAUDE_SUBSCRIPTION_MODELS } from '../shared/subscription-models';

/** 브라우저 미리보기 전용 예시 어댑터. 모든 값은 소스 내 합성 데이터이며 메모리에만 존재합니다. */
const PV = '[디자인 미리보기 · 예시 데이터]';
const wait = (ms = 250) => new Promise<void>((r) => setTimeout(r, ms));
let seq = 100;
const nid = (p: string) => `${p}-${++seq}`;
const iso = (d: string) => new Date(d).toISOString();
const nowIso = () => new Date().toISOString();
const clone = <T,>(v: T): T => structuredClone(v);

function seed(): { detail: WorkDetail; secrets: Record<string, string> } {
  const work: Work = {
    id: 'pv-work-1', title: '월말 정산 업무 (예시)', owner: '정하늘 (예시 인물)', cycle: '매월 말일 ~ 다음 달 3영업일',
    purpose: '거래처별 정산 금액을 회계 기록과 대조하고, 승인받은 결과를 보관하는 매월 업무입니다. (예시 데이터)',
    revision: 3, updatedAt: iso('2026-09-28T10:00:00'),
  };
  const documents: Document[] = [
    { id: 'pv-d1', name: '월말정산_절차.hwpx', status: 'ready', pages: 12, createdAt: iso('2026-09-25T09:00:00'), secretReviewRequired: false,
      markdown: '# 월말 정산 업무 절차\n\n## 4. 금액 대조\n\n4.1 회계 시스템에서 내려받은 거래처별 거래 내역과 은행 입금 내역을 정산_검토표의 ‘대조’ 시트에 붙여 넣는다.\n\n4.2 금액이 일치하지 않으면 먼저 거래일자를 확인한다. 월말 마감 전후에 입금된 건은 다음 달 내역에 포함되어 차이가 생길 수 있다.\n\n4.3 거래일자를 맞춘 뒤에도 차이가 남는 건은 ‘차이 사유’ 열에 사유와 금액을 기록한다.\n\n4.4 차이 사유가 확인되지 않는 건은 정산 예외처리 절차에 따라 처리한다.\n\n## 5. 검토 요청\n\n5.1 대조가 끝난 검토표를 전자결재로 상신하고, 차이 사유가 있는 건은 별도 목록으로 첨부한다.\n\n5.2 검토자는 차이 사유와 증빙을 확인한 뒤 승인 또는 반려한다.' },
    { id: 'pv-d2', name: '정산_예외처리.pdf', status: 'review-needed', pages: 8, createdAt: iso('2026-09-25T11:00:00'), secretReviewRequired: false,
      error: '스캔 문서입니다. 글자 인식 결과 2쪽의 확인이 필요합니다.',
      markdown: '# 정산 예외처리\n\n사유를 확인할 수 없는 차이는 예외 처리 대상으로 표시하고 검토 요청 때 함께 넘긴다.\n\n예외 처리 대상 목록에는 거래처, 금액, 확인한 날짜를 적는다.' },
    { id: 'pv-d3', name: '정산_검토표.xlsx', status: 'ready', pages: 4, createdAt: iso('2026-09-26T09:30:00'), secretReviewRequired: false,
      markdown: '# 정산_검토표\n\n‘대조’ 시트 F열: 차이 사유와 금액을 입력한다.\n\n‘요약’ 시트: 거래처별 합계를 확인한다.' },
    { id: 'pv-d4', name: '9월_거래내역.xlsx', status: 'processing', createdAt: iso('2026-10-01T09:00:00'), secretReviewRequired: false, markdown: '' },
    { id: 'pv-d5', name: '시스템_접속안내.docx', status: 'review-needed', createdAt: iso('2026-09-27T09:00:00'), secretReviewRequired: true,
      markdown: '회계 시스템 접속 안내 (합성 문서)\n\n임시 값: 예시-합성-비밀값-0000 을 입력한다.' },
    { id: 'pv-d6', name: '깨진_파일.hwp', status: 'failed', createdAt: iso('2026-09-27T10:00:00'), secretReviewRequired: false,
      error: '파일을 읽지 못했습니다. 다른 형식(HWPX·PDF)으로 저장한 뒤 다시 추가해 보세요.', markdown: '' },
  ];
  const confirmations: Confirmation[] = [
    { id: 'pv-c1', question: '금액 차이의 허용 기준', assignee: '박지훈 (예시 인물)', answer: '', status: 'pending', updatedAt: iso('2026-09-27T10:00:00') },
    { id: 'pv-c2', question: '최종 승인 기준', assignee: '박지훈 (예시 인물)', answer: '재무팀장 결재 후 확정한다. (예시)', status: 'answered', updatedAt: iso('2026-09-28T14:10:00') },
    { id: 'pv-c3', question: '담당자 부재 시 대체 연락처', assignee: '', answer: '', status: 'pending', updatedAt: iso('2026-09-28T15:00:00') },
  ];
  const scenarios: Scenario[] = [
    { id: 'pv-s1', title: '자료 수집', condition: '월말 마감 직후 자료를 모을 때', content: '1. 회계 시스템에서 거래 내역을 내려받는다.\n2. 은행 입금 내역을 조회한다. (예시)', status: 'approved', approvedBy: '정하늘 (예시 인물)', approvedAt: iso('2026-09-28T09:00:00'), sourceRevision: 3 },
    { id: 'pv-s2', title: '금액 대조', condition: '거래 내역과 입금 내역의 금액이 다를 때', content: '[예시 초안]\n거래일자를 먼저 확인하고 남는 차이는 사유 열에 기록한다.', status: 'draft', sourceRevision: 3 },
    { id: 'pv-s3', title: '검토 요청', condition: '대조를 끝내고 승인을 요청할 때', content: '전자결재로 상신한다. (예시)', status: 'needs-review', sourceRevision: 2 },
    { id: 'pv-s4', title: '결과 보관', condition: '승인을 받은 뒤', content: '승인된 검토표를 공유 폴더에 보관한다. (예시)', status: 'approved', approvedBy: '정하늘 (예시 인물)', approvedAt: iso('2026-09-28T09:10:00'), sourceRevision: 3 },
  ];
  const credentials: Credential[] = [{ id: 'pv-k1', system: '예시 회계 시스템', username: 'example-user', note: '합성 계정입니다. 실제 시스템과 무관합니다.', updatedAt: iso('2026-09-20T09:00:00') }];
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
    },
    secrets: { 'pv-k1': '예시-합성-비밀값' },
  };
}

function find(d: WorkDetail, query: string): Citation[] {
  const grams = new Set<string>();
  const s = query.replace(/\s+/g, '');
  for (let i = 0; i < s.length - 1; i += 1) grams.add(s.slice(i, i + 2));
  const out: Citation[] = [];
  for (const doc of d.documents) {
    if (doc.secretReviewRequired || !doc.markdown) continue;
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
  const touch = (d: WorkDetail) => { d.work.updatedAt = nowIso(); };
  const operations = new Map<string, Operation>();
  const operation = async (id: string, kind: Operation['kind']) => { operations.set(id, { kind, status: 'running', completed: 0, total: 1, message: `${PV} 처리 동작 예시` }); await wait(500); if (operations.get(id)?.status === 'cancelled') throw new Error('작업을 취소했습니다.'); operations.set(id, { kind, status: 'done', completed: 1, total: 1 }); };
  const index = (d: WorkDetail) => { d.indexStatus = { state: 'ready', message: `${PV} 문서 검토 후 자동 색인 동작 예시 · 실제 모델은 실행하지 않았습니다.` }; };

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
    async updateWork(id, input) { await wait(); const d = get(id); const { steps, ...work } = input; d.work = { ...d.work, ...work, revision: d.work.revision + 1 }; d.steps = clone(steps); touch(d); return out(id); },
    async deleteWork(id, expectedTitle) { await wait(); const d = get(id); if (expectedTitle !== d.work.title) throw new Error('삭제할 업무 이름을 정확히 입력하세요.'); if (operations.get(id)?.status === 'running') throw new Error('진행 중인 작업을 마친 뒤 삭제하세요.'); works.delete(id); operations.delete(id);questions.delete(id); },
    async duplicateWork(id) { await wait(); const d = out(id); d.work.id = nid('pv-work'); d.work.title += ' (복사본)'; d.work.revision = 1; touch(d); works.set(d.work.id, d);questions.set(d.work.id, clone(questions.get(id) ?? [])); return clone(d); },
    async getWork(id) { await wait(100); return out(id); },
    async loadSampleWork() { await wait(); const s = seed().detail; s.work.id = nid('pv-work'); works.set(s.work.id, s); return clone(s); },
    async addDocuments(id) {
      await operation(id, 'documents');
      const d = get(id);
      const n = d.documents.length + 1;
      d.documents.push({ id: nid('pv-d'), name: `예시_추가문서_${n}.txt`, status: 'review-needed', createdAt: nowIso(), secretReviewRequired: true, markdown: `${PV}\n\n합성 문서 ${n}의 추출문입니다. 실제 파일을 읽지 않았습니다.` });
      touch(d);
      return out(id);
    },
    async addDocumentFolder(id) { await operation(id, 'documents'); const d = get(id); d.documents.push({ id: nid('pv-d'), name: '예시_폴더문서.txt', status: 'review-needed', createdAt: nowIso(), secretReviewRequired: true, markdown: `${PV} 폴더 추가 동작 예시입니다. 실제 파일을 읽지 않았습니다.` }); return out(id); },
    async deleteDocument(id, documentId) { await operation(id, 'documents'); const d = get(id); d.documents = d.documents.filter(x => x.id !== documentId); index(d); return out(id); },
    async replaceDocument(id, documentId) { await operation(id, 'documents'); const d = get(id); const doc = d.documents.find(x => x.id === documentId); if (!doc) throw new Error('문서가 없습니다.'); Object.assign(doc, { name: '교체된_예시문서.txt', status: 'review-needed', secretReviewRequired: true, error: undefined, markdown: `${PV} 교체된 예시 추출문입니다.` }); return out(id); },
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
      index(d);
      return out(id);
    },
    async openDocument() { await wait(100); },
    async getDocumentStructure(id, documentId) { await wait(); const doc = get(id).documents.find(item => item.id === documentId); if (!doc) throw new Error('문서를 찾지 못했습니다.'); return { documentId, parseInfo: { parser: 'kordoc', version: '합성 예시', format: doc.name.split('.').pop() ?? 'text', sourceSha256: '미리보기 · 실제 파일 해시가 아닙니다', parsedAt: nowIso(), blockCount: 1, options: {}, warnings: [] }, blocks: [{ type: 'paragraph', text: doc.markdown }], metadata: { title: doc.name, preview: true }, images: [{ id: 'pv-img', name: '합성_도표.png', mimeType: 'image/png', bytes: 68, sha256: '합성 해시' }], legacy: false }; },
    async getDocumentImage() { await wait(); return { dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2n8AAAAASUVORK5CYII=', mimeType: 'image/png', name: '합성_도표.png' }; },
    async search(id, query) { await wait(300); return find(get(id), query); },
    async ask(id, query): Promise<Answer> {
      await operation(id, 'chat');
      const citations = find(get(id), query);
      const gaps = /기준|허용/.test(query) ? ['허용하는 차이의 기준은 예시 문서에서 찾지 못했습니다.'] : [];
      if (citations.length === 0 && gaps.length === 0) gaps.push('예시 문서에서 관련 내용을 찾지 못했습니다.');
      const answer: Answer = {
        text: citations.length ? `${PV} 실제 AI가 만든 답변이 아닙니다. 예시 문서에서 찾은 관련 문단을 근거로 표시합니다.` : '',
        citations, gaps, mode: 'keyword',
      };
      questions.set(id, [{ id: nid('pv-question'), question: query, answer: clone(answer), createdAt: nowIso() }, ...(questions.get(id) ?? [])]);
      return answer;
    },
    async listQuestions(id) { await wait(100);get(id);return clone(questions.get(id) ?? []); },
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
      const sources = d.documents.filter(doc => !doc.secretReviewRequired && (!options?.sourceIds?.length || options.sourceIds.includes(doc.id))).map(doc => ({ id: `source-${doc.id}`, documentId: doc.id, sourceId: doc.id, sourceType: 'document' as const, name: doc.name, location: '합성 추출문', text: doc.markdown }));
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
