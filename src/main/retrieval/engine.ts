import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import type { Chunk, Citation, Document } from '../../shared/contracts';
import { vectorView, type StoredVector } from '../storage/vectors';
import { validateVector } from './search';

export type SourceMetadata = Pick<Document, 'id' | 'name' | 'status' | 'secretReviewRequired'>;
export interface RetrievalRequest {
  databasePath: string; workId: string; documents: SourceMetadata[]; additionalChunks: Chunk[];
  query: string; queryVector?: number[]; limit: number;
}
interface Row { id: string; document_id: string; text: string; location: string; vector: StoredVector }
interface Ranked { citation: Citation; score: number }
const normalize = (text: string) => text.normalize('NFKC').toLocaleLowerCase();
const synthetic = (id: string) => id.startsWith('confirmation-') || id.startsWith('scenario-');
const chunkKey = (documentId: string, location: string, text: string) => createHash('sha256').update(JSON.stringify([documentId, location, text])).digest('hex');
const better = (a: Ranked, b: Ranked) => a.score > b.score || a.score === b.score && a.citation.id.localeCompare(b.citation.id) < 0;

// 가장 낮은 점수가 루트인 최소 힙입니다. 후보 전체나 벡터 전체를 메모리에 모으지 않습니다.
class TopK {
  private heap: Ranked[] = [];
  private ids = new Set<string>();
  constructor(private limit: number) {}
  add(item: Ranked) {
    if (this.ids.has(item.citation.id)) return;
    if (this.heap.length === this.limit) {
      if (!better(item, this.heap[0])) return;
      this.ids.delete(this.heap[0].citation.id);this.heap[0] = item;this.ids.add(item.citation.id);
      let index = 0;
      while (true) {
        let child = index * 2 + 1;
        if (child >= this.heap.length) break;
        if (child + 1 < this.heap.length && better(this.heap[child], this.heap[child + 1])) child++;
        if (!better(this.heap[index], this.heap[child])) break;
        [this.heap[index], this.heap[child]] = [this.heap[child], this.heap[index]];index = child;
      }
    } else {
      this.heap.push(item);this.ids.add(item.citation.id);let index = this.heap.length - 1;
      while (index > 0) {
        const parent = (index - 1) >> 1;
        if (!better(this.heap[parent], this.heap[index])) break;
        [this.heap[parent], this.heap[index]] = [this.heap[index], this.heap[parent]];index = parent;
      }
    }
  }
  results() { return this.heap.sort((a, b) => b.score - a.score || a.citation.id.localeCompare(b.citation.id)).map(item => item.citation); }
}

function activeSources(db: DatabaseSync, workId: string): Set<string> {
  const active = new Set<string>();
  for (const row of db.prepare(`SELECT json_extract(d.value,'$.id') AS id FROM works w,json_each(w.payload,'$.documents') d
    WHERE w.id=? AND json_extract(d.value,'$.status')='ready' AND json_extract(d.value,'$.secretReviewRequired')=0`).iterate(workId)) active.add(row.id as string);
  for (const row of db.prepare(`SELECT json_extract(d.value,'$.id') AS id FROM works w,json_each(w.payload,'$.confirmations') d
    WHERE w.id=? AND json_extract(d.value,'$.status')='reviewed'`).iterate(workId)) active.add('confirmation-' + row.id);
  const scenarios = new Map<string, string[]>();
  for (const row of db.prepare(`SELECT json_extract(d.value,'$.id') AS id,json_extract(d.value,'$.sources') AS sources FROM works w,json_each(w.payload,'$.scenarios') d
    WHERE w.id=? AND json_extract(d.value,'$.status')='approved'`).iterate(workId)) {
    const sources = row.sources ? JSON.parse(row.sources as string) as Citation[] : [];
    scenarios.set('scenario-' + row.id, sources.map(source => source.documentId));
  }
  // 이전 자료에 재검토 플래그가 누락되었더라도 순환/철회된 근거는 검색에 넣지 않습니다.
  const visiting = new Set<string>(), failed = new Set<string>();
  const visit = (id: string): boolean => {
    if (active.has(id)) return true;
    if (visiting.has(id) || failed.has(id) || !scenarios.has(id)) return false;
    visiting.add(id);const valid = scenarios.get(id)!.every(visit);visiting.delete(id);
    if (valid) active.add(id);else failed.add(id);
    return valid;
  };
  for (const id of scenarios.keys()) visit(id);
  return active;
}

