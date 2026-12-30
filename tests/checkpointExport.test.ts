/**
 * checkpointExport.test.ts: the version 2 results, a CSV with one row per
 * checkpoint and a summary of the counts and figures, written as one ZIP.
 *
 * The four row sets are rebuilt from the written pair alone. Disputed IDs,
 * missing tolerances and small samples give a state and a reason, and the
 * checks before the download refuse counts that do not add up.
 */
import { describe, it, expect } from 'vitest';
import { readZipDirectory, readZipEntry } from '../src/io/zipRead';
import { splitCsv } from '../src/io/delimitedText';
import { checkpointResultsCsv, compareCheckpoints, resultsCsvDecimals, type CheckpointComparison, type CheckpointGrid } from '../src/validation/checkpointTerrain';
import {
  checkpointPairProblem, checkpointResultsZip, checkpointSummaryProblem, checkpointV2Csv, comparisonIdentity, neutralStrata, summaryOf, type CheckpointSummaryRecord,
} from '../src/validation/checkpointExport';
import type { CheckpointRow } from '../src/validation/checkpointCsv';
import { checkpointRow, fixtureGrid, fixtureRows, FIXTURE_ORIGIN } from './helpers/checkpointFixture';
import { fullCheckpointRecord } from './helpers/analysisRecords';

const TERRAIN = `grid-${'a'.repeat(64)}`;
const compare = (rows: readonly CheckpointRow[] = fixtureRows(), tolerance: number | null = 0.15, grid: CheckpointGrid = fixtureGrid()) =>
  compareCheckpoints(grid, FIXTURE_ORIGIN, rows, tolerance, 'unknown');
const frame = { sourceId: 'layer-1', terrainId: TERRAIN, crs: 'EPSG:26919', unit: 'm' };
const summary = (c: CheckpointComparison = compare()): CheckpointSummaryRecord => summaryOf(c, frame);
const cells = (csv: string): Record<string, string>[] => {
  const [head, ...lines] = csv.trimEnd().split('\n').map((l) => splitCsv(l));
  return lines.map((l) => Object.fromEntries(head!.map((h, i) => [h, l[i]!])));
};

describe('checkpoint-v2.csv', () => {
  it('keeps the 16 results columns and adds six after them', () => {
    const c = compare();
    const legacy = checkpointResultsCsv(c.samples, c.summary, resultsCsvDecimals(0.15)).split('\n');
    const v2 = checkpointV2Csv(c).split('\n');
    expect(v2[0]).toBe(`${legacy[0]},schema_version,row_index,eligible_for_tolerance,has_height,terrain_z_raw,terrain_minus_survey_raw`);
    expect(v2[1]).toBe(`${legacy[1]},2,0,yes,yes,99,0`);
    expect(v2[21]).toBe(`${legacy[21]},2,20,yes,no,,`);
    expect(v2).toHaveLength(legacy.length);
  });

  it('writes raw heights and differences that read back to the same doubles, without an exponent', () => {
    const grid: CheckpointGrid = { ...fixtureGrid(), z: new Float32Array(21).fill(0.1) };
    const heights = [0.3, 0.1 + 1e-13, 1 / 3, -1e-9, 1e21];
    const c = compare(heights.map((z, i) => checkpointRow(`r${i}`, i + 0.5, z)), 0.15, grid);
    const rows = cells(checkpointV2Csv(c));
    rows.forEach((r, i) => {
      expect(Number(r.terrain_z_raw)).toBe(c.samples[i]!.terrainZ);
      expect(Number(r.terrain_minus_survey_raw)).toBe(c.samples[i]!.difference);
      expect(`${r.terrain_z_raw}${r.terrain_minus_survey_raw}`).not.toMatch(/e/i);
    });
  });

  it('writes membership as declared, and has_height for any usage, whatever the figures say', () => {
    const c = compare([...fixtureRows(), checkpointRow('v3', 3.5, 99, { line: 23, usage: 'control', usageText: 'control' }), checkpointRow('far', 400, 99, { line: 24 })]);
    const rows = cells(checkpointV2Csv(c));
    expect(rows.filter((r) => r.eligible_for_tolerance === 'yes')).toHaveLength(21);
    expect(rows[21]).toMatchObject({ id: 'v3', eligible_for_tolerance: 'no', has_height: 'yes', eligible: 'no', within_tolerance: 'yes', terrain_z_raw: '99' });
    expect(rows[22]).toMatchObject({ id: 'far', status: 'outside', eligible_for_tolerance: 'no', has_height: 'no', terrain_z_raw: '' });
    expect(rows.every((r) => r.in_accuracy === 'no')).toBe(true);
  });

  it('neutralises spreadsheet formulas in text from the file', () => {
    expect(checkpointV2Csv(compare([checkpointRow('=1+1', 0.5, 99, { stratum: '@x' })]))).toContain(`"'=1+1",0.5,0.5,99,independent,"'@x"`);
  });
});

