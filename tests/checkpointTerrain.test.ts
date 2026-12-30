/**
 * checkpointTerrain.test.ts: reading a checkpoint CSV and comparing it with
 * the displayed terrain grid, cell by containing cell.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { guessCheckpointColumns, mapCheckpointRows, readCheckpointTable, readUsage, type CheckpointRow, type CheckpointTable } from '../src/validation/checkpointCsv';
import { checkpointResultsCsv, compareCheckpoints, differenceText, resultsCsvDecimals, sampleCheckpoints, summariseCheckpoints, CHECKPOINT_MIN_SAMPLE, type CheckpointGrid, type CheckpointSample } from '../src/validation/checkpointTerrain';
import { rasterizeDtm } from '../src/terrain/ground/rasterizeDtm';
import type { TerrainPoint } from '../src/terrain/TerrainContracts';
import { checkpointRow, fixtureGrid, fixtureRows, FIXTURE_ORIGIN } from './helpers/checkpointFixture';
import { createHash } from 'node:crypto';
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
const CSV_HEAD = 'line,id,x,y,surveyed_z,usage,stratum,status,terrain_z,terrain_minus_survey,cell_height,eligible,in_accuracy,accuracy_status,within_tolerance,problem';
const csvOf = (samples: readonly CheckpointSample[], tolerance: number | null, decimals: number): string =>
  checkpointResultsCsv(samples, summariseCheckpoints(samples, tolerance, 'standard-deviation'), decimals);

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

  it('names the line when the first line holds only numbers', () => {
    expect(readCheckpointTable('# survey 2026\n\n1.5,2.5,100.5\n2.5,3.5,101.5\n')).toEqual({ refusal: 'Line 3 holds numbers, not column names. Add a header row above it that names the columns.' });
  });

  it.each([
    ['an ID and a usage', 'P17,3210000.25,512345.75,82.125,CHK\nP18,3210010.25,512355.75,83.5,CHK\n', 1],
    ['a numeric ID below a text one', 'CP1,3210000.25,512345.75,82.125,CHK\n102,3210010.25,512355.75,83.5,CHK\n', 1],
    ['numeric IDs and strata below text ones', 'P17,3210000.25,512345.75,82.125,CHK,open\n18,3210010.25,512355.75,83.5,CHK,2\n', 1],
    ['an unreadable Z', 'P17,3210000.25,512345.75,n/a,CHK\nP18,3210010.25,512355.75,83.5,CHK\n', 1],
    ['a single checkpoint', 'P17,3210000.25,512345.75,82.125,CHK\n', 1],
    ['no ID', '3210000.25,512345.75,82.125,CHK\n3210010.25,512355.75,83.5,CHK\n', 1],
    ['an ID that is a column name', 'N,3210000.25,512345.75,82.125,CHK\nS,3210010.25,512355.75,83.5,CHK\n', 1],
    ['quotes', '"P17","3210000.25","512345.75","82.125","CHK"\n"P18","3210010.25","512355.75","83.5","CHK"\n', 1],
    ['semicolons', 'P17;3210000.25;512345.75;82.125;CHK\nP18;3210010.25;512355.75;83.5;CHK\n', 1],
    ['numeric columns below text cells', 'CP1,3210000.25,512345.75,82.125,-,-,-\n102,3210010.25,512355.75,83.5,0.02,1,2\n', 1],
    ['tabs under a comment', '# survey 2026\nP17\t3210000.25\t512345.75\t82.125\tCHK\nP18\t3210010.25\t512355.75\t83.5\tCHK\n', 2],
  ])('refuses a file whose first line is a checkpoint: %s', (_name, text, line) => {
    expect(readCheckpointTable(text)).toEqual({ refusal: `Line ${line} holds values, not column names. Add a header row above it that names the columns.` });
  });

  it.each([
    ['semicolons', 'P17;3210000,25;512345,75;82,125;CHK\nP18;3210010,25;512355,75;83,5;CHK\n'],
    ['tabs', 'P17\t3210000,25\t512345,75\t82,125\tCHK\nP18\t3210010,25\t512355,75\t83,5\tCHK\n'],
  ])('refuses a file whose first line is a checkpoint with decimal commas: %s', (_name, text) => {
    expect(readCheckpointTable(text)).toEqual({ refusal: 'Line 1 holds values with a decimal comma, not column names. Add a header row above it that names the columns, and write decimals with a point.' });
  });

  it.each([
    ['digits in the names', 'P1,E_2011,N_2011,NAVD88,2D\nA,3210000.25,512345.75,82.125,1\n'],
    ['one name that is a number', 'id,x,y,z,2024\nA,3210000.25,512345.75,82.125,0.1\n'],
    ['two names that are numbers', 'id,x,y,z,2019,2024\nA,3210000.25,512345.75,n/a,0.1,0.2\nB,3210000.25,512345.75,82.125,0.1,0.2\n'],
    ['two names that are numbers beside names this reader does not know', 'Punkt,Rechtswert,Hochwert,Hoehe,2019,2024\nA,3210000.25,512345.75,82.125,0.1,0.2\n'],
    ['the same names over a column with one unreadable height', 'Punkt,Rechtswert,Hochwert,Hoehe,2019,2024\nA,3210000.25,512345.75,82.125,0.1,0.2\nB,3210000.25,512345.75,n/a,0.1,0.2\nC,3210000.25,512345.75,82.5,0.1,0.2\n'],
  ])('reads a true header: %s', (_name, text) => {
    const lines = text.trim().split('\n');
    const t = table(text);
    expect(t.header).toEqual(lines[0]!.split(','));
    expect(t.rows.map((r) => r.line)).toEqual(lines.slice(1).map((_, i) => i + 2));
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
    // One returned independent checkpoint: under the minimum, so no figure and in_accuracy is no.
    expect(csvOf(samples, 0.5, 3).split('\n')).toEqual([
      CSV_HEAD,
      '2,"a,1",500010.5,4100020.5,99.75,independent,,returned,100.000,0.250,measured,yes,no,insufficient,yes,',
      '2,gap,500012.5,4100021.5,100,independent,,nodata,,,,no,no,,,',
      '2,gcp,500010.5,4100020.5,99,control,,returned,100.000,1.000,measured,no,no,,no,',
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

  it.each([
    ['is also listed as control', 'p3,500010.5,4100020.5,99,control', 'leakage'],
    ['has a control record that cannot be read', 'p3,500010.5,4100020.5,x,control', 'leakage'],
    ['also has a usage that cannot be read', 'p3,500010.5,4100020.5,99,mystery', 'unknown-usage'],
    ['repeats with both copies on the terrain', 'p3,500010.5,4100020.5,99,independent', 'duplicate-id'],
  ])('gives no figure when an independent checkpoint ID %s', (_case, extra, reason) => {
    const sum = summariseText([head, ...independentLines(), extra].join('\n'));
    expect(sum.accuracy).toMatchObject({ status: 'refused', reason, offendingIds: ['p3'] });
  });

  it('gives no figure when an independent checkpoint ID repeats over a cell with no height or outside the terrain', () => {
    for (const extra of ['p3,500012.5,4100021.5,100,independent', 'p3,500020.5,4100021.5,100,independent']) {
      const sum = summariseText([head, ...independentLines(), extra].join('\n'));
      expect(sum.accuracy, extra).toMatchObject({ status: 'refused', reason: 'duplicate-id', offendingIds: ['p3'] });
    }
  });

  it('names an ID once when it repeats three times', () => {
    const extras = ['p3,500012.5,4100021.5,100,independent', 'p3,500020.5,4100021.5,100,independent'];
    const sum = summariseText([head, ...independentLines(), ...extras].join('\n'));
    expect(sum.accuracy).toMatchObject({ status: 'refused', reason: 'duplicate-id', offendingIds: ['p3'] });
  });
});

describe('checkpoint results CSV text cells', () => {
  it('neutralises a leading formula character in IDs and strata and leaves numbers plain', () => {
    const samples = sampleCheckpoints(grid(), ORIGIN, [
      row('=HYPERLINK("http://x")', 500010.5, 4100020.5, 100.12, 'independent', { stratum: '+grass' }),
      row('-1', 500010.5, 4100020.5, 100.12, 'independent', { stratum: '@cover' }),
      row('a', 500010.5, 4100020.5, 100.12, null, { usageText: '=1+1' }),
    ], null);
    expect(csvOf(samples, null, 3).split('\n').slice(1, 4)).toEqual([
      `2,"'=HYPERLINK(""http://x"")",500010.5,4100020.5,100.12,independent,"'+grass",returned,100.000,-0.120,measured,yes,no,insufficient,,`,
      `2,"'-1",500010.5,4100020.5,100.12,independent,"'@cover",returned,100.000,-0.120,measured,yes,no,insufficient,,`,
      '2,a,500010.5,4100020.5,100.12,not read: =1+1,,returned,100.000,-0.120,measured,no,no,,,',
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

/** A fully measured grid; cell (c, r) holds height r * cols + c above the world origin. */
function plainGrid(cols: number, rows: number, cellSizeM: number, originH1 = 0, originH2 = 0): CheckpointGrid {
  const z = new Float32Array(cols * rows);
  for (let i = 0; i < z.length; i++) z[i] = i;
  return { z, coverage: new Uint8Array(cols * rows).fill(2), cols, rows, cellSizeM, originH1, originH2 };
}
/** The coordinate of edge k as a surveyor writes it, to six decimals. */
const edge = (origin: number, k: number, cell: number): number => Number((origin + k * cell).toFixed(6));

