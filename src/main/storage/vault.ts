import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
export function seal(bytes:Uint8Array,key:Uint8Array):Buffer {
  const nonce=randomBytes(12),c=createCipheriv('aes-256-gcm',key,nonce);
  return Buffer.concat([nonce,c.update(bytes),c.final(),c.getAuthTag()]);
}
export function unseal(bytes:Uint8Array,key:Uint8Array):Buffer {
  if(bytes.length<28) throw new Error('암호화 자료가 손상되었습니다.');
  const b=Buffer.from(bytes),c=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
  c.setAuthTag(b.subarray(-16));return Buffer.concat([c.update(b.subarray(12,-16)),c.final()]);
}
export function redact(text:string,secrets:string[]=[]):string {
  let clean=text.replace(/((?:비밀번호|패스워드|암호|(?:개인\s*)?API\s*키|api[_ -]?key|password|token|토큰)\s*[:=]\s*)([^\s,;]+)/gi,'$1[비밀값 가림]');
  for(const secret of secrets.filter(Boolean).sort((a,b)=>b.length-a.length)) {
    // Kordoc Markdown can escape punctuation inside a value (for example A\_B).
    // Match raw and selectively escaped spellings without changing unrelated Markdown.
    const pattern=Array.from(secret,char=>{
      const escaped=char.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
      const punctuation='!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'.includes(char);
      return (punctuation?'(?:\\\\)?':'')+escaped;
    }).join('');
    clean=clean.replace(new RegExp(pattern,'gu'),'[비밀값 가림]');
  }
  return clean;
}
