/**
 * checkpointTerrain.test.ts: reading a checkpoint CSV and comparing it with
 * the displayed terrain grid, cell by containing cell.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { guessCheckpointColumns, mapCheckpointRows, readCheckpointTable, readUsage, type CheckpointRow, type CheckpointTable } from '../src/validation/checkpointCsv';
import { checkpointResultsCsv, sampleCheckpoints, summariseCheckpoints, CHECKPOINT_MIN_SAMPLE, type CheckpointGrid } from '../src/validation/checkpointTerrain';
import { rasterizeDtm } from '../src/terrain/ground/rasterizeDtm';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import { measureCheckpoints, readGround as readCoconinoGround, readMatched, PATHS as COCONINO } from './coconinoMeasurement';

const table = (text: string): CheckpointTable => {
  const t = readCheckpointTable(text);
  if ('refusal' in t) throw new Error(t.refusal);
  return t;
};

/** A 4 x 3 grid of 1 m cells at local (10, 20); world origin (500000, 4100000, 100). */
function grid(): CheckpointGrid {
  const cols = 4, rows = 3;
  const z = new Float32Array(cols * rows);
  const coverage = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { z[r * cols + c] = r * 10 + c; coverage[r * cols + c] = 2; }
  coverage[1 * cols + 2] = 0; z[1 * cols + 2] = NaN; // a gap
  coverage[2 * cols + 3] = 1; // interpolated
  return { z, coverage, cols, rows, cellSizeM: 1, originH1: 10, originH2: 20 };
}
const ORIGIN = { x: 500000, y: 4100000, z: 100 };
const row = (id: string, x: number, y: number, z: number, usage: CheckpointRow['usage'] = 'independent', extra: Partial<CheckpointRow> = {}): CheckpointRow =>
  ({ line: 2, id, x, y, z, usage, usageText: usage ?? '', stratum: null, sigma: null, problem: null, ...extra });

describe('checkpoint CSV', () => {
  it('reads comma, semicolon and tab files, skips comments and guesses the columns', () => {
    for (const [sep, text] of [
      [',', '# survey 2026\nName,Easting,Northing,Elevation,Type\nA1,500010.5,4100020.5,100.2,check\n'],
      [';', 'name;easting;northing;elevation;type\nA1;500010.5;4100020.5;100.2;check\n'],
      ['\t', 'name\teasting\tnorthing\televation\ttype\nA1\t500010.5\t4100020.5\t100.2\tcheck\n'],
    ] as const) {
      const t = table(text);
      expect(t.separator).toBe(sep);
      const m = guessCheckpointColumns(t.header);
      expect(m).toEqual({ id: 0, x: 1, y: 2, z: 3, usage: 4 });
      const [r] = mapCheckpointRows(t, m, null);
      expect(r).toMatchObject({ line: sep === ',' ? 3 : 2, id: 'A1', x: 500010.5, y: 4100020.5, z: 100.2, usage: 'independent', problem: null });
    }
  });

  it('refuses a file with no header, no rows or too few columns', () => {
    expect(readCheckpointTable('1,2,3\n4,5,6\n')).toHaveProperty('refusal');
    expect(readCheckpointTable('x,y,z\n')).toHaveProperty('refusal');
    expect(readCheckpointTable('x;y\n1;2\n')).toHaveProperty('refusal');
    expect(readCheckpointTable('\n# only a comment\n')).toHaveProperty('refusal');
  });

  it('keeps unreadable lines with the reason and never defaults a usage', () => {
    const t = table('id,x,y,z,usage,sigma\na,1,2,3,mystery,\nb,1,,3,independent,\nc,1,2,x,control,\nd,1,2,3,gcp,-1\n');
    const rows = mapCheckpointRows(t, guessCheckpointColumns(t.header), 'independent');
    expect(rows.map((r) => [r.id, r.usage, r.problem !== null])).toEqual([
      ['a', null, false], ['b', 'independent', true], ['c', 'control', true], ['d', 'control', true],
    ]);
    expect(readUsage('Parameter tuning')).toBe('parameter-tuning');
    expect(readUsage('CHK')).toBe('independent');
    expect(readUsage('')).toBeNull();
    const noUsage = table('x,y,z\n1,2,3\n');
    expect(mapCheckpointRows(noUsage, guessCheckpointColumns(noUsage.header), null)[0]!.usage).toBeNull();
    expect(mapCheckpointRows(noUsage, guessCheckpointColumns(noUsage.header), 'independent')[0]!.usage).toBe('independent');
  });
});

