/**
 * profileSheetOrientation.test.ts: the Light and Dark profile sets print in
 * landscape, as before, or in portrait, laid out for the taller page: every
 * page of the set turned, every line of text inside the margins and none
 * drawn over another, and one scale statement for the drawing.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildProfilePdf } from '../src/render/measure/profilePdf';
import { profileInput as input } from './helpers/profileOrientationInput';
import { drawnBoxes, outsideMargins, overlappingText, pageSizes } from './helpers/pdfDrawnBoxes';

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex').slice(0, 16);

/** Every sheet keeps to the page margins; the section's own figures sit inside the drawing's frame. */
const MARGINS = { left: 48, right: 48, bottom: 18 };

describe('profile sheet orientation', () => {
  it('prints landscape when no orientation is given, unchanged', async () => {
    const bytes = await buildProfilePdf(input());
    expect(new Set((await pageSizes(bytes)).map(String))).toEqual(new Set(['1190.55,841.89']));
    expect(sha(bytes)).toBe(LANDSCAPE_A3);
  }, 60_000);

  it('prints landscape for Auto, the shape of a long section', async () => {
    expect(sha(await buildProfilePdf(input({ orientation: 'auto' })))).toBe(LANDSCAPE_A3);
  }, 60_000);

  for (const style of ['light', 'dark'] as const) {
    for (const paper of ['a3', 'tabloid'] as const) for (const orientation of ['portrait', 'landscape'] as const) {
      it(`${style} ${paper} ${orientation}: every page turned, text inside the margins, none overlapping`, async () => {
        const { boxes, result } = await drawnBoxes(() => buildProfilePdf(input({ style, paper, orientation })));
        const [w, h] = paper === 'a3' ? ['841.89', '1190.55'] : ['792', '1224'];
        const want = orientation === 'portrait' ? `${w},${h}` : `${h},${w}`;
        expect(new Set((await pageSizes(result)).map(String))).toEqual(new Set([want]));
        expect(outsideMargins(boxes, MARGINS)).toEqual([]);
        expect(overlappingText(boxes)).toEqual([]);
        // One statement of the scales, read off the one transform the drawing uses.
        expect(boxes.filter((b) => /Vertical exaggeration|Vertical compression/.test(b.text)).length).toBe(1);
      }, 60_000);
    }
  }

  it('keeps Classic on A3 landscape whatever orientation is asked for', async () => {
    const plain = await buildProfilePdf(input({ style: 'classic' }));
    expect(Buffer.from(await buildProfilePdf(input({ style: 'classic', orientation: 'portrait' }))).equals(Buffer.from(plain))).toBe(true);
  }, 60_000);
});

/** Taken when the drawing first ran from margin to margin. */
// The digest of the A3 landscape set. Its notes do not all fit, so the facts lead them on sheet one.
const LANDSCAPE_A3 = '365edc93f26c62c4';
