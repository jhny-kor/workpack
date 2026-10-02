// 부동소수점 값을 반올림하지 않는 리틀엔디언 Float64 형식입니다.
const MAGIC = Buffer.from('WPVEC001');
export type StoredVector = Uint8Array | string | null;
export interface VectorView { readonly length: number; at(index: number): number }

export function encodeVector(vector?: number[]): Buffer | null {
  if (vector === undefined) return null;
  if (!Array.isArray(vector) || !vector.length || vector.some(value => !Number.isFinite(value)) || !vector.some(value => value !== 0)) throw new Error('검색 벡터 형식이 올바르지 않습니다.');
  const bytes = Buffer.allocUnsafe(MAGIC.length + vector.length * 8);
  MAGIC.copy(bytes);
  vector.forEach((value, index) => bytes.writeDoubleLE(value, MAGIC.length + index * 8));
  return bytes;
}

export function vectorView(value: Exclude<StoredVector, null>): VectorView {
  // 이전 버전의 자료와 패키지 입력은 계속 읽을 수 있습니다.
  if (typeof value === 'string') {
    const vector: unknown = JSON.parse(value);
    if (!Array.isArray(vector) || !vector.length || vector.some(item => typeof item !== 'number' || !Number.isFinite(item))) throw new Error('이전 검색 벡터 형식이 올바르지 않습니다.');
    return { length: vector.length, at: index => vector[index] as number };
  }
  const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (bytes.length <= MAGIC.length || !bytes.subarray(0, MAGIC.length).equals(MAGIC) || (bytes.length - MAGIC.length) % 8) throw new Error('검색 벡터 저장 형식이 올바르지 않습니다.');
  return { length: (bytes.length - MAGIC.length) / 8, at: index => bytes.readDoubleLE(MAGIC.length + index * 8) };
}

export function decodeVector(value: StoredVector): number[] | undefined {
  if (value === null) return undefined;
  const view = vectorView(value), vector = Array.from({ length: view.length }, (_, index) => view.at(index));
  if (vector.some(item => !Number.isFinite(item)) || !vector.some(item => item !== 0)) throw new Error('검색 벡터에 유효하지 않은 값이 있습니다.');
  return vector;
}
