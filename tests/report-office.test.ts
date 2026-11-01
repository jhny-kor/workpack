import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { unzipSync, strFromU8 } from 'fflate';
import { buildHandoverDraft, createHandoverHwpx, officeHandoverFileName, syncOfficeDraft, type ReportSource } from '../src/main/exports/report';
import { configureDocumentWorker, configureDocumentModelRoot, parseDocument } from '../src/main/documents/parser';
import { OFFICE_CHAPTERS, getOfficeHandover } from '../src/shared/office-handover';
import { makeContinuitySample } from '../src/shared/continuity-sample';
import { sourceFingerprint } from '../src/main/questions';

let runtime: string;
beforeAll(async () => {
  runtime = await mkdtemp(resolve('.document-tests-office-')); const worker = join(runtime, 'document-worker.cjs');
  await build({ entryPoints: ['src/main/documents/worker.ts'], outfile: worker, bundle: true, platform: 'node', format: 'cjs', external: ['kordoc'], define: { 'import.meta.url': '__workpackModuleUrl' }, banner: { js: 'const __workpackModuleUrl = require("node:url").pathToFileURL(__filename).href;' } });
  configureDocumentWorker(worker); configureDocumentModelRoot(join(runtime, 'no-models'));
});
afterAll(async () => { await rm(runtime, { recursive: true, force: true }); });
function fixture() {
  const detail = makeContinuitySample({ id: randomUUID(), title: '합성 사무', purpose: '합성 이관', owner: '합성 담당자', cycle: '수시', revision: 1, updatedAt: '2026-11-01T00:00:00.000Z' }, randomUUID, new Date('2026-11-01T00:00:00Z'));
  detail.officeHandover = { ...getOfficeHandover(detail), organization: '가상 기관', department: '합성 부서', handoverDate: '2026-10-31', sender: '인계담당 A', receiver: '인수담당 B', progressAsOf: '2026-10-30', progressSummary: '수기로 확인한 현황: 접수 22건, 기준 회신 미확인 2건.', revision: 3 };
  for (const entry of [...detail.continuity!.items, ...detail.continuity!.schedules]) for (const evidence of entry.evidence) evidence.sourceFingerprint = sourceFingerprint(detail, evidence.documentId);
  const refs: ReportSource[] = detail.documents.map(doc => ({ id: doc.id, name: doc.name, text: doc.markdown, location: '선택 본문', category: doc.category, applicableYear: doc.applicableYear, editionStatus: doc.editionStatus }));
  return { detail, refs };
}
const respond = async (system: string, user: string) => { const request = JSON.parse(user); return JSON.stringify(system.startsWith('HANDOVER_SUMMARY') ? { text: '자료의 절차와 기록 시점을 구분합니다.' } : { text: '제공한 자료의 내용을 참고해 담당자가 확인합니다.', sourceIds: request.sources.map((s: ReportSource) => s.id), missing: ['적용 범위를 확인하세요.'] }); };

