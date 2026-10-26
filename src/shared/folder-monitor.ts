export type FolderChangeKind = 'added' | 'changed' | 'deleted';

export interface FolderChange {
  id: string;
  relativePath: string;
  name: string;
  kind: FolderChangeKind;
  documentId?: string;
  sha256?: string;
}

/** Absolute source paths stay in the local encrypted monitor table. */
export interface FolderMonitor {
  id: string;
  name: string;
  checkedAt?: string;
  changes: FolderChange[];
  error?: string;
}

export const FOLDER_CHANGE_LABEL: Record<FolderChangeKind, string> = {
  added: '새 문서',
  changed: '원본 변경',
  deleted: '원본 삭제',
};
