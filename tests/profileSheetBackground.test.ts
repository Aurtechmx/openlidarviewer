/**
 * profileSheetBackground.test.ts: the Light profile set prints on its tinted
 * paper by default, on a white page when asked, and with lines only when
 * asked. Dark keeps its own page.
 */
import { describe, expect, it } from 'vitest';
import { buildProfilePdf } from '../src/render/measure/profilePdf';
import { profilePalette } from '../src/render/measure/profileSheetPalette';
import { drawnBoxes } from './helpers/pdfDrawnBoxes';
import { profileInput } from './helpers/profileOrientationInput';

/** Rectangles that cover a whole page: the paper fill. */
async function pageFills(over: Parameters<typeof profileInput>[0]): Promise<number> {
  const { rects } = await drawnBoxes(() => buildProfilePdf(profileInput(over)));
  return rects.filter((r) => !r.image && r.x <= 0 && r.y <= 0 && r.w >= r.page.getWidth() && r.h >= r.page.getHeight()).length;
}

describe('profile sheet background', () => {
  it('fills every page with the tinted paper by default', async () => {
    expect(await pageFills({ style: 'light' })).toBeGreaterThan(0);
  }, 120_000);

  it('fills no page on White or White, lines only', async () => {
    expect(await pageFills({ style: 'light', background: 'white' })).toBe(0);
    expect(await pageFills({ style: 'light', background: 'white-lines' })).toBe(0);
  }, 120_000);

  it('leaves the ground, band and relief unfilled with lines only', () => {
    const p = profilePalette('light', 'white-lines');
    expect([p.paper, p.earth, p.base]).toEqual([[1, 1, 1], [1, 1, 1], [1, 1, 1]]);
    expect(p.reliefOff).toBe(true);
    expect(profilePalette('light', 'white').earth).toEqual(profilePalette('light').earth);
  });

  it('keeps the Dark page whatever background is asked', () => {
    expect(profilePalette('dark', 'white')).toBe(profilePalette('dark'));
  });
});
