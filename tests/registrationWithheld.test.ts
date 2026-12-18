/**
 * The registration fit the application runs (the two-epoch alignment in
 * Compare elevation) reads the epochs after their Withheld points are left
 * out, so a band of Withheld returns cannot pull the fit, and the compare
 * panel states how many it left out.
 */
import { describe, expect, it } from 'vitest';
import { alignEpochClouds } from '../src/terrain/change/alignEpochs';
import { withheldEpochs, type EpochCloud } from '../src/terrain/change/compareEpochs';
import { encodeExtendedClassificationFlags } from '../src/lasSemantics';

const WITHHELD = encodeExtendedClassificationFlags({ withheld: true });

type P = [number, number, number];

/** Deterministic surface that varies along x and y, so yaw and both shifts are observable. */
function scatter(n: number, seed: number): P[] {
  let s = seed >>> 0;
  const rnd = (): number => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const pts: P[] = [];
  for (let i = 0; i < n; i++) {
    const x = rnd() * 20;
    const y = rnd() * 8;
    pts.push([x, y, Math.sin(x * 0.3) + 0.8 * Math.cos(y * 0.7) + rnd() * 0.02]);
  }
  return pts;
}

const pack = (pts: P[]): Float32Array => Float32Array.from(pts.flat());

const BASE = scatter(300, 12345);
/** The after epoch: the same ground, plus Withheld returns shifted 0.8 in x. */
const SHIFTED = scatter(300, 777).map(([x, y, z]) => [x + 0.8, y, z] as P);
const AFTER = pack([...BASE, ...SHIFTED]);
const AFTER_FLAGS = new Uint8Array(BASE.length + SHIFTED.length).fill(WITHHELD, BASE.length);

const shiftOf = (after: EpochCloud): number => {
  const { alignment } = alignEpochClouds({ positions: pack(BASE) }, after);
  expect(alignment.attempted).toBe(true);
  const c = alignment.centroidShiftM ?? [NaN, NaN, NaN];
  return Math.hypot(c[0], c[1]);
};

describe('registration leaves Withheld points out', () => {
  it('Withheld outliers would shift the fit when read', () => {
    expect(shiftOf({ positions: AFTER })).toBeGreaterThan(0.1);
  });

  it('the fit over the kept points is not shifted by them', () => {
    const r = withheldEpochs(
      { beforeCloud: { positions: pack(BASE) }, afterCloud: { positions: AFTER } },
      {},
      { classificationFlags: AFTER_FLAGS },
    );
    expect(r.afterCloud.positions).toHaveLength(BASE.length * 3);
    expect(shiftOf(r.afterCloud)).toBeLessThan(0.01);
    expect(r.afterPoints.withheld).toBe(SHIFTED.length);
    expect(r.lines).toContain(`After points: ${BASE.length} of ${BASE.length + SHIFTED.length} analysed; Withheld excluded: ${SHIFTED.length}`);
  });
});
