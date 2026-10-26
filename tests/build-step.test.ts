import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { BuildStepError, runBuildStep } from '../scripts/build-step';

const roots: string[] = [];
const fixture = () => { const root = mkdtempSync(path.join(tmpdir(), 'workpack-build-stage-')); roots.push(root); return root; };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('빌드 단계 실행 진단', () => {
  it('실제 Node 명령의 표준 출력·오류를 UTF-8 로그와 현재 콘솔에 남기고 성공 기록을 저장한다', async () => {
    const root = fixture(), stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true), stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const result = await runBuildStep({ name: 'typecheck', args: ['-e', "process.stdout.write('표준 출력\\n');process.stderr.write('표준 오류\\n');"], root, logDirectory: 'out/build-logs/current' });
    expect(result).toMatchObject({ name: 'typecheck', status: 'passed', exitCode: 0, exitCodeHex: '0x00000000', signal: null });
    expect(result.logPath).toBe(path.join(root, 'out', 'build-logs', 'current', 'typecheck.log'));
    const log = readFileSync(result.logPath, 'utf8'); expect(log).toContain('표준 출력\n'); expect(log).toContain('표준 오류\n');
    expect(stdout.mock.calls.map(call => String(call[0])).join('')).toContain('표준 출력'); expect(stderr.mock.calls.map(call => String(call[0])).join('')).toContain('표준 오류');
    expect(JSON.parse(readFileSync(result.summaryPath, 'utf8'))).toEqual(result);
    expect(Number.isFinite(Date.parse(result.startedAt))).toBe(true); expect(Number.isFinite(Date.parse(result.finishedAt))).toBe(true);
  });

  it('실패한 단계의 원래 출력을 보존하고 종료 코드·단계·로그 위치로 실패한다', async () => {
    const root = fixture(); vi.spyOn(process.stdout, 'write').mockImplementation(() => true); vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const caught = await runBuildStep({ name: 'tests', args: ['-e', "process.stdout.write('통과한 시험\\n');process.stderr.write('FAIL synthetic-original-cause\\n');process.exitCode=7;"], root, logDirectory: 'logs', env: { WORKPACK_TEST_SECRET: 'do-not-dump-environment' } }).catch(error => error);
    expect(caught).toBeInstanceOf(BuildStepError);
    const result = (caught as BuildStepError).result;
    expect(result).toMatchObject({ name: 'tests', status: 'failed', exitCode: 7, exitCodeHex: '0x00000007', signal: null });
    expect(result.reason).toContain('7 (0x00000007)'); expect(result.tail).toContain('synthetic-original-cause');
    expect(caught.message).toContain(result.logPath); expect(caught.message).toContain('tests');
    expect(readFileSync(result.logPath, 'utf8')).toContain('FAIL synthetic-original-cause');
    const summary = readFileSync(result.summaryPath, 'utf8'); expect(JSON.parse(summary).status).toBe('failed'); expect(summary).not.toContain('do-not-dump-environment');
  });

  it('호출자가 제외한 부모 환경 변수를 다시 상속하지 않고 명시한 환경만 전달한다', async () => {
    const root = fixture(); vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.stubEnv('FORCE_COLOR', '3'); vi.stubEnv('WORKPACK_PARENT_ENV_CHECK', 'parent-only');
    const env: NodeJS.ProcessEnv = { ...process.env, WORKPACK_CHILD_ENV_CHECK: 'explicit-child' };
    delete env.FORCE_COLOR; delete env.WORKPACK_PARENT_ENV_CHECK;
    const result = await runBuildStep({ name: 'explicit-environment', args: ['-e', "process.stdout.write(JSON.stringify({forceColor:Object.hasOwn(process.env,'FORCE_COLOR'),parent:Object.hasOwn(process.env,'WORKPACK_PARENT_ENV_CHECK'),child:process.env.WORKPACK_CHILD_ENV_CHECK}));"], root, logDirectory: 'logs', env });
    expect(JSON.parse(result.tail)).toEqual({ forceColor: false, parent: false, child: 'explicit-child' });
    expect(process.env.FORCE_COLOR).toBe('3'); expect(process.env.WORKPACK_PARENT_ENV_CHECK).toBe('parent-only');
  });

  it('시간 초과한 자신의 자식 명령을 종료하고 성공으로 처리하지 않는다', async () => {
    const root = fixture(); vi.spyOn(process.stdout, 'write').mockImplementation(() => true); vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const caught = await runBuildStep({ name: 'native-check', args: ['-e', "process.stdout.write('시작한 단계\\n');setInterval(()=>{},1000);"], root, logDirectory: 'logs', timeoutMs: 300 }).catch(error => error);
    expect(caught).toBeInstanceOf(BuildStepError); const result = (caught as BuildStepError).result;
    expect(result.status).toBe('timed-out'); expect(result.reason).toContain('300ms'); expect(result.tail).toContain('시작한 단계');
    expect(JSON.parse(readFileSync(result.summaryPath, 'utf8')).status).toBe('timed-out');
  });

  it('잘못된 작업 경로의 실행 오류도 프로세스 오류와 로그 위치로 보존한다', async () => {
    const root = fixture(), logDirectory = path.join(root, 'logs');
    const caught = await runBuildStep({ name: 'build', args: ['-e', 'process.exit(0)'], root: path.join(root, 'not-present'), logDirectory }).catch(error => error);
    expect(caught).toBeInstanceOf(BuildStepError); const result = (caught as BuildStepError).result;
    expect(result.status).toBe('spawn-error'); expect(result.reason).toContain('ENOENT'); expect(existsSync(result.logPath)).toBe(true); expect(JSON.parse(readFileSync(result.summaryPath, 'utf8')).status).toBe('spawn-error');
  });

  it('이전 단계 로그를 덮어쓰지 않고 메모리에는 제한된 최근 출력만 남긴다', async () => {
    const root = fixture(); vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const first = await runBuildStep({ name: 'tests', args: ['-e', "process.stdout.write('원래 로그');"], root, logDirectory: 'logs' });
    const second = await runBuildStep({ name: 'tests', args: ['-e', "process.stdout.write('START-MARKER'+'.'.repeat(50000)+'END-MARKER');"], root, logDirectory: 'logs' });
    expect(second.logPath).not.toBe(first.logPath); expect(readFileSync(first.logPath, 'utf8')).toBe('원래 로그');
    expect(readFileSync(second.logPath, 'utf8')).toHaveLength(50022); expect(second.tail.length).toBeLessThanOrEqual(32768); expect(second.tail).not.toContain('START-MARKER'); expect(second.tail).toContain('END-MARKER');
  });

  it('분할 전송된 UTF-8 한글도 최근 출력에서 깨뜨리지 않는다', async () => {
    const root = fixture(); vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const result = await runBuildStep({ name: '한글 검사', args: ['-e', "const b=Buffer.from('한글');process.stdout.write(b.subarray(0,1));setTimeout(()=>{process.stdout.write(b.subarray(1));},20);"], root, logDirectory: 'logs' });
    expect(readFileSync(result.logPath, 'utf8')).toBe('한글'); expect(result.tail).toBe('한글');
  });

  it('미리 취소된 단계는 자식 명령을 실행하지 않고 취소 기록만 남긴다', async () => {
    const root = fixture(), controller = new AbortController(), sentinel = path.join(root, 'never-created'); controller.abort();
    const caught = await runBuildStep({ name: 'cancelled', args: ['-e', "require('node:fs').writeFileSync(process.argv[1],'unexpected');", sentinel], root, logDirectory: 'logs', signal: controller.signal }).catch(error => error);
    expect(caught).toBeInstanceOf(BuildStepError); expect((caught as BuildStepError).result.status).toBe('cancelled'); expect(existsSync(sentinel)).toBe(false);
  });

  it('진행 중 취소를 명시적으로 기록하고 명령이 0으로 종료되어도 통과시키지 않는다', async () => {
    const root = fixture(), controller = new AbortController(); vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const running = runBuildStep({ name: 'cancelled-running', args: ['-e', "process.on('SIGTERM',()=>process.exit(0));process.stdout.write('ready');setInterval(()=>{},1000);"], root, logDirectory: 'logs', signal: controller.signal });
    const timer = setTimeout(() => controller.abort(), 300);
    try { const caught = await running.catch(error => error); expect(caught).toBeInstanceOf(BuildStepError); expect((caught as BuildStepError).result.status).toBe('cancelled'); }
    finally { clearTimeout(timer); }
  });
});
