/**
 * Selection history through LAS and XYZ: the counts, the source-record or
 * centroid meaning and the filter text an OLV CSV states survive CSV -> LAS ->
 * CSV and CSV -> XYZ -> CSV, and a native selection written to LAS or XYZ and
 * reopened states it in its next CSV. Files that carry no history reopen with
 * none.
 */
import { describe, it, expect } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';
import { loadLas } from '../src/io/loadLas';
import { PointCloud } from '../src/model/PointCloud';
import { exportCloudBytes, toCsv } from '../src/io/exporters';
import { convertCloud } from '../src/convert/convertCloud';
import { xyzCrsOf } from '../src/convert/writeAscii';
import { OLV_DECLARATION_PREFIX, olvDeclarationLine, parseOlvDeclaration } from '../src/io/olvDeclaration';
import { readXyzSelectionLine, xyzSelectionLine, type InheritedSelection } from '../src/io/olvSelection';

const buf = (u: Uint8Array | string): ArrayBuffer => {
  const b = typeof u === 'string' ? new TextEncoder().encode(u) : u;
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const latin1 = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);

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
  return rest.map((l) => Object.fromEntries(names.map((n, i) => [n, split(l)[i]!])));
}

/** Every row's counts and text, which must be one value for the file. */
function historyOf(csv: string): { rows: number; h: Record<string, string> } {
  const rows = rowsOf(csv);
  const keys = ['source_points', 'read_points', 'sample_points', 'kept_points', 'point_kind', 'selection'];
  const h = Object.fromEntries(keys.map((k) => [k, rows[0]?.[k] ?? '']));
  for (const r of rows) for (const k of keys) expect(r[k] ?? '').toBe(h[k]);
  return { rows: rows.length, h };
}

const line = (n: number, z0: number): Float32Array => {
  const p = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) p.set([400 + i, 800 + i, z0 + i], i * 3);
  return p;
};

const crs = xyzCrsOf(null);
const xyzOf = (c: PointCloud, scope?: Parameters<typeof exportCloudBytes>[5]): Uint8Array => exportCloudBytes(c, 'xyz', false, undefined, undefined, scope, crs);

/** A centroid CSV: 3 of 10 voxel centroids of a 1,500,000-point source, kept by an elevation filter. */
async function centroidCsv(): Promise<string> {
  const source = new PointCloud({ positions: line(10, 1), origin: [0, 0, 0], sourceFormat: 'las', name: 'big.las', declaredPointCount: 1_500_000, decodedPointCount: 1_500_000, pointReduction: 'voxel-centroids' });
  const kept = new PointCloud({ positions: line(3, 1), origin: [0, 0, 0], sourceFormat: 'las', name: 'big.las', declaredPointCount: 1_500_000, decodedPointCount: 1_500_000, pointReduction: 'voxel-centroids' });
  return new TextDecoder().decode(exportCloudBytes(kept, 'csv', false, undefined, undefined, { basis: source, note: 'Filtered: 3 of 10 points: elevation filter', suffix: '-filtered' }));
}

const CENTROID = { source_points: '1500000', read_points: '1500000', sample_points: '10', kept_points: '3', point_kind: 'voxel-centroids' };

