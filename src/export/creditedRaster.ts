/**
 * creditedRaster.ts: the credit of a map image saved from the Analyse panel.
 *
 * A class mask keeps its pixels and its transparent gaps, and carries the
 * credit in its PNG text only. An image to share has the credit printed in a
 * strip below the map, never over it, and in its text as well. The text says
 * which of the two the file is. Without a credit the file is left as it was.
 */
import { shortCredit } from '../model/sourceCredit';
import { encodePngTextChunks } from './pngTextChunks';

export type RasterKind = 'class-mask' | 'shared-image';

export const RASTER_KIND_TEXT: Readonly<Record<RasterKind, string>> = {
  'class-mask': 'Class mask: one colour per class and transparent gaps, no other marks',
  'shared-image': 'Map image: the credit is printed in a strip below the map',
};

const FONT_PX = 22;
const PAD = 16;
const LINE = 30;
/** Narrowest image a credit is set in; a narrower map keeps its own width inside it. */
const MIN_WIDTH = 640;

/** Break `text` into lines no wider than `room`. */
export function wrapCredit(text: string, room: number, width: (t: string) => number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line === '' ? word : `${line} ${word}`;
    if (line !== '' && width(next) > room) { lines.push(line); line = word; } else line = next;
  }
  return line === '' ? lines : [...lines, line];
}

/** The map with its credits in a strip below it. Throws when it cannot be drawn. */
async function withStrip(png: Blob, credits: readonly string[]): Promise<Blob> {
  const image = await createImageBitmap(png);
  const canvas = document.createElement('canvas');
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('The credit could not be drawn on the image.');
    const font = `${FONT_PX}px system-ui, -apple-system, sans-serif`;
    ctx.font = font;
    const width = Math.max(image.width, MIN_WIDTH);
    const lines = credits.flatMap((c) => wrapCredit(shortCredit(c), width - 2 * PAD, (t) => ctx.measureText(t).width));
    const strip = lines.length * LINE + 2 * PAD;
    canvas.width = width;
    canvas.height = image.height + strip;
    ctx.drawImage(image, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, image.height, width, strip);
    ctx.fillStyle = '#111111';
    ctx.font = font;
    ctx.textBaseline = 'top';
    lines.forEach((l, i) => ctx.fillText(l, PAD, image.height + PAD + i * LINE));
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The image could not be encoded.'))), 'image/png');
    });
  } finally {
    image.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** Give an encoded map PNG the credit its kind carries. */
export async function creditRasterPng(png: Blob, kind: RasterKind, credits: readonly string[]): Promise<Blob> {
  if (credits.length === 0) return png;
  const drawn = kind === 'shared-image' ? await withStrip(png, credits) : png;
  const bytes = encodePngTextChunks(new Uint8Array(await drawn.arrayBuffer()), [
    ...credits.map((text) => ({ keyword: 'olv:source-credit', text })),
    { keyword: 'olv:image-kind', text: RASTER_KIND_TEXT[kind] },
  ]);
  return new Blob([bytes as BlobPart], { type: 'image/png' });
}
