/**
 * The quick CSV states four counts with one meaning each (olvSelection.ts):
 * the source's declared count, the records read, the points held and the rows
 * written, and whether a row is a source record or a voxel centroid. Every
 * row is checked, parsed as a default CSV reader parses it. A reopened CSV
 * keeps that history, and the next CSV and LAS state it.
 */
import { describe, it, expect } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { loadPcd } from '../src/io/loadPcd';
import { PointCloud } from '../src/model/PointCloud';
import { capturePointExportRequest, writePointExport, type PointExportRequestDeps, type PointExportView } from '../src/app/pointExportRequest';
import { buildPointFilterAccept, elevWindowFieldsFor, type PointFilterWindow } from '../src/render/pointFilterAccept';
import { toCsv, type ExportFormat } from '../src/io/exporters';
import { convertCloud } from '../src/convert/convertCloud';
import { readInheritedSelection } from '../src/io/olvSelection';

const COLUMNS = ['source_points', 'read_points', 'sample_points', 'kept_points', 'point_kind', 'selection'];

function buf(u: Uint8Array | string): ArrayBuffer {
  const b = typeof u === 'string' ? new TextEncoder().encode(u) : u;
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}
const text = (b: Uint8Array): string => new TextDecoder().decode(b);

function deps(cloud: PointCloud, view?: PointExportView): PointExportRequestDeps {
  return {
    activeCloud: () => cloud,
    clipOffset: () => null,
    crs: () => null,
    isGeographic: () => false,
    baseName: (n) => n.replace(/\.[^.]+$/, ''),
    ...(view ? { view: () => view } : { clip: () => null }),
  };
}

async function quick(cloud: PointCloud, format: ExportFormat, view?: PointExportView): Promise<{ name: string; bytes: Uint8Array }> {
  const captured = capturePointExportRequest(format, deps(cloud, view));
  if (!captured || !('request' in captured)) throw new Error('no request');
  let out: { name: string; bytes: Uint8Array } | null = null;
  await writePointExport(captured.request, { loadExporters: () => import('../src/io/exporters'), download: (name, bytes) => { out ??= { name, bytes }; } });
  return out!;
}

/** An elevation filter keeping z from `min` to `max`. */
function elevationView(min: number, max: number): PointExportView {
  return {
    getClip: () => null,
    pointFilterFor(cloud: PointCloud) {
      const window: PointFilterWindow = {
        classActive: false, classMask: new Uint8Array(256).fill(1), elevActive: true,
        ...elevWindowFieldsFor([min, max], cloud.origin[2], 2),
        intenActive: false, intenMin: 0, intenMax: 65535,
      };
      return { shown: true, accept: buildPointFilterAccept(cloud.positions, cloud.classification, cloud.intensity, window), window, elevWorld: [min, max] as const };
    },
  };
}

/** RFC 4180, as Python's csv module and pandas read it: first row is the header. */
function parseCsv(t: string): { header: string[]; rows: Array<Record<string, string>> } {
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
  const [header, ...rest] = records;
  for (const r of rest) expect(r).toHaveLength(header!.length);
  return { header: header!, rows: rest.map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i]!]))) };
}

/** Every row's counts, which must be one value for the file. */
function countsOf(csv: string): { rows: number; counts: Record<string, string> } {
  const { header, rows } = parseCsv(csv);
  expect(header.slice(-COLUMNS.length)).toEqual(COLUMNS);
  const first = Object.fromEntries(COLUMNS.map((c) => [c, rows[0]![c]!]));
  for (const r of rows) for (const c of COLUMNS) expect(r[c]).toBe(first[c]);
  return { rows: rows.length, counts: first };
}

function line(n: number, z0 = 0): Float32Array {
  const p = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { p[i * 3] = i; p[i * 3 + 2] = z0 + i; }
  return p;
}

