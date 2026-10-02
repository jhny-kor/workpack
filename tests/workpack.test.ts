import { createCipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { decodeWorkpack, encodeWorkpack, openWorkpack, readWorkpack, writeWorkpack, type WorkpackSource } from '../src/main/workpack/container';

const password = '업무 이관용 충분한 암호 2026';
const utf8 = (text: string) => Buffer.from(text, 'utf8');
const fixture = () => ({
  'manifest.json': utf8(JSON.stringify({ formatVersion: 1, workId: 'test-work' })),
  'sources/월말정산.hwpx': Uint8Array.from([0, 1, 254, 255]),
  'parsed/document.md': utf8('# 월말 정산\n자료를 대조합니다.'),
  'empty.txt': new Uint8Array(),
});

// 인증된 외부 입력을 만들어 암호화뿐 아니라 가져오기 방어도 검증합니다.
function authenticatedZip(zip: Uint8Array): Buffer {
  const header = Buffer.alloc(64);
  header.write('WORKPACK');
  header.writeUInt16LE(1, 8);
  header.writeUInt32LE(32768, 12);
  header.writeUInt32LE(8, 16);
  header.writeUInt32LE(1, 20);
  randomBytes(16).copy(header, 24);
  randomBytes(12).copy(header, 40);
  header.writeBigUInt64LE(BigInt(zip.length), 52);
  const key = scryptSync(password, header.subarray(24, 40), 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  try {
    const cipher = createCipheriv('aes-256-gcm', key, header.subarray(40, 52));
    cipher.setAAD(header);
    return Buffer.concat([header, cipher.update(zip), cipher.final(), cipher.getAuthTag()]);
  } finally { key.fill(0); }
}
function zipFixture(files: Record<string, Uint8Array>, badChecksum = false): Buffer {
  const checksums = { version: 1, files: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, {
    bytes: bytes.length, sha256: badChecksum ? '0'.repeat(64) : createHash('sha256').update(bytes).digest('hex'),
  }])) };
  return Buffer.from(zipSync({ ...files, 'checksums.json': utf8(JSON.stringify(checksums)) }, { level: 6 }));
}
function centralOffset(zip: Buffer): number { return zip.readUInt32LE(zip.length - 6); }

