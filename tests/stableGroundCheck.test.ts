/**
 * stableGroundCheck.test.ts: the diagnostic vertical-offset check over ground
 * the user marked stable with a Keep-inside clip box.
 *
 * Each case runs the live compare sequence (`runEpochComparison`) on lattice
 * epochs in one declared CRS. The check reports the median, NMAD and mean
 * difference inside the box, says when the median is beyond the level of
 * detection, refuses figures below the minimum cell count, follows epoch order
 * for its sign, and leaves the comparison itself unchanged.
 */
import { describe, expect, test } from 'vitest';
import { withheldEpochs, type EpochCloud } from '../src/terrain/change/compareEpochs';
import { summarizeChange } from '../src/terrain/change/compareDtms';
import { runEpochComparison } from '../src/terrain/change/epochComparison';
import { changeRasterSidecars } from '../src/terrain/change/changeRaster';
import {
  STABLE_GROUND_DIAGNOSTIC,
  STABLE_GROUND_MIN_CELLS,
  STABLE_GROUND_OFFSET_TEXT,
  stableAreaFromClip,
  stableGroundLines,
  type StableArea,
} from '../src/terrain/change/stableGround';
import { buildComparisonSection, parseComparisonSummary } from '../src/review/packageComparison';

type Surface = (x: number, y: number) => number;

/** A 1-unit lattice over [0,n]x[0,n], heights `surf(x, y)`. */
function lattice(surf: Surface, n = 50): Float32Array {
  const out: number[] = [];
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) out.push(x, y, surf(x, y));
  return new Float32Array(out);
}

const ORIGIN: [number, number, number] = [500000, 4000000, 100];
const epoch = (positions: Float32Array, crs: string | null = 'EPSG:32612'): EpochCloud => ({
  positions,
  origin: ORIGIN,
  crs,
  verticalDatum: crs ? 'NAVD88' : null,
  linearUnitToMetres: 1,
  verticalUnitToMetres: 1,
});

/** Gentle relief, so every cell holds ground returns in both epochs. */
const relief: Surface = (x, y) => 2 * Math.sin(x / 11) + 1.5 * Math.cos(y / 9) + 0.01 * x;

/** A plan box in local lattice units, returned in world coordinates. */
const box = (x0: number, y0: number, x1: number, y1: number): StableArea => ({
  minX: x0 + ORIGIN[0], minY: y0 + ORIGIN[1], maxX: x1 + ORIGIN[0], maxY: y1 + ORIGIN[1],
});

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

const STABLE = box(4, 4, 24, 24);

