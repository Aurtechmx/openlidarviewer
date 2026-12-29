/**
 * Contour GeoJSON across 180 degrees longitude.
 *
 * A UTM zone 60 scan whose contours run past 180 degrees writes its WGS 84
 * GeoJSON, with lines split at the antimeridian into MultiLineString parts
 * (RFC 7946 section 3.1.9).
 */

import { describe, it, expect } from 'vitest';
import { serializeContours } from '../src/terrain/contour/contourDownload';
import { splitAtAntimeridian } from '../src/geo/antimeridian';
import type { ContourFeatureModel } from '../src/terrain/contour/contourFeatureModel';
import { lonLatMapContext, resolveLocalToLonLat } from '../src/export/lonLatMapper';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

const zone60s: ResolvedCrs = {
  kind: 'projected',
  name: 'WGS 84 / UTM zone 60S',
  epsg: 32760,
  linearUnit: 'metre',
  linearUnitToMetres: 1,
  source: 'las-vlr',
  confidence: 'high',
  userConfirmed: false,
};

// Near Fiji: easting 820 km sits just west of 180 degrees at this northing.
const ORIGIN: [number, number, number] = [800000, 8120000, 0];

function model(coordinates: number[][]): ContourFeatureModel {
  return {
    features: [{ value: 12, isIndex: true, grade: 'solid', meanConfidence: 90, closed: false, coordinates }],
    crs: 'EPSG:32760',
    verticalDatum: null,
    intervalM: 1,
    contourStyle: 'crisp',
    bbox: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
    interpolatedFraction: 0,
    coverageMode: 'full',
    warnings: [],
  } as unknown as ContourFeatureModel;
}

function mapper() {
  const ctx = lonLatMapContext(zone60s, ORIGIN);
  if (!ctx.worldToLonLat) throw new Error('no mapper');
  return ctx.worldToLonLat;
}

function exportGeojson(coords: number[][]) {
  const file = serializeContours(model(coords), 'geojson', { worldOrigin: { x: 0, y: 0, z: 0 }, toLonLat: mapper() });
  return { file, json: JSON.parse(file.content) as { features: Array<{ geometry: { type: string; coordinates: unknown } }>; metadata: Record<string, unknown> } };
}

describe('lon/lat mapper keeps the checked contract and adds a continuous twin', () => {
  it('the checked call gives a longitude inside -180 to 180; the continuous call runs on past 180', () => {
    const r = resolveLocalToLonLat(zone60s, ORIGIN);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const east: [number, number, number] = [50000, 0, 0];
    const checked = r.map(east);
    expect(checked[0]).toBeGreaterThan(-180);
    expect(checked[0]).toBeLessThan(-179);
    const c = r.map.continuous?.(east);
    expect(c?.[0]).toBeCloseTo(checked[0] + 360, 9);
    expect(c?.[0]).toBeGreaterThan(180);
    expect(c?.[0]).toBeLessThan(181);
  });
});

