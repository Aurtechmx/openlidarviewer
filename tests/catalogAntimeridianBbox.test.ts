/**
 * Catalog footprints that cross 180°, and STAC bboxes that must be read as
 * stated or not at all.
 */
import { describe, it, expect } from 'vitest';
import { parseFeatureCollection, itemCoverage, itemDistanceKm, searchByBbox } from '../src/io/catalog/planetaryComputer';

function parse(bbox: unknown, geometry: unknown) {
  return parseFeatureCollection({
    type: 'FeatureCollection',
    features: [{
      type: 'Feature', id: 'survey', bbox, geometry, properties: {},
      assets: { data: { href: 'https://example.org/survey.copc.laz' } },
    }],
  });
}

const box = (w: number, e: number, s = -1, n = 1) => [[w, s], [e, s], [e, n], [w, n], [w, s]];

describe('a footprint that crosses 180°', () => {
  const crossing = parse([179, -1, -179, 1], { type: 'Polygon', coordinates: [box(179, -179)] })[0]!;

  it('covers points on both sides of 180° and not Greenwich', () => {
    expect([179.5, -179.5, 180, -180, 0].map((lon) => itemCoverage(crossing, 0, lon)))
      .toEqual(['geometry', 'geometry', 'geometry', 'geometry', 'none']);
  });

  it('counts its edges as inside and stops past them', () => {
    expect(itemCoverage(crossing, 0, 179)).toBe('geometry');
    expect(itemCoverage(crossing, 1, -179.5)).toBe('geometry');
    expect(itemCoverage(crossing, 0, 178.5)).toBe('none');
    expect(itemCoverage(crossing, 0, -178.5)).toBe('none');
    expect(itemCoverage(crossing, 1.5, 179.5)).toBe('none');
  });

  it('leaves a hole that crosses 180° uncovered', () => {
    const holed = parse([178, -2, -178, 2], {
      type: 'Polygon', coordinates: [box(178, -178, -2, 2), box(179.5, -179.5, -0.5, 0.5)],
    })[0]!;
    expect(itemCoverage(holed, 0, 180)).toBe('none');
    expect(itemCoverage(holed, 0, 179.8)).toBe('none');
    expect(itemCoverage(holed, 1.5, 179.8)).toBe('geometry');
    expect(itemCoverage(holed, 0, -178.5)).toBe('geometry');
  });

  it('matches the same area given as two polygons split at 180°', () => {
    const split = parse([179, -1, -179, 1], { type: 'MultiPolygon', coordinates: [[box(179, 180)], [box(-180, -179)]] })[0]!;
    expect([179.5, -179.5, 0].map((lon) => itemCoverage(split, 0, lon))).toEqual(['geometry', 'geometry', 'none']);
  });

  it('leaves an ordinary footprint unchanged', () => {
    const plain = parse([-105, -1, -104, 1], { type: 'Polygon', coordinates: [box(-105, -104)] })[0]!;
    expect([-104.5, 0, -105.5].map((lon) => itemCoverage(plain, 0, lon))).toEqual(['geometry', 'none', 'none']);
  });
});

describe('a STAC bbox', () => {
  it.each([
    [[null, 39, -104, 40]],
    [['-105', 39, -104, 40]],
    [[181, 39, -104, 40]],
    [[-105, 39, 181, 40]],
    [[-105, -91, -104, 40]],
    [[1, 2, 3, 4, 5]],
    [[1, 2, 3]],
    [[-105, 39, -104, Number.NaN]],
  ])('%j gives no item without a geometry', (bbox) => {
    expect(parse(bbox, null)).toEqual([]);
  });

  it('keeps a valid 4-, 6- and 180°-crossing bbox', () => {
    expect(parse([-105, 39, -104, 40], null)[0]!.bbox).toEqual([-105, 39, -104, 40]);
    expect(parse([-105, 39, 1500, -104, 40, 1800], null)[0]!.bbox).toEqual([-105, 39, -104, 40]);
    const crossing = parse([179, -1, -179, 1], null)[0]!;
    expect(crossing.bbox).toEqual([179, -1, -179, 1]);
    expect([179.5, -179.5, 0].map((lon) => itemCoverage(crossing, 0, lon))).toEqual(['extent', 'extent', 'none']);
  });

  it('never matches 50° E from a null west edge', () => {
    const items = parse([null, 39, -104, 40], null);
    expect(items.length === 0 || itemCoverage(items[0]!, 39.5, 50) === 'none').toBe(true);
  });
});

