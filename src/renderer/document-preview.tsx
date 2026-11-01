import { Fragment } from 'react';
import { MdText } from './ui';
import './office-handover.css';

interface TableBlock { type: 'table'; headers: string[]; alignment: ('left' | 'right' | 'center' | undefined)[]; rows: string[][]; }
type Block = TableBlock | { type: 'text'; text: string };

/** Parse delimiters before decoding cell text, so an escaped pipe stays in its cell. */
function row(line: string): { cells: string[]; hasDelimiter: boolean } {
  const text = line.trim(), cells: string[] = []; let cell = '', hasDelimiter = false, lastDelimiter = -1;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '\\' && (text[i + 1] === '|' || text[i + 1] === '\\')) { cell += text[++i]; continue; }
    if (char === '|') { cells.push(cell.trim()); cell = ''; hasDelimiter = true; lastDelimiter = i; } else cell += char;
  }
  cells.push(cell.trim());
  if (text.startsWith('|')) cells.shift();
  if (lastDelimiter === text.length - 1) cells.pop();
  return { cells, hasDelimiter };
}

function blocks(text: string): Block[] {
  const lines = text.split(/\r?\n/u), output: Block[] = [], prose: string[] = []; let fence = '';
  const flush = () => { if (prose.length) output.push({ type: 'text', text: prose.splice(0).join('\n') }); };
  for (let i = 0; i < lines.length; i++) {
    const marker = /^\s*(`{3,}|~{3,})/u.exec(lines[i]);
    if (marker) { if (!fence) fence = marker[1]; else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = ''; prose.push(lines[i]); continue; }
    const header = row(lines[i]), divider = row(lines[i + 1] ?? '');
    if (!fence && header.hasDelimiter && header.cells.length > 0 && header.cells.length === divider.cells.length && divider.cells.every(cell => /^:?-{3,}:?$/u.test(cell))) {
      flush();
      const table: TableBlock = { type: 'table', headers: header.cells, alignment: divider.cells.map(cell => cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : cell.startsWith(':') ? 'left' : undefined), rows: [] };
      i++;
      while (i + 1 < lines.length && lines[i + 1].trim() && row(lines[i + 1]).hasDelimiter) table.rows.push(row(lines[++i]).cells);
      output.push(table);
    } else prose.push(lines[i]);
  }
  flush(); return output;
}

/** Decode common Markdown entities as text; React still escapes HTML payloads. */
function cellText(text: string) {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', vert: '|' };
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|vert);/giu, (original, entity: string) => {
    if (entity.startsWith('#')) { const point = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1)); return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : original; }
    return named[entity.toLowerCase()] ?? original;
  });
}

/** Content preview only: this does not simulate Hancom's HWPX page layout. */
export function DocumentPreview({ text, ariaLabel = '인수인계서 내용 미리보기' }: { text: string; ariaLabel?: string }) {
  let tableNumber = 0;
  return <div className="paper office-document-preview office-rich-preview" aria-label={ariaLabel} tabIndex={0}>
    {blocks(text).map((block, index) => {
      if (block.type === 'text') return <MdText className="office-preview-prose" text={block.text} key={index} />;
      const columns = block.rows.reduce((width, cells) => Math.max(width, cells.length), block.headers.length), number = ++tableNumber;
      return <Fragment key={index}><div className="office-preview-table-scroll" role="region" aria-label={'본문 표 ' + number + ' 가로 스크롤'} tabIndex={0}><table aria-label={'본문 표 ' + number}>
        <thead><tr>{Array.from({ length: columns }, (_, column) => <th key={column} scope="col" aria-label={block.headers[column] ? undefined : `제목 없는 ${column >= block.headers.length ? '추가 ' : ''}열 ${column + 1}`} style={{ textAlign: block.alignment[column] }}>{cellText(block.headers[column] ?? '')}</th>)}</tr></thead>
        <tbody>{block.rows.map((cells, rowIndex) => <tr key={rowIndex}>{Array.from({ length: columns }, (_, column) => <td key={column} style={{ textAlign: block.alignment[column] }}>{cellText(cells[column] ?? '')}</td>)}</tr>)}</tbody>
      </table></div>{columns > block.headers.length && <p className="sub office-extra-columns">제목보다 많은 본문 셀을 추가 열로 표시했습니다. 빈 셀도 그대로 유지합니다.</p>}</Fragment>;
    })}
  </div>;
}