describe('summary.json', () => {
  it('states the counts of the fixture', () => {
    const s = summary();
    expect(s.counts).toEqual({
      total: 21, rejected: 0, outside: 0, otherInGrid: 0, declaredInGrid: 21, returnedDeclared: 20, missingDeclared: 1, measured: 20, interpolated: 0, withinTolerance: 20, reportedRows: 20,
    });
    expect(Object.keys(s)).toEqual(['schemaVersion', 'comparisonId', 'sourceId', 'terrainId', 'methodVersion', 'crs', 'unit', 'tolerance', 'counts', 'toleranceStatus', 'accuracyStatus', 'accuracy']);
    expect(s).toMatchObject({ schemaVersion: 2, sourceId: 'layer-1', terrainId: TERRAIN, methodVersion: 1, crs: 'EPSG:26919', unit: 'm', tolerance: 0.15 });
    expect(s.toleranceStatus).toEqual({ state: 'reported', reason: null });
    expect(s.accuracyStatus).toEqual({ state: 'reported', reason: null });
    expect(checkpointSummaryProblem(s)).toBeNull();
  });

  it('copies the figures as computed and leaves residuals and IDs out', () => {
    const c = compare();
    const s = summary(c);
    if (c.summary.accuracy.status !== 'reported') throw new Error('expected a figure');
    expect(s.accuracy!.pooled).toEqual(c.summary.accuracy.pooled);
    expect(s.accuracy!.strata).toEqual(c.summary.accuracy.strata);
    expect(s.accuracy).toMatchObject({ ciZ: 1.96, ciAssumption: 'normal-approximation-independent-samples', measuredOnly: { state: 'unavailable', reason: 'every-height-measured' } });
    expect(JSON.stringify(s)).not.toMatch(/residuals|offending|"v\d/);
  });

  it('carries the measured-cell figure, or why there is none', () => {
    const grid = fixtureGrid();
    const coverage = Uint8Array.from(grid.coverage as Uint8Array);
    coverage[0] = 1;
    const few = summary(compare(fixtureRows(), 0.15, { ...grid, coverage }));
    expect(few.accuracy!.measuredOnly).toEqual({ state: 'refused', reason: 'insufficient', pooled: null, strata: [] });
    const enough = summary(compare([...fixtureRows(), checkpointRow('w', 1.4)], 0.15, { ...grid, coverage }));
    expect(enough.accuracy!.measuredOnly).toMatchObject({ state: 'reported', reason: null, pooled: { n: 20 } });
    const none = summary(compare(fixtureRows(), 0.15, { ...grid, coverage: coverage.map((v) => (v ? 1 : 0)) }));
    expect(none.accuracy!.measuredOnly).toMatchObject({ state: 'unavailable', reason: 'no-valid-residuals' });
    for (const s of [few, enough, none]) expect(checkpointSummaryProblem(s)).toBeNull();
  });

  const control = { usage: 'control' as const, usageText: 'control' };
  it.each([
    ['as control', control, 'leakage'],
    ['again as independent', {}, 'duplicate-id'],
    ['with a usage that cannot be read', { usage: null, usageText: 'mystery' }, 'unknown-usage'],
  ] as Array<[string, Partial<CheckpointRow>, string]>)('refuses both figures when a returned ID is listed %s', (_how, over, reason) => {
    const c = compare([...fixtureRows(), checkpointRow('v4', 4.5, 99, { line: 23, ...over })]);
    const s = summary(c);
    expect(s.toleranceStatus).toEqual({ state: 'refused', reason });
    expect(s.accuracyStatus).toEqual({ state: 'refused', reason });
    expect(s.accuracy).toBeNull();
    expect(s.counts).toMatchObject({ withinTolerance: null, reportedRows: 0 });
    expect(cells(checkpointV2Csv(c))[4]).toMatchObject({ terrain_minus_survey_raw: '0', within_tolerance: 'yes', in_accuracy: 'no' });
    expect(checkpointPairProblem(checkpointV2Csv(c), s)).toBeNull();
  });

  it('refuses the tolerance count alone when only a checkpoint with no height is disputed', () => {
    const s = summary(compare([...fixtureRows(), checkpointRow('v20', 20.5, 99, control)]));
    expect(s.toleranceStatus).toEqual({ state: 'refused', reason: 'leakage' });
    expect(s.accuracyStatus).toEqual({ state: 'reported', reason: null });
    expect(s.counts).toMatchObject({ declaredInGrid: 21, otherInGrid: 1, withinTolerance: null, reportedRows: 20 });
    expect(checkpointSummaryProblem(s)).toBeNull();
  });

  it('says what is unavailable with no tolerance, no checkpoints and too few', () => {
    expect(summary(compare(fixtureRows(), null))).toMatchObject({ tolerance: null, toleranceStatus: { state: 'unavailable', reason: 'tolerance-not-set' }, counts: { withinTolerance: null } });
    expect(summary(compare([]))).toMatchObject({ toleranceStatus: { state: 'unavailable', reason: 'no-checkpoints' }, accuracyStatus: { state: 'unavailable', reason: 'no-valid-residuals' }, counts: { withinTolerance: null } });
    const nineteen = summary(compare(fixtureRows().slice(1)));
    expect(nineteen).toMatchObject({ toleranceStatus: { state: 'reported' }, accuracyStatus: { state: 'refused', reason: 'insufficient' }, counts: { returnedDeclared: 19, withinTolerance: 19, reportedRows: 0 }, accuracy: null });
    for (const c of [compare(fixtureRows(), null), compare([]), compare(fixtureRows().slice(1))]) expect(checkpointSummaryProblem(summary(c))).toBeNull();
  });

  it('gives one comparison one ID, and another tolerance, terrain or row another', () => {
    const id = (c: CheckpointComparison, terrain = TERRAIN) => comparisonIdentity(c, { ...frame, terrainId: terrain }).comparisonId;
    const moved = fixtureRows();
    moved[0] = { ...moved[0]!, z: 99.001 };
    const ids = [id(compare()), id(compare(fixtureRows(), 0.2)), id(compare(), `grid-${'b'.repeat(64)}`), id(compare(moved)), id(compare([...fixtureRows(), checkpointRow('n', NaN, NaN, { problem: 'X is not a number' })]))];
    expect(new Set(ids).size).toBe(5);
    expect(id(compare())).toBe(ids[0]);
    expect(ids[0]).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/);
  });

  it('replaces stratum names by neutral labels on request', () => {
    const rows = fixtureRows().map((r, i) => ({ ...r, stratum: i < 10 ? 'Smith farm' : i < 19 ? 'River lot' : null }));
    const s = summary(compare(rows));
    expect(s.accuracy!.strata.map((t) => t.stratum).sort()).toEqual(['River lot', 'Smith farm', 'unstratified']);
    const n = neutralStrata(s);
    expect(n.accuracy!.strata.map((t) => t.stratum).sort()).toEqual(['stratum-1', 'stratum-2', 'unstratified']);
    expect(n.accuracy!.strata.map((t) => t.stats)).toEqual(s.accuracy!.strata.map((t) => t.stats));
    expect(JSON.stringify(n)).not.toMatch(/Smith|River/);
    expect(checkpointSummaryProblem(n)).toBeNull();
  });
});

