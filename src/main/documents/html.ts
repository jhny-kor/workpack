import { createRequire } from 'node:module';
import type { DOMParser as Parser, Node as HtmlNode, Element as HtmlElement } from '@xmldom/xmldom';
import { DocumentParseError } from './errors';

// Kordoc에 이미 동봉되는 파서를 사용하며 브라우저·스크립트·외부 자원은 실행하지 않습니다.
const kordocRequire = createRequire(createRequire(typeof __filename === 'string' ? __filename : import.meta.url).resolve('kordoc'));
const { DOMParser } = kordocRequire('@xmldom/xmldom') as { DOMParser: typeof Parser };
const markdownRequire = createRequire(kordocRequire.resolve('markdown-it'));
const { decodeHTML } = markdownRequire('entities') as { decodeHTML: (source: string) => string };
const excluded = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'head']);
const blocks = new Set(['address', 'article', 'aside', 'blockquote', 'div', 'dl', 'dt', 'dd', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'header', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'tr', 'ul']);
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const rawTags = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext']);

function hidden(tag: string, attributes: Map<string, string>): boolean {
  return excluded.has(tag) || attributes.has('hidden') || attributes.get('aria-hidden')?.toLowerCase() === 'true' || /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/iu.test(attributes.get('style') ?? '');
}

/** XML DOM이 거부하는 HTML의 생략된 닫는 태그를 글 토큰으로만 복구합니다. */
function recoverText(source: string): string[] {
  const parts: string[] = [];
  const stack: { tag: string; hidden: boolean }[] = [];
  const invisible = () => stack.some(entry => entry.hidden);
  const addText = (value: string) => { if (!invisible()) parts.push(decodeHTML(value).replace(/\s+/gu, ' ')); };
  const close = (index: number) => {
    while (stack.length > index) {
      const entry = stack.pop()!;
      if (!entry.hidden && !invisible()) {
        if (entry.tag === 'td' || entry.tag === 'th') parts.push('\t');
        else if (blocks.has(entry.tag)) parts.push('\n');
      }
    }
  };
  for (let position = 0; position < source.length;) {
    const open = source.indexOf('<', position);
    if (open < 0) { addText(source.slice(position)); break; }
    addText(source.slice(position, open));
    if (source.startsWith('<!--', open)) {
      const end = source.indexOf('-->', open + 4);
      position = end < 0 ? source.length : end + 3;
      continue;
    }
    // 따옴표와 DOCTYPE 내부 선언을 추적하며 외부 엔티티는 해석하지 않습니다.
    let quote = '', depth = 0, end = open + 1;
    const declaration = source[open + 1] === '!';
    for (; end < source.length; end++) {
      const char = source[end];
      if (quote) { if (char === quote) quote = ''; continue; }
      if (char === '"' || char === "'") quote = char;
      else if (declaration && char === '[') depth++;
      else if (declaration && char === ']') depth = Math.max(0, depth - 1);
      else if (char === '>' && depth === 0) break;
    }
    if (end === source.length) break; // 잘린 태그 안의 글은 추측하여 노출하지 않습니다.
    position = end + 1;
    const token = source.slice(open + 1, end);
    if (/^[!?]/u.test(token)) continue;
    const match = token.match(/^\s*(\/?)\s*([a-z][a-z0-9:-]*)\b/iu);
    if (!match) { addText(source.slice(open, position)); continue; }
    const tag = match[2].toLowerCase();
    if (match[1]) {
      const index = stack.map(entry => entry.tag).lastIndexOf(tag);
      if (index >= 0) close(index);
      continue;
    }
    // p/li/표 셀·행의 HTML 선택적 종료만 처리합니다. 숨김 상태는 중첩해서 보존합니다.
    if (tag === 'li' || tag === 'tr' || tag === 'td' || tag === 'th' || blocks.has(tag)) {
      for (let index = stack.length - 1; index >= 0; index--) {
        const previous = stack[index].tag;
        if (previous === 'p' && blocks.has(tag) || previous === 'li' && tag === 'li' || previous === 'tr' && tag === 'tr' || ['td', 'th'].includes(previous) && ['td', 'th', 'tr'].includes(tag)) { close(index); break; }
      }
    }
    const attributes = new Map<string, string>();
    const rest = token.slice(match[0].length);
    for (const attribute of rest.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu)) {
      const name = attribute[1].toLowerCase();
      if (!attributes.has(name)) attributes.set(name, decodeHTML(attribute[2] ?? attribute[3] ?? attribute[4] ?? ''));
    }
    const isHidden = invisible() || hidden(tag, attributes);
    if (!isHidden) {
      if (blocks.has(tag) || tag === 'br') parts.push('\n');
      if (tag === 'img') parts.push(attributes.get('alt') ?? '');
    }
    if (rawTags.has(tag)) {
      if (tag === 'plaintext') { if (!isHidden) addText(source.slice(position)); break; }
      const ending = new RegExp(`</${tag}\\s*>`, 'giu');
      ending.lastIndex = position;
      const rawEnd = ending.exec(source);
      if (!isHidden) addText(source.slice(position, rawEnd?.index ?? source.length));
      position = rawEnd ? ending.lastIndex : source.length;
    } else if (!voidTags.has(tag)) stack.push({ tag, hidden: isHidden });
  }
  close(0);
  return parts;
}

