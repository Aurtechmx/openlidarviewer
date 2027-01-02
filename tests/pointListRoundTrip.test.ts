/**
 * The quick XYZ and CSV point exports read back by the app's own point-list
 * reader, generation after generation: the CRS (horizontal, vertical and the
 * height unit), the coordinates at their precision, the classification and
 * where it came from, and a normalised intensity. Every CSV is also parsed
 * the way a default CSV reader parses it: first row = header, then one row
 * per point.
 */
import { describe, it, expect } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { PointCloud, ATTR_INTENSITY_INVALID } from '../src/model/PointCloud';
import { crsFromEpsg, type CrsInfo } from '../src/io/crs';
import { resolvedFromCrsInfo, type ResolvedCrs } from '../src/geo/CoordinateTypes';
import { capturePointExportRequest, classesHandEdited, writePointExport, type PointExportRequestDeps, type PointExportView } from '../src/app/pointExportRequest';
import { ClassEditHistory, recordClassEdit, stepClassEdit } from '../src/render/measure/classEditHistory';
import { subsetCloud } from '../src/render/clip/clipCloud';
import { buildPointFilterAccept, elevWindowFieldsFor, type PointFilterWindow } from '../src/render/pointFilterAccept';
import { classificationOriginValue, toCsv, type ExportFormat } from '../src/io/exporters';
import { convertCloud } from '../src/convert/convertCloud';

const METHOD = 'olv.class.derived-heuristic@3';

function buf(u: Uint8Array | string): ArrayBuffer {
  const b = typeof u === 'string' ? new TextEncoder().encode(u) : u;
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}
const text = (b: Uint8Array): string => new TextDecoder().decode(b);

/** The resolved CRS the app holds for a cloud's declared CRS; null when it declares none. */
function resolvedOf(c: PointCloud): ResolvedCrs | null {
  const crs = c.metadata?.crs;
  return crs ? resolvedFromCrsInfo(crs, 'las-vlr') : null;
}

function deps(cloud: PointCloud, view?: PointExportView): PointExportRequestDeps {
  const crs = resolvedOf(cloud);
  return {
    activeCloud: () => cloud,
    clipOffset: () => null,
    crs: () => crs,
    isGeographic: () => crs?.kind === 'geographic',
    baseName: (n) => n.replace(/\.[^.]+$/, ''),
    ...(view ? { view: () => view } : { clip: () => null }),
  };
}

/** The file the quick export writes, through the request the button captures. */
async function quick(cloud: PointCloud, format: ExportFormat, view?: PointExportView): Promise<{ name: string; bytes: Uint8Array }> {
  const captured = capturePointExportRequest(format, deps(cloud, view));
  if (!captured || !('request' in captured)) throw new Error('no request');
  let out: { name: string; bytes: Uint8Array } | null = null;
  await writePointExport(captured.request, { loadExporters: () => import('../src/io/exporters'), download: (name, bytes) => { out ??= { name, bytes }; } });
  return out!;
}

function world(c: PointCloud): number[][] {
  const w: [number, number, number] = [0, 0, 0];
  const out: number[][] = [];
  for (let i = 0; i < c.pointCount; i++) { c.worldXYZ(i, w); out.push([...w]); }
  return out;
}

function cloudAt(points: readonly (readonly [number, number, number])[], crs: CrsInfo | undefined, extra: Partial<ConstructorParameters<typeof PointCloud>[0]> = {}): PointCloud {
  const origin: [number, number, number] = [Math.floor(points[0]![0]), Math.floor(points[0]![1]), Math.floor(points[0]![2])];
  const positions = Float32Array.from(points.flatMap((p) => [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]]));
  return new PointCloud({ positions, origin, sourceFormat: 'las', name: 'site.las', ...(crs ? { metadata: { crs } } : {}), ...extra });
}