describe('checks before the download', () => {
  it('refuses the summary of another comparison with the same counts', () => {
    const near = compare();
    const far = compare(fixtureRows().map((r) => ({ ...r, z: r.z + 0.125 })));
    expect(summary(far).counts).toEqual(summary(near).counts);
    expect(() => checkpointResultsZip(near, summary(near))).not.toThrow();
    expect(() => checkpointResultsZip(near, summary(far))).toThrow(/bias is -?[\d.e-]+ from the rows of the CSV and -?[\d.e-]+ in the summary/);
    // The figure over measured cells alone is held to its own rows.
    const other = JSON.parse(JSON.stringify(fullCheckpointRecord().payload)) as CheckpointSummaryRecord;
    expect(other.accuracy!.measuredOnly.pooled).not.toBeNull();
    const own = JSON.parse(JSON.stringify(summary(near))) as { accuracy: { measuredOnly: { pooled: { rmse: number } | null } } };
    if (own.accuracy.measuredOnly.pooled) {
      own.accuracy.measuredOnly.pooled.rmse += 0.01;
      expect(checkpointPairProblem(checkpointV2Csv(near), own as unknown as CheckpointSummaryRecord)).toMatch(/^rmse is /);
    }
  });

  type Mutable = { -readonly [K in Exclude<keyof CheckpointSummaryRecord, 'counts'>]: CheckpointSummaryRecord[K] } & { counts: Record<string, number | null> };
  const changed = (edit: (s: Mutable) => void): unknown => {
    const s = JSON.parse(JSON.stringify(summary()));
    edit(s);
    return s;
  };
  it.each([
    ['a total that does not add up', changed((s) => { s.counts.total = 22; }), /total/],
    ['more within the tolerance than have a height', changed((s) => { s.counts.withinTolerance = 21; }), /tolerance/],
    ['a negative count', changed((s) => { s.counts.rejected = -1; }), /under 0/],
    ['a fractional count', changed((s) => { s.counts.rejected = 0.5; }), /whole number/],
    ['a missing count', changed((s) => { delete (s.counts as Record<string, unknown>).outside; }), /outside is missing/],
    ['a height count that misses a checkpoint', changed((s) => { s.counts.missingDeclared = 0; }), /with and without a height/],
    ['cells that do not add up', changed((s) => { s.counts.measured = 19; }), /measured and interpolated/],
    ['a zero tolerance', changed((s) => { s.tolerance = 0; }), /not above 0/],
    ['a refusal with no reason', changed((s) => { s.toleranceStatus = { state: 'refused', reason: null }; }), /tolerance/],
    ['a count beside a refused share', changed((s) => { s.toleranceStatus = { state: 'refused', reason: 'leakage' }; }), /tolerance/],
    ['a figure beside a refusal', changed((s) => { s.accuracyStatus = { state: 'refused', reason: 'insufficient' }; }), /accuracy/],
    ['another sample size in the figure', changed((s) => { (s.accuracy as unknown as { pooled: { n: number } }).pooled.n = 19; }), /figure/],
    ['an unknown field', changed((s) => { (s as unknown as Record<string, unknown>).residuals = []; }), /unknown field "residuals"/],
    ['another schema version', changed((s) => { (s as unknown as Record<string, unknown>).schemaVersion = 3; }), /schemaVersion/],
    ['an empty source', changed((s) => { s.sourceId = ''; }), /sourceId/],
  ])('refuses %s', (_what, value, message) => {
    expect(checkpointSummaryProblem(value)).toMatch(message);
  });

  type Loose = { tolerance: number | null; counts: Record<string, number | null>; toleranceStatus: Status; accuracyStatus: Status; accuracy: Accuracy | null };
  type Status = { state: string; reason: string | null };
  type Figures = Record<string, unknown>;
  type Strata = Array<{ stratum: string; status: string; stats: Figures }>;
  type Accuracy = { pooled: Figures; strata: Strata; measuredOnly: Status & { pooled: Figures | null; strata: Strata }; ciZ: number };
  const problemOf = (of: CheckpointSummaryRecord, edit: (s: Loose) => void): string | null => {
    const s = JSON.parse(JSON.stringify(of)) as Loose;
    edit(s);
    return checkpointSummaryProblem(s);
  };
  const withheld = (s: Loose, state: string, reason: string): void => {
    s.accuracyStatus = { state, reason };
    s.accuracy = null;
    s.counts.reportedRows = 0;
  };
  const full = (): CheckpointSummaryRecord => fullCheckpointRecord().payload;

  it('accepts the summaries the cases below are edited from', () => {
    expect(checkpointSummaryProblem(summary())).toBeNull();
    expect(checkpointSummaryProblem(full())).toBeNull();
    expect(full().accuracy).toMatchObject({ pooled: { n: 53, referenceUncertaintyState: 'established' }, measuredOnly: { state: 'reported' } });
    expect(full().accuracy!.strata.map((s) => s.status)).toEqual(['reported', 'reported', 'insufficient']);
  });

  it.each([
    ['a tolerance reason that conflicts with the tolerance', (s) => { s.toleranceStatus = { state: 'unavailable', reason: 'tolerance-not-set' }; s.counts.withinTolerance = null; }, /tolerance status/],
    ['no checkpoints as the reason with 21 of them', (s) => { s.toleranceStatus = { state: 'unavailable', reason: 'no-checkpoints' }; s.counts.withinTolerance = null; }, /tolerance status/],
    ['a tolerance reason of its own', (s) => { s.toleranceStatus = { state: 'refused', reason: 'not-shown' }; s.counts.withinTolerance = null; }, /tolerance status/],
    ['a share with no tolerance', (s) => { s.tolerance = null; }, /tolerance status/],
    ['no heights as the reason with 20 of them', (s) => { withheld(s, 'unavailable', 'no-valid-residuals'); }, /accuracy status/],
    ['too few checkpoints as the reason with 20 of them', (s) => { withheld(s, 'refused', 'insufficient'); }, /accuracy status/],
    ['an accuracy reason of its own', (s) => { withheld(s, 'refused', 'accuracy-is-perfect'); }, /accuracy status/],
    ['a disputed ID that is refused for the accuracy only', (s) => { withheld(s, 'refused', 'duplicate-id'); }, /accuracy status/],
    ['another usage of an ID with no other line in the file', (s) => { withheld(s, 'refused', 'leakage'); s.toleranceStatus = { state: 'refused', reason: 'leakage' }; s.counts.withinTolerance = null; }, /tolerance status/],
    ['a disputed ID called unavailable', (s) => { s.toleranceStatus = { state: 'unavailable', reason: 'duplicate-id' }; s.counts.withinTolerance = null; }, /tolerance status/],
    ['fewer within the tolerance than its largest difference allows', (s) => { s.counts.withinTolerance = 19; }, /largest difference/],
    ['a figure over three checkpoints', (s) => {
      Object.assign(s.counts, { total: 3, declaredInGrid: 3, returnedDeclared: 3, missingDeclared: 0, measured: 3, withinTolerance: 3, reportedRows: 3 });
      s.accuracy!.pooled.n = 3;
      s.accuracy!.strata[0]!.stats.n = 3;
    }, /accuracy status/],
    ['a measured-cell reason that conflicts with the cells', (s) => { s.accuracy!.measuredOnly.reason = 'insufficient'; s.accuracy!.measuredOnly.state = 'refused'; }, /measured-cell status/],
  ] as Array<[string, (s: Loose) => void, RegExp]>)('refuses %s', (_what, edit, message) => {
    expect(problemOf(summary(), edit)).toMatch(message);
  });

  const FIGURES = ['bias', 'rmse', 'medianResidual', 'nmad', 'p90AbsResidual', 'p95AbsResidual', 'maxAbsResidual', 'biasCiLower', 'biasCiUpper', 'standardError'];
  it.each(FIGURES)('refuses a reported figure with no %s', (field) => {
    expect(problemOf(summary(), (s) => { s.accuracy!.pooled[field] = null; })).toMatch(/has no value for/);
    expect(problemOf(full(), (s) => { s.accuracy!.measuredOnly.pooled![field] = null; })).toMatch(/has no value for/);
    expect(problemOf(full(), (s) => { s.accuracy!.strata[1]!.stats[field] = null; })).toMatch(/has no value for/);
  });

  it.each([
    ['a mean over the RMSE', (a) => { a.pooled.bias = 50; a.pooled.rmse = 0.01; }, /RMSE/],
    ['an RMSE over the largest difference', (a) => { a.pooled.rmse = 9; }, /RMSE/],
    ['a 90th percentile over the 95th', (a) => { a.pooled.p90AbsResidual = 5; }, /percentile/],
    ['a 95th percentile over the largest difference', (a) => { a.pooled.p95AbsResidual = 8; }, /percentile/],
    ['a median over the largest difference', (a) => { a.pooled.medianResidual = -8; }, /median/],
    ['an NMAD no median and largest difference allow', (a) => { a.pooled.nmad = 60; }, /NMAD/],
    ['a standard error that does not follow from RMSE and mean', (a) => { a.pooled.standardError = 0.01; }, /standard error/],
    ['an interval that is not about the mean', (a) => { a.pooled.biasCiUpper = 7; }, /interval/],
    ['a reference RMS with no uncertainty stated', (a) => { a.pooled.referenceUncertaintyState = 'none-stated'; }, /reference uncertainty/],
    ['more uncertainties than checkpoints', (a) => { a.pooled.referenceUncertaintyCount = 60; a.pooled.referenceUncertaintyCoverage = 1; }, /reference uncertainty/],
    ['another uncertainty coverage than its count', (a) => { a.pooled.referenceUncertaintyCoverage = 0.5; }, /reference uncertainty/],
    ['no reference RMS with every uncertainty stated', (a) => { a.pooled.referenceRmse = null; }, /reference uncertainty/],
    ['a combined RMSE with no rule', (a) => { a.pooled.combinedRmse = 8; }, /combined RMSE/],
    ['a combined RMSE under the RMSE', (a) => { a.pooled.combinedRmse = 0.1; a.pooled.uncertaintyCombinationId = 'q'; }, /combined RMSE/],
    ['a stratum of 25 marked as too few', (a) => { a.strata[1]!.status = 'insufficient'; }, /stratum/],
    ['a stratum of 3 marked as reported', (a) => { a.strata[2]!.status = 'reported'; }, /stratum/],
    ['figures for a stratum of 3', (a) => { a.strata[2]!.stats.rmse = 0.1; }, /stratum/],
    ['a stratum with no checkpoints', (a) => { a.strata.push({ ...a.strata[2]!, stratum: 'Bog', stats: { ...a.strata[2]!.stats, n: 0 } }); }, /stratum/],
    ['a stratum difference over the largest of all', (a) => { a.strata[0]!.stats.maxAbsResidual = 7.9; }, /stratum/],
    ['a measured-cell difference over the largest of all', (a) => { a.measuredOnly.pooled!.maxAbsResidual = 7.9; }, /measured-cell/],
  ] as Array<[string, (a: Accuracy) => void, RegExp]>)('refuses %s', (_what, edit, message) => {
    expect(problemOf(full(), (s) => { edit(s.accuracy!); })).toMatch(message);
  });

  it('refuses strata whose means and RMSE do not give the pooled ones', () => {
    const rows = Array.from({ length: 40 }, (_, i) => checkpointRow(`p${i}`, (i % 20) + 0.5, 99 - i * 0.01, { line: i + 2, stratum: i < 20 ? 'Meadow' : 'Road' }));
    const two = summary(compare(rows));
    expect(checkpointSummaryProblem(two)).toBeNull();
    const swapped = problemOf(two, (s) => { s.accuracy!.strata[0]!.stats = { ...s.accuracy!.strata[1]!.stats }; });
    expect(swapped).toMatch(/strata/);
  });

  it('accepts every summary the comparison gives, whatever the file and terrain', () => {
    let seed = 5;
    const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const pick = <T>(of: readonly T[]): T => of[Math.floor(random() * of.length)]!;
    const seen = new Set<string>();
    for (let k = 0; k < 1500; k++) {
      const spread = pick([0, 1e-9, 0.1, 40]);
      const base = pick([0, 99, 8000]);
      const cols = 30;
      const support = pick([[2], [2, 1], [1], [2, 2, 2, 1, 0]]);
      const grid: CheckpointGrid = { ...fixtureGrid(), cols, z: Float32Array.from({ length: cols }, () => base + random()), coverage: Uint8Array.from({ length: cols }, () => pick(support)) };
      const messy = random() < 0.3;
      const strataNames = pick([[null], ['a', 'b'], ['a', null, 'c']]);
      const sigmas = pick([[null], [0.02], [0.02, null]]);
      const n = Math.floor(random() * 90);
      const rows = Array.from({ length: n }, (_, i) => {
        const x = random() * (messy ? 33 : 30);
        const surveyed = (grid.z[Math.min(cols - 1, Math.floor(x))] ?? base) + (random() - 0.5) * spread;
        const odd = messy && random() < 0.05;
        return checkpointRow(odd ? `p${Math.max(0, i - 1)}` : `p${i}`, x, surveyed, { line: i + 2, stratum: pick(strataNames), sigma: pick(sigmas), ...(odd && random() < 0.5 ? { usage: pick(['control', null] as const), usageText: 'x' } : {}) });
      });
      const c = compareCheckpoints(grid, FIXTURE_ORIGIN, rows, pick([null, 1e-9, 0.15, 25]), pick(['unknown', 'standard-deviation', '95-percent'] as const));
      const s = summary(c);
      expect(checkpointSummaryProblem(s)).toBeNull();
      seen.add(`${s.toleranceStatus.reason}/${s.accuracyStatus.reason}/${s.accuracy?.measuredOnly.reason}/${s.accuracy?.pooled.referenceUncertaintyState}`);
    }
    for (const reason of ['duplicate-id', 'leakage', 'unknown-usage', 'insufficient', 'tolerance-not-set', 'every-height-measured', 'no-valid-residuals', 'partial', 'established', 'not-established']) {
      expect([...seen].some((k) => k.split('/').includes(reason)), reason).toBe(true);
    }
  });

  it('refuses a CSV that disagrees with its summary', () => {
    const csv = checkpointV2Csv(compare());
    expect(checkpointPairProblem(csv, summary())).toBeNull();
    const lines = csv.split('\n');
    const edited = (i: number, from: string, to: string) => lines.map((l, k) => (k === i ? l.replace(from, to) : l)).join('\n');
    expect(checkpointPairProblem(edited(0, 'row_index', 'row'), summary())).toMatch(/columns/);
    expect(checkpointPairProblem(lines.filter((_, k) => k !== 5).join('\n'), summary())).toMatch(/rows/);
    expect(checkpointPairProblem(edited(3, ',2,2,yes', ',2,7,yes'), summary())).toMatch(/row_index/);
    expect(checkpointPairProblem(edited(3, ',2,2,yes', ',2,2,no'), summary())).toMatch(/otherInGrid is 1 in the CSV and 0 in the summary/);
    expect(checkpointPairProblem(edited(3, 'yes,yes,reported', 'yes,no,reported'), summary())).toMatch(/reportedRows/);
  });
});

