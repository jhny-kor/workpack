import {readFileSync,writeFileSync,readdirSync,mkdirSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import path from 'node:path';
const assets=path.resolve('assets'),file=readdirSync(assets).find(n=>n.endsWith('.html'))!;
const source=readFileSync(path.join(assets,file),'utf8');
const data=(html:string,name:string)=>JSON.parse(html.match(new RegExp('<script type="__bundler/'+name+'">([\\s\\S]*?)</script>'))![1]);
type Entry={mime:string;compressed:boolean;data:string};
const unpack=(entry:Entry)=>entry.compressed?gunzipSync(Buffer.from(entry.data,'base64')):Buffer.from(entry.data,'base64');
const manifest=data(source,'manifest') as Record<string,Entry>,ids=data(source,'page_order') as string[];
mkdirSync('assets/design-reference',{recursive:true});mkdirSync('public/fonts',{recursive:true});
for(let i=0;i<ids.length;i++){
  const nested=unpack(manifest[ids[i]]).toString(),nestedManifest=data(nested,'manifest') as Record<string,Entry>;let template=data(nested,'template') as string;
  for(const [id,entry] of Object.entries(nestedManifest)){const bytes=unpack(entry);if(entry.mime.startsWith('font/')){const name=id+'.woff2';writeFileSync(path.join('public/fonts',name),bytes);template=template.split(id).join('/fonts/'+name);}else if(entry.mime==='text/javascript'){template=template.replace(new RegExp('<script src="'+id+'"></script>','g'),'');}}
  template=template.replace(/@font-face\s*\{[^}]*https:\/\/[^}]*\}/g,'');
  writeFileSync(path.join('assets/design-reference',['dashboard','search','onboarding'][i]+'.html'),template);
  if(i===0){const faces=[...template.matchAll(/@font-face\s*\{[^}]*\}/g)].map(m=>m[0]).join('\n');writeFileSync('public/fonts/design-fonts.css',faces);}
}
console.log('승인된 HTML의 화면 참고본과 내장 글꼴을 추출했습니다. 원본은 변경하지 않았습니다.');
