import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from 'node:crypto';
import { copyFile, link, mkdtemp, open, rm, unlink } from 'node:fs/promises';
import { constants, readFileSync } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { zipSync } from 'fflate';

// v1 ZIP32는 기존 파일 호환용입니다. 디스크 내보내기는 용량/개수 상한 없는 v2 스트림을 사용합니다.
const MAGIC = Buffer.from('WORKPACK');
const HEADER_BYTES = 64;
const TAG_BYTES = 16;
const KDF = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const CHECKSUMS = 'checksums.json';
type Checksums = { version: 1; files: Record<string, { bytes: number; sha256: string }> };
type ZipEntry = { name: string; size: number; crc: number; compression: number; start: number; end: number; offset: number };

function fail(message: string): never { throw new Error(message); }
function validatePassword(password: string): void {
  if (typeof password !== 'string' || password.length < 10) {
    fail('패키지 암호는 10자 이상이어야 합니다.');
  }
}
function pathKey(name: string): string {
  if (!name || /[\\<>:"|?*\x00-\x1f\x7f]/u.test(name)) {
    fail('지원하지 않는 업무 파일 경로입니다.');
  }
  const segments = name.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || segment === '__proto__' || /[. ]$/u.test(segment)
      || /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .]|$)/iu.test(segment)
      || segment.length > 255 || Buffer.from(segment, 'utf8').toString('utf8') !== segment) {
      fail('Windows에서 안전하게 열 수 없는 업무 파일 경로입니다.');
    }
  }
  return name.normalize('NFC').toLowerCase();
}
function validateNames(names: string[]): void {
  const keys = names.map(pathKey);
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) fail('중복되거나 Windows에서 충돌하는 파일 경로입니다.');
    seen.add(key);
  }
  for (const key of keys) {
    const parts = key.split('/');
    for (let count = 1; count < parts.length; count++) {
      if (seen.has(parts.slice(0, count).join('/'))) fail('파일과 폴더의 경로가 충돌합니다.');
    }
  }
}
function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, KDF, (error, key) => error ? reject(error) : resolve(key));
  });
}
function sha256(data: Uint8Array): string { return createHash('sha256').update(data).digest('hex'); }

export async function encodeWorkpack(files: Record<string, Uint8Array>, password: string): Promise<Buffer> {
  validatePassword(password);
  const names = Object.keys(files);
  validateNames([...names, CHECKSUMS]);
  const checksums: Checksums = { version: 1, files: Object.create(null) as Checksums['files'] };
  const payload: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;
  for (const name of names) {
    const data = files[name];
    if (!(data instanceof Uint8Array)) fail('파일 데이터 형식이 잘못되었습니다.');
    payload[name] = data;
    checksums.files[name] = { bytes: data.byteLength, sha256: sha256(data) };
  }
  payload[CHECKSUMS] = Buffer.from(JSON.stringify(checksums), 'utf8');
  const zip = zipSync(payload, { level: 6 });
  let key: Buffer | undefined;
  try {
    const header = Buffer.alloc(HEADER_BYTES);
    MAGIC.copy(header);
    header.writeUInt16LE(1, 8);
    header.writeUInt32LE(KDF.N, 12);
    header.writeUInt32LE(KDF.r, 16);
    header.writeUInt32LE(KDF.p, 20);
    randomBytes(16).copy(header, 24);
    randomBytes(12).copy(header, 40);
    header.writeBigUInt64LE(BigInt(zip.byteLength), 52);
    key = await deriveKey(password, header.subarray(24, 40));
    const cipher = createCipheriv('aes-256-gcm', key, header.subarray(40, 52));
    cipher.setAAD(header);
    const ciphertext = Buffer.concat([cipher.update(zip), cipher.final()]);
    return Buffer.concat([header, ciphertext, cipher.getAuthTag()]);
  } finally {
    key?.fill(0);
    zip.fill(0);
  }
}

