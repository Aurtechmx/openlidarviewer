/**
 * loadXyzHorizontalPair.test.ts
 *
 * x and y are chosen from a header as a pair. A complete projected pair
 * (x and y, easting and northing) is read before a complete longitude and
 * latitude pair, and the columns left out are named in a load warning. A
 * longitude and latitude pair is read when it is the only complete pair. One
 * angle and one projected coordinate with no complete pair of either kind is
 * refused: reading them would put degrees beside metres. The height is chosen
 * on its own. Every column order is tried.
 */
import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';

function buf(text: string): ArrayBuffer {
  const u = new TextEncoder().encode(text);
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength);
}

/** Every order of a list. */
function orders<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) => orders([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
}

/** Two records of each column, by name. */
const VALUES: Readonly<Record<string, readonly [string, string]>> = {
  lon: ['-105.123451', '-105.123441'],
  longitude: ['-105.123451', '-105.123441'],
  lat: ['39.765431', '39.765441'],
  latitude: ['39.765431', '39.765441'],
  easting: ['500000', '500001'],
  northing: ['4400000', '4400001'],
  x: ['500000', '500001'],
  y: ['4400000', '4400001'],
  e: ['500000', '500001'],
  n: ['4400000', '4400001'],
  z: ['125', '126'],
  elevation: ['125', '126'],
  id: ['1', '2'],
};

function fileOf(names: readonly string[], sep = ','): string {
  return `${names.join(sep)}\n${[0, 1].map((r) => names.map((n) => VALUES[n]![r]).join(sep)).join('\n')}\n`;
}

async function load(text: string): Promise<{ points: number[][]; warnings: readonly string[] }> {
  const cloud = await loadXyz(buf(text));
  const points = Array.from({ length: cloud.pointCount }, (_, i) => [0, 1, 2].map((a) => cloud.origin[a]! + cloud.positions[i * 3 + a]!));
  return { points, warnings: cloud.metadata?.loadWarnings ?? [] };
}

async function refusal(text: string): Promise<string> {
  return loadXyz(buf(text)).then(
    (c) => { throw new Error(`loaded ${c.pointCount} points, first x ${c.origin[0]! + c.positions[0]!}`); },
    (e: Error) => e.message,
  );
}

const ANGLES = [[-105.123451, 39.765431, 125], [-105.123441, 39.765441, 126]];
const METRES = [[500000, 4400000, 125], [500001, 4400001, 126]];

function expectPoints(got: number[][], want: number[][], label: string): void {
  expect(got.length, label).toBe(want.length);
  got.forEach((p, i) => p.forEach((v, a) => expect(Math.abs(v - want[i]![a]!), `${label}: point ${i} axis ${a} = ${v}`).toBeLessThan(1e-7)));
}

describe('a longitude and latitude pair beside one projected column', () => {
  for (const extra of ['easting', 'northing']) {
    it(`reads lon and lat, not ${extra}, in every column order`, async () => {
      for (const names of orders(['lon', 'lat', extra, 'z'])) {
        const label = names.join(',');
        const got = await load(fileOf(names));
        expectPoints(got.points, ANGLES, label);
        expect(got.warnings, label).toEqual([`x and y were read from lon and lat. ${extra} was not read: no column pairs with it.`]);
      }
    });
  }

  it('reads them over whitespace and tabs too', async () => {
    for (const sep of [' ', '\t']) {
      const got = await load(fileOf(['id', 'lon', 'lat', 'easting', 'elevation'], sep));
      expectPoints(got.points, ANGLES, JSON.stringify(sep));
    }
  });
});

describe('one angle and one projected coordinate with no complete pair', () => {
  const cases: ReadonlyArray<[string, string]> = [['lon', 'northing'], ['longitude', 'y'], ['easting', 'lat'], ['x', 'latitude'], ['lon', 'n']];
  for (const [a, b] of cases) {
    it(`refuses ${a} with ${b} in every column order`, async () => {
      for (const names of orders([a, b, 'z'])) {
        const label = names.join(',');
        const [angle, metres] = ['lon', 'longitude', 'lat', 'latitude'].includes(a) ? [a, b] : [b, a];
        expect(await refusal(fileOf(names)), label).toBe(
          `The header pairs ${angle}, an angle, with ${metres}, a projected coordinate (found: ${names.join(', ')}). x and y must both be angles or both be projected. Name a complete pair: lon and lat, or easting and northing.`,
        );
      }
    });
  }

  it('refuses the pair in a # columns: line', async () => {
    const msg = await refusal('# columns: lon northing z\n-105.1 4400000 125\n');
    expect(msg).toContain('The header pairs lon, an angle, with northing, a projected coordinate');
  });
});

describe('a complete projected pair and a complete longitude and latitude pair', () => {
  it('reads easting and northing, and says lon and lat were not read, in every column order', async () => {
    for (const names of orders(['lon', 'lat', 'easting', 'northing', 'z'])) {
      const label = names.join(',');
      const got = await load(fileOf(names));
      expectPoints(got.points, METRES, label);
      expect(got.warnings, label).toEqual(['x and y were read from easting and northing. lon and lat were not read.']);
    }
  });

  it('reads x and y over longitude and latitude', async () => {
    for (const names of orders(['x', 'y', 'longitude', 'latitude', 'elevation'])) {
      const got = await load(fileOf(names));
      expectPoints(got.points, METRES, names.join(','));
      expect(got.warnings).toEqual(['x and y were read from x and y. longitude and latitude were not read.']);
    }
  });

  it('reads lon and lat over the single letters e and n', async () => {
    const got = await load(fileOf(['e', 'n', 'lon', 'lat', 'z']));
    expectPoints(got.points, ANGLES, 'e,n,lon,lat,z');
    expect(got.warnings).toEqual(['x and y were read from lon and lat. e and n were not read.']);
  });
});

describe('one kind of pair only', () => {
  it('reads lon and lat with no warning in every column order', async () => {
    for (const names of orders(['lon', 'lat', 'elevation'])) {
      const got = await load(fileOf(names));
      expectPoints(got.points, ANGLES, names.join(','));
      expect(got.warnings).toEqual([]);
    }
  });

  it('reads easting and northing beside one latitude column, and names it', async () => {
    const got = await load(fileOf(['easting', 'northing', 'lat', 'z']));
    expectPoints(got.points, METRES, 'easting,northing,lat,z');
    expect(got.warnings).toEqual(['x and y were read from easting and northing. lat was not read: no column pairs with it.']);
  });
});
