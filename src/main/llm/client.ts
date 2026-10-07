import https from 'node:https';
import http from 'node:http';
import {readFileSync} from 'node:fs';
import type {AppSettings} from '../../shared/contracts';
import {apiBaseUrl,apiProvider,subscriptionMode} from '../../shared/ai-providers';
export class ApiError extends Error {constructor(message:string,readonly status:number,readonly code?:string){super(message);}}
function apiUrl(settings:AppSettings,endpoint:string){
  let base:URL;try{base=new URL(apiBaseUrl(settings));}catch{throw new Error('AI API 주소가 올바르지 않습니다.');}
  if(!['https:','http:'].includes(base.protocol)||base.username||base.password||base.search||base.hash)throw new Error('HTTP(S) AI API 주소만 사용할 수 있습니다.');
  if(apiProvider(settings)!=='local'&&base.protocol!=='https:'&&!['127.0.0.1','localhost','[::1]'].includes(base.hostname))throw new Error('외부 AI API는 HTTPS 주소를 사용하세요.');
  if(!endpoint||endpoint.startsWith('/')||endpoint.includes('..')||/[?#\\]/.test(endpoint))throw new Error('AI API 경로가 올바르지 않습니다.');
  return new URL(base.toString().replace(/\/+$/,'')+'/'+endpoint);
}
function authorization(settings:AppSettings,key:string):Record<string,string>{
  if(subscriptionMode(settings))throw new Error('구독 연결은 공식 로그인 프로그램을 사용하세요.');
  const provider=apiProvider(settings);
  if(provider!=='local'&&settings.allowExternalAi!==true)throw new Error('외부 AI 전송 안내에 동의한 후 연결하세요.');
  if(!key&&(provider!=='local'||settings.apiProvider===undefined))throw new Error('개인 API 키를 설정하세요.');
  if(key&&/[^\x21-\x7e]/.test(key))throw new Error('API 키 형식이 올바르지 않습니다.');
  if(provider==='anthropic')return {'x-api-key':key,'anthropic-version':'2023-06-01'};
  if(provider==='google')return {'x-goog-api-key':key};
  return key?{Authorization:`Bearer ${key}`} : {};
}
async function request(settings:AppSettings,key:string,endpoint:string,body?:unknown,signal?:AbortSignal,query?:Record<string,string>):Promise<unknown>{
  const u=apiUrl(settings,endpoint),headers=authorization(settings,key);
  for(const [name,value] of Object.entries(query??{}))u.searchParams.set(name,value);
  const text=body===undefined?undefined:JSON.stringify(body);let ca:Buffer|undefined;
  try{ca=settings.caPath?readFileSync(settings.caPath):undefined;}catch{throw new Error('회사 인증서 파일을 읽지 못했습니다.');}
  return new Promise((resolve,reject)=>{
    const req=(u.protocol==='https:'?https:http).request(u,{method:text?'POST':'GET',signal,headers:{...headers,...(text?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(text)}:{})},...(ca?{ca}:{}),rejectUnauthorized:true},res=>{
      const buffers:Buffer[]=[];res.on('data',(b:Buffer)=>buffers.push(b));
      res.on('end',()=>{if(!res.statusCode||res.statusCode>=300){let code:string|undefined;try{const parsed=JSON.parse(Buffer.concat(buffers).toString()),candidate=parsed?.error?.code;if(['unsupported_model','model_not_found','unsupported_endpoint'].includes(candidate))code=candidate;}catch{/* 서버 오류 본문과 비밀값은 반환하거나 기록하지 않습니다. */}reject(new ApiError(res.statusCode===401||res.statusCode===403?'API 키 또는 모델 사용 권한을 확인하세요.':res.statusCode===404?'AI API 경로 또는 모델 지원 여부를 확인하세요.':res.statusCode===429?'AI API 사용량 제한입니다. 잠시 후 다시 시도하세요.':'AI API 요청이 실패했습니다.',res.statusCode??0,code));return;}
        try{const parsed:unknown=JSON.parse(Buffer.concat(buffers).toString());if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error();resolve(parsed);}catch{reject(new Error('AI API 응답 형식이 올바르지 않습니다.'));}});res.on('error',()=>reject(new Error('AI API 응답을 읽지 못했습니다.')));
    });const timeout=setTimeout(()=>{req.destroy();reject(new Error('AI API 응답 시간이 초과되었습니다.'));},60000);req.on('close',()=>clearTimeout(timeout));req.on('error',()=>reject(new Error(signal?.aborted?'작업을 취소했습니다.':'AI API에 연결하지 못했습니다. 주소·네트워크·회사 인증서를 확인하세요.')));if(text)req.write(text);req.end();
  });
}
export async function requestApi(settings:AppSettings,key:string,endpoint:string,body?:unknown,signal?:AbortSignal):Promise<unknown>{return request(settings,key,endpoint,body,signal);}
export async function listModels(settings:AppSettings,key:string,signal?:AbortSignal):Promise<string[]>{
  const provider=apiProvider(settings),models:string[]=[],seen=new Set<string>();let cursor:string|undefined;
  do{
    const query=cursor?{[provider==='google'?'pageToken':'after_id']:cursor}:undefined;
    const r=await request(settings,key,'models',undefined,signal,query) as {data?:{id?:string}[];models?:{name?:string;supportedGenerationMethods?:string[]}[];nextPageToken?:string;has_more?:boolean;last_id?:string};
    if(provider==='google'){
      if(!Array.isArray(r.models))throw new Error('모델 목록 응답 형식이 올바르지 않습니다.');
      models.push(...r.models.filter(m=>!m.supportedGenerationMethods||m.supportedGenerationMethods.includes('generateContent')).map(m=>m.name?.replace(/^models\//,'')).filter((id):id is string=>typeof id==='string'&&!!id));cursor=r.nextPageToken;
    }else{
      if(!Array.isArray(r.data))throw new Error('모델 목록 응답 형식이 올바르지 않습니다.');
      models.push(...r.data.map(m=>m.id).filter((id):id is string=>typeof id==='string'&&!!id));cursor=provider==='anthropic'&&r.has_more?r.last_id:undefined;
      if(provider==='anthropic'&&r.has_more&&!cursor)throw new Error('모델 목록 페이지 응답이 올바르지 않습니다.');
    }
    if(cursor){if(seen.has(cursor))throw new Error('모델 목록 페이지가 반복되었습니다.');seen.add(cursor);}
  }while(cursor);
  return [...new Set(models)];
}
export async function chat(settings:AppSettings,key:string,system:string,user:string,signal?:AbortSignal):Promise<string>{
  const model=settings.model.trim();if(!model)throw new Error('채팅 모델 ID를 입력하세요.');let result:unknown;
  switch(apiProvider(settings)){
    case 'anthropic':{
      const r=await request(settings,key,'messages',{model,system,messages:[{role:'user',content:user}],max_tokens:1800},signal) as {content?:{type?:string;text?:string}[]};
      result=Array.isArray(r.content)?r.content.filter(x=>x.type==='text'&&typeof x.text==='string').map(x=>x.text).join('\n'):undefined;break;
    }
    case 'google':{
      const id=model.replace(/^models\//,'');if(!/^[\w.-]+$/.test(id))throw new Error('Google 모델 ID 형식이 올바르지 않습니다.');
      const r=await request(settings,key,`models/${id}:generateContent`,{systemInstruction:{parts:[{text:system}]},contents:[{role:'user',parts:[{text:user}]}],generationConfig:{maxOutputTokens:1800}},signal) as {candidates?:{content?:{parts?:{text?:string;thought?:boolean}[]}}[]};
      result=r.candidates?.[0]?.content?.parts?.filter(x=>!x.thought&&typeof x.text==='string').map(x=>x.text).join('\n');break;
    }
    default:{
      const local=apiProvider(settings)==='local';
      const r=await request(settings,key,'chat/completions',{model,messages:[{role:'system',content:system},{role:'user',content:user}],...(local?{temperature:0.1,max_tokens:1800}:{max_completion_tokens:1800})},signal) as {choices?:{message?:{content?:string}}[]};result=r.choices?.[0]?.message?.content;
    }
  }
  if(typeof result!=='string'||!result.trim())throw new Error('선택한 AI 모델이 답변을 반환하지 않았습니다.');return result;
}
export async function embeddings(settings:AppSettings,key:string,texts:string[],signal?:AbortSignal){
  if(subscriptionMode(settings)||apiProvider(settings)!=='local')throw new Error('구독·외부 API 연결에서는 동봉 로컬 검색 모델을 선택하세요.');
  if(!settings.embeddingModel)throw new Error('사내 임베딩 모델 ID를 입력하세요.');
  const cfg={...settings,baseUrl:settings.embeddingBaseUrl||settings.baseUrl};
  const r=await requestApi(cfg,key,'embeddings',{model:settings.embeddingModel,input:texts},signal) as {data?:{index:number;embedding:number[]}[]};
  if(!Array.isArray(r.data)||r.data.length!==texts.length)throw new Error('임베딩 응답 개수가 올바르지 않습니다.');
  const vectors=r.data.slice().sort((a,b)=>a.index-b.index).map(r=>r.embedding),dimensions=vectors[0]?.length;
  if(!dimensions||vectors.some((v,i)=>!Array.isArray(v)||v.length!==dimensions||!v.every(Number.isFinite)||r.data!.filter(x=>x.index===i).length!==1))throw new Error('임베딩 차원 또는 숫자 형식이 올바르지 않습니다.');
  return {vectors,dimensions,model:settings.embeddingModel,fingerprint:`internal:${cfg.baseUrl}:${settings.embeddingModel}:${dimensions}`};
}
