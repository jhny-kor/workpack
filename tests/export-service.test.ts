import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { unzipSync, strFromU8 } from 'fflate';
import { Service, type Host } from '../src/main/service';
import { Store, DEFAULT_SETTINGS } from '../src/main/storage/store';
import { chat } from '../src/main/llm/client';
import { ExportDocuments } from '../src/main/exports/workspace';

vi.mock('../src/main/llm/client', () => ({ chat: vi.fn(), embeddings: vi.fn(), listModels: vi.fn() }));
const roots: string[] = [], stores: Store[] = [], services: Service[] = [];
const protection = { encrypt: (s: string) => Buffer.from(s), decrypt: (b: Uint8Array) => Buffer.from(b).toString() };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'workpack-export-service-')); roots.push(root);
  const store = new Store(root, protection); stores.push(store);
  const host: Host = { platform: 'test', chooseDocuments: async () => [], choosePackage: async () => null, saveFile: async (_name, ext) => join(root, '인수인계.' + ext), openPlaintext: async () => {} };
  const service = new Service(store, host); services.push(service);
  const work = store.createWork({ title: '합성 월말 정산', purpose: '월말 증빙을 확인합니다.', owner: '합성 담당자', cycle: '매월' });
  const ready = randomUUID(), unreviewed = randomUUID();
  work.steps = [{ title: '증빙 수집', description: '정산표와 증빙을 대조합니다.' }];
  work.documents = [{ id: ready, name: '정산절차.md', markdown: '정산표의 금액을 대조합니다.', status: 'ready', secretReviewRequired: false, createdAt: new Date().toISOString() }, { id: unreviewed, name: '미검토.md', markdown: 'NOT_FOR_AI_PENDING', status: 'review-needed', secretReviewRequired: true, createdAt: new Date().toISOString() }];
  store.putAsset(work.work.id, ready, '정산절차.md', Buffer.from(work.documents[0].markdown)); store.putAsset(work.work.id, unreviewed, '미검토.md', Buffer.from('원본 미검토 자료'));
  store.saveWork(work, false);
  return { root, store, service, host, id: work.work.id, ready, unreviewed, options: { sourceIds: [ready], useAi: false } };
}
afterEach(() => { for (const s of services.splice(0)) s.dispose(); for (const s of stores.splice(0)) s.close(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); vi.resetAllMocks(); });