describe('selection history through LAS and XYZ', () => {
  it('CSV -> LAS -> CSV keeps the counts, the centroid meaning and the filter', async () => {
    const first = historyOf(await centroidCsv());
    expect(first.h).toMatchObject(CENTROID);
    const reopened = await loadXyz(buf(await centroidCsv()), 'big-filtered.csv');
    for (const format of ['las', 'las14'] as const) {
      const { file } = convertCloud(reopened, { format });
      expect(latin1(file!.bytes)).toContain(`${OLV_DECLARATION_PREFIX} sel-source=1500000; sel-read=1500000; sel-sample=10; sel-kept=3; sel-kind=voxel-centroids; sel-text=`);
      const las = await loadLas(buf(file!.bytes), 'las', 'big.las');
      expect(las.metadata?.inheritedSelection).toMatchObject({ sourcePoints: 1_500_000, readPoints: 1_500_000, samplePoints: 10, keptPoints: 3, pointKind: 'voxel-centroids' });
      const next = historyOf(toCsv(las));
      expect(next.rows).toBe(3);
      expect(next.h).toMatchObject(CENTROID);
      expect(next.h.selection).toContain('Filtered: 3 of 10 points: elevation filter');
      expect(next.h.selection).toContain('voxel');
    }
  });

  it('CSV -> XYZ -> CSV keeps the counts, the centroid meaning and the filter', async () => {
    const reopened = await loadXyz(buf(await centroidCsv()), 'big-filtered.csv');
    const xyz = new TextDecoder().decode(xyzOf(reopened));
    expect(xyz).toContain('# OpenLiDARViewer selection v1: source=1500000; read=1500000; sample=10; kept=3; kind=voxel-centroids; text=');
    const again = await loadXyz(buf(xyz), 'big.xyz');
    expect(again.pointCount).toBe(3);
    const next = historyOf(toCsv(again));
    expect(next.h).toMatchObject(CENTROID);
    expect(next.h.selection).toContain('Filtered: 3 of 10 points: elevation filter');
  });

  it('a second pass through LAS and then XYZ still states the original source', async () => {
    const reopened = await loadXyz(buf(await centroidCsv()), 'c.csv');
    const las = await loadLas(buf(convertCloud(reopened, { format: 'las' }).file!.bytes), 'las', 'c.las');
    const xyz = await loadXyz(buf(xyzOf(las)), 'c.xyz');
    const las2 = await loadLas(buf(convertCloud(xyz, { format: 'las14' }).file!.bytes), 'las', 'c2.las');
    expect(historyOf(toCsv(las2)).h).toMatchObject(CENTROID);
  });

  it('a native one-of-four selection written to LAS or XYZ and reopened keeps it', async () => {
    const source = new PointCloud({ positions: line(4, 100), origin: [0, 0, 0], sourceFormat: 'las', name: 'four.las', declaredPointCount: 4, decodedPointCount: 4 });
    const kept = new PointCloud({ positions: line(1, 100), origin: [0, 0, 0], sourceFormat: 'las', name: 'four.las', declaredPointCount: 4, decodedPointCount: 4 });
    const note = 'Filtered: 1 of 4 points: elevation filter';
    const native = { source_points: '4', read_points: '4', sample_points: '4', kept_points: '1', point_kind: 'source-records' };

    const { file } = convertCloud(kept, { format: 'las', scopeNote: note, scopeBasis: source });
    const fromLas = await loadLas(buf(file!.bytes), 'las', 'four-clip.las');
    const a = historyOf(toCsv(fromLas));
    expect(a.h).toMatchObject(native);
    expect(a.h.selection).toBe(`Earlier export: ${note}`);

    const fromXyz = await loadXyz(buf(xyzOf(kept, { basis: source, note, suffix: '-filtered' })), 'four-filtered.xyz');
    const b = historyOf(toCsv(fromXyz));
    expect(b.h).toMatchObject(native);
    expect(b.h.selection).toBe(`Earlier export: ${note}`);
  });

  it('an interrupted LAS written to LAS keeps 1,500,000 / 4 / 4 / 4', async () => {
    const four = new PointCloud({ positions: line(4, 200), origin: [0, 0, 0], sourceFormat: 'las', name: 'cut.las' });
    const bytes = convertCloud(four, { format: 'las' }).file!.bytes.slice();
    new DataView(bytes.buffer).setUint32(107, 1_500_000, true);
    const cut = await loadLas(buf(bytes), 'las', 'cut.las');
    const again = await loadLas(buf(convertCloud(cut, { format: 'las' }).file!.bytes), 'las', 'cut2.las');
    expect(historyOf(toCsv(again)).h).toMatchObject({ source_points: '1500000', read_points: '4', sample_points: '4', kept_points: '4' });
  });

  it('a whole source and a file from another writer reopen with no history', async () => {
    const whole = new PointCloud({ positions: line(3, 1), origin: [0, 0, 0], sourceFormat: 'las', name: 'w.las', declaredPointCount: 3 });
    const { file } = convertCloud(whole, { format: 'las' });
    expect(latin1(file!.bytes)).not.toContain('sel-');
    expect((await loadLas(buf(file!.bytes), 'las', 'w.las')).metadata?.inheritedSelection).toBeUndefined();
    expect(new TextDecoder().decode(xyzOf(whole))).not.toContain('selection v1');
    // The structured line only counts in an OLV XYZ.
    const foreign = `# made elsewhere\n# ${xyzSelectionLine({ sourcePoints: 9, readPoints: 9, samplePoints: 9, keptPoints: 1, pointKind: 'source-records', selection: 'x' })}\n1 2 3\n`;
    expect((await loadXyz(buf(foreign), 'f.xyz')).metadata?.inheritedSelection).toBeUndefined();
  });

  it('the record round-trips text with separators, and unknown counts stay unknown', () => {
    const h: InheritedSelection = { sourcePoints: null, readPoints: 4, samplePoints: 4, keptPoints: 1, pointKind: null, selection: 'Filtered: 1 of 4; class = 2, "ground"' };
    expect(readXyzSelectionLine(`# ${xyzSelectionLine(h)}`)).toEqual(h);
    const d = parseOlvDeclaration(olvDeclarationLine({ selection: h })!);
    expect(d?.selection).toEqual(h);
    expect(readXyzSelectionLine('# OpenLiDARViewer selection v1: kept=1; text=%E0%A4%A')).toBeNull();
  });
});

