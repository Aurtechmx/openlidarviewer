/**
 * placeCheck.test.ts: whether the points can be where a code puts them is
 * judged by at most 4,096 of them. An organised scan repeats its rows in every
 * column, and rows without a return are 0 0 0, so a sample at an even step can
 * read one row only. When a reprojection is refused, the reason given is the
 * one that holds for most of the points outside the zone.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFull } from '../src/convert/decodeFull';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { reprojectPlaceProblem } from '../src/convert/reproject';
import type { ConvertOptions, ConvertReport } from '../src/convert/types';
import { mostlyDegrees } from '../src/io/possibleDegrees';
import { checkSampleIndices } from '../src/io/strideSample';
import type { PointCloud } from '../src/model/PointCloud';
import { geoKeysOf, placedLas, type GeoKeyList, type Place3 } from './helpers/placedLas';

const NO_RETURN: Place3 = [0, 0, 0];
/** UTM zone 12N: the first one is at 111.5 W, 40.5 N. */
const inZone = (row: number, column: number): Place3 => [457632.99 + column * 0.1, 4483374.79 + row * 0.1, 100 + row];
/** The same place in US survey feet of the State Plane zone, which is no place in UTM zone 12N. */
const inFeet = (row: number, column: number): Place3 => [1_560_000 + column * 0.3, 7_430_000 + row * 0.3, 330 + row];

/** A scan written column by column, `rows` points in each. */
const organised = (columns: number, rows: number, at: (row: number, column: number) => Place3): Place3[] =>
  Array.from({ length: columns * rows }, (_, i) => at(i % rows, Math.floor(i / rows)));
const open = (points: readonly Place3[], keys: GeoKeyList): Promise<PointCloud> =>
  decodeFull(placedLas(points, { keys }, 0.01).slice().buffer as ArrayBuffer, 'scan.las');
const UTM: GeoKeyList = [[1024, 1], [3072, 32612], [3076, 9001], [4099, 9001]];
/** A geographic code in the projected key and no unit: only the values say whether x and y are degrees. */
const CODE_IN_THE_WRONG_KEY: GeoKeyList = [[1024, 1], [3072, 4326], [4099, 9001]];

const refusalOf = (report: ConvertReport): string | null => report.log.find((l) => l.level === 'error')?.message ?? null;
const moveTo = (cloud: PointCloud, targetEpsg: number, extra: Partial<ConvertOptions> = {}) =>
  convertCloud(cloud, { format: 'las', crsMode: 'reproject', targetEpsg, allowSpectralLoss: true, ...extra });
const placesOf = async (bytes: Uint8Array): Promise<[number, number, number][]> => {
  const copy = await decodeFull(bytes.slice().buffer as ArrayBuffer, 'copy.las');
  return Array.from({ length: copy.pointCount }, (_, i) => { const p: [number, number, number] = [0, 0, 0]; copy.worldXYZ(i, p); return p; });
};

/** Columns, rows, and the rows filled with the other kind of point. A sample taken at an even step reads only from these rows. */
const LAYOUTS: readonly (readonly [number, number, readonly number[]])[] = [
  [4096, 8, [0]], [4096, 16, [0, 1, 2, 3]], [8192, 10, [0, 1]], [2048, 16, [0, 8]],
];

describe('an organised scan with some rows of 0 0 0', () => {
  it.each(LAYOUTS)('%i columns of %i rows: the rows %j without a return do not stop a scan in its zone', async (columns, rows, empty) => {
    const points = organised(columns, rows, (row, column) => (empty.includes(row) ? NO_RETURN : inZone(row, column)));
    const { file, report } = moveTo(await open(points, UTM), 4326);
    expect(refusalOf(report)).toBeNull();
    const places = await placesOf(file!.bytes);
    expect(places).toHaveLength(points.length);
    const first = points.findIndex((p) => p !== NO_RETURN);
    expect(places[first]![0]).toBeCloseTo(-111.5, 4);
    expect(places[first]![1]).toBeCloseTo(40.5, 4);
  });

  it.each(LAYOUTS)('%i columns of %i rows: the rows %j that fit the zone do not let a scan outside it through', async (columns, rows, fitting) => {
    for (const other of [() => NO_RETURN, inFeet]) {
      const { file, report } = moveTo(await open(organised(columns, rows, (row, column) => (fitting.includes(row) ? inZone(row, column) : other(row, column))), UTM), 4326);
      expect(file).toBeNull();
      expect(refusalOf(report)).toMatch(/^Reproject refused: Easting \d+(\.\d+)?(, northing 0)? is outside the UTM grid range/);
    }
  });

  it.each(LAYOUTS)('%i columns of %i rows: the rows %j of zeros do not make metres longitude and latitude', async (columns, rows, empty) => {
    const metres = await open(organised(columns, rows, (row, column) => (empty.includes(row) ? NO_RETURN : inZone(row, column))), CODE_IN_THE_WRONG_KEY);
    // The code is only the base of a projection that the record does not name, so the copy states no code for the coordinates.
    const kept = convertCloud(metres, { format: 'las', crsMode: 'keep', allowSpectralLoss: true }).file!;
    expect(geoKeysOf(kept.bytes)).toEqual([[1024, 32767], [4099, 9001]]);
    // As the code of the coordinates it is refused.
    const { file, report } = moveTo(metres, 32612, { sourceEpsg: 4326 });
    expect(file).toBeNull();
    expect(refusalOf(report)).toMatch(/^Reproject refused: x 0 to \d+(\.\d+)? and y 0 to \d+(\.\d+)? are not longitude and latitude, and EPSG:4326 is in degrees\./);
  });
});

