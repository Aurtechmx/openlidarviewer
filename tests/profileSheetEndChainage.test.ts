/**
 * profileSheetEndChainage.test.ts: the last chainage of the station band keeps
 * its decimals, and no round chainage beside it touches it.
 */
import { describe, expect, it } from 'vitest';
import { buildProfilePdf } from '../src/render/measure/profilePdf';
import { profileInput as input } from './helpers/profileOrientationInput';
import { drawnBoxes } from './helpers/pdfDrawnBoxes';

/** The least gap between neighbouring chainages of the band's first row, points. */
async function gapAt(lengthM: number): Promise<number> {
  const samples = Array.from({ length: 41 }, (_, i) => ({ distance: (i * lengthM) / 40, height: 100 + Math.sin(i / 6), count: 5 }));
  const { boxes } = await drawnBoxes(() => buildProfilePdf(input({ samples, extras: undefined, deliverable: undefined })));
  const row = boxes.filter((b) => b.page === boxes[0]!.page && /^\d\+\d{3}(\.\d+)?$/.test(b.text));
  const rows = [...new Set(row.map((b) => Math.round(b.y)))].map((y) => row.filter((b) => Math.round(b.y) === y).sort((a, b) => a.x - b.x));
  const band = rows.sort((a, b) => b.length - a.length)[0]!;
  expect(band.length, `${lengthM}`).toBeGreaterThan(2);
  expect(band.at(-1)!.text, `${lengthM}`).toContain('.');
  return Math.min(...band.slice(1).map((b, i) => b.x - band[i]!.right));
}

describe('the end chainage of a profile sheet', () => {
  it('stands clear of the round chainage before it at every line length', async () => {
    for (let i = 0; i < 24; i++) {
      const length = 30.37 + i * 2.83;
      expect(await gapAt(length), `${length.toFixed(2)} m`).toBeGreaterThan(3);
    }
  }, 120_000);
});
