import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {afterEach,describe,it,expect} from 'vitest';
import {findCrtInRoots,isCrtDirectory} from '../scripts/windows-crt';
const roots:string[]=[];
function root(){const r=mkdtempSync(path.join(tmpdir(),'workpack-crt-test-'));roots.push(r);return r;}
function fixture(r:string){mkdirSync(r,{recursive:true});for(const f of ['msvcp140.dll','vcruntime140.dll','vcruntime140_1.dll'])writeFileSync(path.join(r,f),'synthetic');return r;}
afterEach(()=>{for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true});});
describe('Windows 동봉 CRT 경로 탐색',()=>{
  it('필수 런타임 파일이 없으면 후보에서 제외한다',()=>{expect(isCrtDirectory(root())).toBe(false);expect(findCrtInRoots(['/missing/workpack-crt'])).toBeUndefined();});
  it('명시된 CRT 폴더를 찾는다',()=>{const r=fixture(root());expect(findCrtInRoots([r])).toBe(r);});
  it('Visual Studio Redist의 최신 x64 CRT를 선택한다',()=>{const r=root();fixture(path.join(r,'14.9.1','x64','Microsoft.VC143.CRT'));const latest=fixture(path.join(r,'14.40.1','x64','Microsoft.VC143.CRT'));expect(findCrtInRoots([r])).toBe(latest);});
  it('x86 CRT는 선택하지 않는다',()=>{const r=root();fixture(path.join(r,'14.40.1','x86','Microsoft.VC143.CRT'));expect(findCrtInRoots([r])).toBeUndefined();});
});