describe('CSV source counts', () => {
  it('complete source with an ordinary filter: declared, read, held and written', async () => {
    const cloud = new PointCloud({ positions: line(4, 100), origin: [0, 0, 0], sourceFormat: 'las', name: 'four.las', declaredPointCount: 4, decodedPointCount: 4 });
    const { bytes } = await quick(cloud, 'csv', elevationView(100.5, 101.5));
    const { rows, counts } = countsOf(text(bytes));
    expect(rows).toBe(1);
    expect(counts).toMatchObject({ source_points: '4', read_points: '4', sample_points: '4', kept_points: '1', point_kind: 'source-records' });
    expect(counts.selection).toMatch(/^Filtered: 1 of 4 points: elevation filter/);
  });

  it('a complete source written whole carries no selection columns', () => {
    const cloud = new PointCloud({ positions: line(3), origin: [0, 0, 0], sourceFormat: 'las', name: 'a.las', declaredPointCount: 3 });
    expect(toCsv(cloud).split('\n')[0]).toBe('x,y,z');
  });

  it('device-budget voxel sample: the source count is the declared one, rows are centroids', async () => {
    const cloud = new PointCloud({
      positions: line(10, 1), origin: [0, 0, 0], sourceFormat: 'las', name: 'big.las',
      declaredPointCount: 1_500_000, decodedPointCount: 1_500_000, pointReduction: 'voxel-centroids',
    });
    const { bytes } = await quick(cloud, 'csv', elevationView(1, 3.5));
    const { rows, counts } = countsOf(text(bytes));
    expect(rows).toBe(3);
    expect(counts).toMatchObject({ source_points: '1500000', read_points: '1500000', sample_points: '10', kept_points: '3', point_kind: 'voxel-centroids' });
    // The text states the same numbers.
    expect(counts.selection).toContain('10 of 1,500,000 points the source declared');
    expect(counts.selection).toContain('voxel centroid');
    expect(counts.selection).toContain('Filtered: 3 of 10 points');
  });

  it('a strided sample keeps source records and states the records read', () => {
    const cloud = new PointCloud({ positions: line(250), origin: [0, 0, 0], sourceFormat: 'las', name: 's.las', declaredPointCount: 1000, decodedPointCount: 250, loadStride: 4 });
    const { rows, counts } = countsOf(toCsv(cloud));
    expect(rows).toBe(250);
    expect(counts).toMatchObject({ source_points: '1000', read_points: '250', sample_points: '250', kept_points: '250', point_kind: 'source-records' });
  });

  it('partially resident stream: the source total, and the resident records', () => {
    const cloud = new PointCloud({
      positions: line(300), origin: [0, 0, 0], sourceFormat: 'laz', name: 'stream.copc.laz',
      declaredPointCount: 300, decodedPointCount: 300, sourceDeclaredPointCount: 46_000_000,
    });
    const { rows, counts } = countsOf(toCsv(cloud));
    expect(rows).toBe(300);
    expect(counts).toMatchObject({ source_points: '46000000', read_points: '300', sample_points: '300', kept_points: '300', point_kind: 'source-records' });
    expect(counts.selection).toContain('300 of 46,000,000 points the source declared');
  });

  it('interrupted PCD (declares 10, carries 4): 10 declared, 4 read and written', async () => {
    const pcd = [
      'VERSION 0.7', 'FIELDS x y z', 'SIZE 4 4 4', 'TYPE F F F', 'COUNT 1 1 1',
      'WIDTH 10', 'HEIGHT 1', 'VIEWPOINT 0 0 0 1 0 0 0', 'POINTS 10', 'DATA ascii',
      '401 802 150', '402 804 151', '403 806 152', '404 808 153', '',
    ].join('\n');
    const cloud = await loadPcd(buf(pcd), 'short.pcd');
    expect(cloud.pointCount).toBe(4);
    const { rows, counts } = countsOf(toCsv(cloud));
    expect(rows).toBe(4);
    expect(counts).toMatchObject({ source_points: '10', read_points: '4', sample_points: '4', kept_points: '4', point_kind: 'source-records' });
    expect(counts.selection).toContain('4 of 10 declared points read');
  });

  it('a source with no declared count leaves source_points empty', async () => {
    const cloud = new PointCloud({ positions: line(4, 100), origin: [0, 0, 0], sourceFormat: 'xyz', name: 'plain.xyz', decodedPointCount: 4 });
    const { bytes } = await quick(cloud, 'csv', elevationView(100.5, 101.5));
    const { counts } = countsOf(text(bytes));
    expect(counts).toMatchObject({ source_points: '', read_points: '4', sample_points: '4', kept_points: '1' });
  });
});

