/**
 * lonLatDatumPerPoint.test.ts: each exported point takes the transformation to
 * WGS 84 whose area of use holds it, as PROJ does, so a NAD83 scan that crosses
 * the edge of the Hawaii box (EPSG:1252, a geocentric translation) is moved on
 * one side and left on the other.
 */
import { describe, expect, it } from 'vitest';
import { resolveLocalToLonLat } from '../src/export/lonLatMapper';
import { applyWgs84Transformation, selectWgs84Transformation } from '../src/geo/datumToWgs84';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

const nad83: ResolvedCrs = {
  kind: 'geographic', name: 'NAD83', epsg: 4269, linearUnit: 'metre', linearUnitToMetres: 1,
  source: 'las-vlr', confidence: 'high', userConfirmed: false,
};

describe('per-point datum transformation', () => {
  it('moves a point inside the Hawaii box and leaves one north of it, under the null EPSG:1188, unchanged', () => {
    // Origin inside EPSG:1252 (north edge 25.58); the second point is 0.5 degrees north of it.
    const r = resolveLocalToLonLat(nad83, [-155.5, 25.3, 0]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const inside = r.map([0, 0, 0]);
    const outside = r.map([0, 0.8, 0]);
    const t = selectWgs84Transformation(4269, -155.5, 25.3)!;
    expect(t.epsg).toBe(1252);
    const [lon, lat] = applyWgs84Transformation(t, -155.5, 25.3);
    expect(inside[0]).toBeCloseTo(lon, 12);
    expect(inside[1]).toBeCloseTo(lat, 12);
    expect(selectWgs84Transformation(4269, -155.5, 26.1)?.method).toBe('null');
    expect(outside[0]).toBe(-155.5);
    expect(outside[1]).toBeCloseTo(26.1, 12);
    expect(r.datumCaveat).toContain('EPSG:1252');
    expect(r.datumCaveat).toContain('Each point takes the transformation PROJ selects where it lies');
  });

  it('moves a point inside the box when the origin is outside every box, and says so', () => {
    // (-150, 20) is east of the Hawaii box and south of EPSG:1188; (-152, 20) is inside the Hawaii box.
    expect(selectWgs84Transformation(4269, -150, 20)).toBeNull();
    const r = resolveLocalToLonLat(nad83, [-150, 20, 0]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.map([0, 0, 0]).slice(0, 2)).toEqual([-150, 20]);
    const moved = r.map([-2, 0, 0]);
    const t = selectWgs84Transformation(4269, -152, 20)!;
    expect(t.epsg).toBe(1252);
    const [lon, lat] = applyWgs84Transformation(t, -152, 20);
    expect(moved[0]).toBeCloseTo(lon, 12);
    expect(moved[1]).toBeCloseTo(lat, 12);
    expect(r.datumCaveat).toContain('No EPSG transformation to WGS 84 applies at the scan origin, so positions there are unchanged.');
    expect(r.datumCaveat).toContain('NAD83 to WGS 84 (3) (EPSG:1252, 4 m)');
    expect(r.datumCaveat).toContain('NAD83 to WGS 84 (2) (EPSG:1251, 8 m)');
    expect(r.datumCaveat).toMatch(/^Approximate positions \(up to 8 m\)/);
    expect(r.datumCaveat).not.toContain('no NAD83 to WGS 84 transformation was applied');
  });
});