describe('the points a check reads', () => {
  it('are every one of a small scan, and at most 4,096 of a large one, the same each time', () => {
    expect(checkSampleIndices(0)).toEqual([]);
    for (const count of [1, 3, 4096]) expect(checkSampleIndices(count)).toEqual(Array.from({ length: count }, (_, i) => i));
    for (const count of [4097, 8192, 32_768, 20_000_000]) {
      const read = checkSampleIndices(count);
      expect(read.length).toBeGreaterThan(2000);
      expect(read.length).toBeLessThanOrEqual(4096);
      expect(read.every((v, k) => Number.isInteger(v) && v < count && v > (read[k - 1] ?? -1))).toBe(true);
      expect(checkSampleIndices(count)).toEqual(read);
    }
  });

  it('are at most 4,096 of 20 million points', () => {
    let reads = 0;
    const axis = (value: number): Float64Array => new Proxy({}, { get: () => { reads++; return value; } }) as Float64Array;
    const g = { count: 20_000_000, x: axis(500_000), y: axis(4_000_000) } as unknown as GlobalPoints;
    expect(reprojectPlaceProblem(g, 32612, true)).toBeNull();
    expect(reads).toBe(2 * checkSampleIndices(20_000_000).length);
    reads = 0;
    expect(mostlyDegrees(20_000_000, (_, out) => { reads++; out[0] = -111; out[1] = 40; })).toBe(true);
    expect(reads).toBeLessThanOrEqual(4096);
  });

  it('hold each part of the rows in its share, for every length of the columns', () => {
    for (const rows of [2, 3, 8, 10, 16, 50, 100, 360, 1000, 1024, 1278, 2048, 4095, 4096, 4097, 8192]) for (const columns of [8, 100, 1000, 1024, 2048, 4095, 4096, 4097, 8192]) {
      const count = rows * columns;
      if (count < 5000 || count > 4_000_000) continue;
      const read = checkSampleIndices(count);
      for (const share of [0.125, 0.4, 0.6, 0.875]) {
        const some = Math.min(rows - 1, Math.max(1, Math.round(share * rows)));
        for (const from of [0, rows - some]) {
          const held = read.filter((i) => i % rows >= from && i % rows < from + some).length / read.length;
          expect(Math.abs(held - some / rows), `${columns} columns of ${rows} rows, ${some} from row ${from}`).toBeLessThan(0.04);
        }
      }
    }
  });
});

describe('the reason of the refusal', () => {
  const reasonOf = async (points: readonly Place3[]): Promise<string | null> => refusalOf(moveTo(await open(points, UTM), 4326).report);
  const row = (n: number, x: number, y: number): Place3[] => Array.from({ length: n }, (_, i): Place3 => [x + i, y, 10]);
  const REST = "so these coordinates don't match the declared UTM zone. Use the Inspector to set the coordinate system the points are in, and reproject in the Export tab.";
  const EASTING = `Reproject refused: Easting 2000000 is outside the UTM grid range (-500000 to 1500000 m), ${REST}`;
  const NORTHING = `Reproject refused: Northing 12000000 is outside the UTM grid range (-1000000 to 11000000 m), ${REST}`;
  it('is the one most points outside have, wherever a stray row stands', async () => {
    const wrong = row(200, 2_000_000, 4_000_000);
    expect(await reasonOf([NO_RETURN, ...wrong])).toBe(EASTING);
    expect(await reasonOf([...wrong, NO_RETURN])).toBe(EASTING);
    expect(await reasonOf([...row(40, -600_000, 4_000_000).reverse(), ...row(3, 500_000, 12_000_000)])).toContain('Easting -599961 is outside the UTM grid range (-500000 to 1500000 m)');
    expect(await reasonOf([...row(60, 1_999_000, 4_000_000), ...row(140, 500_000, 12_000_000)])).toBe(NORTHING);
    expect(await reasonOf([...row(3, 1_000, 2_000), ...row(1, 2_000_000, 4_000_000), ...row(2, 500_000, 12_000_000)])).toContain('Easting 1000, northing 2000 is outside the UTM grid range: both are within 20 km of 0');
  });
  it('counts points in the zone for neither', async () => {
    expect(await reasonOf([NO_RETURN, NO_RETURN, ...row(3, 2_000_000, 4_000_000), ...row(4, 500_000, 4_000_000)])).toBe(EASTING);
    expect(await reasonOf([NO_RETURN, NO_RETURN, ...row(3, 2_000_000, 4_000_000), ...row(5, 500_000, 4_000_000)])).toBeNull();
  });
});
