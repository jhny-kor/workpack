import {existsSync,readdirSync,statSync} from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const REQUIRED=['msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll'];
export function isCrtDirectory(directory:string):boolean {
  try {return REQUIRED.every(name=>statSync(path.join(directory,name)).isFile());} catch {return false;}
}
export function findCrtInRoots(roots:string[]):string|undefined {
  const inspect=(directory:string):string|undefined=>{
    if(isCrtDirectory(directory))return directory;
    try {
      // Visual Studio의 정식 Redist 하위 폴더만 확인하며 시스템 DLL을 수집하지 않습니다.
      for(const entry of readdirSync(directory,{withFileTypes:true}).filter(e=>e.isDirectory()&&!e.isSymbolicLink()).sort((a,b)=>b.name.localeCompare(a.name,undefined,{numeric:true}))){
        if(/^(?:Microsoft\.VC\d+\.CRT|x64)$/i.test(entry.name)){
          const found=inspect(path.join(directory,entry.name));if(found)return found;
        }else if(/^\d+(?:\.\d+)+$/.test(entry.name)){
          const found=inspect(path.join(directory,entry.name,'x64'));if(found)return found;
        }
      }
    }catch{/* 다음 설치 경로를 확인합니다. */}
    return undefined;
  };
  for(const root of roots){const found=inspect(root);if(found)return found;}
  return undefined;
}
export function discoverCrtDirectory(env:NodeJS.ProcessEnv=process.env):string|undefined {
  const roots=[env.VCToolsRedistDir,env.VCINSTALLDIR?path.join(env.VCINSTALLDIR,'Redist','MSVC'):undefined].filter((s):s is string=>!!s);
  const programFiles=env['ProgramFiles(x86)']||env.ProgramFiles;
  if(programFiles){
    const vswhere=path.join(programFiles,'Microsoft Visual Studio','Installer','vswhere.exe');
    if(existsSync(vswhere)){
      const result=spawnSync(vswhere,['-latest','-products','*','-requires','Microsoft.VisualStudio.Component.VC.Tools.x86.x64','-property','installationPath'],{encoding:'utf8',windowsHide:true});
      if(result.status===0&&result.stdout.trim())roots.push(path.join(result.stdout.trim(),'VC','Redist','MSVC'));
    }
  }
  return findCrtInRoots(roots);
}