function inspectZip(zip: Buffer): ZipEntry[] {
  const eocd = zip.length - 22;
  if (eocd < 0 || zip.readUInt32LE(eocd) !== 0x06054b50 || zip.readUInt16LE(eocd + 20) !== 0
    || zip.readUInt16LE(eocd + 4) !== 0 || zip.readUInt16LE(eocd + 6) !== 0) fail('지원하지 않는 ZIP 구조입니다.');
  const count = zip.readUInt16LE(eocd + 10);
  if (count !== zip.readUInt16LE(eocd + 8) || count === 0) fail('ZIP 파일 개수가 잘못되었습니다.');
  const centralSize = zip.readUInt32LE(eocd + 12);
  const centralStart = zip.readUInt32LE(eocd + 16);
  if (centralStart + centralSize !== eocd) fail('ZIP 디렉터리 길이가 잘못되었습니다.');
  const entries: ZipEntry[] = [];
  let cursor = centralStart;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > eocd || zip.readUInt32LE(cursor) !== 0x02014b50) fail('ZIP 디렉터리가 손상되었습니다.');
    const flags = zip.readUInt16LE(cursor + 8);
    const compression = zip.readUInt16LE(cursor + 10);
    const crc = zip.readUInt32LE(cursor + 16);
    const compressed = zip.readUInt32LE(cursor + 20);
    const size = zip.readUInt32LE(cursor + 24);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const extraLength = zip.readUInt16LE(cursor + 30);
    const commentLength = zip.readUInt16LE(cursor + 32);
    const attributes = zip.readUInt32LE(cursor + 38);
    const offset = zip.readUInt32LE(cursor + 42);
    if ((flags & ~0x0800) !== 0 || (compression !== 0 && compression !== 8)
      || extraLength !== 0 || commentLength !== 0 || zip.readUInt16LE(cursor + 34) !== 0
      || ![0, 0x8000].includes((attributes >>> 16) & 0xf000) || (attributes & 0x10) !== 0) fail('ZIP의 링크 또는 지원하지 않는 항목을 거부했습니다.');
    if (cursor + 46 + nameLength > eocd || offset + 30 > centralStart) fail('ZIP 항목 범위가 잘못되었습니다.');
    const rawName = zip.subarray(cursor + 46, cursor + 46 + nameLength);
    let name: string;
    try { name = new TextDecoder('utf-8', { fatal: true }).decode(rawName); } catch { fail('ZIP 파일명이 UTF-8이 아닙니다.'); }
    if (zip.readUInt32LE(offset) !== 0x04034b50 || zip.readUInt16LE(offset + 6) !== flags
      || zip.readUInt16LE(offset + 8) !== compression || zip.readUInt32LE(offset + 14) !== crc
      || zip.readUInt32LE(offset + 18) !== compressed || zip.readUInt32LE(offset + 22) !== size
      || zip.readUInt16LE(offset + 26) !== nameLength || zip.readUInt16LE(offset + 28) !== 0) fail('ZIP 파일 헤더가 서로 다릅니다.');
    const start = offset + 30 + nameLength;
    const end = start + compressed;
    if (end > centralStart || !rawName.equals(zip.subarray(offset + 30, start))) fail('ZIP 파일 내용 범위가 잘못되었습니다.');
    entries.push({ name, size, crc, compression, start, end, offset });
    cursor += 46 + nameLength;
  }
  if (cursor !== eocd) fail('ZIP 디렉터리에 추가 데이터가 있습니다.');
  let localEnd = 0;
  for (const entry of [...entries].sort((left, right) => left.offset - right.offset)) {
    if (entry.offset !== localEnd) fail('ZIP 파일 범위가 중복되거나 누락되었습니다.');
    localEnd = entry.end;
  }
  if (localEnd !== centralStart) fail('ZIP 파일 범위가 잘못되었습니다.');
  validateNames(entries.map(entry => entry.name));
  return entries;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
  return value >>> 0;
});
function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function extractVerified(zip: Buffer): Record<string, Uint8Array> {
  const entries = inspectZip(zip);
  const files: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;
  try {
    for (const entry of entries) {
      const compressed = zip.subarray(entry.start, entry.end);
      const data = entry.compression === 0 ? Buffer.from(compressed)
        : inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.size) });
      files[entry.name] = data;
      if (data.byteLength !== entry.size || crc32(data) !== entry.crc) fail('ZIP 내용의 크기 또는 CRC가 일치하지 않습니다.');
    }
    const checksumFile = files[CHECKSUMS];
    if (!checksumFile) fail('체크섬 목록이 없습니다.');
    let checksums: Checksums;
    try { checksums = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(checksumFile)) as Checksums; }
    catch { fail('체크섬 목록이 손상되었습니다.'); }
    if (!checksums || checksums.version !== 1 || !checksums.files || typeof checksums.files !== 'object' || Array.isArray(checksums.files)) fail('체크섬 규격이 잘못되었습니다.');
    const names = Object.keys(files).filter(name => name !== CHECKSUMS);
    const expected = Object.keys(checksums.files);
    if (expected.length !== names.length || expected.some(name => name === CHECKSUMS || !Object.hasOwn(files, name))) fail('체크섬 목록과 실제 파일이 다릅니다.');
    for (const name of names) {
      const item = checksums.files[name];
      if (!item || item.bytes !== files[name].byteLength || typeof item.sha256 !== 'string'
        || !/^[a-f0-9]{64}$/u.test(item.sha256) || item.sha256 !== sha256(files[name])) fail('업무 파일의 체크섬 검증에 실패했습니다.');
    }
    // 체크섬은 컨테이너가 관리하므로 호출자에게 원본 업무 파일만 반환합니다.
    checksumFile.fill(0);
    delete files[CHECKSUMS];
    return files;
  } catch (error) {
    // 검증 실패 시 이미 해제한 비밀 파일도 메모리에서 지웁니다.
    for (const data of Object.values(files)) data.fill(0);
    throw error;
  }
}