describe('the ZIP', () => {
  const read = async (bytes: Uint8Array) => {
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>]);
    const dir = await readZipDirectory(blob);
    const text = async (name: string) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(await readZipEntry(blob, dir.find((e) => e.name === name)!));
    return { names: dir.map((e) => e.name), csv: await text('checkpoint-v2.csv'), json: await text('summary.json') };
  };

  it('holds the CSV and the summary, from which the four sets are rebuilt', async () => {
    const z = await read(checkpointResultsZip(compare(), summary()));
    expect(z.names).toEqual(['checkpoint-v2.csv', 'summary.json']);
    const rows = cells(z.csv);
    const s = JSON.parse(z.json) as CheckpointSummaryRecord;
    const a = rows.filter((r) => r.eligible_for_tolerance === 'yes');
    const b = a.filter((r) => r.has_height === 'yes');
    const c = b.filter((r) => Math.abs(Number(r.terrain_minus_survey_raw)) <= s.tolerance!);
    const d = rows.filter((r) => r.in_accuracy === 'yes');
    expect([a.length, b.length, c.length, d.length]).toEqual([21, 20, 20, 20]);
    expect([s.counts.declaredInGrid, s.counts.returnedDeclared, s.counts.withinTolerance, s.counts.reportedRows]).toEqual([21, 20, 20, 20]);
    expect(b.map((r) => r.eligible)).toEqual(b.map(() => 'yes'));
  });

  it('is the same bytes each time and starts the CSV without a byte-order mark', async () => {
    expect(checkpointResultsZip(compare(), summary())).toEqual(checkpointResultsZip(compare(), summary()));
    expect((await read(checkpointResultsZip(compare(), summary()))).csv.startsWith('line,')).toBe(true);
  });

  it('is not made from a summary of another comparison', () => {
    expect(() => checkpointResultsZip(compare(fixtureRows().slice(1)), summary())).toThrow('the CSV has 20 rows and the summary counts 21');
  });
});
