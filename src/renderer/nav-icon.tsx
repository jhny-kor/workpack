import { useId, type ReactNode } from 'react';

export type NavIconName = 'home' | 'folder' | 'doc' | 'calendar' | 'flag' | 'handoff' | 'settings' | 'search' | 'manual' | 'question' | 'key' | 'package';
export type NavColor = 'blue' | 'teal' | 'violet' | 'orange' | 'rose' | 'cyan' | 'slate';
type PrimaryIcon = 'home' | 'folder' | 'doc' | 'calendar' | 'flag' | 'handoff' | 'settings';
type Paint = (name: string) => string;

// Authored vector geometry and gradients from the supplied v4 proposal.
const primaryArt: Record<PrimaryIcon, (paint: Paint) => ReactNode> = {
  home: paint => <g filter={paint('icon-depth')}><path d="M6.5 13.4 16 5l9.5 8.4V26a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2Z" fill={paint('g-home')}/><path d="M4.4 13.5 14.1 5a2.9 2.9 0 0 1 3.8 0l9.7 8.5a1.7 1.7 0 0 1-2.2 2.6L16 7.9l-9.4 8.2a1.7 1.7 0 0 1-2.2-2.6Z" fill={paint('g-roof')}/><path d="M12.3 28v-7.2a3.7 3.7 0 0 1 7.4 0V28" fill="#F4F7FF"/><rect x="13.7" y="11.5" width="4.6" height="4.6" rx="1.5" fill="#D9E6FF"/></g>,
  folder: paint => <g filter={paint('icon-depth')}><path d="M3 8a3 3 0 0 1 3-3h6l3 3h11a3 3 0 0 1 3 3v13a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z" fill="#A7E8D7"/><rect x="7" y="9" width="18" height="14" rx="2" fill="#F4FFFB"/><path d="M10 12h12" stroke="#C2E8DF" strokeWidth="1.5" strokeLinecap="round"/><path d="M2.8 15a2.4 2.4 0 0 1 2.4-2.4h21.6a2.4 2.4 0 0 1 2.4 2.6l-1 10a3 3 0 0 1-3 2.7H6.8a3 3 0 0 1-3-2.7Z" fill={paint('g-folder')}/><path d="M7.6 17.1h16.8" stroke="#B5F3E2" strokeWidth="1.2" strokeLinecap="round" opacity=".75"/><rect x="8" y="21" width="7" height="2" rx="1" fill="#E2FFF5"/></g>,
  doc: paint => <g filter={paint('icon-depth')}><rect x="4" y="5" width="19" height="24" rx="3" fill="#E0D4FA"/><path d="M10 3h9l7 7v15a3 3 0 0 1-3 3H10a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z" fill={paint('g-doc')}/><path d="M19 3v5a2 2 0 0 0 2 2h5Z" fill="#DCCBFF"/><path d="M11 13.5h10M11 17.5h7M11 21.5h4" stroke="#F8F3FF" strokeWidth="1.7" strokeLinecap="round"/><circle cx="24" cy="24" r="6.2" fill="#FFF"/><circle cx="24" cy="24" r="5.5" fill="#F3EDFF"/><path d="m21.2 24.1 1.8 1.8 3.8-4" stroke="#7959D8" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"/></g>,
  calendar: paint => <g filter={paint('icon-depth')}><rect x="3.5" y="5.5" width="25" height="23" rx="5" fill="#FFF9EE" stroke="#F1CAA4" strokeWidth=".8"/><path d="M8.5 5.5h15a5 5 0 0 1 5 5v2h-25v-2a5 5 0 0 1 5-5Z" fill={paint('g-cal')}/><path d="M10 3.5v5M22 3.5v5" stroke="#B96935" strokeWidth="2.5" strokeLinecap="round"/><rect x="8.5" y="16.5" width="3.5" height="3.5" rx="1.1" fill="#D6B18A"/><rect x="14.3" y="16.5" width="3.5" height="3.5" rx="1.1" fill="#D6B18A"/><rect x="8.5" y="22" width="3.5" height="3.5" rx="1.1" fill="#D6B18A"/><rect x="20" y="16.5" width="3.5" height="3.5" rx="1.1" fill="#D6B18A"/><rect x="14" y="21" width="10" height="5.5" rx="2" fill={paint('g-cal')}/><path d="m17 23.6 1.3 1.1 2.5-2.1" stroke="#fff" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/></g>,
  flag: paint => <g filter={paint('icon-depth')}><ellipse cx="11.2" cy="28.2" rx="6.7" ry="1.7" fill="#EEDCE5"/><path d="M8 5.6h2.5v22.1H8Z" fill="#8A7898"/><path d="M10.5 5.7c6.4-4.1 10.3 4.1 17 0v13c-6.7 4.1-10.6-4.1-17 0Z" fill={paint('g-flag')}/><path d="M18.7 7.2c2.8 1.1 5.5 1.2 8.8-1.5v13c-3.3 2.6-6 2.6-8.8 1.4Z" fill="#C7487A" opacity=".27"/><path d="M13.5 9c3.2-1.2 5.6 1.8 8.8 1.3" stroke="#FFCCE0" strokeWidth="1.3" strokeLinecap="round"/><circle cx="9.3" cy="4.6" r="2" fill="#AA95B7"/></g>,
  handoff: paint => <g filter={paint('icon-depth')}><rect x="4" y="5" width="18" height="21" rx="4" fill="#C7EBF7"/><rect x="10" y="8" width="18" height="21" rx="4" fill="#EAF7FC"/><path d="M6 12h17l-3.3-3.2" stroke={paint('g-handoff')} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round"/><path d="m23 12-3.3 3.2" stroke={paint('g-handoff')} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round"/><path d="M26 22H9l3.3-3.2M9 22l3.3 3.2" stroke="#398FAF" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round"/></g>,
  settings: paint => <g filter={paint('icon-depth')}><path d="m13.2 3.5-.8 3.1-2.1 1.2-3.1-.8-2.8 4.8 2.3 2.2v2.5l-2.3 2.2 2.8 4.8 3.1-.8 2.1 1.2.8 3.1h5.6l.8-3.1 2.1-1.2 3.1.8 2.8-4.8-2.3-2.2V14l2.3-2.2L24.8 7l-3.1.8-2.1-1.2-.8-3.1Z" transform="translate(0 1)" fill={paint('g-settings')} stroke="#71849C" strokeWidth=".55" strokeLinejoin="round"/><circle cx="16" cy="16.3" r="6.1" fill="#DCE5F0"/><circle cx="16" cy="16.3" r="3.7" fill="#FFF"/><path d="M13 9.1a8 8 0 0 1 6.1.1" stroke="#D1DCEB" strokeWidth="1.1" strokeLinecap="round"/></g>,
};