export async function decodeWorkpack(data: Uint8Array, password: string): Promise<Record<string, Uint8Array>> {
  validatePassword(password);
  if(data.byteLength>=HEADER_BYTES&&Buffer.from(data.subarray(0,8)).equals(MAGIC)&&Buffer.from(data.subarray(8,10)).readUInt16LE()===2){
    const directory=await mkdtemp(join(tmpdir(),'workpack-decode-')),path=join(directory,'encrypted.workpack');
    try{const handle=await open(path,'wx',0o600);try{await writeAll(handle,data);}finally{await handle.close();}return await readWorkpack(path,password);}finally{await rm(directory,{recursive:true,force:true});}
  }
  if (data.byteLength < HEADER_BYTES + TAG_BYTES + 22) fail('업무 파일이 잘렸습니다.');
  const header = Buffer.from(data.subarray(0, HEADER_BYTES));
  if (!header.subarray(0, 8).equals(MAGIC) || header.readUInt16LE(8) !== 1
    || header.readUInt16LE(10) !== 0 || header.readUInt32LE(60) !== 0) fail('지원하지 않는 업무 파일 형식입니다.');
  if (header.readUInt32LE(12) !== KDF.N || header.readUInt32LE(16) !== KDF.r || header.readUInt32LE(20) !== KDF.p) fail('지원하지 않는 암호 키 유도 설정입니다.');
  const length = header.readBigUInt64LE(52);
  if (length !== BigInt(data.byteLength - HEADER_BYTES - TAG_BYTES)) fail('업무 파일 길이가 일치하지 않습니다.');
  let key: Buffer | undefined;
  let zip: Buffer | undefined;
  let pending: Buffer | undefined;
  try {
    key = await deriveKey(password, header.subarray(24, 40));
    const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(40, 52));
    decipher.setAAD(header);
    decipher.setAuthTag(data.subarray(data.byteLength - TAG_BYTES));
    try {
      pending = decipher.update(data.subarray(HEADER_BYTES, data.byteLength - TAG_BYTES));
      const final = decipher.final();
      zip = Buffer.concat([pending, final]);
      final.fill(0);
    } catch { fail('암호가 잘못되었거나 업무 파일이 변조되었습니다.'); }
    // 인증이 완료된 뒤에만 ZIP 구조를 해석하고 압축을 해제합니다.
    return extractVerified(zip);
  } finally {
    key?.fill(0);
    pending?.fill(0);
    zip?.fill(0);
  }
}

