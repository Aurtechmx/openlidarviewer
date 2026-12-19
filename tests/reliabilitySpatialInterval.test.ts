/**
 * The measured-cell reliability interval accounts for spatial correlation
 * between held-out residuals: its sample size is the spatial effective sample
 * size, so residuals that come in correlated patches give a wider interval
 * than the raw count, and the interval keeps its coverage on such data.
 */
import { describe, it, expect } from 'vitest';
import {
  empiricalReliability, spatialEffectiveSampleSize, splitReliability, wilsonInterval,
} from '../src/terrain/validate/reliabilitySplit';

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 4000 points on a 100 x 100 square. Each 10 x 10 patch draws its own
 * within-tolerance probability around `mean`, so residuals inside a patch are
 * correlated and the scene share varies far more than a binomial count says.
 */
function patchScene(seed: number, mean: number, spread: number) {
  const r = rng(seed);
  const patchP = Array.from({ length: 100 }, () => mean + spread * (2 * r() - 1));
  const n = 4000;
  const h1: number[] = [];
  const h2: number[] = [];
  const absErrors: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = r() * 100;
    const y = r() * 100;
    const pp = patchP[Math.min(9, Math.floor(y / 10)) * 10 + Math.min(9, Math.floor(x / 10))];
    h1.push(x);
    h2.push(y);
    absErrors.push(r() < pp ? 0.5 * r() : 1 + r());
  }
  return { h1, h2, absErrors };
}

describe('spatial effective sample size', () => {
  it('stays near n for independent residuals', () => {
    const r = rng(7);
    const n = 4000;
    const ind = Array.from({ length: n }, () => (r() < 0.7 ? 1 : 0));
    const h1 = Array.from({ length: n }, () => r() * 100);
    const h2 = Array.from({ length: n }, () => r() * 100);
    const ess = spatialEffectiveSampleSize(ind, { h1, h2 });
    expect(ess).not.toBeNull();
    expect(ess!.effectiveN).toBeGreaterThan(0.6 * n);
    expect(ess!.effectiveN).toBeLessThanOrEqual(n);
  });

  it('falls well below n when residuals come in correlated patches', () => {
    const s = patchScene(11, 0.7, 0.25);
    const ind = s.absErrors.map((e) => (e <= 0.75 ? 1 : 0));
    const ess = spatialEffectiveSampleSize(ind, { h1: s.h1, h2: s.h2 });
    expect(ess).not.toBeNull();
    expect(ess!.effectiveN).toBeLessThan(0.5 * s.absErrors.length);
  });

  it('returns null when the share has no variance or positions are missing', () => {
    expect(spatialEffectiveSampleSize([1, 1, 1], { h1: [0, 1, 2], h2: [0, 1, 2] })).toBeNull();
    expect(spatialEffectiveSampleSize([1, 0, 1], { h1: [0, Number.NaN, 2], h2: [0, 1, 2] })).toBeNull();
  });
});

describe('measured-cell reliability interval', () => {
  it('widens the interval and records the effective size when positions are given', () => {
    const s = patchScene(3, 0.7, 0.25);
    const plain = empiricalReliability(s.absErrors, 0.75);
    const spatial = empiricalReliability(s.absErrors, 0.75, { h1: s.h1, h2: s.h2 });
    expect(plain.spatiallyAdjusted).toBe(false);
    expect(plain.effectiveN).toBe(plain.n);
    expect(spatial.spatiallyAdjusted).toBe(true);
    expect(spatial.reliability).toBe(plain.reliability);
    expect(spatial.effectiveN).toBeLessThan(spatial.n);
    expect(spatial.ciHigh - spatial.ciLow).toBeGreaterThan(1.4 * (plain.ciHigh - plain.ciLow));
    const w = wilsonInterval(spatial.reliability * spatial.effectiveN, spatial.effectiveN);
    expect(spatial.ciLow).toBeCloseTo(w.low, 12);
    expect(spatial.ciHigh).toBeCloseTo(w.high, 12);
  });

  it('keeps about 95% coverage of the true share on patch-correlated residuals', () => {
    const trials = 300;
    let covered = 0;
    for (let t = 0; t < trials; t++) {
      const s = patchScene(1000 + t, 0.7, 0.25);
      const rel = empiricalReliability(s.absErrors, 0.75, { h1: s.h1, h2: s.h2 });
      if (rel.ciLow <= 0.7 && 0.7 <= rel.ciHigh) covered++;
    }
    // Binomial 99.9% range around 0.95 for 300 trials is about 0.91 to 0.98.
    expect(covered / trials).toBeGreaterThan(0.9);
    expect(covered / trials).toBeLessThan(0.99);
  }, 30_000);

  it('passes held-out positions through the zone split', () => {
    const s = patchScene(5, 0.7, 0.25);
    const samples = s.absErrors.map((absError, i) => ({
      absError, zone: 'measured' as const, h1: s.h1[i], h2: s.h2[i],
    }));
    const withPos = splitReliability(samples, 0.75);
    expect(withPos.measured.spatiallyAdjusted).toBe(true);
    const noPos = splitReliability(samples.map(({ absError, zone }) => ({ absError, zone })), 0.75);
    expect(noPos.measured.spatiallyAdjusted).toBe(false);
    expect(noPos.measured.effectiveN).toBe(noPos.measured.n);
  });
});