describe('stable-ground check over a Keep-inside clip box', () => {
  test('a +0.15 m offset everywhere: median +0.15 m and the offset statement', () => {
    const r = run(epoch(lattice(relief)), epoch(lattice((x, y) => relief(x, y) + 0.15)), STABLE);
    const sg = r.stableGround!;
    expect(sg.status).toBe('figures');
    if (sg.status !== 'figures') return;
    expect(sg.cells).toBeGreaterThanOrEqual(STABLE_GROUND_MIN_CELLS);
    expect(sg.medianM).toBeCloseTo(0.15, 3);
    expect(sg.meanM).toBeCloseTo(0.15, 3);
    expect(sg.nmadM).toBeLessThan(0.01);
    expect(sg.levelOfDetectionM).toBe(r.cmp.levelOfDetectionM);
    expect(sg.levelOfDetectionM).toBeLessThan(0.15);
    expect(sg.beyondLevelOfDetection).toBe(true);
    const text = stableGroundLines(sg).join('\n');
    expect(text).toContain('Median difference +0.150 m');
    expect(text).toContain(STABLE_GROUND_OFFSET_TEXT);
    expect(text).toContain(STABLE_GROUND_DIAGNOSTIC);
    expect(text).not.toMatch(/the bias is/i);
  });

  test('a real localized fill outside the box and no offset: median 0, no offset statement', () => {
    const fill: Surface = (x, y) => relief(x, y) + 1.2 * Math.exp(-((x - 40) ** 2 + (y - 40) ** 2) / 20);
    const r = run(epoch(lattice(relief)), epoch(lattice(fill)), STABLE);
    // The fill is a change the comparison detects.
    expect(r.cmp.result.stats.gained).toBeGreaterThan(0);
    const sg = r.stableGround!;
    expect(sg.status).toBe('figures');
    if (sg.status !== 'figures') return;
    expect(Math.abs(sg.medianM)).toBeLessThan(1e-3);
    expect(sg.beyondLevelOfDetection).toBe(false);
    const text = stableGroundLines(sg).join('\n');
    expect(text).toContain('The median is within the');
    expect(text).not.toContain(STABLE_GROUND_OFFSET_TEXT);
  });

  test('the box reads the cells under it: a raised north half does not reach a south box, a raised east half does not reach a west box', () => {
    const north: Surface = (x, y) => relief(x, y) + (y > 30 ? 0.5 : 0);
    const east: Surface = (x, y) => relief(x, y) + (x > 30 ? 0.5 : 0);
    for (const surf of [north, east]) {
      const sg = run(epoch(lattice(relief)), epoch(lattice(surf)), STABLE).stableGround!;
      expect(sg.status).toBe('figures');
      if (sg.status !== 'figures') return;
      expect(Math.abs(sg.medianM)).toBeLessThan(1e-3);
    }
    const sgNorth = run(epoch(lattice(relief)), epoch(lattice(north)), box(4, 34, 24, 46)).stableGround!;
    expect(sgNorth.status).toBe('figures');
    if (sgNorth.status === 'figures') expect(sgNorth.medianM).toBeCloseTo(0.5, 3);
  });

  test('a box with too few supported cells gives "not enough supported cells", no figures', () => {
    const r = run(epoch(lattice(relief)), epoch(lattice((x, y) => relief(x, y) + 0.15)), box(10, 10, 13, 13));
    const sg = r.stableGround!;
    expect(sg.status).toBe('too-few');
    if (sg.status !== 'too-few') return;
    expect(sg.cells).toBeLessThan(STABLE_GROUND_MIN_CELLS);
    expect(sg.minCells).toBe(30);
    const text = stableGroundLines(sg).join('\n');
    expect(text).toContain('not enough supported cells');
    expect(text).not.toMatch(/Median difference/);
  });

  test('a box off the scans entirely has no supported cells', () => {
    const r = run(epoch(lattice(relief)), epoch(lattice(relief)), box(200, 200, 260, 260));
    expect(r.stableGround).toMatchObject({ status: 'too-few', cells: 0 });
  });

  test('the sign follows epoch order: swapping the epochs flips it', () => {
    const low = epoch(lattice(relief));
    const high = epoch(lattice((x, y) => relief(x, y) + 0.15));
    const fwd = run(low, high, STABLE).stableGround!;
    const rev = run(high, low, STABLE).stableGround!;
    if (fwd.status !== 'figures' || rev.status !== 'figures') throw new Error('expected figures');
    expect(fwd.medianM).toBeGreaterThan(0);
    expect(rev.medianM).toBeLessThan(0);
    expect(rev.medianM).toBeCloseTo(-fwd.medianM, 6);
    expect(stableGroundLines(rev).join('\n')).toContain('Median difference -0.150 m');
  });

  test('the comparison totals are byte-identical with and without the stable area', () => {
    const before = epoch(lattice(relief));
    const after = epoch(lattice((x, y) => relief(x, y) + 0.15 + 0.8 * Math.exp(-((x - 40) ** 2 + (y - 10) ** 2) / 15)));
    const without = run(before, after);
    const withArea = run(before, after, STABLE);
    expect(without.stableGround).toBeUndefined();
    expect(withArea.stableGround?.status).toBe('figures');
    const bytes = (a: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('hex');
    expect(bytes(withArea.cmp.result.diff)).toBe(bytes(without.cmp.result.diff));
    expect(bytes(withArea.cmp.result.classes)).toBe(bytes(without.cmp.result.classes));
    expect(JSON.stringify(withArea.cmp.result.stats)).toBe(JSON.stringify(without.cmp.result.stats));
    expect(JSON.stringify(withArea.cmp.levelOfDetection)).toBe(JSON.stringify(without.cmp.levelOfDetection));
    expect(withArea.cmp.levelOfDetectionM).toBe(without.cmp.levelOfDetectionM);
    const panel = (c: typeof without.cmp) => summarizeChange(c, { registrationSigmaM: 0, horizontalUnitToMetres: 1 });
    expect(panel(withArea.cmp)).toEqual(panel(without.cmp));
  });

  test('withheld when the comparison reports no elevation differences', () => {
    const r = run(epoch(lattice(relief), null), epoch(lattice(relief), null), box(4, 4, 24, 24));
    expect(r.cmp.coregistered).toBe(false);
    expect(r.stableGround?.status).toBe('withheld');
    expect(stableGroundLines(r.stableGround!).join('\n')).toContain('not reported');
  });
});

describe('stableAreaFromClip', () => {
  const clip = { enabled: true, mode: 'keep-inside' as const, box: { min: [1, 2, -5], max: [11, 22, 5] } };

  test('a Keep-inside box returns its plan outline in world coordinates', () => {
    expect(stableAreaFromClip(clip, [100, 200, 300])).toEqual({ minX: 101, minY: 202, maxX: 111, maxY: 222 });
  });

  test('no clip, a disabled clip or a Keep-outside clip marks nothing', () => {
    expect(stableAreaFromClip(null, [0, 0, 0])).toBeNull();
    expect(stableAreaFromClip({ ...clip, enabled: false }, [0, 0, 0])).toBeNull();
    expect(stableAreaFromClip({ ...clip, mode: 'keep-outside' }, [0, 0, 0])).toBeNull();
  });
});

describe('the check travels with the exports', () => {
  const r = run(epoch(lattice(relief)), epoch(lattice((x, y) => relief(x, y) + 0.15)), STABLE);
  const sg = r.stableGround!;

  test('the difference metadata states it in the cell value unit', () => {
    const metres = changeRasterSidecars({ crs: { kind: 'projected', name: 'WGS 84 / UTM zone 12N', epsg: 32612 }, valueUnit: 'metre', beforeScan: 'a', afterScan: 'b', nodata: -9999, stableGround: { check: sg, valueUnitToMetres: 1 } }).metadata;
    expect(metres).toContain('Stable ground area: x 500004 to 500024, y 4000004 to 4000024');
    expect(metres).toContain('Median difference +0.150 m');
    const feet = changeRasterSidecars({ crs: { kind: 'projected', name: 'WGS 84 / UTM zone 12N', epsg: 32612 }, valueUnit: 'foot', beforeScan: 'a', afterScan: 'b', nodata: -9999, stableGround: { check: sg, valueUnitToMetres: 0.3048 } }).metadata;
    expect(feet).toContain(`Median difference +${(0.15 / 0.3048).toFixed(3)} foot`);
    const none = changeRasterSidecars({ crs: { kind: 'projected', name: 'WGS 84 / UTM zone 12N', epsg: 32612 }, valueUnit: 'metre', beforeScan: 'a', afterScan: 'b', nodata: -9999 }).metadata;
    expect(none).not.toContain('Stable ground');
  });

  test('the review package summary carries it as an optional field and reopens', async () => {
    const before = { sourceId: 's1', name: 'a.laz', acquired: null };
    const after = { sourceId: 's2', name: 'b.laz', acquired: null };
    const sec = await buildComparisonSection({ before, after, comparison: r.cmp, horizontalUnitToMetres: 1, resultLines: ['x'], stableGround: sg });
    expect(sec.summary.stableGround).toMatchObject({ method: 'olv.change.stable-ground-offset@1', status: 'figures', minCells: 30, beyondLevelOfDetection: true });
    expect(sec.summary.stableGround!.medianM).toBeCloseTo(0.15, 3);
    const reopened = parseComparisonSummary(JSON.parse(JSON.stringify(sec.summary)));
    expect(reopened?.stableGround?.lines).toEqual(stableGroundLines(sg));
    // A package written without the check reads as before.
    const plain = await buildComparisonSection({ before, after, comparison: r.cmp, horizontalUnitToMetres: 1, resultLines: ['x'] });
    expect('stableGround' in plain.summary).toBe(false);
    expect(parseComparisonSummary(JSON.parse(JSON.stringify(plain.summary)))).not.toBeNull();
    // A malformed check is refused.
    expect(parseComparisonSummary({ ...JSON.parse(JSON.stringify(sec.summary)), stableGround: { status: 'figures' } })).toBeNull();
  });
});
