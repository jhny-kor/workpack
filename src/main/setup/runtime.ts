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
  try{readModelManifest(models,true,'embedding');require.resolve('onnxruntime-node');if(!existsSync(path.join(workerRoot,'embedding-worker.cjs')))throw new Error('embedding-worker.cjs가 없습니다.');checks.push({name:'로컬 의미검색',ready:true,detail:'검색 실행 파일·라이선스 해시와 검색 워커 확인. 실제 추론은 검색 모델 검사에서 확인하세요.'});}
  catch(error){checks.push({name:'로컬 의미검색',ready:false,detail:`검색 모델 검사 실패: ${error instanceof Error?error.message:'알 수 없는 오류'}`});}
  try{readModelManifest(models,true,'ocr');require.resolve('onnxruntime-node');if(!existsSync(path.join(workerRoot,'document-worker.cjs')))throw new Error('document-worker.cjs가 없습니다.');checks.push({name:'글자 인식',ready:true,detail:'한국어 OCR 실행 파일·라이선스 해시 확인. 실제 인식 품질은 원문으로 검토하세요.'});}
  catch(error){checks.push({name:'글자 인식',ready:false,detail:`OCR 모델 검사 실패: ${error instanceof Error?error.message:'알 수 없는 오류'}`});}
  try{readModelManifest(models,true,'documentation');checks.push({name:'모델 설명서',ready:true,detail:'모델 카드·설명서 동봉 및 해시 확인'});}
  catch(error){checks.push({name:'모델 설명서',ready:false,detail:`설명서 확인 필요: ${error instanceof Error?error.message:'알 수 없는 오류'} · 설명서 누락만으로 의미검색·OCR을 차단하지 않습니다.`});}
  return checks;
}
