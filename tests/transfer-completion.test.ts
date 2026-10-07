import {createHash,randomUUID} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {Store,DEFAULT_SETTINGS} from '../src/main/storage/store';
import {exportWork,importWork,type TransferHost} from '../src/main/workpack/transfer';
import {encodeWorkpack,openWorkpack,readWorkpack,writeWorkpack} from '../src/main/workpack/container';
import {configureDocumentWorker,configureDocumentModelRoot,parseDocument} from '../src/main/documents/parser';
import {embeddedImageDocx} from './fixtures/documents';

const password='synthetic-package-password';
const roots:string[]=[],stores:Store[]=[];
function fixture(name='handover.workpack'){
  const root=mkdtempSync(join(tmpdir(),'workpack-transfer-'));roots.push(root);const store=new Store(root,{encrypt:value=>Buffer.from(value),decrypt:value=>Buffer.from(value).toString()});stores.push(store);
  let target=join(root,name);const host:TransferHost={saveFile:async()=>target,choosePackage:async()=>target};
  const detail=store.createWork({title:'합성 업무',purpose:'이관 검증',owner:'합성 담당자',cycle:'수시'});
  return {root,store,host,detail,get target(){return target;},setTarget(value:string){target=value;}};
}
function addDoc(f:ReturnType<typeof fixture>,name:string,markdown:string){const id=randomUUID(),chunkId=randomUUID();f.detail.documents.push({id,name,markdown,createdAt:new Date().toISOString(),status:'ready',secretReviewRequired:false});f.store.putAsset(f.detail.work.id,id,name,Buffer.from(markdown));f.store.putAsset(f.detail.work.id,'markdown-'+id,'document.md',Buffer.from(markdown));f.store.putAsset(f.detail.work.id,'parsed-'+id,'blocks.json',Buffer.from(JSON.stringify([{id:chunkId,documentId:id,text:markdown,location:'본문'}])));f.store.replaceChunks(f.detail.work.id,id,[{id:chunkId,documentId:id,text:markdown,location:'본문'}]);f.store.saveWork(f.detail,false);return {id,chunkId};}
afterEach(()=>{vi.restoreAllMocks();for(const store of stores.splice(0))store.close();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});

