import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {powershellTestArgs,testParallelism} from '../scripts/test-runtime';
import config from '../vitest.config';

describe('Windows 빌드 시험 실행 경계',()=>{
  it('Windows는 단일 워커·파일 순차 실행을 사용하며 시험 격리를 끄지 않는다',()=>{
    expect(testParallelism('win32')).toEqual({maxWorkers:1,fileParallelism:false});
    expect(testParallelism('win32')).not.toHaveProperty('isolate');
  });
  it.each(['darwin','linux'] as const)('%s는 기존 병렬 실행 기본값을 유지한다',platform=>{
    expect(testParallelism(platform)).toEqual({});
  });
  it('일반 npm test와 빌드 검증이 읽는 설정에 플랫폼 옵션을 적용한다',()=>{
    expect(config.test).toMatchObject(testParallelism());
    expect(config.test?.include).toEqual(['tests/**/*.test.ts']);
    const build=readFileSync('scripts/windows-build.ts','utf8');
    expect(build).toContain("await run('04-test',[npmCli,'test'])");
  });
  it('한글 명령을 UTF-16LE로 전달하고 정책 허용은 자식 프로세스에만 한정한다',()=>{
    const source="Write-Output '한글 시험'";
    const args=powershellTestArgs(source);
    expect(args).toEqual(['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')]);
    expect(Buffer.from(args.at(-1)!,'base64').toString('utf16le')).toBe(source);
    expect(args.join(' ')).not.toMatch(/Set-ExecutionPolicy|LocalMachine|CurrentUser|Set-ItemProperty/u);
  });
});
