import type {SubscriptionModelOption} from './contracts';

/** Official Claude Code capabilities checked 2026-10-07; not account entitlement proof.
 * https://code.claude.com/docs/en/model-config#adjust-effort-level
 * https://platform.claude.com/docs/en/models/overview
 */
export const CLAUDE_SUBSCRIPTION_MODELS:SubscriptionModelOption[]=[
  {id:'claude-opus-5-5',label:'Claude Opus 5.5',effortLevels:['low','medium','high','xhigh','max'],defaultEffort:'medium'},
  {id:'claude-sonnet-5-5',label:'Claude Sonnet 5.5',effortLevels:['low','medium','high','xhigh','max'],defaultEffort:'medium'},
  {id:'claude-haiku-4-5-20251001',label:'Claude Haiku 4.5',effortLevels:[]},
  {id:'claude-fable-5-1',label:'Claude Fable 5.1 · 추가 크레딧 가능',effortLevels:['low','medium','high','xhigh','max'],defaultEffort:'high'},
  // Aliases can resolve differently by installed CLI/account/policy; do not assume capabilities.
  {id:'sonnet',label:'Sonnet · 자동 버전 별칭',effortLevels:[]},
  {id:'opus',label:'Opus · 자동 버전 별칭',effortLevels:[]},
  {id:'haiku',label:'Haiku · 자동 버전 별칭',effortLevels:[]},
  {id:'fable',label:'Fable · 자동 버전 별칭 · 추가 크레딧 가능',effortLevels:[]},
  {id:'best',label:'Best · 자동 선택 별칭 · 추가 크레딧 가능',effortLevels:[]},
];
