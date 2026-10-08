const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const sharpWindowsVersion=require('./package-lock.json').packages['node_modules/@img/sharp-win32-x64'].version;
const sharpWindowsBinary=`node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64-${sharpWindowsVersion}.node`;
function run(script,args=[],options={}){const result=spawnSync(process.execPath,['node_modules/tsx/dist/cli.mjs',script,...args],{cwd:__dirname,stdio:'inherit',...options});if(result.status!==0)throw new Error('릴리스 구성요소 검증에 실패했습니다.');}
function crtFiles(){
  const root=path.join(__dirname,'resources/windows-crt'),manifestPath=path.join(root,'manifest.json');
  if(!fs.existsSync(manifestPath))throw new Error('Windows VC CRT 동봉 파일이 없습니다. scripts/windows-build.ts --crt-dir로 준비하세요.');
  const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
  if(manifest.version!==1||manifest.target!=='win32-x64'||!Array.isArray(manifest.files))throw new Error('VC CRT 동봉 목록이 잘못되었습니다.');
  for(const name of ['msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll'])if(!manifest.files.some(file=>file.path.toLowerCase()===name))throw new Error('필수 VC CRT DLL 누락');
  for(const file of manifest.files){
    if(!/^[a-zA-Z0-9_.-]+\.dll$/.test(file.path))throw new Error('CRT 파일 경로가 잘못되었습니다.');
    const bytes=fs.readFileSync(path.join(root,file.path));
    if(bytes.length!==file.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==file.sha256)throw new Error('CRT 파일 무결성 오류');
  }
  return manifest.files.map(file=>path.join(root,file.path));
}
module.exports={
  // 물리 워커의 외부 require와 네이티브 DLL/WASM 경로를 동일한 unpacked 트리에 둡니다.
  packagerConfig:{asar:{unpackDir:'{dist,node_modules}'},name:'WorkPack',executableName:'WorkPack',appBundleId:'com.jhnykor.workpack',icon:path.join(__dirname,'assets/icons/workpack'),electronZipDir:path.join(__dirname,'out/build-cache/electron-zips'),extraResource:['resources/models','out/release-resources'],
    ignore:[/^\/out(?:\/|$)/,/^\/src(?:\/|$)/,/^\/tests(?:\/|$)/,/^\/docs(?:\/|$)/,/^\/assets(?:\/|$)/,/^\/scripts(?:\/|$)/,/^\/resources(?:\/|$)/,/^\/node_modules\/\.cache/,/^\/\.(?:local-data|omx|omc|git)(?:\/|$)/,/^\/(?:test-results|playwright-report)(?:\/|$)/,/^\/\.document-tests-/,/\.(?:workpack|partial|log)$/i]},
  makers:[{name:'@electron-forge/maker-squirrel',config:{name:'WorkPack',description:'업무 인수인계 프로그램',authors:require('./package.json').author,setupIcon:path.join(__dirname,'assets/icons/workpack.ico'),noMsi:true,noDelta:true}},{name:'@electron-forge/maker-zip',platforms:['darwin','win32']}],
  hooks:{
    prePackage:async(_config,platform,arch)=>{
      if(platform==='darwin'&&(process.platform!=='darwin'||arch!==process.arch))throw new Error('Mac 배포본은 대상 CPU와 같은 Mac에서 네이티브 구성요소를 설치한 뒤 빌드하세요.');
      if(platform==='win32'&&(process.platform!=='win32'||process.arch!=='x64'||arch!=='x64'))throw new Error('Windows x64 설치 파일은 Windows x64에서 npm ci 후 빌드해야 합니다.');
      const preparationArgs=process.env.WORKPACK_BUILD_OFFLINE==='1'?['--offline']:[];
      run('scripts/ensure-build-runtime.ts',preparationArgs);
      run('scripts/ensure-models.ts',preparationArgs);
      run('scripts/release-metadata.ts',['--licenses']);run('scripts/verify-bundle.ts',['--release']);
      if(platform==='win32'){crtFiles();run('scripts/windows-selfcheck.ts');}
    },
    packageAfterExtract:async(_config,buildPath,_electronVersion,platform)=>{if(platform==='win32')for(const source of crtFiles())fs.copyFileSync(source,path.join(buildPath,path.basename(source)));},
    postPackage:async(_config,result)=>{
      if(result.platform==='darwin'){
        for(const output of result.outputPaths){
          const application=path.join(output,'WorkPack.app');
          // 로컬 검증용 ad-hoc 서명입니다. Developer ID 서명·공증 완료를 뜻하지 않습니다.
          for(const args of [['--force','--deep','--sign','-',application],['--verify','--deep','--strict',application]]){
            const signed=spawnSync('/usr/bin/codesign',args,{stdio:'inherit',timeout:240000});
            if(signed.status!==0)throw new Error('Mac 앱 로컬 서명 또는 무결성 검증에 실패했습니다.');
          }
          const resources=path.join(application,'Contents','Resources');
          run('scripts/verify-bundle.ts',['--root',path.join(resources,'models'),'--licenses-root',path.join(resources,'release-resources'),'--release']);
          const smoke=spawnSync(path.join(application,'Contents','MacOS','WorkPack'),[path.join(__dirname,'scripts/windows-runtime.cjs'),application],{cwd:output,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},encoding:'utf8',timeout:240000});
          if(smoke.status!==0)throw new Error('Mac 동봉 런타임 검증에 실패했습니다.');
          const report=JSON.parse(smoke.stdout.trim().split(/\r?\n/).at(-1));
          if(report.ok!==true||report.platform!=='darwin'||report.arch!==result.arch)throw new Error('Mac 동봉 런타임 CPU 검증 결과가 잘못되었습니다.');
          fs.writeFileSync(path.join(output,'런타임검증.json'),JSON.stringify(report,null,2));console.log(smoke.stdout);
        }
        return;
      }
      if(result.platform!=='win32')return;
      for(const output of result.outputPaths){
        const resources=path.join(output,'resources'),unpacked=path.join(resources,'app.asar.unpacked');
        for(const file of ['dist/main/document-worker.cjs','dist/main/embedding-worker.cjs','dist/main/retrieval-worker.cjs','node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node','node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll',sharpWindowsBinary,'node_modules/@hyzyla/pdfium/dist/pdfium.wasm'])if(!fs.existsSync(path.join(unpacked,file)))throw new Error(`설치물 네이티브 구성요소 누락: ${file}`);
        run('scripts/verify-bundle.ts',['--root',path.join(resources,'models'),'--licenses-root',path.join(resources,'release-resources'),'--release']);
        const smoke=spawnSync(path.join(output,'WorkPack.exe'),[path.join(__dirname,'scripts/windows-runtime.cjs'),output],{cwd:output,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},encoding:'utf8',timeout:240000,windowsHide:true});
        if(smoke.status!==0)throw new Error(`동봉 Electron 런타임 검증 실패: ${smoke.stderr||smoke.error?.message||'알 수 없는 오류'}`);
        const report=JSON.parse(smoke.stdout.trim().split(/\r?\n/).at(-1));
        if(report.ok!==true||report.platform!=='win32'||report.arch!=='x64')throw new Error('동봉 런타임 검증 결과가 Windows x64 성공이 아닙니다.');
        fs.writeFileSync(path.join(output,'런타임검증.json'),JSON.stringify(report,null,2));console.log(smoke.stdout);
      }
    },
    postMake:async(_config,results)=>{
      const windows=results.filter(result=>result.platform==='win32');
      if(windows.length)run('scripts/release-metadata.ts',['--artifacts',...windows.flatMap(result=>result.artifacts).filter(file=>/\.(exe|zip)$/i.test(file))]);
      return results;
    }
  }
};
