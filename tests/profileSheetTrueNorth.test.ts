/**
 * The profile sheet's plan strip states true north under its grid-north arrow,
 * in the export language, when the scan is placed on a CRS with a projection
 * definition. The angle is read at the line's midpoint by the map sheet's rule.
 */
import { describe, expect, it } from 'vitest';
import { buildProfilePdf } from '../src/render/measure/profilePdf';
import { profileSheetExtras } from '../src/app/profileSheetExtras';
import { trueNorthFromGridDeg } from '../src/export/sheetKit/trueNorth';
import type { ProfileChartSample } from '../src/render/measure/types';
import { profileInput as input } from './helpers/profileOrientationInput';
import { drawnBoxes } from './helpers/pdfDrawnBoxes';
import { TRUE_NORTH_2227_DEG, WKT1_2227 } from './helpers/wkt2227';

async function texts(trueNorthDeg: number | null, lang: 'en' | 'es' = 'en'): Promise<string[]> {
  const base = input();
  const extras = { ...base.extras!, plan: { ...base.extras!.plan!, trueNorthDeg } };
  const { boxes } = await drawnBoxes(() => buildProfilePdf(input({ extras, locale: { lang, numberStyle: 'point' } } as never)));
  return boxes.filter((b) => b.page === boxes[0]!.page).map((b) => b.text);
}

describe('true north on the profile sheet plan strip', () => {
  it('prints the angle under Grid N, east or west, in the export language', async () => {
    const east = await texts(0.81);
    expect(east).toContain('Grid N');
    expect(east).toContain('True N 0.81° E of grid N');
    expect(await texts(-1.29)).toContain('True N 1.29° W of grid N');
    expect(await texts(0.81, 'es')).toContain('N verdadero 0.81° al este del N cuadr.');
  }, 60_000);

  it('prints only Grid N without an angle', async () => {
    const t = await texts(null);
    expect(t).toContain('Grid N');
    expect(t.some((s) => s.startsWith('True N'))).toBe(false);
  }, 60_000);
});

describe('the plan strip angle comes from the placed midpoint', () => {
  const line: ProfileChartSample[] = [0, 2, 4, 6, 8, 10].map((d) => ({ distance: d, height: d, count: 1 }));
  async function plan(terrain: object) {
    const m = { id: 'p', kind: 'profile', profileChart: line, points: [[0, 0, 0], [10, 0, 10]] };
    const viewer = {
      clouds: () => ['A'], getCloud: (id: string) => ({ name: 'A.las', id }), layerSourceId: (c: { id: string }) => c.id,
      measure: { getMeasurements: () => [m], unitFrameOf: () => ({ unitToMetres: 1 }) },
      profileSeam: { *sectionChunks() { return { points: { count: 0, chainage: [], height: [], sourceSlot: [], classification: null }, sources: [] }; } },
    };
    const x = await profileSheetExtras(viewer as never, 'p', { profileChart: line, profileCorridorWidthM: 1 } as never, () => terrain as never);
    return x!.plan!;
  }
  const result = { dtm: { horizontalEpsg: 32613 }, model: { features: [] } };

  it('reads the convergence at the midpoint plus the world origin', async () => {
    const p = await plan({ sceneUpAxis: 'z', worldOrigin: { x: 400000, y: 4500000 }, result });
    const want = trueNorthFromGridDeg(32613, 400005, 4500000)!;
    expect(Math.abs(want)).toBeGreaterThan(0.5);
    expect(p.trueNorthDeg).toBeCloseTo(want, 9);
  });

  it('reads the scan WKT on a CRS OLV holds no projection definition for', async () => {
    // The line's midpoint (5, 0) plus this origin is E 6013000, N 2113000 on EPSG:2227.
    const at = { sceneUpAxis: 'z', worldOrigin: { x: 6012995, y: 2113000 }, result: { dtm: { horizontalEpsg: 2227 }, model: { features: [] } } };
    expect(trueNorthFromGridDeg(2227, 6013000, 2113000)).toBeNull();
    const p = await plan({ ...at, horizontalWkt: WKT1_2227 });
    expect(Math.abs(p.trueNorthDeg! - TRUE_NORTH_2227_DEG)).toBeLessThan(1e-6);
    expect((await plan(at)).trueNorthDeg).toBeNull();
  });

  it('states none for an unplaced or Y-up scan', async () => {
    expect((await plan({ sceneUpAxis: 'z', worldOrigin: null, result })).trueNorthDeg).toBeNull();
    expect((await plan({ sceneUpAxis: 'y', worldOrigin: { x: 400000, y: 4500000 }, result })).trueNorthDeg).toBeNull();
  });
});
