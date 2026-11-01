import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import {randomUUID} from 'node:crypto';
import {makeContinuitySample} from '../src/shared/continuity-sample';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import type { WorkDetail } from '../src/shared/contracts';
import type { HandoverDraft } from '../src/shared/export-documents';
import { buildHandoverDraft as buildCurrentDraft, createHandoverHwpx, splitReportText, type ReportSource } from '../src/main/exports/report';
import { configureDocumentWorker, configureDocumentModelRoot, parseDocument } from '../src/main/documents/parser';

const work = (): WorkDetail => ({ work: { id: '8a1f9b09-0ffd-4812-b61a-5ef310407ab9', title: '합성 정산 업무', purpose: '등록한 금액을 대조하고 정산합니다.', owner: '합성 담당자', cycle: '매월', revision: 3, updatedAt: '2026-10-27T00:00:00.000Z', systems: '합성 정산 시스템' }, steps: [{ title: '입력 자료 수집', description: '자료 목록과 금액을 확인합니다.', inputs: '정산표', outputs: '수집 목록' }, { title: '금액 대조', description: '대조 결과는 담당자가 확인합니다.', outputs: '대조표' }], documents: [{ id: 'source-one', name: '정산절차.md', status: 'ready', secretReviewRequired: false, markdown: '검토된 정산 절차', createdAt: '2026-10-27T00:00:00.000Z' }], confirmations: [{ id: '32954614-aaf6-4f5f-9840-033628fa0b1d', question: '최종 보고 대상?', assignee: '', answer: '', status: 'pending', updatedAt: '2026-10-27T00:00:00.000Z' }], scenarios: [], credentials: [] });
const sources: ReportSource[] = [{ id: 'source-one', name: '정산절차.md', location: '본문', text: '검토된 정산 절차는 정산표의 금액을 대조하고 차이가 있으면 담당자에게 확인합니다.' }];
const buildHandoverDraft: typeof buildCurrentDraft = (detail, sources, snapshot, options) => buildCurrentDraft(detail, sources, snapshot, { ...options, templateId: 'legacy' });
let runtime: string;
beforeAll(async () => {
  runtime = await mkdtemp(resolve('.document-tests-report-'));
  const worker = join(runtime, 'document-worker.cjs');
  await build({ entryPoints: ['src/main/documents/worker.ts'], outfile: worker, bundle: true, platform: 'node', format: 'cjs', external: ['kordoc'], define: { 'import.meta.url': '__workpackModuleUrl' }, banner: { js: 'const __workpackModuleUrl = require("node:url").pathToFileURL(__filename).href;' } });
  configureDocumentWorker(worker); configureDocumentModelRoot(join(runtime, 'no-models'));
});
afterAll(async () => { await rm(runtime, { recursive: true, force: true }); });

