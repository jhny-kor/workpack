import sharp from 'sharp';
import type { WorkStep } from '../../shared/contracts';

const xml = (value: string) => value.replace(/[&<>"']/gu, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]!);

/** All steps stay in the report table. Diagram labels are a short navigation aid. */
export async function handoverFlowImages(steps: WorkStep[], signal?: AbortSignal): Promise<{ images: Record<string, Uint8Array>; markdown: string; warnings: string[] }> {
  const images: Record<string, Uint8Array> = {}, paragraphs: string[] = [], warnings: string[] = [];
  for (let start = 0; start < steps.length; start += 6) {
    if (signal?.aborted) throw new Error('작업을 취소했습니다.');
    const group = steps.slice(start, start + 6), height = group.length * 122 + 34;
    const boxes = group.map((step, index) => {
      const characters = Array.from(step.title.replace(/\s+/gu, ' '));
      const short = characters.slice(0, 44).join('') + (characters.length > 44 ? '…' : '');
      if (characters.length > 44) warnings.push(`흐름도 ${start + index + 1}단계는 짧은 제목으로 표시했습니다. 전체 제목은 수행 절차 표에 있습니다.`);
      const lines = Array.from({ length: Math.ceil(Array.from(short).length / 22) }, (_, line) => Array.from(short).slice(line * 22, (line + 1) * 22).join(''));
      const y = 18 + index * 122;
      return `<rect x="24" y="${y}" width="712" height="86" rx="9" fill="#edf3fe" stroke="#1e4e8c" stroke-width="2"/><text x="44" y="${y + 34}" font-size="22" font-weight="bold" fill="#1e4e8c">${String(start + index + 1).padStart(2, '0')}</text>${lines.map((line, lineIndex) => `<text x="110" y="${y + 32 + lineIndex * 27}" font-size="21" fill="#18212e">${xml(line)}</text>`).join('')}${index < group.length - 1 ? `<path d="M380 ${y + 87} V${y + 114} M370 ${y + 104} L380 ${y + 114} L390 ${y + 104}" stroke="#1e4e8c" stroke-width="3" fill="none"/>` : ''}`;
    }).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="${height}" viewBox="0 0 760 ${height}"><rect width="760" height="${height}" fill="white"/><g font-family="Apple SD Gothic Neo, Malgun Gothic, Noto Sans CJK KR, sans-serif">${boxes}</g></svg>`;
    const name = `workpack-flow-${start / 6 + 1}.png`;
    images[name] = new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
    paragraphs.push(`![업무 흐름도 ${start + 1}~${start + group.length}단계](${name})`);
  }
  return { images, markdown: paragraphs.join('\n\n'), warnings };
}
