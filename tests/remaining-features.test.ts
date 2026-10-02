import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {Service,type Host} from '../src/main/service';
import {Store,DEFAULT_SETTINGS} from '../src/main/storage/store';
import {PackageQueue} from '../src/main/package-queue';
import {chat,embeddings,requestApi} from '../src/main/llm/client';
import {generateHwpx} from '../src/main/documents/parser';
import {redact} from '../src/main/storage/vault';
import {embeddedImageDocx} from './fixtures/documents';

vi.mock('../src/main/embedding/local',()=>({getLocalModelStatus:()=>({ready:true,detail:'합성'}),embedLocal:vi.fn(async(texts:string[])=>({vectors:texts.map(()=>[1,1]),dimensions:2,model:'Xenova/multilingual-e5-small',fingerprint:'local-test'}))}));
vi.mock('../src/main/llm/client',()=>({requestApi:vi.fn(),chat:vi.fn(),embeddings:vi.fn()}));
const roots:string[]=[],stores:Store[]=[];
function fixture(){const root=mkdtempSync(join(tmpdir(),'workpack-final-'));roots.push(root);const store=new Store(root,{encrypt:s=>Buffer.from(s),decrypt:b=>Buffer.from(b).toString()});stores.push(store);const files:string[]=[],queue=new PackageQueue(),output=join(root,'이관.workpack');const host:Host={platform:'test',chooseDocuments:async()=>files,choosePackage:async id=>queue.select(id),pendingPackages:()=>queue.list(),consumePackage:id=>queue.consume(id),dismissPackage:id=>queue.dismiss(id),saveFile:async()=>output,openPlaintext:async()=>{}};return {root,store,service:new Service(store,host),files,queue,output};}
function gate(){let started!:()=>void,release!:()=>void;const entered=new Promise<void>(r=>{started=r;}),waiting=new Promise<void>(r=>{release=r;});return {started,release,entered,waiting};}
beforeEach(()=>{vi.resetAllMocks();vi.mocked(requestApi).mockResolvedValue({data:[]});});
afterEach(()=>{for(const store of stores.splice(0))store.close();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});

