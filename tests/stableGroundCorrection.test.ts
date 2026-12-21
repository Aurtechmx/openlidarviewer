/**
 * stableGroundCorrection.test.ts: the opt-in removal of the stable-ground
 * offset from a two-epoch comparison.
 *
 * With at least 30 cells inside a Keep-inside clip box, the stable-ground
 * median can be subtracted from the after-minus-before difference. The classes
 * and totals are then recomputed from the corrected grid, the level of
 * detection keeps its own terms, and every output states the offset removed
 * and the cell count it came from. The uncorrected comparison is unchanged and
 * is what a package records unless the correction was applied.
 */
import { describe, expect, test } from 'vitest';
import { withheldEpochs, type EpochCloud } from '../src/terrain/change/compareEpochs';
import { summarizeChange } from '../src/terrain/change/compareDtms';
import { runEpochComparison } from '../src/terrain/change/epochComparison';
import { changeRasterSidecars } from '../src/terrain/change/changeRaster';
import { VERTICAL_OFFSET_DISCLOSURE, verticalCorrectionLines } from '../src/terrain/change/propagatedLod';
import {
  STABLE_GROUND_APPLIED,
  STABLE_GROUND_DIAGNOSTIC,
  STABLE_GROUND_MIN_CELLS,
  applyStableGroundOffset,
  stableGroundLines,
  type StableArea,
} from '../src/terrain/change/stableGround';
import { buildComparisonSection, parseComparisonSummary } from '../src/review/packageComparison';

type Surface = (x: number, y: number) => number;

function lattice(surf: Surface, n = 50): Float32Array {
  const out: number[] = [];
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) out.push(x, y, surf(x, y));
  return new Float32Array(out);
}

const ORIGIN: [number, number, number] = [500000, 4000000, 100];
const epoch = (positions: Float32Array): EpochCloud => ({
  positions,
  origin: ORIGIN,
  crs: 'EPSG:32612',
  verticalDatum: 'NAVD88',
  linearUnitToMetres: 1,
  verticalUnitToMetres: 1,
});

const relief: Surface = (x, y) => 2 * Math.sin(x / 11) + 1.5 * Math.cos(y / 9) + 0.01 * x;
const box = (x0: number, y0: number, x1: number, y1: number): StableArea => ({
  minX: x0 + ORIGIN[0], minY: y0 + ORIGIN[1], maxX: x1 + ORIGIN[0], maxY: y1 + ORIGIN[1],
});
const STABLE = box(4, 4, 24, 24);

function run(before: EpochCloud, after: EpochCloud, stableArea?: StableArea | null) {
  const { span } = withheldEpochs({ beforeCloud: before, afterCloud: after }, {}, {});
  const r = runEpochComparison({
    beforeCloud: before, afterCloud: after, span,
    frames: { isGeographic: false, horizontalUnitKnown: true, horizontalUnitToMetres: 1 },
    verticalUnitToMetres: 1, verticalUnitKnown: true,
    stableArea,
  });
  if (!r.ok) throw new Error('no DTMs');
  return r;
}

/**
 * The DTM stores heights as float32, so each cell's difference is quantised to
 * one float32 step at the scans' height (2^-17 m near 100 m) and so is the
 * stable-ground median. A volume recomputed after subtracting that median can
 * move by at most one step per comparable cell.
 */
const FLOAT32_STEP_AT_100M = 2 ** -17;
const roundingTolerance = (comparable: number, cellAreaM2: number): number => FLOAT32_STEP_AT_100M * comparable * cellAreaM2;

const panel = (c: Parameters<typeof summarizeChange>[0]) => summarizeChange(c, { registrationSigmaM: 0, horizontalUnitToMetres: 1 });

