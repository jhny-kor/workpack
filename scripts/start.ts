import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import electron from 'electron';
if(!existsSync('dist/main/app.cjs'))await import('./build-main');
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(electron as unknown as string,['.'],{stdio:'inherit',env});child.on('exit',code=>{process.exitCode=code??1;});