export interface TransferHooks {
  signal?: AbortSignal;
  onProgress?(progress: {completed:number;total?:number;file?:string;message?:string}): void;
}
export interface WorkpackSource {name:string;data:Uint8Array | {path:string} | (() => Uint8Array);}
export interface WorkpackEntry {name:string;path:string;bytes:number;sha256:string;}
export interface OpenWorkpack {entries:WorkpackEntry[];read(entry:WorkpackEntry):Buffer;dispose():Promise<void>;}
// 읽기 단위일 뿐 파일 크기 제한이 아닙니다. 전체 암호문/전체 자산을 메모리에 모으지 않습니다.
const IO_BYTES = 64 * 1024;
export function checkTransferCancelled(hooks:TransferHooks):void {
  if(hooks.signal?.aborted) {const error=new Error('업무 파일 이관을 취소했습니다.');error.name='AbortError';throw error;}
}
function ioError(error:unknown):never {
  if((error as NodeJS.ErrnoException)?.code==='ENOSPC'||(error as NodeJS.ErrnoException)?.code==='EDQUOT')fail('저장 공간이 부족해 이관을 완료하지 못했습니다. 임시 파일을 정리했습니다.');
  throw error;
}
async function writeAll(handle:FileHandle,data:Uint8Array):Promise<void> {
  let offset=0;while(offset<data.byteLength){const {bytesWritten}=await handle.write(data,offset,data.byteLength-offset);if(!bytesWritten)fail('업무 파일을 기록하지 못했습니다.');offset+=bytesWritten;}
}
async function exactAt(handle:FileHandle,length:number,position:number):Promise<Buffer> {
  const data=Buffer.alloc(length);let offset=0;
  while(offset<length){const {bytesRead}=await handle.read(data,offset,length-offset,position+offset);if(!bytesRead)fail('업무 파일이 잘렸습니다.');offset+=bytesRead;}return data;
}
class Names {
  private files=new Set<string>();private folders=new Set<string>();
  add(name:string){const key=pathKey(name);if(key===CHECKSUMS||this.files.has(key)||this.folders.has(key))fail('중복되거나 Windows에서 충돌하는 파일 경로입니다.');
    const parts=key.split('/');for(let i=1;i<parts.length;i++){const parent=parts.slice(0,i).join('/');if(this.files.has(parent))fail('파일과 폴더의 경로가 충돌합니다.');this.folders.add(parent);}this.files.add(key);}
}
function headerFor(version:number):Buffer {
  const header=Buffer.alloc(HEADER_BYTES);MAGIC.copy(header);header.writeUInt16LE(version,8);header.writeUInt32LE(KDF.N,12);header.writeUInt32LE(KDF.r,16);header.writeUInt32LE(KDF.p,20);randomBytes(16).copy(header,24);randomBytes(12).copy(header,40);return header;
}
function frameIv(header:Buffer,sequence:bigint):Buffer {const iv=Buffer.from(header.subarray(40,52));iv.writeBigUInt64BE(iv.readBigUInt64BE(4)^sequence,4);return iv;}
async function* sourceEntries(files:Record<string,Uint8Array>|Iterable<WorkpackSource>|AsyncIterable<WorkpackSource>):AsyncGenerator<WorkpackSource> {
  if(Symbol.asyncIterator in files||Symbol.iterator in files){yield* files as Iterable<WorkpackSource>|AsyncIterable<WorkpackSource>;}else for(const [name,data] of Object.entries(files))yield {name,data};
}

