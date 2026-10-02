import type { Confirmation, ConfirmationStatus, Document, Scenario, WorkDetail, WorkPackApi } from '../shared/contracts';
import { createPreviewApi } from './preview';

export function resolveApi(): { api: WorkPackApi; preview: boolean } {
  if (typeof window !== 'undefined' && window.workpack) return { api: window.workpack, preview: false };
  if (typeof navigator !== 'undefined' && navigator.userAgent.includes('Electron/')) return {api:new Proxy({} as WorkPackApi,{get:()=>async()=>{throw new Error('데스크톱 앱 통신을 시작하지 못했습니다. 앱을 완전히 종료하고 다시 실행하세요. 계속 실패하면 설치 파일을 확인하세요.');}}),preview:false};
  return { api: createPreviewApi(), preview: true };
}

export function errMsg(e: unknown): string {
  const message=e instanceof Error?e.message.replace(/^Error invoking remote method 'workpack:invoke': (?:Error: )?/u,''):'';
  return message||'알 수 없는 오류가 발생했습니다.';
}

export function fmtDate(iso?: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
}

export function fmtDateTime(iso?: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function docExt(name: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(name);
  return m ? m[1].toUpperCase().slice(0, 4) : '파일';
}

export const CONFIRMATION_LABEL: Record<ConfirmationStatus, string> = {
  pending: '확인 필요',
  answered: '답변 완료 · 검토 전',
  reviewed: '검토 완료',
};

export const SCENARIO_LABEL: Record<Scenario['status'], string> = {
  draft: '초안 · 검토 전',
  approved: '승인됨',
  'needs-review': '확인 필요',
};

export const DOC_LABEL: Record<Document['status'], string> = {
  pending: '대기',
  processing: '처리 중',
  ready: '추출 완료',
  'review-needed': '확인 필요',
  failed: '실패',
};

function bigrams(text: string): Set<string> {
  const s = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i += 1) out.add(s.slice(i, i + 2));
  return out;
}

/** 검토 완료되지 않은 기존 확인 항목 중 질문이 비슷한 것. */
export function similarConfirmations(list: Confirmation[], text: string): Confirmation[] {
  const a = bigrams(text);
  if (a.size === 0) return [];
  return list
    .filter((c) => c.status !== 'reviewed')
    .map((c) => {
      const b = bigrams(c.question);
      let shared = 0;
      a.forEach((g) => {
        if (b.has(g)) shared += 1;
      });
      return { c, score: b.size === 0 ? 0 : shared / Math.min(a.size, b.size) };
    })
    .filter((x) => x.score >= 0.3)
    .sort((x, y) => y.score - x.score)
    .slice(0, 3)
    .map((x) => x.c);
}

export function summarize(d: WorkDetail) {
  return {
    documents: d.documents.length,
    notReady: d.documents.filter((x) => x.status !== 'ready').length,
    secretPending: d.documents.filter((x) => x.secretReviewRequired).length,
    pending: d.confirmations.filter((x) => x.status === 'pending').length,
    answered: d.confirmations.filter((x) => x.status === 'answered').length,
    reviewed: d.confirmations.filter((x) => x.status === 'reviewed').length,
    approved: d.scenarios.filter((x) => x.status === 'approved').length,
    unapproved: d.scenarios.filter((x) => x.status !== 'approved').length,
    credentials: d.credentials.length,
  };
}
