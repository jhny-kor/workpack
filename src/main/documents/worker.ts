import { parentPort, workerData } from 'node:worker_threads';
import { createHash,randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { blocksToChunks, markdownToHwpx, parse,VERSION } from 'kordoc';
import type {ParseSuccess} from 'kordoc';
import type { Chunk,DocumentImage,DocumentParseInfo } from '../../shared/contracts';
import {DocumentParseError,classifyDocumentError} from './errors';
import {isSupportedDocument} from '../../shared/document-formats';
import {extractHtml} from './html';
import {APP_VERSION} from '../../shared/app-info';

// Kordoc의 모델 유무에 따른 자동 다운로드를 별도 작업 프로세스에서 항상 차단한다.
process.env.KORDOC_OFFLINE = '1';
process.env.KORDOC_MODEL_CACHE = join(workerData.modelRoot, 'kordoc');
const ocrHashes: Record<string, string> = {
  'det.onnx': 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d',
  'rec_korean.onnx': '92f0b7785e64fc9090106a241cf4c1eb97472824558272751b88a2a4476d3a08',
  'rec_korean.yml': 'f757fa1c40e99edcf27e9cce879b93eb2a51fa46f5ef39095689b8c37dd75998',
};
async function hasVerifiedOcr(): Promise<boolean> {
  try {
    for (const [file, hash] of Object.entries(ocrHashes)) {
      const bytes = await readFile(join(workerData.modelRoot, 'kordoc', 'ppocr', file));
      if (createHash('sha256').update(bytes).digest('hex') !== hash) return false;
    }
    return true;
  } catch { return false; }
}

function splitText(text: string, location: string, offset: number,provenance?:Omit<NonNullable<Chunk['provenance']>,'charRange'>): Chunk[] {
  const result: Chunk[] = [];
  // 한국어 토큰은 글자보다 많을 수 있어 E5 최대 입력 길이보다 보수적으로 나눈다.
  const maxChars = 700, overlap = 80;
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + maxChars, text.length);
    if (end < text.length) {
      const boundary = text.lastIndexOf('\n', end);
      if (boundary > start + maxChars / 2) end = boundary;
    }
    const raw=text.slice(start,end),part = raw.trim();
    if (part) {const charStart=start+raw.indexOf(part);result.push({ id: `chunk-${offset + result.length}`, documentId: '', text: part, location,...(provenance?{provenance:{...provenance,charRange:[charStart,charStart+part.length] as [number,number]}}:{}) });}
    if (end >= text.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return result;
}

type ParsedImage=DocumentImage&{data:Uint8Array};
function preserveStructure(result:ParseSuccess):{ir:Record<string,unknown>;images:ParsedImage[]} {
  const images:ParsedImage[]=[],byHash=new Map<string,ParsedImage>();
  const addImage=(data:Uint8Array,mimeType:string,sourceName?:string):string=>{
    const sha256=createHash('sha256').update(data).digest('hex'),key=mimeType+':'+sha256,found=byHash.get(key);if(found)return found.id;
    const id=randomUUID(),extension=({'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/bmp':'bmp','image/webp':'webp','image/tiff':'tiff','image/svg+xml':'svg','image/wmf':'wmf','image/emf':'emf'} as Record<string,string>)[mimeType]??'bin';
    const image:ParsedImage={id,name:`image-${id}.${extension}`,mimeType,bytes:data.byteLength,sha256,...(sourceName?{sourceName}:{}),data};images.push(image);byHash.set(key,image);return id;
  };
  const imageReferences=(result.images??[]).map(image=>({imageId:addImage(image.data,image.mimeType,image.source??image.filename),filename:image.filename,mimeType:image.mimeType,...(image.source?{source:image.source}:{})}));
  // 모든 IR 필드는 유지하되 바이너리만 암호화 자산 참조로 분리합니다. 중첩 표·캡션·이미지도 동일합니다.
  const convert=(value:unknown):unknown=>{
    if(Array.isArray(value))return value.map(convert);
    if(value&&typeof value==='object'){
      const record=value as Record<string,unknown>;
      if(record.data instanceof Uint8Array&&typeof record.mimeType==='string'){
        const {data,...rest}=record;return {...Object.fromEntries(Object.entries(rest).map(([key,child])=>[key,convert(child)])),imageId:addImage(data as Uint8Array,record.mimeType,typeof record.filename==='string'?record.filename:undefined)};
      }
      return Object.fromEntries(Object.entries(record).map(([key,child])=>[key,convert(child)]));
    }
    return value;
  };
  const {markdown:_markdown,images:_images,...structure}=result;
  return {ir:{schemaVersion:1,...convert(structure) as Record<string,unknown>,images:imageReferences},images};
}

const warningMessages:Record<string,string>={SKIPPED_IMAGE:'일부 이미지를 추출하지 못했습니다. 원본을 확인해 주세요.',SKIPPED_OLE:'포함된 개체 중 지원하지 않는 항목이 있습니다.',TRUNCATED_TABLE:'일부 표가 완전히 추출되지 않았습니다.',OCR_FALLBACK:'스캔 영역에 OCR 대체 처리를 사용했습니다.',UNSUPPORTED_ELEMENT:'지원하지 않는 문서 요소가 있습니다.',BROKEN_ZIP_RECOVERY:'손상된 압축 구조에서 복구한 내용입니다.',HIDDEN_TEXT_FILTERED:'숨김 글 일부가 추출에서 제외되었습니다.',MALFORMED_XML:'문서 XML 구조 경고가 있습니다.',PARTIAL_PARSE:'일부 내용만 추출되었습니다. 원본과 대조해 주세요.',LENIENT_CFB_RECOVERY:'손상된 복합 문서에서 복구한 내용입니다.',NEEDS_OCR:'글을 읽지 못한 영역은 OCR 확인이 필요합니다.',OCR_FAILED:'일부 영역의 OCR이 실패했습니다.',OCR_APPLIED:'로컬 OCR로 인식한 내용을 포함합니다.',OCR_LOW_CONF:'OCR 신뢰도가 낮은 영역이 있습니다.',COM_EMPTY:'원본 프로그램에서 추출한 글이 없습니다.',DRM_COM_FALLBACK:'원본 프로그램의 권한으로 추출한 내용입니다.',PAGE_BOUNDARY_APPROXIMATE:'실제 쪽 번호가 아닌 섹션 경계입니다.'};

let ocrReady=false;
async function run() {
  if (workerData.task === 'generate') return new Uint8Array(await markdownToHwpx(workerData.markdown,workerData.options));
  const bytes = Buffer.from(workerData.bytes as Uint8Array);
  const extension = extname(workerData.name as string).toLowerCase();
  const sourceSha256=createHash('sha256').update(bytes).digest('hex'),parsedAt=new Date().toISOString();
  if (['.txt', '.md', '.markdown', '.html', '.htm'].includes(extension)) {
    const html=['.html','.htm'].includes(extension)?extractHtml(bytes):undefined;
    const markdown = html?.text??new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
    if (!markdown.trim()) throw new DocumentParseError('empty');
    const parseInfo:DocumentParseInfo={parser:html?'workpack-html':'workpack-text',version:APP_VERSION,format:extension.slice(1),sourceSha256,parsedAt,blockCount:1,options:{encoding:html?.encoding??'utf-8'},warnings:html?.warnings??[]};
    return { markdown, chunks: splitText(markdown, '본문', 0,{blockRange:[0,0],breadcrumb:[]}), warnings:parseInfo.warnings.map(w=>w.message),parseInfo,ir:{schemaVersion:1,blocks:[{type:'paragraph',text:markdown}]},images:[] };
  }
  if (!isSupportedDocument(workerData.name as string)) {
    throw new DocumentParseError('unsupported');
  }
  ocrReady = await hasVerifiedOcr();
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(extension) && !ocrReady) throw new DocumentParseError('ocr-unavailable');
  // undefined: 검증된 로컬 OCR 캐시만 자동 사용. false: 캐시 탐색도 하지 않음.
  const result = await parse(bytes, { ocr: ocrReady ? undefined : false, formulaOcr: false, plain: true, images: true,layoutTables:'keep',keepTrailingEmptyCols:true,keepEmptyParagraphs:true,...(workerData.password?{password:workerData.password as string}:{}) });
  // 암호는 호출 스택에서만 사용하며 결과 메타데이터·오류·자산에는 저장하지 않습니다.
  delete workerData.password;
  if (!result.success) throw new DocumentParseError(classifyDocumentError(result,ocrReady),result.code);
  const preserved=preserveStructure(result);
  const safeWarnings:DocumentParseInfo['warnings']=(result.warnings??[]).map(warning=>({code:warning.code,message:warningMessages[warning.code]??'문서 추출 경고가 있습니다. 원본과 대조해 주세요.',...(warning.page?{page:warning.page}:{})}));
  if (!result.markdown.trim()) {
    if(result.warnings?.some(w=>w.code==='OCR_FAILED'))throw new DocumentParseError('ocr-failed');
    if(result.warnings?.some(w=>w.code==='NEEDS_OCR')&&!ocrReady)throw new DocumentParseError('ocr-unavailable');
    if(!preserved.images.length)throw new DocumentParseError('empty');
    safeWarnings.push({code:'EMPTY_TEXT',message:'추출된 글이 없어 이미지 원본을 보존했습니다. 담당자가 내용을 확인해야 합니다.'});
  }
  const warnings=safeWarnings.map(warning=>`${warning.code}: ${warning.message}`);
  if (result.metadata?.pageMode === 'section') warnings.push('페이지 조판 정보가 없어 출처를 실제 쪽 번호 대신 섹션 번호로 표시합니다.');
  const chunks: Chunk[] = [];
  // block 단위로 나누어 페이지 경계를 넘은 병합 청크에 잘못된 쪽 번호를 붙이지 않는다.
  for (const source of blocksToChunks(result.blocks, { granularity: 'block' })) {
    let location = `본문 블록 ${source.blockRange[0] + 1}`;
    if (source.page) {
      if (extension === '.xlsx' || extension === '.xls') location = `시트 ${source.page}`;
      else if(extension === '.pptx') location = `슬라이드 ${source.page}`;
      else if (result.metadata?.pageMode === 'layout' || extension === '.pdf') location = `${source.page}쪽`;
      else if (result.metadata?.pageMode === 'section') location = `섹션 ${source.page} (쪽 번호 아님)`;
    }
    if (source.breadcrumb.length) location += ` · ${source.breadcrumb.join(' > ')}`;
    for(const chunk of splitText(source.text, location, chunks.length,{blockRange:source.blockRange,breadcrumb:source.breadcrumb,...(source.page?{page:source.page}:{}),...(result.metadata?.pageMode?{pageMode:result.metadata.pageMode}:{})}))chunks.push(chunk);
  }
  if (!chunks.length) for(const chunk of splitText(result.markdown, '본문 (위치 정보 없음)', 0,result.blocks.length?{blockRange:[0,result.blocks.length-1],breadcrumb:[]}:undefined))chunks.push(chunk);
  const parseInfo:DocumentParseInfo={parser:'kordoc',version:VERSION,format:result.fileType,sourceSha256,parsedAt,blockCount:result.blocks.length,...(result.metadata?.pageMode?{pageMode:result.metadata.pageMode}:{}),options:{ocr:ocrReady,formulaOcr:false,plain:true,images:true,layoutTables:'keep',keepTrailingEmptyCols:true,keepEmptyParagraphs:true},warnings:safeWarnings};
  return { markdown: result.markdown, chunks, pages: result.metadata?.pageMode === 'layout' || extension === '.pdf' ? result.pageCount : undefined, warnings,parseInfo,...preserved };
}
void run().then((result) => parentPort?.postMessage({ result })).catch((error: unknown) => parentPort?.postMessage({ error:{code:classifyDocumentError(error,ocrReady),...(error instanceof DocumentParseError&&error.parserCode?{parserCode:error.parserCode}:{})} }));
