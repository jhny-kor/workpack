import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export const WORKPACK_PROGID = 'WorkPack.WorkPackage';
const CLASSES = 'HKCU\\Software\\Classes';
export type RegistryOperation = string[];

export function packagePathFromArgs(argv: string[], cwd: string, platform: NodeJS.Platform = process.platform): string | undefined {
  const paths = platform === 'win32' ? path.win32 : path;
  for (const argument of argv.slice(1)) {
    if (argument.startsWith('-') || argument.includes('\0') || argument.length > 32767 || /^\w+:\/\//.test(argument)) continue;
    if (paths.extname(argument).toLowerCase() !== '.workpack') continue;
    return paths.resolve(cwd, argument);
  }
  return undefined;
}

export function associationOperations(executable: string, currentDefault: string | null): RegistryOperation[] {
  const add = (key: string, value: string): RegistryOperation => ['add', `${CLASSES}\\${key}`, '/ve', '/t', 'REG_SZ', '/d', value, '/f'];
  const operations = [
    add(WORKPACK_PROGID, 'WorkPack 업무 패키지'),
    add(`${WORKPACK_PROGID}\\DefaultIcon`, `"${executable}",0`),
    add(`${WORKPACK_PROGID}\\shell\\open\\command`, `"${executable}" "%1"`),
    ['add', `${CLASSES}\\.workpack\\OpenWithProgids`, '/v', WORKPACK_PROGID, '/t', 'REG_SZ', '/d', '', '/f'],
  ];
  // 다른 프로그램의 기본 연결이나 Windows의 UserChoice를 강제로 바꾸지 않습니다.
  if (!currentDefault || currentDefault === WORKPACK_PROGID) operations.push(add('.workpack', WORKPACK_PROGID));
  return operations;
}

export function removalOperations(currentDefault: string | null): RegistryOperation[] {
  const operations = [
    ['delete', `${CLASSES}\\.workpack\\OpenWithProgids`, '/v', WORKPACK_PROGID, '/f'],
    ['delete', `${CLASSES}\\${WORKPACK_PROGID}`, '/f'],
  ];
  if (currentDefault === WORKPACK_PROGID) operations.push(['delete', `${CLASSES}\\.workpack`, '/ve', '/f']);
  return operations;
}

function registryExecutable(): string { return path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'); }
function currentDefault(): string | null {
  try {
    const output = execFileSync(registryExecutable(), ['query', `${CLASSES}\\.workpack`, '/ve'], { encoding: 'utf8', timeout: 1500, windowsHide: true });
    return output.match(/REG_SZ\s+([^\r\n]+)/)?.[1].trim() || null;
  } catch { return null; }
}
export function registerWindowsAssociation(executable: string): void {
  for (const arguments_ of associationOperations(executable, currentDefault())) {
    execFileSync(registryExecutable(), arguments_, { timeout: 1500, windowsHide: true, stdio: 'ignore' });
  }
}
function removeWindowsAssociation(): void {
  for (const arguments_ of removalOperations(currentDefault())) {
    try { execFileSync(registryExecutable(), arguments_, { timeout: 1500, windowsHide: true, stdio: 'ignore' }); }
    catch { /* 존재하지 않는 자기 소유 등록은 이미 회수된 것으로 봅니다. */ }
  }
}

export function squirrelEvent(argv: string[]): string | undefined {
  return argv.find(argument => ['--squirrel-install', '--squirrel-updated', '--squirrel-uninstall', '--squirrel-obsolete'].includes(argument));
}
export interface WindowsShortcutHost {
  desktop: string;
  startMenu: string;
  readShortcutLink(file: string): { target: string; args?: string };
  writeShortcutLink(file: string, operation: 'create' | 'update', options: {
    target: string; args: string; cwd: string; icon: string; iconIndex: number; description: string;
  }): boolean;
  onDiagnostic?(message: string): void;
}

function checkWindowsShortcut(directory: string, update: string, host: WindowsShortcutHost): boolean {
  if (!path.win32.isAbsolute(directory)) throw new Error('바로가기 폴더는 Windows 절대 경로여야 합니다.');
  const file = path.win32.join(directory, 'WorkPack.lnk');
  const present = existsSync(file);
  if (present) {
    // 같은 이름을 사용한 다른 프로그램의 바로가기를 덮어쓰지 않습니다.
    const link = host.readShortcutLink(file);
    const target = path.win32.normalize(link.target).toLowerCase();
    const ownUpdate = target === path.win32.normalize(update).toLowerCase()
      && /^--processStart\s+"?WorkPack\.exe"?(?:\s|$)/i.test(link.args || '');
    const ownExecutable = path.win32.basename(target) === 'workpack.exe'
      && path.win32.dirname(path.win32.dirname(target)) === path.win32.dirname(update).toLowerCase();
    if (!ownUpdate && !ownExecutable) throw new Error(`다른 프로그램의 바로가기여서 변경하지 않았습니다: ${file}`);
  }
  return present;
}

function ensureWindowsShortcuts(executable: string, update: string, host: WindowsShortcutHost): void {
  for (const directory of [host.desktop, host.startMenu]) {
    const present = checkWindowsShortcut(directory, update, host);
    const file = path.win32.join(directory, 'WorkPack.lnk');
    // 업데이트 뒤 이전 버전 폴더가 삭제되어도 아이콘과 작업 폴더가 유효하도록 갱신합니다.
    mkdirSync(directory, { recursive: true });
    if (!host.writeShortcutLink(file, present ? 'update' : 'create', {
      target: update, args: `--processStart "${path.win32.basename(executable)}"`,
      cwd: path.win32.dirname(executable), icon: executable, iconIndex: 0,
      description: 'WorkPack 업무 인수인계 프로그램',
    })) throw new Error(`WorkPack 바로가기를 만들지 못했습니다: ${file}`);
    const written = host.readShortcutLink(file);
    if (path.win32.normalize(written.target).toLowerCase() !== path.win32.normalize(update).toLowerCase()
      || written.args !== `--processStart "${path.win32.basename(executable)}"`) {
      throw new Error(`WorkPack 바로가기 저장 결과가 일치하지 않습니다: ${file}`);
    }
    host.onDiagnostic?.(`WorkPack 바로가기를 ${present ? '복구' : '생성'}했습니다: ${file}`);
  }
}

export function handleSquirrelEvent(argv: string[], executable: string, platform: NodeJS.Platform = process.platform, shortcutHost?: WindowsShortcutHost): boolean {
  if (platform !== 'win32') return false;
  const event = squirrelEvent(argv);
  if (!event) return false;
  if (event === '--squirrel-obsolete') return true;
  const update = path.win32.resolve(path.win32.dirname(executable), '..', 'Update.exe');
  if (!existsSync(update)) throw new Error('설치 관리 프로그램을 찾지 못했습니다.');
  const removing = event === '--squirrel-uninstall';
  if (removing) removeWindowsAssociation();
  if (!removing && shortcutHost) {
    // 설치 관리자도 동명 파일을 덮어쓸 수 있으므로 외부 명령 전에 소유권을 확인합니다.
    for (const directory of [shortcutHost.desktop, shortcutHost.startMenu]) checkWindowsShortcut(directory, update, shortcutHost);
  }
  // 파일 연결 정책 실패가 바로가기 생성까지 막지 않도록 먼저 처리합니다.
  try {
    execFileSync(update, [removing ? '--removeShortcut' : '--createShortcut', path.win32.basename(executable), '--shortcut-locations', 'Desktop,StartMenu'], { timeout: 4000, windowsHide: true, stdio: 'ignore' });
  } catch (error) {
    if (removing || !shortcutHost) throw error;
    shortcutHost.onDiagnostic?.(`설치 관리 프로그램의 바로가기 생성에 실패해 직접 복구합니다: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!removing && shortcutHost) ensureWindowsShortcuts(executable, update, shortcutHost);
  if (!removing) registerWindowsAssociation(executable);
  return true;
}