export function runStoredSearch(request: RetrievalRequest): { citations: Citation[]; stats: { lexicalCandidates: number; vectorsScored: number; retained: number } } {
  if (!Number.isSafeInteger(request.limit) || request.limit < 1) throw new Error('검색 결과 수는 양의 정수여야 합니다.');
  if (request.queryVector) validateVector(request.queryVector);
  const stats = { lexicalCandidates: 0, vectorsScored: 0, retained: 0 };
  if (!request.query.trim()) return { citations: [], stats };
  const db = new DatabaseSync(request.databasePath, { readOnly: true });
  try {
    db.exec('BEGIN');
    const active = activeSources(db, request.workId);
    const sources = new Map(request.documents.filter(d => active.has(d.id) && d.status === 'ready' && !d.secretReviewRequired).map(d => [d.id, d]));
    const fresh = new Map(request.additionalChunks.filter(c => sources.has(c.documentId) && synthetic(c.documentId)).map(c => [chunkKey(c.documentId, c.location, c.text), c]));
    const indexedFresh = new Set<string>();
    const query = normalize(request.query).trim(), terms = [...new Set(query.match(/[\p{L}\p{N}]+/gu) ?? [])];
    const shortTerms = terms.filter(term => [...term].length < 3), longTerms = terms.filter(term => [...term].length >= 3);
    const top = new TopK(request.limit), queryVector = request.queryVector;
    const queryNorm = queryVector ? Math.sqrt(queryVector.reduce((sum, value) => sum + value * value, 0)) : 0;
    db.function('workpack_allowed', { deterministic: true }, id => sources.has(String(id)) ? 1 : 0);
    db.function('workpack_short_match', { deterministic: true }, value => shortTerms.some(term => normalize(String(value)).includes(term)) ? 1 : 0);
    const score = (row: Row) => {
      const source = sources.get(row.document_id);if (!source) return;
      if (synthetic(row.document_id)) {
        const key = chunkKey(row.document_id, row.location, row.text);
        if (!fresh.has(key)) return;
        indexedFresh.add(key);
      }
      const normalized = normalize(source.name + ' ' + row.text);
      const lexical = terms.length ? terms.filter(term => normalized.includes(term)).length / terms.length : 0;
      const phrase = normalized.includes(query) ? 0.15 : 0;
      let semantic = 0;
      if (queryVector && row.vector !== null) {
        const vector = vectorView(row.vector);
        if (vector.length !== queryVector.length) throw new Error('문서와 질문의 검색 모델 차원이 다릅니다. 같은 모델로 색인을 다시 생성해 주세요.');
        let dot = 0, square = 0;
        for (let index = 0; index < vector.length; index++) {
          const value = vector.at(index);if (!Number.isFinite(value)) throw new Error('검색 벡터에 유효하지 않은 값이 있습니다. 색인을 다시 생성해 주세요.');
          dot += queryVector[index] * value;square += value * value;
        }
        if (!square) throw new Error('검색 벡터의 크기가 0입니다.');
        semantic = Math.max(0, dot / (queryNorm * Math.sqrt(square)));
      }
      if (lexical <= 0 && semantic <= 0.65) return;
      const value = queryVector && row.vector !== null ? lexical * 0.4 + semantic * 0.6 + phrase : lexical + phrase;
      top.add({ score: value, citation: { id: row.id, documentId: row.document_id, name: source.name, location: row.location, text: row.text, score: value } });
    };
    const columns = 'c.id,c.document_id,c.text,c.location,' + (queryVector ? 'c.vector' : 'NULL AS vector');
    const consume = (sql: string, ...parameters: (string | number)[]) => {
      for (const raw of db.prepare(sql).iterate(...parameters)) { stats.lexicalCandidates++;score(raw as unknown as Row); }
    };
    if (terms.length) {
      const match = terms.map(term => '"' + term.replaceAll('"', '""') + '"*').join(' OR ');
      consume(`SELECT ${columns} FROM chunk_terms JOIN chunks c ON c.rowid=chunk_terms.rowid
        WHERE chunk_terms MATCH ? AND c.work_id=? AND workpack_allowed(c.document_id)=1`, match, request.workId);
    }
    if (longTerms.length) {
      const match = longTerms.map(term => '"' + term.replaceAll('"', '""') + '"').join(' OR ');
      consume(`SELECT ${columns} FROM chunk_substrings JOIN chunks c ON c.rowid=chunk_substrings.rowid
        WHERE chunk_substrings MATCH ? AND c.work_id=? AND workpack_allowed(c.document_id)=1`, match, request.workId);
    }
    // FTS5 trigram은 1~2글자 부분 문자열을 색인하지 않습니다. 짧은 한국어 낱말은 업무 범위 내에서 스트리밍 검사합니다.
    if (shortTerms.length) consume(`SELECT ${columns} FROM chunks c WHERE c.work_id=? AND workpack_allowed(c.document_id)=1 AND workpack_short_match(c.text)=1`, request.workId);
    for (const source of sources.values()) {
      if (terms.some(term => normalize(source.name).includes(term))) consume(`SELECT ${columns} FROM chunks c WHERE c.work_id=? AND c.document_id=?`, request.workId, source.id);
    }
    if (queryVector) {
      for (const raw of db.prepare(`SELECT ${columns} FROM chunks c WHERE c.work_id=? AND c.vector IS NOT NULL AND workpack_allowed(c.document_id)=1`).iterate(request.workId)) {
        stats.vectorsScored++;score(raw as unknown as Row);
      }
    }
    for (const [key, chunk] of fresh) if (!indexedFresh.has(key)) score({ id: chunk.id, document_id: chunk.documentId, text: chunk.text, location: chunk.location, vector: null });
    const citations = top.results();stats.retained = citations.length;
    db.exec('COMMIT');return { citations, stats };
  } finally { db.close(); }
}
