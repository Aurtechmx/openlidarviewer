import type { Locator } from '@playwright/test';

/** The RGBA values on a 2D canvas, after its width and height. */
export async function pictureOf(canvas: Locator): Promise<Buffer> {
  const text = await canvas.evaluate((c: HTMLCanvasElement) => {
    const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
    let out = `${String(c.width).padStart(6)}${String(c.height).padStart(6)}`;
    for (let i = 0; i < data.length; i += 0x8000) out += String.fromCharCode(...data.subarray(i, i + 0x8000));
    return btoa(out);
  });
  return Buffer.from(text, 'base64');
}

/**
 * Values that differ by more than 64 of 255 levels, or Infinity for two sizes.
 * A browser may draw a canvas on the GPU once and in software the next time,
 * which moves the soft edges of text by up to about 60 levels. Another page
 * differs by more at tens of thousands of values.
 */
export function strongDifferences(a: Buffer, b: Buffer): number {
  if (a.length !== b.length || !a.subarray(0, 12).equals(b.subarray(0, 12))) return Infinity;
  let n = 0;
  for (let i = 12; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 64) n++;
  return n;
}

/** Most strong differences between two drawings of one page. */
export const SAME_PAGE = 50;
