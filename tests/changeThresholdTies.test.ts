/**
 * changeThresholdTies.test.ts: the two-epoch difference does not depend on the
 * height the scans sit at, and a change equal to the level of detection is
 * unchanged at every height.
 *
 * Clouds are built as the LAS loader builds them: a stored integer times the
 * file scale, less an integer origin, held as Float32.
 */
import { describe, expect, it } from 'vitest';
import { detectChange, reclassifyChange, type ChangeGrid } from '../src/terrain/change/changeDetection';
import { buildSharedEpochDtms, compareEpochClouds, type EpochCloud } from '../src/terrain/change/compareEpochs';
import { runEpochComparison } from '../src/terrain/change/epochComparison';

const FRAME = { crs: 'EPSG:32614', verticalDatum: 'EPSG:5773', linearUnitToMetres: 1, verticalUnitToMetres: 1 } as const;
const OPTIONS = { levelOfDetectionM: 0.1, horizontalUnitToMetres: 1, verticalUnitToMetres: 1 } as const;
const N = 41;
/** Whole-metre height origins, from sea level to high mountains. */
const HEIGHTS = [0, 100, 525, 1200, 2000, 2525, 5000, 5525];

/** Rolling ground in centimetres, 0 to about 6 m. */
const reliefCm = (x: number, y: number): number => Math.round(300 + 5 * x + 200 * Math.sin(x / 9) * Math.cos(y / 11));
const flatCm = (): number => 0;
/** Gentle ground, so the hold-out leaves the 0.1 m default floor in force. */
const gentleCm = (x: number, y: number): number => Math.round(100 + 2 * x + 10 * Math.sin(x / 9) * Math.cos(y / 11));

/** One epoch at `height`, its ground raised by `rise` storage steps of `scale` metres, about origin `originZ`. */
function epoch(cm: (x: number, y: number) => number, height: number, rise: number, scale: number, originZ = height): EpochCloud {
  const p = new Float32Array(N * N * 3);
  for (let i = 0; i < N * N; i++) {
    const x = i % N, y = Math.floor(i / N);
    const stored = Math.round((cm(x, y) / 100 + height) / scale) + rise;
    p.set([x, y, stored * scale - originZ], i * 3);
  }
  return { positions: p, origin: [400_000, 2_800_000, originZ], ...FRAME };
}

const compare = (a: EpochCloud, b: EpochCloud) => compareEpochClouds(a, b, OPTIONS)!.result;
const counts = (r: { stats: { gained: number; lost: number; unchanged: number; comparable: number } }) => {
  expect(r.stats.comparable).toBeGreaterThan(100);
  return { gained: r.stats.gained / r.stats.comparable, lost: r.stats.lost / r.stats.comparable };
};
const NONE = { gained: 0, lost: 0 };

describe('a height shift common to both epochs', () => {
  it('changes no difference, class or volume', () => {
    // 0.09995 m against 0.1 m, the same loaded positions at every height.
    const before = epoch(flatCm, 0, 0, 0.001);
    const after = { ...before, positions: before.positions.map((v, i) => (i % 3 === 2 ? v + 0.09995 : v)) };
    const at = (z: number) => compare({ ...before, origin: [400_000, 2_800_000, z] }, { ...after, origin: [400_000, 2_800_000, z] });
    const base = at(0);
    expect(counts(base)).toEqual(NONE);
    for (const z of HEIGHTS) {
      const r = at(z);
      expect(r.stats, `height ${z}`).toEqual(base.stats);
      expect(r.diff, `height ${z}`).toEqual(base.diff);
    }
  });

  it('keeps the gridded heights relative to one origin that gives the absolute height back', () => {
    const d = buildSharedEpochDtms(epoch(flatCm, 2003, 0, 0.001, 2003), epoch(flatCm, 2003, 500, 0.001, 1990))!;
    expect(d.zOrigin).toBe(1990);
    const cell = d.before.coverage.indexOf(2);
    expect(d.before.z[cell] + d.zOrigin).toBeCloseTo(2003, 5);
    expect(d.after.z[cell] + d.zOrigin).toBeCloseTo(2003.5, 5);
  });
});

