import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import packageInfo from '../package.json';
import { APP_DEVELOPER, APP_VERSION } from '../src/shared/app-info';

describe('프로그램 개발자 정보', () => {
  it('앱과 Windows 설치 파일에 같은 개발자 정보를 사용한다', () => {
    const require = createRequire(import.meta.url);
    const forge = require('../forge.config.cjs');
    expect(APP_DEVELOPER).toBe('SSIS 김대리');
    expect(APP_VERSION).toBe(packageInfo.version);
    expect(forge.makers[0].config.authors).toBe(APP_DEVELOPER);
    expect(existsSync(forge.packagerConfig.icon + '.ico')).toBe(true);
    expect(existsSync(forge.packagerConfig.icon + '.icns')).toBe(true);
    expect(forge.makers[0].config.setupIcon).toBe(forge.packagerConfig.icon + '.ico');
  });
  it('프로젝트 라이선스와 저작권 고지가 지정한 정보와 일치한다', () => {
    expect(packageInfo.license).toBe('Apache-2.0');
    const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
    expect(lock.packages[''].license).toBe(packageInfo.license);
    const license = readFileSync(new URL('../LICENSE', import.meta.url), 'utf8');
    expect(license).toContain('Version 2.0, January 2004');
    expect(license).toContain('END OF TERMS AND CONDITIONS');
    const notice = readFileSync(new URL('../NOTICE', import.meta.url), 'utf8');
    expect(notice).toContain('Copyright 2026 jhny-kor');
    expect(notice).not.toContain('개발자:');
    expect(notice).not.toContain(APP_DEVELOPER);
    for (const file of ['README.md', 'docs/오프라인_사용설명서.md']) {
      const document = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
      expect(document).not.toContain('개발자:');
      expect(document).not.toContain(APP_DEVELOPER);
    }
  });
});
