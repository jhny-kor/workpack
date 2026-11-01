export interface ExportSource {
  id: string;
  name: string;
  kind: 'document' | 'confirmation' | 'scenario';
  ready: boolean;
  status: string;
}
export interface ExportGenerationOptions { sourceIds: string[]; useAi: boolean; }
export interface HandoverDraft {
  templateId?:'office-v1';
  snapshot: string;
  createdAt: string;
  updatedAt: string;
  mode: 'ai' | 'template';
  sourceIds: string[];
  markdown: string;
  warnings: string[];
}
export interface FolderPlanEntry {
  documentId: string;
  folder: string;
  fileName: string;
  included: boolean;
  reason: string;
  sourceSha256?: string;
}
export interface FolderPlan {
  snapshot: string;
  createdAt: string;
  updatedAt: string;
  mode: 'ai' | 'template';
  rootName: string;
  entries: FolderPlanEntry[];
  warnings: string[];
}
export interface ExportWorkspace {
  snapshot: string;
  aiReady: boolean;
  sources: ExportSource[];
  report: HandoverDraft | null;
  folders: FolderPlan | null;
  reportStale: boolean;
  foldersStale: boolean;
}
export interface ExportedFile { path: string; warnings: string[]; }