describe('a reopened CSV keeps its selection as history', () => {
  async function firstGeneration(): Promise<{ name: string; bytes: Uint8Array }> {
    const cloud = new PointCloud({
      positions: line(10, 1), origin: [0, 0, 0], sourceFormat: 'las', name: 'big.las',
      declaredPointCount: 1_500_000, decodedPointCount: 1_500_000, pointReduction: 'voxel-centroids',
    });
    return quick(cloud, 'csv', elevationView(1, 3.5));
  }

  it('CSV -> reopen -> CSV keeps the original counts and the centroid disclosure', async () => {
    const first = await firstGeneration();
    const reopened = await loadXyz(buf(first.bytes), first.name);
    expect(reopened.pointCount).toBe(3);
    expect(reopened.metadata?.inheritedSelection).toMatchObject({ sourcePoints: 1_500_000, readPoints: 1_500_000, samplePoints: 10, keptPoints: 3, pointKind: 'voxel-centroids' });
    // Exported whole: the history alone makes it a part of its source.
    const second = countsOf(toCsv(reopened));
    expect(second.rows).toBe(3);
    expect(second.counts).toMatchObject({ source_points: '1500000', read_points: '1500000', sample_points: '10', kept_points: '3', point_kind: 'voxel-centroids' });
    expect(second.counts.selection).toMatch(/^Earlier export: SUBSET: 10 of 1,500,000 points/);
    expect(second.counts.selection).toContain('Filtered: 3 of 10 points');
    // A third generation does not repeat the prefix.
    const third = countsOf(toCsv(await loadXyz(buf(toCsv(reopened)), 'g2.csv')));
    expect(third.counts.selection).toBe(second.counts.selection);
    expect(third.counts.source_points).toBe('1500000');
  });

  it('CSV -> reopen -> filter -> CSV states both selections', async () => {
    const first = await firstGeneration();
    const reopened = await loadXyz(buf(first.bytes), first.name);
    const { bytes } = await quick(reopened, 'csv', elevationView(1.5, 2.5));
    const { rows, counts } = countsOf(text(bytes));
    expect(rows).toBe(1);
    expect(counts).toMatchObject({ source_points: '1500000', sample_points: '10', kept_points: '1', point_kind: 'voxel-centroids' });
    expect(counts.selection).toMatch(/^Earlier export: .*Filtered: 3 of 10 points.*; Filtered: 1 of 3 points/);
  });

  it('CSV -> reopen -> LAS states the current basis and the earlier selection', async () => {
    const first = await firstGeneration();
    const reopened = await loadXyz(buf(first.bytes), first.name);
    const { file } = convertCloud(reopened, { format: 'las14' });
    const las = new TextDecoder('latin1').decode(file!.bytes);
    expect(las).toContain('Point basis: full file (3 points)');
    expect(las).toContain('Earlier selection (from the OpenLiDARViewer export this file was made from): source declared 1,500,000 points, 1,500,000 read, 10 held, 3 written. The points are voxel centroids, each averaged over source records, not source records.');
    expect(las).toContain('Filtered: 3 of 10 points: elevation filter');
  });

  it('a native one-of-four filter keeps its history through a reopen', async () => {
    const cloud = new PointCloud({ positions: line(4, 100), origin: [0, 0, 0], sourceFormat: 'las', name: 'four.las', declaredPointCount: 4, decodedPointCount: 4 });
    const first = await quick(cloud, 'csv', elevationView(100.5, 101.5));
    const reopened = await loadXyz(buf(first.bytes), first.name);
    const { counts } = countsOf(toCsv(reopened));
    expect(counts).toMatchObject({ source_points: '4', read_points: '4', sample_points: '4', kept_points: '1', point_kind: 'source-records' });
    const { file } = convertCloud(reopened, { format: 'las14' });
    const las = new TextDecoder('latin1').decode(file!.bytes);
    expect(las).toContain('source declared 4 points, 4 read, 4 held, 1 written. The points are source records. Filtered: 1 of 4 points');
  });

  it('a CSV with no selection columns reopens with no history', async () => {
    const reopened = await loadXyz(buf('x,y,z\n1,2,3\n'), 'plain.csv');
    expect(reopened.metadata?.inheritedSelection).toBeUndefined();
  });

  it('an earlier CSV (held count in source_points) keeps the source count unknown', () => {
    const h = readInheritedSelection(
      ['x', 'y', 'z', 'source_points', 'kept_points', 'selection'],
      ['1', '2', '3', '1097425', '10158', 'SUBSET: 1,097,425 of 1,500,000 points the source declared (73 %) (voxel-reduced: each point is a voxel centroid, ...)'],
    );
    expect(h).toMatchObject({ sourcePoints: null, samplePoints: 1_097_425, keptPoints: 10_158, pointKind: 'voxel-centroids' });
  });
});
