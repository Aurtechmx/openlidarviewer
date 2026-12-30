/**
 * What a point file OpenLiDARViewer writes keeps when it is opened again:
 * the Withheld marks, a depth axis with no EPSG code, and the mark of derived
 * classes made before the coordinate system was changed. Terrain reads all
 * three.
 */
import { describe, expect, it } from 'vitest';
import { writeLas14 } from '../src/convert/writeLas';
import { convertCloudForDownload } from '../src/convert/convertCloud';
import { resolvedFromCrsInfo } from '../src/geo/CoordinateTypes';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { wktForEpsg } from '../src/io/epsgWkt';
import { exportCloudBytesWithDigests, type ExportFormat } from '../src/io/exporters';
import { loadLas } from '../src/io/loadLas';
import { loadXyz } from '../src/io/loadXyz';
import { PointCloud } from '../src/model/PointCloud';
import { analysisClassification } from '../src/render/integrableClouds';
import { isWithheld } from '../src/science/withheldPolicy';

const N = 16;
const grid = (o: { flags?: Uint8Array; classes?: number } = {}) => ({
  count: N, x: Float64Array.from({ length: N }, (_, i) => 500000 + (i % 4)), y: Float64Array.from({ length: N }, (_, i) => 4000000 + (i >> 2)),
  z: Float64Array.from({ length: N }, (_, i) => 10 + (i % 4)), classification: new Uint8Array(N).fill(o.classes ?? 2),
  ...(o.flags ? { classificationFlags: o.flags } : {}),
});
const opened = (o: Parameters<typeof grid>[0] = {}, wkt?: string): Promise<PointCloud> =>
  loadLas(writeLas14(grid(o), { epsg: 32612, ...(wkt ? { wkt } : {}) }).slice().buffer, 'las', 'site.las');
/** Null for a reopened CSV, which holds no coordinate system. */
const crsOf = (c: PointCloud) => (c.metadata?.crs ? resolvedFromCrsInfo(c.metadata.crs, 'las-vlr') : null);
const converted = (c: PointCloud, format: 'xyz' | 'asc' | 'las' | 'las14') => {
  const { file, report } = convertCloudForDownload(c, { format, resolvedSourceCrs: crsOf(c) });
  expect(file, JSON.stringify(report.log)).not.toBeNull();
  return { bytes: file!.bytes, log: report.log.map((l) => l.message).join('\n') };
};
const quick = (c: PointCloud, format: ExportFormat): Promise<Uint8Array> => exportCloudBytesWithDigests(c, format, false, { crs: crsOf(c) });
const TEXT: readonly (readonly [string, (c: PointCloud) => Uint8Array | Promise<Uint8Array>])[] = [
  ['the XYZ export', (c) => quick(c, 'xyz')],
  ['the CSV export', (c) => quick(c, 'csv')],
  ['an XYZ conversion', (c) => converted(c, 'xyz').bytes],
  ['an ASC conversion', (c) => converted(c, 'asc').bytes],
];
const text = (b: Uint8Array): string => new TextDecoder().decode(b);
const reopen = (b: Uint8Array, name = 'site.xyz'): Promise<PointCloud> => loadXyz(b.slice().buffer, name);
const marks = (c: PointCloud): boolean[] | null => (c.classificationFlags ? [...c.classificationFlags].map(isWithheld) : null);