export async function writeWorkpack(target:string,files:Record<string,Uint8Array>|Iterable<WorkpackSource>|AsyncIterable<WorkpackSource>,password:string,hooks:TransferHooks={}):Promise<void> {
  validatePassword(password);checkTransferCancelled(hooks);
  // 목적 파일명이 길어도 임시 파일은 고정 길이의 무작위 이름입니다.
  const temporary=join(dirname(target),`.workpack-${randomBytes(16).toString('hex')}.partial`);
  let created=false,key:Buffer|undefined;let completed=0;
  try {
    const header=headerFor(2);key=await deriveKey(password,header.subarray(24,40));checkTransferCancelled(hooks);
    const handle=await open(temporary,'wx',0o600);created=true;
    try {
      await writeAll(handle,header);const names=new Names();let sequence=0n;
      const frame=async(data:Uint8Array)=>{checkTransferCancelled(hooks);const descriptor=Buffer.alloc(12);descriptor.writeUInt32LE(data.byteLength);descriptor.writeBigUInt64LE(sequence,4);const cipher=createCipheriv('aes-256-gcm',key!,frameIv(header,sequence++));cipher.setAAD(Buffer.concat([header,descriptor]));await writeAll(handle,descriptor);await writeAll(handle,cipher.update(data));await writeAll(handle,cipher.final());await writeAll(handle,cipher.getAuthTag());};
      const encrypt=async(data:Uint8Array)=>{for(let offset=0;offset<data.byteLength;offset+=IO_BYTES)await frame(data.subarray(offset,offset+IO_BYTES));};
      for await(const source of sourceEntries(files)) {
        checkTransferCancelled(hooks);names.add(source.name);const name=Buffer.from(source.name),value=typeof source.data==='function'?source.data():source.data;
        let input:FileHandle|undefined;
        try {
          let size:number;
          if(value instanceof Uint8Array)size=value.byteLength;
          else {input=await open(value.path,constants.O_RDONLY|constants.O_NOFOLLOW);const stats=await input.stat();if(!stats.isFile())fail('원본 자료가 일반 파일이 아닙니다.');size=stats.size;}
          if(!Number.isSafeInteger(size)||size<0)fail('파일 크기를 이 운영체제에서 표현할 수 없습니다.');
          const record=Buffer.alloc(16);record.writeBigUInt64LE(BigInt(name.byteLength));record.writeBigUInt64LE(BigInt(size),8);await encrypt(record);await encrypt(name);
          const hash=createHash('sha256');let position=0;
          while(position<size){const length=Math.min(IO_BYTES,size-position),data=input?await exactAt(input,length,position):(value as Uint8Array).subarray(position,position+length);hash.update(data);await encrypt(data);position+=length;completed+=length;hooks.onProgress?.({completed,file:source.name,message:'업무 파일 암호화 중'});if(input)data.fill(0);}
          if(input&&(await input.stat()).size!==size)fail('내보내는 중 원본 파일 크기가 변경되었습니다.');
          await encrypt(hash.digest());
        }finally{await input?.close();if(typeof source.data==='function'&&value instanceof Uint8Array)value.fill(0);}
      }
      await encrypt(Buffer.alloc(16));await frame(Buffer.alloc(0));await handle.sync();
    }finally{await handle.close();}
    checkTransferCancelled(hooks);
    try {await link(temporary,target);}catch(error){
      // FAT/exFAT/일부 네트워크 공유는 하드 링크를 지원하지 않습니다. 배타적 복사로 덮어쓰기는 계속 금지합니다.
      if(!['EPERM','ENOTSUP','EOPNOTSUPP','EXDEV','ENOSYS'].includes((error as NodeJS.ErrnoException).code??''))throw error;
      await copyFile(temporary,target,constants.COPYFILE_EXCL);
    }
  }catch(error){ioError(error);}finally{key?.fill(0);if(created)await unlink(temporary);}
}

