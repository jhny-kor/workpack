import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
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
export function handleSquirrelEvent(argv: string[], executable: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') return false;
  const event = squirrelEvent(argv);
  if (!event) return false;
  if (event === '--squirrel-obsolete') return true;
  const update = path.win32.resolve(path.win32.dirname(executable), '..', 'Update.exe');
  if (!existsSync(update)) throw new Error('설치 관리 프로그램을 찾지 못했습니다.');
  const removing = event === '--squirrel-uninstall';
  if (removing) removeWindowsAssociation();
  // 파일 연결 정책 실패가 바로가기 생성까지 막지 않도록 먼저 처리합니다.
  execFileSync(update, [removing ? '--removeShortcut' : '--createShortcut', path.win32.basename(executable), '--shortcut-locations', 'Desktop,StartMenu'], { timeout: 4000, windowsHide: true, stdio: 'ignore' });
  if (!removing) registerWindowsAssociation(executable);
  return true;
}
