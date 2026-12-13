/**
 * Reopening a point list: CSV field positions, missing values, and the
 * intensity and CRS an OLV ASC or XYZ export carries.
 */
import { describe, it, expect } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { PointCloud, ATTR_COLOUR_INVALID, ATTR_INTENSITY_INVALID } from '../src/model/PointCloud';
import { convertCloud } from '../src/convert/convertCloud';
import { crsFromEpsg, type CrsInfo } from '../src/io/crs';
import { toCsv, toXyz } from '../src/io/exporters';
import { writeXyz } from '../src/convert/writeAscii';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';

function buf(text: string | Uint8Array): ArrayBuffer {
  const u = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

function ySpan(c: PointCloud): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < c.pointCount; i++) {
    lo = Math.min(lo, c.positions[i * 3 + 1]);
    hi = Math.max(hi, c.positions[i * 3 + 1]);
  }
  return hi - lo;
}

describe('CSV keeps field positions', () => {
  // A survey CSV: easting, northing, height, r, g, b. Row 4 has no northing.
  const rows = [
    'x,y,z,r,g,b',
    '500100.000,4200000.000,1500.25,10,20,30',
    '500101.000,4200007.000,1500.50,11,21,31',
    '500102.000,,1500.75,12,22,32',
    '500103.000,4200014.000,1501.00,13,23,33',
  ];

  it('skips a record with an empty coordinate and names its line', async () => {
    const c = await loadXyz(buf(rows.join('\n')));
    expect(c.pointCount).toBe(3);
    expect(ySpan(c)).toBeCloseTo(14, 3);
    expect(c.metadata?.loadWarnings?.join(' ')).toMatch(/1 record was skipped .*line 4\b/);
    expect(Array.from(c.colors!)).toEqual([10, 20, 30, 11, 21, 31, 13, 23, 33]);
  });

  it('lists several skipped lines', async () => {
    const c = await loadXyz(buf(['1,2,3', ',2,3', '4,5,6', '7,8,', '9,x,1'].join('\n')));
    expect(c.pointCount).toBe(2);
    expect(c.metadata?.loadWarnings?.join(' ')).toMatch(/3 records were skipped .*lines 2, 4, 5/);
  });

  it('marks an empty colour unavailable instead of reading it as 0', async () => {
    const c = await loadXyz(buf('0,0,0,255,128,0\n1,1,1,,64,255\n'));
    expect(c.pointCount).toBe(2);
    expect(c.attributeInvalid?.[0]).toBe(0);
    expect((c.attributeInvalid![1] & ATTR_COLOUR_INVALID) !== 0).toBe(true);
    expect(c.metadata?.loadWarnings?.join(' ')).toMatch(/1 point has an empty or nan colour/);
  });

  it('reads a quoted field holding a comma, by header position', async () => {
    const c = await loadXyz(buf('name,x,y,z\n"post, north",10,20,30\n"post ""B""",11,21,31\n'));
    expect(c.pointCount).toBe(2);
    expect(c.origin).toEqual([10, 20, 30]);
  });

  it('reads the intensity column of an OLV CSV export', async () => {
    const src = new PointCloud({
      positions: Float32Array.from([0, 0, 0, 1, 1, 1]),
      intensity: Uint16Array.from([7, 65535]),
      origin: [500000, 4000000, 100],
      sourceFormat: 'las',
      name: 'a.las',
    });
    const c = await loadXyz(buf(toCsv(src)));
    expect(Array.from(c.intensity!)).toEqual([7, 65535]);
  });

  it('still reads whitespace-delimited files', async () => {
    const c = await loadXyz(buf('# x y z\n1 2 3\n4\t5\t6\n'));
    expect(c.pointCount).toBe(2);
    expect(c.metadata?.loadWarnings).toBeUndefined();
  });
});

function survey(crs: CrsInfo | undefined, intensity = Uint16Array.from([0, 1234, 65535])): PointCloud {
  return new PointCloud({
    positions: Float32Array.from([0, 0, 0, 10.5, 20.25, 1.125, 30, 40, 2]),
    intensity,
    origin: [400000, 4000000, 1500],
    sourceFormat: 'las',
    name: 'survey.las',
    metadata: crs ? { crs } : undefined,
  });
}

async function reopen(cloud: PointCloud, format: 'asc' | 'xyz'): Promise<PointCloud> {
  const { file } = convertCloud(cloud, { format, crsMode: 'keep' });
  return loadXyz(buf(file!.bytes), `survey.${format}`);
}

