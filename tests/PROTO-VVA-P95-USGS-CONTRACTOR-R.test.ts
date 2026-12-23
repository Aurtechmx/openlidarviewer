/**
 * Accuracy statistics on real, heavy-tailed residuals against base R, under
 * PROTO-VVA-P95-USGS-CONTRACTOR-R.
 *
 * The residuals are the DEM minus checkpoint differences of a USGS release.
 * They go through both production paths that report such statistics: the
 * checkpoint path (readCheckpointTable, sampleCheckpoints, summariseCheckpoints)
 * and the hold-out path (holdoutValidateDtm, computeVerticalAccuracy). The NMAD
 * of the hold-out path is a private function and is read from its report.
 *
 * Each residual is laid over a placeholder grid, because the release gives
 * differences and no surface. The surface model and the real positions are
 * therefore not tested.
 *
 * The comparison is skipped while the residual table or the reference is absent.
 * OLV_USGS_CHECKPOINT_DIR points the test at another study directory.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { holdoutValidateDtm } from '../src/terrain/validate/holdoutRmse';
import { computeVerticalAccuracy } from '../src/terrain/validate/verticalAccuracy';
import { guessCheckpointColumns, mapCheckpointRows, readCheckpointTable } from '../src/validation/checkpointCsv';
import { sampleCheckpoints, summariseCheckpoints } from '../src/validation/checkpointTerrain';

const ID = 'PROTO-VVA-P95-USGS-CONTRACTOR-R';
const DIR = process.env.OLV_USGS_CHECKPOINT_DIR ?? resolve(__dirname, '../validation/cross-implementation/vva-p95-usgs');
const file = (name: string): string => resolve(DIR, `${ID}-${name}`);
const protocol = JSON.parse(readFileSync(resolve(__dirname, `../validation/protocols/${ID}.protocol.json`), 'utf8')) as {
  referenceVersion: string;
  notes: string[];
  claims: { claimId: string; metrics: { toleranceAbs: number; minimumComparableCells: number } }[];
};
const expected = JSON.parse(readFileSync(file('expected.json'), 'utf8')) as {
  sourceBytes: number; points: number; strata: Record<string, number>;
};

interface Row { id: string; stratum: string; delta: number }
interface Figure { path: string; group: string; statistic: string; n: number; value: number }
interface Reference { rVersion: string; sourceBytes: number; inputs: Record<string, string>; figures: Figure[] }

const keyOf = (f: Figure): string => `${f.path} ${f.group} ${f.statistic}`;
/** The claim whose metrics block governs a figure. */
const claimOf = (f: Figure): string => (f.statistic === 'p95' ? 'VVA-P95' : f.statistic === 'nva95' ? 'NVA-VVA' : 'HOLDOUT-RMSE');
const metricsOf = (claimId: string) => protocol.claims.find((c) => c.claimId === claimId)!.metrics;
const groupsOf = (rows: Row[]): string[] => ['pooled', ...new Set(rows.map((r) => r.stratum))];
const sideOf = (rows: Row[]): number => Math.ceil(Math.sqrt(rows.length));

/** One checkpoint per cell: terrain height = the difference, survey height = 0. */
function checkpointFigures(rows: Row[]): Figure[] {
  const side = sideOf(rows);
  const z = new Float32Array(side * side).fill(Number.NaN);
  const coverage = new Uint8Array(z.length);
  const lines = rows.map((r, i) => {
    z[i] = r.delta;
    coverage[i] = 2;
    return `${r.id},${(i % side) + 0.5},${Math.floor(i / side) + 0.5},0,independent,${r.stratum}`;
  });
  const table = readCheckpointTable(['id,x,y,z,usage,stratum', ...lines].join('\n'));
  if ('refusal' in table) throw new Error(table.refusal);
  const { accuracy } = summariseCheckpoints(sampleCheckpoints(
    { z, coverage, cols: side, rows: side, cellSizeM: 1, originH1: 0, originH2: 0 },
    { x: 0, y: 0, z: 0 }, mapCheckpointRows(table, guessCheckpointColumns(table.header), null), null,
  ), null, 'unknown');
  if (accuracy.status !== 'reported') throw new Error(accuracy.detail);
  return groupsOf(rows).flatMap((group) => {
    const s = group === 'pooled' ? accuracy.pooled : accuracy.strata.find((k) => k.stratum === group)!.stats;
    const values = { bias: s.bias, rmse: s.rmse, median: s.medianResidual, nmad: s.nmad, p95: s.p95AbsResidual };
    return Object.entries(values).map(([statistic, value]) => ({ path: 'checkpoint', group, statistic, n: s.n, value: value! }));
  });
}

