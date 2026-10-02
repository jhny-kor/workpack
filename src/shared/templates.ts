/** 업무 사실을 추측하지 않고 담당자가 채울 빈칸을 남기는 상황별 작성 틀입니다. */
const body=(situation:string)=>`## 발생 조건\n${situation}\n\n## 처리 절차\n1. [담당자 확인 필요]\n\n## 판단 기준\n[근거 문서 또는 담당자 확인 필요]\n\n## 연락·보고\n[담당자와 보고 경로 확인 필요]\n\n## 계정 참조\n[인증정보 항목 이름만 기록하며 비밀값은 넣지 않습니다]\n\n## 완료 확인\n- [ ] 결과와 근거를 검토했습니다.\n\n## 근거\n[검토 완료된 자료를 연결하세요]\n\n## 승인\n[앱의 승인 기능으로 승인자와 승인일을 기록합니다]`;
export const SCENARIO_TEMPLATES = [
  {id:'normal',title:'정상 수행',content:body('정상적인 입력과 시스템이 준비된 경우')},
  {id:'missing-data',title:'자료 누락',content:body('필수 입력이나 증빙 자료가 없는 경우')},
  {id:'mismatch',title:'금액 불일치',content:body('금액 또는 대조 결과가 일치하지 않는 경우')},
  {id:'deadline',title:'마감 임박',content:body('마감 전 완료가 어려울 것으로 예상되는 경우')},
  {id:'outage',title:'시스템 장애',content:body('업무 시스템에 연결할 수 없거나 오류가 발생한 경우')},
  {id:'absence',title:'담당자 부재',content:body('담당자가 부재하여 대체 처리나 승인이 필요한 경우')},
  {id:'report',title:'문의·보고',content:body('판단이 불확실하거나 상위 담당자에게 보고가 필요한 경우')},
  {id:'recovery',title:'복구·롤백',content:body('작업 오류로 이전 상태 복구를 검토해야 하는 경우')},
] as const;
