import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const scriptPath = resolve('scripts/windows-build.ps1');
const scriptBytes = readFileSync(scriptPath);
const availableShells = ['pwsh', ...(process.platform === 'win32' ? ['powershell.exe'] : [])].filter(shell =>
  spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], { timeout: 10_000 }).status === 0);

function execute(shell: string, source: string) {
  const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64')], {
    encoding: 'utf8', timeout: 20_000, env: { ...process.env, WORKPACK_PS_TEST_SCRIPT: scriptPath },
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout.trim()) as Record<string, unknown>;
}

type NpmCall = { arguments: string[]; input: number; output: number; pipe: number };
type ScriptResult = { error: string | null; nodeCalls: number; calls: NpmCall[]; restored: { input: number; output: number; pipe: number; location: boolean } };

function invokeMocked(shell: string, options: string, failure: 'none' | 'dependencies' | 'build' = 'none') {
  // 외부 명령만 함수로 대체합니다. 실제 다운로드·설치·빌드·파일 쓰기는 실행하지 않습니다.
  return execute(shell, `
$ErrorActionPreference = 'Stop'
$env:OS = 'Windows_NT'
$global:workpackNodeCalls = 0
$global:workpackNpmCalls = New-Object 'System.Collections.Generic.List[object]'
function global:node {
    $global:workpackNodeCalls++
    if ($args[0] -ne '-e') { throw 'unexpected node arguments' }
    $global:LASTEXITCODE = 0
}
function global:npm.cmd {
    $captured = @($args | ForEach-Object { [string] $_ })
    $global:workpackNpmCalls.Add([PSCustomObject]@{
        arguments = $captured
        input = [Console]::InputEncoding.CodePage
        output = [Console]::OutputEncoding.CodePage
        pipe = $OutputEncoding.CodePage
    })
    $global:LASTEXITCODE = 0
    if ('${failure}' -eq 'dependencies' -and $captured[0] -eq 'ci') { $global:LASTEXITCODE = 1 }
    if ('${failure}' -eq 'build' -and $captured[1] -eq 'make:windows') { $global:LASTEXITCODE = 1 }
}
function global:Write-Host {}
$initialLocation = (Get-Location).Path
[Console]::InputEncoding = [System.Text.Encoding]::ASCII
[Console]::OutputEncoding = [System.Text.Encoding]::ASCII
$OutputEncoding = [System.Text.Encoding]::ASCII
$caught = $null
try { & $env:WORKPACK_PS_TEST_SCRIPT ${options} } catch { $caught = $_.Exception.Message }
$restored = [PSCustomObject]@{
    input = [Console]::InputEncoding.CodePage
    output = [Console]::OutputEncoding.CodePage
    pipe = $OutputEncoding.CodePage
    location = ((Get-Location).Path -eq $initialLocation)
}
# JSON 결과만 UTF-8로 출력합니다. 위의 복원 여부는 변경 전에 수집합니다.
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[PSCustomObject]@{ error = $caught; nodeCalls = $global:workpackNodeCalls; calls = $global:workpackNpmCalls.ToArray(); restored = $restored } | ConvertTo-Json -Depth 8 -Compress
`) as unknown as ScriptResult;
}

describe('Windows 빌드 진입점 인코딩', () => {
  it('PowerShell 5.1이 한글을 올바르게 읽도록 실제 UTF-8 BOM을 보존한다', () => {
    expect([...scriptBytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const source = new TextDecoder('utf-8', { fatal: true }).decode(scriptBytes);
    expect(source).toContain('설치 파일 검증 또는 생성에 실패했습니다.');
    expect(source).toContain('Windows x64 개발 PC에서 실행하세요.');
    expect(source).not.toContain('\ufffd');
    expect(readFileSync('.gitattributes', 'utf8')).toMatch(/^\*\.ps1 text eol=crlf -working-tree-encoding$/m);
    expect(source).not.toMatch(/\bchcp\b|Set-ItemProperty|Set-WinSystemLocale/);
  });

  describe.each(availableShells)('%s 구문 및 제한된 명령 대체 실행', shell => {
    it('실제 PowerShell 파서로 구문을 검증한다', () => {
      const result = execute(shell, `
$tokens = $null
$errors = $null
$null = [System.Management.Automation.Language.Parser]::ParseFile($env:WORKPACK_PS_TEST_SCRIPT, [ref]$tokens, [ref]$errors)
[PSCustomObject]@{ errorCount = $errors.Count } | ConvertTo-Json -Compress
`);
      expect(result.errorCount).toBe(0);
    });

    it('기본 실행은 모델 다운로드를 별도 중복 실행하지 않고 통합 빌드에 맡긴다', () => {
      const result = invokeMocked(shell, '');
      expect(result.error).toBeNull();
      expect(result.calls.map(call => call.arguments)).toEqual([['ci'], ['run', 'make:windows']]);
      expect(result.calls.every(call => call.input === 65001 && call.output === 65001 && call.pipe === 65001)).toBe(true);
      expect(result.restored).toEqual({ input: 20127, output: 20127, pipe: 20127, location: true });
    });

    it('기존 다운로드 옵션과 공백 포함 CRT 경로를 정확히 전달한다', () => {
      const result = invokeMocked(shell, "-SkipDependencies -DownloadModels -CrtDirectory 'C:\\합성 경로\\CRT'");
      expect(result.error).toBeNull();
      expect(result.calls.map(call => call.arguments)).toEqual([['run', 'make:windows', '--', '--refresh-models', '--crt-dir', 'C:\\합성 경로\\CRT']]);
    });

    it('오프라인 요청을 모델 자동 준비 진입점까지 전달한다', () => {
      const result = invokeMocked(shell, '-SkipDependencies -Offline');
      expect(result.error).toBeNull();
      expect(result.calls.map(call => call.arguments)).toEqual([['run', 'make:windows', '--', '--offline']]);
    });

    it.each(['dependencies', 'build'] as const)('%s 실패 후에도 인코딩과 작업 경로를 복원한다', failure => {
      const result = invokeMocked(shell, '', failure);
      expect(result.error).toBe(failure === 'dependencies' ? '개발 의존성 설치에 실패했습니다.' : '설치 파일 검증 또는 생성에 실패했습니다.');
      expect(result.calls).toHaveLength(failure === 'dependencies' ? 1 : 2);
      expect(result.restored).toEqual({ input: 20127, output: 20127, pipe: 20127, location: true });
    });

    it('서로 충돌하는 옵션은 어떤 외부 명령도 실행하기 전에 거부한다', () => {
      const result = invokeMocked(shell, '-DownloadModels -Offline');
      expect(result.error).toBe('-DownloadModels와 -Offline은 함께 사용할 수 없습니다.');
      expect(result.nodeCalls).toBe(0);
      expect(result.calls).toEqual([]);
      expect(result.restored).toEqual({ input: 20127, output: 20127, pipe: 20127, location: true });
    });
  });
});
