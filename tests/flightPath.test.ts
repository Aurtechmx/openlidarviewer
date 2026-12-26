import { splitNumberNote } from '../src/validation/checkpointCsv';
import { describe, it, expect } from 'vitest';
import { readFlightPath, type FlightPath } from '../src/io/flightPathCsv';
import { placeFlightPath } from '../src/app/flightPathPlacement';
import type { ScanFrame } from '../src/app/imageLayerPlacement';

const ok = (t: string): FlightPath => {
  const r = readFlightPath(t);
  if ('refusal' in r) throw new Error(r.refusal);
  return r;
};

const frame = (over: Partial<ScanFrame> = {}): ScanFrame => ({
  crs: { kind: 'projected' } as ScanFrame['crs'],
  sourceOrigin: [500000, 4100000, 100],
  layerOffset: [0, 0, 0],
  upAxis: 'z',
  sceneMinZ: 0,
  sceneMaxZ: 10,
  ...over,
});

describe('reading a flight path', () => {
  it('keeps rows in file order under easting, northing and altitude names', () => {
    const p = ok('time,Easting,Northing,Altitude\n1,500001,4100002,150\n2,500003,4100004,151\n3,500005,4100006,152\n');
    expect(p.runs).toHaveLength(1);
    expect(Array.from(p.runs[0]!)).toEqual([500001, 4100002, 150, 500003, 4100004, 151, 500005, 4100006, 152]);
    expect(p.points).toBe(3);
    expect(p.skipped).toBe(0);
    expect(p.bounds).toEqual([500001, 4100002, 150, 500005, 4100006, 152]);
  });

  it('breaks at a row it cannot read, and names its line', () => {
    const p = ok('x,y,z\n0,0,0\n1,1,1\nbad,2,2\n3,3,3\n4,4,4\n');
    expect(p.runs.map((r) => r.length / 3)).toEqual([2, 2]);
    expect(p.skipped).toBe(1);
    expect(p.skippedLines).toEqual([4]);
  });

  it('breaks where the segment changes, so no line joins two segments', () => {
    const p = ok('x;y;z;segment_id\n0;0;0;A\n1;0;0;A\n5;5;0;B\n6;5;0;B\n');
    expect(p.runs.map((r) => Array.from(r))).toEqual([[0, 0, 0, 1, 0, 0], [5, 5, 0, 6, 5, 0]]);
  });

  it('drops a single position left alone between breaks', () => {
    const p = ok('x,y,z\n0,0,0\n,1,1\n2,2,2\n,3,3\n4,4,4\n5,5,5\n');
    expect(p.runs.map((r) => r.length / 3)).toEqual([2]);
    expect(p.points).toBe(2);
    expect(p.skipped).toBe(2);
  });

  it('reads a header that names X, Y and Z beside columns named by a number', () => {
    for (const h of ['easting,northing,altitude', 'x,y,ellipsoid_height']) {
      expect(ok(`${h},1,2,3\n500000,4100000,100,0,0,0\n500010,4100000,100,0,0,0\n`).points).toBe(2);
    }
  });

  it('names a row as wide as the header that may hold a number with a comma inside', () => {
    const rows = 'x,y,z,speed\n1628.40,9.60,206.90,5\n1,629.90,9.65,207.00\n1631.10,9.70,207.10,5\n';
    const p = ok(rows);
    expect(p.points).toBe(3);
    expect(splitNumberNote(p.check)).toBe('Line 3 has 1,629.90, read as 1 and then 629.90. If that is one number, write it with no comma inside, such as 100.75 or 1250.5.');
  });

  it.each([
    ['whole heights beside whole speeds', 'x,y,z,speed\n10.5,20.5,120,35\n11.5,21.5,121,36\n12.5,22.5,122,37\n'],
    ['whole X values beside Y values of three digits', 'x,y,z,speed\n5,120.5,30.5,12\n6,121.5,30.6,12\n7,122.5,30.7,12\n'],
    ['a file with X, Y and Z only', 'x,y,z\n5,120.5,30.5\n6.5,121.5,30.6\n7.5,122.5,30.7\n'],
    ['a file split by semicolons', 'x;y;z;speed\n1.5;629.90;9.65;207\n1;629.90;9.65;207\n2.5;630.1;9.7;207\n'],
  ])('has nothing to check in %s', (_what, text) => {
    expect(ok(text)).not.toHaveProperty('check');
  });

  it('refuses a file without X, Y and Z columns', () => {
    expect(readFlightPath('500000,4100000,100,A\n500010,4100000,100,A\n')).toEqual({ refusal: 'Line 1 holds values, not column names. Add a header row above it that names the columns.' });
    expect(readFlightPath('lat,lon,alt\n1,2,3\n4,5,6\n')).toEqual({ refusal: 'The header must name X, Y and Z columns (or easting, northing and altitude).' });
  });

  it('refuses a file with no two readable rows in a row', () => {
    expect('refusal' in readFlightPath('x,y,z\n1,2,3\n')).toBe(true);
  });
});

describe('placing a flight path', () => {
  it('subtracts the scan origin in float64 before the scene floats are stored', () => {
    const p = ok('x,y,z\n500000.125,4100000.25,100.5\n500001.125,4100001.25,101.5\n');
    const r = placeFlightPath(p, frame(), [500000, 4100000, 500010, 4100010]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.segments).toBe(1);
    expect(Array.from(r.verts)).toEqual([0.125, 0.25, 0.5, 1.125, 1.25, 1.5]);
    expect(r.apart).toBe(false);
  });

  it('adds the scan placement offset', () => {
    const p = ok('x,y,z\n500000,4100000,100\n500001,4100000,100\n');
    const r = placeFlightPath(p, frame({ layerOffset: [10, 20, 30] }), null);
    if (!r.ok) throw new Error(r.reason);
    expect(Array.from(r.verts)).toEqual([10, 20, 30, 11, 20, 30]);
  });

  it('flags a path whose extent misses the scan', () => {
    const p = ok('x,y,z\n0,0,0\n1,1,1\n');
    const r = placeFlightPath(p, frame(), [500000, 4100000, 500010, 4100010]);
    expect(r.ok && r.apart).toBe(true);
  });

  it('refuses with no scan, a Y-up scan or a geographic scan', () => {
    const p = ok('x,y,z\n0,0,0\n1,1,1\n');
    expect(placeFlightPath(p, null, null).ok).toBe(false);
    expect(placeFlightPath(p, frame({ upAxis: 'y' }), null).ok).toBe(false);
    expect(placeFlightPath(p, frame({ crs: { kind: 'geographic' } as ScanFrame['crs'] }), null).ok).toBe(false);
  });
});