describe('인수인계서·폴더 다운로드 통합 경계', () => {
  it('독립 초안과 정리안을 암호화 저장하고 재시작·업무 삭제를 지원한다', async () => {
    const { store, service, root, id, ready, options } = fixture();
    const report = await service.generateHandoverDraft(id, options), folders = await service.generateFolderPlan(id, options);
    expect(report.mode).toBe('template'); expect(folders.entries.filter(e => e.included).map(e => e.documentId)).toEqual([ready]);
    await service.saveHandoverDraft(id, { ...report, markdown: report.markdown + '\n합성 추가 메모' });
    const row = store.db.prepare('SELECT cipher FROM export_drafts WHERE kind=?').get('report') as { cipher: Uint8Array };
    expect(Buffer.from(row.cipher).includes(Buffer.from('합성 추가 메모'))).toBe(false);
    service.dispose(); store.close(); stores.splice(stores.indexOf(store), 1);
    const reopened = new Store(root, protection); stores.push(reopened); const next = new Service(reopened, { platform: 'test', chooseDocuments: async () => [], choosePackage: async () => null, saveFile: async () => null, openPlaintext: async () => {} }); services.push(next);
    const view = await next.getExportWorkspace(id);
    expect(view.report?.markdown).toContain('합성 추가 메모'); expect(view.folders?.entries).toEqual(folders.entries); expect(view.reportStale).toBe(false);
    await next.deleteWork(id, view.report ? reopened.getWork(id).work.title : ''); expect(reopened.db.prepare('SELECT count(*) AS n FROM export_drafts').get()).toMatchObject({ n: 0 });
  });

  it('검토 전 자료 선택과 AI 미설정을 명시적으로 거부하고 자동 외부 전환하지 않는다', async () => {
    const { service, id, unreviewed, options } = fixture();
    await expect(service.generateHandoverDraft(id, { ...options, sourceIds: [unreviewed] })).rejects.toThrow('검토 완료');
    await expect(service.generateFolderPlan(id, { ...options, useAi: true })).rejects.toThrow('AI 연결');
    expect(chat).not.toHaveBeenCalled();
  });

  it('업무 변경 뒤에는 이전 초안·정리안 저장과 출력을 막고 기존 초안을 보존한다', async () => {
    const { service, store, id, options } = fixture();
    const report = await service.generateHandoverDraft(id, options), folders = await service.generateFolderPlan(id, options);
    const work = store.getWork(id); work.work.purpose = '새로운 업무 목적'; store.saveWork(work, false);
    const view = await service.getExportWorkspace(id); expect(view.reportStale).toBe(true); expect(view.foldersStale).toBe(true);
    await expect(service.saveHandoverDraft(id, report)).rejects.toThrow('변경'); await expect(service.saveFolderPlan(id, folders)).rejects.toThrow('변경');
    await expect(service.exportHandoverDocument(id)).rejects.toThrow('변경'); await expect(service.exportFolderPlan(id, { acknowledgeOriginals: true })).rejects.toThrow('변경');
    expect((await service.getExportWorkspace(id)).report?.markdown).toBe(report.markdown);
  });

  it('ZIP 단독 생성 시 동의를 요구하고 모든 원본 바이트·CSV 경로와 해시가 일치한다', async () => {
    const { service, root, store, id, ready, unreviewed, options } = fixture();
    const plan = await service.generateFolderPlan(id, options);
    plan.entries = plan.entries.map(e => ({ ...e, included: true, folder: '02_처리절차', fileName: '중복.md' }));
    const saved = await service.saveFolderPlan(id, plan);
    expect(saved.entries.map(e => e.fileName).sort()).toEqual(['중복.md', '중복_02.md']);
    await expect(service.exportFolderPlan(id, { acknowledgeOriginals: false })).rejects.toThrow('가려지지');
    const result = await service.exportFolderPlan(id, { acknowledgeOriginals: true });
    const zip = unzipSync(readFileSync(result!.path)), csv = strFromU8(zip[`${saved.rootName}/파일목록.csv`]);
    for (const documentId of [ready, unreviewed]) {
      const entry = saved.entries.find(e => e.documentId === documentId)!, bytes = store.getAsset(id, documentId).bytes;
      expect(Buffer.from(zip[`${saved.rootName}/${entry.folder}/${entry.fileName}`])).toEqual(bytes);
      expect(csv).toContain(createHash('sha256').update(bytes).digest('hex')); expect(csv).toContain(`${entry.folder}/${entry.fileName}`);
    }
    expect(Object.keys(zip).every(p => p.startsWith(saved.rootName + '/'))).toBe(true); expect((await service.getExportWorkspace(id)).report).toBeNull();
    expect(readdirSync(root).some(name => /partial|part-/u.test(name))).toBe(false);
  });

  it('다른 제공사에 저장한 개인 API 키도 원본에서 발견하면 중단하고 최종 파일을 남기지 않는다', async () => {
    const { service, store, root, id, ready, options } = fixture();
    const secret = 'SYNTHETIC_OTHER_PROVIDER_KEY';
    store.saveSettings({ ...DEFAULT_SETTINGS, apiProvider: 'anthropic', apiKey: secret }); store.saveSettings({ ...DEFAULT_SETTINGS, apiProvider: 'local', baseUrl: '' });
    store.putAsset(id, ready, '정산절차.md', Buffer.from('원본에 ' + secret));
    await service.generateFolderPlan(id, options);
    await expect(service.exportFolderPlan(id, { acknowledgeOriginals: true })).rejects.toThrow('개인 API 키');
    expect(existsSync(join(root, '인수인계.zip'))).toBe(false); expect(readdirSync(root).some(n => n.endsWith('.partial'))).toBe(false);
  });

  it('정리안 저장 요청으로 원본 해시를 위조할 수 없고 메타데이터 변경 없는 원본 교체도 거부한다', async () => {
    const { service, store, id, ready, options } = fixture();
    const plan = await service.generateFolderPlan(id, options), initialHash = plan.entries.find(e => e.documentId === ready)!.sourceSha256;
    store.putAsset(id, ready, '정산절차.md', Buffer.from('메타데이터 변경 없는 바이트 교체'));
    plan.entries.forEach(entry => { entry.sourceSha256 = '0'.repeat(64); });
    const saved = await service.saveFolderPlan(id, plan); expect(saved.entries.find(e => e.documentId === ready)?.sourceSha256).toBe(initialHash);
    await expect(service.exportFolderPlan(id, { acknowledgeOriginals: true })).rejects.toThrow('해시');
  });

  it('짧은 비밀값이 UUID·출처 ID·스냅샷을 손상하지 않고 원본 파일명과 출력 이름을 분리한다', async () => {
    const { service, store, id, ready, options } = fixture(); store.putSecret(id, 'short-secret', 'a');
    const work = store.getWork(id); work.documents[0].name = 'a자료.md'; store.saveWork(work, false); store.putAsset(id, ready, 'a자료.md', Buffer.from('검토된 원본'));
    const report = await service.generateHandoverDraft(id, options); expect(report.sourceIds).toEqual([ready]); expect((await service.getExportWorkspace(id)).reportStale).toBe(false); expect(report.snapshot).toMatch(/^[a-f0-9]{64}$/u);
    await service.generateFolderPlan(id, options); await expect(service.exportFolderPlan(id, { acknowledgeOriginals: true })).resolves.toMatchObject({ path: expect.any(String) });
  });

  it('AI에는 선택한 검토 근거만 보내고 응답에서 비밀값을 가린다', async () => {
    const { service, store, id, ready, options } = fixture(); const secret = 'SYNTHETIC_VAULT_SECRET'; store.putSecret(id, 'test', secret);
    const d = store.getWork(id); d.documents[0].markdown += '\n' + secret; store.saveWork(d, false); store.saveSettings({ ...DEFAULT_SETTINGS, baseUrl: 'http://127.0.0.1:55555/v1', model: 'synthetic', apiProvider: 'local' });
    vi.mocked(chat).mockImplementation(async (_settings, _key, system) => system.startsWith('HANDOVER_SUMMARY') ? JSON.stringify({ text: '금액을 대조합니다.' }) : JSON.stringify({ text: '담당자가 자료를 대조합니다. ' + secret, sourceIds: [ready], missing: [] }));
    const draft = await service.generateHandoverDraft(id, { ...options, useAi: true });
    const outbound = vi.mocked(chat).mock.calls.map(c => c[3]).join('\n'); expect(outbound).not.toContain(secret); expect(outbound).not.toContain('NOT_FOR_AI_PENDING'); expect(draft.markdown).not.toContain(secret); expect(draft.markdown).toContain('근거: [1]');
    expect(store.listQuestions(id)).toEqual([]);
  });

  it('AI 작성 중 취소하면 작업을 취소로 표시하고 부분 초안을 보존한다', async () => {
    const { service, store, id, options } = fixture(); store.saveSettings({ ...DEFAULT_SETTINGS, baseUrl: 'http://127.0.0.1:55555/v1', model: 'synthetic', apiProvider:'local' });
    vi.mocked(chat).mockImplementation(async () => { await service.cancelOperation(id); return JSON.stringify({ text: '합성 요약' }); });
    await expect(service.generateHandoverDraft(id, { ...options, useAi: true })).rejects.toThrow('취소');
    expect((await service.getOperation(id)).status).toBe('cancelled'); expect((await service.getExportWorkspace(id)).report?.markdown).toContain('작성 중인 초안');
  });

  it('저장 대화상자에서 취소하면 파일을 만들지 않고 정리안을 유지한다', async () => {
    const { service, host, id, root, options } = fixture(); await service.generateFolderPlan(id, options); host.saveFile = async () => null;
    expect(await service.exportFolderPlan(id, { acknowledgeOriginals: true })).toBeNull(); expect(existsSync(join(root, '인수인계.zip'))).toBe(false); expect((await service.getExportWorkspace(id)).folders).not.toBeNull();
  });

  it('제외된 실패 문서의 원본이 없어도 나머지 정리안을 만들 수 있다',async()=>{
    const {service,store,id,unreviewed,options}=fixture();store.deleteAsset(id,unreviewed);
    const plan=await service.generateFolderPlan(id,options);expect(plan.entries.find(e=>e.documentId===unreviewed)).toMatchObject({included:false,reason:expect.stringContaining('원본을 찾지 못')});
  });

  it('최종 파일이 이미 게시된 뒤의 취소는 완료 파일을 취소 결과로 위장하지 않는다',async()=>{
    const {service,store,host,id,options}=fixture();await service.generateFolderPlan(id,options);
    const direct=new ExportDocuments(store,host),controller=new AbortController();
    const result=await direct.exportFolders(id,{acknowledgeOriginals:true},{signal:controller.signal,onCommitted:()=>controller.abort()});
    expect(result?.path).toBeDefined();expect(existsSync(result!.path)).toBe(true);
    expect(Object.keys(unzipSync(readFileSync(result!.path))).some(name=>name.endsWith('/파일목록.csv'))).toBe(true);
  });

  it('출력 중 초안이 바뀌면 오래된 결과를 저장하지 않는다', async () => {
    const { service, host, store, id, options } = fixture(); await service.generateFolderPlan(id, options);
    const direct = new ExportDocuments(store, host);
    host.saveFile = async () => { const plan = direct.get(id).folders!; direct.saveFolders(id, { ...plan, rootName: '새로운 정리안' }); return join(store.root, '예전.zip'); };
    await expect(service.exportFolderPlan(id, { acknowledgeOriginals: true })).rejects.toThrow('정리안이 변경');
    expect(existsSync(join(store.root, '예전.zip'))).toBe(false);
  });
});
