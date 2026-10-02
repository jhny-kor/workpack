import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import type {RuntimeCheck} from '../../shared/contracts';
import {readModelManifest} from '../embedding/bundle';
import {generateHwpx,parseDocument} from '../documents/parser';
import type {Store} from '../storage/store';

export async function inspectRuntime(store:Store,models:string,workerRoot:string):Promise<RuntimeCheck[]> {
  const checks:RuntimeCheck[]=[],require=createRequire(import.meta.url);
  try{if(!existsSync(path.join(workerRoot,'document-worker.cjs')))throw new Error();require.resolve('kordoc');const output=await generateHwpx('# 구성 확인\n합성 설치 검사입니다.');const parsed=await parseDocument(output,'구성확인.hwpx');if(!parsed.markdown.includes('구성 확인'))throw new Error();checks.push({name:'문서 변환',ready:true,detail:'동봉 Kordoc 워커의 문서 생성·읽기 확인'});}
  catch{checks.push({name:'문서 변환',ready:false,detail:'동봉 문서 변환 구성요소를 실행하지 못했습니다. 전체 설치 파일로 복구하세요.'});}
  try{store.db.prepare('SELECT count(*) FROM chunk_search').get();if(!existsSync(path.join(workerRoot,'retrieval-worker.cjs')))throw new Error();checks.push({name:'검색 데이터 저장소',ready:true,detail:'SQLite 스키마·FTS5·검색 워커 확인'});}
  catch{checks.push({name:'검색 데이터 저장소',ready:false,detail:'검색 저장소 또는 검색 워커 준비를 확인하지 못했습니다.'});}
  try{const manifest=readModelManifest(models,true);require.resolve('onnxruntime-node');if(!existsSync(path.join(workerRoot,'embedding-worker.cjs')))throw new Error();checks.push({name:'로컬 의미검색',ready:true,detail:'동봉 모델 전체 해시·검색 워커 확인. 검색 모델 검사에서 실제 추론을 확인할 수 있습니다.'});const expected=['det.onnx','rec_korean.onnx','rec_korean.yml'];if(expected.some(file=>!manifest.files.some(item=>item.path==='kordoc/ppocr/'+file)))throw new Error();checks.push({name:'글자 인식',ready:true,detail:'동봉 한국어 OCR 파일 해시 확인. 실제 문서의 인식 품질은 원문으로 검토하세요.'});}
  catch{if(!checks.some(item=>item.name==='로컬 의미검색'))checks.push({name:'로컬 의미검색',ready:false,detail:'동봉 검색 모델 또는 실행 환경의 무결성 확인에 실패했습니다. 외부 다운로드 대신 전체 설치 파일로 복구하세요.'});checks.push({name:'글자 인식',ready:false,detail:'동봉 OCR 무결성을 확인하지 못했습니다. 전체 설치 파일로 복구하세요.'});}
  return checks;
}