describe('removing the stable-ground offset', () => {
  test('identical surfaces 0.15 m apart: every cell changes before, none after, and the offset is stated', () => {
    const r = run(epoch(lattice(relief)), epoch(lattice((x, y) => relief(x, y) + 0.15)), STABLE);
    expect(r.cmp.result.stats.gained).toBe(r.cmp.result.stats.comparable);
    const c = r.corrected!;
    expect(c).toBeDefined();
    const s = c.result.stats;
    expect(s.comparable).toBe(r.cmp.result.stats.comparable);
    expect(s.gained).toBe(0);
    expect(s.lost).toBe(0);
    expect(s.unchanged).toBe(s.comparable);
    expect(Math.abs(s.rawNetVolumeM3)).toBeLessThan(0.05);
    expect(Array.from(c.result.classes).every((k) => k === 0)).toBe(true);
    const sg = r.stableGround!;
    if (sg.status !== 'figures') throw new Error('expected figures');
    expect(c.verticalCorrection).toMatchObject({ cells: sg.cells, offsetM: sg.medianM });
    expect(c.verticalCorrection!.offsetM).toBeCloseTo(0.15, 3);
    // The threshold keeps its own terms: the stable-ground spread is not fed into it.
    expect(JSON.stringify(c.levelOfDetection)).toBe(JSON.stringify(r.cmp.levelOfDetection));
    expect(c.levelOfDetection.sigmaRegM).toBeNull();
    const text = panel(c).join('\n');
    expect(text).toContain(`A vertical offset of +0.150 m from ${sg.cells} user-marked stable cells was removed`);
    expect(text).toContain('registration uncertainty is not measured');
    expect(text).not.toContain(VERTICAL_OFFSET_DISCLOSURE);
    expect(text).toContain('(0 gained, 0 lost,');
    // The uncorrected result is untouched and says nothing was removed.
    expect(r.cmp.verticalCorrection).toBeUndefined();
    expect(panel(r.cmp).join('\n')).toContain(VERTICAL_OFFSET_DISCLOSURE);
    expect(panel(r.cmp).join('\n')).not.toContain('was removed');
  });

  test('a real local fill on top of the offset keeps its volume after the correction', () => {
    const bump = (x: number, y: number) => 1.2 * Math.exp(-((x - 40) ** 2 + (y - 40) ** 2) / 20);
    const ref = run(epoch(lattice(relief)), epoch(lattice((x, y) => relief(x, y) + bump(x, y))), STABLE);
    const reference = ref.cmp.result.stats;
    // Analytic volume of the bump: 1.2 * pi * 20 = 75.4 m3; the grid integrates it to within 5 %.
    expect(Math.abs(reference.rawNetVolumeM3 - 1.2 * Math.PI * 20) / (1.2 * Math.PI * 20)).toBeLessThan(0.05);
    const r = run(epoch(lattice(relief)), epoch(lattice((x, y) => relief(x, y) + 0.15 + bump(x, y))), STABLE);
    const s = r.corrected!.result.stats;
    const tol = roundingTolerance(reference.comparable, ref.dtms.cellSizeM ** 2);
    expect(tol).toBeLessThan(0.05);
    expect(Math.abs(s.rawNetVolumeM3 - reference.rawNetVolumeM3)).toBeLessThanOrEqual(tol);
    expect(Math.abs(s.detectableGainVolumeM3 - reference.detectableGainVolumeM3)).toBeLessThanOrEqual(tol);
    expect(s.gained).toBe(reference.gained);
    expect(s.lost).toBe(0);
    // Uncorrected, the offset adds 0.15 m over every comparable cell.
    expect(r.cmp.result.stats.rawNetVolumeM3 - reference.rawNetVolumeM3).toBeCloseTo(0.15 * reference.comparable * ref.dtms.cellSizeM ** 2, 1);
  });

  test('reversed epochs remove the opposite offset', () => {
    const low = epoch(lattice(relief));
    const high = epoch(lattice((x, y) => relief(x, y) + 0.15));
    const fwd = run(low, high, STABLE).corrected!.verticalCorrection!;
    const rev = run(high, low, STABLE).corrected!.verticalCorrection!;
    expect(fwd.offsetM).toBeGreaterThan(0);
    expect(rev.offsetM).toBeCloseTo(-fwd.offsetM, 6);
    expect(verticalCorrectionLines(rev).join('\n')).toContain('A vertical offset of -0.150 m');
  });

  test('fewer than 30 stable cells offer no correction', () => {
    const r = run(epoch(lattice(relief)), epoch(lattice((x, y) => relief(x, y) + 0.15)), box(10, 10, 13, 13));
    expect(r.stableGround?.status).toBe('too-few');
    expect(r.corrected).toBeUndefined();
    expect(applyStableGroundOffset(r.cmp, r.stableGround!, { horizontalUnitToMetres: 1 })).toBeNull();
    expect(run(epoch(lattice(relief)), epoch(lattice(relief))).corrected).toBeUndefined();
    expect(STABLE_GROUND_MIN_CELLS).toBe(30);
  });

  test('the check lines say whether the median was removed', () => {
    const r = run(epoch(lattice(relief)), epoch(lattice((x, y) => relief(x, y) + 0.15)), STABLE);
    const sg = r.stableGround!;
    expect(stableGroundLines(sg).join('\n')).toContain(STABLE_GROUND_DIAGNOSTIC);
    const applied = stableGroundLines(sg, undefined, { applied: true }).join('\n');
    expect(applied).toContain(STABLE_GROUND_APPLIED);
    expect(applied).not.toContain(STABLE_GROUND_DIAGNOSTIC);
    expect(applied).toContain('Median difference +0.150 m');
  });
});

