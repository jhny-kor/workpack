import type { Chunk, Citation, Document } from '../../shared/contracts';

function terms(text: string): string[] {
  return [...new Set(text.normalize('NFKC').toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
}

export function validateVector(vector: number[], dimensions?: number): void {
  if (!Array.isArray(vector) || !vector.length || vector.some((value) => !Number.isFinite(value))) throw new Error('검색 벡터에 유효하지 않은 값이 있습니다. 색인을 다시 생성해 주세요.');
  if (dimensions !== undefined && vector.length !== dimensions) throw new Error('문서와 질문의 검색 모델 차원이 다릅니다. 같은 모델로 색인을 다시 생성해 주세요.');
  if (!vector.some((value) => value !== 0)) throw new Error('검색 벡터의 크기가 0입니다.');
}

function cosine(left: number[], right: number[]): number {
  validateVector(right, left.length);
  let dot = 0, leftSquare = 0, rightSquare = 0;
  for (let i = 0; i < left.length; i++) { dot += left[i] * right[i]; leftSquare += left[i] ** 2; rightSquare += right[i] ** 2; }
  return dot / Math.sqrt(leftSquare * rightSquare);
}

export function searchChunks(chunks: Chunk[], documents: Document[], query: string, queryVector?: number[], limit = 8): Citation[] {
  if (!query.trim()) return [];
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('검색 결과 수는 양의 정수여야 합니다.');
  if (queryVector) validateVector(queryVector);
  const allowed = new Map(documents.filter((document) => !document.secretReviewRequired && document.status === 'ready').map((document) => [document.id, document]));
  const queryTerms = terms(query), normalizedQuery = query.normalize('NFKC').toLocaleLowerCase().trim();
  const ranked = chunks.filter((chunk) => allowed.has(chunk.documentId)).map((chunk) => {
    const text = `${allowed.get(chunk.documentId)?.name} ${chunk.text}`.normalize('NFKC').toLocaleLowerCase();
    const matched = queryTerms.filter((term) => text.includes(term)).length;
    const lexical = queryTerms.length ? matched / queryTerms.length : 0;
    const phrase = text.includes(normalizedQuery) ? 0.15 : 0;
    const semantic = queryVector && chunk.vector ? Math.max(0, cosine(queryVector, chunk.vector)) : 0;
    const score = queryVector && chunk.vector ? lexical * 0.4 + semantic * 0.6 + phrase : lexical + phrase;
    return { chunk, score, relevant: lexical > 0 || semantic > 0.65 };
  }).filter((entry) => entry.relevant).sort((a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id));
  return ranked.slice(0, limit).map(({ chunk, score }) => ({ id: chunk.id, documentId: chunk.documentId, name: allowed.get(chunk.documentId)!.name, location: chunk.location, text: chunk.text, score }));
}