describe('a change at the level of detection', () => {
  it.each(HEIGHTS)('is unchanged at %d m, and one stored step beyond it is change', (z) => {
    for (const [scale, steps] of [[0.01, 10], [0.001, 100], [0.0001, 1000]] as const) {
      for (const sign of [1, -1]) {
        const run = (n: number) => counts(compare(epoch(reliefCm, z, 0, scale), epoch(reliefCm, z, sign * n, scale)));
        const label = `scale ${scale}, sign ${sign}`;
        expect(run(steps - 1), label).toEqual(NONE);
        expect(run(steps), label).toEqual(NONE);
        expect(run(steps + 1), label).toEqual(sign > 0 ? { gained: 1, lost: 0 } : { gained: 0, lost: 1 });
      }
    }
  });

  it('is unchanged when the two scans load about different height origins', () => {
    for (const [oa, ob] of [[2003, 2003], [2003, 1960], [1960, 2003], [2003, 1200], [0, 2003]]) {
      const run = (n: number) => counts(compare(epoch(reliefCm, 2003, 0, 0.001, oa), epoch(reliefCm, 2003, n, 0.001, ob)));
      expect(run(100), `origins ${oa}, ${ob}`).toEqual(NONE);
      expect(run(-100), `origins ${oa}, ${ob}`).toEqual(NONE);
      expect(run(102), `origins ${oa}, ${ob}`).toEqual({ gained: 1, lost: 0 });
    }
  });

  it('is judged by the same rule on grids of absolute heights', () => {
    const grid = (v: number): ChangeGrid => ({ width: 1, height: 1, cellSizeM: 1, values: Float32Array.of(v) });
    const cls = (a: number, b: number, lod = 0.1) => detectChange(grid(a), grid(b), { levelOfDetectionM: lod }).classes[0];
    for (let cm = 0; cm < 3000; cm += 7) {
      expect(cls(525 + cm / 100, 525.1 + cm / 100)).toBe(0);
      expect(cls(525.1 + cm / 100, 525 + cm / 100)).toBe(0);
      expect(cls(525 + cm / 100, 525.101 + cm / 100)).toBe(1);
      expect(cls(525.101 + cm / 100, 525 + cm / 100)).toBe(-1);
    }
    // A zero threshold still reports a change of one centimetre.
    expect(cls(525, 525.01, 0)).toBe(1);
    expect(cls(525, 525, 0)).toBe(0);
  });
});

describe('ties against a removed stable-ground offset', () => {
  const STABLE = { minX: 400_000, minY: 2_800_000, maxX: 400_012, maxY: 2_800_040 };
  /** A 0.05 m offset everywhere, and `localMm` more east of the stable box. */
  function corrected(z: number, localMm: number) {
    const before = epoch(gentleCm, z, 0, 0.001);
    const after = epoch(gentleCm, z, 50, 0.001);
    const p = after.positions;
    for (let i = 0; i < N * N; i++) {
      const x = i % N, y = Math.floor(i / N);
      if (x > 14) p[i * 3 + 2] = (Math.round((gentleCm(x, y) / 100 + z) / 0.001) + 50 + localMm) * 0.001 - z;
    }
    const r = runEpochComparison({
      beforeCloud: before, afterCloud: after, span: N,
      frames: { isGeographic: false, horizontalUnitToMetres: 1, horizontalUnitKnown: true },
      verticalUnitToMetres: 1, verticalUnitKnown: true, stableArea: STABLE,
    });
    if (!r.ok || !r.corrected) throw new Error('no corrected comparison');
    return r;
  }

  it.each(HEIGHTS)('a corrected change equal to the threshold is unchanged at %d m', (z) => {
    const tie = corrected(z, 100);
    expect(tie.cmp.levelOfDetectionM).toBe(0.1);
    expect(tie.corrected!.result.stats.gained).toBe(0);
    expect(corrected(z, 101).corrected!.result.stats.gained).toBeGreaterThan(100);
  });

  it.each(HEIGHTS)('a median equal to the threshold is not beyond it at %d m', (z) => {
    const median = (steps: number) => {
      const r = runEpochComparison({
        beforeCloud: epoch(gentleCm, z, 0, 0.001), afterCloud: epoch(gentleCm, z, steps, 0.001), span: N,
        frames: { isGeographic: false, horizontalUnitToMetres: 1, horizontalUnitKnown: true },
        verticalUnitToMetres: 1, verticalUnitKnown: true, stableArea: STABLE,
      });
      return r.ok && r.stableGround?.status === 'figures' ? r.stableGround.beyondLevelOfDetection : null;
    };
    expect([median(100), median(-100), median(101), median(-101)]).toEqual([false, false, true, true]);
  });

  it('reads a result that states no height rounding as exact', () => {
    const base = detectChange(
      { width: 2, height: 1, cellSizeM: 1, values: Float32Array.of(0, 0) },
      { width: 2, height: 1, cellSizeM: 1, values: Float32Array.of(0.5, 1) },
      { levelOfDetectionM: 0.25 },
    );
    const { roundingM: _, ...bare } = base;
    expect(Array.from(reclassifyChange(bare, { offsetM: 0.25, levelOfDetectionM: 0.25 }).classes)).toEqual([0, 1]);
  });
});
