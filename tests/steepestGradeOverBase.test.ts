import { describe, expect, it } from 'vitest';
import { steepestGradeOverBase, type BaseGradeStation, type BaseGrade } from '../src/render/measure/profileSummary';

/** Every pair i < j with run >= base and no gap from i to j; strict > on |grade| keeps the first. */
function reference(st: readonly BaseGradeStation[], base: number): BaseGrade | null {
  let best: BaseGrade | null = null;
  for (let i = 0; i < st.length; i++) {
    for (let j = i + 1; j < st.length; j++) {
      let gap = false;
      for (let k = i; k <= j; k++) if (st[k].height == null) gap = true;
      if (gap) continue;
      const run = st[j].chainage - st[i].chainage;
      if (run < base - 1e-9) continue;
      const grade = (st[j].height! - st[i].height!) / run;
      if (best == null || Math.abs(grade) > Math.abs(best.grade)) {
        best = { grade, fromChainage: st[i].chainage, toChainage: st[j].chainage };
      }
    }
  }
  return best;
}

function control(sign: 1 | -1): BaseGradeStation[] {
  return Array.from({ length: 31 }, (_, k) => {
    const c = k * 0.5;
    const h = c <= 5 ? 100 + c / 5 : c <= 10 ? 101 : 101 + (c - 10) / 5;
    return { chainage: c, height: 100 + sign * (h - 100) };
  });
}

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

describe('steepestGradeOverBase', () => {
  it('finds the rise split by a flat stretch over its full run', () => {
    const up = steepestGradeOverBase(control(1), 10)!;
    expect(up.grade).toBeCloseTo(2 / 15, 12);
    expect(up.fromChainage).toBe(0);
    expect(up.toChainage).toBe(15);
    const down = steepestGradeOverBase(control(-1), 10)!;
    expect(down.grade).toBeCloseTo(-2 / 15, 12);
    expect(down.fromChainage).toBe(0);
    expect(down.toChainage).toBe(15);
  });

  it('returns null when the profile is shorter than the base', () => {
    const st = [0, 1, 2, 3].map((c) => ({ chainage: c, height: c }));
    expect(steepestGradeOverBase(st, 10)).toBeNull();
    expect(reference(st, 10)).toBeNull();
    expect(steepestGradeOverBase([], 10)).toBeNull();
  });

  it('does not bridge a gap station', () => {
    const st: BaseGradeStation[] = control(1).map((s, k) => (k === 12 ? { ...s, height: null } : s));
    expect(steepestGradeOverBase(st, 10)).toEqual(reference(st, 10));
  });

  it('matches the exhaustive reference on random profiles', () => {
    const r = rng(42);
    for (let trial = 0; trial < 400; trial++) {
      const n = 2 + Math.floor(r() * 40);
      const irregular = trial % 2 === 1;
      const trend = trial % 4 < 2 ? 1 : -1;
      let c = 0;
      const st: BaseGradeStation[] = [];
      for (let k = 0; k < n; k++) {
        c += irregular ? 0.1 + r() * 2 : 0.5;
        const gap = trial % 3 === 0 && r() < 0.1;
        st.push({ chainage: c, height: gap ? null : trend * c * 0.05 + (r() - 0.5) * 2 });
      }
      const base = [0.5, 3, 10][trial % 3];
      expect(steepestGradeOverBase(st, base)).toEqual(reference(st, base));
    }
  });
});