describe('a footprint that disagrees with its extent', () => {
  // A 0.001° tile whose stated geometry lies about 0.78 km east of it.
  const tile = [-105, 39, -104.999, 39.001];
  const beside = parse(tile, { type: 'Polygon', coordinates: [box(-104.9915, -104.9905, 39, 39.001)] })[0]!;

  it('is set aside: the tile is extent only, and nothing outside the extent is covered', () => {
    expect(beside.footprint).toBeUndefined();
    expect(itemCoverage(beside, 39.0005, -104.9995)).toBe('extent');
    expect(itemCoverage(beside, 39.0005, -104.991)).toBe('none');
  });

  it('keeps a footprint rounded just past a small extent, and covers only inside the extent', () => {
    const rounded = parse(tile, { type: 'Polygon', coordinates: [box(-105.00001, -104.99899, 38.99999, 39.00101)] })[0]!;
    expect(rounded.footprint).toBeDefined();
    expect(itemCoverage(rounded, 39.0005, -104.9995)).toBe('geometry');
    expect(itemCoverage(rounded, 39.0005, -105.000005)).toBe('none');
    expect(itemDistanceKm(rounded, 39.0005, -105.000005)).toBeGreaterThan(0);
  });

  it('keeps an overlapping footprint that covers part of the extent', () => {
    const part = parse(tile, { type: 'Polygon', coordinates: [box(-105, -104.9995, 39, 39.001)] })[0]!;
    expect(itemCoverage(part, 39.0005, -104.99975)).toBe('geometry');
    expect(itemCoverage(part, 39.0005, -104.99925)).toBe('none');
  });
});

describe('a wide footprint that does not cross 180°', () => {
  const wide = parse([-120, -10, 120, 10], { type: 'Polygon', coordinates: [box(-120, 120, -10, 10)] })[0]!;

  it('covers the area it draws and not the far side of the globe', () => {
    expect([0, 119, -119, 179, -179].map((lon) => itemCoverage(wide, 0, lon)))
      .toEqual(['geometry', 'geometry', 'geometry', 'none', 'none']);
  });

  it('keeps a hole inside it', () => {
    const holed = parse([-120, -10, 120, 10], { type: 'Polygon', coordinates: [box(-120, 120, -10, 10), box(-1, 1, -1, 1)] })[0]!;
    expect([0, 5].map((lon) => itemCoverage(holed, 0, lon))).toEqual(['none', 'geometry']);
  });
});

describe('a search extent', () => {
  it.each([
    [[181, 39, -104, 40]],
    [[-105, 39, -181, 40]],
    [[-181, 39, -104, 40]],
    [[-105, 39, 181, 40]],
  ])('%j is refused before anything is sent', async (bbox) => {
    let calls = 0;
    const fetcher = (async () => { calls++; return new Response('{}'); }) as unknown as typeof fetch;
    await expect(searchByBbox({ bbox: bbox as [number, number, number, number] }, fetcher)).rejects.toThrow(/WGS84 bounds/);
    expect(calls).toBe(0);
  });

  it('sends a valid extent that crosses 180°', async () => {
    let calls = 0;
    const fetcher = (async () => { calls++; return new Response(JSON.stringify({ type: 'FeatureCollection', features: [] })); }) as unknown as typeof fetch;
    await searchByBbox({ bbox: [179, -1, -179, 1] }, fetcher);
    expect(calls).toBe(1);
  });
});

describe('the distance to a wide footprint', () => {
  // A survey from 120° W to 120° E, 1° S to 1° N, seen from 0.01° south of it.
  const ring = box(-120, 120, -1, 1);
  const ccw = parse([-120, -1, 120, 1], { type: 'Polygon', coordinates: [ring] })[0]!;
  const cw = parse([-120, -1, 120, 1], { type: 'Polygon', coordinates: [[...ring].reverse()] })[0]!;

  it('is the same in both windings and measures the near edge', () => {
    const a = itemDistanceKm(ccw, -1.01, 100);
    const b = itemDistanceKm(cw, -1.01, 100);
    expect(a).toBeCloseTo(b, 9);
    expect(a).toBeGreaterThan(1.0);
    expect(a).toBeLessThan(1.2);
  });
});