describe('an OLV ASC export reopens with its intensity and CRS', () => {
  it('keeps every coordinate and intensity', async () => {
    const c = await reopen(survey(crsFromEpsg(26912, { verticalEpsg: 5703 })), 'asc');
    expect(c.pointCount).toBe(3);
    expect(Array.from(c.intensity!)).toEqual([0, 1234, 65535]);
    const w: [number, number, number] = [0, 0, 0];
    c.worldXYZ(1, w);
    expect(w[0]).toBeCloseTo(400010.5, 3);
    expect(w[1]).toBeCloseTo(4000020.25, 3);
    expect(w[2]).toBeCloseTo(1501.125, 3);
  });

  it('restores horizontal EPSG:26912 and NAVD88, labelled as the header comment', async () => {
    const c = await reopen(survey(crsFromEpsg(26912, { verticalEpsg: 5703 })), 'asc');
    expect(c.metadata?.crs?.epsg).toBe(26912);
    expect(c.metadata?.crs?.linearUnit).toBe('metre');
    expect(c.metadata?.crs?.verticalEpsg).toBe(5703);
    const r = resolvedFromCrsInfo(c.metadata!.crs!, 'las-vlr')!;
    expect(r.source).toBe('text-header');
    expect(r.kind).toBe('projected');
  });

  it('restores a vertical CRS in US survey feet with its unit', async () => {
    const c = await reopen(survey(crsFromEpsg(26912, { verticalEpsg: 6360 })), 'asc');
    expect(c.metadata?.crs?.verticalEpsg).toBe(6360);
    expect(c.metadata?.crs?.verticalLinearUnit).toBe('us-survey-foot');
  });

  it('writes no vertical code whose unit differs from the heights', async () => {
    const crs: CrsInfo = { ...crsFromEpsg(26912, { verticalEpsg: 5703 }), verticalLinearUnit: 'us-survey-foot', verticalUnitToMetres: 1200 / 3937 };
    const { file } = convertCloud(survey(crs), { format: 'asc', crsMode: 'keep' });
    expect(new TextDecoder().decode(file!.bytes)).not.toContain('vertical-crs');
    const c = await loadXyz(buf(file!.bytes));
    expect(c.metadata?.crs?.epsg).toBe(26912);
    expect(c.metadata?.crs?.verticalEpsg).toBeUndefined();
  });

  it('marks a nan intensity unavailable', async () => {
    const src = new PointCloud({
      positions: Float32Array.from([0, 0, 0, 1, 1, 1]),
      intensity: Uint16Array.from([5, 9]),
      attributeInvalid: Uint8Array.from([0, ATTR_INTENSITY_INVALID]),
      origin: [400000, 4000000, 0],
      sourceFormat: 'las',
      name: 'x.las',
      metadata: { crs: crsFromEpsg(26912) },
    });
    const c = await reopen(src, 'asc');
    expect(c.intensity?.[0]).toBe(5);
    expect((c.attributeInvalid![1] & ATTR_INTENSITY_INVALID) !== 0).toBe(true);
  });

  it('an XYZ export reopens with its CRS too', async () => {
    const c = await reopen(survey(crsFromEpsg(26912)), 'xyz');
    expect(c.metadata?.crs?.epsg).toBe(26912);
  });

  it('a crs comment in a file OLV did not write is not read', async () => {
    const c = await loadXyz(buf('# crs: EPSG:26912\n1 2 3\n'));
    expect(c.metadata?.crs).toBeUndefined();
  });

  it('a file with no CRS stays without one', async () => {
    const c = await reopen(survey(undefined), 'asc');
    expect(c.metadata?.crs).toBeUndefined();
    expect(Array.from(c.intensity!)).toEqual([0, 1234, 65535]);
  });
});

describe('the header CRS of a reprojected export', () => {
  it('is the target code, not a later provenance line', async () => {
    const text = '# OpenLiDARViewer ASC export\n# crs: EPSG:26913\n# CRS: EPSG:26912\n# crs: EPSG:26912\n# columns: x y z\n500000 4000000 1\n';
    const c = await loadXyz(buf(text));
    expect(c.metadata?.crs?.epsg).toBe(26913);
  });

  it('a crs line that names no code gives no CRS', async () => {
    const c = await loadXyz(buf('# OpenLiDARViewer ASC export\n# crs: none recorded\n# crs: EPSG:26912\n1 2 3\n'));
    expect(c.metadata?.crs).toBeUndefined();
    const d = await loadXyz(buf('# OpenLiDARViewer ASC export\n# crs: EPSG:26912junk\n1 2 3\n'));
    expect(d.metadata?.crs).toBeUndefined();
  });
});