describe('checkpoints on decimal cell edges', () => {
  const cases: Array<[string, { x: number; y: number }, number, number, number]> = [
    ['UTM origin, 0.1 m cells', { x: 500000, y: 4100000 }, 0.1, 0, 0],
    ['UTM origin, 0.25 m cells, decimal grid corner', { x: 500000.1, y: 4100000.3 }, 0.25, 0.2, -0.1],
    ['negative origin, 0.1 m cells', { x: -500000, y: -73000 }, 0.1, 0, 0],
    ['negative origin, 0.25 m cells', { x: -499999.9, y: -73000.3 }, 0.25, 0, 0],
    ['feet, 0.1 ft cells', { x: 1640419.9, y: 13451443.6 }, 0.1, 0, 0],
    ['feet, 0.5 ft cells', { x: 1640419.9, y: 13451443.6 }, 0.5, 0.3, 0.7],
  ];
  const N = 40;

  it.each(cases)('%s: a point on an edge belongs to the cell to its right and above it, on both axes', (_name, o, cell, h1, h2) => {
    const g = plainGrid(N, N, cell, h1, h2);
    const ox = o.x + h1, oy = o.y + h2;
    const rows: CheckpointRow[] = [];
    for (let k = 0; k < N; k++) rows.push(row(`x${k}`, edge(ox, k, cell), edge(oy, 0, cell) + cell / 2, 0));
    for (let k = 0; k < N; k++) rows.push(row(`y${k}`, edge(ox, 0, cell) + cell / 2, edge(oy, k, cell), 0));
    const s = sampleCheckpoints(g, { ...o, z: 0 }, rows, null);
    expect(s.slice(0, N).map((v) => v.col)).toEqual([...Array(N).keys()]);
    expect(s.slice(N).map((v) => v.gridRow)).toEqual([...Array(N).keys()]);
  });

  it.each(cases)('%s: points 1 mm either side of an edge keep their cell', (_name, o, cell, h1, h2) => {
    const g = plainGrid(N, N, cell, h1, h2);
    const ox = o.x + h1, oy = o.y + h2;
    const mm = 0.001;
    const rows: CheckpointRow[] = [];
    for (let k = 1; k < N; k++) {
      rows.push(row(`l${k}`, edge(ox, k, cell) - mm, edge(oy, k, cell) - mm, 0));
      rows.push(row(`r${k}`, edge(ox, k, cell) + mm, edge(oy, k, cell) + mm, 0));
    }
    const s = sampleCheckpoints(g, { ...o, z: 0 }, rows, null);
    for (let k = 1; k < N; k++) {
      const [l, r] = [s[(k - 1) * 2]!, s[(k - 1) * 2 + 1]!];
      expect([l.col, l.gridRow], `left of edge ${k}`).toEqual([k - 1, k - 1]);
      expect([r.col, r.gridRow], `right of edge ${k}`).toEqual([k, k]);
    }
  });

  it.each(cases)('%s: the outer edges: the lower-left corner is inside, the upper and right edges are outside', (_name, o, cell, h1, h2) => {
    const g = plainGrid(N, N, cell, h1, h2);
    const ox = o.x + h1, oy = o.y + h2;
    const mid = edge(oy, 0, cell) + cell / 2;
    const s = sampleCheckpoints(g, { ...o, z: 0 }, [
      row('corner', edge(ox, 0, cell), edge(oy, 0, cell), 0),
      row('right', edge(ox, N, cell), mid, 0),
      row('top', edge(ox, 0, cell) + cell / 2, edge(oy, N, cell), 0),
      row('justInside', edge(ox, N, cell) - 0.001, edge(oy, N, cell) - 0.001, 0),
      row('left', edge(ox, 0, cell) - 0.001, mid, 0),
    ], null);
    expect(s.map((v) => [v.row.id, v.status, v.col, v.gridRow])).toEqual([
      ['corner', 'returned', 0, 0],
      ['right', 'outside', null, null],
      ['top', 'outside', null, null],
      ['justInside', 'returned', N - 1, N - 1],
      ['left', 'outside', null, null],
    ]);
  });
});

