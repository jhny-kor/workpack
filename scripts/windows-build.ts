import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {discoverCrtDirectory} from './windows-crt';
import {hashFile,verifyReleaseManifest} from './release-metadata';
import {ensureModels} from './ensure-models';
import {ensureBuildRuntime} from './ensure-build-runtime';

if(process.platform!=='win32'||process.arch!=='x64')throw new Error('Windows x64 개발 PC의 x64 Node에서만 설치 파일을 빌드합니다. Mac의 node_modules를 복사하지 말고 Windows에서 npm ci를 실행하세요.');
if(Number(process.versions.node.split('.')[0])<24)throw new Error('빌드 검증에는 Node 24 이상이 필요합니다. 제품 사용자는 Node를 설치하지 않습니다.');
// 모델·라이선스 누락을 긴 빌드/시험보다 먼저 해결합니다. 완비된 경우 네트워크를 사용하지 않습니다.
const offline=process.argv.includes('--offline');
await ensureBuildRuntime({root:process.cwd(),offline});
await ensureModels({root:path.resolve('resources/models'),offline,refresh:process.argv.includes('--refresh-models')});
const position=process.argv.indexOf('--crt-dir');
const crtDirectory=position>=0?process.argv[position+1]:discoverCrtDirectory();
if(!crtDirectory)throw new Error('Visual Studio의 x64 VC CRT를 찾지 못했습니다. C++ 빌드 도구의 재배포 구성요소를 준비하거나 --crt-dir로 정품 CRT 폴더를 지정하세요. 대상 사용자가 아닌 빌드 PC에만 필요합니다.');
const source=path.resolve(crtDirectory),target=path.resolve('resources/windows-crt');
const required=['msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll'];
const names=readdirSync(source).filter(name=>/\.dll$/i.test(name));
if(required.some(name=>!names.some(candidate=>candidate.toLowerCase()===name)))throw new Error('VC CRT에 필수 msvcp140/vcruntime140/vcruntime140_1 x64 DLL이 없습니다.');
mkdirSync(target,{recursive:true});
const files=names.map(name=>{
  const bytes=readFileSync(path.join(source,name));
  if(bytes.length<64||bytes.toString('ascii',0,2)!=='MZ')throw new Error('올바른 CRT PE 파일이 아닙니다.');
  const offset=bytes.readUInt32LE(60);
  if(offset+6>bytes.length||bytes.readUInt32LE(offset)!==0x00004550||bytes.readUInt16LE(offset+4)!==0x8664)throw new Error('CRT DLL이 Windows x64용이 아닙니다.');
  copyFileSync(path.join(source,name),path.join(target,name));
  return {path:name,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
});
writeFileSync(path.join(target,'manifest.json'),JSON.stringify({version:1,target:'win32-x64',files},null,2));
const npmCli=process.env.npm_execpath||path.resolve(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
if(!existsSync(npmCli))throw new Error('npm 실행 경로를 찾지 못했습니다. npm exec -- tsx scripts/windows-build.ts --crt-dir <CRT폴더>로 실행하세요.');
function run(args:string[]){const result=spawnSync(process.execPath,args,{stdio:'inherit',cwd:process.cwd(),env:{...process.env,KORDOC_OFFLINE:'1',...(offline?{WORKPACK_BUILD_OFFLINE:'1'}:{})},timeout:20*60*1000});if(result.status!==0)throw new Error('Windows 빌드 단계가 실패했습니다. 이전 검증 산출물을 새 릴리스로 취급하지 마세요.');}
run([npmCli,'run','typecheck']);run([npmCli,'run','lint']);run([npmCli,'run','build']);run([npmCli,'test']);
run(['node_modules/tsx/dist/cli.mjs','scripts/windows-selfcheck.ts']);
await ensureBuildRuntime({root:process.cwd(),offline});
run(['node_modules/tsx/dist/cli.mjs','scripts/release-metadata.ts','--licenses']);
run(['node_modules/tsx/dist/cli.mjs','scripts/verify-bundle.ts','--release']);
run([npmCli,'exec','--','electron-forge','make','--platform','win32','--arch','x64']);
const output=path.resolve('out/make/squirrel.windows/x64');
const release=await verifyReleaseManifest(path.resolve('out/make'));
const pkg=JSON.parse(readFileSync('package.json','utf8'));
if(release.appVersion!==pkg.version||!release.packagedRuntimeVerified)throw new Error('현재 버전의 동봉 런타임 검증 릴리스 목록이 아닙니다.');
writeFileSync(path.join(output,'빌드검증.json'),JSON.stringify({appVersion:pkg.version,builtAt:new Date().toISOString(),platform:process.platform,arch:process.arch,node:process.versions.node,electron:pkg.devDependencies.electron,lockSha256:(await hashFile(process.cwd(),'package-lock.json')).sha256,crt:files,artifacts:release.artifacts,cleanWindowsAcceptance:'미실행: 별도 VM 또는 두 PC에서 수행해야 함'},null,2));
console.log('설치 EXE 생성·동봉 런타임 검증 완료. 깨끗한 Windows 폐쇄망 인수시험은 별도입니다.');
