import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import type sharpType from 'sharp';
import { encodeIco, ICON_SIZES } from '../scripts/prepare-icons';

const require = createRequire(import.meta.url);
const sharp = createRequire(require.resolve('kordoc'))('sharp') as typeof sharpType;
const pngAt = (size: number) => sharp({ create: { width: size, height: size, channels: 4, background: { r: 22, g: 72, b: 170, alpha: 0.5 } } }).png().toBuffer();

describe('배포용 앱 아이콘', () => {
  it('동봉 원본의 투명 배경과 ICO의 모든 축소 이미지 및 ICNS 구조가 정상이다', async () => {
    const source = await readFile(new URL('../public/workpack-icon.png', import.meta.url));
    const metadata = await sharp(source).metadata();
    expect(metadata.format).toBe('png');
    expect(metadata.width).toBeGreaterThanOrEqual(256);
    expect(metadata.height).toBe(metadata.width);
    expect(metadata.hasAlpha).toBe(true);
    const stats = await sharp(source).stats();
    expect(stats.channels.at(-1)?.min).toBe(0);
    expect(stats.channels.at(-1)?.max).toBe(255);
    const ico = await readFile(new URL('../assets/icons/workpack.ico', import.meta.url));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(ICON_SIZES.length);
    let expectedOffset = 6 + 16 * ICON_SIZES.length;
    for (const [index, size] of ICON_SIZES.entries()) {
      const entry = 6 + index * 16;
      expect(ico[entry] || 256).toBe(size);
      expect(ico[entry + 1] || 256).toBe(size);
      const length = ico.readUInt32LE(entry + 8), offset = ico.readUInt32LE(entry + 12);
      expect(offset).toBe(expectedOffset);
      const png = ico.subarray(offset, offset + length);
      const frame = await sharp(png).metadata();
      expect(frame.format).toBe('png');
      expect([frame.width, frame.height, frame.hasAlpha]).toEqual([size, size, true]);
      const expectedPixels = await sharp(source).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).raw().toBuffer();
      expect(await sharp(png).raw().toBuffer()).toEqual(expectedPixels);
      expectedOffset += length;
    }
    expect(expectedOffset).toBe(ico.length);
    const icns = await readFile(new URL('../assets/icons/workpack.icns', import.meta.url));
    expect(icns.toString('ascii', 0, 4)).toBe('icns');
    expect(icns.readUInt32BE(4)).toBe(icns.length);
    let offset = 8, chunks = 0;
    while (offset < icns.length) {
      const length = icns.readUInt32BE(offset + 4);
      expect(length).toBeGreaterThanOrEqual(8);
      expect(offset + length).toBeLessThanOrEqual(icns.length);
      offset += length;
      chunks += 1;
    }
    expect(offset).toBe(icns.length);
    expect(chunks).toBeGreaterThan(0);
  });
  it('일곱 Windows 크기와 PNG 본문을 손실 없이 ICO에 기록한다', async () => {
    const frames = await Promise.all(ICON_SIZES.map(async size => ({ size, png: await pngAt(size) })));
    const ico = encodeIco(frames);
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(7);
    let offset = 6 + 16 * frames.length;
    for (const [index, frame] of frames.entries()) {
      const entry = 6 + index * 16;
      expect(ico[entry]).toBe(frame.size === 256 ? 0 : frame.size);
      expect(ico[entry + 1]).toBe(ico[entry]);
      expect(ico.readUInt16LE(entry + 4)).toBe(1);
      expect(ico.readUInt16LE(entry + 6)).toBe(32);
      expect(ico.readUInt32LE(entry + 8)).toBe(frame.png.length);
      expect(ico.readUInt32LE(entry + 12)).toBe(offset);
      expect(ico.subarray(offset, offset + frame.png.length)).toEqual(frame.png);
      offset += frame.png.length;
    }
    expect(offset).toBe(ico.length);
  });
  it('빈 목록·중복·범위 밖 크기·잘못된 PNG를 거부한다', async () => {
    const png = await pngAt(16);
    expect(() => encodeIco([])).toThrow();
    expect(() => encodeIco([{ size: 16, png }, { size: 16, png }])).toThrow();
    expect(() => encodeIco([{ size: 257, png }])).toThrow();
    expect(() => encodeIco([{ size: 16.5, png }])).toThrow();
    expect(() => encodeIco([{ size: 32, png }])).toThrow();
    expect(() => encodeIco([{ size: 16, png: Buffer.from('not png') }])).toThrow();
  });
});