describe('the tolerance at its boundary', () => {
  /** One cell at the world origin whose height is `terrain`. */
  const at = (terrain: number, surveyed: number, tolerance: number) => {
    const g: CheckpointGrid = { z: new Float32Array([0]), coverage: new Uint8Array([2]), cols: 1, rows: 1, cellSizeM: 1, originH1: 0, originH2: 0 };
    return sampleCheckpoints(g, { x: 0, y: 0, z: terrain }, [row('a', 0.5, 0.5, surveyed)], tolerance)[0]!;
  };

  it.each([
    ['terrain above, near 100', 100, 99.85, 0.15],
    ['terrain below, near 100', 99.85, 100, 0.15],
    ['terrain above, near 4000', 4000, 3999.85, 0.15],
    ['terrain below, near 4000', 3999.85, 4000, 0.15],
    ['terrain above, near 4000, 0.05 tolerance', 4000.05, 4000, 0.05],
    ['feet converted from metres', 1219.2 / 0.3048, 3999.5, 0.5],
  ])('a difference equal to the tolerance is within it: %s', (_name, terrain, surveyed, tol) => {
    expect(at(terrain, surveyed, tol).withinTolerance).toBe(true);
  });

  it.each([
    ['terrain above, near 100', 100.0001, 99.85, 0.15],
    ['terrain below, near 100', 99.85, 100.0001, 0.15],
    ['terrain above, near 4000', 4000.0001, 3999.85, 0.15],
    ['terrain below, near 4000', 3999.85, 4000.0001, 0.15],
    ['0.1501 against 0.15', 100.1501, 100, 0.15],
    ['feet converted from metres', 1219.2 / 0.3048 + 0.0001, 3999.5, 0.5],
  ])('a difference 0.1 mm past the tolerance is outside it: %s', (_name, terrain, surveyed, tol) => {
    expect(at(terrain, surveyed, tol).withinTolerance).toBe(false);
  });

  it('counts a boundary checkpoint in the within-tolerance figure', () => {
    const g: CheckpointGrid = { z: new Float32Array([0]), coverage: new Uint8Array([2]), cols: 1, rows: 1, cellSizeM: 1, originH1: 0, originH2: 0 };
    const s = sampleCheckpoints(g, { x: 0, y: 0, z: 100 }, [row('a', 0.5, 0.5, 99.85), row('b', 0.5, 0.5, 100.15)], 0.15);
    expect(summariseCheckpoints(s, 0.15, 'unknown').withinTolerance).toBe(2);
  });

  it.each([
    // terrain, surveyed, tolerance, written, flag
    [99, 99.1501, 0.15, '-0.1501', 'no'],
    [99, 98.8499, 0.15, '0.1501', 'no'],
    [99, 99.1504, 0.15, '-0.1504', 'no'],
    [99, 99.15000004, 0.15, '-0.15000004', 'no'],
    [99, 99.5004, 0.5, '-0.5004', 'no'],
    [99, 99.12504, 0.125, '-0.12504', 'no'],
    // Rounding already agrees with the flag, so the decimals stay.
    [99, 99.15, 0.15, '-0.150', 'yes'],
    [99, 99.1499, 0.15, '-0.150', 'yes'],
    [99, 99.1506, 0.15, '-0.151', 'no'],
    [99, 99.151, 0.15, '-0.151', 'no'],
    [99, 99.125, 0.125, '-0.1250', 'yes'],
    [99, 99, 0.15, '0.000', 'yes'],
    [99, 99.0004, 0.15, '0.000', 'yes'],
    [99, 98.9996, 0.15, '0.000', 'yes'],
    [99, 99.0004, 0.0001, '-0.00040', 'no'],
  ])('writes a difference that agrees with its flag: %d against %d, tolerance %d', (terrain, surveyed, tol, written, flag) => {
    const s = at(terrain, surveyed, tol);
    const cells = csvOf([s], tol, resultsCsvDecimals(tol)).split('\n')[1]!.split(',');
    expect([cells[9], cells[14]]).toEqual([written, flag]);
    expect(Math.abs(Number(cells[9])) <= tol).toBe(flag === 'yes');
    expect(cells[8]).toBe(terrain.toFixed(resultsCsvDecimals(tol)));
  });

  it('keeps the decimals of a difference that is within only by the rounding of its sums', () => {
    const s = { difference: -1.1796376758329643, withinTolerance: true };
    expect(differenceText(s, 1.1796376758329, 12)).toBe('-1.179637675833');
  });

  it('writes the same decimals for every difference when no tolerance is given', () => {
    const g: CheckpointGrid = { z: new Float32Array([0]), coverage: new Uint8Array([2]), cols: 1, rows: 1, cellSizeM: 1, originH1: 0, originH2: 0 };
    const s = sampleCheckpoints(g, { x: 0, y: 0, z: 99 }, [row('a', 0.5, 0.5, 99.1501)], null);
    expect(csvOf(s, null, 3).split('\n')[1]!.split(',')[9]).toBe('-0.150');
  });

  it('writes terrain minus survey to one decimal past the tolerance', () => {
    expect([null, 0.5, 0.15, 0.125, 0.0001, 2].map(resultsCsvDecimals)).toEqual([3, 3, 3, 4, 5, 3]);
  });
});