describe('Withheld points in a text file', () => {
  // Withheld with Synthetic, Withheld alone and Overlap alone.
  const flags = Uint8Array.from({ length: N }, (_, i) => [0, 4, 5, 8][i % 4]!);

  it.each(TEXT)('%s marks them, and the reopened file holds the same ones', async (name, write) => {
    const src = await opened({ flags });
    const bytes = await write(src);
    const header = text(bytes).split('\n').find((l) => /(^|[ ,])withheld([ ,]|$)/.test(l));
    expect(header, name).toBeDefined();
    const back = await reopen(bytes, name.includes('CSV') ? 'site.csv' : 'site.xyz');
    expect(back.pointCount).toBe(N);
    expect(marks(back)).toEqual(marks(src));
  });

  it.each(TEXT)('%s of a scan with none has no such column', async (_name, write) => {
    const lines = text(await write(await opened({ flags: new Uint8Array(N).fill(8) }))).split('\n');
    expect(lines.filter((l) => /^x,|^# columns:/.test(l) && l.includes('withheld'))).toEqual([]);
    expect(marks(await reopen(new TextEncoder().encode(lines.join('\n')), lines[0]!.startsWith('x,') ? 'site.csv' : 'site.xyz'))).toBeNull();
  });

  it('PLY and OBJ, which have no field for the flag, say how many points lost it', async () => {
    const src = await opened({ flags });
    for (const format of ['ply', 'obj'] as const) expect(text(await quick(src, format))).toContain('8 Withheld points are written without the flag: the format has no field for it');
    expect(text(await quick(await opened(), 'ply'))).not.toMatch(/withheld/i);
  });

  it('a withheld column with another value is not read, and the load says so', async () => {
    const cloud = await reopen(new TextEncoder().encode('x,y,z,withheld\n1,2,3,1\n2,3,4,7\n3,4,5,0\n'), 'a.csv');
    expect(cloud.classificationFlags).toBeUndefined();
    expect(JSON.stringify(cloud.metadata)).toContain('The withheld column was not read: line 3 holds a value that is not 0 or 1.');
  });
});

describe('a depth axis with no EPSG code in a text header', () => {
  const vertical = (axis: string, code = ''): string => `COMPD_CS["Harbour",${wktForEpsg(32612)},VERT_CS["Chart datum",VERT_DATUM["Harbour",2005],UNIT["metre",1],AXIS[${axis}]${code}]]`;
  const down = '"Depth",DOWN';
  const files = TEXT.filter(([n]) => !n.includes('CSV'));

  it.each(files)('%s states it, and the reopened heights are depths', async (_name, write) => {
    const src = await opened({}, vertical(down));
    const bytes = await write(src);
    expect(text(bytes).split('\n').filter((l) => l === '# vertical-axis: down')).toHaveLength(1);
    expect(spatialContextFrom((await reopen(bytes)).metadata?.crs).verticalAxisDown).toBe(true);
  });

  it.each(files)('%s writes no such line for heights, or beside a depth code', async (_name, write) => {
    for (const [wkt, depth] of [[vertical('"Height",UP'), false], [vertical(down, ',AUTHORITY["EPSG","6357"]'), true]] as const) {
      const bytes = await write(await opened({}, wkt));
      expect(text(bytes)).not.toContain('vertical-axis');
      expect(spatialContextFrom((await reopen(bytes)).metadata?.crs).verticalAxisDown).toBe(depth);
    }
  });

  it('is read only in a file OpenLiDARViewer wrote, and a later part with the other axis refuses the file', async () => {
    const rows = '1 2 3\n2 3 4\n3 4 5\n';
    const foreign = await reopen(new TextEncoder().encode(`# vertical-axis: down\n${rows}`));
    expect(foreign.metadata?.crs?.verticalAxisDown).toBeUndefined();
    const own = (axis: string): string => `# OpenLiDARViewer XYZ export\n# crs: EPSG:32612\n${axis}${rows}`;
    const DOWN = '# vertical-axis: down\n';
    await expect(reopen(new TextEncoder().encode(own(DOWN) + own('')))).rejects.toThrow('the vertical axis up (heights), but an earlier part of the file declares down (depths)');
    await expect(reopen(new TextEncoder().encode(own('') + own(DOWN)))).rejects.toThrow('the vertical axis down (depths), but an earlier part of the file declares up (heights)');
    expect((await reopen(new TextEncoder().encode(own(DOWN) + own(DOWN)))).pointCount).toBe(6);
  });
});

describe('derived classes made before the coordinate system was changed', () => {
  const derived = async (stale: boolean, how: { filled?: true } = {}): Promise<PointCloud> => {
    const c = await opened({ classes: 1 });
    c.attachDerivedClassification(new Uint8Array(N).fill(2), 'terrain@1', how);
    if (stale) c.markDerivedClassificationFrameInvalid();
    return c;
  };
  const usable = (c: PointCloud): boolean => analysisClassification(c, c.pointCount * 3) !== undefined;
  const FILES: readonly (readonly [string, (c: PointCloud) => Promise<PointCloud>])[] = [
    ['XYZ', async (c) => reopen(await quick(c, 'xyz'))],
    ['CSV', async (c) => reopen(await quick(c, 'csv'), 'site.csv')],
    ['LAS 1.2', (c) => loadLas(converted(c, 'las').bytes.slice().buffer, 'las')],
    ['LAS 1.4', (c) => loadLas(converted(c, 'las14').bytes.slice().buffer, 'las')],
  ];

  it.each(FILES)('%s keeps them out of terrain when it is opened again, and in it when nothing changed', async (_name, through) => {
    for (const stale of [true, false]) for (const how of [{}, { filled: true }] as const) {
      const src = await derived(stale, how);
      expect(usable(src)).toBe(!stale);
      const back = await through(src);
      expect(back.classificationProvenance).toBe('derived');
      expect(back.classMark.filled === true).toBe('filled' in how);
      expect([back.derivedClassificationFrameInvalid, usable(back)]).toEqual([stale, !stale]);
      // A second trip keeps it too, and so does the copy a background load hands over.
      expect(usable(await through(back))).toBe(!stale);
      const copy = new PointCloud({ positions: back.positions, classification: back.classification, classMark: back.classMark, origin: back.origin, sourceFormat: 'las', name: 'copy' });
      expect(usable(copy)).toBe(!stale);
      // Classifying again makes them current.
      back.attachDerivedClassification(new Uint8Array(N).fill(2), 'terrain@1');
      expect(usable(back)).toBe(true);
    }
  });
});
