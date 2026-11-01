import {app,BrowserWindow,dialog,ipcMain,safeStorage,shell} from 'electron';
import path from 'node:path';
import {mkdirSync,writeFileSync,readdirSync,unlinkSync,rmdirSync,existsSync,lstatSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {WORKPACK_METHODS,type WorkPackApi} from '../shared/contracts';
import {Store,DEFAULT_SETTINGS} from './storage/store';
import {Service} from './service';
import {configureDocumentWorker,configureDocumentModelRoot} from './documents/parser';
import {configureModelRoot,configureEmbeddingWorker} from './embedding/local';
import {configureRetrievalWorker} from './retrieval/stored';
import {PackageQueue} from './package-queue';
import {inspectRuntime} from './setup/runtime';
import {DOCUMENT_EXTENSIONS} from '../shared/document-formats';
import {handleSquirrelEvent,packagePathFromArgs,registerWindowsAssociation,squirrelEvent} from '../../scripts/windows-lifecycle';
let win:BrowserWindow|undefined,store:Store|undefined;
// 개발 smoke 시험만 임시 프로필을 사용합니다. 설치된 제품은 이 환경변수를 무시합니다.
const testProfile=process.env.WORKPACK_TEST_USER_DATA;
const realDemo=!app.isPackaged&&!!testProfile&&process.env.WORKPACK_DEMO==='1';
if(!app.isPackaged&&testProfile){
  if(!path.isAbsolute(testProfile)||!/^workpack-/i.test(path.basename(testProfile))||!lstatSync(testProfile).isDirectory()||lstatSync(testProfile).isSymbolicLink()||path.resolve(testProfile)===path.resolve(app.getPath('userData')))throw new Error('개발 검증 프로필은 기존의 workpack- 접두사 임시 디렉터리여야 합니다.');
  app.setPath('userData',testProfile);
}
const initialPackage=packagePathFromArgs(process.argv,process.cwd());
const pendingPackages=new PackageQueue();pendingPackages.add(initialPackage);
function queuePackage(file:string|undefined){pendingPackages.add(file);}
const installerEvent=process.platform==='win32'&&!!squirrelEvent(process.argv);
if(installerEvent){try{handleSquirrelEvent(process.argv,process.execPath,process.platform,{
  desktop:app.getPath('desktop'),startMenu:path.win32.join(app.getPath('appData'),'Microsoft','Windows','Start Menu','Programs'),
  readShortcutLink:file=>shell.readShortcutLink(file),
  writeShortcutLink:(file,operation,options)=>shell.writeShortcutLink(file,operation,options),
  onDiagnostic:message=>console.info(message),
});}catch(error){console.error('WorkPack 바로가기 또는 파일 연결 등록 실패:',error instanceof Error?error.message:'설치 구성 오류');}app.quit();}
function notifyPackage(){if(!win||win.isDestroyed()||win.webContents.isLoading())return;for(const request of pendingPackages.list())win.webContents.send('workpack:package-open',request);}
const CHANNEL='workpack:invoke';
const methods:readonly (keyof WorkPackApi)[]=WORKPACK_METHODS;
const single=!installerEvent&&app.requestSingleInstanceLock();if(!single)app.quit();
app.on('second-instance',(_event,argv,workingDirectory)=>{queuePackage(packagePathFromArgs(argv,workingDirectory));if(win){if(win.isMinimized())win.restore();win.focus();void notifyPackage();}});
app.on('open-file',(event,file)=>{event.preventDefault();queuePackage(packagePathFromArgs([process.execPath,file],process.cwd()));void notifyPackage();});
app.whenReady().then(async()=>{
  if(!single)return;
  if(process.platform==='win32'){app.setAppUserModelId('com.squirrel.WorkPack.WorkPack');if(app.isPackaged){try{registerWindowsAssociation(process.execPath);}catch{await dialog.showMessageBox({type:'warning',title:'파일 연결 설정',message:'이 PC의 정책으로 .workpack 파일 연결을 등록하지 못했습니다. 앱 안의 업무 이관 → 가져오기는 계속 사용할 수 있습니다.'});}}}
  if(!safeStorage.isEncryptionAvailable()||process.platform==='linux'&&safeStorage.getSelectedStorageBackend()==='basic_text'){await dialog.showMessageBox({type:'error',title:'WorkPack',message:'OS 암호화 저장소를 사용할 수 없습니다. 개인 키와 업무 비밀값을 안전하게 보관할 수 없어 시작하지 않았습니다.'});app.quit();return;}
  const root=path.join(app.getPath('userData'),'workspace'),models=app.isPackaged?path.join(process.resourcesPath,'models'):path.resolve('resources/models');
  const workerRoot=app.isPackaged?__dirname.replace(/app\.asar(?=[\\/])/,'app.asar.unpacked'):__dirname;
  configureModelRoot(models);configureDocumentModelRoot(models);configureDocumentWorker(path.join(workerRoot,'document-worker.cjs'));configureEmbeddingWorker(path.join(workerRoot,'embedding-worker.cjs'));
  configureRetrievalWorker(path.join(workerRoot,'retrieval-worker.cjs'));
  process.env.KORDOC_OFFLINE='1';process.env.KORDOC_MODEL_CACHE=path.join(models,'kordoc');
  const ocr=path.join(models,'kordoc','ppocr');process.env.KORDOC_OCR_READY=existsSync(ocr)&&readdirSync(ocr).length>0?'1':'0';
  store=new Store(root,{encrypt:s=>safeStorage.encryptString(s),decrypt:b=>safeStorage.decryptString(Buffer.from(b))});
  if(realDemo&&!store.getSettings().setupStep&&!store.getSettings().setupComplete)store.saveSettings({...DEFAULT_SETTINGS,connectionMode:'subscription',subscriptionProvider:'codex',allowExternalAi:false,setupStep:2});
  const runtimeChecks=inspectRuntime(store,models,workerRoot);
  const plainRoot=path.join(root,'opened-originals');mkdirSync(plainRoot,{recursive:true,mode:0o700});
  // 사용자가 명시적으로 연 원본만 평문으로 저장하고 시작·종료 시 회수합니다.
  const cleanup=()=>{for(const dir of readdirSync(plainRoot)){const p=path.join(plainRoot,dir);if(!/^[a-f0-9-]{36}$/.test(dir))continue;try{for(const file of readdirSync(p))unlinkSync(path.join(p,file));rmdirSync(p);}catch{/* 외부 앱이 사용 중이면 다음 실행 때 재시도합니다. */}}};cleanup();
  const service=new Service(store,{platform:process.platform,demoMode:realDemo,
    runtimeChecks:()=>runtimeChecks,
    pendingPackages:()=>pendingPackages.list(),
    consumePackage:requestId=>{pendingPackages.consume(requestId);notifyPackage();},
    dismissPackage:requestId=>pendingPackages.dismiss(requestId),
    async chooseDocuments(){return (await dialog.showOpenDialog(win!,{title:'업무 문서 추가',properties:['openFile','multiSelections'],filters:[{name:'업무 문서',extensions:[...DOCUMENT_EXTENSIONS]}]})).filePaths;},
    async chooseFolder(){const r=await dialog.showOpenDialog(win!,{title:'업무 문서 폴더 추가',properties:['openDirectory']});return r.canceled?null:r.filePaths[0]??null;},
    async chooseCredentialFiles(){return (await dialog.showOpenDialog(win!,{title:'업무 인증서·키 파일 추가',properties:['openFile','multiSelections']})).filePaths;},
    async saveFile(name,extension){const r=await dialog.showSaveDialog(win!,{title:'파일 저장',defaultPath:name,filters:[{name:'업무 파일',extensions:[extension]}]});return r.canceled?null:r.filePath??null;},
    async choosePackage(requestId){const selected=pendingPackages.select(requestId);if(selected)return selected;const r=await dialog.showOpenDialog(win!,{title:'업무 패키지 가져오기',filters:[{name:'업무 패키지',extensions:['workpack']}],properties:['openFile']});return r.canceled?null:r.filePaths[0]??null;},
    async openPlaintext(name,bytes){const r=await dialog.showMessageBox(win!,{type:'warning',buttons:['취소','원본 열기'],defaultId:0,cancelId:0,title:'원본 문서 열기',message:'외부 프로그램으로 열기 위해 원본 평문 사본을 이 PC에 만듭니다. 앱 종료 시 삭제를 시도하며, 외부 프로그램이 사용 중이면 다음 실행 때 재시도합니다.'+(/\.html?$/i.test(name)?' HTML 원본을 외부 브라우저로 열면 스크립트가 실행되거나 외부 자원을 요청할 수 있습니다. 출처를 확인하세요.':'')});if(r.response!==1)return;
      const dir=path.join(plainRoot,randomUUID());mkdirSync(dir,{mode:0o700});const p=path.join(dir,path.basename(name).replace(/[<>:"/\\|?*]/g,'_'));writeFileSync(p,bytes,{flag:'wx',mode:0o600});const error=await shell.openPath(p);if(error)throw new Error('문서를 여는 프로그램을 찾을 수 없습니다.');}
  });
  const icon=path.join(__dirname,'../renderer/workpack-icon.png');
  if(process.platform==='darwin')app.dock?.setIcon(icon);
  win=new BrowserWindow({width:1440,height:1024,minWidth:900,minHeight:650,title:realDemo?'WorkPack · 실제 구독 연결 데모':'WorkPack',icon,show:false,webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});
  win.setMenuBarVisibility(false);win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',event=>event.preventDefault());win.webContents.session.setPermissionRequestHandler((_webContents,_permission,callback)=>callback(false));
  ipcMain.handle(CHANNEL,async(event,method:unknown,args:unknown)=>{
    if(event.sender!==win?.webContents||event.senderFrame!==win.webContents.mainFrame||typeof method!=='string'||!methods.includes(method as keyof WorkPackApi)||!Array.isArray(args)||args.length>(['deleteContinuityEntry','saveDocumentClassification'].includes(method)?5:4))throw new Error('허용되지 않은 앱 요청입니다.');
    try{const fn=service[method as keyof WorkPackApi] as (...args:unknown[])=>Promise<unknown>;return await fn.apply(service,args);}catch(error){const message=error instanceof Error?error.message:'요청을 처리하지 못했습니다.';const safe=message.startsWith('ENOENT')?'파일을 찾을 수 없습니다.':message.startsWith('EEXIST')?'같은 이름의 파일이 있습니다. 새 이름을 선택하세요.':message;throw new Error(store!.sanitize('',safe));}
  });
  const preview=process.env.WORKPACK_DEV_URL;if(preview){const u=new URL(preview);if(u.hostname!=='127.0.0.1'||u.protocol!=='http:')throw new Error('개발 UI는 로컬 주소만 사용할 수 있습니다.');await win.loadURL(preview);}else await win.loadFile(path.join(__dirname,'../renderer/index.html'));
  win.show();app.on('before-quit',()=>{service.dispose();cleanup();store?.close();store=undefined;});void notifyPackage();
}).catch(async(error:unknown)=>{const message=error instanceof Error&&/^(이 자료는 더 새로운 WorkPack DB 버전|DB 업데이트에 실패)/u.test(error.message)?error.message:'앱을 시작하지 못했습니다. 동봉 구성요소와 OS 암호화 저장소를 확인하세요.';await dialog.showMessageBox({type:'error',title:'WorkPack',message});app.quit();});
app.on('window-all-closed',()=>app.quit());