describe('results CSV accuracy columns', () => {
  it('marks in_accuracy yes on every row that entered a reported figure', () => {
    const rows: CheckpointRow[] = [];
    for (let k = 0, made = 0; made < 22; k++) {
      const c = k % 4, r = Math.floor(k / 4) % 3;
      if (c === 2 && r === 1) continue;
      rows.push(row(`p${made++}`, 500010.5 + c, 4100020.5 + r, 100 + r * 10 + c - 0.5));
    }
    rows.push(row('gap', 500012.5, 4100021.5, 100));
    rows.push(row('gcp', 500010.5, 4100020.5, 99, 'control'));
    const samples = sampleCheckpoints(grid(), ORIGIN, rows, null);
    const out = csvOf(samples, null, 3).trim().split('\n').slice(1).map((l) => l.split(',').slice(11, 14).join(','));
    expect(out.slice(0, 22)).toEqual(Array(22).fill('yes,yes,reported'));
    expect(out.slice(22)).toEqual(['no,no,', 'no,no,']);
  });

  it('marks in_accuracy no with the reason when the figure is refused for a repeated independent ID', () => {
    const rows: CheckpointRow[] = [];
    for (let k = 0, made = 0; made < 22; k++) {
      const c = k % 4, r = Math.floor(k / 4) % 3;
      if (c === 2 && r === 1) continue;
      rows.push(row(`p${made++}`, 500010.5 + c, 4100020.5 + r, 100 + r * 10 + c - 0.5));
    }
    rows.push(row('p3', 500010.5, 4100020.5, 99));
    const samples = sampleCheckpoints(grid(), ORIGIN, rows, null);
    expect(summariseCheckpoints(samples, null, 'standard-deviation').accuracy).toMatchObject({ status: 'refused', reason: 'duplicate-id' });
    const out = csvOf(samples, null, 3).trim().split('\n').slice(1).map((l) => l.split(',').slice(11, 14).join(','));
    expect(new Set(out)).toEqual(new Set(['yes,no,duplicate-id']));
  });
});

