import { createHash, randomUUID } from 'node:crypto';
import { copyFile, link, open, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import type { WorkDetail } from '../../shared/contracts';
import type { ExportGenerationOptions, ExportSource, ExportWorkspace, HandoverDraft, FolderPlan, ExportedFile } from '../../shared/export-documents';
import { aiConfigured } from '../../shared/ai-providers';
import { Store } from '../storage/store';
import { seal, unseal } from '../storage/vault';
import {officeSnapshotData} from '../../shared/office-handover';
import {validateOfficeHandover} from '../../shared/office-validation';
import {invalidateOfficeBodyReview} from '../office-handover';
import { buildHandoverDraft, createHandoverHwpx, syncOfficeDraft, officeHandoverFileName, type ReportSource } from './report';
import { buildFolderPlan, normalizeFolderPlan, writeFolderArchive } from './folders';

interface ExportHost { saveFile(name: string, extension: string): Promise<string | null>; }
export interface ExportHooks {
  signal: AbortSignal;
  respond?: (system: string, user: string) => Promise<string>;
  guard?: () => void;
  onCommitted?: () => void;
  onProgress?: (message: string, completed: number, total: number) => void;
}
const check = (signal: AbortSignal) => { if (signal.aborted) throw new Error('작업을 취소했습니다.'); };
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fileTitle = (value: string) => value.normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f\x7f]/gu, '_').replace(/[. ]+$/u, '').slice(0, 70) || '업무';

/** Drafts are encrypted local working copies, never assets or AI conversation history. */
export class ExportDocuments {
  constructor(private store: Store, private host: ExportHost) {}

