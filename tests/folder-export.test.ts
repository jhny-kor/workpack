import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import type { Document, WorkDetail } from '../src/shared/contracts';
import type { FolderPlan } from '../src/shared/export-documents';
import { buildFolderPlan, normalizeFolderPlan, writeFolderArchive } from '../src/main/exports/folders';

const roots: string[] = [];
const hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
function document(id: string, name = '업무.md', markdown = '업무 자료'): Document { return { id, name, markdown, status: 'ready', secretReviewRequired: false, createdAt: '2026-10-27T00:00:00Z' }; }
function detail(documents = [document('a')]): WorkDetail { return { work: { id: 'work', title: '정산 업무', purpose: '월말 대조와 보고', owner: '합성 담당자', cycle: '월말', revision: 1, updatedAt: '2026-10-27T00:00:00Z' }, documents, steps: [], confirmations: [], scenarios: [], credentials: [] }; }
function target() { const root = mkdtempSync(path.join(tmpdir(), 'workpack-folder-export-')); roots.push(root); return { root, file: path.join(root, '자료.zip') }; }
async function plan(work: WorkDetail) { return buildFolderPlan(work, 'snapshot'); }
const asset = (work: WorkDetail) => (id: string) => { const doc = work.documents.find(doc => doc.id === id)!; return { name: doc.name, bytes: Buffer.from(doc.markdown) }; };
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('업무 자료 폴더 정리와 원본 ZIP', () => {
  it('AI 없이 검토된 자료만 기본 선택하고 모든 원본의 정리 항목을 유지한다', async () => {
    const work = detail([document('a'), { ...document('b', '미검토.md'), secretReviewRequired: true }, { ...document('c', '실패.pdf'), status: 'failed' }]);
    const result = await plan(work);
    expect(result.mode).toBe('template'); expect(result.entries.map(entry => entry.included)).toEqual([true, false, false]);
    expect(result.entries[1].folder).toBe('99_분류확인필요'); expect(result.rootName).toMatch(/^정산 업무_인수인계자료_\d{8}$/u);
    expect(result.warnings.join(' ')).toContain('암호화되지');
  });

  it('한글 NFC·예약 이름·금지 문자를 정리하고 확장자를 보존한다', async () => {
    const work = detail([document('a', '업무.HWPX')]), input = await plan(work);
    input.rootName = 'CON'; input.entries[0].folder = '참고:자료/하위'; input.entries[0].fileName = 'NUL.txt';
    const result = normalizeFolderPlan(work, input);
    expect(result.rootName).toBe('_CON'); expect(result.entries[0].folder).toBe('참고_자료/하위'); expect(result.entries[0].fileName).toBe('_NUL.HWPX');
  });

  it('대소문자·한글 정규화 중복을 문서 ID 순으로 결정하고 다시 정리해도 동일하다', async () => {
    const work = detail([document('b'), document('a'), document('c')]), input = await plan(work);
    input.entries.forEach((entry, index) => { entry.folder = index ? 'folder' : 'FOLDER'; entry.fileName = index === 1 ? '업무.md' : '업무.md'; });
    const result = normalizeFolderPlan(work, input);
    expect(result.entries.find(entry => entry.documentId === 'a')!.fileName).toBe('업무.md');
    expect(new Set(result.entries.map(entry => entry.fileName.toLowerCase())).size).toBe(3);
    expect(new Set(result.entries.map(entry => entry.folder)).size).toBe(1);
    expect(normalizeFolderPlan(work, result)).toEqual(result);
  });

  it('파일과 폴더 충돌 및 파일목록 이름 충돌을 피한다', async () => {
    const work = detail([document('a'), document('b')]), input = await plan(work);
    input.entries[0].folder = '참고'; input.entries[0].fileName = '상세.md'; input.entries[1].folder = '참고/상세.md';
    const result = normalizeFolderPlan(work, input);
    expect(result.entries[0].fileName).toBe('상세_02.md');
    input.entries[0].folder = '파일목록.csv'; expect(normalizeFolderPlan(work, input).entries[0].folder).toBe('_파일목록.csv');
  });

  it('문서 누락·중복·다른 업무 ID와 경로 탈출을 거부한다', async () => {
    const work = detail(), input = await plan(work);
    const edited = (update: (plan: FolderPlan) => void) => { const next = structuredClone(input); update(next); return next; };
    for (const bad of [edited(p => p.entries = []), edited(p => p.entries[0].documentId = 'other'), edited(p => p.entries.push(p.entries[0])), ...['../밖', '/밖', 'C:/밖', '하위/../밖', 'a/b/c/d', 'a\\b'].map(folder => edited(p => p.entries[0].folder = folder)), edited(p => p.entries[0].fileName = '../밖.md')]) expect(() => normalizeFolderPlan(work, bad)).toThrow();
  });

  it('긴 경로와 중복 이름도 최상위 폴더를 포함해 220자 이내로 만든다', async () => {
    const work = detail([document('a'), document('b')]), input = await plan(work);
    input.rootName = '긴'.repeat(200); input.entries.forEach(entry => { entry.folder = ['상'.repeat(80), '중'.repeat(80), '하'.repeat(80)].join('/'); entry.fileName = '긴이름'.repeat(100) + '.md'; });
    const result = normalizeFolderPlan(work, input);
    expect(result.entries.every(entry => `${result.rootName}/${entry.folder}/${entry.fileName}`.length <= 220)).toBe(true);
  });

  it('한 최상위 폴더 아래 원본 바이트와 UTF-8 BOM 파일목록 CSV를 저장한다', async () => {
    const work = detail([document('a', '업무.md', '가림 전 원본 내용'), document('b', '=SUM(1).txt', '둘째 원본')]), input = await plan(work), { root, file } = target();
    work.documents[0].parseInfo = { parser: 'workpack-text', version: '1', format: 'md', sourceSha256: hash(Buffer.from(work.documents[0].markdown)), parsedAt: '2026-10-27', blockCount: 1, options: {}, warnings: [] };
    await writeFolderArchive(file, work, input, asset(work));
    const files = unzipSync(readFileSync(file)), names = Object.keys(files);
    expect(new Set(names.map(name => name.split('/')[0]))).toEqual(new Set([input.rootName]));
    expect(names).toHaveLength(3); const content = files[`${input.rootName}/${input.entries[0].folder}/${input.entries[0].fileName}`];
    expect(Buffer.from(content).toString()).toBe('가림 전 원본 내용');
    const csvBytes = files[`${input.rootName}/파일목록.csv`]; expect(Buffer.from(csvBytes).subarray(0, 3).toString('hex')).toBe('efbbbf');
    const csv = strFromU8(csvBytes); expect(csv).toContain(hash(content)); expect(csv).toContain("'=SUM(1).txt"); expect(csv).toContain('정리한 경로');
    expect(readdirSync(root)).toEqual(['자료.zip']); expect(work.documents[0].name).toBe('업무.md');
  });

  it('선택하지 않은 문서와 계정·인증서 자료를 ZIP에 넣지 않는다', async () => {
    const work = detail([document('a'), { ...document('b', '비공개.md'), secretReviewRequired: true }]), input = await plan(work), { file } = target();
    work.credentials.push({ id: 'credential', system: '비밀시스템', username: '사용자', note: '인증서', updatedAt: '', attachments: [{ id: 'attachment', name: '인증서.pfx', bytes: 1, sha256: '' }] });
    const calls: string[] = []; await writeFolderArchive(file, work, input, id => { calls.push(id); return asset(work)(id); });
    expect(calls).toEqual(['a']); expect(Object.keys(unzipSync(readFileSync(file)))).toHaveLength(2);
  });

  it('원본 해시 불일치·파일명 불일치에는 최종·임시 파일을 남기지 않는다', async () => {
    const work = detail(), input = await plan(work), { root, file } = target();
    work.documents[0].parseInfo = { parser: 'workpack-text', version: '1', format: 'md', sourceSha256: '0'.repeat(64), parsedAt: '', blockCount: 1, options: {}, warnings: [] };
    await expect(writeFolderArchive(file, work, input, asset(work))).rejects.toThrow('해시'); expect(readdirSync(root)).toEqual([]);
    delete work.documents[0].parseInfo;
    await expect(writeFolderArchive(file, work, input, () => ({ name: '다른.md', bytes: Buffer.from('내용') }))).rejects.toThrow('파일명'); expect(readdirSync(root)).toEqual([]);
  });

  it('파서 지문이 없는 기존 원본도 정리안의 바이트 지문으로 변경을 감지한다', async () => {
    const work = detail(), input = await plan(work), { root, file } = target();
    input.entries[0].sourceSha256 = hash(Buffer.from('이전 원본'));
    expect(normalizeFolderPlan(work, input).entries[0].sourceSha256).toBe(input.entries[0].sourceSha256);
    await expect(writeFolderArchive(file, work, input, asset(work))).rejects.toThrow('해시'); expect(readdirSync(root)).toEqual([]);
    input.entries[0].sourceSha256 = 'invalid'; expect(() => normalizeFolderPlan(work, input)).toThrow('지문');
  });

  it('기존 파일과 대상 심볼릭 링크를 덮어쓰지 않는다', async () => {
    const work = detail(), input = await plan(work), { root, file } = target(); writeFileSync(file, '기존 파일');
    await expect(writeFolderArchive(file, work, input, asset(work))).rejects.toThrow('이미'); expect(readFileSync(file, 'utf8')).toBe('기존 파일');
    rmSync(file); const directory = path.join(root, '다른폴더');
    // Directory junctions cover link refusal on Windows without symlink privileges.
    symlinkSync(root, directory, process.platform === 'win32' ? 'junction' : 'dir');
    const targetLink = path.join(root, '링크.zip'); symlinkSync(root, targetLink, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(writeFolderArchive(targetLink, work, input, asset(work))).rejects.toThrow('이미');
  });

  it('취소와 원본 변경 감지 시 부분 ZIP을 지우고 기존 파일은 보존한다', async () => {
    const work = detail([document('a', '자료.txt', 'x'.repeat(300000))]), input = await plan(work), { root, file } = target(), controller = new AbortController();
    setImmediate(() => controller.abort());
    await expect(writeFolderArchive(file, work, input, asset(work), { signal: controller.signal })).rejects.toThrow('취소'); expect(readdirSync(root)).toEqual([]);
    let called = 0;
    await expect(writeFolderArchive(file, work, input, asset(work), { guard: () => { if (++called > 3) throw new Error('원본 변경'); } })).rejects.toThrow('원본 변경'); expect(readdirSync(root)).toEqual([]);
  });

  it('전체 본문을 구간별로 요약한 뒤 업무 목적에 맞게 AI 분류하고 미검토 본문은 보내지 않는다', async () => {
    const work = detail([document('a', '정산.md', '시작'.repeat(4000) + '마지막 구간'), { ...document('b', '미검토.md', '전송하면 안 되는 내용'), secretReviewRequired: true }]), calls: { system: string; user: string }[] = [];
    const result = await buildFolderPlan(work, 'snapshot', { respond: async (system, user) => { calls.push({ system, user }); return system.includes('폴더와 파일명') ? JSON.stringify({ folder: '02_처리절차', fileName: '월말정산.md', reason: '정산 절차' }) : JSON.stringify({ summary: '해당 구간 요약' }); } });
    expect(result.mode).toBe('ai'); expect(result.entries[0]).toMatchObject({ folder: '02_처리절차', fileName: '월말정산.md', included: true });
    expect(calls).toHaveLength(3); expect(calls.some(call => call.user.includes('마지막 구간'))).toBe(true); expect(calls.some(call => call.user.includes('전송하면 안 되는 내용'))).toBe(false);
    expect(calls[2].user).toContain('월말 대조와 보고');
  });

  it('AI 잘못된 응답·위험한 경로와 취소는 성공한 분류로 위장하지 않는다', async () => {
    await expect(buildFolderPlan(detail(), 'snapshot', { respond: async () => '{}' })).rejects.toThrow('요약');
    await expect(buildFolderPlan(detail(), 'snapshot', { respond: async system => system.includes('폴더와 파일명') ? '{"folder":"../밖","fileName":"업무.md","reason":"위험"}' : '{"summary":"요약"}' })).rejects.toThrow('폴더');
    const controller = new AbortController(); controller.abort(); await expect(buildFolderPlan(detail(), 'snapshot', { signal: controller.signal })).rejects.toThrow('취소');
  });
});
