import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdirSync, openSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export interface BuildStepOptions {
  name: string;
  args: string[];
  logDirectory: string;
  root?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface BuildStepResult {
  name: string;
  logPath: string;
  summaryPath: string;
  startedAt: string;
  finishedAt: string;
  exitCode: number | null;
  exitCodeHex?: string;
  signal: NodeJS.Signals | null;
  status: 'passed' | 'failed' | 'timed-out' | 'cancelled' | 'spawn-error' | 'log-error';
  reason: string;
  tail: string;
}

export class BuildStepError extends Error {
  constructor(readonly result: BuildStepResult) {
    super(`Windows 빌드 단계 '${result.name}' 실패: ${result.reason}\n전체 로그: ${result.logPath}\n단계 기록: ${result.summaryPath}`);
    this.name = 'BuildStepError';
  }
}

const TAIL_CHARACTERS = 32_768;
const exitHex = (code: number) => '0x' + (code >>> 0).toString(16).toUpperCase().padStart(8, '0');

function createLog(directory: string, name: string): { fd: number; logPath: string } {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let base = name.normalize('NFKC').replace(/[^\p{L}\p{N}._-]/gu, '-').replace(/^[.-]+|[.-]+$/gu, '').slice(0, 80) || 'step';
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(base)) base = 'step-' + base;
  // A repeated stage gets another file; diagnostic evidence is never overwritten.
  for (let i = 0; i < 100; i++) {
    const logPath = path.join(directory, base + (i ? '-' + (i + 1) : '') + '.log');
    try { return { fd: openSync(logPath, 'wx', 0o600), logPath }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  throw new Error('같은 빌드 단계의 로그가 너무 많습니다. 새로운 빌드 로그 폴더를 사용하세요.');
}

/** Run exactly one Node command. Failure remains a failure; this helper never retries. */
export async function runBuildStep(options: BuildStepOptions): Promise<BuildStepResult> {
  const { name, args, signal } = options;
  const timeoutMs = options.timeoutMs ?? 20 * 60 * 1000;
  if (!name.trim() || !Array.isArray(args) || args.some(arg => typeof arg !== 'string') || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new Error('빌드 단계 이름·명령 인수·제한 시간이 올바르지 않습니다.');
  const root = path.resolve(options.root ?? process.cwd());
  const { fd, logPath } = createLog(path.resolve(root, options.logDirectory), name);
  const summaryPath = logPath + '.json', startedAt = new Date().toISOString();

  return new Promise<BuildStepResult>((resolve, reject) => {
    let child: ChildProcess | undefined, taskkill: ChildProcess | undefined;
    let finished = false, tail = '', spawnError: Error | undefined, logError: Error | undefined;
    let stopped: 'timed-out' | 'cancelled' | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let force: ReturnType<typeof setTimeout> | undefined;
    let drain: ReturnType<typeof setTimeout> | undefined;
    let killerTimeout: ReturnType<typeof setTimeout> | undefined;
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const appendTail = (text: string) => { tail = (tail + text).slice(-TAIL_CHARACTERS); };

    const finish = (code: number | null, terminationSignal: NodeJS.Signals | null) => {
      if (finished) return;
      finished = true;
      for (const timer of [timeout, force, drain, killerTimeout]) if (timer) clearTimeout(timer);
      if (taskkill && taskkill.exitCode === null && taskkill.signalCode === null) taskkill.kill();
      signal?.removeEventListener('abort', abort);
      appendTail(decoders.stdout.end()); appendTail(decoders.stderr.end());
      try { closeSync(fd); } catch (error) { logError ??= error instanceof Error ? error : new Error(String(error)); }
      const status: BuildStepResult['status'] = logError ? 'log-error' : stopped ?? (spawnError ? 'spawn-error' : code === 0 && !terminationSignal ? 'passed' : 'failed');
      const codeText = code === null ? '종료 코드 없음' : `종료 코드 ${code} (${exitHex(code)})`;
      const reason = logError ? `로그 저장 실패: ${logError.message}` : stopped === 'timed-out' ? `제한 시간 ${timeoutMs}ms 초과 · ${codeText}${terminationSignal ? ' · ' + terminationSignal : ''}` : stopped === 'cancelled' ? `작업 취소 · ${codeText}${terminationSignal ? ' · ' + terminationSignal : ''}` : spawnError ? `프로세스 실행 실패: ${spawnError.message}` : `${codeText}${terminationSignal ? ' · 신호 ' + terminationSignal : ''}`;
      const result: BuildStepResult = { name, logPath, summaryPath, startedAt, finishedAt: new Date().toISOString(), exitCode: code, ...(code === null ? {} : { exitCodeHex: exitHex(code) }), signal: terminationSignal, status, reason, tail };
      try { writeFileSync(summaryPath, JSON.stringify(result, null, 2), { flag: 'wx', mode: 0o600 }); }
      catch (error) { result.status = 'log-error'; result.reason = `단계 기록 저장 실패: ${error instanceof Error ? error.message : String(error)}`; }
      if (result.status === 'passed') resolve(result); else reject(new BuildStepError(result));
    };

    const stop = (kind: 'timed-out' | 'cancelled') => {
      if (finished || stopped) return;
      stopped = kind;
      const pid = child?.pid;
      if (!child || !pid) { finish(null, null); return; }
      if (child.exitCode !== null || child.signalCode !== null) {
        // The original PID may have been reused while a descendant retained a pipe.
        child.stdout?.destroy();child.stderr?.destroy();finish(child.exitCode,child.signalCode);return;
      }
      if (process.platform === 'win32') {
        // Only this stage's PID and its descendants. Never terminate unrelated Node processes.
        const taskkillPath = path.join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'taskkill.exe');
        taskkill = spawn(taskkillPath, ['/PID', String(pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
        taskkill.once('error', () => { child?.kill(); });
        taskkill.once('close', code => {
          if (killerTimeout) clearTimeout(killerTimeout);
          if (code !== 0 && child?.exitCode === null && child.signalCode === null) child.kill();
        });
        killerTimeout = setTimeout(() => { taskkill?.kill(); child?.kill(); }, 2_000);
      } else {
        // This child starts its own process group so a timed-out npm subprocess cannot outlive it.
        try { process.kill(-pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
      }
      if (process.platform !== 'win32') force = setTimeout(() => {
        try { process.kill(-pid, 'SIGKILL'); } catch { child?.kill('SIGKILL'); }
      }, 500);
      // A descendant retaining a pipe cannot hold the build indefinitely after cancellation.
      drain = setTimeout(() => { child?.stdout?.destroy(); child?.stderr?.destroy(); child?.unref(); taskkill?.kill(); finish(child?.exitCode ?? null, child?.signalCode ?? null); }, 4_000);
    };
    const abort = () => stop('cancelled');

    const output = (stream: 'stdout' | 'stderr', bytes: Buffer) => {
      if (finished) return;
      appendTail(decoders[stream].write(bytes));
      try {
        for (let offset = 0; offset < bytes.length;) offset += writeSync(fd, bytes, offset, bytes.length - offset);
      } catch (error) { logError = error instanceof Error ? error : new Error(String(error)); stop('cancelled'); }
      const target = stream === 'stdout' ? process.stdout : process.stderr;
      if (!target.write(bytes)) {
        const source = child?.[stream]; source?.pause();
        target.once('drain', () => { if (!finished) source?.resume(); });
      }
    };

    if (signal?.aborted) { stopped = 'cancelled'; finish(null, null); return; }
    try {
      child = spawn(process.execPath, args, { cwd: root, env: options.env ?? process.env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout?.on('data', (bytes: Buffer) => output('stdout', bytes));
      child.stderr?.on('data', (bytes: Buffer) => output('stderr', bytes));
      child.once('error', error => { spawnError = error; });
      child.once('close', (code, terminationSignal) => finish(code, terminationSignal));
      timeout = setTimeout(() => stop('timed-out'), timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    } catch (error) { spawnError = error instanceof Error ? error : new Error(String(error)); finish(null, null); }
  });
}