  private clean<T>(id: string, value: T): T {
    const structural=new Set(['id','originId','lineageId','documentId','sourceId','sourceIds','snapshot','createdAt','updatedAt','checkedAt','approvedAt','parsedAt','sha256','sourceSha256','status','mode','role','kind','format','parser','version','errorCode','templateId','sourceType','pageMode','fingerprint','documentFingerprint','applicableYear','editionStatus','precision','reviewStatus','resolution','handoverDate','progressAsOf']);
    const visit = (v: unknown,field=''): unknown => structural.has(field) ? v : typeof v === 'string' ? this.store.sanitize(id, v) : Array.isArray(v) ? v.map(child=>visit(child,field)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([key, child]) => [key, visit(child,key)])) : v;
    return visit(value) as T;
  }

  snapshot(id: string) {
    const d = this.store.getWork(id);
    if(d.officeHandover)return hash({facts:officeSnapshotData(d),handover:d.handover,redactions:this.store.secrets(id)});
    // Index readiness changes don't invalidate an otherwise unchanged document.
    return hash({ work: d.work, steps: d.steps, documents: d.documents, confirmations: d.confirmations, scenarios: d.scenarios, handover: d.handover, continuity:d.continuity, redactions: this.store.secrets(id) });
  }

  private detail(id: string) {
    const d = this.store.getWork(id);
    const clean=this.clean(id, { ...d, credentials: [] });
    // File types are structural; a short secret must never erase an extension.
    clean.documents=clean.documents.map((doc,index)=>{const name=d.documents[index].name,at=name.lastIndexOf('.');return {...doc,name:at<0?doc.name:this.store.sanitize(id,name.slice(0,at))+name.slice(at)};});
    if(d.officeHandover)clean.officeHandover=validateOfficeHandover(d.officeHandover,undefined,value=>this.store.sanitize(id,value));
    return clean;
  }

  private read<T extends HandoverDraft | FolderPlan>(id: string, kind: 'report' | 'folders'): T | null {
    this.store.getWork(id);
    const row = this.store.db.prepare('SELECT cipher FROM export_drafts WHERE work_id=? AND kind=?').get(id, kind) as { cipher: Uint8Array } | undefined;
    return row ? this.clean(id, JSON.parse(unseal(row.cipher, this.store.key).toString()) as T) : null;
  }

  private write<T extends HandoverDraft | FolderPlan>(id: string, kind: 'report' | 'folders', value: T): T {
    this.store.getWork(id);
    const clean = this.clean(id, value);
    this.store.db.prepare('INSERT INTO export_drafts(work_id,kind,cipher) VALUES(?,?,?) ON CONFLICT(work_id,kind) DO UPDATE SET cipher=excluded.cipher').run(id, kind, seal(Buffer.from(JSON.stringify(clean)), this.store.key));
    return clean;
  }

  private sources(detail: WorkDetail): ExportSource[] {
    return [
      ...detail.documents.map(d => ({ id: d.id, name: d.name, kind: 'document' as const, ready: d.status === 'ready' && !d.secretReviewRequired && !!d.markdown.trim(), status: d.secretReviewRequired ? '비밀값 검토 필요' : d.status })),
      ...detail.confirmations.map(c => ({ id: 'confirmation-' + c.id, name: c.question, kind: 'confirmation' as const, ready: c.status === 'reviewed' && !!c.answer.trim(), status: c.status })),
      ...detail.scenarios.map(s => ({ id: 'scenario-' + s.id, name: s.title, kind: 'scenario' as const, ready: s.status === 'approved' && !!s.content.trim(), status: s.status })),
    ];
  }

  get(id: string): ExportWorkspace {
    const snapshot = this.snapshot(id), report = this.read<HandoverDraft>(id, 'report'), folders = this.read<FolderPlan>(id, 'folders');
    return { snapshot, aiReady: aiConfigured(this.store.getSettings()), sources: this.sources(this.detail(id)), report:report?syncOfficeDraft(this.detail(id),report):null, folders, reportStale: !!report && report.snapshot !== snapshot, foldersStale: !!folders && folders.snapshot !== snapshot };
  }

  private generation(id: string, input: ExportGenerationOptions, hooks: ExportHooks) {
    if (!input || typeof input !== 'object' || typeof input.useAi !== 'boolean' || !Array.isArray(input.sourceIds) || input.sourceIds.some(v => typeof v !== 'string') || new Set(input.sourceIds).size !== input.sourceIds.length) throw new Error('생성 옵션이 올바르지 않습니다.');
    const detail = this.detail(id), snapshot = this.snapshot(id), eligible = this.sources(detail).filter(s => s.ready);
    if (input.sourceIds.some(sourceId => !eligible.some(s => s.id === sourceId))) throw new Error('검토 완료된 최신 근거만 선택하세요.');
    if (input.useAi && (!aiConfigured(this.store.getSettings()) || !hooks.respond)) throw new Error('AI 연결을 설정하거나 기본 양식으로 작성하세요.');
    const guard = () => { check(hooks.signal); hooks.guard?.(); if (this.snapshot(id) !== snapshot) throw new Error('작업 중 업무 자료가 변경되었습니다. 최신 자료로 다시 작성하세요.'); };
    guard();
    return { detail, snapshot, guard, respond: input.useAi ? hooks.respond : undefined };
  }

  async generateReport(id: string, input: ExportGenerationOptions, hooks: ExportHooks) {
    const { detail, snapshot, guard, respond } = this.generation(id, input, hooks);
    const chunks = this.store.chunkTexts(id), selected = new Set(input.sourceIds);
    const sources: ReportSource[] = [];
    for (const doc of detail.documents.filter(d => selected.has(d.id))) sources.push({ id: doc.id, name: doc.name, text: doc.markdown,category:doc.category,applicableYear:doc.applicableYear,editionStatus:doc.editionStatus, location: [...new Set(chunks.filter(c => c.documentId === doc.id).map(c => this.store.sanitize(id, c.location)))].join(' · ') || '추출 본문' });
    for (const c of detail.confirmations.filter(c => selected.has('confirmation-' + c.id))) sources.push({ id: 'confirmation-' + c.id, name: c.question, text: c.answer, location: '담당자 확인 · ' + c.assignee });
    for (const s of detail.scenarios.filter(s => selected.has('scenario-' + s.id))) sources.push({ id: 'scenario-' + s.id, name: s.title, text: s.content, location: '승인 매뉴얼 · ' + (s.approvedBy ?? '') });
    const previous=this.read<HandoverDraft>(id,'report');
    const result = await buildHandoverDraft(detail, sources, snapshot, { signal: hooks.signal, respond, onProgress: hooks.onProgress, onDraft: draft => { guard(); if(!previous)this.write(id, 'report', draft); } });
    guard();invalidateOfficeBodyReview(this.store,id,result);return this.write(id,'report',syncOfficeDraft(this.detail(id),result));
  }

  async packageReport(id:string,hooks:ExportHooks){
    const snapshot=this.snapshot(id),detail=this.detail(id),current=this.get(id);
    const guard=()=>{check(hooks.signal);hooks.guard?.();if(this.snapshot(id)!==snapshot)throw new Error('인계 묶음 작성 중 자료가 변경되었습니다. 다시 시도하세요.');};
    guard();if(current.reportStale&&detail.officeHandover)throw new Error('문서가 변경되었습니다. HWPX 문서 화면에서 최신 초안을 검토·저장한 뒤 묶음을 내보내세요.');const sources:ReportSource[]=this.sources(detail).filter(s=>s.ready).map(s=>({id:s.id,name:s.name,...(s.kind==='document'?{category:detail.documents.find(d=>d.id===s.id)!.category,applicableYear:detail.documents.find(d=>d.id===s.id)!.applicableYear,editionStatus:detail.documents.find(d=>d.id===s.id)!.editionStatus}:{}),location:s.kind==='document'?'검토한 추출 본문':s.status,text:s.kind==='document'?detail.documents.find(d=>d.id===s.id)!.markdown:s.kind==='confirmation'?detail.confirmations.find(c=>'confirmation-'+c.id===s.id)!.answer:detail.scenarios.find(c=>'scenario-'+c.id===s.id)!.content}));
    const draft=current.report&&!current.reportStale?current.report:await buildHandoverDraft(detail,sources,snapshot,{signal:hooks.signal});
    const report=await createHandoverHwpx(detail,draft,hooks.signal);guard();
    const folders=current.folders&&!current.foldersStale?current.folders:await buildFolderPlan(detail,snapshot,{signal:hooks.signal});
    if(!current.folders||current.foldersStale)for(const entry of folders.entries){guard();try{const asset=this.store.getAsset(id,entry.documentId);try{entry.sourceSha256=createHash('sha256').update(asset.bytes).digest('hex');}finally{asset.bytes.fill(0);}}catch(error){if(entry.included)throw error;}}
    return {report:report.bytes,workspace:{...current,report:draft,reportStale:false,folders,foldersStale:false},warnings:report.warnings.concat(current.reportStale?['이전 문서 초안은 이 PC에 보존하고 최신 인계 항목으로 묶음 문서를 작성했습니다.']:[])};
  }

  saveReport(id: string, input: HandoverDraft) {
    const previous = this.read<HandoverDraft>(id, 'report');
    if (!previous || !input || input.snapshot !== previous.snapshot || this.snapshot(id) !== previous.snapshot) throw new Error('자료가 변경되었습니다. 인수인계서 초안을 다시 생성하세요.');
    if (typeof input.markdown !== 'string' || !input.markdown.trim()) throw new Error('인수인계서 본문을 입력하세요.');
    const result={...previous,markdown:input.markdown,updatedAt:new Date().toISOString()};invalidateOfficeBodyReview(this.store,id,result);return this.write(id,'report',syncOfficeDraft(this.detail(id),result));
  }

  async generateFolders(id: string, input: ExportGenerationOptions, hooks: ExportHooks) {
    const { detail, snapshot, guard, respond } = this.generation(id, input, hooks);
    const selected = new Set(input.sourceIds);
    const forClassification = { ...detail, documents: detail.documents.map(doc => selected.has(doc.id) ? doc : { ...doc, secretReviewRequired: true }) };
    const result = await buildFolderPlan(forClassification, snapshot, { signal: hooks.signal, respond, onProgress: hooks.onProgress });
    guard();
    for (const entry of result.entries) {
      guard();
      try {
        const asset=this.store.getAsset(id,entry.documentId);
        try { entry.sourceSha256=createHash('sha256').update(asset.bytes).digest('hex'); } finally { asset.bytes.fill(0); }
      } catch(error) { if(entry.included)throw error; entry.reason+=' 원본을 찾지 못했으므로 제외 상태로 보관합니다.'; }
    }
    return this.write(id, 'folders', normalizeFolderPlan(this.store.getWork(id), result));
  }

  saveFolders(id: string, input: FolderPlan) {
    const previous = this.read<FolderPlan>(id, 'folders');
    if (!previous || !input || input.snapshot !== previous.snapshot || this.snapshot(id) !== previous.snapshot) throw new Error('자료가 변경되었습니다. 폴더 정리안을 다시 생성하세요.');
    return this.write(id, 'folders', normalizeFolderPlan(this.store.getWork(id), { ...previous, rootName: input.rootName, entries: Array.isArray(input.entries) ? input.entries.map(entry=>({...entry,sourceSha256:previous.entries.find(saved=>saved.documentId===entry.documentId)?.sourceSha256})) : input.entries, updatedAt: new Date().toISOString() }));
  }

  private guard(id: string, snapshot: string, hooks: ExportHooks) {
    check(hooks.signal); hooks.guard?.();
    if (this.snapshot(id) !== snapshot) throw new Error('자료가 변경되었습니다. 최신 자료로 다시 작성하세요.');
  }

  async exportReport(id: string, hooks: ExportHooks): Promise<ExportedFile | null> {
    const rawDraft=this.read<HandoverDraft>(id,'report');
    const draft=rawDraft?syncOfficeDraft(this.detail(id),rawDraft):null;
    if (!draft) throw new Error('인수인계서 초안을 먼저 작성하세요.');
    const draftHash=hash(rawDraft); const guard = () => { this.guard(id, draft.snapshot, hooks); if(hash(this.read(id,'report'))!==draftHash)throw new Error('작성 중인 초안이 변경되었습니다. 다시 저장하세요.'); }; guard();
    const target = await this.host.saveFile(draft.templateId==='office-v1'?officeHandoverFileName(this.detail(id),draft):fileTitle(this.detail(id).work.title) + '_인수인계서.hwpx', 'hwpx');
    if (!target) { check(hooks.signal); return null; } guard();
    hooks.onProgress?.('HWPX를 생성하고 본문·이미지·출처를 검증합니다.', 0, 1);
    const output = await createHandoverHwpx(this.detail(id), draft, hooks.signal); guard();
    this.store.assertNoPersonalKey(output.bytes);
    const temporary = target + '.part-' + randomUUID();
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(temporary, 'wx', 0o600); await handle.writeFile(output.bytes); await handle.sync(); await handle.close(); handle = undefined;
      guard();
      try { await link(temporary, target); } catch(error) {
        if(!['EPERM','ENOTSUP','EOPNOTSUPP','EXDEV','ENOSYS'].includes((error as NodeJS.ErrnoException).code??''))throw error;
        await copyFile(temporary,target,constants.COPYFILE_EXCL);
      }
      hooks.onCommitted?.();
    } finally { await handle?.close(); await unlink(temporary).catch(() => {}); }
    hooks.onProgress?.('인수인계서를 저장했습니다.', 1, 1);
    return { path: target, warnings: [...new Set([...draft.warnings, ...output.warnings])] };
  }

  async exportFolders(id: string, options: { acknowledgeOriginals: boolean }, hooks: ExportHooks): Promise<ExportedFile | null> {
    if (!options || options.acknowledgeOriginals !== true) throw new Error('원본에 가려지지 않은 정보가 포함될 수 있음을 확인하세요.');
    const saved = this.read<FolderPlan>(id, 'folders');
    if (!saved) throw new Error('폴더 정리안을 먼저 작성하세요.');
    const planHash=hash(saved); const guard = () => { this.guard(id, saved.snapshot, hooks); if(hash(this.read(id,'folders'))!==planHash)throw new Error('폴더 정리안이 변경되었습니다. 다시 저장하세요.'); }; guard();
    const detail = {...this.store.getWork(id),credentials:[]}, plan = normalizeFolderPlan(detail, saved);
    if (!plan.entries.some(entry => entry.included)) throw new Error('내보낼 원본 파일을 하나 이상 선택하세요.');
    const target = await this.host.saveFile(plan.rootName + '.zip', 'zip');
    if (!target) { check(hooks.signal); return null; } guard();
    const result = await writeFolderArchive(target, detail, plan, documentId => {
      guard(); const asset = this.store.getAsset(id, documentId); this.store.assertNoPersonalKey(asset.bytes); return asset;
    }, { signal: hooks.signal, guard, onProgress: hooks.onProgress, onCommitted:hooks.onCommitted });
    return { path: target, warnings: [...new Set([...plan.warnings, ...result.warnings])] };
  }
}