describe('checkpoints against the terrain grid', () => {
  it('places points by the containing cell, edges lower-inclusive, rows running north', () => {
    const s = sampleCheckpoints(grid(), ORIGIN, [
      row('sw', 500010, 4100020, 100), // exact lower-left corner: cell (0,0)
      row('edge', 500011, 4100020.5, 100), // on the x = 11 edge: cell (1,0)
      row('ne', 500013.999, 4100022.999, 100), // top-right cell (3,2), interpolated
      row('east', 500014, 4100020.5, 100), // x = 14 is outside
      row('south', 500010.5, 4100019.999, 100),
    ], null);
    expect(s.map((v) => [v.row.id, v.status, v.col, v.gridRow, v.terrainZ, v.provenance])).toEqual([
      ['sw', 'returned', 0, 0, 100, 'measured'],
      ['edge', 'returned', 1, 0, 101, 'measured'],
      ['ne', 'returned', 3, 2, 123, 'interpolated'],
      ['east', 'outside', null, null, null, null],
      ['south', 'outside', null, null, null, null],
    ]);
  });

  it('keeps a checkpoint over a gap in the denominator and never counts it as zero', () => {
    const rows: CheckpointRow[] = [];
    // 24 returned independent points, every difference exactly +0.5.
    for (let k = 0; k < 24; k++) {
      const c = k % 4, r = Math.floor(k / 4) % 3;
      if (c === 2 && r === 1) continue;
      rows.push(row(`p${k}`, 500010.5 + c, 4100020.5 + r, 100 + r * 10 + c - 0.5));
    }
    rows.push(row('gap', 500012.5, 4100021.5, 100)); // cell (2,1) has no height
    rows.push(row('gcp', 500010.5, 4100020.5, 99, 'control'));
    rows.push(row('unread', 500010.5, 4100020.5, 99, null));
    rows.push(row('bad', NaN, 1, 1, 'independent', { problem: 'X or Y is not a number.' }));
    const samples = sampleCheckpoints(grid(), ORIGIN, rows, 0.25);
    const gap = samples.find((v) => v.row.id === 'gap')!;
    expect(gap).toMatchObject({ status: 'nodata', eligible: true, terrainZ: null, difference: null, withinTolerance: null });
    const sum = summariseCheckpoints(samples, 0.25, 'standard-deviation');
    const returned = rows.length - 4;
    expect(sum).toMatchObject({ total: rows.length, rejected: 1, outside: 0, notIndependent: 2, eligible: returned + 1, returned, nodata: 1, withinTolerance: 0 });
    expect(sum.accuracy.status).toBe('reported');
    if (sum.accuracy.status !== 'reported') return;
    expect(sum.accuracy.pooled.n).toBe(returned);
    expect(sum.accuracy.pooled.rmse).toBeCloseTo(0.5, 6);
    expect(sum.accuracy.pooled.bias).toBeCloseTo(0.5, 6);
    expect(sum.accuracy.residuals.map((r) => r.id)).not.toContain('gcp');
    expect(sum.accuracy.residuals.map((r) => r.id)).not.toContain('gap');
  });

  it(`gives no accuracy figure under ${CHECKPOINT_MIN_SAMPLE} returned independent checkpoints`, () => {
    const samples = sampleCheckpoints(grid(), ORIGIN, [row('a', 500010.5, 4100020.5, 100)], null);
    const sum = summariseCheckpoints(samples, null, 'standard-deviation');
    expect(sum.accuracy.status).toBe('refused');
    expect(sum.withinTolerance).toBeNull();
  });

  it('writes one CSV row per checkpoint in file order', () => {
    const samples = sampleCheckpoints(grid(), ORIGIN, [
      row('a,1', 500010.5, 4100020.5, 99.75),
      row('gap', 500012.5, 4100021.5, 100),
      row('gcp', 500010.5, 4100020.5, 99, 'control'),
    ], 0.5);
    expect(checkpointResultsCsv(samples, 3).split('\n')).toEqual([
      'line,id,x,y,surveyed_z,usage,stratum,status,terrain_z,terrain_minus_survey,cell_height,in_accuracy,within_tolerance',
      '2,"a,1",500010.5,4100020.5,99.75,independent,,returned,100.000,0.250,measured,yes,yes',
      '2,gap,500012.5,4100021.5,100,independent,,nodata,,,,no,',
      '2,gcp,500010.5,4100020.5,99,control,,returned,100.000,1.000,measured,no,no',
      '',
    ]);
  });
});