const secondaryArt: Partial<Record<NavIconName, ReactNode>> = {
  search: <><circle className="tile-fill" cx="10" cy="10" r="6" /><circle cx="10" cy="10" r="6" /><path d="m15 15 6 6" /></>,
  manual: <><path className="tile-fill" d="M3 4h7l2 2 2-2h7v16h-7l-2 1-2-1H3Z" /><path d="M12 6v15M3 4h7l2 2 2-2h7v16h-7l-2 1-2-1H3ZM6 8h3M6 12h3M15 8h3M15 12h3" /></>,
  question: <><path className="tile-fill" d="M3 4h18v14H8l-5 4Z" /><path d="M3 4h18v14H8l-5 4ZM9 8a3 3 0 0 1 6 0c0 2-3 2-3 4M12 15h.01" /></>,
  key: <><circle className="tile-fill" cx="9" cy="9" r="6" /><circle cx="9" cy="9" r="6" /><path d="m13.5 13.5 7 7M16 16l3-3M18.5 18.5l3-3M7 7h.01" /></>,
  package: <><path className="tile-fill" d="m3 7 9-4 9 4v11l-9 4-9-4Z" /><path d="m3 7 9 4 9-4M12 11v11M3 7l9-4 9 4v11l-9 4-9-4ZM7.5 5l9 4" /></>,
};

const gradients = [
  ['g-home', '#6D9BFF', '#3868E8'], ['g-roof', '#497BEE', '#2852C6'],
  ['g-folder', '#4BD3B0', '#159D83'], ['g-doc', '#AB8BF1', '#7959D8'],
  ['g-cal', '#FFBC70', '#EC8B42'], ['g-flag', '#EF82A9', '#D54A80'],
  ['g-handoff', '#51C2E5', '#218EB8'], ['g-settings', '#99A9BE', '#667990'],
] as const;

/** Per-instance IDs keep gradients and depth filters local even in repeated menus. */
export function NavIcon({ name, color = 'blue' }: { name: NavIconName; color?: NavColor }) {
  const prefix = 'wp-icon-' + useId().replace(/[^a-zA-Z0-9_-]/gu, '');
  const paint: Paint = token => `url(#${prefix}-${token})`;
  const draw = primaryArt[name as PrimaryIcon];
  return <span className={`nav-icon ${color}-i`} data-icon={name} aria-hidden="true"><svg viewBox="0 0 32 32" focusable="false" aria-hidden="true">
    {draw ? <><defs>{gradients.map(([token, start, end]) => <linearGradient key={token} id={`${prefix}-${token}`} x1="0" y1="0" x2={token === 'g-folder' ? '.8' : '1'} y2="1"><stop stopColor={start} /><stop offset="1" stopColor={end} /></linearGradient>)}<filter id={`${prefix}-icon-depth`} x="-30%" y="-25%" width="160%" height="170%"><feDropShadow dx="0" dy="1" stdDeviation=".65" floodColor="#26436C" floodOpacity=".14" /></filter></defs>{draw(paint)}</> : <g className="secondary-art" transform="translate(3 3) scale(1.08)">{secondaryArt[name]}</g>}
  </svg></span>;
}
