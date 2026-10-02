import {contextBridge,ipcRenderer,webUtils} from 'electron';
import {WORKPACK_METHODS,type PackageOpenRequest,type WorkPackApi} from '../shared/contracts';
const api={} as WorkPackApi;
for(const method of WORKPACK_METHODS)Object.defineProperty(api,method,{value:(...args:unknown[])=>ipcRenderer.invoke('workpack:invoke',method,args),enumerable:true});
contextBridge.exposeInMainWorld('workpack',Object.freeze(api));
// File 객체는 Electron에서만 실제 디스크 경로로 바꿉니다. 임의 JS Blob에는 경로가 없습니다.
contextBridge.exposeInMainWorld('workpackFiles',Object.freeze({paths:(files:File[])=>files.map(file=>webUtils.getPathForFile(file)).filter(Boolean)}));
contextBridge.exposeInMainWorld('workpackEvents',Object.freeze({onPackageOpen:(callback:(request:PackageOpenRequest)=>void)=>{const listener=(_event:unknown,request:PackageOpenRequest)=>{if(request&&typeof request.id==='string'&&typeof request.name==='string')callback({id:request.id,name:request.name});};ipcRenderer.on('workpack:package-open',listener);return ()=>ipcRenderer.removeListener('workpack:package-open',listener);}}));