/** 22 returned independent checkpoints p0..p21, every difference +0.5, as CSV lines. */
function independentLines(): string[] {
  const out: string[] = [];
  for (let k = 0, made = 0; made < 22; k++) {
    const c = k % 4, r = Math.floor(k / 4) % 3;
    if (c === 2 && r === 1) continue;
    out.push(`p${made},${500010.5 + c},${4100020.5 + r},${100 + r * 10 + c - 0.5},independent`);
    made++;
  }
  return out;
}
const summariseText = (text: string) => {
  const t = table(text);
  const samples = sampleCheckpoints(grid(), ORIGIN, mapCheckpointRows(t, guessCheckpointColumns(t.header), null), null);
  return summariseCheckpoints(samples, null, 'standard-deviation');
};

describe('checkpoint IDs that repeat across the file', () => {
  const head = 'id,x,y,z,usage';

  it('reports a figure for distinct IDs, control points included', () => {
    const sum = summariseText([head, ...independentLines(), 'g1,500010.5,4100020.5,99,control'].join('\n'));
    expect(sum.accuracy.status).toBe('reported');
  });

  it('gives no figure when an independent checkpoint ID is also listed as control', () => {
    const sum = summariseText([head, ...independentLines(), 'p3,500010.5,4100020.5,99,control'].join('\n'));
    expect(sum.accuracy).toMatchObject({ status: 'refused', reason: 'leakage', offendingIds: ['p3'] });
  });

  it('gives no figure when the control record of an independent ID cannot be read', () => {
    const sum = summariseText([head, ...independentLines(), 'p3,500010.5,4100020.5,x,control'].join('\n'));
    expect(sum.accuracy).toMatchObject({ status: 'refused', reason: 'leakage', offendingIds: ['p3'] });
  });

  it('gives no figure when an independent checkpoint ID also has a usage that cannot be read', () => {
    const sum = summariseText([head, ...independentLines(), 'p3,500010.5,4100020.5,99,mystery'].join('\n'));
    expect(sum.accuracy).toMatchObject({ status: 'refused', reason: 'unknown-usage', offendingIds: ['p3'] });
  });

  it('gives no figure when an independent checkpoint ID repeats with both copies on the terrain', () => {
    const sum = summariseText([head, ...independentLines(), 'p3,500010.5,4100020.5,99,independent'].join('\n'));
    expect(sum.accuracy).toMatchObject({ status: 'refused', reason: 'duplicate-id', offendingIds: ['p3'] });
  });

  it('gives no figure when an independent checkpoint ID repeats over a cell with no height or outside the terrain', () => {
    for (const extra of ['p3,500012.5,4100021.5,100,independent', 'p3,500020.5,4100021.5,100,independent']) {
      const sum = summariseText([head, ...independentLines(), extra].join('\n'));
      expect(sum.accuracy, extra).toMatchObject({ status: 'refused', reason: 'duplicate-id', offendingIds: ['p3'] });
    }
  });
});

describe('checkpoint results CSV text cells', () => {
  it('neutralises a leading formula character in IDs and strata and leaves numbers plain', () => {
    const samples = sampleCheckpoints(grid(), ORIGIN, [
      row('=HYPERLINK("http://x")', 500010.5, 4100020.5, 100.12, 'independent', { stratum: '+grass' }),
      row('-1', 500010.5, 4100020.5, 100.12, 'independent', { stratum: '@cover' }),
      row('a', 500010.5, 4100020.5, 100.12, null, { usageText: '=1+1' }),
    ], null);
    expect(checkpointResultsCsv(samples, 3).split('\n').slice(1, 4)).toEqual([
      `2,"'=HYPERLINK(""http://x"")",500010.5,4100020.5,100.12,independent,"'+grass",returned,100.000,-0.120,measured,yes,`,
      `2,"'-1",500010.5,4100020.5,100.12,independent,"'@cover",returned,100.000,-0.120,measured,yes,`,
      '2,a,500010.5,4100020.5,100.12,not read: =1+1,,returned,100.000,-0.120,measured,no,',
    ]);
  });
});