describe('XYZ colour of 0 and 1', () => {
  it('reopens byte values 0 and 1 from an OLV XYZ export unchanged', async () => {
    const colours = [0, 1, 0, 1, 0, 1];
    const text = writeXyz({ count: 2, x: [10, 11], y: [20, 21], z: [30, 31], colors: Uint8Array.from(colours) } as never, 3, false, null, null, { epsg: 26912 });
    expect(text).toContain('# colour: 0-255');
    expect(Array.from((await loadXyz(buf(text))).colors!)).toEqual(colours);
  });

  it('marks byte colour without a CRS header too', async () => {
    const text = writeXyz({ count: 1, x: [1], y: [2], z: [3], colors: Uint8Array.from([1, 0, 1]) } as never, 3);
    expect(Array.from((await loadXyz(buf(text))).colors!)).toEqual([1, 0, 1]);
  });

  it('reopens byte values 0 and 1 from the XYZ and CSV exports unchanged', async () => {
    const cloud = await loadXyz(buf('10 20 30 0 1 0\n11 21 31 1 0 1\n'));
    expect(Array.from(cloud.colors!)).toEqual([0, 1, 0, 1, 0, 1]);
    for (const [name, text] of [['a.xyz', toXyz(cloud)], ['a.csv', toCsv(cloud)]] as const) {
      expect(Array.from((await loadXyz(buf(text), name)).colors!)).toEqual([0, 1, 0, 1, 0, 1]);
    }
  });

  it('still reads an outside file with 0-1 colour as normalized', async () => {
    const c = await loadXyz(buf('1 2 3 0 0.5 1\n2 3 4 1 1 0\n'));
    expect(Array.from(c.colors!)).toEqual([0, 128, 255, 255, 255, 0]);
  });

  it('reads pure red and green as 0-1 colour when the file says so, in XYZ and CSV', async () => {
    const red = [255, 0, 0, 0, 255, 0];
    expect(Array.from((await loadXyz(buf('# colour: 0-1\n1 2 3 1 0 0\n2 3 4 0 1 0\n'))).colors!)).toEqual(red);
    expect(Array.from((await loadXyz(buf('# color: 0-1\n1,2,3,1,0,0\n2,3,4,0,1,0\n'), 'a.csv')).colors!)).toEqual(red);
  });

  it('reads 0-1 colour written with a decimal point', async () => {
    const c = await loadXyz(buf('1 2 3 1.000000 0.000000 0.000000\n2 3 4 0.0 1.0 0.0\n'));
    expect(Array.from(c.colors!)).toEqual([255, 0, 0, 0, 255, 0]);
  });

  it('lets the byte marker win, and ignores a 0-1 marker over values past 1', async () => {
    expect(Array.from((await loadXyz(buf('# colour: 0-255\n1 2 3 1.0 0 0\n'))).colors!)).toEqual([1, 0, 0]);
    expect(Array.from((await loadXyz(buf('# colour: 0-1\n1 2 3 200 0 0\n'))).colors!)).toEqual([200, 0, 0]);
  });
});

describe('the first line of a headerless CSV', () => {
  it('counts a damaged first record instead of taking it for a header', async () => {
    const c = await loadXyz(buf('1,,3\n2,3,4\n'), 'pts.csv');
    expect(c.pointCount).toBe(1);
    expect(c.metadata?.loadWarnings?.join(' ')).toContain('line 1');
  });

  it('takes a line of unknown column names as a header', async () => {
    const c = await loadXyz(buf('Easting,Northing,Height\n1,2,3\n2,3,4\n'), 'pts.csv');
    expect(c.pointCount).toBe(2);
    expect(c.metadata?.loadWarnings ?? []).toEqual([]);
  });

  it('reads a named header as columns', async () => {
    const c = await loadXyz(buf('z,y,x\n3,2,1\n4,3,2\n'), 'pts.csv');
    expect(c.pointCount).toBe(2);
    expect(c.metadata?.loadWarnings ?? []).toEqual([]);
  });
});