describe('일반 편집형 사무인수인계서', () => {
  it('기본 8장에 실제 인계 기준일·현황 기준일·작성일과 사람의 현안·일정을 구분해 넣는다', async () => {
    const { detail, refs } = fixture(), before = structuredClone(detail);
    const draft = await buildHandoverDraft(detail, refs, 'snapshot');
    expect(draft.templateId).toBe('office-v1'); expect(draft.markdown).toContain('# 사무인수인계서');
    for (const chapter of OFFICE_CHAPTERS) expect(draft.markdown).toContain('## ' + chapter);
    for (const text of ['실제 인계 기준일 | 2026-10-31', '현황 기준일: 2026-10-30', '문서 작성일', detail.officeHandover!.progressSummary, '집계 기준과 회신 미확인', '협력기관 운영일 미정', '해결 상태: 미결', '내용 검토 여부와 해결 여부는 별도', '일반 편집형']) expect(draft.markdown).toContain(text);
    expect(draft.markdown).not.toContain('공식 기관 서식'); expect(detail).toEqual(before);
    // Full guideline bodies are attached source files, rather than automatically
    // turning the handover into an unbounded copy of the input documents.
    detail.documents[0].markdown += '\nGUIDELINE_APPENDIX_ONLY_SENTINEL'; refs[0].text = detail.documents[0].markdown;
    expect((await buildHandoverDraft(detail, refs, 'snapshot')).markdown).not.toContain('GUIDELINE_APPENDIX_ONLY_SENTINEL');
  });

  it('해당 없음은 명시된 사유로 표현하고 미입력 현황·미결은 확인 필요로 구분한다', async () => {
    const { detail, refs } = fixture(); detail.officeHandover!.progressSummary = ''; detail.officeHandover!.progressAsOf = ''; detail.continuity!.items = []; detail.continuity!.schedules = []; detail.continuity!.milestones = [];
    const unknown = await buildHandoverDraft(detail, refs, 'snapshot'); expect(unknown.markdown).toContain('현재 추진 현황·실적을 입력하세요'); expect(unknown.markdown).toContain('미결사항이 없는지 담당자가 확인');
    detail.officeHandover!.notApplicable = { progress: '착수 전 단계로 실적이 아직 발생하지 않음', issues: '담당자가 현안 목록을 대조해 해당 없음을 확인함', schedule: '후속 일정은 별도 업무에서 관리함' };
    const excluded = await buildHandoverDraft(detail, refs, 'snapshot'); expect(excluded.markdown).toContain('해당 없음 — 사유: 착수 전 단계로 실적이 아직 발생하지 않음'); expect(excluded.markdown).toContain('해당 없음 — 사유: 담당자가 현안 목록을 대조해 해당 없음을 확인함'); expect(excluded.markdown).not.toContain('현재 추진 현황·실적을 입력하세요');
  });

  it('해당 없음 사유가 있어도 등록된 월·미정 일정·단계·미결과 실제 절차·현황·관계자를 숨기지 않는다', async () => {
    const { detail, refs } = fixture(); detail.continuity!.schedules[0].due = { precision: 'month', value: '2026-11', note: '날짜 확인 필요' };
    detail.officeHandover!.notApplicable = { schedule: '일정이 없는 것으로 파악함', procedure: '절차 없음으로 입력함', progress: '실적 없음으로 입력함', resources: '관계자 없음으로 입력함', issues: '현안 없음으로 입력함' };
    const before = structuredClone(detail), draft = await buildHandoverDraft(detail, refs, 'snapshot');
    for (const text of ['2026-11 · 날짜 미정', '협력기관 실제 운영', '날짜 미정', '취합 목록', '집계 기준과 회신 미확인', '해결 상태: 미결', '절차 읽기와 권한 신청', detail.officeHandover!.progressSummary, detail.steps[0].description, '입력한 해당 없음 사유: 일정이 없는 것으로 파악함']) expect(draft.markdown).toContain(text);
    for (const section of ['향후 일정·단계', '주요 처리 절차', '추진 현황', '관계자·시스템·자료', '현안·미결사항']) expect(draft.warnings).toContain(`해당 없음 사유가 있지만 등록된 ${section} 내용이 있어 확인 필요합니다.`);
    expect(detail).toEqual(before);
    const empty = fixture(); empty.detail.steps = []; empty.detail.continuity!.items = []; empty.detail.continuity!.schedules = []; empty.detail.continuity!.milestones = []; empty.detail.officeHandover!.progressSummary = ''; empty.detail.officeHandover!.progressAsOf = ''; empty.detail.officeHandover!.notApplicable = { schedule: '후속 일정 없음 확인', procedure: '반복 절차 없음 확인', progress: '현황 없음 확인', resources: '관련 시스템 없음 확인' };
    const noData = await buildHandoverDraft(empty.detail, empty.refs, 'snapshot'); expect(noData.warnings).toEqual([]); expect(noData.markdown).toContain('해당 없음 — 사유: 후속 일정 없음 확인'); expect(noData.markdown).toContain('해당 없음 — 사유: 반복 절차 없음 확인');
  });

  it('지침만 선택하면 추진 현황 AI 요청을 보내지 않고 현황 확인 질문을 남긴다', async () => {
    const { detail, refs } = fixture(); detail.officeHandover!.progressSummary = ''; detail.documents.forEach(doc => { doc.category = 'official'; }); refs.forEach(ref => { ref.category = 'official'; });
    const calls: { marker: string; input: Record<string, unknown> }[] = [];
    const draft = await buildHandoverDraft(detail, refs, 'snapshot', { respond: async (system, user) => { calls.push({ marker: system.split('\n')[0], input: JSON.parse(user) }); return respond(system, user); } });
    expect(calls.some(call => call.marker === 'HANDOVER_CHAPTER' && call.input.chapter === '추진 현황')).toBe(false); expect(draft.markdown).toContain('현재 추진 현황·실적을 입력하세요'); expect(draft.warnings.join(' ')).toContain('지침만으로'); expect(draft.markdown).toContain('자료 기반 참고 내용');
  });

  it('추진 현황 AI에는 실적자료·검토된 답변만 보내고 적용 연도·판본을 구분한다', async () => {
    const { detail, refs } = fixture(); detail.documents[0].category = 'official'; detail.documents[0].applicableYear = '2025'; detail.documents[0].editionStatus = 'draft'; detail.documents[1].category = 'record'; detail.documents[1].applicableYear = '2026'; detail.documents[1].editionStatus = 'final';
    refs.forEach((ref, i) => Object.assign(ref, { category: detail.documents[i].category, applicableYear: detail.documents[i].applicableYear, editionStatus: detail.documents[i].editionStatus }));
    const confirmation = randomUUID(); detail.confirmations.push({ id: confirmation, question: '현황 대조', answer: '접수 목록을 대조했습니다.', assignee: '확인 담당자', status: 'reviewed', updatedAt: new Date().toISOString() }); refs.push({ id: 'confirmation-' + confirmation, name: '현황 대조', text: '접수 목록을 대조했습니다.', location: '검토된 담당자 답변' });
    const calls: Record<string, unknown>[] = []; const draft = await buildHandoverDraft(detail, refs, 'snapshot', { respond: async (system, user) => { if (system.startsWith('HANDOVER_CHAPTER')) calls.push(JSON.parse(user)); return respond(system, user); } });
    const progress = calls.filter(call => call.chapter === '추진 현황'); expect(progress).toHaveLength(1); expect((progress[0].sources as ReportSource[]).map(s => s.id).sort()).toEqual([detail.documents[1].id, 'confirmation-' + confirmation].sort());
    for (const text of ['2025', '2026', '판본: 초안', '판본: 확정', '서로 다른 적용 연도']) expect(draft.markdown).toContain(text);
    expect(draft.markdown).toContain(detail.officeHandover!.progressSummary);
  });

  it('선택하지 않은 과거 연결 근거는 이름·위치만 목록에 보존하고 AI 전송에 포함하지 않는다', async () => {
    const { detail, refs } = fixture(); detail.documents[2].markdown = 'UNSELECTED_PRIVATE_BODY_SENTINEL'; const selected = refs.slice(0, 1), calls: string[] = [];
    const draft = await buildHandoverDraft(detail, selected, 'snapshot', { respond: async (system, user) => { calls.push(user); return respond(system, user); } });
    expect(calls.join('')).not.toContain('UNSELECTED_PRIVATE_BODY_SENTINEL'); expect(draft.markdown).not.toContain('UNSELECTED_PRIVATE_BODY_SENTINEL'); expect(draft.markdown).toContain(detail.documents[2].name); expect(draft.markdown).toContain('미결사항 · 1~2번째 항목'); expect(draft.markdown).toContain('재검토 필요 — 과거 연결 기록 보존'); expect(draft.markdown).toContain('해결 상태: 미결');
  });

  it('긴 자료의 마지막 구간까지 요약하고 현황으로 지침을 승격하지 않는다', async () => {
    const { detail, refs } = fixture(), large = { ...refs[0], text: '한글😀'.repeat(4000) + '끝자료표식', category: 'procedure' as const }, sent: string[] = [];
    await buildHandoverDraft(detail, [large], 'snapshot', { respond: async (system, user) => { const input = JSON.parse(user); if (system.startsWith('HANDOVER_SUMMARY') && typeof input.text === 'string') sent.push(input.text); return respond(system, user); } });
    expect(sent.join('')).toBe(large.text); expect(sent.every(part => !/[\uD800-\uDBFF]$/u.test(part))).toBe(true);
  });

  it('확인한 적용 기간 밖의 기록은 현황 AI에서 제외하고 새 AI 본문은 과거 승인으로 완료 처리하지 않는다', async () => {
    const { detail, refs } = fixture(); detail.officeHandover!.scopePeriod = '2026년 11월'; detail.officeHandover!.review.status = 'reviewed';
    detail.documents[0].category = 'record'; detail.documents[0].applicableYear = '2025'; detail.documents[1].category = 'record'; detail.documents[1].applicableYear = '2026';
    const calls: Record<string, unknown>[] = []; const draft = await buildHandoverDraft(detail, refs, 'snapshot', { respond: async (system, user) => { if (system.startsWith('HANDOVER_CHAPTER')) calls.push(JSON.parse(user)); return respond(system, user); } });
    const progress = calls.find(call => call.chapter === '추진 현황')!; expect((progress.sources as ReportSource[]).map(source => source.id)).toEqual([detail.documents[1].id]); expect(progress.work).toMatchObject({ scopePeriod: '2026년 11월' }); expect(draft.markdown).toContain('문서 검토 상태: 검토 전 초안'); expect(draft.markdown).toContain('적용 대상 기간 | 2026년 11월');
  });

  it('실제 HWPX의 8장·긴 한글 표·기호·빈 값을 다시 읽고 출력 중 AI를 호출하지 않는다', async () => {
    const { detail, refs } = fixture(); const rows = Array.from({ length: 90 }, (_, i) => `| 기관 ${i} | ${i % 2 ? '' : '① 합계 ≤ 100 & 대조'} | 최종행${i} |`);
    detail.officeHandover!.progressSummary = '| 기관 | 결과 | 표식 |\n|---|---|---|\n' + rows.join('\n');
    const draft = await buildHandoverDraft(detail, refs, 'snapshot'), before = structuredClone(detail);
    const output = await createHandoverHwpx(detail, draft), entries = unzipSync(output.bytes); expect(strFromU8(entries.mimetype)).toBe('application/hwp+zip'); expect(strFromU8(entries['Contents/section0.xml'])).toContain('pagePr');
    const parsed = await parseDocument(output.bytes, '사무인수인계서.hwpx'); for (const chapter of OFFICE_CHAPTERS) expect(parsed.markdown).toContain(chapter); expect(parsed.markdown).toContain('최종행89'); expect(parsed.markdown).toContain('합계'); expect(parsed.markdown).toContain('2026-10-31'); expect(detail).toEqual(before);
  });

  it('한글 UNC 경로와 기호를 실제 HWPX와 재파싱 구조에 손실 없이 보존한다', async () => {
    const { detail, refs } = fixture(), unc = String.raw`\\한글서버\공유\업무자료`, local = String.raw`C:\인계\정산`;
    detail.work.inputs = `${unc} | ① 합계 ≤ 100 & 확인`; detail.work.outputs = local;
    const draft = await buildHandoverDraft(detail, refs, 'snapshot'), output = await createHandoverHwpx(detail, draft);
    const section = strFromU8(unzipSync(output.bytes)['Contents/section0.xml']); expect(section).toContain(unc); expect(section).toContain(local);
    const parsed = await parseDocument(output.bytes, '경로_사무인수인계서.hwpx'), strings: string[] = [];
    const visit = (value: unknown) => { if (typeof value === 'string') strings.push(value); else if (Array.isArray(value)) value.forEach(visit); else if (value && typeof value === 'object') Object.values(value).forEach(visit); }; visit(parsed.ir);
    expect(strings.some(text => text.includes(unc))).toBe(true); expect(strings.some(text => text.includes(local))).toBe(true); expect(strings.some(text => text.includes('① 합계 ≤ 100 & 확인'))).toBe(true);
    const path = strings.find(text => text.includes(unc))!; expect(path.slice(path.indexOf(unc)).match(/^\\+/u)?.[0]).toHaveLength(2);
  });

  it('파일명과 단일 상태 행은 현재 전체 문서 검토 상태를 따르고 과거 초안은 보존한다', async () => {
    const { detail, refs } = fixture(), draft = await buildHandoverDraft(detail, refs, 'snapshot');
    expect(officeHandoverFileName(detail, draft)).toMatch(/^사무인수인계서_.*_\d{4}-\d{2}-\d{2}_v03_초안\.hwpx$/u); expect(draft.markdown.match(/^문서 검토 상태:.*$/gmu)).toHaveLength(1);
    detail.officeHandover!.review.status = 'reviewed'; const reviewed = syncOfficeDraft(detail, draft); expect(reviewed.markdown).toContain('문서 검토 상태: 검토 완료'); expect(officeHandoverFileName(detail, reviewed)).toContain('_검토완료.hwpx'); expect(draft.markdown).toContain('문서 검토 상태: 검토 전 초안');
    detail.officeHandover!.review.status = 'needs-review'; expect(syncOfficeDraft(detail, reviewed).markdown).toContain('문서 검토 상태: 재검토 필요 초안');
    detail.work.title = '가'.repeat(69) + '😀' + '나'; const name = officeHandoverFileName(detail, draft); expect(name).toContain('가'.repeat(69) + '😀_'); expect(name).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
  });

  it('AI 참고 내용의 사람 검토 후에는 전체 상태만 바꾸고 본문·미확인 질문·미결을 그대로 보존한다', async () => {
    const { detail, refs } = fixture();
    const draft = await buildHandoverDraft(detail, refs, 'snapshot', { respond }); draft.markdown += '\n\n사람이 추가한 미검토 질문 문구는 지우지 않습니다.';
    expect(draft.markdown).toContain('문서 검토 상태: 검토 전 초안');
    detail.officeHandover!.review.status = 'reviewed'; const reviewed = syncOfficeDraft(detail, draft);
    expect(reviewed.markdown).toContain('문서 검토 상태: 검토 완료'); expect(reviewed.markdown).toContain('자료 기반 참고 내용'); expect(reviewed.markdown).not.toContain('자료 기반 참고 초안 — 미검토');
    expect(reviewed.markdown).toContain('확인 필요: 적용 범위를 확인하세요.'); expect(reviewed.markdown).toContain('해결 상태: 미결'); expect(reviewed.markdown).toContain('사람이 추가한 미검토 질문 문구는 지우지 않습니다.');
    const body = (markdown: string) => markdown.replace(/^문서 검토 상태:.*$/gmu, ''); expect(body(reviewed.markdown)).toBe(body(draft.markdown));
  });
});
