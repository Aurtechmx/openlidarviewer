/**
 * measureHintGeographicRefusal.test.ts
 *
 * On a geographic CRS the panel row and the scene labels refuse a length or an
 * area. The measure bar's running figure must refuse it too, instead of
 * printing degrees as centimetres; the instruction itself stays.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import type { Vec3 } from '../src/render/navMath';
import type { MeasurementKind } from '../src/render/measure/types';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const DRAFTS: Partial<Record<MeasurementKind, Vec3[]>> = {
  polyline: [[0, 0, 0], [0.002, 0, 0]],
  area: [[0, 0, 0], [0.002, 0, 0], [0.002, 0.002, 0]],
  volume: [[0, 0, 0], [0.002, 0, 0], [0.002, 0.002, 0]],
};

async function hintFor(kind: MeasurementKind, geographic: boolean): Promise<string> {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setGeographicCrs(geographic);
  measure.setActive(true);
  measure.setKind(kind);
  for (const p of DRAFTS[kind]!) measure.addPoint(p);
  return (measure as unknown as { _hintEl: { textContent: string } })._hintEl.textContent;
}

describe('the measure bar on a geographic CRS', () => {
  for (const kind of Object.keys(DRAFTS) as MeasurementKind[]) {
    it(`${kind}: no running figure, the instruction stays`, async () => {
      const geo = await hintFor(kind, true);
      expect(geo).toMatch(/press Enter/);
      expect(geo.split(' · ')[0]).not.toMatch(/\d/); // the figure would come before the frame caveat
      // A projected frame still shows the running figure.
      expect((await hintFor(kind, false)).split(' · ')[0]).toMatch(/\d/);
    });
  }
});

describe('the Volume hint on a geographic CRS', () => {
  it('does not promise a cut/fill figure the panel withholds', async () => {
    expect(await hintFor('volume', true)).not.toMatch(/cut\/fill/);
    expect(await hintFor('volume', false)).toMatch(/cut\/fill/);
  });
});
