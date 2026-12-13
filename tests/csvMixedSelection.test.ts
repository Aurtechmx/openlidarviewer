/**
 * CSV rows appended from two OLV exports under one header: each row's
 * selection is checked, so rows from different selections are not all given
 * the first row's history. The two single files keep their exact counts, and
 * both row orders give the same result.
 */
import { describe, it, expect } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { loadLas } from '../src/io/loadLas';
import { PointCloud } from '../src/model/PointCloud';
import { toCsv, exportCloudBytes } from '../src/io/exporters';
import { convertCloud } from '../src/convert/convertCloud';
import { MIXED_SELECTION } from '../src/io/olvSelection';
import { xyzCrsOf } from '../src/convert/writeAscii';

const buf = (u: Uint8Array | string): ArrayBuffer => {
  const b = typeof u === 'string' ? new TextEncoder().encode(u) : u;
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

/** RFC 4180 rows keyed by the header (no quoted line breaks in these files). */
function rowsOf(csv: string): Array<Record<string, string>> {
  const split = (l: string): string[] => {
    const out: string[] = [];
    let f = '';
    let q = false;
    for (let i = 0; i < l.length; i++) {
      const c = l[i]!;
      if (q) { if (c === '"' && l[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; } else if (c === '"') q = true; else if (c === ',') { out.push(f); f = ''; } else f += c;
    }
    out.push(f);
    return out;
  };
  const [head, ...rest] = csv.split('\n').filter((l) => l !== '');
  const names = split(head!);
  return rest.map((l) => { const v = split(l); expect(v).toHaveLength(names.length); return Object.fromEntries(names.map((n, i) => [n, v[i]!])); });
}

const line = (n: number, z0: number): Float32Array => {
  const p = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) p.set([400 + i, 800 + i, z0 + i], i * 3);
  return p;
};

/** One of four LAS returns, kept by an intensity filter. */
function filteredCsv(): string {
  const source = new PointCloud({ positions: line(4, 100), intensity: new Uint16Array([10, 20, 900, 30]), classification: new Uint8Array(4), origin: [0, 0, 0], sourceFormat: 'las', name: 'four.las', declaredPointCount: 4, decodedPointCount: 4 });
  const kept = new PointCloud({ positions: line(1, 102).map((v, i) => (i === 0 ? 402 : i === 1 ? 802 : v)), intensity: new Uint16Array([900]), classification: new Uint8Array(1), origin: [0, 0, 0], sourceFormat: 'las', name: 'four.las', declaredPointCount: 4, decodedPointCount: 4 });
  return new TextDecoder().decode(exportCloudBytes(kept, 'csv', false, undefined, undefined, { basis: source, note: 'Filtered: 1 of 4 points: intensity 500 to 1000', suffix: '-filtered' }));
}

/** An interrupted LAS: 1,500,000 declared, the four records the file holds. */
async function interruptedCsv(): Promise<string> {
  const four = new PointCloud({ positions: line(4, 200), intensity: new Uint16Array([1, 2, 3, 4]), origin: [0, 0, 0], sourceFormat: 'las', name: 'cut.las' });
  const { file } = convertCloud(four, { format: 'las' });
  const bytes = file!.bytes.slice();
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  v.setUint32(107, 1_500_000, true);
  if (bytes[25]! >= 4) v.setBigUint64(247, 1_500_000n, true);
  const cloud = await loadLas(buf(bytes), 'las', 'cut.las');
  expect(cloud.pointCount).toBe(4);
  return toCsv(cloud);
}

const COUNTS = ['source_points', 'read_points', 'sample_points', 'kept_points', 'point_kind'] as const;
const countsOf = (r: Record<string, string>): string[] => COUNTS.map((k) => r[k]!);

describe('appended OLV CSVs', () => {
  it('each single file keeps its exact counts', async () => {
    const a = rowsOf(toCsv(await loadXyz(buf(filteredCsv()), 'f.csv')));
    expect(a).toHaveLength(1);
    expect(countsOf(a[0]!)).toEqual(['4', '4', '4', '1', 'source-records']);
    expect(a[0]!.selection).toContain('Filtered: 1 of 4 points: intensity 500 to 1000');

    const b = rowsOf(toCsv(await loadXyz(buf(await interruptedCsv()), 'i.csv')));
    expect(b).toHaveLength(4);
    for (const r of b) expect(countsOf(r)).toEqual(['1500000', '4', '4', '4', 'source-records']);
  });

  it('rows from two selections are marked mixed, in either order, with no count added', async () => {
    const f = filteredCsv().split('\n').filter((l) => l !== '');
    const i = (await interruptedCsv()).split('\n').filter((l) => l !== '');
    expect(f[0]).toBe(i[0]);
    const orders = [[f[0], ...f.slice(1), ...i.slice(1)], [i[0], ...i.slice(1), ...f.slice(1)]].map((ls) => `${ls.join('\n')}\n`);
    const results = [];
    for (const csv of orders) {
      const cloud = await loadXyz(buf(csv), 'appended.csv');
      expect(cloud.pointCount).toBe(5);
      expect(cloud.metadata?.inheritedSelection).toMatchObject({ mixed: true, sourcePoints: null, readPoints: null, samplePoints: null, keptPoints: null, pointKind: 'source-records' });
      expect((cloud.metadata?.loadWarnings ?? []).join(' ')).toContain('different earlier selections');
      const rows = rowsOf(toCsv(cloud));
      expect(rows).toHaveLength(5);
      for (const r of rows) {
        expect(countsOf(r)).toEqual(['', '', '', '5', 'source-records']);
        expect(r.selection).toBe(`Earlier export: ${MIXED_SELECTION}`);
        expect(r.selection).not.toContain('1 of 4');
      }
      results.push(rows.map((r) => [r.x, r.y, r.z, ...countsOf(r), r.selection].join(',')).sort());
      // The next CSV reopens as mixed too.
      const again = await loadXyz(buf(toCsv(cloud)), 'again.csv');
      expect(again.metadata?.inheritedSelection?.mixed).toBe(true);
      expect(rowsOf(toCsv(again))[0]!.source_points).toBe('');
    }
    expect(results[0]).toEqual(results[1]);
  });

  it('a mixed history through LAS and XYZ stays mixed with the source count empty', async () => {
    const f = filteredCsv().split('\n').filter((l) => l !== '');
    const i = (await interruptedCsv()).split('\n').filter((l) => l !== '');
    const cloud = await loadXyz(buf(`${[...f, ...i.slice(1)].join('\n')}\n`), 'appended.csv');
    const { file } = convertCloud(cloud, { format: 'las' });
    const fromLas = await loadLas(buf(file!.bytes), 'las', 'm.las');
    expect(fromLas.metadata?.inheritedSelection?.mixed).toBe(true);
    for (const r of rowsOf(toCsv(fromLas))) expect(r.source_points).toBe('');
    const xyz = exportCloudBytes(cloud, 'xyz', false, undefined, undefined, undefined, xyzCrsOf(null));
    const fromXyz = await loadXyz(buf(xyz), 'm.xyz');
    expect(fromXyz.metadata?.inheritedSelection?.mixed).toBe(true);
    for (const r of rowsOf(toCsv(fromXyz))) expect(r.source_points).toBe('');
  });

  it('rows that all state one selection keep it', async () => {
    const f = filteredCsv().split('\n').filter((l) => l !== '');
    const twice = `${[f[0], f[1], f[1]].join('\n')}\n`;
    const cloud = await loadXyz(buf(twice), 'twice.csv');
    expect(cloud.metadata?.inheritedSelection).toMatchObject({ sourcePoints: 4, keptPoints: 1 });
    expect(cloud.metadata?.inheritedSelection?.mixed).toBeUndefined();
  });

  it('one CSV joined to itself keeps its selection and states the extra rows through the next exports', async () => {
    const f = filteredCsv();
    const cloud = await loadXyz(buf(f + f), 'joined.csv');
    expect(cloud.pointCount).toBe(2);
    expect(cloud.metadata?.inheritedSelection).toMatchObject({ sourcePoints: 4, samplePoints: 4, keptPoints: 1 });
    expect(cloud.metadata?.inheritedSelection?.mixed).toBeUndefined();
    const warnings = (cloud.metadata?.loadWarnings ?? []).join(' ');
    expect(warnings).toContain('The file holds 2 rows, more than the 1 its earlier export wrote; parts may repeat.');
    expect(warnings).not.toContain('different earlier selections');
    const rows = rowsOf(toCsv(cloud));
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(countsOf(r)).toEqual(['4', '4', '4', '2', 'source-records']);
      expect(r.selection).toContain('Filtered: 1 of 4 points: intensity 500 to 1000');
      expect(r.selection).toContain('reopened file held 2 rows, more than the 1 its export wrote, so parts may repeat');
    }
    const xyz = exportCloudBytes(cloud, 'xyz', false, undefined, undefined, undefined, xyzCrsOf(null));
    for (const [bytes, name] of [[toCsv(cloud), 'next.csv'], [xyz, 'next.xyz']] as const) {
      const again = await loadXyz(buf(bytes), name);
      expect((again.metadata?.loadWarnings ?? []).join(' ')).not.toContain('more than the');
      const next = rowsOf(toCsv(again));
      for (const r of next) expect([...countsOf(r), r.selection]).toEqual([...countsOf(rows[0]!), rows[0]!.selection]);
    }
  });

  it('a source_row_id column gives the exact count of repeated rows', async () => {
    const [head, row] = filteredCsv().split('\n').filter((l) => l !== '');
    const csv = (...ids: number[]): string => `${[`${head},source_row_id`, ...ids.map((id) => `${row},${id}`)].join('\n')}\n`;
    const repeated = await loadXyz(buf(csv(7, 7, 7)), 'ids.csv');
    expect((repeated.metadata?.loadWarnings ?? []).join(' ')).toContain('The file holds 3 rows, more than the 1 its earlier export wrote; 2 rows repeat a source_row_id.');
    expect(rowsOf(toCsv(repeated))[0]!.selection).toContain('reopened file held 3 rows, more than the 1 its export wrote, so 2 rows repeat a source_row_id');
    const distinct = await loadXyz(buf(csv(7, 8)), 'ids.csv');
    expect((distinct.metadata?.loadWarnings ?? []).join(' ')).toContain('more than the 1 its earlier export wrote; no source_row_id repeats.');
    expect(distinct.metadata?.inheritedSelection?.mixed).toBeUndefined();
  });

  it('a row with no selection among rows that state one makes the history mixed', async () => {
    const f = filteredCsv().split('\n').filter((l) => l !== '');
    const blank = f[1]!.replace(/,4,4,4,1,source-records,.*$/, ',,,,,,');
    expect(blank).not.toBe(f[1]);
    expect(blank.split(',')).toHaveLength(f[0]!.split(',').length);
    const cloud = await loadXyz(buf(`${[f[0], blank, f[1]].join('\n')}\n`), 'blank.csv');
    expect(cloud.metadata?.inheritedSelection?.mixed).toBe(true);
  });
});