describe('OLV XYZ files appended to one file', () => {
  const big = (n: number, declared: number, z0: number): PointCloud =>
    new PointCloud({ positions: line(n, z0), origin: [0, 0, 0], sourceFormat: 'las', name: 'src.las', declaredPointCount: declared, decodedPointCount: declared });
  /** 2 of 4 points from a 1,000-point source. */
  const a = (): string => new TextDecoder().decode(xyzOf(big(2, 1000, 10), { basis: big(4, 1000, 10), note: 'Filtered: 2 of 4 points: elevation filter', suffix: '-filtered' }));
  /** 3 of 4 points from a 9,000,000-point source. */
  const b = (): string => new TextDecoder().decode(xyzOf(big(3, 9_000_000, 50), { basis: big(4, 9_000_000, 50), note: 'Filtered: 3 of 4 points: elevation filter', suffix: '-filtered' }));
  /** Rows with no OLV header. */
  const plain = '1 2 3\n4 5 6\n7 8 9\n';

  async function appended(...parts: string[]): Promise<{ cloud: PointCloud; h: Record<string, string> }> {
    const cloud = await loadXyz(buf(parts.join('')), 'both.xyz');
    return { cloud, h: historyOf(toCsv(cloud)).h };
  }

  it('each part alone keeps its own history', async () => {
    expect((await appended(a())).h).toMatchObject({ source_points: '1000', kept_points: '2' });
    expect((await appended(b())).h).toMatchObject({ source_points: '9000000', kept_points: '3' });
  });

  it('two different selections are mixed in either order, with the load warning', async () => {
    const ab = await appended(a(), b());
    const ba = await appended(b(), a());
    for (const { cloud, h } of [ab, ba]) {
      expect(cloud.pointCount).toBe(5);
      expect(cloud.metadata?.inheritedSelection).toMatchObject({ mixed: true, sourcePoints: null, readPoints: null, samplePoints: null, keptPoints: null, pointKind: 'source-records' });
      expect((cloud.metadata?.loadWarnings ?? []).join(' ')).toContain('different earlier selections');
      expect(h).toMatchObject({ source_points: '', read_points: '', sample_points: '', kept_points: '5', point_kind: 'source-records' });
      expect(h.selection).toContain('mixed: rows came from different selections');
    }
    expect(ab.h).toEqual(ba.h);
  });

  it('a selection in only one part is mixed in either order', async () => {
    const ap = await appended(a(), plain);
    const pa = await appended(plain, a());
    for (const { cloud, h } of [ap, pa]) {
      expect(cloud.pointCount).toBe(5);
      expect(cloud.metadata?.inheritedSelection).toMatchObject({ mixed: true, sourcePoints: null, pointKind: null });
      expect((cloud.metadata?.loadWarnings ?? []).join(' ')).toContain('different earlier selections');
      expect(h).toMatchObject({ source_points: '', kept_points: '5', point_kind: '' });
    }
    expect(ap.h).toEqual(pa.h);
  });

  it('a plain XYZ with an OLV header in the middle is not given its history', async () => {
    const xa = await appended(plain, a(), plain);
    expect(xa.cloud.metadata?.inheritedSelection?.mixed).toBe(true);
  });

  /** The history the next CSV states after the cloud goes out as CSV, XYZ and LAS and is reopened. */
  async function nextExports(cloud: PointCloud): Promise<Array<{ h: Record<string, string>; warnings: string }>> {
    const las = convertCloud(cloud, { format: 'las' }).file!.bytes;
    const reopened = [
      await loadXyz(buf(new TextEncoder().encode(toCsv(cloud))), 'next.csv'),
      await loadXyz(buf(xyzOf(cloud)), 'next.xyz'),
      await loadLas(buf(las), 'las', 'next.las'),
    ];
    return reopened.map((again) => ({ h: historyOf(toCsv(again)).h, warnings: (again.metadata?.loadWarnings ?? []).join(' ') }));
  }

  it('one export joined to itself keeps its selection and states the extra rows', async () => {
    const { cloud, h } = await appended(a(), a());
    expect(cloud.pointCount).toBe(4);
    expect(cloud.metadata?.inheritedSelection).toMatchObject({ sourcePoints: 1000, samplePoints: 4, keptPoints: 2, pointKind: 'source-records' });
    expect(cloud.metadata?.inheritedSelection?.mixed).toBeUndefined();
    const warnings = (cloud.metadata?.loadWarnings ?? []).join(' ');
    expect(warnings).toContain('The file holds 4 rows, more than the 2 its earlier export wrote; parts may repeat.');
    expect(warnings).not.toContain('different earlier selections');
    expect(h).toMatchObject({ source_points: '1000', read_points: '1000', sample_points: '4', kept_points: '4', point_kind: 'source-records' });
    expect(h.selection).toContain('Filtered: 2 of 4 points: elevation filter');
    expect(h.selection).toContain('reopened file held 4 rows, more than the 2 its export wrote, so parts may repeat');
    expect(h.selection).not.toContain('mixed');
    for (const next of await nextExports(cloud)) {
      expect(next.h).toEqual(h);
      expect(next.warnings).not.toContain('more than the');
    }
  });

  it('three copies of one export state three times its rows', async () => {
    const { cloud, h } = await appended(a(), a(), a());
    expect(cloud.metadata?.inheritedSelection).toMatchObject({ keptPoints: 2 });
    expect(h.kept_points).toBe('6');
    expect(h.selection).toContain('reopened file held 6 rows, more than the 2 its export wrote');
  });

  it('one export followed by rows with no header stays mixed through the next exports', async () => {
    const { cloud, h } = await appended(a(), plain);
    expect(cloud.metadata?.inheritedSelection?.mixed).toBe(true);
    expect((cloud.metadata?.loadWarnings ?? []).join(' ')).not.toContain('more than the');
    expect(h.selection).not.toContain('reopened file held');
    for (const next of await nextExports(cloud)) expect(next.h).toEqual(h);
  });

  it('two different selections stay mixed through the next exports', async () => {
    const { cloud, h } = await appended(a(), b());
    expect((cloud.metadata?.loadWarnings ?? []).join(' ')).not.toContain('more than the');
    expect(h.selection).not.toContain('reopened file held');
    for (const next of await nextExports(cloud)) {
      expect(next.h).toEqual(h);
      expect(next.h.source_points).toBe('');
    }
  });
});