async function* decrypted(handle:FileHandle,header:Buffer,size:number,key:Buffer,hooks:TransferHooks):AsyncGenerator<Buffer> {
  let sequence=0n,offset=HEADER_BYTES;
  while(offset<size){checkTransferCancelled(hooks);const descriptor=await exactAt(handle,12,offset),length=descriptor.readUInt32LE();if(length>IO_BYTES||descriptor.readBigUInt64LE(4)!==sequence||offset+12+length+TAG_BYTES>size)fail('업무 파일의 인증 프레임이 손상되었습니다.');
    const decipher=createDecipheriv('aes-256-gcm',key,frameIv(header,sequence++));decipher.setAAD(Buffer.concat([header,descriptor]));decipher.setAuthTag(await exactAt(handle,TAG_BYTES,offset+12+length));let plaintext:Buffer|undefined;
    try{plaintext=decipher.update(await exactAt(handle,length,offset+12));decipher.final();}catch{plaintext?.fill(0);fail('암호가 잘못되었거나 업무 파일이 변조되었습니다.');}offset+=12+length+TAG_BYTES;
    if(!length){if(offset!==size)fail('업무 파일에 추가 데이터가 있습니다.');if((await handle.stat()).size!==size)fail('읽는 중 업무 파일 크기가 변경되었습니다.');return;}yield plaintext;
  }
  fail('업무 파일의 인증 종료 프레임이 누락되었습니다.');
}
class StreamReader {
  private pending:Buffer=Buffer.alloc(0);private position=0;
  constructor(private input:AsyncIterator<Buffer>){}
  async take(length:number):Promise<Buffer>{const result=Buffer.alloc(length);let offset=0;while(offset<length){if(this.position===this.pending.length){const next=await this.input.next();if(next.done)fail('업무 파일이 잘렸습니다.');this.pending=next.value;this.position=0;}const count=Math.min(length-offset,this.pending.length-this.position);this.pending.copy(result,offset,this.position,this.position+count);offset+=count;this.position+=count;}return result;}
  async finish(){if(this.position!==this.pending.length)fail('업무 파일에 추가 데이터가 있습니다.');const next=await this.input.next();if(!next.done)fail('업무 파일에 추가 데이터가 있습니다.');}
}
function safeLength(value:bigint):number {if(value>BigInt(Number.MAX_SAFE_INTEGER))fail('파일 크기를 이 운영체제에서 표현할 수 없습니다.');return Number(value);}

