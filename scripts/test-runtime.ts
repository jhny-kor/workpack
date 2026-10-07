/** Windows 문서·네이티브 시험은 파일별로 순차 실행하고 워커 격리는 유지합니다. */
export function testParallelism(platform: NodeJS.Platform = process.platform) {
  return platform === 'win32' ? { maxWorkers: 1, fileParallelism: false } : {};
}

/** 이 시험용 자식 프로세스만 허용합니다. 사용자·시스템 정책이나 레지스트리는 바꾸지 않습니다. */
export function powershellTestArgs(source: string): string[] {
  return ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64')];
}