describe('display-sample and voxel-centroid conversions state their subset', () => {
  const voxel = (): PointCloud => new PointCloud({ positions: line(4, 1), origin: [0, 0, 0], sourceFormat: 'las', name: 'v.las', declaredPointCount: 1_500_000, decodedPointCount: 1_500_000, pointReduction: 'voxel-centroids' });
  const strided = (): PointCloud => new PointCloud({ positions: line(4, 1), origin: [0, 0, 0], sourceFormat: 'las', name: 's.las', declaredPointCount: 40, decodedPointCount: 4, loadStride: 10 });
  const VOXEL = { source_points: '1500000', read_points: '1500000', sample_points: '4', kept_points: '4', point_kind: 'voxel-centroids' };
  const SAMPLE = { source_points: '40', read_points: '4', sample_points: '4', kept_points: '4', point_kind: 'source-records' };

  for (const displaySample of [null, { held: 4, source: 1_500_000 }]) {
    it(`voxel centroids to LAS and XYZ reopen as centroids of the declared source (display sample ${displaySample ? 'set' : 'unset'})`, async () => {
      const las = convertCloud(voxel(), { format: 'las14', displaySample }).file!.bytes;
      expect(latin1(las)).toContain(`${OLV_DECLARATION_PREFIX} sel-source=1500000; sel-read=1500000; sel-sample=4; sel-kept=4; sel-kind=voxel-centroids; sel-text=`);
      const fromLas = await loadLas(buf(las), 'las', 'v.las');
      expect(historyOf(toCsv(fromLas)).h).toMatchObject(VOXEL);
      expect(historyOf(toCsv(fromLas)).h.selection).toContain('voxel centroid');

      const xyz = convertCloud(voxel(), { format: 'xyz', displaySample, allowSpectralLoss: true }).file!.bytes;
      expect(new TextDecoder().decode(xyz)).toContain('# OpenLiDARViewer selection v1: source=1500000; read=1500000; sample=4; kept=4; kind=voxel-centroids; text=');
      const fromXyz = await loadXyz(buf(xyz), 'v.xyz');
      expect(historyOf(toCsv(fromXyz)).h).toMatchObject(VOXEL);
    });
  }

  it('a strided display sample to LAS and XYZ reopens with the declared source count', async () => {
    const opts = { displaySample: { held: 4, source: 40 }, allowSpectralLoss: true };
    const fromLas = await loadLas(buf(convertCloud(strided(), { format: 'las', ...opts }).file!.bytes), 'las', 's.las');
    expect(historyOf(toCsv(fromLas)).h).toMatchObject(SAMPLE);
    const fromXyz = await loadXyz(buf(convertCloud(strided(), { format: 'xyz', ...opts }).file!.bytes), 's.xyz');
    expect(historyOf(toCsv(fromXyz)).h).toMatchObject(SAMPLE);
  });

  it('convert and quick XYZ state the same history for the same cloud', async () => {
    const quick = await loadXyz(buf(xyzOf(voxel())), 'q.xyz');
    const converted = await loadXyz(buf(convertCloud(voxel(), { format: 'xyz', allowSpectralLoss: true }).file!.bytes), 'c.xyz');
    expect(historyOf(toCsv(converted)).h).toEqual(historyOf(toCsv(quick)).h);
  });
});

