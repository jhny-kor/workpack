import {_electron,expect} from '@playwright/test';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

// Real Electron/preload/IPC/SQLite/workers, using synthetic documents and a disposable profile.
const profile=mkdtempSync(path.join(tmpdir(),'workpack-evolution-'));
const artifacts=mkdtempSync(path.join(tmpdir(),'workpack-evolution-native-'));
const env:Record<string,string>=Object.fromEntries(Object.entries(process.env).filter((entry):entry is [string,string]=>entry[1]!==undefined));env.WORKPACK_TEST_USER_DATA=profile;delete env.ELECTRON_RUN_AS_NODE;
let desktop:Awaited<ReturnType<typeof _electron.launch>>|undefined;
const errors:string[]=[];
try {
  desktop=await _electron.launch({args:['.'],env,timeout:30_000});let page=await desktop.firstWindow();
  page.on('pageerror',error=>errors.push(error.message));
  await expect(page.getByRole('heading',{name:'구성요소 확인',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'다음: AI 연결 설정',exact:true}).click();await page.getByRole('button',{name:'AI 없이 계속하기',exact:true}).click();
  await page.getByRole('button',{name:'다음: 업무 시작',exact:true}).click();await page.getByRole('button',{name:'예시 업무 불러오기',exact:true}).click();
  await expect(page.getByRole('heading',{name:'월말 정산 업무 · 예시',exact:true})).toBeVisible();
  const initial=await page.evaluate(async()=>{
    const api=window.workpack!,boot=await api.bootstrap();let work=await api.getWork(boot.works[0].id);work=await api.saveHandoverItem(work.work.id,{title:'합성 시스템 직접 접속',role:'receiver',assignee:'합성 인수자',note:'실제 업무 자료를 사용하지 않는 인수시험',done:true,checkedBy:'합성 확인자'});
    await api.reviewDocument(work.work.id,work.documents[0].id,[]);await api.ask(work.work.id,'정산 금액');const first=(await api.listQuestions(work.work.id))[0];await api.ask(work.work.id,'그중 예외는?',{parentId:first.id});const history=await api.listQuestions(work.work.id);
    return {id:work.work.id,initialPurpose:work.work.purpose,parentId:first.id,childId:history[0].id,conversation:history[0].parentId===first.id&&history[0].conversationId===first.conversationId,fresh:history[0].freshness?.state};
  });
  expect(initial.conversation).toBe(true);expect(initial.fresh).toBe('current');await page.reload();
  await expect(page.getByRole('region',{name:'인수인계 완료 점검표',exact:true})).toContainText('합성 시스템 직접 접속');
  await page.screenshot({path:path.join(artifacts,'native-checklist.png')});
  await page.getByRole('button',{name:'검색·질문',exact:true}).click();await page.getByText('이전 질문 2건',{exact:true}).click();
  await page.getByRole('list',{name:'이전 질문 목록'}).getByRole('button',{name:/그중 예외는/}).click();await expect(page.getByLabel('이어지는 대화 기록')).toContainText('정산 금액');
  await page.screenshot({path:path.join(artifacts,'native-conversation.png')});

  const folder=path.join(profile,'합성_원본폴더');mkdirSync(folder);const source=path.join(folder,'변경검증.txt');
  writeFileSync(source,'문서변경검증 초기 절차는 점검표를 확인합니다.','utf8');
  await desktop.evaluate(({dialog},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});},folder);
  const folderResult=await page.evaluate(async id=>{
    const api=window.workpack!,monitor=(await api.addFolderMonitor(id))[0],change=monitor.changes[0];
    let detail=await api.applyFolderChange(id,monitor.id,change.id);const doc=detail.documents.find(item=>item.name==='변경검증.txt')!;
    const excluded=(await api.search(id,'문서변경검증')).length===0;detail=await api.reviewDocument(id,doc.id,[]);await api.ask(id,'문서변경검증');
    return {monitorId:monitor.id,documentId:doc.id,excluded,ready:detail.documents.find(item=>item.id===doc.id)?.status};
  },initial.id);
  expect(folderResult.excluded).toBe(true);expect(folderResult.ready).toBe('ready');
  writeFileSync(source,'문서변경검증 개정 절차는 담당자의 재검토를 요청합니다.','utf8');
  const updated=await page.evaluate(async({id,monitorId})=>{
    const api=window.workpack!,monitor=(await api.scanFolderMonitors(id)).find(item=>item.id===monitorId)!,change=monitor.changes[0];
    const detail=await api.applyFolderChange(id,monitorId,change.id),record=(await api.listQuestions(id)).find(item=>item.question==='문서변경검증')!;
    return {kind:change.kind,documentId:change.documentId,status:detail.documents.find(item=>item.id===change.documentId)?.status,freshness:record.freshness?.state};
  },{id:initial.id,monitorId:folderResult.monitorId});
  expect(updated).toMatchObject({kind:'changed',documentId:folderResult.documentId,status:'review-needed',freshness:'changed'});
  await page.reload();await page.getByRole('button',{name:'검색·질문',exact:true}).click();await page.getByText('이전 질문 3건',{exact:true}).click();
  await page.getByRole('list',{name:'이전 질문 목록'}).getByRole('button',{name:/문서변경검증/}).click();await expect(page.getByLabel('답변 근거 최신성')).toContainText('이 답변의 근거가 변경되었습니다.');
  await page.screenshot({path:path.join(artifacts,'native-freshness.png')});

  const packageFile=path.join(profile,'새개정.workpack');
  await desktop.evaluate(({dialog},target)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:target});dialog.showOpenDialog=async()=>({canceled:false,filePaths:[target]});},packageFile);
  const merging=await page.evaluate(async id=>{
    const api=window.workpack!,target=await api.getWork(id),copy=await api.duplicateWork(id);
    await api.updateWork(copy.work.id,{title:target.work.title,purpose:'선택 반영한 합성 개정 목적',owner:target.work.owner,cycle:target.work.cycle,steps:target.steps});
    await api.exportWork(copy.work.id,'synthetic-password');const preview=await api.previewPackageComparison(id,'synthetic-password');
    if(!preview)throw new Error('비교 결과가 없습니다.');const before=await api.getWork(id),after=await api.applyPackageComparison(id,preview.token,['work']);
    return {previewReadOnly:before.work.purpose===target.work.purpose,offered:preview.changes.some(change=>change.key==='work'),purpose:after.work.purpose,documentsPreserved:after.documents.length===target.documents.length,questionsPreserved:(await api.listQuestions(id)).length===3};
  },initial.id);
  expect(merging).toEqual({previewReadOnly:true,offered:true,purpose:'선택 반영한 합성 개정 목적',documentsPreserved:true,questionsPreserved:true});
  expect(readFileSync(packageFile).includes(Buffer.from('선택 반영한 합성 개정 목적'))).toBe(false);

  await desktop.close();desktop=await _electron.launch({args:['.'],env,timeout:30_000});page=await desktop.firstWindow();page.on('pageerror',error=>errors.push(error.message));
  await expect(page.getByRole('heading',{name:'월말 정산 업무 · 예시',exact:true})).toBeVisible();
  const persisted=await page.evaluate(async id=>{
    const api=window.workpack!,work=await api.getWork(id),history=await api.listQuestions(id),child=history.find(record=>record.question==='그중 예외는?')!;
    return {purpose:work.work.purpose,checked:work.handover?.items.some(item=>item.title==='합성 시스템 직접 접속'&&item.done&&item.checkedBy==='합성 확인자'),thread:child.parentId&&history.some(record=>record.id===child.parentId),monitors:(await api.listFolderMonitors(id)).length,freshness:history.find(record=>record.question==='문서변경검증')?.freshness?.state};
  },initial.id);
  expect(persisted).toEqual({purpose:'선택 반영한 합성 개정 목적',checked:true,thread:true,monitors:1,freshness:'changed'});expect(errors).toEqual([]);
  const report={version:'0.4.0',platform:process.platform,realElectron:true,conversation:initial,folder:folderResult,updated,merging,persisted,rendererErrors:errors,externalAiCalled:false,windowsVerified:false,artifacts};
  writeFileSync(path.join(artifacts,'evolution-smoke.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
} finally {await desktop?.close();rmSync(profile,{recursive:true,force:true});}