/** RFC 4180: comma fields, double-quoted fields may hold commas and doubled quotes. First row is the header. */
function parseCsv(t: string): { header: string[]; rows: string[][] } {
  const records: string[][] = [];
  let field = '';
  let row: string[] = [];
  let quoted = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (quoted) {
      if (ch === '"' && t[i + 1] === '"') { field += '"'; i++; } else if (ch === '"') quoted = false; else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; } else if (ch === '\n') { row.push(field); records.push(row); row = []; field = ''; } else if (ch !== '\r') field += ch;
  }
  if (field !== '' || row.length > 0) { row.push(field); records.push(row); }
  const [header, ...rows] = records;
  for (const r of rows) expect(r).toHaveLength(header!.length);
  return { header: header!, rows };
}

/** Five locations 1e-6 deg apart (about 0.1 m): three decimals would merge them. */
const LONLAT: ReadonlyArray<readonly [number, number, number]> = [
  [-105.1234561, 40.5678901, 1500.125],
  [-105.1234571, 40.5678911, 1500.25],
  [-105.1234581, 40.5678921, 1500.5],
  [-105.1234591, 40.5678931, 1501.0],
  [-105.1234601, 40.5678941, 1501.5],
];
const UTM: ReadonlyArray<readonly [number, number, number]> = [
  [500100.125, 4200000.25, 1500.125],
  [500101.5, 4200007.75, 1500.5],
  [500102.875, 4200014.5, 1501.25],
];

describe('quick XYZ keeps its CRS and precision across generations', () => {
  const cases: ReadonlyArray<{ label: string; crs: CrsInfo; pts: typeof LONLAT; tol: number }> = [
    { label: 'EPSG:4326', crs: crsFromEpsg(4326, { isGeographic: true }), pts: LONLAT, tol: 1e-7 },
    { label: 'EPSG:4979', crs: crsFromEpsg(4979, { isGeographic: true }), pts: LONLAT, tol: 1e-7 },
    { label: 'EPSG:32613', crs: crsFromEpsg(32613), pts: UTM, tol: 1e-3 },
    { label: 'EPSG:32612 + EPSG:6360', crs: crsFromEpsg(32612, { verticalEpsg: 6360 }), pts: UTM, tol: 1e-3 },
  ];
  for (const k of cases) {
    it(`${k.label}: export, reopen, export again`, async () => {
      const source = cloudAt(k.pts, k.crs);
      const want = world(source);
      let cloud = source;
      let first = '';
      for (let gen = 0; gen < 3; gen++) {
        const { bytes } = await quick(cloud, 'xyz');
        const t = text(bytes);
        expect(t.split('\n')[0]).toBe('# OpenLiDARViewer XYZ export');
        expect(t).toContain(`# crs: EPSG:${k.crs.epsg}`);
        // The rows are the same every generation; only the CRS source line names the text header.
        const rows = t.split('\n').filter((l) => !l.startsWith('#'));
        if (gen === 0) first = t; else expect(rows).toEqual(first.split('\n').filter((l) => !l.startsWith('#')));
        cloud = await loadXyz(buf(bytes), `gen${gen}.xyz`);
        const crs = cloud.metadata?.crs;
        expect(crs?.epsg).toBe(k.crs.epsg);
        expect(crs?.isGeographic).toBe(k.crs.isGeographic);
        expect(crs?.verticalEpsg).toBe(k.crs.verticalEpsg);
        const got = world(cloud);
        expect(got).toHaveLength(want.length);
        got.forEach((p, i) => {
          expect(Math.abs(p[0]! - want[i]![0]!)).toBeLessThan(k.tol);
          expect(Math.abs(p[1]! - want[i]![1]!)).toBeLessThan(k.tol);
          expect(Math.abs(p[2]! - want[i]![2]!)).toBeLessThan(1e-3);
        });
        // Distinct locations stay distinct.
        expect(new Set(got.map((p) => `${p[0]!.toFixed(7)},${p[1]!.toFixed(7)}`)).size).toBe(want.length);
      }
      if (k.crs.isGeographic) {
        const row = first.split('\n').find((l) => !l.startsWith('#'))!;
        expect(row.split(' ')[0]).toMatch(/^-105\.\d{7}$/);
      }
    });
  }

  it('states the US survey foot heights of EPSG:6360 and reads them back', async () => {
    const crs = crsFromEpsg(32612, { verticalEpsg: 6360 });
    const { bytes } = await quick(cloudAt(UTM, crs), 'xyz');
    const t = text(bytes);
    expect(t).toContain('# vertical-crs: EPSG:6360');
    expect(t).toContain('# vertical-unit: EPSG:9003 US survey foot');
    const back = await loadXyz(buf(bytes), 'back.xyz');
    expect(back.metadata?.crs?.verticalUnitToMetres).toBeCloseTo(1200 / 3937, 12);
  });

  it('a source that declares no CRS stays unknown', async () => {
    const pcdLike = new PointCloud({ positions: Float32Array.from([0, 0, 0, 1, 2, 3]), origin: [0, 0, 0], sourceFormat: 'pcd', name: 'scan.pcd' });
    const { bytes } = await quick(pcdLike, 'xyz');
    const t = text(bytes);
    expect(t).toContain('# crs: none recorded');
    const back = await loadXyz(buf(bytes), 'back.xyz');
    expect(back.metadata?.crs).toBeUndefined();
    expect(world(back)).toEqual([[0, 0, 0], [1, 2, 3]]);
    expect(text((await quick(back, 'xyz')).bytes)).toBe(t);
  });
});