describe('완료 보완: 용량 제한 없는 업무 이관',()=>{
  it('실제 DOCX에서 추출한 구조·이미지·청크 위치를 암호화 패키지로 왕복하고 누락·잘못된 참조를 거부한다',async()=>{
    const f=fixture(),runtime=mkdtempSync(join(process.cwd(),'.document-transfer-tests-'));roots.push(runtime);const worker=join(runtime,'worker.cjs');await build({entryPoints:['src/main/documents/worker.ts'],outfile:worker,bundle:true,platform:'node',format:'cjs',external:['kordoc'],define:{'import.meta.url':'__workpackModuleUrl'},banner:{js:'const __workpackModuleUrl = require("node:url").pathToFileURL(__filename).href;'}});configureDocumentWorker(worker);configureDocumentModelRoot(join(runtime,'no-models'));
    const source=embeddedImageDocx(),parsed=await parseDocument(source.bytes,'결재.docx'),{id}=addDoc(f,'결재.docx',parsed.markdown),doc=f.detail.documents[0];doc.parseInfo=parsed.parseInfo;doc.irAssetId='ir-'+id;doc.images=parsed.images.map(({data:_data,...image})=>image);
    f.store.putAsset(f.detail.work.id,id,doc.name,source.bytes);f.store.putAsset(f.detail.work.id,doc.irAssetId,'structure.json',Buffer.from(JSON.stringify(parsed.ir)));for(const image of parsed.images)f.store.putAsset(f.detail.work.id,`image-${id}-${image.id}`,image.name,image.data);f.store.replaceChunks(f.detail.work.id,id,parsed.chunks.map(chunk=>({...chunk,id:randomUUID(),documentId:id})));f.store.saveWork(f.detail,false);
    await exportWork(f.store,f.host,f.detail.work.id,password);const imported=(await importWork(f.store,f.host,password))!;
    expect(imported.documents[0].parseInfo).toEqual(parsed.parseInfo);expect(imported.documents[0].images).toEqual(doc.images);expect(JSON.parse(f.store.getAsset(imported.work.id,doc.irAssetId).bytes.toString())).toEqual(parsed.ir);expect(f.store.getAsset(imported.work.id,`image-${id}-${parsed.images[0].id}`).bytes).toEqual(source.image);expect(f.store.chunks(imported.work.id).map(chunk=>chunk.provenance)).toEqual(parsed.chunks.map(chunk=>chunk.provenance));
    const files=await readWorkpack(f.target,password),imagePath=`sources/image-${id}-${parsed.images[0].id}/${parsed.images[0].name}`;delete files[imagePath];f.setTarget(join(f.root,'missing-image.workpack'));await writeWorkpack(f.target,files,password);await expect(importWork(f.store,f.host,password)).rejects.toThrow('구조 또는 이미지가 누락');
    files[imagePath]=source.image;const invalid=structuredClone(parsed.ir) as {images:{imageId:string}[]};invalid.images[0].imageId=randomUUID();files[`sources/${doc.irAssetId}/structure.json`]=Buffer.from(JSON.stringify(invalid));f.setTarget(join(f.root,'invalid-image-ref.workpack'));await writeWorkpack(f.target,files,password);await expect(importWork(f.store,f.host,password)).rejects.toThrow('이미지 참조');expect(f.store.listWorks()).toHaveLength(2);
  });
  it('9MiB 문서와 212자 파일명을 자체 내보내기/가져오기로 손실 없이 왕복한다',async()=>{
    const f=fixture('x'.repeat(212)+'.workpack'),markdown='A'.repeat(9*1024*1024)+' 합성 종료',doc=addDoc(f,'d'.repeat(212)+'.txt',markdown);
    await exportWork(f.store,f.host,f.detail.work.id,password);const result=await importWork(f.store,f.host,password);
    expect(result!.documents[0].markdown).toBe(markdown);expect(f.store.getAsset(result!.work.id,doc.id).bytes.toString()).toBe(markdown);expect(f.store.listWorks()).toHaveLength(2);expect(readdirSync(f.root).some(name=>name.endsWith('.partial')||name.startsWith('snapshot-'))).toBe(false);
  });
  it('최소 읽기 버전이 더 높으면 DB 게시 없이 거부하고 v1 호환 파일은 읽는다',async()=>{
    const f=fixture();addDoc(f,'원문.txt','합성 원문');await exportWork(f.store,f.host,f.detail.work.id,password);const files=await readWorkpack(f.target,password),manifest=JSON.parse(Buffer.from(files['manifest.json']).toString());
    files['manifest.json']=Buffer.from(JSON.stringify({...manifest,minReaderVersion:'99.0.0'}));const future=join(f.root,'future.workpack');await writeWorkpack(future,files,password);f.setTarget(future);await expect(importWork(f.store,f.host,password)).rejects.toThrow('99.0.0 이상');expect(f.store.listWorks()).toHaveLength(1);
    files['manifest.json']=Buffer.from(JSON.stringify({...manifest,formatVersion:1,minReaderVersion:'0.1.0'}));const legacy=join(f.root,'legacy.workpack');writeFileSync(legacy,await encodeWorkpack(files,password));f.setTarget(legacy);expect((await importWork(f.store,f.host,password))!.documents[0].name).toBe('원문.txt');
  });
  it('인증서·유효기간·장치 정보와 합성 검색 출처를 보존하며 청크 참조를 새 ID로 연결한다',async()=>{
    const f=fixture(),doc=addDoc(f,'원문.txt','합성 원문'),credentialId=randomUUID(),attachmentId=randomUUID(),certificate=Buffer.from('synthetic-private-certificate'),questionId=randomUUID(),questionChunk=randomUUID(),scenarioId=randomUUID();
    f.detail.credentials.push({id:credentialId,system:'합성 인증',username:'검증자',note:'인증서 첨부',updatedAt:new Date().toISOString(),expiresAt:'2027-01-01',deviceBound:true,attachments:[{id:attachmentId,name:'합성인증서.pfx',bytes:certificate.length,sha256:createHash('sha256').update(certificate).digest('hex')}]});f.store.putSecret(f.detail.work.id,credentialId,'synthetic-vault-secret');f.store.putAsset(f.detail.work.id,'credential-'+attachmentId,'합성인증서.pfx',certificate);
    f.detail.confirmations.push({id:questionId,question:'합성 규칙',answer:'확인된 합성 답변',assignee:'합성 담당자',status:'reviewed',updatedAt:new Date().toISOString()});f.store.replaceChunks(f.detail.work.id,'confirmation-'+questionId,[{id:questionChunk,documentId:'confirmation-'+questionId,text:'확인된 합성 답변',location:'확인 답변'}]);
    f.detail.scenarios.push({id:scenarioId,title:'합성 매뉴얼',condition:'합성 조건',content:'원문과 답변을 따른다.',status:'approved',approvedBy:'합성 검토자',approvedAt:new Date().toISOString(),sourceRevision:f.detail.work.revision+1,templateId:'standard',outputCheck:{validated:true,previewed:true,checkedAt:new Date().toISOString()},sources:[{id:doc.chunkId,documentId:doc.id,sourceId:doc.id,sourceType:'document',name:'원문.txt',text:'합성 원문',location:'본문'},{id:questionChunk,documentId:'confirmation-'+questionId,sourceId:questionId,sourceType:'confirmation',name:'답변',text:'확인된 합성 답변',location:'확인 답변'}]});f.store.saveWork(f.detail,false);
    await exportWork(f.store,f.host,f.detail.work.id,password);const imported=(await importWork(f.store,f.host,password))!,chunks=f.store.chunks(imported.work.id);
    expect(imported.credentials[0]).toMatchObject({expiresAt:'2027-01-01',deviceBound:true});expect(f.store.reveal(imported.work.id,credentialId)).toBe('synthetic-vault-secret');expect(f.store.getAsset(imported.work.id,'credential-'+attachmentId).bytes).toEqual(certificate);expect(chunks.some(chunk=>chunk.text.includes('synthetic-private-certificate'))).toBe(false);
    for(const citation of imported.scenarios[0].sources!){expect(chunks.some(chunk=>chunk.id===citation.id)).toBe(true);expect([doc.chunkId,questionChunk]).not.toContain(citation.id);}
  });
  it('누락·변조된 인증정보 첨부는 업무를 만들기 전에 거부한다',async()=>{
    const f=fixture(),credentialId=randomUUID(),attachmentId=randomUUID(),bytes=Buffer.from('synthetic-cert');f.detail.credentials.push({id:credentialId,system:'합성',username:'',note:'',updatedAt:new Date().toISOString(),attachments:[{id:attachmentId,name:'cert.pfx',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}]});f.store.putSecret(f.detail.work.id,credentialId,'secret');f.store.putAsset(f.detail.work.id,'credential-'+attachmentId,'cert.pfx',bytes);f.store.saveWork(f.detail,false);await exportWork(f.store,f.host,f.detail.work.id,password);
    const files=await readWorkpack(f.target,password);delete files[`sources/credential-${attachmentId}/cert.pfx`];f.setTarget(join(f.root,'missing.workpack'));await writeWorkpack(f.target,files,password);await expect(importWork(f.store,f.host,password)).rejects.toThrow('원본이 누락');expect(f.store.listWorks()).toHaveLength(1);
  });
  it('재검토 매뉴얼의 남은 검색 청크는 가져올 때 버리고 검색을 다시 준비한다',async()=>{
    const f=fixture(),scenarioId=randomUUID();f.detail.scenarios.push({id:scenarioId,title:'재검토 대상',condition:'조건',content:'과거 근거',status:'needs-review',sourceRevision:f.detail.work.revision});f.detail.embedding={provider:'local',model:DEFAULT_SETTINGS.embeddingModel,fingerprint:'synthetic',dimensions:2};f.store.saveWork(f.detail,false);f.store.replaceChunks(f.detail.work.id,'scenario-'+scenarioId,[{id:randomUUID(),documentId:'scenario-'+scenarioId,text:'과거 근거',location:'과거 승인',vector:[1,0]}]);
    await exportWork(f.store,f.host,f.detail.work.id,password);const imported=(await importWork(f.store,f.host,password))!;expect(imported.scenarios[0].status).toBe('needs-review');expect(f.store.chunks(imported.work.id)).toEqual([]);expect(imported.embedding).toBeUndefined();expect(imported.indexStatus?.state).toBe('pending');
  });
  it('수신 PC와 검색 모델이 다르면 준비 완료로 표시하지 않는다',async()=>{
    const f=fixture();addDoc(f,'원문.webp','합성 이미지 검토문');f.detail.embedding={provider:'internal',model:'synthetic-internal-embedding',fingerprint:'synthetic',dimensions:2};f.store.saveWork(f.detail,false);await exportWork(f.store,f.host,f.detail.work.id,password);const imported=(await importWork(f.store,f.host,password))!;expect(imported.indexStatus?.state).toBe('pending');expect(imported.indexStatus?.message).toContain('현재 PC');expect(imported.documents[0].name).toBe('원문.webp');
  });
  it('내보내기와 가져오기를 취소하면 미완성 파일과 부분 업무를 남기지 않는다',async()=>{
    const f=fixture();addDoc(f,'원문.txt','합성'.repeat(100000));const cancelExport=new AbortController();await expect(exportWork(f.store,f.host,f.detail.work.id,password,{signal:cancelExport.signal,onProgress:()=>cancelExport.abort()})).rejects.toThrow('취소');expect(existsSync(f.target)).toBe(false);expect(readdirSync(f.root).some(name=>name.endsWith('.partial')||name.startsWith('snapshot-'))).toBe(false);
    await exportWork(f.store,f.host,f.detail.work.id,password);const cancelImport=new AbortController();await expect(importWork(f.store,f.host,password,{signal:cancelImport.signal,onProgress:progress=>{if(progress.message==='새 업무에 자료 저장 중')cancelImport.abort();}})).rejects.toThrow('취소');expect(f.store.listWorks()).toHaveLength(1);expect(f.store.chunks(f.detail.work.id)).toHaveLength(1);
  });
  it('첫 자산 저장 뒤 비동기 화면 취소를 처리하고 동시에 저장된 다른 업무를 보존한다',async()=>{
    const f=fixture(),marker='synthetic-secret-source-do-not-stage-plaintext',payload=Buffer.from(marker+'A'.repeat(1024*1024));
    for(let i=0;i<4;i++){const id=randomUUID(),name=`원본-${i}.txt`;f.detail.documents.push({id,name,markdown:'검토된 합성 추출문',createdAt:new Date().toISOString(),status:'ready',secretReviewRequired:false});f.store.putAsset(f.detail.work.id,id,name,payload);}f.store.saveWork(f.detail,false);await exportWork(f.store,f.host,f.detail.work.id,password);
    const cancellation=new AbortController();let saved=0,concurrentId='';
    await expect(importWork(f.store,f.host,password,{signal:cancellation.signal,onProgress:progress=>{if(progress.message!=='새 업무에 자료 저장 중')return;saved++;if(saved===1){
      const stageRoot=readdirSync(f.root).find(name=>name.startsWith('import-stage-'))!;expect(stageRoot).toBeTruthy();const staged=readFileSync(join(f.root,stageRoot,'assets.sqlite'));expect(staged.includes(Buffer.from(marker))).toBe(false);expect(staged.includes(Buffer.from('원본-0.txt'))).toBe(false);
      setImmediate(()=>{expect(f.store.listWorks()).toHaveLength(1);concurrentId=f.store.createWork({title:'취소와 동시에 저장된 다른 업무',purpose:'독립 쓰기 검증',owner:'합성',cycle:'수시'}).work.id;cancellation.abort();});
    }}})).rejects.toThrow('취소');
    expect(saved).toBe(1);expect(f.store.listWorks()).toHaveLength(2);expect(f.store.getWork(concurrentId).work.title).toBe('취소와 동시에 저장된 다른 업무');expect(f.store.db.prepare('SELECT COUNT(*) AS count FROM assets').get()).toEqual({count:4});expect(readdirSync(f.root).some(name=>name.startsWith('import-stage-'))).toBe(false);
  });
  it('암호화된 임시 자산만 저장하고 임시 변조를 체크섬으로 거부한다',async()=>{
    const f=fixture(),marker='synthetic-private-cert-marker';await writeWorkpack(f.target,{'secret.pfx':Buffer.from(marker)},password);const archive=await openWorkpack(f.target,password),entry=archive.entries[0],temporary=entry.path;
    try{const encrypted=readFileSync(entry.path);expect(encrypted.includes(Buffer.from(marker))).toBe(false);expect(archive.read(entry).toString()).toBe(marker);encrypted[0]^=1;writeFileSync(entry.path,encrypted);expect(()=>archive.read(entry)).toThrow('체크섬');}finally{await archive.dispose();}expect(existsSync(temporary)).toBe(false);
  });
  it('프레임 순서 변조·잘림·추가 데이터 및 잘못된 암호를 거부한다',async()=>{
    const f=fixture();await writeWorkpack(f.target,{'test.txt':Buffer.from('synthetic')},password);const valid=readFileSync(f.target),variants=[valid.subarray(0,-1),Buffer.concat([valid,Buffer.from('extra')]),Buffer.from(valid)];variants[2][68]^=1;
    for(let i=0;i<variants.length;i++){const target=join(f.root,`bad-${i}.workpack`);writeFileSync(target,variants[i]);await expect(openWorkpack(target,password)).rejects.toThrow();}await expect(openWorkpack(f.target,'wrong-password')).rejects.toThrow('암호가 잘못');
  });
  it('저장 실패 시 가져오기 전체를 롤백하고 기존 업무와 개인 키를 유지한다',async()=>{
    const f=fixture();addDoc(f,'원문.txt','합성 원문');f.store.saveSettings({...DEFAULT_SETTINGS,apiKey:'synthetic-personal-key'});await exportWork(f.store,f.host,f.detail.work.id,password);f.store.db.exec(`CREATE TEMP TRIGGER synthetic_import_failure BEFORE INSERT ON assets WHEN NEW.work_id != '${f.detail.work.id}' BEGIN SELECT RAISE(ABORT, '합성 디스크 저장 실패'); END;`);await expect(importWork(f.store,f.host,password)).rejects.toThrow('합성 디스크 저장 실패');expect(f.store.listWorks()).toHaveLength(1);expect(f.store.apiKey()).toBe('synthetic-personal-key');expect(readdirSync(f.root).some(name=>name.startsWith('import-stage-'))).toBe(false);
  });
  it('문자열 또는 원본 바이트에 개인 API 키가 있으면 패키지를 게시하지 않는다',async()=>{
    const f=fixture();f.store.saveSettings({...DEFAULT_SETTINGS,apiKey:'synthetic-personal-key'});addDoc(f,'원문.txt','synthetic-personal-key');await expect(exportWork(f.store,f.host,f.detail.work.id,password)).rejects.toThrow('개인 API 키');expect(existsSync(f.target)).toBe(false);
  });
});
