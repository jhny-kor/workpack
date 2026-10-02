import https from 'node:https';
import http from 'node:http';
import {readFileSync} from 'node:fs';
import type {AppSettings} from '../../shared/contracts';
export class ApiError extends Error {constructor(message:string,readonly status:number,readonly code?:string){super(message);}}
export async function requestApi(settings:AppSettings,key:string,endpoint:string,body?:unknown,signal?:AbortSignal):Promise<unknown>{
  let u:URL;try{u=new URL(settings.baseUrl.replace(/\/+$/,'')+'/'+endpoint);}catch{throw new Error('사내 API 주소가 올바르지 않습니다.');}
  if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw new Error('HTTP(S) 사내 API 주소만 사용할 수 있습니다.');
  if(!key)throw new Error('개인 API 키를 설정하세요.');
  if(/[\r\n]/.test(key))throw new Error('API 키 형식이 올바르지 않습니다.');
  const text=body===undefined?undefined:JSON.stringify(body),ca=settings.caPath?readFileSync(settings.caPath):undefined;
  return new Promise((resolve,reject)=>{
    const req=(u.protocol==='https:'?https:http).request(u,{method:text?'POST':'GET',signal,headers:{Authorization:`Bearer ${key}`,...(text?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(text)}:{})},...(ca?{ca}:{}),rejectUnauthorized:true},res=>{
      const buffers:Buffer[]=[];res.on('data',(b:Buffer)=>buffers.push(b));
      res.on('end',()=>{if(!res.statusCode||res.statusCode>=300){let code:string|undefined;try{const parsed=JSON.parse(Buffer.concat(buffers).toString()),candidate=parsed?.error?.code;if(['unsupported_model','model_not_found','unsupported_endpoint'].includes(candidate))code=candidate;}catch{/* 서버 오류 본문은 반환하거나 기록하지 않습니다. */}reject(new ApiError(res.statusCode===401||res.statusCode===403?'API 키 또는 모델 사용 권한을 확인하세요.':res.statusCode===404?'사내 API 경로 또는 모델 지원 여부를 확인하세요.':res.statusCode===429?'사내 API 사용량 제한입니다. 잠시 후 다시 시도하세요.':'사내 API 요청이 실패했습니다.',res.statusCode??0,code));return;}
        try{resolve(JSON.parse(Buffer.concat(buffers).toString()));}catch{reject(new Error('사내 API 응답 형식이 올바르지 않습니다.'));}});res.on('error',()=>reject(new Error('사내 API 응답을 읽지 못했습니다.')));
    });const timeout=setTimeout(()=>{req.destroy();reject(new Error('사내 API 응답 시간이 초과되었습니다.'));},60000);req.on('close',()=>clearTimeout(timeout));req.on('error',()=>reject(new Error(signal?.aborted?'작업을 취소했습니다.':'사내 API에 연결하지 못했습니다. 주소·네트워크·회사 인증서를 확인하세요.')));if(text)req.write(text);req.end();
  });
}
export async function chat(settings:AppSettings,key:string,system:string,user:string,signal?:AbortSignal):Promise<string>{
  if(!settings.model.trim())throw new Error('채팅 모델 ID를 입력하세요.');
  const r=await requestApi(settings,key,'chat/completions',{model:settings.model,messages:[{role:'system',content:system},{role:'user',content:user}],temperature:0.1,max_tokens:1800},signal) as {choices?:{message?:{content?:string}}[]};
  const result=r.choices?.[0]?.message?.content;if(typeof result!=='string'||!result.trim())throw new Error('사내 모델이 답변을 반환하지 않았습니다.');return result;
}
export async function embeddings(settings:AppSettings,key:string,texts:string[],signal?:AbortSignal){
  if(!settings.embeddingModel)throw new Error('사내 임베딩 모델 ID를 입력하세요.');
  const cfg={...settings,baseUrl:settings.embeddingBaseUrl||settings.baseUrl};
  const r=await requestApi(cfg,key,'embeddings',{model:settings.embeddingModel,input:texts},signal) as {data?:{index:number;embedding:number[]}[]};
  if(!Array.isArray(r.data)||r.data.length!==texts.length)throw new Error('임베딩 응답 개수가 올바르지 않습니다.');
  const vectors=r.data.slice().sort((a,b)=>a.index-b.index).map(r=>r.embedding),dimensions=vectors[0]?.length;
  if(!dimensions||vectors.some((v,i)=>!Array.isArray(v)||v.length!==dimensions||!v.every(Number.isFinite)||r.data!.filter(x=>x.index===i).length!==1))throw new Error('임베딩 차원 또는 숫자 형식이 올바르지 않습니다.');
  return {vectors,dimensions,model:settings.embeddingModel,fingerprint:`internal:${cfg.baseUrl}:${settings.embeddingModel}:${dimensions}`};
}