describe('quick CSV keeps degrees as degrees across generations', () => {
  it('EPSG:4326: lon,lat columns, 7 decimals, five points stay distinct over three generations', async () => {
    const source = cloudAt(LONLAT, crsFromEpsg(4326, { isGeographic: true }));
    const want = world(source);
    let cloud = source;
    let firstRows: string[][] | null = null;
    for (let gen = 0; gen < 3; gen++) {
      const { bytes } = await quick(cloud, 'csv');
      const { header, rows } = parseCsv(text(bytes));
      expect(header).toEqual(['lon', 'lat', 'z']);
      expect(rows).toHaveLength(5);
      for (const r of rows) {
        expect(r[0]).toMatch(/^-105\.\d{7}$/);
        expect(r[1]).toMatch(/^40\.\d{7}$/);
      }
      if (gen === 0) firstRows = rows; else expect(rows).toEqual(firstRows);
      cloud = await loadXyz(buf(bytes), `gen${gen}.csv`);
      // A CSV carries no CRS code: the reopened cloud has none, but its columns are degrees.
      expect(cloud.metadata?.crs).toBeUndefined();
      expect(cloud.metadata?.horizontalUnit?.unit).toBe('degree');
      const got = world(cloud);
      got.forEach((p, i) => {
        expect(Math.abs(p[0]! - want[i]![0]!)).toBeLessThan(1e-7);
        expect(Math.abs(p[1]! - want[i]![1]!)).toBeLessThan(1e-7);
        expect(Math.abs(p[2]! - want[i]![2]!)).toBeLessThan(1e-3);
      });
      expect(new Set(got.map((p) => `${p[0]!.toFixed(7)},${p[1]!.toFixed(7)}`)).size).toBe(5);
    }
  });

  it('a projected source keeps x,y,z and 3 decimals over three generations', async () => {
    let cloud = cloudAt(UTM, crsFromEpsg(32613));
    let firstRows: string[][] | null = null;
    for (let gen = 0; gen < 3; gen++) {
      const { bytes } = await quick(cloud, 'csv');
      const { header, rows } = parseCsv(text(bytes));
      expect(header).toEqual(['x', 'y', 'z']);
      expect(rows[0]).toEqual(['500100.125', '4200000.250', '1500.125']);
      if (gen === 0) firstRows = rows; else expect(rows).toEqual(firstRows);
      cloud = await loadXyz(buf(bytes), `gen${gen}.csv`);
      expect(cloud.metadata?.horizontalUnit).toBeUndefined();
    }
  });
});

