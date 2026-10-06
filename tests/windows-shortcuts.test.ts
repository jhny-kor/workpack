import { execFileSync } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { handleSquirrelEvent } from '../scripts/windows-lifecycle';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => '') }));
vi.mock('node:fs', () => ({ existsSync: vi.fn(() => true) }));
const executable = 'C:\\Users\\테스트 사용자\\AppData\\Local\\WorkPack\\app-0.3.1\\WorkPack.exe';
afterEach(() => { vi.mocked(execFileSync).mockReset();vi.mocked(execFileSync).mockReturnValue(''); });
it.each(['--squirrel-install', '--squirrel-updated'])('%s에서 바탕화면·시작 메뉴 바로가기를 명시적으로 생성한다', event => {
  expect(handleSquirrelEvent([executable, event], executable, 'win32')).toBe(true);
  expect(execFileSync).toHaveBeenCalledWith('C:\\Users\\테스트 사용자\\AppData\\Local\\WorkPack\\Update.exe',
    ['--createShortcut', 'WorkPack.exe', '--shortcut-locations', 'Desktop,StartMenu'], expect.any(Object));
});
it('삭제 시 WorkPack의 바탕화면·시작 메뉴 바로가기만 회수한다', () => {
  handleSquirrelEvent([executable, '--squirrel-uninstall'], executable, 'win32');
  expect(execFileSync).toHaveBeenCalledWith('C:\\Users\\테스트 사용자\\AppData\\Local\\WorkPack\\Update.exe',
    ['--removeShortcut', 'WorkPack.exe', '--shortcut-locations', 'Desktop,StartMenu'], expect.any(Object));
});
it('파일 연결 등록이 정책으로 거부돼도 바로가기 생성은 먼저 수행한다', () => {
  vi.mocked(execFileSync).mockImplementation(file => {
    if (String(file).endsWith('reg.exe')) throw new Error('회사 정책으로 거부');
    return '';
  });
  expect(() => handleSquirrelEvent([executable, '--squirrel-install'], executable, 'win32')).toThrow();
  expect(vi.mocked(execFileSync).mock.calls[0][1]).toEqual(['--createShortcut', 'WorkPack.exe', '--shortcut-locations', 'Desktop,StartMenu']);
});
it('obsolete·일반 시작·비Windows에서는 바로가기를 변경하지 않는다', () => {
  handleSquirrelEvent([executable, '--squirrel-obsolete'], executable, 'win32');
  handleSquirrelEvent([executable], executable, 'win32');
  handleSquirrelEvent([executable, '--squirrel-install'], executable, 'darwin');
  expect(execFileSync).not.toHaveBeenCalled();
});
