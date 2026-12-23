/**
 * VVA-P95 against R, under PROTO-VVA-P95-R-QUANTILE.
 *
 * Two production paths report a 95th percentile of absolute residuals. The
 * hold-out path (holdoutValidateDtm, then computeVerticalAccuracy) uses the
 * type-7 quantile; the checkpoint path (sampleCheckpoints, then
 * summariseCheckpoints) uses the nearest rank, which is R's type 1. Each is
 * compared with R's quantile() of its own type. R and terra start from the
 * same raw coordinates, build the terrain and take the residuals themselves.
 *
 * The comparison is skipped while the reference file is absent. The fixture
 * checks and the planted faults run without it and compare nothing with R.
 *
 * OLV_VVA_P95_DIR points the test at another fixture directory.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { holdoutValidateDtm } from '../src/terrain/validate/holdoutRmse';
import { computeVerticalAccuracy } from '../src/terrain/validate/verticalAccuracy';
import { sampleCheckpoints, summariseCheckpoints } from '../src/validation/checkpointTerrain';
import { guessCheckpointColumns, mapCheckpointRows, readCheckpointTable } from '../src/validation/checkpointCsv';

const ID = 'PROTO-VVA-P95-R-QUANTILE';
const DIR = process.env.OLV_VVA_P95_DIR ?? resolve(__dirname, '../validation/cross-implementation/vva-p95');
const file = (name: string): string => resolve(DIR, `${ID}-${name}`);
const text = (name: string): string => readFileSync(file(name), 'utf8');

interface HoldoutCase {
  id: string; upAxis: 'y' | 'z'; cell: number; cols: number; rows: number;
  gridOrigin: [number, number]; origin: [number, number, number];
  horizontalUnitToMetres: number; verticalUnitToMetres: number; tests: number;
}
interface CheckpointCase {
  id: string; cell: number; cols: number; rows: number; origin: [number, number, number];
  figures: { group: string; n: number }[];
}
interface Reference {
  frozenCommit: string | null; rVersion: string; inputs: Record<string, string>;
  figures: { case: string; group: string; path: string; n: number; quantileType: number; p95: number }[];
}
interface Figure { key: string; n: number; p95: number; residuals: number[] }

const protocol = JSON.parse(readFileSync(resolve(__dirname, `../validation/protocols/${ID}.protocol.json`), 'utf8'));
const metrics = protocol.claims[0].metrics as {
  toleranceAbs: number; minimumComparableCells: number; requiredWithinToleranceFraction: number;
};
const cases = JSON.parse(text('cases.json')) as { holdout: HoldoutCase[]; checkpoint: CheckpointCase[] };
const rowsOf = (name: string): string[][] => text(name).trim().split('\n').slice(1).map((l) => l.split(','));
const holdoutRows = rowsOf('holdout-points.csv');
const terrainRows = rowsOf('checkpoint-terrain.csv');
const checkpointLines = text('checkpoints.csv').trim().split('\n');

/** Every returned uniform draw is at most 1 - 2^-32, so each point that may be withheld is. */
const WITHHOLD_ALL = 1 - 2 ** -33;

/** The hold-out P95 the terrain panel and report read, with the fixture's own split. */
function holdoutFigure(c: HoldoutCase, verticalUnitToMetres = c.verticalUnitToMetres): Figure {
  const rows = holdoutRows.filter((r) => r[0] === c.id);
  const [o1, o2, ov] = c.origin;
  // Positions are recentred and held as float32, as the viewer holds them.
  const points = rows.map(([, , x, y, z]) => c.upAxis === 'y'
    ? { x: Math.fround(+x - o1), y: Math.fround(+y - ov), z: Math.fround(+z - o2) }
    : { x: Math.fround(+x - o1), y: Math.fround(+y - o2), z: Math.fround(+z - ov) });
  const ones = new Uint8Array(points.length).fill(1);
  const report = holdoutValidateDtm(points, ones, {
    cellSizeM: c.cell,
    grid: { originH1: c.gridOrigin[0] - o1, originH2: c.gridOrigin[1] - o2, cols: c.cols, rows: c.rows },
    verticalAxis: c.upAxis,
    aggregation: 'median',
    despike: false,
    reclassifyGround: () => ones,
    reclassificationKind: 'fixed-source-classification',
    holdoutFraction: WITHHOLD_ALL,
    mayHoldOut: Uint8Array.from(rows, (r) => (r[1] === 'test' ? 1 : 0)),
    horizontalUnitToMetres: c.horizontalUnitToMetres,
    verticalUnitToMetres,
    collectSamples: true,
  });
  expect(report.uncoveredCount, c.id).toBe(0);
  const accuracy = computeVerticalAccuracy(report);
  return { key: `${c.id} pooled`, n: accuracy.sampleSize, p95: accuracy.vva95, residuals: report.samples!.map((s) => s.absError) };
}