/** Every uniform draw is at most 1 - 2^-32, so each point that may be withheld is. */
const WITHHOLD_ALL = 1 - 2 ** -33;

/** A zero surface with one training point per cell; each checkpoint is withheld at minus the difference. */
function holdoutFigures(rows: Row[], scale = 1): Figure[] {
  return groupsOf(rows).flatMap((group) => {
    const own = rows.filter((r) => group === 'pooled' || r.stratum === group);
    const side = sideOf(own);
    const centre = (i: number) => ({ x: (i % side) + 0.5, y: Math.floor(i / side) + 0.5 });
    const train = Array.from({ length: side * side }, (_, i) => ({ ...centre(i), z: 0 }));
    const points = [...train, ...own.map((r, i) => ({ ...centre(i), z: Math.fround(-r.delta) }))];
    const ones = new Uint8Array(points.length).fill(1);
    const a = computeVerticalAccuracy(holdoutValidateDtm(points, ones, {
      cellSizeM: 1,
      grid: { originH1: 0, originH2: 0, cols: side, rows: side },
      aggregation: 'median',
      despike: false,
      reclassifyGround: () => ones,
      reclassificationKind: 'fixed-source-classification',
      holdoutFraction: WITHHOLD_ALL,
      mayHoldOut: Uint8Array.from(points, (_, i) => (i < train.length ? 0 : 1)),
      verticalUnitToMetres: scale,
    }));
    const values = { bias: a.bias, rmse: a.rmseZ, nmad: a.nmad, p95: a.vva95, nva95: a.nva95 };
    return Object.entries(values).map(([statistic, value]) => ({ path: 'hold-out', group, statistic, n: a.sampleSize, value }));
  });
}

const figuresOf = (rows: Row[]): Figure[] => [...checkpointFigures(rows), ...holdoutFigures(rows)];

/**
 * Groups where the type 1 and the type 7 P95 are further apart than the gate.
 * Without one the data cannot tell the conventions apart, and the decision rule
 * makes VVA-P95 inconclusive.
 */
const discriminatingGroups = (figures: Figure[]): string[] => {
  const p95 = figures.filter((f) => f.statistic === 'p95');
  const at = (path: string, group: string): number => p95.find((f) => f.path === path && f.group === group)!.value;
  return [...new Set(p95.map((f) => f.group))]
    .filter((g) => Math.abs(at('checkpoint', g) - at('hold-out', g)) > metricsOf('VVA-P95').toleranceAbs);
};

describe(`${ID} frozen files`, () => {
  it('the scripts and the expected values are the ones the protocol names', () => {
    const note = protocol.notes.find((n) => n.startsWith('Frozen files, by sha256:'))!;
    for (const name of ['expected.json', 'extract.mjs', 'reference.R']) {
      const path = resolve(__dirname, `../validation/cross-implementation/vva-p95-usgs/${ID}-${name}`);
      expect(note, name).toContain(`${ID}-${name} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`);
    }
  });
});

