/**
 * profileLongCrsName.test.ts: a coordinate system name can be joined by
 * underscores, with no space to break at. It stays inside its cell of the title
 * block and its column of the technical notes, whole, on the Classic profile
 * sheets.
 */
import { describe, expect, it } from 'vitest';
import { buildProfilePdf, type ProfilePdfInput } from '../src/render/measure/profilePdf';
import { drawn, type Line } from './support/drawnLines';

const NAME = 'NAD_1983_NSRS2007_StatePlane_Massachusetts_Mainland_FIPS_2001_Ft_US';
const sheets = (crs: string): Promise<Line[]> => drawn(() => buildProfilePdf({
  name: 'Profile 1', project: 'Site', crs, verticalDatum: 'NAVD88', corridorWidthM: 5, groundPercentile: 25, generatedAt: new Date('2026-01-01T00:00:00Z'), style: 'classic',
  samples: Array.from({ length: 64 }, (_, i) => ({ distance: i * 2, height: 100 + Math.sin(i / 4) * 3, count: 20 })),
} as ProfilePdfInput));

/** The right edges: the title block cell beside the status, and the column beside the remarks. */
const CELL = 1190.55 - 48 - 470 + 235;
const COLUMN = 48 + 250 + 16 + 350;

describe('a coordinate system name without spaces on the Classic profile sheets', () => {
  it('stays in its cell of the title block on every sheet, whole', async () => {
    const lines = await sheets(NAME);
    const pages = [...new Set(lines.map((l) => l.page))];
    for (const page of pages) {
      const on = lines.filter((l) => l.page === page);
      const from = on.findIndex((l) => l.size === 7 && l.text.startsWith('NAD_1983'));
      const cell = on.slice(from).filter((l, i) => i < 2 && l.size === 7);
      expect(cell.map((l) => l.text).join('')).toBe(NAME);
      for (const l of cell) expect(l.right, l.text).toBeLessThanOrEqual(CELL - 7 + 0.01);
    }
  });

  it('stays in its column of the technical notes, whole', async () => {
    const lines = await sheets(NAME);
    const item = lines.findIndex((l) => l.text === 'Horizontal CRS');
    const remark = lines.slice(item).findIndex((l) => l.text.startsWith('Chainage is measured in this frame.'));
    const value = lines.slice(item + 1, item + remark);
    expect(value.map((l) => l.text).join('')).toBe(NAME);
    for (const l of value) expect(l.right, l.text).toBeLessThanOrEqual(COLUMN + 0.01);
  });
});
