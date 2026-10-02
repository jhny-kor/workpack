import {randomUUID} from 'node:crypto';
import path from 'node:path';
import type {PackageOpenRequest} from '../shared/contracts';

// 절대경로는 main에서만 보관합니다. 암호 실패·취소는 요청을 소비하지 않습니다.
export class PackageQueue {
  private requests:{id:string;name:string;path:string}[]=[];
  private selected?:string;
  add(file:string|undefined):PackageOpenRequest|undefined {
    if(!file)return;const resolved=path.resolve(file),existing=this.requests.find(request=>request.path===resolved);
    if(existing)return {id:existing.id,name:existing.name};
    const request={id:randomUUID(),name:path.basename(resolved),path:resolved};this.requests.push(request);return {id:request.id,name:request.name};
  }
  list():PackageOpenRequest[]{return this.requests.map(({id,name})=>({id,name}));}
  select(id?:string):string|null {const request=id?this.requests.find(request=>request.id===id):this.requests[0];if(id&&!request)throw new Error('가져오기 요청이 없거나 취소되었습니다. 파일을 다시 선택하세요.');this.selected=request?.id;return request?.path??null;}
  consume(id?:string){const target=id??this.selected;if(target)this.dismiss(target);this.selected=undefined;}
  dismiss(id:string){this.requests=this.requests.filter(request=>request.id!==id);if(this.selected===id)this.selected=undefined;}
}
