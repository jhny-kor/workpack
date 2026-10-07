import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import electron from 'electron';
// 사용자 업무 저장소와 분리합니다. CLI의 기존 공식 로그인만 재사용합니다.
const profile=mkdtempSync(path.join(tmpdir(),'workpack-live-demo-'));
const env:NodeJS.ProcessEnv={...process.env,WORKPACK_TEST_USER_DATA:profile,WORKPACK_DEMO:'1'};delete env.ELECTRON_RUN_AS_NODE;
console.info('실제 구독 연결 데모를 엽니다. 기존 업무 DB와 별도이며, 연결 테스트는 구독 사용량을 소모할 수 있습니다.');
console.info(`데모 임시 프로필: ${profile}`);
const child=spawn(electron as unknown as string,['.'],{stdio:'inherit',env,shell:false});
child.on('error',()=>{console.error('데모 앱을 실행하지 못했습니다.');process.exitCode=1;});
child.on('exit',code=>{process.exitCode=code??1;});