describe('classification and named intensity come back from a point list', () => {
  const classes = Uint8Array.from([2, 5, 6, 9, 0]);
  const pts: ReadonlyArray<readonly [number, number, number]> = [[10, 20, 30], [11, 21, 31], [12, 22, 32], [13, 23, 33], [14, 24, 34]];

  for (const format of ['csv', 'xyz'] as const) {
    it(`${format}: classes 2, 5, 6, 9 and 0 read back as written`, async () => {
      const src = cloudAt(pts, undefined, { classification: classes.slice(), intensity: Uint16Array.from([1, 2, 3, 4, 5]) });
      const { bytes } = await quick(src, format);
      const back = await loadXyz(buf(bytes), `back.${format}`);
      expect([...back.classification!]).toEqual([2, 5, 6, 9, 0]);
      expect([...back.intensity!]).toEqual([1, 2, 3, 4, 5]);
      expect(back.classificationProvenance).toBe('source');
      expect(back.metadata?.loadWarnings ?? []).toEqual([]);
    });

    it(`${format}: derived classes stay derived, with the method`, async () => {
      const src = cloudAt(pts, undefined);
      src.attachDerivedClassification(classes.slice(), METHOD);
      const { bytes } = await quick(src, format);
      const t = text(bytes);
      if (format === 'csv') expect(t.split('\n')[1]).toMatch(new RegExp(`,derived:${METHOD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
      const back = await loadXyz(buf(bytes), `back.${format}`);
      expect([...back.classification!]).toEqual([...classes]);
      expect(back.classificationProvenance).toBe('derived');
      expect(back.derivedMethod).toBe(METHOD);
    });
  }

  it('reads a classification column in any position, with missing values and class 0', async () => {
    const csv = ['classification,z,y,x,intensity', '2,30,20,10,7', ',31,21,11,8', '0,32,22,12,', 'nan,33,23,13,9', '9,34,24,14,10'].join('\n');
    const c = await loadXyz(buf(csv), 'mixed.csv');
    expect(world(c).map((p) => p[0])).toEqual([10, 11, 12, 13, 14]);
    expect([...c.classification!]).toEqual([2, 0, 0, 0, 9]);
    expect(c.metadata?.loadWarnings).toContain('2 points have an empty or nan classification, read as class 0 (never classified).');
    expect((c.attributeInvalid![2]! & ATTR_INTENSITY_INVALID) !== 0).toBe(true);
  });

  it('does not read a column whose values are not whole classes 0 to 255', async () => {
    for (const bad of ['2.5', '256', '-1', 'ground']) {
      const c = await loadXyz(buf(['x,y,z,classification', '1,2,3,2', `4,5,6,${bad}`].join('\n')), 'bad.csv');
      expect(c.classification).toBeUndefined();
      expect(c.metadata?.loadWarnings).toContain(`The classification column was not read: line 3 holds ${bad}, which is not a whole number from 0 to 255.`);
      expect(c.pointCount).toBe(2);
    }
  });

  it('a normalised intensity stays named normalised in the next export', async () => {
    const src = cloudAt(pts, undefined, {
      intensity: Uint16Array.from([0, 1000, 30000, 65535, 12]),
      metadata: { intensityNormalisation: { rescaled: true, scans: [{ scan: 'Scan 1', rule: 'declared-limits', minimum: 0, maximum: 1 }] } },
    });
    for (const format of ['csv', 'xyz'] as const) {
      const first = text((await quick(src, format)).bytes);
      expect(first).toMatch(/intensity_normalised/);
      const back = await loadXyz(buf(first), `back.${format}`);
      expect([...back.intensity!]).toEqual([0, 1000, 30000, 65535, 12]);
      expect(back.metadata?.intensityNormalisation?.rescaled).toBe(true);
      for (const next of ['csv', 'xyz'] as const) {
        const t = text((await quick(back, next)).bytes);
        expect(t).toMatch(next === 'csv' ? /^x,y,z,intensity_normalised\n/ : /# columns: x y z intensity_normalised/);
        if (next === 'xyz') expect(t).toContain('# intensity: normalised, scaled or shifted for display, not calibrated reflectance');
      }
    }
  });
});

describe('CSV is read by a default CSV reader', () => {
  it('header first and one row per point when values are flagged invalid', async () => {
    const src = cloudAt([[1, 2, 3], [4, 5, 6], [7, 8, 9]], undefined, {
      colors: Uint8Array.from([10, 20, 30, 40, 50, 60, 70, 80, 90]),
      intensity: Uint16Array.from([100, 200, 300]),
      attributeInvalid: Uint8Array.from([0, 2, 1]),
    });
    const { bytes } = await quick(src, 'csv');
    const { header, rows } = parseCsv(text(bytes));
    expect(header).toEqual(['x', 'y', 'z', 'r', 'g', 'b', 'intensity']);
    expect(rows).toHaveLength(3);
    expect(rows[1]![6]).toBe('');
    expect(rows[2]!.slice(3, 6)).toEqual(['', '', '']);
    expect(text(bytes)).not.toMatch(/^#/m);
  });

  it('a filtered subset carries source and kept counts and the selection in columns', async () => {
    const src = cloudAt([[0, 0, 10], [1, 0, 20], [2, 0, 30], [3, 0, 40]], undefined, {
      intensity: Uint16Array.from([100, 200, 300, 400]), classification: Uint8Array.from([2, 6, 2, 6]),
    });
    const view: PointExportView = {
      getClip: () => null,
      pointFilterFor(cloud: PointCloud) {
        const mask = new Uint8Array(256).fill(1);
        mask[6] = 0;
        const window: PointFilterWindow = {
          classActive: true, classMask: mask, elevActive: false, ...elevWindowFieldsFor(undefined, cloud.origin[2], 2),
          intenActive: true, intenMin: 0, intenMax: 250,
        };
        return { shown: true, accept: buildPointFilterAccept(cloud.positions, cloud.classification, cloud.intensity, window), window, elevWorld: undefined };
      },
    };
    const { name, bytes } = await quick(src, 'csv', view);
    expect(name).toBe('site-filtered.csv');
    const { header, rows } = parseCsv(text(bytes));
    expect(header).toEqual(['x', 'y', 'z', 'intensity', 'classification', 'classification_origin', 'source_points', 'read_points', 'sample_points', 'kept_points', 'point_kind', 'selection']);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(['0.000', '0.000', '10.000', '100', '2', 'source', '', '4', '4', '1', 'source-records', 'Filtered: 1 of 4 points: class filter hiding class 6, intensity filter 0 to 250']);
    // The reader reads the points and their classes past the extra columns.
    const back = await loadXyz(buf(bytes), name);
    expect(world(back)).toEqual([[0, 0, 10]]);
    expect([...back.classification!]).toEqual([2]);
  });

  it('a whole cloud with no classes keeps the plain x,y,z CSV', () => {
    const t = toCsv(cloudAt([[1, 2, 3]], undefined));
    expect(t).toBe('x,y,z\n1.000,2.000,3.000\n');
  });
});

/**
 * A scan as the viewer holds it: its class edit history and edit epoch, which
 * every edit (hand or whole-scan) moves, as Viewer.editClassification does.
 */
class EditedScan {
  readonly history = new ClassEditHistory();
  epoch = 0;
  readonly cloud: PointCloud;
  constructor(cloud: PointCloud) { this.cloud = cloud; }
  edit(fn: (b: Uint8Array) => void, to?: 'source' | 'cleared' | 'derived', method?: string): void {
    if (recordClassEdit(this.history, this.cloud, fn, to, method)) this.epoch++;
  }
  /** The viewer seam the quick export reads; the class edit state rides on the cloud. */
  view(): PointExportView {
    return {
      getClip: () => null,
      pointFilterFor: () => ({ shown: true, accept: undefined, window: { classActive: false, elevActive: false, intenActive: false } as unknown as PointFilterWindow, elevWorld: undefined }),
    };
  }
  undo(): void { stepClassEdit(this.history, this.cloud, 'undo'); }
  redo(): void { stepClassEdit(this.history, this.cloud, 'redo'); }
}

/** The quick export of a scan with its class edit state. */
async function quickEdited(scan: EditedScan, format: ExportFormat): Promise<Uint8Array> {
  const captured = capturePointExportRequest(format, { ...deps(scan.cloud, scan.view()), activeId: () => 'scan-1' });
  if (!captured || !('request' in captured)) throw new Error('no request');
  let out: Uint8Array | null = null;
  await writePointExport(captured.request, { loadExporters: () => import('../src/io/exporters'), download: (_n, bytes) => { out ??= bytes; } });
  return out!;
}

/** The one `classification_origin` value of a CSV, checked on every row. */
function originColumn(bytes: Uint8Array): string {
  const { header, rows } = parseCsv(text(bytes));
  const at = header.indexOf('classification_origin');
  expect(at).toBeGreaterThan(-1);
  const values = new Set(rows.map((r) => r[at]));
  expect(values.size).toBe(1);
  return [...values][0]!;
}

const EDITED_NOTE = '# classification: EDITED (points reclassified by hand in the viewer)';

describe('hand class edits are stated in the point list and read back', () => {
  const pts: ReadonlyArray<readonly [number, number, number]> = [[10, 20, 30], [11, 21, 31], [12, 22, 32]];
  const scan = (): EditedScan => new EditedScan(cloudAt(pts, undefined, { classification: Uint8Array.from([2, 5, 6]) }));
  const handEdit = (s: EditedScan): void => s.edit((b) => { b[1] = 9; });

  it('no edits: source, no EDITED line, reopens as source', async () => {
    const s = scan();
    const csv = await quickEdited(s, 'csv');
    expect(originColumn(csv)).toBe('source');
    const xyz = await quickEdited(s, 'xyz');
    expect(text(xyz)).not.toMatch(/# classification:/);
    for (const [bytes, name] of [[csv, 'back.csv'], [xyz, 'back.xyz']] as const) {
      const back = await loadXyz(buf(bytes), name);
      expect(back.classificationProvenance).toBe('source');
      expect(back.classMark.edited).toBeUndefined();
    }
  });

  it('source codes edited by hand: edited, kept through two reopen generations', async () => {
    const s = scan();
    handEdit(s);
    const csv = await quickEdited(s, 'csv');
    expect(originColumn(csv)).toBe('edited');
    const xyz = await quickEdited(s, 'xyz');
    expect(text(xyz).split('\n')).toContain(EDITED_NOTE);
    for (const [bytes, format] of [[csv, 'csv'], [xyz, 'xyz']] as const) {
      const back = await loadXyz(buf(bytes), `back.${format}`);
      expect([...back.classification!]).toEqual([2, 9, 6]);
      expect(back.classificationProvenance).toBe('source');
      expect(back.classMark.edited).toBe(true);
      expect(back.metadata?.loadWarnings ?? []).toEqual([]);
      // Reopened and exported again with no edit in this session: still edited.
      const again = await quickEdited(new EditedScan(back), format);
      if (format === 'csv') expect(originColumn(again)).toBe('edited');
      else expect(text(again).split('\n')).toContain(EDITED_NOTE);
      expect((await loadXyz(buf(again), `again.${format}`)).classMark.edited).toBe(true);
    }
  });

  it('derived codes: derived:<method> until a hand edit, then derived:<method>+edited', async () => {
    const s = scan();
    s.edit((b) => b.set([2, 2, 5]), 'derived', METHOD);
    expect(originColumn(await quickEdited(s, 'csv'))).toBe(`derived:${METHOD}`);
    expect(text(await quickEdited(s, 'xyz'))).not.toContain(EDITED_NOTE);
    handEdit(s);
    const csv = await quickEdited(s, 'csv');
    expect(originColumn(csv)).toBe(`derived:${METHOD}+edited`);
    const xyz = await quickEdited(s, 'xyz');
    expect(text(xyz)).toMatch(/# classification: DERIVED/);
    expect(text(xyz).split('\n')).toContain(EDITED_NOTE);
    for (const [bytes, name] of [[csv, 'back.csv'], [xyz, 'back.xyz']] as const) {
      const back = await loadXyz(buf(bytes), name);
      expect(back.classificationProvenance).toBe('derived');
      expect(back.derivedMethod).toBe(METHOD);
      expect(back.classMark.edited).toBe(true);
      expect(classificationOriginValue(back)).toBe(`derived:${METHOD}+edited`);
    }
  });

  it('cleared codes edited by hand: cleared+edited', async () => {
    const s = scan();
    s.edit((b) => b.fill(1), 'cleared');
    expect(originColumn(await quickEdited(s, 'csv'))).toBe('cleared');
    handEdit(s);
    const back = await loadXyz(buf(await quickEdited(s, 'csv')), 'back.csv');
    expect(back.classificationProvenance).toBe('cleared');
    expect(back.classMark.edited).toBe(true);
  });

  it('a clear or derive alone moves the epoch but is not a hand edit', () => {
    expect(classesHandEdited({ classificationProvenance: 'source' })).toBe(false);
    expect(classesHandEdited({ classificationProvenance: 'source', classHandEdits: true })).toBe(true);
    expect(classesHandEdited({ classificationProvenance: 'derived' })).toBe(false);
    expect(classesHandEdited({ classificationProvenance: 'derived', classHandEdits: true })).toBe(true);
    expect(classesHandEdited({ classificationProvenance: 'cleared' })).toBe(false);
    expect(classesHandEdited({ classificationProvenance: 'none', classHandEdits: true })).toBe(false);
  });

  it('a clear then Undo leaves no hand edit in the CSV', async () => {
    const s = scan();
    s.edit((b) => b.fill(1), 'cleared');
    s.undo();
    expect(s.epoch).toBeGreaterThan(0);
    expect(originColumn(await quickEdited(s, 'csv'))).toBe('source');
    expect(text(await quickEdited(s, 'xyz'))).not.toContain(EDITED_NOTE);
  });

  it('a hand edit then Undo leaves none; Redo brings it back', async () => {
    const s = scan();
    handEdit(s);
    s.undo();
    expect(originColumn(await quickEdited(s, 'csv'))).toBe('source');
    s.redo();
    expect(originColumn(await quickEdited(s, 'csv'))).toBe('edited');
  });

  it('a subset of reopened edited codes stays edited', async () => {
    const back = await loadXyz(buf('x,y,z,classification,classification_origin\n1,2,3,2,edited\n4,5,6,6,edited\n'), 'e.csv');
    const part = subsetCloud(back, Uint32Array.from([1]));
    expect(part.classMark.edited).toBe(true);
    expect(classificationOriginValue(part)).toBe('edited');
  });

  it('reopened edited codes: a clear drops the mark, Restore earlier classes brings it back', async () => {
    const back = await loadXyz(buf('x,y,z,classification,classification_origin\n1,2,3,2,edited\n4,5,6,6,edited\n'), 'e.csv');
    const s = new EditedScan(back);
    s.edit((b) => b.fill(1), 'cleared');
    expect(classificationOriginValue(back)).toBe('cleared');
    s.edit((b) => b.set(back.originalClassification!), 'source');
    expect(classificationOriginValue(back)).toBe('edited');
  });

  it('reads edited values in any case, and refuses source+edited', async () => {
    const ok = await loadXyz(buf('x,y,z,classification,classification_origin\n1,2,3,2,Cleared+Edited\n'), 'c.csv');
    expect(ok.classificationProvenance).toBe('cleared');
    expect(ok.classMark.edited).toBe(true);
    const bad = await loadXyz(buf('x,y,z,classification,classification_origin\n1,2,3,2,source+edited\n'), 's.csv');
    expect(bad.classMark.edited).toBeUndefined();
    expect(bad.metadata?.loadWarnings).toContain('The classification_origin value "source+edited" was not read; it is not source, edited, cleared, derived or unknown.');
  });

  it('mixed rows: the strongest base and the edit are both kept', async () => {
    const c = await loadXyz(buf('x,y,z,classification,classification_origin\n1,2,3,2,edited\n4,5,6,6,derived:m@1\n'), 'm.csv');
    expect(c.classificationProvenance).toBe('derived');
    expect(c.classMark.edited).toBe(true);
    expect(c.metadata?.loadWarnings?.some((w) => w.endsWith('the classes are marked derived and edited.'))).toBe(true);
  });
});

describe('a point list this app wrote', () => {
  const full = (name: string): PointCloud => new PointCloud({
    positions: Float32Array.from({ length: 12 }, (_, i) => i), origin: [400000, 5000000, 100], sourceFormat: 'las', name,
    colors: new Uint8Array(12).fill(9), intensity: Uint16Array.from([1, 200, 3000, 4]), classification: Uint8Array.from([1, 2, 2, 6]),
    returnNumber: new Uint8Array(4).fill(1), returnCount: new Uint8Array(4).fill(2), gpsTime: new Float64Array(4).fill(5.5),
    metadata: { crs: crsFromEpsg(25832) },
  });

  it.each(['scan.las', 'x, y, z and more.las', 'time x y z.xyz', 'id, y, x, z.csv', 'Fields: y x z.las'])('opens without a load warning, with the fields it left out named in its header: %s', async (name) => {
    for (const format of ['xyz', 'asc'] as const) {
      const bytes = convertCloud(full(name), { format, crsMode: 'keep' }).file!.bytes;
      expect(text(bytes)).toContain('# Conversion event ascii-fields-dropped: ');
      const back = await loadXyz(buf(bytes), 'back.xyz');
      expect(back.metadata?.loadWarnings ?? [], format).toEqual([]);
      const at: [number, number, number] = [0, 0, 0];
      back.worldXYZ(3, at);
      expect([back.pointCount, ...at]).toEqual([4, 400009, 5000010, 111]);
    }
  });

  it.each(['class', 'intensity', 'class, intensity'])('opens an export of v0.7.2 without a load warning about the fields it left out: %s', async (left) => {
    const old = ['# OpenLiDARViewer XYZ export', '# crs: none recorded', '# Software: OpenLiDARViewer 0.7.2', '# Source file: scan.las', '# Point basis: full file (2 points)', '# Classes edited in app: no',
      `# Conversion event ascii-fields-dropped: XYZ holds x, y, z and colour only. Not written for 2 points: ${left}. Use LAS 1.4 to keep them.`, '400000.000 5000001.000 102.000', '400003.000 5000004.000 105.000', ''].join('\n');
    const back = await loadXyz(buf(old), 'old.xyz');
    expect(back.metadata?.loadWarnings ?? []).toEqual([]);
    expect(back.pointCount).toBe(2);
  });

  it('still opens with a note added by hand above its header lines', async () => {
    const [product, ...rest] = text(convertCloud(full('scan.las'), { format: 'xyz', crsMode: 'keep' }).file!.bytes).split('\n');
    for (const note of ['x and y shifted to grid', 'lat and lon in decimal degrees', 'x y depth']) {
      const back = await loadXyz(buf([product, `# ${note}`, ...rest].join('\n')), 'back.xyz');
      const at: [number, number, number] = [0, 0, 0];
      back.worldXYZ(0, at);
      expect([back.pointCount, ...at], note).toEqual([4, 400000, 5000001, 102]);
    }
  });

  it('follows names a user adds behind a label', async () => {
    const back = await loadXyz(buf('# OpenLiDARViewer XYZ export\n# crs: EPSG:25832\n# Fields: time x y z\n400000.25 300 5000 12\n400000.5 301 5001 13\n'), 'a.xyz');
    const at: [number, number, number] = [0, 0, 0];
    back.worldXYZ(0, at);
    expect(at).toEqual([300, 5000, 12]);
  });
});