describe('the correction travels with the exports', () => {
  const r = run(epoch(lattice(relief)), epoch(lattice((x, y) => relief(x, y) + 0.15)), STABLE);
  const sg = r.stableGround!;
  const c = r.corrected!;
  const crs = { kind: 'projected' as const, name: 'WGS 84 / UTM zone 12N', epsg: 32612 };

  test('the difference metadata states the offset removed, in the cell value unit', () => {
    const metres = changeRasterSidecars({ crs, valueUnit: 'metre', beforeScan: 'a', afterScan: 'b', nodata: -9999, stableGround: { check: sg, valueUnitToMetres: 1 }, verticalCorrection: { correction: c.verticalCorrection!, valueUnitToMetres: 1 } }).metadata;
    expect(metres).toContain(`A vertical offset of +0.150 m from ${c.verticalCorrection!.cells} user-marked stable cells was removed`);
    expect(metres).toContain(STABLE_GROUND_APPLIED);
    expect(metres).toMatch(/Cell values: signed height difference .*stable-ground offset removed/);
    const feet = changeRasterSidecars({ crs, valueUnit: 'foot', beforeScan: 'a', afterScan: 'b', nodata: -9999, verticalCorrection: { correction: c.verticalCorrection!, valueUnitToMetres: 0.3048 } }).metadata;
    expect(feet).toContain(`A vertical offset of +${(c.verticalCorrection!.offsetM / 0.3048).toFixed(3)} foot`);
    const plain = changeRasterSidecars({ crs, valueUnit: 'metre', beforeScan: 'a', afterScan: 'b', nodata: -9999, stableGround: { check: sg, valueUnitToMetres: 1 } }).metadata;
    expect(plain).not.toContain('was removed');
    expect(plain).toContain(STABLE_GROUND_DIAGNOSTIC);
  });

  test('a package made with the correction records it, its totals and its lines', async () => {
    const before = { sourceId: 's1', name: 'a.laz', acquired: null };
    const after = { sourceId: 's2', name: 'b.laz', acquired: null };
    const sec = await buildComparisonSection({ before, after, comparison: c, horizontalUnitToMetres: 1, resultLines: panel(c), stableGround: sg });
    const vc = sec.summary.verticalCorrection!;
    expect(vc).toMatchObject({ method: 'olv.change.stable-ground-correction@1', cells: c.verticalCorrection!.cells });
    expect(vc.offsetM).toBeCloseTo(0.15, 3);
    expect(vc.lines.join('\n')).toContain('user-marked stable cells was removed');
    expect(sec.summary.quantities?.gainM3).toBe(0);
    expect(sec.summary.stableGround?.lines.join('\n')).toContain(STABLE_GROUND_APPLIED);
    const reopened = parseComparisonSummary(JSON.parse(JSON.stringify(sec.summary)));
    expect(reopened?.verticalCorrection?.offsetM).toBe(vc.offsetM);
    expect(parseComparisonSummary({ ...JSON.parse(JSON.stringify(sec.summary)), verticalCorrection: { offsetM: 'x' } })).toBeNull();
  });

  test('a reopened package refuses a correction that contradicts its stable-ground check or coverage', async () => {
    const before = { sourceId: 's1', name: 'a.laz', acquired: null };
    const after = { sourceId: 's2', name: 'b.laz', acquired: null };
    const sec = await buildComparisonSection({ before, after, comparison: c, horizontalUnitToMetres: 1, resultLines: panel(c), stableGround: sg });
    const base = JSON.parse(JSON.stringify(sec.summary));
    expect(parseComparisonSummary(base)).not.toBeNull();
    const edit = (f: (s: any) => void) => { const s = JSON.parse(JSON.stringify(base)); f(s); return parseComparisonSummary(s); };
    expect(edit((s) => { s.verticalCorrection.offsetM += 1; })).toBeNull();
    expect(edit((s) => { s.verticalCorrection.cells -= 1; })).toBeNull();
    expect(edit((s) => { s.verticalCorrection.cells += 0.5; })).toBeNull();
    expect(edit((s) => { s.verticalCorrection.area.maxX += 1; })).toBeNull();
    expect(edit((s) => { s.stableGround.status = 'too-few'; s.stableGround.medianM = null; s.stableGround.nmadM = null; s.stableGround.meanM = null; s.stableGround.beyondLevelOfDetection = null; })).toBeNull();
    expect(edit((s) => { s.coverage.comparableFraction = 2; })).toBeNull();
    expect(edit((s) => { s.coverage.comparable = s.coverage.cells + 1; })).toBeNull();
    // A package written before either record existed still opens.
    expect(edit((s) => { delete s.stableGround; })).not.toBeNull();
    expect(edit((s) => { delete s.stableGround; delete s.verticalCorrection; })).not.toBeNull();
  });

  test('a package made without applying it records no correction', async () => {
    const before = { sourceId: 's1', name: 'a.laz', acquired: null };
    const after = { sourceId: 's2', name: 'b.laz', acquired: null };
    const sec = await buildComparisonSection({ before, after, comparison: r.cmp, horizontalUnitToMetres: 1, resultLines: panel(r.cmp), stableGround: sg });
    expect('verticalCorrection' in sec.summary).toBe(false);
    expect(sec.summary.quantities?.gainM3).toBeGreaterThan(0);
    expect(JSON.stringify(sec.summary)).not.toContain('was removed');
    expect(sec.summary.stableGround?.lines.join('\n')).toContain(STABLE_GROUND_DIAGNOSTIC);
  });
});