/** The checkpoint P95 the checkpoint dialog shows, pooled and per stratum. */
function checkpointFigures(c: CheckpointCase): Figure[] {
  const z = new Float32Array(c.cols * c.rows).fill(Number.NaN);
  const coverage = new Uint8Array(z.length);
  for (const [id, col, row, h] of terrainRows) {
    if (id !== c.id) continue;
    z[+row * c.cols + +col] = +h - c.origin[2];
    coverage[+row * c.cols + +col] = 2;
  }
  const drop = (l: string): string => l.slice(l.indexOf(',') + 1);
  const table = readCheckpointTable([drop(checkpointLines[0]), ...checkpointLines.filter((l) => l.startsWith(`${c.id},`)).map(drop)].join('\n'));
  if ('refusal' in table) throw new Error(table.refusal);
  const samples = sampleCheckpoints(
    { z, coverage, cols: c.cols, rows: c.rows, cellSizeM: c.cell, originH1: 0, originH2: 0 },
    { x: c.origin[0], y: c.origin[1], z: c.origin[2] },
    mapCheckpointRows(table, guessCheckpointColumns(table.header), null), null,
  );
  const { accuracy } = summariseCheckpoints(samples, null, 'unknown');
  if (accuracy.status !== 'reported') throw new Error(`${c.id}: ${accuracy.detail}`);
  return c.figures.map(({ group }) => {
    const stats = group === 'pooled' ? accuracy.pooled : accuracy.strata.find((s) => s.stratum === group)!.stats;
    return {
      key: `${c.id} ${group}`, n: stats.n, p95: stats.p95AbsResidual!,
      residuals: accuracy.residuals.filter((r) => group === 'pooled' || r.stratum === group).map((r) => r.residual),
    };
  });
}

describe('PROTO-VVA-P95-R-QUANTILE fixture', () => {
  it('every hold-out case withholds the points the fixture marks', () => {
    for (const c of cases.holdout) expect(holdoutFigure(c).n, c.id).toBe(c.tests);
  });

  it('every checkpoint case counts the checkpoints the fixture means to count', () => {
    for (const c of cases.checkpoint) expect(checkpointFigures(c).map((f) => f.n), c.id).toEqual(c.figures.map((f) => f.n));
  });
});

describe('planted faults leave the tolerance', () => {
  // A fault that moves a figure by more than twice the tolerance cannot sit
  // within the tolerance of a reference that the right figure agrees with.
  const holdout = cases.holdout.map((c) => holdoutFigure(c));
  const checkpoint = cases.checkpoint.flatMap(checkpointFigures);
  const moved = (figures: Figure[], fault: (f: Figure) => number): string[] =>
    figures.filter((f) => Math.abs(fault(f) - f.p95) > 2 * metrics.toleranceAbs).map((f) => f.key);
  const sorted = (f: Figure, map: (v: number) => number) => f.residuals.map(map).sort((a, b) => a - b);
  const nearestRank = (s: number[]) => s[Math.ceil((19 * s.length) / 20) - 1];
  const type7 = (s: number[]) => {
    const h = (19 * (s.length - 1)) / 20, lo = Math.floor(h);
    return s[lo] + (h - lo) * ((s[lo + 1] ?? s[lo]) - s[lo]);
  };

  it('the nearest rank in the hold-out path', () => {
    expect(moved(holdout, (f) => nearestRank(sorted(f, Math.abs)))).not.toEqual([]);
  });
  it('the type-7 quantile in the checkpoint path', () => {
    expect(moved(checkpoint, (f) => type7(sorted(f, Math.abs)))).not.toEqual([]);
  });
  it('signed residuals in the checkpoint path', () => {
    expect(moved(checkpoint, (f) => nearestRank(sorted(f, (v) => v)))).not.toEqual([]);
  });
  it('feet reported as metres', () => {
    const feet = cases.holdout.filter((c) => c.verticalUnitToMetres !== 1);
    const keys = feet.map((c) => `${c.id} pooled`);
    const asMetres = feet.map((c) => holdoutFigure(c, 1).p95);
    expect(moved(holdout.filter((f) => keys.includes(f.key)), (f) => asMetres[keys.indexOf(f.key)])).toEqual(keys);
  });
});

const present = existsSync(file('reference.json'));

describe.skipIf(!present)(`VVA-P95 against R quantile()${present ? '' : ' (skipped: no reference file, the R script has not been run)'}`, () => {
  const ref = present ? (JSON.parse(text('reference.json')) as Reference) : null;
  const rOf = (key: string) => ref!.figures.find((f) => `${f.case} ${f.group}` === key)!;

  it('the reference was computed from the committed fixture', () => {
    for (const [name, digest] of Object.entries(ref!.inputs)) {
      expect(createHash('sha256').update(readFileSync(resolve(DIR, name))).digest('hex'), name).toBe(digest);
    }
    if (!process.env.OLV_VVA_P95_DIR) expect(ref!.frozenCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(ref!.rVersion).toContain(protocol.referenceVersion);
  });

  it('every figure agrees within the frozen tolerance', () => {
    const all = [...cases.holdout.map((c) => holdoutFigure(c)), ...cases.checkpoint.flatMap(checkpointFigures)];
    expect(all.length).toBe(ref!.figures.length);
    if (!process.env.OLV_VVA_P95_DIR) expect(all.length).toBeGreaterThanOrEqual(metrics.minimumComparableCells);
    for (const f of all) expect(f.n, f.key).toBe(rOf(f.key).n);
    expect(all.filter((f) => !(Math.abs(f.p95 - rOf(f.key).p95) <= metrics.toleranceAbs)).map((f) => `${f.key}: ${f.p95} against ${rOf(f.key).p95}`)).toEqual([]);
  });
});