describe('figures over checkpoints on measured cells', () => {
  /** `measured` checkpoints on measured cells at ±0.1 m and `interpolated` on cell (3,2) at +2 m. */
  function split(measured: number, interpolated: number): CheckpointRow[] {
    const rows: CheckpointRow[] = [];
    for (let k = 0; k < measured; k++) rows.push(row(`m${k}`, 500010.5, 4100020.5, 100 + (k % 2 ? 0.1 : -0.1)));
    for (let k = 0; k < interpolated; k++) rows.push(row(`i${k}`, 500013.5, 4100022.5, 121));
    return rows;
  }
  const summarise = (rows: CheckpointRow[], tolerance: number | null = null) =>
    summariseCheckpoints(sampleCheckpoints(grid(), ORIGIN, rows, tolerance), tolerance, 'standard-deviation');

  it('counts checkpoints by cell and gives no second figure when every cell is measured', () => {
    const sum = summarise(split(24, 0), 0.15);
    expect(sum).toMatchObject({ measured: 24, interpolated: 0, measuredOnly: null, withinToleranceMeasured: null });
    expect(sum.accuracy.status).toBe('reported');
  });

  it('reports the measured-cell figure beside a pooled figure that includes the interpolated cells', () => {
    const sum = summarise(split(24, 4), 0.15);
    expect(sum).toMatchObject({ returned: 28, measured: 24, interpolated: 4, withinTolerance: 24, withinToleranceMeasured: 24 });
    if (sum.accuracy.status !== 'reported' || sum.measuredOnly?.status !== 'reported') throw new Error('expected both figures');
    expect(sum.accuracy.pooled.n).toBe(28);
    expect(sum.accuracy.pooled.rmse).toBeCloseTo(Math.sqrt((24 * 0.01 + 4 * 4) / 28), 6);
    expect(sum.measuredOnly.pooled.n).toBe(24);
    expect(sum.measuredOnly.pooled.rmse).toBeCloseTo(0.1, 6);
    expect(sum.measuredOnly.residuals.map((r) => r.id).some((id) => id.startsWith('i'))).toBe(false);
    expect(sum.measuredOnly.pooled.quantileConvention).toBe('nearest-rank');
  });

  it('refuses the measured-cell figure under the minimum count while the pooled figure stands', () => {
    const sum = summarise(split(18, 4));
    expect(sum.accuracy.status).toBe('reported');
    expect(sum.measuredOnly).toMatchObject({ status: 'refused', reason: 'insufficient' });
  });

  it.each([
    ['repeats on interpolated cells only', [row('x', 500013.5, 4100022.5, 121), row('x', 500013.5, 4100022.5, 121)], 'duplicate-id'],
    ['is also listed as control, on interpolated cells only', [row('x', 500013.5, 4100022.5, 121), row('x', 500013.5, 4100022.5, 121, 'control')], 'leakage'],
    ['also has a usage that cannot be read, on interpolated cells only', [row('x', 500013.5, 4100022.5, 121), row('x', 500013.5, 4100022.5, 121, null, { usageText: 'mystery' })], 'unknown-usage'],
  ] as Array<[string, CheckpointRow[], string]>)('gives no figure of either kind when an independent ID %s', (_case, extra, reason) => {
    const sum = summarise([...split(24, 0), ...extra]);
    expect(sum.accuracy).toMatchObject({ status: 'refused', reason, offendingIds: ['x'] });
    expect(sum.measuredOnly).toBeNull();
    expect(sum.withinToleranceMeasured).toBeNull();
  });

  it('keeps the 16 results CSV columns and writes the cell of each row', () => {
    const samples = sampleCheckpoints(grid(), ORIGIN, split(1, 1), 0.15);
    expect(csvOf(samples, 0.15, 3).split('\n')).toEqual([
      CSV_HEAD,
      '2,m0,500010.5,4100020.5,99.9,independent,,returned,100.000,0.100,measured,yes,no,insufficient,yes,',
      '2,i0,500013.5,4100022.5,121,independent,,returned,123.000,2.000,interpolated,yes,no,insufficient,no,',
      '',
    ]);
  });
});