export async function openWorkpack(path:string,password:string,hooks:TransferHooks={}):Promise<OpenWorkpack> {
  validatePassword(password);checkTransferCancelled(hooks);const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  let directory:string|undefined,key:Buffer|undefined;const entries:WorkpackEntry[]=[],stagingKey=randomBytes(32),stagingIvs=new Map<string,Buffer>();
  try {
    const stats=await handle.stat();if(!stats.isFile())fail('업무 파일이 아닙니다.');if(stats.size<HEADER_BYTES+TAG_BYTES+16)fail('업무 파일이 잘렸습니다.');
    const header=await exactAt(handle,HEADER_BYTES,0),version=header.readUInt16LE(8);
    if(!header.subarray(0,8).equals(MAGIC)||![1,2].includes(version)||header.readUInt16LE(10)!==0||header.readUInt32LE(60)!==0||(version===2&&header.readBigUInt64LE(52)!==0n))fail('지원하지 않는 업무 파일 형식입니다.');
    if(header.readUInt32LE(12)!==KDF.N||header.readUInt32LE(16)!==KDF.r||header.readUInt32LE(20)!==KDF.p)fail('지원하지 않는 암호 키 유도 설정입니다.');
    if(version===1) {
      // 기존 ZIP32는 인증 완료 후 기존 검증기를 통과시킵니다. 새 내보내기는 항상 v2입니다.
      const files=await decodeWorkpack(await handle.readFile(),password);directory=await mkdtemp(join(tmpdir(),'workpack-import-'));
      try {for(const [name,bytes] of Object.entries(files)){checkTransferCancelled(hooks);const entryPath=join(directory,randomBytes(16).toString('hex')),output=await open(entryPath,'wx',0o600),iv=randomBytes(16),staging=createCipheriv('aes-256-ctr',stagingKey,iv);try{await writeAll(output,staging.update(bytes));await writeAll(output,staging.final());}finally{await output.close();}stagingIvs.set(entryPath,iv);entries.push({name,path:entryPath,bytes:bytes.byteLength,sha256:sha256(bytes)});}}finally{for(const value of Object.values(files))value.fill(0);}
    }else {
      key=await deriveKey(password,header.subarray(24,40));
      // 먼저 전체 인증을 완료합니다. 이 단계에서는 구조 해석·압축 해제·평문 기록을 하지 않습니다.
      let verified=0;for await(const bytes of decrypted(handle,header,stats.size,key,hooks)){verified+=bytes.length;bytes.fill(0);hooks.onProgress?.({completed:verified,total:stats.size-HEADER_BYTES-TAG_BYTES,message:'암호와 파일 무결성 확인 중'});}
      directory=await mkdtemp(join(tmpdir(),'workpack-import-'));const names=new Names(),reader=new StreamReader(decrypted(handle,header,stats.size,key,hooks)[Symbol.asyncIterator]());let completed=0;
      while(true){checkTransferCancelled(hooks);const record=await reader.take(16),nameLength=safeLength(record.readBigUInt64LE(0)),size=safeLength(record.readBigUInt64LE(8));if(!nameLength){if(size)fail('업무 파일 종료 레코드가 손상되었습니다.');break;}
        if(nameLength>stats.size||size>stats.size)fail('업무 파일 항목 길이가 잘못되었습니다.');
        let name:string;try{name=new TextDecoder('utf-8',{fatal:true}).decode(await reader.take(nameLength));}catch{fail('업무 파일명이 UTF-8이 아닙니다.');}names.add(name);
        const entryPath=join(directory,randomBytes(16).toString('hex')),output=await open(entryPath,'wx',0o600),hash=createHash('sha256'),iv=randomBytes(16),staging=createCipheriv('aes-256-ctr',stagingKey,iv);
        try {for(let position=0;position<size;){checkTransferCancelled(hooks);const bytes=await reader.take(Math.min(IO_BYTES,size-position));hash.update(bytes);await writeAll(output,staging.update(bytes));position+=bytes.length;completed+=bytes.length;bytes.fill(0);hooks.onProgress?.({completed,file:name,message:'확인된 업무 자료 읽는 중'});}await writeAll(output,staging.final());}finally{await output.close();}
        const digest=hash.digest(),expected=await reader.take(32);if(!digest.equals(expected))fail('업무 파일의 체크섬 검증에 실패했습니다.');stagingIvs.set(entryPath,iv);entries.push({name,path:entryPath,bytes:size,sha256:digest.toString('hex')});
      }
      // 두 번째 읽기 중 원본이 변조돼도 인증 완료 전에 호출자에게 자료를 반환하지 않습니다.
      await reader.finish();
    }
    // 임시 디스크에도 인증서/원문 평문을 남기지 않습니다. 임시 키는 메모리에만 두며
    // 읽을 때 인증된 원본 SHA-256과 다시 대조하므로 임시 파일 변조도 게시되지 않습니다.
    const temporary=directory;let disposed=false;
    return {entries,read(entry){if(disposed||!entries.includes(entry))fail('닫혔거나 알 수 없는 업무 임시 파일입니다.');const staging=createDecipheriv('aes-256-ctr',stagingKey,stagingIvs.get(entry.path)!),result=Buffer.concat([staging.update(readFileSync(entry.path)),staging.final()]);if(result.length!==entry.bytes||sha256(result)!==entry.sha256){result.fill(0);fail('업무 임시 파일의 체크섬 검증에 실패했습니다.');}return result;},async dispose(){disposed=true;stagingKey.fill(0);stagingIvs.clear();await rm(temporary,{recursive:true,force:true});}};
  }catch(error){stagingKey.fill(0);if(directory)await rm(directory,{recursive:true,force:true});return ioError(error);}finally{key?.fill(0);await handle.close();}
}
export async function readWorkpack(path:string,password:string,hooks:TransferHooks={}):Promise<Record<string,Uint8Array>> {
  const archive=await openWorkpack(path,password,hooks),files:Record<string,Uint8Array>=Object.create(null) as Record<string,Uint8Array>;
  try{for(const entry of archive.entries){checkTransferCancelled(hooks);files[entry.name]=archive.read(entry);}return files;}catch(error){for(const bytes of Object.values(files))bytes.fill(0);throw error;}finally{await archive.dispose();}
}
