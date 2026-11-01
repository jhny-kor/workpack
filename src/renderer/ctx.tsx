import { createContext, useContext } from 'react';
import type { WorkspaceRole } from '../shared/continuity';
import type { PublicSettings, RuntimeCheck, Work, WorkDetail, WorkPackApi } from '../shared/contracts';

export type View = 'home' | 'search' | 'docs' | 'confirm' | 'manual' | 'vault' | 'transfer' | 'settings' | 'handover' | 'calendar' | 'milestones' | 'receiver';

export interface Ctx {
  api: WorkPackApi;
  role: WorkspaceRole;
  setRole: (role: WorkspaceRole) => void;
  preview: boolean;
  settings: PublicSettings | null;
  checks: RuntimeCheck[];
  pendingPackages: { id: string; name: string }[];
  works: Work[];
  detail: WorkDetail | null;
  setDetail: (d: WorkDetail) => void;
  selectWork: (id: string) => Promise<void>;
  removeWork: (id: string) => Promise<void>;
  reload: () => Promise<void>;
  view: View;
  go: (v: View) => void;
  manualFilter: string;
  setManualFilter: (s: string) => void;
  focusConfirm: string;
  setFocusConfirm: (s: string) => void;
  focusDoc: string;
  setFocusDoc: (s: string) => void;
  focusScenario: string;
  setFocusScenario: (s: string) => void;
}

export const CtxR = createContext<Ctx | null>(null);

export function useCtx(): Ctx {
  const c = useContext(CtxR);
  if (!c) throw new Error('컨텍스트가 없습니다.');
  return c;
}
