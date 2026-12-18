/**
 * The profile sheet's returns row counts returns per unit of the sheet: per m
 * on a metric sheet, per ft or per US ft on an imperial one. The helper's
 * samples hold up to 24 returns over each metre, which is 7 per foot.
 */
import { describe, expect, it } from 'vitest';
import { buildProfilePdf } from '../src/render/measure/profilePdf';
import { profileInput as input } from './helpers/profileOrientationInput';
import { drawnBoxes } from './helpers/pdfDrawnBoxes';

async function texts(over: Parameters<typeof input>[0]): Promise<string[]> {
  const { boxes } = await drawnBoxes(() => buildProfilePdf(input(over)));
  return boxes.filter((b) => b.page === boxes[0]!.page).map((b) => b.text);
}

describe('returns per unit on the profile sheet', () => {
  it('reads per m on a metric sheet', async () => {
    const t = await texts({});
    expect(t).toContain('Returns per m');
    expect(t).toContain('accepted returns per m,');
    expect(t).toContain('tallest bar 24');
  }, 60_000);

  it('reads per ft and per US ft on imperial sheets', async () => {
    const ft = await texts({ unitSystem: 'imperial' });
    expect(ft).toContain('Returns per ft');
    expect(ft).toContain('accepted returns per ft,');
    expect(ft).toContain('tallest bar 7');
    const us = await texts({ unitSystem: 'imperial', foot: 'us' });
    expect(us).toContain('Returns per US ft');
    expect(us).toContain('tallest bar 7');
    expect(us).not.toContain('Returns per m');
  }, 60_000);
});
