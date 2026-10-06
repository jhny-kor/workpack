import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type sharpType from 'sharp';

export const ICON_SIZES = [16, 24, 32, 48, 64, 128, 256] as const;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** PNG 이미지를 그대로 보존하는 Windows ICO 컨테이너를 만듭니다. */
export function encodeIco(frames: ReadonlyArray<{ size: number; png: Buffer }>): Buffer {
  if (!frames.length || frames.length > 65535) throw new Error('아이콘 이미지 개수가 올바르지 않습니다.');
  const sizes = new Set<number>();
  const directory = Buffer.alloc(6 + frames.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(frames.length, 4);
  let offset = directory.length;
  frames.forEach(({ size, png }, index) => {
    if (!Number.isInteger(size) || size < 1 || size > 256 || sizes.has(size)) throw new Error('아이콘 크기는 중복 없는 1~256 정수여야 합니다.');
    if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('ascii', 12, 16) !== 'IHDR' || png.readUInt32BE(16) !== size || png.readUInt32BE(20) !== size) throw new Error('아이콘 크기와 정사각형 PNG 정보가 일치하지 않습니다.');
    sizes.add(size);
    const entry = 6 + index * 16;
    directory[entry] = size === 256 ? 0 : size;
    directory[entry + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([directory, ...frames.map(frame => frame.png)]);
}

/** 선택한 원본을 재설계하거나 자르지 않고 배포용 크기로만 변환합니다. */
export async function prepareIcons(root = process.cwd()): Promise<{ ico: string; icns?: string }> {
  const projectRoot = path.resolve(root);
  const require = createRequire(import.meta.url);
  const kordocRequire = createRequire(require.resolve('kordoc'));
  const sharp = kordocRequire('sharp') as typeof sharpType;
  const source = await readFile(path.join(projectRoot, 'public/workpack-icon.png'));
  const metadata = await sharp(source).metadata();
  if (metadata.format !== 'png' || !metadata.width || metadata.width !== metadata.height) throw new Error('public/workpack-icon.png에 정사각형 PNG 원본을 준비하세요.');
  const pngAt = (size: number) => sharp(source).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  const directory = path.join(projectRoot, 'assets/icons');
  await mkdir(directory, { recursive: true });
  const ico = path.join(directory, 'workpack.ico');
  await writeFile(ico, encodeIco(await Promise.all(ICON_SIZES.map(async size => ({ size, png: await pngAt(size) })))));
  if (process.platform !== 'darwin') return { ico };
  const temporary = await mkdtemp(path.join(tmpdir(), 'workpack-icons-'));
  try {
    const iconset = path.join(temporary, 'workpack.iconset');
    await mkdir(iconset);
    for (const size of [16, 32, 128, 256, 512]) {
      await writeFile(path.join(iconset, `icon_${size}x${size}.png`), await pngAt(size));
      await writeFile(path.join(iconset, `icon_${size}x${size}@2x.png`), await pngAt(size * 2));
    }
    const icns = path.join(directory, 'workpack.icns');
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', '-o', icns, iconset]);
    return { ico, icns };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void prepareIcons().then(result => console.log('앱 아이콘 변환 완료:', result)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