describe('the earlier-selection line names no format it cannot know', () => {
  it('a history restored from LAS or XYZ is not said to come from a CSV', async () => {
    const source = new PointCloud({ positions: line(4, 100), origin: [0, 0, 0], sourceFormat: 'las', name: 'four.las', declaredPointCount: 4, decodedPointCount: 4 });
    const kept = new PointCloud({ positions: line(1, 100), origin: [0, 0, 0], sourceFormat: 'las', name: 'four.las', declaredPointCount: 4, decodedPointCount: 4 });
    const note = 'Clipped: 1 of 4 points';
    const fromLas = await loadLas(buf(convertCloud(kept, { format: 'las', scopeNote: note, scopeBasis: source }).file!.bytes), 'las', 'c.las');
    const fromXyz = await loadXyz(buf(xyzOf(kept, { basis: source, note })), 'c.xyz');
    for (const reopened of [fromLas, fromXyz]) {
      const again = latin1(convertCloud(reopened, { format: 'las' }).file!.bytes);
      expect(again).toContain('Earlier selection (from the OpenLiDARViewer export this file was made from): source declared 4 points, 4 read, 4 held, 1 written.');
      expect(again).not.toContain('OpenLiDARViewer CSV this file');
      expect(new TextDecoder().decode(xyzOf(reopened))).not.toContain('OpenLiDARViewer CSV this file');
    }
  });
});