describe('regression against the published checkpoint protocols', () => {
  const MARSH = resolve(__dirname, '../validation/terrain-field');
  const ground = resolve(MARSH, 'crops/marsh-island__ground.f32');
  const ckpts = resolve(MARSH, 'references/marsh-island__checkpoints.json');

  it.runIf(existsSync(ground) && existsSync(ckpts))('Marsh Island: the same checkpoints return and give the same differences', () => {
    const buf = readFileSync(ground);
    const f = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    const pts: TerrainPoint[] = [];
    for (let i = 0; i < f.length / 3; i++) pts.push({ x: f[i * 3]!, y: f[i * 3 + 1]!, z: f[i * 3 + 2]! });
    const CELL = 0.5;
    let maxX = 0, maxY = 0;
    for (const p of pts) { if (p.x > maxX) maxX = p.x; if (p.y > maxY) maxY = p.y; }
    const cols = Math.ceil(maxX / CELL) + 1, rows = Math.ceil(maxY / CELL) + 1;
    const z = rasterizeDtm(pts, new Uint8Array(pts.length).fill(1), { grid: { originH1: 0, originH2: 0, cols, rows, cellSizeM: CELL }, aggregation: 'mean' }).z;
    const coverage = Uint8Array.from(z, (v) => (Number.isFinite(v) ? 2 : 0));
    const cps = (JSON.parse(readFileSync(ckpts, 'utf8')) as { checkpoints: { id: number; e: number; n: number; z: number }[] }).checkpoints;
    const samples = sampleCheckpoints({ z, coverage, cols, rows, cellSizeM: CELL, originH1: 0, originH2: 0 }, { x: 0, y: 0, z: 0 },
      cps.map((c) => row(String(c.id), c.e, c.n, c.z)), null);
    // The protocol in tests/marshIslandCheckpoints.test.ts, computed again here.
    const expected: number[] = [];
    for (const c of cps) {
      const col = Math.floor(c.e / CELL), r = Math.floor(c.n / CELL);
      if (col < 0 || col >= cols || r < 0 || r >= rows) continue;
      const v = z[r * cols + col]!;
      if (Number.isFinite(v)) expected.push(v - c.z);
    }
    const got = samples.filter((s) => s.status === 'returned').map((s) => s.difference);
    expect(got).toEqual(expected);
    expect(got.length).toBe(101);
    const sum = summariseCheckpoints(samples, null, 'standard-deviation');
    expect(sum.eligible).toBe(sum.returned + sum.nodata);
    expect(sum.returned + sum.nodata + sum.outside).toBe(cps.length);
  });

  it.runIf(existsSync(COCONINO.ground) && existsSync(COCONINO.matched))('Coconino: each local window gives the published measurement', () => {
    const pts = readCoconinoGround();
    const cps = readMatched();
    const published = measureCheckpoints(pts, cps);
    const HALO = 4, CELL = 1; // HALO_M and CELL_M in tests/coconinoMeasurement.ts
    let used = 0;
    cps.forEach((c, k) => {
      const oH1 = Math.floor(c.e) - HALO, oH2 = Math.floor(c.n) - HALO, span = 2 * HALO + 1;
      const local = pts.filter((p) => p.x >= oH1 && p.x < oH1 + span && p.y >= oH2 && p.y < oH2 + span);
      const z = local.length
        ? rasterizeDtm(local, new Uint8Array(local.length).fill(1), { grid: { originH1: oH1, originH2: oH2, cols: span, rows: span, cellSizeM: CELL }, aggregation: 'mean' }).z
        : new Float32Array(span * span).fill(NaN);
      const coverage = Uint8Array.from(z, (v) => (Number.isFinite(v) ? 2 : 0));
      const [s] = sampleCheckpoints({ z, coverage, cols: span, rows: span, cellSizeM: CELL, originH1: oH1, originH2: oH2 }, { x: 0, y: 0, z: 0 }, [row(c.id, c.e, c.n, c.z)], null);
      const p = published[k]!;
      expect(s!.status === 'returned', c.id).toBe(p.state === 'measured');
      if (p.state === 'measured') { expect(s!.difference).toBe(p.residualM); used++; }
    });
    expect(used).toBe(58);
  });
});