describe('암호화 업무 패키지', () => {
  it('한글 파일명, 바이너리, 빈 파일을 손실 없이 왕복합니다.', async () => {
    const files = fixture();
    const encoded = await encodeWorkpack(files, password);
    const decoded = await decodeWorkpack(encoded, password);
    expect(Object.keys(decoded).sort()).toEqual(Object.keys(files).sort());
    for (const [name, bytes] of Object.entries(files)) expect(Buffer.from(decoded[name])).toEqual(Buffer.from(bytes));
    expect(encoded.includes(utf8('자료를 대조합니다.'))).toBe(false);
    expect(files['parsed/document.md'].toString()).toContain('자료를 대조합니다.');
  });

  it('빈 업무와 같은 이름의 객체 프로퍼티를 안전하게 처리합니다.', async () => {
    expect(Object.keys(await decodeWorkpack(await encodeWorkpack({}, password), password))).toEqual([]);
    const decoded = await decodeWorkpack(await encodeWorkpack({ 'constructor': utf8('내용') }, password), password);
    expect(Buffer.from(decoded['constructor']).toString()).toBe('내용');
    expect(Object.getPrototypeOf(decoded)).toBe(null);
  });

  it('같은 업무라도 매번 새로운 솔트와 일회용 값을 사용합니다.', async () => {
    const left = await encodeWorkpack(fixture(), password);
    const right = await encodeWorkpack(fixture(), password);
    expect(left.subarray(24, 40)).not.toEqual(right.subarray(24, 40));
    expect(left.subarray(40, 52)).not.toEqual(right.subarray(40, 52));
    expect(left).not.toEqual(right);
  });

  it('잘못된 암호를 거부합니다.', async () => {
    await expect(decodeWorkpack(await encodeWorkpack(fixture(), password), 'wrong-password-2026')).rejects.toThrow('암호가 잘못');
  });

  it.each([24, 40, 70, -1])('헤더·암호문·인증 태그 변조를 거부합니다: %s', async position => {
    const encoded = await encodeWorkpack(fixture(), password);
    encoded[position === -1 ? encoded.length - 1 : position] ^= 1;
    await expect(decodeWorkpack(encoded, password)).rejects.toThrow('변조');
  });

  it('잘린 파일, 추가 데이터, 미래 버전, 과도한 키 유도 비용을 거부합니다.', async () => {
    const encoded = await encodeWorkpack(fixture(), password);
    await expect(decodeWorkpack(encoded.subarray(0, -1), password)).rejects.toThrow();
    await expect(decodeWorkpack(Buffer.concat([encoded, utf8('추가')]), password)).rejects.toThrow();
    const version = Buffer.from(encoded); version.writeUInt16LE(2, 8);
    await expect(decodeWorkpack(version, password)).rejects.toThrow('형식');
    const cost = Buffer.from(encoded); cost.writeUInt32LE(0x40000000, 12);
    await expect(decodeWorkpack(cost, password)).rejects.toThrow('키 유도');
  });

  it.each(['../secret', '/secret', 'C:/secret', 'a\\secret', 'a//b', 'a/./b', 'a/../b', 'NUL.txt', 'COM1', 'LPT¹.txt', 'CONIN$', 'CON .txt', 'a.', 'a ', 'a:b', 'a\x00b', '__proto__', 'checksums.json'])('위험한 내보내기 경로를 거부합니다: %s', async name => {
    const files = Object.create(null) as Record<string, Uint8Array>; files[name] = utf8('내용');
    await expect(encodeWorkpack(files, password)).rejects.toThrow();
  });

  it('대소문자·유니코드 정규화·파일/폴더 충돌을 거부합니다.', async () => {
    await expect(encodeWorkpack({ 'File.txt': utf8('a'), 'file.txt': utf8('b') }, password)).rejects.toThrow('충돌');
    await expect(encodeWorkpack({ '정산.txt': utf8('a'), ['정산.txt'.normalize('NFD')]: utf8('b') }, password)).rejects.toThrow('충돌');
    await expect(encodeWorkpack({ 'a': utf8('a'), 'a/file.txt': utf8('b') }, password)).rejects.toThrow('충돌');
  });

  it('인증된 입력에서도 상위 경로와 체크섬 오류를 거부합니다.', async () => {
    await expect(decodeWorkpack(authenticatedZip(zipFixture({ '../secret': utf8('내용') })), password)).rejects.toThrow('경로');
    await expect(decodeWorkpack(authenticatedZip(zipFixture({ 'normal.txt': utf8('내용') }, true)), password)).rejects.toThrow('체크섬');
  });

  it('체크섬 목록이 없는 인증된 ZIP을 거부합니다.', async () => {
    await expect(decodeWorkpack(authenticatedZip(zipSync({ 'normal.txt': utf8('내용') })), password)).rejects.toThrow('체크섬');
  });

  it('ZIP 심볼릭 링크 항목을 거부합니다.', async () => {
    const zip = zipFixture({ 'normal.txt': utf8('내용') });
    zip.writeUInt32LE(0xa1ff0000, centralOffset(zip) + 38);
    await expect(decodeWorkpack(authenticatedZip(zip), password)).rejects.toThrow('링크');
  });

  it('ZIP 디렉터리에 숨긴 중복 파일 이름을 거부합니다.', async () => {
    const zip = zipFixture({ 'a.txt': utf8('a'), 'b.txt': utf8('b') });
    const central = centralOffset(zip);
    const next = central + 46 + zip.readUInt16LE(central + 28);
    const local = zip.readUInt32LE(next + 42);
    zip[next + 46] = 'a'.charCodeAt(0);
    zip[local + 30] = 'a'.charCodeAt(0);
    await expect(decodeWorkpack(authenticatedZip(zip), password)).rejects.toThrow('중복');
  });

  it('압축을 풀기 전에 서로 다른 선언 크기를 거부합니다.', async () => {
    const zip = zipFixture({ 'normal.txt': utf8('내용') });
    zip.writeUInt32LE(64 * 1024 * 1024 + 1, centralOffset(zip) + 24);
    await expect(decodeWorkpack(authenticatedZip(zip), password)).rejects.toThrow('헤더');
  });

  it('작게 선언한 크기보다 실제 해제 크기가 큰 압축을 거부합니다.', async () => {
    const zip = zipFixture({ 'normal.txt': utf8('A'.repeat(10000)) });
    const central = centralOffset(zip);
    const local = zip.readUInt32LE(central + 42);
    zip.writeUInt32LE(1, central + 24);
    zip.writeUInt32LE(1, local + 22);
    await expect(decodeWorkpack(authenticatedZip(zip), password)).rejects.toThrow();
  });

  it('CRC가 틀린 인증된 ZIP을 거부합니다.', async () => {
    const zip = zipFixture({ 'normal.txt': utf8('내용') });
    const central = centralOffset(zip);
    const local = zip.readUInt32LE(central + 42);
    zip.writeUInt32LE(0, central + 16);
    zip.writeUInt32LE(0, local + 14);
    await expect(decodeWorkpack(authenticatedZip(zip), password)).rejects.toThrow('CRC');
  });

  it('64MiB 초과 파일과 1,000개 초과 파일을 고정 용량 제한 없이 스트리밍합니다.', async () => {
    const directory=await mkdtemp(join(tmpdir(),'workpack-unbounded-'));
    try {
      const large=join(directory,'large.bin'),handle=await open(large,'wx');await handle.truncate(65*1024*1024);await handle.close();
      function* sources():Generator<WorkpackSource>{yield {name:'large.bin',data:{path:large}};for(let i=0;i<1001;i++)yield {name:`${i}.txt`,data:utf8(String(i))};}
      const target=join(directory,'large.workpack');await writeWorkpack(target,sources(),password);
      const archive=await openWorkpack(target,password);try{expect(archive.entries).toHaveLength(1002);expect(archive.entries.find(e=>e.name==='large.bin')?.bytes).toBe(65*1024*1024);expect(archive.read(archive.entries.at(-1)!)).toEqual(utf8('1000'));}finally{await archive.dispose();}
    }finally{await rm(directory,{recursive:true,force:true});}
  });

  it('최소 암호 길이는 유지하고 긴 암호의 임의 상한은 두지 않습니다.', async () => {
    await expect(encodeWorkpack({}, '123456789')).rejects.toThrow('10자');
    expect(Object.keys(await decodeWorkpack(await encodeWorkpack({},'가'.repeat(400)),'가'.repeat(400)))).toEqual([]);
  });

  it('암호문만 디스크에 기록하고 기존 완료 파일을 보존합니다.', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'workpack-test-'));
    try {
      const target = join(directory, '월말정산.workpack');
      await writeWorkpack(target, fixture(), password);
      const before = await readFile(target);
      expect(before.subarray(0, 8).toString()).toBe('WORKPACK');
      expect(Object.keys(await readWorkpack(target, password)).sort()).toEqual(Object.keys(fixture()).sort());
      await expect(writeWorkpack(target, { 'other.txt': utf8('덮어쓰기') }, password)).rejects.toThrow();
      expect(await readFile(target)).toEqual(before);
      expect(await readdir(directory)).toEqual(['월말정산.workpack']);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('동시 내보내기에서도 하나의 완성 파일만 게시합니다.', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'workpack-race-test-'));
    try {
      const target = join(directory, '업무.workpack');
      const results = await Promise.allSettled([writeWorkpack(target, fixture(), password), writeWorkpack(target, fixture(), password)]);
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
      expect(Object.keys(await readWorkpack(target, password))).toHaveLength(4);
      expect(await readdir(directory)).toEqual(['업무.workpack']);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('가져오기 대상이 일반 파일이 아닌 경우를 거부합니다.', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'workpack-directory-test-'));
    try {
      await expect(readWorkpack(directory, password)).rejects.toThrow();
      const tiny = join(directory, '잘림.workpack'); await writeFile(tiny, utf8('WORKPACK'));
      await expect(readWorkpack(tiny, password)).rejects.toThrow('잘렸');
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
