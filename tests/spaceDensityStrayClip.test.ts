/**
 * spaceDensityStrayClip.test.ts
 *
 * Stray returns outside the dense footprint are dropped before the space and
 * object figures are measured. Dropping them is not a sampling stride, so it
 * must not scale density up or add the density-scaled caveat. Only a real
 * stride (the gather's or the local one) scales density.
 */

import { describe, expect, it } from 'vitest';
import { spaceMetrics, type SpaceMetrics } from '../src/terrain/spaceMetrics';
import { gatherReportSourceCount } from '../src/terrain/gatherUpAxis';

function roomWithArm(W = 14, D = 29, H = 5, step = 0.5, arm = 243): Float32Array {
  const t: number[] = [];
  const push = (x: number, y: number, z: number): void => { t.push(x, y, z); };
  for (let x = 0; x <= W; x += step)
    for (let y = 0; y <= D; y += step) { push(x, y, 0); push(x, y, H); }
  for (let z = 0; z <= H; z += step)
    for (let x = 0; x <= W; x += step) { push(x, 0, z); push(x, D, z); }
  for (let z = 0; z <= H; z += step)
    for (let y = 0; y <= D; y += step) { push(0, y, z); push(W, y, z); }
  // A thin, sparse arm of strays trailing 30 m east of the room.
  let s = 1234;
  const rnd = (): number => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
  for (let i = 0; i < arm; i++) push(W + 0.5 + rnd() * 30, D / 2 + rnd(), rnd() * 2.5);
  return Float32Array.from(t);
}

const pos = roomWithArm();
const n = pos.length / 3;

function measure(extra: Record<string, unknown> = {}, spaceKind: 'interior' | 'object' = 'interior'): SpaceMetrics {
  return spaceMetrics(pos, { upAxis: 'z', spaceKind, unitToMetres: 1, unitKnown: true, ...extra });
}

function strays(m: SpaceMetrics): number {
  const note = m.notes!.find((x) => x.code === 'stray-excluded');
  return note && note.code === 'stray-excluded' ? note.count : 0;
}

const hasScaledNote = (m: SpaceMetrics): boolean => m.notes!.some((x) => x.code === 'density-scaled');

describe('an unstrided read with strays dropped is not scaled', () => {
  it.each(['interior', 'object'] as const)('%s: density is the measured points over the footprint', (kind) => {
    const m = measure({ sourcePointCount: n }, kind);
    expect(strays(m)).toBeGreaterThan(150);
    expect(m.quality.sampledPointCount).toBe(n - strays(m));
    expect(m.quality.densityPerM2).toBeCloseTo(m.quality.sampledPointCount / m.floorAreaM2, 9);
    expect(hasScaledNote(m)).toBe(false);
    expect(m.reasons.join(' ')).not.toMatch(/uniform-stride/);
  });

  it('a clip box that kept every gathered point adds no scale or note', () => {
    // The gather read all n of the 4n loaded points the clip box kept.
    const dsc = gatherReportSourceCount(n, { totalPoints: 4 * n, clip: { kept: n } });
    expect(dsc).toBe(n);
    const m = measure({ sourcePointCount: 4 * n, densitySourceCount: dsc, densitySourceClipped: true });
    expect(m.quality.sourcePointCount).toBe(4 * n);
    expect(m.quality.densityPerM2).toBeCloseTo(m.quality.sampledPointCount / m.floorAreaM2, 9);
    expect(hasScaledNote(m)).toBe(false);
  });

  it('Withheld points left out of an unstrided read add no scale or note', () => {
    const dsc = gatherReportSourceCount(n, { totalPoints: n + 500, withheldExcludedCount: 500 });
    expect(dsc).toBe(n);
    const m = measure({ sourcePointCount: n + 500, densitySourceCount: dsc });
    expect(m.quality.sourcePointCount).toBe(n + 500);
    expect(m.quality.densityPerM2).toBeCloseTo(m.quality.sampledPointCount / m.floorAreaM2, 9);
    expect(hasScaledNote(m)).toBe(false);
  });
});

describe('a real stride still scales, by the stride only', () => {
  it('a gather stride of 3 scales the kept points by 3', () => {
    const m = measure({ sourcePointCount: 3 * n });
    const kept = m.quality.sampledPointCount;
    expect(kept).toBe(n - strays(m));
    expect(m.quality.densityPerM2).toBeCloseTo((3 * kept) / m.floorAreaM2, 6);
    const note = m.notes!.find((x) => x.code === 'density-scaled');
    expect(note).toMatchObject({ code: 'density-scaled', measured: kept, loaded: 3 * n });
  });

  it('a local stride of 3 scales the kept points by the visited ratio', () => {
    // Stride 3, not 2: on this grid stride 2 would read only floor or ceiling rows.
    const m = measure({ sourcePointCount: n, maxSamples: Math.floor(n / 3) });
    const visited = Math.ceil(n / 3);
    const kept = m.quality.sampledPointCount;
    expect(strays(m)).toBeGreaterThan(0);
    expect(kept).toBe(visited - strays(m));
    expect(m.quality.densityPerM2).toBeCloseTo((kept * (n / visited)) / m.floorAreaM2, 6);
    expect(hasScaledNote(m)).toBe(true);
  });
});
