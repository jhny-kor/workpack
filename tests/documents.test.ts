import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { strToU8, unzipSync,zipSync } from 'fflate';
import {createCipheriv,createHash,pbkdf2Sync} from 'node:crypto';
import {deflateRawSync} from 'node:zlib';
import { configureDocumentModelRoot, configureDocumentWorker, generateHwpx, parseDocument,DocumentParseError,classifyDocumentError } from '../src/main/documents/parser';
import {embeddedImageDocx,textPptx} from './fixtures/documents';
import packageInfo from '../package.json';

let runtime: string;
beforeAll(async () => {
  runtime = await mkdtemp(resolve('.document-tests-'));
  const worker = join(runtime, 'document-worker.cjs');
  await build({ entryPoints: ['src/main/documents/worker.ts'], outfile: worker, bundle: true, format: 'cjs', platform: 'node', external: ['kordoc'], define: {'import.meta.url':'__workpackModuleUrl'}, banner: {js:'const __workpackModuleUrl = require("node:url").pathToFileURL(__filename).href;'} });
  configureDocumentWorker(worker);
  configureDocumentModelRoot(join(runtime, 'no-models'));
});
afterAll(async () => { await rm(runtime, { recursive: true, force: true }); });
describe('문서 워커', () => {
  it('HTML과 HTM을 실행하지 않고 본문·표·원본 해시·구조를 보존한다', async () => {
    for(const name of ['정산.html','정산.HTM']){
      const bytes=Buffer.from('<html><head><title>제목 제외</title><script>throw new Error("실행금지")</script></head><body><h1>정산 절차</h1><p>후임 검토</p><table><tr><td>금액</td><td>확인</td></tr></table><img src="https://example.invalid/a.png" alt="검토 그림"/></body></html>');
      const result=await parseDocument(bytes,name);
      expect(result.markdown).toContain('정산 절차');expect(result.markdown).toContain('후임 검토');expect(result.markdown).not.toMatch(/실행금지|제목 제외|example.invalid/);
      expect(result.parseInfo).toMatchObject({parser:'workpack-html',sourceSha256:createHash('sha256').update(bytes).digest('hex')});expect(result.chunks.length).toBeGreaterThan(0);expect(result.images).toEqual([]);
    }
  });
  it('갱신한 Kordoc으로 실제 PPTX 두 슬라이드를 파싱하고 슬라이드 출처를 보존한다', async () => {
    const result=await parseDocument(textPptx(),'업무.pptx');
    expect(result.markdown).toContain('인수인계 첫 슬라이드');expect(result.markdown).toContain('후임 검토 두 번째 슬라이드');
    expect(result.parseInfo).toMatchObject({parser:'kordoc',version:packageInfo.dependencies.kordoc,format:'pptx'});
    expect(result.chunks.some(chunk=>chunk.location.startsWith('슬라이드 1'))).toBe(true);
    expect(result.chunks.some(chunk=>chunk.location.startsWith('슬라이드 2'))).toBe(true);
  });
  it('UTF-8 텍스트를 실제 청크로 나누고 쪽 번호를 지어내지 않는다', async () => {
    const result = await parseDocument(new TextEncoder().encode('월말 정산은 금액 대조 후 검토를 요청합니다.\n'.repeat(80)), '정산.txt');
    expect(result.chunks.length).toBeGreaterThan(2);
    expect(result.chunks.every((chunk) => chunk.text.length <= 700 && chunk.location === '본문')).toBe(true);
    expect(result.pages).toBeUndefined();
    expect(result.parseInfo).toMatchObject({parser:'workpack-text',blockCount:1,format:'txt'});
    expect(result.chunks.every(chunk=>chunk.provenance?.blockRange[0]===0&&chunk.provenance.charRange[1]>chunk.provenance.charRange[0])).toBe(true);
  });
  it('실제 Kordoc HWPX 생성 후 재파싱하고 섹션 출처를 구분한다', async () => {
    const bytes = await generateHwpx('# 월말 정산\n\n금액 차이가 발생하면 담당자에게 확인합니다.\n\n| 자료 | 담당 |\n|---|---|\n| 정산표 | 회계팀 |');
    expect(bytes[0]).toBe(0x50);
    const result = await parseDocument(bytes, '월말정산.hwpx');
    expect(result.markdown).toContain('금액 차이');
    expect(result.markdown).toContain('회계팀');
    expect(result.chunks.some((chunk) => chunk.location.includes('섹션') && chunk.location.includes('쪽 번호 아님'))).toBe(true);
    expect(result.pages).toBeUndefined();
    expect(result.parseInfo.version).toBe(packageInfo.dependencies.kordoc);
    expect(result.parseInfo.pageMode).toBe('section');
    expect((result.ir.blocks as {type:string}[]).some(block=>block.type==='table')).toBe(true);
    expect(result.chunks.every(chunk=>chunk.provenance?.pageMode==='section')).toBe(true);
  });
  it('텍스트 PDF를 실제 파싱하고 근거의 실제 쪽 번호를 유지한다', async () => {
    const content = 'BT /F1 18 Tf 40 750 Td (Monthly settlement total 12345. Review accounting amounts and contact the owner.) Tj ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let pdf = '%PDF-1.4\n'; const offsets = [0];
    objects.forEach((object, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; });
    const start = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
    const result = await parseDocument(new TextEncoder().encode(pdf), '월말정산.pdf');
    expect(result.markdown).toContain('12345');
    expect(result.pages).toBe(1);
    expect(result.chunks.some((chunk) => chunk.location.startsWith('1쪽'))).toBe(true);
  });
  it('실제 XLSX 시트를 파싱하고 쪽 번호 대신 시트 출처를 표시한다', async () => {
    const workbook = zipSync({
      '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
      'xl/workbook.xml': strToU8('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="정산표" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      'xl/_rels/workbook.xml.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
      'xl/worksheets/sheet1.xml': strToU8('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>정산 금액</t></is></c><c r="B1"><v>12345</v></c></row></sheetData></worksheet>'),
    });
    const result = await parseDocument(workbook, '월말정산.xlsx');
    expect(result.markdown).toContain('정산 금액');
    expect(result.markdown).toContain('12345');
    expect(result.chunks.some((chunk) => chunk.location.startsWith('시트 1'))).toBe(true);
    expect(result.pages).toBeUndefined();
  });
  it('OCR 동봉 모델이 없으면 이미지를 읽기 위해 다운로드하지 않는다', async () => {
    await expect(parseDocument(new Uint8Array([137, 80, 78, 71]), '스캔.png')).rejects.toMatchObject({code:'ocr-unavailable'});
  });
  it('빈 파일·지원하지 않는 확장자·잘못된 UTF-8 입력을 거부한다', async () => {
    await expect(parseDocument(new Uint8Array(), '빈.txt')).rejects.toMatchObject({code:'empty'});
    await expect(parseDocument(new Uint8Array([1]), '실행.exe')).rejects.toMatchObject({code:'unsupported'});
    await expect(parseDocument(new Uint8Array([0xff]), '정산.txt')).rejects.toMatchObject({code:'corrupt'});
  });
  it('DOCX의 중첩 구조·메타데이터·이미지 바이트·원본 위치를 보존한다',async()=>{
    const fixture=embeddedImageDocx(),result=await parseDocument(fixture.bytes,'그림 포함.docx');
    expect(result.markdown).toContain('검토자 확인');expect(result.parseInfo.sourceSha256).toBe(createHash('sha256').update(fixture.bytes).digest('hex'));expect(result.parseInfo.options.images).toBe(true);
    expect(result.ir.metadata).toMatchObject({title:'합성 이미지 인수인계',author:'합성 담당자'});expect((result.ir.blocks as {type:string}[]).some(block=>block.type==='table')).toBe(true);
    expect(result.images).toHaveLength(1);expect(Buffer.from(result.images[0].data)).toEqual(fixture.image);expect(result.images[0]).toMatchObject({mimeType:'image/png',bytes:fixture.image.length,sha256:createHash('sha256').update(fixture.image).digest('hex')});expect(result.images[0].name).toMatch(/^image-[a-f0-9-]+\.png$/u);
    expect(JSON.stringify(result.ir)).toContain(result.images[0].id);expect(JSON.stringify(result.ir)).not.toContain(fixture.image.toString('base64'));expect(result.chunks.every(chunk=>!!chunk.provenance?.blockRange)).toBe(true);
  });
  it('암호·DRM·손상·OCR 실패를 구분하며 원본 오류의 비밀값을 노출하지 않는다',()=>{
    const secret='synthetic-password-do-not-echo';
    for(const [code,expected] of [['ENCRYPTED','password-required'],['DRM_PROTECTED','drm'],['CORRUPTED','corrupt'],['IMAGE_BASED_PDF','ocr-failed']] as const){const classified=classifyDocumentError({code,error:secret},true);expect(classified).toBe(expected);expect(new DocumentParseError(classified).message).not.toContain(secret);}
    expect(new DocumentParseError('corrupt','ZIP_BOMB').message).toContain('압축 해제 안전장치');
  });
  it('암호 보호 HWPX 오류와 취소를 워커 경계 너머로 분류한다',async()=>{
    const protectedFile=zipSync({'mimetype':strToU8('application/hwp+zip'),'Contents/content.hpf':strToU8('<opf:package xmlns:opf="http://www.idpf.org/2007/opf"/>'),'META-INF/manifest.xml':strToU8('<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="Contents/section0.xml"><manifest:encryption-data/></manifest:file-entry></manifest:manifest>')});
    await expect(parseDocument(protectedFile,'암호.hwpx')).rejects.toMatchObject({code:'password-required'});
    const cancelled=new AbortController();cancelled.abort();await expect(parseDocument(new TextEncoder().encode('취소'), '취소.txt',cancelled.signal)).rejects.toMatchObject({code:'cancelled'});
  });
  it('사용자가 제공한 HWPX 열기 암호로 재시도하되 결과에는 암호를 남기지 않는다',async()=>{
    const password='synthetic-open-password-never-persist',files=unzipSync(await generateHwpx('# 암호 문서\n\n정산 자료를 확인합니다.')),entryName='Contents/section0.xml',plain=files[entryName],salt=Buffer.alloc(16,7),iv=Buffer.alloc(16,3),key=pbkdf2Sync(createHash('sha256').update(password).digest(),salt,1000,32,'sha1'),cipher=createCipheriv('aes-256-cbc',key,iv);
    files[entryName]=Buffer.concat([cipher.update(deflateRawSync(plain)),cipher.final()]);const checksum=createHash('sha256').update(plain.subarray(0,1024)).digest('base64');
    files['META-INF/manifest.xml']=strToU8(`<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="${entryName}"><manifest:encryption-data manifest:checksum-type="sha256-1k" manifest:checksum="${checksum}"><manifest:algorithm manifest:algorithm-name="http://www.w3.org/2001/04/xmlenc#aes256-cbc" manifest:initialisation-vector="${iv.toString('base64')}"/><manifest:start-key-generation manifest:start-key-generation-name="http://www.w3.org/2000/09/xmldsig#sha256"/><manifest:key-derivation manifest:iteration-count="1000" manifest:key-size="32" manifest:salt="${salt.toString('base64')}"/></manifest:encryption-data></manifest:file-entry></manifest:manifest>`);
    const encrypted=zipSync(files);await expect(parseDocument(encrypted,'암호.hwpx',undefined,{password:'wrong'})).rejects.toMatchObject({code:'password-required'});
    const parsed=await parseDocument(encrypted,'암호.hwpx',undefined,{password});expect(parsed.markdown).toContain('정산 자료');expect(JSON.stringify(parsed)).not.toContain(password);expect(parsed.parseInfo.sourceSha256).toBe(createHash('sha256').update(encrypted).digest('hex'));
  });
  it.runIf(process.env.WORKPACK_TEST_MODEL === '1')('동봉 OCR을 실제 CPU에서 실행해 스캔 이미지의 숫자를 읽는다', async () => {
    configureDocumentModelRoot(resolve('resources/models'));
    const { default: sharp } = await import('sharp');
    const image = await sharp(Buffer.from('<svg width="1000" height="220" xmlns="http://www.w3.org/2000/svg"><rect width="1000" height="220" fill="white"/><text x="60" y="120" font-family="Arial" font-size="64" fill="black">WorkPack Total 12345</text></svg>')).png().toBuffer();
    const result = await parseDocument(image, '합계스캔.png');
    expect(result.markdown).toContain('12345');
    expect(result.chunks.length).toBeGreaterThan(0);
  }, 120_000);
});
