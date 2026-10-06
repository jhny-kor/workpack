import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { handleSquirrelEvent, type WindowsShortcutHost } from '../scripts/windows-lifecycle';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => '') }));
vi.mock('node:fs', () => ({ existsSync: vi.fn(() => true), mkdirSync: vi.fn() }));
const executable = 'C:\\Users\\테스트 사용자\\AppData\\Local\\WorkPack\\app-0.3.1\\WorkPack.exe';
afterEach(() => { vi.mocked(execFileSync).mockReset();vi.mocked(execFileSync).mockReturnValue('');vi.mocked(existsSync).mockReset();vi.mocked(existsSync).mockReturnValue(true);vi.mocked(mkdirSync).mockClear(); });
const update = 'C:\\Users\\테스트 사용자\\AppData\\Local\\WorkPack\\Update.exe';
function shortcutHost(): WindowsShortcutHost {
  return {
    desktop: 'C:\\Users\\테스트 사용자\\OneDrive\\Desktop',
    startMenu: 'C:\\Users\\테스트 사용자\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs',
    readShortcutLink: vi.fn(() => ({ target: update, args: '--processStart "WorkPack.exe"' })),
    writeShortcutLink: vi.fn(() => true), onDiagnostic: vi.fn(),
  };
}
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
it.each(['--squirrel-install', '--squirrel-updated'])('%s 성공이어도 누락된 바로가기를 실제 사용자 폴더에 생성한다', event => {
  const host = shortcutHost();
  vi.mocked(existsSync).mockImplementation(file => String(file) === update);
  handleSquirrelEvent([executable, event], executable, 'win32', host);
  expect(host.writeShortcutLink).toHaveBeenCalledTimes(2);
  expect(host.writeShortcutLink).toHaveBeenCalledWith(`${host.desktop}\\WorkPack.lnk`, 'create', {
    target: update, args: '--processStart "WorkPack.exe"',
    cwd: 'C:\\Users\\테스트 사용자\\AppData\\Local\\WorkPack\\app-0.3.1',
    icon: executable, iconIndex: 0, description: 'WorkPack 업무 인수인계 프로그램',
  });
  expect(host.writeShortcutLink).toHaveBeenCalledWith(`${host.startMenu}\\WorkPack.lnk`, 'create', expect.any(Object));
});
it('설치 관리자 실패나 시간 초과는 직접 바로가기를 복구하고 진단을 남긴다', () => {
  const host = shortcutHost();
  vi.mocked(existsSync).mockImplementation(file => String(file) === update);
  vi.mocked(execFileSync).mockImplementation(file => { if (file === update) throw new Error('ETIMEDOUT');return ''; });
  expect(handleSquirrelEvent([executable, '--squirrel-install'], executable, 'win32', host)).toBe(true);
  expect(host.writeShortcutLink).toHaveBeenCalledTimes(2);
  expect(host.onDiagnostic).toHaveBeenCalledWith(expect.stringContaining('ETIMEDOUT'));
});
it('설치 관리자가 만든 정상 바로가기는 중복 생성 대신 현재 버전 아이콘·작업 폴더로 갱신한다', () => {
  const host = shortcutHost();
  handleSquirrelEvent([executable, '--squirrel-install'], executable, 'win32', host);
  expect(host.readShortcutLink).toHaveBeenCalledTimes(6);
  expect(host.writeShortcutLink).toHaveBeenCalledTimes(2);
  expect(host.writeShortcutLink).toHaveBeenCalledWith(`${host.desktop}\\WorkPack.lnk`, 'update', expect.objectContaining({
    target: update, icon: executable, cwd: 'C:\\Users\\테스트 사용자\\AppData\\Local\\WorkPack\\app-0.3.1',
  }));
});
it('기존 앱 버전 실행 파일을 향한 자기 바로가기는 안정적인 Update.exe 대상으로 복구한다', () => {
  const host = shortcutHost();
  vi.mocked(host.readShortcutLink).mockReturnValue({ target: executable.replace('app-0.3.1', 'app-0.3.0') });
  vi.mocked(host.writeShortcutLink).mockImplementation(() => {
    vi.mocked(host.readShortcutLink).mockReturnValue({ target: update, args: '--processStart "WorkPack.exe"' });
    return true;
  });
  handleSquirrelEvent([executable, '--squirrel-updated'], executable, 'win32', host);
  expect(host.writeShortcutLink).toHaveBeenCalledTimes(2);
  expect(host.writeShortcutLink).toHaveBeenCalledWith(`${host.desktop}\\WorkPack.lnk`, 'update', expect.objectContaining({ target: update }));
});
it('다른 프로그램 또는 다른 설치 폴더의 동명 바로가기는 덮어쓰지 않는다', () => {
  const host = shortcutHost();
  vi.mocked(host.readShortcutLink).mockReturnValue({ target: 'D:\\Another\\WorkPack.exe' });
  expect(() => handleSquirrelEvent([executable, '--squirrel-install'], executable, 'win32', host)).toThrow('다른 프로그램');
  expect(host.writeShortcutLink).not.toHaveBeenCalled();
  expect(execFileSync).not.toHaveBeenCalled();
});
it('직접 바로가기 생성 실패는 성공으로 숨기지 않는다', () => {
  const host = shortcutHost();
  vi.mocked(existsSync).mockImplementation(file => String(file) === update);
  vi.mocked(host.writeShortcutLink).mockReturnValue(false);
  expect(() => handleSquirrelEvent([executable, '--squirrel-install'], executable, 'win32', host)).toThrow('바로가기를 만들지 못했습니다');
});
it('바로가기 저장이 성공을 반환해도 실제 읽기 결과가 다르면 오류를 보고한다', () => {
  const host = shortcutHost();
  vi.mocked(existsSync).mockImplementation(file => String(file) === update);
  vi.mocked(host.readShortcutLink).mockReturnValue({ target: update, args: '--wrong' });
  expect(() => handleSquirrelEvent([executable, '--squirrel-install'], executable, 'win32', host)).toThrow('저장 결과가 일치하지 않습니다');
});
it('삭제·obsolete·일반 실행에서는 직접 생성 경로를 사용하지 않는다', () => {
  const host = shortcutHost();
  for (const event of ['--squirrel-uninstall', '--squirrel-obsolete', '']) {
    handleSquirrelEvent([executable, event], executable, 'win32', host);
  }
  expect(host.readShortcutLink).not.toHaveBeenCalled();
  expect(host.writeShortcutLink).not.toHaveBeenCalled();
});
