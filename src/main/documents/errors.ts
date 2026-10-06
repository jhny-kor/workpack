import type {DocumentErrorCode} from '../../shared/contracts';
import {DOCUMENT_FORMAT_LABEL} from '../../shared/document-formats';

const messages:Record<DocumentErrorCode,string>={
  'password-required':'문서 열기 암호가 필요하거나 입력한 암호가 올바르지 않습니다. 암호를 확인한 뒤 다시 시도해 주세요.',
  drm:'DRM으로 보호된 문서입니다. 권한이 있는 원본 프로그램에서 사용 가능한 사본을 준비해 주세요. WorkPack은 DRM을 해제하지 않습니다.',
  unsupported:`지원하지 않는 문서 형식입니다. ${DOCUMENT_FORMAT_LABEL}를 사용해 주세요.`,
  corrupt:'문서가 손상되었거나 안전하게 해석할 수 없는 구조입니다. 원본 프로그램에서 다시 저장한 사본을 확인해 주세요.',
  'ocr-unavailable':'동봉된 한국어 OCR 모델 또는 실행 구성요소가 없어 스캔 문서를 읽을 수 없습니다. 모델을 포함한 설치 파일이 필요합니다.',
  'ocr-failed':'OCR 실행에 실패했습니다. 원본 이미지 상태와 로컬 모델을 확인한 뒤 다시 시도해 주세요.',
  empty:'빈 문서이거나 문서에서 검색할 글과 이미지를 찾지 못했습니다.',
  cancelled:'작업을 취소했습니다.',
  unknown:'문서 처리에 실패했습니다. 원본 형식과 설치 구성요소를 확인한 뒤 다시 시도해 주세요.',
};
export class DocumentParseError extends Error {
  constructor(public readonly code:DocumentErrorCode,public readonly parserCode?:string){super(['ZIP_BOMB','DECOMPRESSION_BOMB'].includes(parserCode??'')?'Kordoc의 압축 해제 안전장치가 문서 처리를 중단했습니다. 앱의 업무 용량 제한은 아니며, 원본 프로그램에서 문서를 나누거나 다시 저장해 주세요.':parserCode==='OUTPUT_TOO_LARGE'?'문서 추출 결과가 현재 실행 환경의 메모리·문자열 처리 범위를 넘었습니다. 원본을 나누어 처리하거나 사용 가능한 메모리를 확인해 주세요.':messages[code]);this.name='DocumentParseError';}
}

/** 원문 경로·암호·문서 일부가 오류 메시지로 노출되지 않도록 분류된 문구만 전달합니다. */
export function classifyDocumentError(error:unknown,ocrReady=false):DocumentErrorCode {
  if(error instanceof DocumentParseError)return error.code;
  const value=error&&typeof error==='object'?error as {code?:unknown;name?:unknown;message?:unknown;error?:unknown}:{};
  const code=typeof value.code==='string'?value.code:'';
  if(Object.hasOwn(messages,code))return code as DocumentErrorCode;
  if(code==='ENCRYPTED')return 'password-required';
  if(code==='DRM_PROTECTED')return 'drm';
  if(code==='UNSUPPORTED_FORMAT')return 'unsupported';
  if(code==='EMPTY_INPUT')return 'empty';
  if(['CORRUPTED','NO_SECTIONS','ZIP_BOMB','DECOMPRESSION_BOMB'].includes(code))return 'corrupt';
  if(code==='IMAGE_BASED_PDF')return ocrReady?'ocr-failed':'ocr-unavailable';
  if(code==='MISSING_DEPENDENCY')return 'ocr-unavailable';
  if(value.name==='AbortError')return 'cancelled';
  const message=String(value.message??value.error??'');
  if(/DRM|문서 보안/iu.test(message))return 'drm';
  if(/password|encrypted|비밀번호|암호/iu.test(message))return 'password-required';
  if(/OCR|ONNX|onnxruntime/iu.test(message))return ocrReady?'ocr-failed':'ocr-unavailable';
  if(value.name==='TypeError'&&/UTF-8|encoded data/iu.test(message)||/corrupt|invalid.*(?:pdf|zip)|손상|압축.*(?:실패|폭탄)/iu.test(message))return 'corrupt';
  return 'unknown';
}