describe('인수인계서 작성·HWPX 출력', () => {
  it('AI 없이 업무·수행 단계·미확인 사항·전체 검토 본문을 취합하고 비밀값을 조회하지 않는다', async () => {
    const result = await buildHandoverDraft(work(), sources, 'snapshot-one');
    expect(result.mode).toBe('template'); expect(result.sourceIds).toEqual(['source-one']);
    for (const text of ['합성 정산 업무 인수인계서', '업무 목적·범위', '자료 목록·출처', '금액 대조', '최종 보고 대상?', sources[0].text]) expect(result.markdown).toContain(text);
    expect(result.markdown).not.toContain('한국사회보장정보원'); expect(result.markdown).not.toContain('SSIS 김대리');
    expect(result.markdown).toContain('[1] 정산절차.md · 본문');
  });

  it('긴 자료의 끝까지 요약에 보내고 장별 종합은 확인된 출처만 연결한다', async () => {
    const calls: { marker: string; request: Record<string, unknown> }[] = [];
    const large = { ...sources[0], text: '가'.repeat(13000) + '마지막자료표식' };
    const partials: HandoverDraft[] = [];
    const result = await buildHandoverDraft(work(), [large], 'snapshot-one', { onDraft: draft => partials.push(draft), respond: async (system, user) => {
      const request = JSON.parse(user) as Record<string, unknown>; calls.push({ marker: system.split('\n')[0], request });
      return system.startsWith('HANDOVER_SUMMARY') ? JSON.stringify({ text: '검토 자료를 기준으로 정산표 금액을 대조합니다.' }) : JSON.stringify({ text: '담당자가 금액을 대조합니다. [999]', sourceIds: ['source-one'], missing: ['최종 보고 대상을 확인하세요.'] });
    } });
    expect(calls.filter(call => call.marker === 'HANDOVER_SUMMARY').map(call => call.request.text).filter(Boolean).join('')).toBe(large.text);
    expect(calls.filter(call => call.marker === 'HANDOVER_CHAPTER')).toHaveLength(4);
    expect(result.mode).toBe('ai'); expect(result.markdown).toContain('근거: [1]'); expect(result.markdown).not.toContain('[999]');
    expect(result.markdown).toContain('확인 필요: 최종 보고 대상');
    expect(partials[0].markdown).toContain('작성 중인 초안'); expect(partials.at(-1)?.markdown).not.toContain('작성 중인 초안');
  });

  it.each([false,true])('기본·AI 문서에서 같은 공유 일정·단계·미결 상태를 유지한다: AI=%s',async useAi=>{
    const detail=makeContinuitySample(work().work,randomUUID,new Date('2026-11-01T00:00:00Z'));
    detail.continuity!.schedules[0].title='STRUCTURED_SCHEDULE_ONLY';detail.continuity!.milestones[0].output='STRUCTURED_OUTPUT_ONLY';
    const refs:ReportSource[]=detail.documents.map(d=>({id:d.id,name:d.name,text:d.markdown,location:'합성 원문'}));
    const result=await buildHandoverDraft(detail,refs,'snapshot',{...(useAi?{respond:async(system:string,user:string)=>{const input=JSON.parse(user);return JSON.stringify(system.startsWith('HANDOVER_SUMMARY')?{text:'자료를 대조합니다.'}:{text:'담당자가 원문을 검토합니다.',sourceIds:input.sources.map((s:{id:string})=>s.id),missing:[]});}}:{})});
    expect(result.markdown).toContain('STRUCTURED_SCHEDULE_ONLY');expect(result.markdown).toContain('STRUCTURED_OUTPUT_ONLY');
    expect(result.markdown.match(/- 미결:/gu)).toHaveLength(2);expect(result.markdown).toContain('내용 검토 여부와 해결 여부는 별도');
    expect(result.markdown).toContain('협력기관 운영일 미정');expect(result.markdown).toContain('날짜 미정');
  });

  it('잘못된 출처 응답을 거부하고 이미 작성된 초안은 콜백으로 남긴다', async () => {
    const partials: HandoverDraft[] = [];
    await expect(buildHandoverDraft(work(), sources, 'snapshot', { onDraft: draft => partials.push(draft), respond: async system => system.startsWith('HANDOVER_SUMMARY') ? '{"text":"요약"}' : '{"text":"없는 근거","sourceIds":["not-selected"],"missing":[]}' })).rejects.toThrow('선택되지 않은 출처');
    expect(partials).toHaveLength(1); expect(partials[0].warnings.join(' ')).toContain('완료되지 않은');
    await expect(createHandoverHwpx(work(), partials[0])).rejects.toThrow('작성');
    await expect(createHandoverHwpx(work(), {...partials[0],markdown:partials[0].markdown.replace('> 작성 중인 초안입니다. AI 작성이 완료되지 않았습니다.','수기 검토')})).rejects.toThrow('작성');
  });

  it('취소하면 후속 AI 요청과 HWPX 생성을 중단한다', async () => {
    const controller = new AbortController(); let calls = 0;
    await expect(buildHandoverDraft(work(), sources, 'snapshot', { signal: controller.signal, respond: async () => { calls++; controller.abort(); return '{"text":"취소 전 응답"}'; } })).rejects.toThrow('취소');
    expect(calls).toBe(1);
    const draft = await buildHandoverDraft(work(), sources, 'snapshot');
    await expect(createHandoverHwpx(work(), draft, controller.signal)).rejects.toThrow('취소');
  });

  it('분할 시 한글·이모지와 원본의 모든 문자를 보존한다', () => {
    const text = ('한글😀\n').repeat(4000); const parts = splitReportText(text, 21);
    expect(parts.join('')).toBe(text); expect(parts.every(part => !/[\uD800-\uDBFF]$/u.test(part))).toBe(true);
  });

  it('편집으로 표지·목차·자료명·출처 번호를 없애면 출력하지 않는다', async () => {
    const detail = work(), draft = await buildHandoverDraft(detail, sources, 'snapshot');
    for (const [from, to, message] of [
      ['# 합성 정산 업무 인수인계서', '# 다른 제목', '표지'],
      ['## 목차', '차례 삭제', '목차'],
      ['[1] 정산절차.md · 본문', '[1] 삭제한 자료 · 본문', '자료명'],
      ['[1] 정산절차.md · 본문', '정산절차.md · 본문', '출처 번호'],
    ]) await expect(createHandoverHwpx(detail, { ...draft, markdown: draft.markdown.replace(from, to) })).rejects.toThrow(message);
    detail.documents[0].secretReviewRequired = true;
    await expect(createHandoverHwpx(detail, draft)).rejects.toThrow('검토 상태');
  });

  it('실제 A4 HWPX에 표지·목차·표·PNG 흐름도를 동봉하고 다시 읽는다', async () => {
    const detail = work(), draft = await buildHandoverDraft(detail, sources, 'snapshot');
    const result = await createHandoverHwpx(detail, draft), files = unzipSync(result.bytes);
    const section = strFromU8(files['Contents/section0.xml']);
    expect(Object.keys(files).some(name => name.startsWith('BinData/') && files[name][0] === 137)).toBe(true);
    expect(section).toContain('pic'); expect(section).toContain('pagePr');
    const parsed = await parseDocument(result.bytes, '출력.hwpx');
    expect(parsed.markdown).toContain('정산절차.md'); expect(parsed.markdown).toContain('검토된 정산 절차');
    expect(parsed.markdown).toContain('합성 담당자'); expect(parsed.markdown).toContain('최종 보고 대상');
    expect(result.warnings.join(' ')).toContain('실제 페이지 배치는 별도');
  });
});