describe('one comparison and its sets of rows', () => {
  const compare = (rows: readonly CheckpointRow[], tolerance: number | null = 0.15, g: CheckpointGrid = fixtureGrid(), origin = FIXTURE_ORIGIN) =>
    compareCheckpoints(g, origin, rows, tolerance, 'unknown');
  const upTo = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

  it('holds 21 declared, 20 returned, 20 within and 20 reported rows, by their place in the file', () => {
    const { rowSets, summary } = compare(fixtureRows());
    expect(rowSets.declaredInGrid).toEqual(upTo(21));
    expect(rowSets.returnedDeclared).toEqual(upTo(20));
    expect(rowSets.withinTolerance).toEqual(upTo(20));
    expect(rowSets.reported).toEqual(upTo(20));
    expect(summary).toMatchObject({ eligible: 21, returned: 20, nodata: 1, withinTolerance: 20, toleranceDispute: null });
  });

  it('writes the fixed results CSV bytes for that file', () => {
    const c = compare(fixtureRows());
    const csv = checkpointResultsCsv(c.samples, c.summary, resultsCsvDecimals(0.15));
    expect(createHash('sha256').update(csv).digest('hex')).toBe('15908bc122de4dbf3a6255ea595759122194cc308b52fea9b70fe04343025084');
  });

  it('cannot be changed after it is made', () => {
    const c = compare(fixtureRows());
    const open: string[] = [];
    const walk = (o: unknown, at: string): void => {
      if (typeof o !== 'object' || o === null) return;
      if (!Object.isFrozen(o)) open.push(at);
      for (const [k, v] of Object.entries(o)) walk(v, `${at}.${k}`);
    };
    const coverage = new Uint8Array(21).fill(2);
    coverage[0] = 1;
    const measuredOnly = compareCheckpoints({ ...fixtureGrid(), coverage }, FIXTURE_ORIGIN, [...fixtureRows(), checkpointRow('w', 1.4)], 0.15, 'unknown');
    expect(measuredOnly.summary.measuredOnly?.status).toBe('reported');
    const refused = compare([...fixtureRows(), checkpointRow('v3', 3.5)]);
    expect(refused.summary.toleranceDispute?.offendingIds).toEqual(['v3']);
    for (const [what, made] of [['reported', c], ['measured', measuredOnly], ['refused', refused]] as const) walk(made, what);
    expect(open).toEqual([]);
    const mine = fixtureRows();
    compare(mine);
    expect(Object.isFrozen(mine[0])).toBe(false);
  });

  it('gives the same results CSV after a view of its rows is filtered and sorted', () => {
    const c = compare(fixtureRows());
    const csv = () => checkpointResultsCsv(c.samples, c.summary, resultsCsvDecimals(c.tolerance));
    const before = csv();
    const view = c.samples.filter((s) => s.status === 'returned').sort((a, b) => b.row.x - a.row.x);
    expect(view.map((s) => s.row.id).slice(0, 2)).toEqual(['v19', 'v18']);
    expect(csv()).toBe(before);
    expect(() => (c.samples as CheckpointSample[]).sort((a, b) => b.row.x - a.row.x)).toThrow(TypeError);
  });

  it.each([[0.1501, false], [-0.1501, false], [0.15, true], [-0.15, true]])('decides a difference of %s before rounding', (difference, inside) => {
    const c = compare([checkpointRow('p', 0.5, 99 - difference)]);
    expect(c.rowSets.withinTolerance).toEqual(inside ? [0] : []);
    expect(c.summary.withinTolerance).toBe(inside ? 1 : 0);
  });

  it('counts a boundary checkpoint that rounding alone puts past the tolerance, and says how many there are', () => {
    const g: CheckpointGrid = { ...fixtureGrid(), z: new Float32Array(21).fill(0) };
    const c = compareCheckpoints(g, { x: 0, y: 0, z: 100 }, [checkpointRow('p', 0.5, 99.85)], 0.15, 'unknown');
    expect(Math.abs(c.samples[0]!.difference!)).toBeGreaterThan(0.15);
    expect(c.summary).toMatchObject({ withinTolerance: 1, withinByRounding: 1 });
    expect(compare(fixtureRows()).summary.withinByRounding).toBe(0);
  });

  it('gives the same sets at survey-scale origins', () => {
    const origin = { x: 500000.3, y: 4100000.7, z: 1234.5 };
    const rows = Array.from({ length: 21 }, (_, i) => checkpointRow(`v${i}`, origin.x + i + 0.5, 99 + origin.z, { y: origin.y + 0.5 }));
    const { rowSets } = compare(rows, 0.15, fixtureGrid(), origin);
    expect([rowSets.declaredInGrid, rowSets.returnedDeclared, rowSets.withinTolerance, rowSets.reported].map((s) => s?.length)).toEqual([21, 20, 20, 20]);
  });

  it('has no within-tolerance set without a tolerance', () => {
    const c = compare(fixtureRows(), null);
    expect(c.rowSets.withinTolerance).toBeNull();
    expect(c.summary.withinTolerance).toBeNull();
    expect(c.rowSets.reported).toHaveLength(20);
  });

  it('reports no rows at 19 returned and all of them at 20', () => {
    const c = compare(fixtureRows().slice(1));
    expect(c.rowSets.returnedDeclared).toHaveLength(19);
    expect(c.rowSets.reported).toEqual([]);
    expect(c.summary.accuracy).toMatchObject({ status: 'refused', reason: 'insufficient' });
    expect(c.summary).toMatchObject({ toleranceDispute: null, withinTolerance: 19 });
    expect(compare(fixtureRows()).rowSets.reported).toHaveLength(20);
  });

  it('keeps a cell outside the selection in the declared set and out of the returned one', () => {
    const selection = new Uint8Array(21).fill(1);
    selection[3] = 0;
    const c = compare(fixtureRows(), 0.15, { ...fixtureGrid(), selection });
    expect(c.rowSets.declaredInGrid).toHaveLength(21);
    expect(c.rowSets.returnedDeclared).not.toContain(3);
    expect(c.samples[3]).toMatchObject({ status: 'nodata', terrainZ: null, difference: null });
  });

  const conflicts: Array<[string, Partial<CheckpointRow>, string]> = [
    ['as control', { usage: 'control', usageText: 'control' }, 'leakage'],
    ['again as independent', {}, 'duplicate-id'],
    ['with a usage that cannot be read', { usage: null, usageText: 'mystery' }, 'unknown-usage'],
  ];
  it.each(conflicts)('disputes both sets when a returned ID is listed %s, and keeps each observation', (_how, over, reason) => {
    const c = compare([...fixtureRows(), checkpointRow('v4', 4.5, 99, { line: 23, ...over })]);
    expect(c.summary.toleranceDispute).toMatchObject({ reason, offendingIds: ['v4'] });
    expect(c.summary.accuracy).toMatchObject({ status: 'refused', reason });
    expect(c.rowSets.reported).toEqual([]);
    expect(c.samples[4]).toMatchObject({ difference: 0, withinTolerance: true });
    expect(c.samples[21]).toMatchObject({ status: 'returned', difference: 0 });
  });

  it.each(conflicts)('disputes only the declared set when the ID with no height is listed %s', (_how, over, reason) => {
    // The other line of v20 is over the same cell, so neither line has a height.
    const c = compare([...fixtureRows(), checkpointRow('v20', 20.5, 99, { line: 23, ...over })]);
    expect(c.summary.toleranceDispute).toMatchObject({ reason, offendingIds: ['v20'] });
    expect(c.summary.accuracy.status).toBe('reported');
    expect(c.rowSets.reported).toEqual(upTo(20));
  });

  it.each([
    ['outside the terrain', checkpointRow('v20', 400, 99, { usage: 'control', usageText: 'control' }), 'leakage'],
    ['on a line that could not be read', checkpointRow('v20', NaN, 99, { problem: 'X is not a number' }), 'duplicate-id'],
  ])('sees a line %s that shares a declared ID', (_what, extra, reason) => {
    expect(compare([...fixtureRows(), extra]).summary.toleranceDispute?.reason).toBe(reason);
  });

  it('names an unreadable usage before a control listing, and that before a repeat', () => {
    const repeat = checkpointRow('v20', 20.5);
    const control = checkpointRow('v20', 20.5, 99, { usage: 'control', usageText: 'control' });
    const unread = checkpointRow('v20', 20.5, 99, { usage: null, usageText: '?' });
    const reason = (...extra: CheckpointRow[]) => compare([...fixtureRows(), ...extra]).summary.toleranceDispute?.reason;
    expect([reason(repeat, control, unread), reason(repeat, control), reason(repeat)]).toEqual(['unknown-usage', 'leakage', 'duplicate-id']);
  });

  it('is not disputed by a conflict between lines that are not declared independent on the terrain', () => {
    const c = compare([...fixtureRows(), checkpointRow('c1', 1.5, 99, { usage: 'control', usageText: 'control' }), checkpointRow('c1', 400)]);
    expect(c.summary.toleranceDispute).toBeNull();
  });
});

