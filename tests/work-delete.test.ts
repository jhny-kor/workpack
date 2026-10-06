import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,describe,expect,it} from 'vitest';
import {Service,type Host} from '../src/main/service';
import {Store,DEFAULT_SETTINGS} from '../src/main/storage/store';
const roots:string[]=[],stores:Store[]=[];
function fixture(overrides:Partial<Host>={}){
  const root=mkdtempSync(join(tmpdir(),'workpack-delete-'));roots.push(root);
  const store=new Store(root,{encrypt:s=>Buffer.from(s),decrypt:b=>Buffer.from(b).toString()});stores.push(store);
  const host:Host={platform:'test',chooseDocuments:async()=>[],saveFile:async()=>null,choosePackage:async()=>null,openPlaintext:async()=>{},...overrides};
  return {root,store,service:new Service(store,host)};
}
afterEach(()=>{for(const store of stores.splice(0))store.close();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
describe('등록 업무 삭제',()=>{
  it('업무 원본·금고·세 종류 검색 색인을 함께 삭제하고 다른 업무·개인 설정·외부 파일은 보존한다',async()=>{
    const {root,store,service}=fixture();const target=await service.loadSampleWork(),other=await service.loadSampleWork();
    store.putSecret(target.work.id,randomUUID(),'synthetic-deleted-secret');store.putSecret(other.work.id,'other-secret','synthetic-preserved-secret');
    store.saveSettings({...DEFAULT_SETTINGS,apiKey:'synthetic-personal-key'});
    for(const detail of [target,other])store.replaceChunks(detail.work.id,'synthetic-source',[{id:randomUUID(),documentId:'synthetic-source',text:'syntheticsearchtoken',location:'합성 검사'}]);
    const external=join(root,'external.workpack');writeFileSync(external,'synthetic-external-export');
    const removedRowIds=store.db.prepare('SELECT rowid FROM chunks WHERE work_id=?').all(target.work.id) as {rowid:number}[];
    await service.deleteWork(target.work.id,target.work.title);
    expect(store.listWorks().map(w=>w.id)).toEqual([other.work.id]);expect(()=>store.getWork(target.work.id)).toThrow('업무를 찾을 수 없습니다');
    for(const table of ['assets','secrets','chunks','chunk_search'])expect(store.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE work_id=?`).get(target.work.id)).toEqual({n:0});
    for(const table of ['chunk_terms','chunk_substrings']){
      const matches=store.db.prepare(`SELECT rowid FROM ${table} WHERE ${table} MATCH ?`).all('syntheticsearchtoken') as {rowid:number}[];
      for(const row of removedRowIds)expect(matches.map(m=>m.rowid)).not.toContain(row.rowid);
      expect(matches.length).toBeGreaterThan(0);
    }
    expect(store.chunks(other.work.id).length).toBeGreaterThan(0);expect(store.listAssets(other.work.id).length).toBeGreaterThan(0);
    expect(store.reveal(other.work.id,'other-secret')).toBe('synthetic-preserved-secret');expect(store.apiKey()).toBe('synthetic-personal-key');
    expect(readFileSync(external,'utf8')).toBe('synthetic-external-export');expect(store.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
  it('업무 ID와 정확한 업무 이름 확인이 없으면 삭제하지 않는다',async()=>{
    const {store,service}=fixture();const target=await service.loadSampleWork();
    await expect(service.deleteWork('../invalid',target.work.title)).rejects.toThrow('식별자');
    await expect(service.deleteWork(target.work.id,target.work.title+' ')).rejects.toThrow('업무 이름');
    await expect(service.deleteWork(randomUUID(),target.work.title)).rejects.toThrow('업무를 찾을 수 없습니다');
    expect(store.listWorks()).toHaveLength(1);
  });
  it('삭제 도중 DB 오류가 나면 원본·금고·색인·업무를 모두 되돌린다',async()=>{
    const {store,service}=fixture();const target=await service.loadSampleWork();store.putSecret(target.work.id,'test-secret','synthetic-secret');
    store.db.exec("CREATE TRIGGER fail_work_delete BEFORE DELETE ON works BEGIN SELECT RAISE(ABORT,'synthetic-delete-failure'); END;");
    await expect(service.deleteWork(target.work.id,target.work.title)).rejects.toThrow('synthetic-delete-failure');
    expect(store.getWork(target.work.id)).toEqual(target);expect(store.listAssets(target.work.id).length).toBeGreaterThan(0);
    expect(store.reveal(target.work.id,'test-secret')).toBe('synthetic-secret');expect(store.chunks(target.work.id).length).toBeGreaterThan(0);
    expect(store.db.prepare("SELECT rowid FROM chunk_terms WHERE chunk_terms MATCH '정산'").all().length).toBeGreaterThan(0);
  });
  it('전역 내보내기 완료 전이나 취소를 처리하는 동안은 삭제할 수 없다',async()=>{
    let resolveSave!:(value:null)=>void;const {store,service}=fixture({saveFile:()=>new Promise(resolve=>{resolveSave=resolve;})});const target=await service.loadSampleWork();
    const exporting=service.exportWork(target.work.id,'synthetic-password');
    await expect(service.deleteWork(target.work.id,target.work.title)).rejects.toThrow('처리 중');
    await service.cancelOperation();await expect(service.deleteWork(target.work.id,target.work.title)).rejects.toThrow('처리 중');
    resolveSave(null);await exporting;await service.deleteWork(target.work.id,target.work.title);expect(store.listWorks()).toEqual([]);
  });
  it('업무 작업과 대기 재색인을 삭제 전에 거부한다',async()=>{
    const {store,service}=fixture(),target=await service.loadSampleWork();
    const state=service as unknown as {operations:Map<string,{state:{status:string};controller:AbortController}>;queuedIndexes:Set<string>};
    state.operations.set(target.work.id,{state:{status:'running'},controller:new AbortController()});
    await expect(service.deleteWork(target.work.id,target.work.title)).rejects.toThrow('처리 중');
    state.operations.get(target.work.id)!.state.status='done';state.queuedIndexes.add(target.work.id);
    await expect(service.deleteWork(target.work.id,target.work.title)).rejects.toThrow('처리 중');expect(store.listWorks()).toHaveLength(1);
    state.queuedIndexes.delete(target.work.id);await service.deleteWork(target.work.id,target.work.title);
    expect(state.operations.has(target.work.id)).toBe(false);
  });
});
