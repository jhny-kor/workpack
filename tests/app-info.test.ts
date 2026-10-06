import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import packageInfo from '../package.json';
import { APP_DEVELOPER, APP_VERSION } from '../src/shared/app-info';

describe('프로그램 개발자 정보', () => {
  it('앱과 Windows 설치 파일에 같은 개발자 정보를 사용한다', () => {
    const require = createRequire(import.meta.url);
    const forge = require('../forge.config.cjs');
    expect(APP_DEVELOPER).toBe('한국사회보장정보원 김지현');
    expect(APP_VERSION).toBe(packageInfo.version);
    expect(forge.makers[0].config.authors).toBe(APP_DEVELOPER);
  });
});
