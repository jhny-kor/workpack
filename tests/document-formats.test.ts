import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {build} from 'esbuild';
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {DOCUMENT_EXTENSIONS,isSupportedDocument} from '../src/shared/document-formats';
import {configureDocumentModelRoot,configureDocumentWorker} from '../src/main/documents/parser';
import {Service,type Host} from '../src/main/service';
import {Store} from '../src/main/storage/store';
import {openWorkpack} from '../src/main/workpack/container';
import {textPptx} from './fixtures/documents';

vi.mock('node:fs/promises',async importOriginal=>{
  const actual=await importOriginal<typeof import('node:fs/promises')>();
  return {...actual,readFile:vi.fn(actual.readFile)};
});

let runtime:string;
beforeAll(async()=>{
  runtime=await mkdtemp(resolve('.document-tests-'));
  const worker=join(runtime,'document-worker.cjs');
  await build({entryPoints:['src/main/documents/worker.ts'],outfile:worker,bundle:true,format:'cjs',platform:'node',target:'node22',external:['kordoc'],define:{'import.meta.url':'__workpackModuleUrl'},banner:{js:'const __workpackModuleUrl = require("node:url").pathToFileURL(__filename).href;'}});
  configureDocumentWorker(worker);configureDocumentModelRoot(join(runtime,'no-models'));
});
afterAll(async()=>{await rm(runtime,{recursive:true,force:true});});

describe('지원 문서 형식의 실제 등록·암호화 이관',()=>{
  it('18개 확장자의 대소문자와 새 형식을 허용하며 미지원 실행·구형 파일은 거부한다',()=>{
    expect(new Set(DOCUMENT_EXTENSIONS).size).toBe(18);
    for(const extension of DOCUMENT_EXTENSIONS){expect(isSupportedDocument('업무.'+extension)).toBe(true);expect(isSupportedDocument('업무.'+extension.toUpperCase())).toBe(true);}
    for(const extension of ['doc','ppt','gif','exe'])expect(isSupportedDocument('업무.'+extension)).toBe(false);
    expect(isSupportedDocument('업무.html.exe')).toBe(false);
  });

  it('폴더의 HTML·HTM·Markdown·PPTX를 실제 워커로 등록하고 새 파일명·추출 메타데이터·원본을 이관한다',async()=>{
    const root=await mkdtemp(join(runtime,'transfer-')),folder=join(root,'documents'),nested=join(folder,'하위');
    await mkdir(nested,{recursive:true});
    const originals=new Map<string,Buffer>([
      ['절차.HTML',Buffer.from('<html><head><script>throw new Error("실행 금지")</script></head><body><h1>정산 절차</h1><p>후임 검토</p></body></html>')],
      ['예외.HTM',Buffer.from('<html><body><p>금액 차이는 담당자에게 확인합니다.</p></body></html>')],
      ['담당자.MARKDOWN',Buffer.from('# 담당자 확인\n\n후임 담당자가 검토합니다.')],
      ['교육.PPTX',Buffer.from(textPptx())],
    ]);
    for(const [name,bytes] of originals)await writeFile(join(name.endsWith('PPTX')?nested:folder,name),bytes);
    const unsupported=join(folder,'읽지않음.exe');await writeFile(unsupported,Buffer.from('실행하거나 읽으면 안 됩니다.'));
    const store=new Store(join(root,'source'),{encrypt:s=>Buffer.from(s),decrypt:b=>Buffer.from(b).toString()}),destination=new Store(join(root,'destination'),{encrypt:s=>Buffer.from(s),decrypt:b=>Buffer.from(b).toString()});
    const file=join(root,'업무.workpack'),opened=vi.fn(async(_name:string,_bytes:Uint8Array)=>{});
    const host:Host={platform:'test',chooseDocuments:async()=>[],chooseFolder:async()=>folder,saveFile:async()=>file,choosePackage:async()=>file,openPlaintext:opened};
    const service=new Service(store,host),receiver=new Service(destination,host),password='synthetic-format-password';
    try{
      const work=await service.createWork({title:'새 문서 형식 이관',purpose:'원본과 추출 내용을 함께 보관',owner:'합성 담당자',cycle:'필요 시'});
      vi.mocked(readFile).mockClear();
      const detail=await service.addDocumentFolder(work.work.id);
      expect(vi.mocked(readFile).mock.calls.some(([path])=>String(path)===unsupported)).toBe(false);
      expect(detail.documents.map(doc=>doc.name).sort()).toEqual([...originals.keys()].sort());
      for(const doc of detail.documents){
        const bytes=originals.get(doc.name)!;
        expect(doc.status,doc.name).toBe('review-needed');expect(doc.secretReviewRequired).toBe(true);
        expect(doc.parseInfo?.sourceSha256).toBe(createHash('sha256').update(bytes).digest('hex'));
        expect(doc.parseInfo?.parser).toBe(doc.name.endsWith('PPTX')?'kordoc':doc.name.endsWith('MARKDOWN')?'workpack-text':'workpack-html');
        expect(store.getAsset(work.work.id,doc.id).bytes).toEqual(bytes);
        expect(doc.irAssetId).toBe('ir-'+doc.id);expect(store.getAsset(work.work.id,doc.irAssetId!).bytes.length).toBeGreaterThan(0);
      }
      expect(detail.documents.find(doc=>doc.name.endsWith('HTML'))?.markdown).not.toContain('실행 금지');
      expect(detail.documents.find(doc=>doc.name.endsWith('PPTX'))?.markdown).toContain('두 번째 슬라이드');
      await service.exportWork(work.work.id,password);
      const encrypted=await readFile(file);expect(encrypted.includes(Buffer.from('후임 검토'))).toBe(false);
      const archive=await openWorkpack(file,password);
      try{
        const manifest=JSON.parse(archive.read(archive.entries.find(entry=>entry.name==='manifest.json')!).toString());
        expect(manifest.minReaderVersion).toBe('0.4.0');
        for(const doc of detail.documents){const entry=archive.entries.find(item=>item.name===`sources/${doc.id}/${doc.name}`)!;expect(entry.sha256).toBe(doc.parseInfo!.sourceSha256);expect(archive.read(entry)).toEqual(originals.get(doc.name));}
      }finally{await archive.dispose();}
      const imported=await receiver.importWork(password);
      expect(imported).not.toBeNull();expect(imported!.work.id).not.toBe(work.work.id);
      expect(imported!.documents).toEqual(detail.documents.map(doc=>({...doc,originId:doc.originId??doc.id})));
      for(const doc of imported!.documents){
        expect(destination.getAsset(imported!.work.id,doc.id).bytes).toEqual(originals.get(doc.name));
        expect(destination.getAsset(imported!.work.id,doc.irAssetId!).bytes).toEqual(store.getAsset(work.work.id,doc.irAssetId!).bytes);
        await receiver.openDocument(imported!.work.id,doc.id);
        expect(opened).toHaveBeenLastCalledWith(doc.name,originals.get(doc.name));
      }
      expect(store.listWorks()).toHaveLength(1);expect(destination.listWorks()).toHaveLength(1);
    }finally{store.close();destination.close();}
  });
});