describe('contour GeoJSON across the antimeridian (UTM zone 60S)', () => {
  it('splits a crossing line into a MultiLineString at +180 / -180', () => {
    const { file, json } = exportGeojson([[810000, 8120000], [830000, 8120200], [850000, 8120400]]);
    expect(file.filename).toBe('contours.geojson');
    const g = json.features[0].geometry;
    expect(g.type).toBe('MultiLineString');
    const parts = g.coordinates as number[][][];
    expect(parts).toHaveLength(2);
    const [west, east] = parts;
    expect(west[west.length - 1][0]).toBe(180);
    expect(east[0][0]).toBe(-180);
    expect(east[0][1]).toBeCloseTo(west[west.length - 1][1], 12);
    for (const p of parts.flat()) {
      expect(p[0]).toBeGreaterThanOrEqual(-180);
      expect(p[0]).toBeLessThanOrEqual(180);
      expect(p).toHaveLength(2);
    }
    // The vertices themselves are the converted points, wrapped.
    const toLL = mapper();
    const first = toLL([810000, 8120000, 12]);
    expect(west[0][0]).toBeCloseTo(first[0], 9);
    expect(west[0][1]).toBeCloseTo(first[1], 9);
    const last = toLL.continuous!([850000, 8120400, 12]);
    expect(east[east.length - 1][0]).toBeCloseTo(last[0] - 360, 9);
    expect(east[east.length - 1][1]).toBeCloseTo(last[1], 9);
    expect(String(json.metadata.antimeridianNote)).toContain('1 line(s) cross 180 degrees');
  });

  it('control: a line wholly west of 180 stays one LineString, identical to the checked mapper', () => {
    const coords = [[805000, 8120000], [815000, 8120100]];
    const { json } = exportGeojson(coords);
    const g = json.features[0].geometry;
    expect(g.type).toBe('LineString');
    const toLL = mapper();
    const got = g.coordinates as number[][];
    coords.forEach((c, i) => {
      const want = toLL([c[0], c[1], 12]);
      expect(got[i][0]).toBe(want[0]);
      expect(got[i][1]).toBe(want[1]);
    });
    expect(json.metadata.antimeridianNote).toBeUndefined();
  });

  it('control: a line wholly east of 180 stays one LineString with negative longitudes', () => {
    const { json } = exportGeojson([[840000, 8120000], [850000, 8120100]]);
    const g = json.features[0].geometry;
    expect(g.type).toBe('LineString');
    for (const p of g.coordinates as number[][]) {
      expect(p[0]).toBeLessThan(-179);
      expect(p[0]).toBeGreaterThan(-180);
    }
  });

  it('the DXF of the same crossing contours still keeps the projected coordinates', () => {
    const file = serializeContours(model([[810000, 8120000], [850000, 8120400]]), 'dxf', { worldOrigin: { x: 0, y: 0, z: 0 } });
    expect(file.filename.endsWith('.dxf')).toBe(true);
    expect(file.content).toMatch(/\n\s*850000(\.0+)?\s*\n/);
  });
});

describe('splitAtAntimeridian', () => {
  it("splits a westward crossing (continuous input) with -180 first and +180 second", () => {
    const parts = splitAtAntimeridian([[-179, 10, 5], [-181, 12, 7]]);
    expect(parts).toEqual([
      [[-179, 10, 5], [-180, 11, 6]],
      [[180, 11, 6], [179, 12, 7]],
    ]);
  });

  it('handles two crossings and returns a non-crossing line unchanged', () => {
    const parts = splitAtAntimeridian([[179, 0, 0], [181, 2, 0], [179, 4, 0]]);
    expect(parts).toHaveLength(3);
    expect(parts[1]).toEqual([[-180, 1, 0], [-179, 2, 0], [-180, 3, 0]]);
    const line: [number, number, number][] = [[10, 1, 0], [10, 1, 0], [11, 2, 0]];
    expect(splitAtAntimeridian(line)).toEqual([line]);
  });
});

describe('the proj4 path (NZTM) unwraps the same way', () => {
  const nztm: ResolvedCrs = { ...zone60s, name: 'NZGD2000 / New Zealand Transverse Mercator 2000', epsg: 2193 };
  const o: [number, number, number] = [2150000, 5570000, 0];
  it('keeps longitude continuous past 180 and splits the GeoJSON line', () => {
    const r = resolveLocalToLonLat(nztm, o);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const west = r.map([0, 0, 0]);
    expect(west[0]).toBeLessThan(180);
    const eastC = r.map.continuous!([200000, 0, 0]);
    expect(eastC[0]).toBeGreaterThan(180);
    // proj4 itself wraps; the checked call refuses nothing here but returns a
    // negative longitude, which is why a writer must use the continuous twin.
    expect(r.map([200000, 0, 0])[0]).toBeCloseTo(eastC[0] - 360, 9);
    const ctx = lonLatMapContext(nztm, o);
    const file = serializeContours(
      { ...model([[2150000, 5570000], [2350000, 5570000]]), crs: 'EPSG:2193' } as ContourFeatureModel,
      'geojson',
      { worldOrigin: { x: 0, y: 0, z: 0 }, toLonLat: ctx.worldToLonLat },
    );
    const g = JSON.parse(file.content).features[0].geometry;
    expect(g.type).toBe('MultiLineString');
    expect(g.coordinates[0].at(-1)[0]).toBe(180);
    expect(g.coordinates[1][0][0]).toBe(-180);
  });
});