describe('rows with no ID at one place', () => {
  const line = (n: number, end: string): string => Array.from({ length: n }, (_, i) => `${i + 10.5},20.5,${end}`).join('\n');
  const rowsOf = (text: string): CheckpointRow[] => { const t = table(text); return mapCheckpointRows(t, guessCheckpointColumns(t.header), null); };
  const strip: CheckpointGrid = { z: new Float32Array(20).fill(100), coverage: new Uint8Array(20).fill(2), cols: 20, rows: 1, cellSizeM: 1, originH1: 10, originH2: 20 };
  const accuracy = (rows: readonly CheckpointRow[]) => compareCheckpoints(strip, { x: 0, y: 0, z: 0 }, rows, null, 'unknown').summary.accuracy;

  it('takes the ID of the row at the same X and Y: a named one first, else the first with no ID', () => {
    expect(rowsOf('id,x,y,z,usage\n,1,2,3,independent\n,1.0,2,4,independent\nA,5,6,7,independent\n,5,6,7,control\n,8,6,7,control\nB,1,9,7,independent').map((r) => r.id))
      .toEqual(['line 2', 'line 2', 'A', 'A', 'line 6', 'B']);
    // Two named rows at one place keep their names, and a row with no place keeps its line.
    expect(rowsOf('id,x,y,z,usage\nA,1,2,3,independent\nB,1,2,3,independent\n,x,2,3,independent\n,x,2,3,independent').map((r) => r.id)).toEqual(['A', 'B', 'line 4', 'line 5']);
  });

  it('twenty copies of one row are one place, and give no accuracy figure', () => {
    expect(accuracy(rowsOf(`x,y,z,usage\n${'10.5,20.5,100,independent\n'.repeat(20)}`))).toMatchObject({ status: 'refused', reason: 'duplicate-id' });
    expect(accuracy(rowsOf(`x,y,z,usage\n${line(20, '100,independent')}`)).status).toBe('reported');
  });

  it('a control row at the place of an independent one is seen, as with an ID', () => {
    expect(accuracy(rowsOf(`x,y,z,usage\n${line(20, '100,independent')}\n10.5,20.5,100,control`))).toMatchObject({ status: 'refused', reason: 'leakage' });
    expect(accuracy(rowsOf(`x,y,z,usage\n${line(20, '100,independent')}\n10.6,20.5,100,control`)).status).toBe('reported');
  });
});
