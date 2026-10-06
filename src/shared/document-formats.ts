// Kordoc의 실제 입력 파서 형식과 WorkPack의 안전한 텍스트 어댑터 형식입니다.
export const KORDOC_DOCUMENT_EXTENSIONS = ['hwp', 'hwpx', 'hml', 'xml', 'pdf', 'docx', 'xls', 'xlsx', 'pptx', 'png', 'jpg', 'jpeg', 'webp'] as const;
export const TEXT_DOCUMENT_EXTENSIONS = ['txt', 'md', 'markdown', 'html', 'htm'] as const;
export const DOCUMENT_EXTENSIONS = [...KORDOC_DOCUMENT_EXTENSIONS, ...TEXT_DOCUMENT_EXTENSIONS];
export const DOCUMENT_FORMAT_LABEL = 'HWP·HWPX·HML/XML·PDF·DOCX·XLS/XLSX·PPTX·PNG/JPG/WebP·TXT·Markdown·HTML';
export function isSupportedDocument(name: string): boolean {
  return DOCUMENT_EXTENSIONS.some(extension => name.toLowerCase().endsWith('.' + extension));
}