describe('전체 기능 연결과 사용자 취소',()=>{
  it('Markdown으로 이스케이프된 비밀값도 가리고 일반 문장은 보존한다',()=>{
    const secret='SYNTHETIC_SECRET.a+b[1]';
    expect(redact('일반 문장 '+secret+' SYNTHETIC\\_SECRET.a+b[1]',['SYNTHETIC_SECRET.a+b[1]'])).toBe('일반 문장 [비밀값 가림] [비밀값 가림]');
    expect(redact('공개_제목',['내부_제목'])).toBe('공개_제목');
    const {store,service}=fixture();return service.loadSampleWork().then(async d=>{await service.saveCredential(d.work.id,{system:'합성',username:'계정',secret,note:''});expect(store.sanitize(d.work.id,'SYNTHETIC\\_SECRET.a+b[1]')).toBe('[비밀값 가림]');});
  });
  it('실제 HWPX 제목의 수동 가림값은 검색 본문·출처·경로·AI 요청에서 제외된다',async()=>{
    const {service,store,root,files}=fixture(),secret='SYNTHETIC_SECRET',file=join(root,'수동 가림.hwpx');writeFileSync(file,await generateHwpx('# '+secret+'\n\n정산 본문 안내를 확인합니다.'));files.push(file);const d=await service.createWork({title:'가림 점검',purpose:'',owner:'',cycle:''}),added=await service.addDocuments(d.work.id);await service.reviewDocument(d.work.id,added.documents[0].id,[secret]);
    const checked=JSON.stringify({work:store.getWork(d.work.id),chunks:store.chunks(d.work.id),hits:await service.search(d.work.id,'정산'),structure:await service.getDocumentStructure(d.work.id,added.documents[0].id)});expect(checked).not.toContain(secret);expect(checked).not.toContain('SYNTHETIC\\\\_SECRET');
    store.saveSettings({...DEFAULT_SETTINGS,baseUrl:'https://internal.test/v1',model:'chat',apiKey:'합성 키'});vi.mocked(chat).mockResolvedValueOnce(JSON.stringify({answer:'정산 안내 [1]',usedCitationIds:['1'],missing:[]}));const answer=await service.ask(d.work.id,'정산');expect(answer.mode).toBe('ai');expect(JSON.stringify(vi.mocked(chat).mock.calls)).not.toContain(secret);expect(JSON.stringify(vi.mocked(chat).mock.calls)).not.toContain('SYNTHETIC\\\\_SECRET');expect(JSON.stringify(answer)).not.toContain(secret);
  });
  it('채팅 응답 대기 중 취소하면 늦은 답변을 반환하지 않고 다음 질문을 허용한다',async()=>{
    const {service,store}=fixture(),d=await service.loadSampleWork(),g=gate();store.saveSettings({...DEFAULT_SETTINGS,baseUrl:'https://internal.test/v1',model:'chat',apiKey:'합성 키'});
    vi.mocked(chat).mockImplementationOnce(async(_s,_k,_sys,_user,signal)=>{g.started();await g.waiting;expect(signal?.aborted).toBe(true);return JSON.stringify({answer:'정산 [1]',usedCitationIds:['1'],missing:[]});});
    const pending=service.ask(d.work.id,'정산');await g.entered;expect(await service.getOperation(d.work.id)).toMatchObject({kind:'chat',status:'running'});await service.cancelOperation(d.work.id);g.release();await expect(pending).rejects.toThrow('취소');expect(await service.getOperation(d.work.id)).toMatchObject({status:'cancelled'});
    vi.mocked(chat).mockResolvedValueOnce(JSON.stringify({answer:'정산 [1]',usedCitationIds:['1'],missing:[]}));expect((await service.ask(d.work.id,'정산')).mode).toBe('ai');
  });
  it('AI 초안 생성 취소는 매뉴얼을 저장하지 않는다',async()=>{
    const {service,store}=fixture(),d=await service.loadSampleWork(),g=gate();store.saveSettings({...DEFAULT_SETTINGS,baseUrl:'https://internal.test/v1',model:'chat',apiKey:'합성 키'});
    vi.mocked(chat).mockImplementationOnce(async()=>{g.started();await g.waiting;return JSON.stringify({answer:'정산 [1]',usedCitationIds:['1'],missing:[]});});
    const pending=service.generateScenario(d.work.id,'정산 순서','정산',{templateId:'normal'});await g.entered;await service.cancelOperation(d.work.id);g.release();await expect(pending).rejects.toThrow('취소');expect(store.getWork(d.work.id).scenarios).toEqual([]);
  });
  it('채팅 연결 검사와 임베딩 검사 모두 설정 범위에서 취소한다',async()=>{
    const {service}=fixture(),settings={...DEFAULT_SETTINGS,baseUrl:'https://internal.test/v1',model:'chat',apiKey:'합성 키'},g=gate();vi.mocked(chat).mockImplementationOnce(async()=>{g.started();await g.waiting;return 'OK';});
    const pending=service.testConnection(settings);await g.entered;await service.cancelOperation('settings');g.release();await expect(pending).rejects.toThrow('취소');expect(requestApi).not.toHaveBeenCalled();
    const e=gate();vi.mocked(embeddings).mockImplementationOnce(async(_s,_k,_t,signal)=>{e.started();await e.waiting;expect(signal?.aborted).toBe(true);return {vectors:[[1,1]],dimensions:2,model:'embed',fingerprint:'internal-test'};});
    const embedding=service.testEmbedding({...settings,embeddingProvider:'internal',embeddingModel:'embed'});await e.entered;await service.cancelOperation('settings');e.release();await expect(embedding).rejects.toThrow('취소');expect(await service.getOperation('settings')).toMatchObject({kind:'connection',status:'cancelled'});
  });
  it('첫 실행 단계와 개인 키는 재시작 후 유지하고 자동 저장이 키를 지우지 않는다',async()=>{
    const {service,store,root}=fixture();await service.saveSettings({...DEFAULT_SETTINGS,baseUrl:'https://internal.test/v1',setupStep:2,apiKey:'DO-NOT-PRINT-KEY'});await service.saveSettings({...DEFAULT_SETTINGS,baseUrl:'https://internal.test/v1',model:'qwen',setupStep:3});
    expect((await service.bootstrap()).settings).toMatchObject({setupStep:3,hasApiKey:true,model:'qwen'});store.close();stores.splice(stores.indexOf(store),1);const reopened=new Store(root,{encrypt:s=>Buffer.from(s),decrypt:b=>Buffer.from(b).toString()});stores.push(reopened);expect(reopened.getSettings()).toMatchObject({setupStep:3,hasApiKey:true});expect(reopened.apiKey()).toBe('DO-NOT-PRINT-KEY');expect(readFileSync(join(root,'knowledge.sqlite')).includes(Buffer.from('DO-NOT-PRINT-KEY'))).toBe(false);
  });
  it('외부 파일 요청은 암호 실패 후 유지하며 성공한 요청만 소비한다',async()=>{
    const {service,store,queue,output}=fixture(),d=await service.loadSampleWork();await service.exportWork(d.work.id,'synthetic-package-password');const request=queue.add(output)!;expect(queue.add(output)?.id).toBe(request.id);queue.add(join(store.root,'다른 파일.workpack'));
    expect((await service.bootstrap()).pendingPackages?.[0]).toEqual(request);expect(JSON.stringify((await service.bootstrap()).pendingPackages)).not.toContain(store.root);
    await expect(service.importWork('wrong-package-password',request.id)).rejects.toThrow();expect(queue.list()).toHaveLength(2);expect(store.listWorks()).toHaveLength(1);
    expect((await service.importWork('synthetic-package-password',request.id))?.documents).toHaveLength(1);expect(queue.list()).toHaveLength(1);expect(queue.list()[0].id).not.toBe(request.id);await service.dismissPackage(queue.list()[0].id);expect(queue.list()).toEqual([]);
  });
  it('업무 사본은 원본·비밀값·단계를 유지하고 업무와 청크 식별자는 충돌하지 않는다',async()=>{
    const {service,store}=fixture(),d=await service.loadSampleWork();await service.updateWork(d.work.id,{title:'정산업무',purpose:'정산',owner:'담당자',cycle:'월간',steps:[{title:'대조',description:'증빙 확인'}]});await service.saveCredential(d.work.id,{system:'업무 시스템',username:'계정',secret:'합성 금고 값',note:''});const before=store.getWork(d.work.id),copied=await service.duplicateWork(d.work.id);
    expect(copied.work.title).toBe('정산업무 · 사본');expect(copied.work.id).not.toBe(d.work.id);expect(copied.steps).toEqual(before.steps);expect(await service.revealCredential(copied.work.id,copied.credentials[0].id)).toBe('합성 금고 값');expect(store.getWork(d.work.id)).toEqual(before);const sourceIds=new Set(store.chunks(d.work.id).map(c=>c.id));expect(store.chunks(copied.work.id).every(c=>!sourceIds.has(c.id))).toBe(true);
  });
  it('실제 문서 구조·이미지를 저장하고 가림 후 구조조회에서 비밀을 제외하며 삭제 시 자산도 회수한다',async()=>{
    const {service,store,root,files}=fixture(),fixtureDoc=embeddedImageDocx(),file=join(root,'그림.docx');writeFileSync(file,fixtureDoc.bytes);files.push(file);const d=await service.createWork({title:'그림 업무',purpose:'',owner:'',cycle:''}),added=await service.addDocuments(d.work.id),doc=added.documents[0];expect(doc.irAssetId).toBe('ir-'+doc.id);expect(doc.images).toHaveLength(1);expect(doc.parseInfo?.sourceSha256).toMatch(/^[a-f0-9]{64}$/u);
    await service.reviewDocument(d.work.id,doc.id,['검토자']);const structure=await service.getDocumentStructure(d.work.id,doc.id);expect(structure.legacy).toBe(false);expect(structure.blocks.length).toBeGreaterThan(0);expect(JSON.stringify(structure)).not.toContain('검토자');const image=await service.getDocumentImage(d.work.id,doc.id,doc.images![0].id);expect(image.dataUrl).toMatch(/^data:image\/png;base64,/u);await expect(service.getDocumentImage(d.work.id,doc.id,randomUUID())).rejects.toThrow('찾을 수 없습니다');
    await service.deleteDocument(d.work.id,doc.id);expect(store.db.prepare('SELECT count(*) AS n FROM assets WHERE work_id=?').get(d.work.id)).toMatchObject({n:0});
  });
  it('원본 교체 시 이전 구조와 이미지가 남지 않는다',async()=>{
    const {service,store,root,files}=fixture(),fixtureDoc=embeddedImageDocx(),file=join(root,'그림.docx');writeFileSync(file,fixtureDoc.bytes);files.push(file);const d=await service.createWork({title:'교체',purpose:'',owner:'',cycle:''}),added=await service.addDocuments(d.work.id),doc=added.documents[0],oldImageId='image-'+doc.id+'-'+doc.images![0].id;const textFile=join(root,'교체.txt');writeFileSync(textFile,'새 원본');files.splice(0,files.length,textFile);const changed=await service.replaceDocument(d.work.id,doc.id);expect(changed.documents[0].images).toEqual([]);expect(()=>store.getAsset(d.work.id,oldImageId)).toThrow();expect((await service.getDocumentStructure(d.work.id,doc.id)).parseInfo?.format).toBe('txt');
  });
  it('최초 파싱 자산 저장이 실패하면 부분 구조·이미지는 롤백하고 원본만 보존한다',async()=>{
    const {service,store,root,files,queue,output}=fixture(),fixtureDoc=embeddedImageDocx(),file=join(root,'그림.docx');writeFileSync(file,fixtureDoc.bytes);files.push(file);const d=await service.createWork({title:'원자적 문서',purpose:'',owner:'',cycle:''});const put=store.putAsset.bind(store);const fault=vi.spyOn(store,'putAsset').mockImplementation((workId,id,name,bytes)=>{if(id.startsWith('image-'))throw new Error('합성 디스크 오류');put(workId,id,name,bytes);});
    const failed=await service.addDocuments(d.work.id);fault.mockRestore();expect(failed.documents[0]).toMatchObject({status:'failed',markdown:''});expect(failed.documents[0].irAssetId).toBeUndefined();expect(failed.documents[0].images).toBeUndefined();expect(store.db.prepare('SELECT count(*) AS n FROM assets WHERE work_id=?').get(d.work.id)).toMatchObject({n:1});
    await service.exportWork(d.work.id,'synthetic-atomic-password');queue.add(output);const imported=await service.importWork('synthetic-atomic-password');expect(imported?.documents[0].status).toBe('failed');
  });
});