describe(`${ID} harness, on made-up values and without R`, () => {
  // 40 differences: 0.01 to 0.38 with alternating sign, then two outliers.
  const rows: Row[] = Array.from({ length: 40 }, (_, i) => ({
    id: String(i + 1),
    stratum: i % 2 === 0 ? 'non-vegetated' : 'vegetated',
    delta: i === 38 ? 6 : i === 39 ? -5 : ((i % 2 === 0 ? 1 : -1) * (i + 1)) / 100,
  }));
  const value = (key: string): number => figuresOf(rows).find((f) => keyOf(f) === key)!.value;

  it('lays every difference on the grid and counts it once per group', () => {
    for (const f of figuresOf(rows)) expect(f.n, keyOf(f)).toBe(f.group === 'pooled' ? 40 : 20);
  });

  it('keeps the sign and the rank convention of each path', () => {
    const mean = rows.reduce((s, r) => s + r.delta, 0) / 40;
    expect(value('checkpoint pooled bias')).toBeCloseTo(mean, 6);
    expect(value('hold-out pooled bias')).toBeCloseTo(-mean, 6);
    // Rank 38 of 40 is 0.38; type 7 lies 0.05 of the way from it to 5.
    expect(value('checkpoint pooled p95')).toBeCloseTo(0.38, 6);
    expect(value('hold-out pooled p95')).toBeCloseTo(0.38 + 0.05 * (5 - 0.38), 6);
  });

  it('tells a set that separates the quantile conventions from one that cannot', () => {
    expect(discriminatingGroups(figuresOf(rows))).toContain('pooled');
    const tied = rows.map((r) => ({ ...r, delta: Math.sign(r.delta) * 0.25 }));
    expect(discriminatingGroups(figuresOf(tied))).toEqual([]);
  });

  it('produces the number of figures each claim requires', () => {
    const all = figuresOf(rows);
    for (const c of protocol.claims) {
      expect(all.filter((f) => claimOf(f) === c.claimId).length, c.claimId).toBe(c.metrics.minimumComparableCells);
    }
  });
});

const missing = ['residuals.csv', 'reference.json'].filter((n) => !existsSync(file(n)));
const reason = missing.length > 0 ? ` (skipped: ${missing.join(' and ')} absent, the study has not been run)` : '';

describe.skipIf(missing.length > 0)(`${ID} against base R${reason}`, () => {
  const ref = missing.length > 0 ? null : (JSON.parse(readFileSync(file('reference.json'), 'utf8')) as Reference);
  const rows: Row[] = missing.length > 0 ? [] : readFileSync(file('residuals.csv'), 'utf8').trim().split('\n').slice(1).map((l) => {
    const [id, stratum, delta] = l.split(',');
    return { id, stratum, delta: Number(delta) };
  });
  const rOf = (f: Figure): Figure => ref!.figures.find((g) => keyOf(g) === keyOf(f))!;
  const outside = (figures: Figure[]): string[] => figures
    .filter((f) => !(Math.abs(f.value - rOf(f).value) <= metricsOf(claimOf(f)).toleranceAbs))
    .map((f) => `${keyOf(f)}: ${f.value} against ${rOf(f).value}`);

  it('the reference was computed from this residual table and the expected file', () => {
    for (const [name, digest] of Object.entries(ref!.inputs)) {
      expect(createHash('sha256').update(readFileSync(resolve(DIR, name))).digest('hex'), name).toBe(digest);
    }
    expect(ref!.rVersion).toContain(protocol.referenceVersion);
    expect(ref!.sourceBytes).toBe(expected.sourceBytes);
    expect(rows.length).toBe(expected.points);
  });

  it('every figure agrees within the frozen tolerance', () => {
    const all = figuresOf(rows);
    expect(all.map(keyOf).sort()).toEqual(ref!.figures.map(keyOf).sort());
    for (const f of all) {
      expect(f.n, keyOf(f)).toBe(f.group === 'pooled' ? expected.points : expected.strata[f.group]);
      expect(rOf(f).n, keyOf(f)).toBe(f.n);
    }
    for (const c of protocol.claims) {
      expect(all.filter((f) => claimOf(f) === c.claimId).length, c.claimId).toBeGreaterThanOrEqual(c.metrics.minimumComparableCells);
    }
    expect(outside(all)).toEqual([]);
  });

  it('the gate rejects metres divided by 0.3048', () => {
    expect(outside(holdoutFigures(rows, 1 / 0.3048))).toContainEqual(expect.stringContaining('hold-out pooled rmse'));
  });

  it('the gate rejects an RMSE with n - 1 in the denominator', () => {
    const faulty = figuresOf(rows).filter((f) => f.statistic === 'rmse' && f.group === 'pooled')
      .map((f) => ({ ...f, value: f.value * Math.sqrt(f.n / (f.n - 1)) }));
    expect(outside(faulty).length).toBe(2);
  });

  it('R type 1 and type 7 P95 differ by more than the gate in at least one group', () => {
    expect(
      discriminatingGroups(ref!.figures).length,
      'VVA-P95 is inconclusive on this file: both quantile conventions give the same P95 in every group. No level moves.',
    ).toBeGreaterThan(0);
  });
});