function decode(bytes: Uint8Array): { source: string; encoding: string } {
  let encoding = 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
  else if (!(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)) {
    // 문자 인코딩 선언은 ASCII인 meta 태그에서만 읽습니다. 문서 내용으로 오류를 만들지 않습니다.
    const prefix = Buffer.from(bytes).toString('latin1');
    for (const meta of prefix.matchAll(/<meta\b[^>]*>/giu)) {
      const charset = meta[0].match(/\bcharset\s*=\s*["']?\s*([a-z0-9._-]+)/iu);
      if (charset) { encoding = charset[1].toLowerCase(); break; }
    }
    if (['windows-949', 'windows949', 'cp949', 'ms949', 'ks_c_5601-1987'].includes(encoding)) encoding = 'euc-kr';
  }
  try {
    const decoder = new TextDecoder(encoding, { fatal: true });
    return { source: decoder.decode(bytes).replace(/^\uFEFF/u, ''), encoding: decoder.encoding };
  } catch { throw new DocumentParseError('corrupt'); }
}

/** HTML/HTM의 글만 추출합니다. 링크·이미지 다운로드와 JavaScript 실행은 하지 않습니다. */
export function extractHtml(bytes: Uint8Array): { text: string; encoding: string; warnings: { code: string; message: string }[] } {
  const { source, encoding } = decode(bytes);
  if (!source.trim()) throw new DocumentParseError('empty');
  let malformed = false;
  let document: ReturnType<Parser['parseFromString']> | undefined;
  try {
    document = new DOMParser({ onError: () => { malformed = true; } }).parseFromString(source, 'text/html');
  } catch { malformed = true; }
  const parts: string[] = document ? [] : recoverText(source);
  const stack: { node: HtmlNode; closing?: boolean; pre?: boolean }[] = document ? [{ node: document }] : [];
  while (stack.length) {
    const { node, closing, pre } = stack.pop()!;
    if (node.nodeType === 3 || node.nodeType === 4) {
      parts.push(pre ? node.nodeValue ?? '' : (node.nodeValue ?? '').replace(/\s+/gu, ' '));
      continue;
    }
    if (node.nodeType !== 1 && node.nodeType !== 9) continue;
    const tag = node.nodeType === 1 ? (node as HtmlElement).tagName.toLowerCase() : '';
    if (closing) {
      if (tag === 'td' || tag === 'th') parts.push('\t');
      else if (blocks.has(tag)) parts.push('\n');
      continue;
    }
    if (node.nodeType === 1) {
      const element = node as HtmlElement;
      const attributes = new Map<string, string>();
      for (let index = 0; index < element.attributes.length; index++) {
        const attribute = element.attributes.item(index)!;
        attributes.set(attribute.name.toLowerCase(), attribute.value);
      }
      if (hidden(tag, attributes)) continue;
      if (tag === 'br' || blocks.has(tag)) parts.push('\n');
      if (tag === 'img') parts.push(element.getAttribute('alt') ?? '');
      stack.push({ node, closing: true });
    }
    for (let child = node.lastChild; child; child = child.previousSibling) stack.push({ node: child, pre: pre || tag === 'pre' });
  }
  // Markdown로 보여줄 때 추출된 글이 다시 HTML 태그로 해석되지 않도록 합니다.
  const text = parts.join('').split('\n').map(line => line.replace(/^ +| +$/gu, '').replace(/\t+$/u, '')).join('\n').replace(/\n{3,}/gu, '\n\n').trim().replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
  if (!text) throw new DocumentParseError('empty');
  const warnings = malformed ? [{ code: 'MALFORMED_HTML', message: 'HTML 구조를 복구하여 글을 추출했습니다. 원본과 대조해 주세요.' }] : [];
  return { text, encoding, warnings };
}
