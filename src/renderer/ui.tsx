import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { CircleCheck, CircleX, Info, LoaderCircle, Pencil, TriangleAlert } from 'lucide-react';
import type { Document } from '../shared/contracts';
import { DOC_LABEL, errMsg } from './util';

export type Tone = 'ok' | 'warn' | 'info' | 'ai' | 'fail' | 'neu';

export function Badge({ tone, children, spin }: { tone: Tone; children: ReactNode; spin?: boolean }) {
  const I = spin ? LoaderCircle : tone === 'ok' ? CircleCheck : tone === 'warn' ? TriangleAlert : tone === 'fail' ? CircleX : tone === 'ai' ? Pencil : tone === 'info' ? Info : null;
  return (
    <span className={`badge ${tone}`}>
      {I && <I size={13} aria-hidden="true" className={spin ? 'spin' : undefined} />}
      {children}
    </span>
  );
}

export function Note({ tone = 'neu', children }: { tone?: Tone; children: ReactNode }) {
  const I = tone === 'ok' ? CircleCheck : tone === 'warn' ? TriangleAlert : tone === 'fail' ? CircleX : Info;
  return (
    <div className={`note ${tone}`} role={tone === 'fail' ? 'alert' : 'note'}>
      <I size={16} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}

export function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="fld">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <small>{hint}</small>}
    </div>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="scrim" role="presentation" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} className="modal">
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function Busy({ on, children }: { on: boolean; children: ReactNode }) {
  return <>{on && <LoaderCircle size={15} className="spin" aria-hidden="true" />}{children}</>;
}

export function DocBadge({ doc }: { doc: Document }) {
  if (doc.secretReviewRequired) return <Badge tone="warn">비밀값 검토 필요</Badge>;
  const t = doc.status === 'ready' ? 'ok' : doc.status === 'failed' ? 'fail' : doc.status === 'review-needed' ? 'warn' : 'info';
  return <Badge tone={t} spin={doc.status === 'processing'}>{DOC_LABEL[doc.status]}</Badge>;
}

/** 대기·오류 상태를 함께 관리하는 요청 실행기. 입력값·키는 기록하지 않습니다. */
export function useRun(options: { ignoreAfterUnmount?: boolean; cancelOnUnmount?: () => Promise<void> } = {}) {
  const locked = useRef(false);
  const alive = useRef(true);
  const generation = useRef(0);
  const cancelOnUnmount = useRef(options.cancelOnUnmount);
  cancelOnUnmount.current = options.cancelOnUnmount;
  useEffect(() => { alive.current = true; return () => { alive.current = false; if (locked.current) void cancelOnUnmount.current?.().catch(() => undefined); }; }, []);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  async function run<T>(key: string, fn: () => Promise<T>): Promise<T | undefined> {
    if (locked.current) return undefined;
    locked.current = true;
    setBusy(key);
    setError('');
    const token = ++generation.current;
    try {
      const result = await fn();
      return token === generation.current && (!options.ignoreAfterUnmount || alive.current) ? result : undefined;
    } catch (e) {
      if (alive.current && token === generation.current) setError(errMsg(e));
      return undefined;
    } finally {
      locked.current = false;
      if (alive.current) setBusy(null);
    }
  }
  return { busy, error, run, clear: () => setError(''), invalidate: () => { generation.current++; if (alive.current) setError('작업을 취소했습니다. 다시 실행할 수 있습니다.'); } };
}

/** 추출 마크다운을 읽기 좋게 표시합니다. ponytail: 제목·빈 줄만 처리하고 표·목록은 원문 그대로 둡니다. */
export function MdText({ text, className = '', ...rest }: { text: string } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`paper md ${className}`} tabIndex={0} {...rest}>
      {text.split('\n').filter((l) => l.trim()).map((l, i) => {
        const h = /^(#{1,6})\s+(.*)$/.exec(l);
        return h ? <p key={i} className={`md-h md-h${Math.min(h[1].length, 3)}`}>{h[2]}</p> : <p key={i}>{l}</p>;
      })}
    </div>
  );
}
