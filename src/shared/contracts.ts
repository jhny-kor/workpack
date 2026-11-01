import type {OfficeHandover,OfficeInput} from './office-handover';
import type {Continuity,ContinuityProposal,ItemInput,ScheduleInput,MilestoneInput,ReceiptInput} from './continuity';
import type {HandoverChecklist,HandoverItemInput} from './handover';
import type {FolderMonitor} from './folder-monitor';
import type {PackageComparisonPreview} from './package-comparison';
import type {ExportWorkspace,ExportGenerationOptions,HandoverDraft,FolderPlan,ExportedFile} from './export-documents';
export type ConfirmationStatus = 'pending' | 'answered' | 'reviewed';
export type ScenarioStatus = 'draft' | 'approved' | 'needs-review';
export type ApiProvider = 'openai'|'anthropic'|'google'|'local';
export type SubscriptionProvider = 'codex'|'claude-code';
export type ReasoningEffort = 'none'|'minimal'|'low'|'medium'|'high'|'xhigh'|'max'|'ultra';
export interface SubscriptionModelOption {id:string;label:string;effortLevels:ReasoningEffort[];defaultEffort?:ReasoningEffort;}
export interface SubscriptionModelCatalog {models:string[];options:SubscriptionModelOption[];source:'cli-catalog'|'official-models'|'official-aliases';message:string;}
export interface SubscriptionStatus {provider:SubscriptionProvider;installed:boolean;authenticated:boolean;message:string;}
export interface AppSettings {baseUrl:string;model:string;embeddingProvider:'local'|'internal';embeddingModel:string;embeddingBaseUrl?:string;caPath?:string;setupComplete:boolean;setupStep?:1|2|3|4;connectionMode?:'api'|'subscription';apiProvider?:ApiProvider;subscriptionProvider?:SubscriptionProvider;allowExternalAi?:boolean;openaiOrganizationId?:string;openaiProjectId?:string;anthropicWorkspaceId?:string;reasoningEffort?:ReasoningEffort;}
export interface ConnectionCheck {state:'unverified'|'verified'|'failed';checkedAt?:string;}
export interface PublicSettings extends AppSettings {hasApiKey:boolean;connectionCheck?:ConnectionCheck;}
export interface Work {id:string;lineageId?:string;title:string;purpose:string;owner:string;cycle:string;inputs?:string;outputs?:string;systems?:string;revision:number;updatedAt:string;}
export interface WorkStep {title:string;description:string;inputs?:string;outputs?:string;system?:string;}
export type DocumentErrorCode = 'password-required'|'drm'|'unsupported'|'corrupt'|'ocr-unavailable'|'ocr-failed'|'empty'|'cancelled'|'unknown';
export interface DocumentParseInfo {parser:'kordoc'|'workpack-text'|'workpack-html';version:string;format:string;sourceSha256:string;parsedAt:string;blockCount:number;pageMode?:'layout'|'section';options:Record<string,string|number|boolean>;warnings:{code:string;message:string;page?:number}[];}
export interface DocumentImage {id:string;name:string;mimeType:string;bytes:number;sha256:string;sourceName?:string;}
export interface Document {category?:'official'|'procedure'|'record'|'memo'|'other';versionLabel?:string;applicableYear?:string;editionStatus?:'unknown'|'draft'|'final';id:string;originId?:string;name:string;status:'pending'|'processing'|'ready'|'review-needed'|'failed';error?:string;errorCode?:DocumentErrorCode;markdown:string;pages?:number;createdAt:string;secretReviewRequired:boolean;parseInfo?:DocumentParseInfo;irAssetId?:string;images?:DocumentImage[];}
export interface DocumentStructure {documentId:string;parseInfo?:DocumentParseInfo;blocks:unknown[];metadata:Record<string,unknown>;images:DocumentImage[];legacy:boolean;}
export interface Citation {id:string;documentId:string;name:string;location:string;text:string;score?:number;sourceType?:'document'|'confirmation'|'scenario';sourceId?:string;sourceFingerprint?:string;}
export interface Chunk {id:string;documentId:string;text:string;location:string;vector?:number[];provenance?:{blockRange:[number,number];breadcrumb:string[];page?:number;pageMode?:'layout'|'section';charRange:[number,number]};}
export interface Confirmation {id:string;originId?:string;question:string;assignee:string;answer:string;status:ConfirmationStatus;updatedAt:string;}
export interface Scenario {id:string;originId?:string;title:string;condition:string;content:string;status:ScenarioStatus;approvedBy?:string;approvedAt?:string;sourceRevision:number;sources?:Citation[];templateId?:string;outputCheck?:{validated:boolean;previewed:boolean;checkedAt:string};}
export interface CredentialAttachment {id:string;name:string;bytes:number;sha256:string;}
export interface Credential {id:string;originId?:string;system:string;username:string;note:string;updatedAt:string;expiresAt?:string;deviceBound?:boolean;attachments?:CredentialAttachment[];}
export interface WorkDetail {continuity?:Continuity;officeHandover?:OfficeHandover;work:Work;steps:WorkStep[];documents:Document[];confirmations:Confirmation[];scenarios:Scenario[];credentials:Credential[];handover?:HandoverChecklist;indexStatus?:{state:'ready'|'pending'|'failed';message:string};embedding?:{fingerprint:string;provider:'local'|'internal';model:string;dimensions:number};}
export interface Operation {kind:'documents'|'index'|'export'|'import'|'chat'|'connection';status:'idle'|'running'|'done'|'cancelled'|'failed';completed:number;total?:number;file?:string;message?:string;}
export interface EmbeddingCheck {ok:boolean;provider:'local'|'internal';model:string;dimensions?:number;fallback:boolean;message:string;}
export interface WorkInput {title:string;purpose:string;owner:string;cycle:string;inputs?:string;outputs?:string;systems?:string;}
export interface CredentialInput {id?:string;system:string;username:string;note:string;secret:string;preserveSecret?:boolean;expiresAt?:string;deviceBound?:boolean;}
export interface Answer {text:string;citations:Citation[];gaps:string[];mode:'ai'|'keyword';}
export interface AnswerFreshness {state:'current'|'changed'|'unknown';sources:{documentId:string;name:string;state:'current'|'changed'|'removed'|'unreviewed'|'unknown'}[];}
export interface QuestionRecord {id:string;originId?:string;conversationId?:string;parentId?:string;question:string;answer:Answer;createdAt:string;freshness?:AnswerFreshness;}
export interface AskOptions {parentId?:string;}
export interface RuntimeCheck {name:string;ready:boolean;detail:string;}
export interface PackageOpenRequest {id:string;name:string;}
export interface Bootstrap {settings:PublicSettings;works:Work[];checks:RuntimeCheck[];platform:string;pendingPackages?:PackageOpenRequest[];demoMode?:boolean;}
export interface WorkPackApi {
  bootstrap():Promise<Bootstrap>;
  subscriptionStatus(provider:SubscriptionProvider):Promise<SubscriptionStatus>;
  subscriptionModels(provider:SubscriptionProvider):Promise<SubscriptionModelCatalog>;
  loginSubscription(provider:SubscriptionProvider):Promise<SubscriptionStatus>;
  getModels(settings:AppSettings & {apiKey?:string}):Promise<{models:string[]}>;
  saveSettings(settings:AppSettings & {apiKey?:string}):Promise<PublicSettings>;
  testConnection(settings:AppSettings & {apiKey?:string}):Promise<{ok:boolean;message:string;models:string[]}>;
  testEmbedding(settings:AppSettings & {apiKey?:string}):Promise<EmbeddingCheck>;
  createWork(input:WorkInput):Promise<WorkDetail>;
  deleteWork(id:string,expectedTitle:string):Promise<void>;
  duplicateWork(id:string):Promise<WorkDetail>;
  updateWork(id:string,input:WorkInput & {steps:WorkStep[]}):Promise<WorkDetail>;
  generateMissingQuestions(id:string):Promise<WorkDetail>;
  getWork(id:string):Promise<WorkDetail>;
  loadSampleWork():Promise<WorkDetail>;
  loadContinuitySample():Promise<WorkDetail>;
  addDocuments(id:string,paths?:string[]):Promise<WorkDetail>;
  addDocumentFolder(id:string):Promise<WorkDetail>;
  deleteDocument(id:string,documentId:string):Promise<WorkDetail>;
  replaceDocument(id:string,documentId:string):Promise<WorkDetail>;
  retryDocument(id:string,documentId:string,options?:{password?:string}):Promise<WorkDetail>;
  getOperation(id?:string):Promise<Operation>;
  cancelOperation(id?:string):Promise<void>;
  reviewDocument(id:string,documentId:string,redactions:string[]):Promise<WorkDetail>;
  openDocument(id:string,documentId:string):Promise<void>;
  getDocumentStructure(id:string,documentId:string):Promise<DocumentStructure>;
  getDocumentImage(id:string,documentId:string,imageId:string):Promise<{dataUrl:string;mimeType:string;name:string}>;
  search(id:string,query:string):Promise<Citation[]>;
  ask(id:string,query:string,options?:AskOptions):Promise<Answer>;
  listQuestions(id:string):Promise<QuestionRecord[]>;
  saveHandoverItem(id:string,input:HandoverItemInput):Promise<WorkDetail>;
  deleteHandoverItem(id:string,itemId:string):Promise<WorkDetail>;
  listFolderMonitors(id:string):Promise<FolderMonitor[]>;
  addFolderMonitor(id:string):Promise<FolderMonitor[]>;
  scanFolderMonitors(id:string):Promise<FolderMonitor[]>;
  removeFolderMonitor(id:string,monitorId:string):Promise<FolderMonitor[]>;
  applyFolderChange(id:string,monitorId:string,changeId:string):Promise<WorkDetail>;
  previewPackageComparison(id:string,password:string,requestId?:string):Promise<PackageComparisonPreview|null>;
  applyPackageComparison(id:string,token:string,selectedKeys:string[]):Promise<WorkDetail>;
  dismissPackageComparison(token:string):Promise<void>;
  saveConfirmation(id:string,input:Omit<Confirmation,'id'|'updatedAt'> & {id?:string}):Promise<WorkDetail>;
  saveScenario(id:string,input:Omit<Scenario,'id'|'sourceRevision'> & {id?:string}):Promise<WorkDetail>;
  generateScenario(id:string,title:string,condition:string,options?:{templateId?:string;sourceIds?:string[]}):Promise<WorkDetail>;
  previewScenario(id:string,scenarioId:string):Promise<{markdown:string;validated:boolean;message:string}>;
  exportScenario(id:string,scenarioId:string,format:'md'|'hwpx'):Promise<{path:string}|null>;
  saveCredential(id:string,input:CredentialInput):Promise<WorkDetail>;
  attachCredentialFiles(id:string,credentialId:string):Promise<WorkDetail>;
  exportCredentialFile(id:string,credentialId:string,attachmentId:string):Promise<{path:string}|null>;
  removeCredentialFile(id:string,credentialId:string,attachmentId:string):Promise<WorkDetail>;
  revealCredential(id:string,credentialId:string):Promise<string>;
  exportWork(id:string,password:string):Promise<{path:string;warnings:string[]}|null>;
  saveOfficeHandover(id:string,input:OfficeInput):Promise<WorkDetail>;
  saveContinuityItem(id:string,input:ItemInput):Promise<WorkDetail>;
  saveSchedule(id:string,input:ScheduleInput):Promise<WorkDetail>;
  saveMilestone(id:string,input:MilestoneInput):Promise<WorkDetail>;
  saveReceipt(id:string,input:ReceiptInput):Promise<WorkDetail>;
  deleteContinuityEntry(id:string,target:'item'|'schedule'|'milestone',entryId:string,actor:string,reason:string):Promise<WorkDetail>;
  previewContinuity(id:string,sourceIds:string[]):Promise<ContinuityProposal>;
  applyContinuity(id:string,token:string,selectedKeys:string[]):Promise<WorkDetail>;
  dismissContinuity(token:string):Promise<void>;
  saveDocumentClassification(id:string,documentId:string,category:NonNullable<Document['category']>,versionLabel:string,metadata?:{applicableYear:string;editionStatus:'unknown'|'draft'|'final'}):Promise<WorkDetail>;
  exportHandoverPackage(id:string,password:string):Promise<{path:string;warnings:string[]}|null>;
  getExportWorkspace(id:string):Promise<ExportWorkspace>;
  generateHandoverDraft(id:string,options:ExportGenerationOptions):Promise<HandoverDraft>;
  saveHandoverDraft(id:string,draft:HandoverDraft):Promise<HandoverDraft>;
  exportHandoverDocument(id:string):Promise<ExportedFile|null>;
  generateFolderPlan(id:string,options:ExportGenerationOptions):Promise<FolderPlan>;
  saveFolderPlan(id:string,plan:FolderPlan):Promise<FolderPlan>;
  exportFolderPlan(id:string,options:{acknowledgeOriginals:boolean}):Promise<ExportedFile|null>;
  importWork(password:string,requestId?:string):Promise<WorkDetail|null>;
  dismissPackage(requestId:string):Promise<void>;
  rebuildIndex(id:string):Promise<WorkDetail>;
}
export const WORKPACK_METHODS = ['bootstrap','subscriptionStatus','subscriptionModels','loginSubscription','getModels','saveSettings','testConnection','testEmbedding','createWork','deleteWork','duplicateWork','updateWork','generateMissingQuestions','getWork','loadSampleWork','loadContinuitySample','addDocuments','addDocumentFolder','deleteDocument','replaceDocument','retryDocument','getOperation','cancelOperation','reviewDocument','openDocument','getDocumentStructure','getDocumentImage','search','ask','listQuestions','saveHandoverItem','deleteHandoverItem','listFolderMonitors','addFolderMonitor','scanFolderMonitors','removeFolderMonitor','applyFolderChange','previewPackageComparison','applyPackageComparison','dismissPackageComparison','saveConfirmation','saveScenario','generateScenario','previewScenario','exportScenario','saveCredential','attachCredentialFiles','exportCredentialFile','removeCredentialFile','revealCredential','exportWork','saveOfficeHandover','saveContinuityItem','saveSchedule','saveMilestone','saveReceipt','deleteContinuityEntry','previewContinuity','applyContinuity','dismissContinuity','saveDocumentClassification','exportHandoverPackage','getExportWorkspace','generateHandoverDraft','saveHandoverDraft','exportHandoverDocument','generateFolderPlan','saveFolderPlan','exportFolderPlan','importWork','dismissPackage','rebuildIndex'] as const satisfies readonly (keyof WorkPackApi)[];
declare global {interface Window {workpack?:WorkPackApi;workpackFiles?:{paths(files:File[]):string[]};workpackEvents?:{onPackageOpen(callback:(request:PackageOpenRequest)=>void):()=>void};}}
