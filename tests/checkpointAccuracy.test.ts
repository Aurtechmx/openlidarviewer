/**
 * checkpointAccuracy.test.ts
 *
 * Exercises the checkpoint statistics with SYNTHETIC checkpoints. It proves the
 * maths and the leakage refusal; it validates no product and supports no claim.
 *
 * The leakage refusal is the reason the module exists, so it is tested for every
 * disqualifying usage rather than one representative case.
 */

import { describe, it, expect } from 'vitest';
import {
  checkpointAccuracy,
  CI_ASSUMPTION,
  DEFAULT_CI_Z,
  independenceRefusal,
  LEAKING_USAGES,
  UNSTRATIFIED,
  type Checkpoint,
  type CheckpointUsage,
  type UncertaintyCombination,
} from '../src/validation/checkpointAccuracy';

/** Residual r means measured sits r above the surveyed reference. */
function cp(
  id: string,
  residual: number,
  extra: Partial<Checkpoint> = {},
): Checkpoint {
  return {
    id,
    reference: 100,
    measured: 100 + residual,
    usage: 'independent',
    ...extra,
  };
}

// Residuals 0.10, -0.05, 0.20, 0.00, -0.25: bias 0, rmse sqrt(0.023),
// median 0, |r| sorted [0, 0.05, 0.1, 0.2, 0.25], nmad 1.4826 x 0.1.
const FIVE = [
  cp('a', 0.1),
  cp('b', -0.05),
  cp('c', 0.2),
  cp('d', 0),
  cp('e', -0.25),
];

describe('checkpointAccuracy statistics', () => {
  it('reports hand-checked pooled statistics', () => {
    const r = checkpointAccuracy(FIVE, { minSample: 5 });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    const p = r.pooled;
    expect(p.n).toBe(5);
    expect(p.bias).toBeCloseTo(0, 12);
    expect(p.rmse).toBeCloseTo(Math.sqrt(0.115 / 5), 12);
    expect(p.medianResidual).toBeCloseTo(0, 12);
    expect(p.nmad).toBeCloseTo(1.4826 * 0.1, 12);
    expect(p.p90AbsResidual).toBeCloseTo(0.25, 12);
    expect(p.p95AbsResidual).toBeCloseTo(0.25, 12);
    expect(p.maxAbsResidual).toBeCloseTo(0.25, 12);
  });

  it('reports a confidence interval on the bias and names its assumption', () => {
    const r = checkpointAccuracy(FIVE, { minSample: 5 });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    const se = Math.sqrt(0.115 / 4) / Math.sqrt(5);
    expect(r.pooled.standardError).toBeCloseTo(se, 12);
    expect(r.pooled.biasCiLower).toBeCloseTo(-DEFAULT_CI_Z * se, 12);
    expect(r.pooled.biasCiUpper).toBeCloseTo(DEFAULT_CI_Z * se, 12);
    expect(r.ciZ).toBe(DEFAULT_CI_Z);
    expect(r.ciAssumption).toBe(CI_ASSUMPTION);
  });

  it('honours a caller-supplied interval multiplier', () => {
    const r = checkpointAccuracy(FIVE, { minSample: 5, ciZ: 1 });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    const se = r.pooled.standardError;
    expect(se).not.toBeNull();
    expect(r.pooled.biasCiUpper).toBeCloseTo((r.pooled.bias ?? 0) + (se ?? 0), 12);
  });

  it('leaves the interval null with a single checkpoint rather than zero-width', () => {
    const r = checkpointAccuracy([cp('only', 0.3)], { minSample: 1 });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    expect(r.pooled.n).toBe(1);
    expect(r.pooled.rmse).toBeCloseTo(0.3, 12);
    expect(r.pooled.standardError).toBeNull();
    expect(r.pooled.biasCiLower).toBeNull();
    expect(r.pooled.biasCiUpper).toBeNull();
  });

  it('exposes each residual so it can be traced back to a checkpoint', () => {
    const r = checkpointAccuracy(FIVE, { minSample: 5 });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    expect(r.residuals).toHaveLength(5);
    expect(r.residuals[0].id).toBe('a');
    expect(r.residuals[0].stratum).toBe(UNSTRATIFIED);
    expect(r.residuals[0].residual).toBeCloseTo(0.1, 12);
  });
});

describe('checkpointAccuracy stratification', () => {
  const mixed: Checkpoint[] = [
    cp('o1', 0.05, { stratum: 'open' }),
    cp('o2', -0.05, { stratum: 'open' }),
    cp('o3', 0.0, { stratum: 'open' }),
    cp('c1', 0.8, { stratum: 'canopy' }),
    cp('c2', 1.2, { stratum: 'canopy' }),
    cp('c3', 1.0, { stratum: 'canopy' }),
  ];

  it('reports every stratum as well as the pool', () => {
    const r = checkpointAccuracy(mixed, { minSample: 6, minStratumSample: 3 });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    expect(r.strata.map((s) => s.stratum)).toEqual(['canopy', 'open']);
    const canopy = r.strata[0];
    const open = r.strata[1];
    expect(canopy.status).toBe('reported');
    expect(open.status).toBe('reported');
    expect(canopy.stats.bias).toBeCloseTo(1, 12);
    expect(open.stats.bias).toBeCloseTo(0, 12);
    // The pooled bias describes neither stratum, which is why both are reported.
    expect(r.pooled.bias).toBeCloseTo(0.5, 12);
  });

  it('marks a thin stratum insufficient instead of dropping or reporting it', () => {
    const thin = [...mixed, cp('w1', 0.4, { stratum: 'water' })];
    const r = checkpointAccuracy(thin, { minSample: 6, minStratumSample: 3 });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    const water = r.strata.find((s) => s.stratum === 'water');
    expect(water).toBeDefined();
    expect(water?.status).toBe('insufficient');
    expect(water?.stats.n).toBe(1);
    expect(water?.stats.rmse).toBeNull();
    expect(water?.stats.bias).toBeNull();
  });
});

describe('checkpointAccuracy leakage refusal', () => {
  it('refuses every disqualifying usage', () => {
    for (const usage of LEAKING_USAGES) {
      const r = checkpointAccuracy([...FIVE, cp('leak', 0.01, { usage })], { minSample: 3 });
      expect(r.status).toBe('refused');
      if (r.status !== 'refused') continue;
      expect(r.reason).toBe('leakage');
      expect(r.offendingIds).toEqual(['leak']);
      expect(r.detail).toContain(usage);
    }
  });

  it('lists every leaking checkpoint, not just the first', () => {
    const r = checkpointAccuracy(
      [
        cp('x', 0.1, { usage: 'control' }),
        cp('y', 0.1),
        cp('z', 0.1, { usage: 'manual-correction' }),
      ],
      { minSample: 1 },
    );
    expect(r.status).toBe('refused');
    if (r.status !== 'refused') return;
    expect(r.offendingIds).toEqual(['x', 'z']);
  });

  it('refuses rather than silently filtering the leaked checkpoints out', () => {
    const clean = checkpointAccuracy(FIVE, { minSample: 5 });
    const dirty = checkpointAccuracy(
      [...FIVE, cp('control-point', 0, { usage: 'control' })],
      { minSample: 5 },
    );
    expect(clean.status).toBe('reported');
    // The five independent checkpoints would still clear minSample, so a
    // filtering implementation would have returned a number here.
    expect(dirty.status).toBe('refused');
  });

  it('refuses a usage string it does not recognise instead of assuming independence', () => {
    // Checkpoints come from survey CSV and JSON, where usage is free text and
    // the parse boundary asserts the type. 'Control' is the registration
    // control points the leakage rule exists to keep out; capitalised, it slips
    // past a filter that only tests the four leaking spellings.
    const r = checkpointAccuracy(
      [...FIVE, { id: 'ctrl', measured: 100.01, reference: 100, usage: 'Control' as CheckpointUsage }],
      { minSample: 3 },
    );
    expect(r.status).toBe('refused');
    if (r.status !== 'refused') return;
    expect(r.reason).toBe('unknown-usage');
    expect(r.offendingIds).toEqual(['ctrl']);
    expect(r.detail).toContain('Control');
  });

  it('refuses an unreadable usage before it can be classified as leaking', () => {
    // The set holds nothing else wrong, and the five independent checkpoints
    // would clear minSample, so a filtering implementation returns a number.
    for (const usage of ['', 'INDEPENDENT', 'independent ', 'check', 'Registration']) {
      const r = checkpointAccuracy(
        [...FIVE, { id: 'u', measured: 100, reference: 100, usage: usage as CheckpointUsage }],
        { minSample: 5 },
      );
      expect(r.status).toBe('refused');
      if (r.status !== 'refused') continue;
      expect(r.reason).toBe('unknown-usage');
    }
  });

  it('names every unrecognised usage in one refusal', () => {
    const r = checkpointAccuracy(
      [
        { id: 'p', measured: 100.1, reference: 100, usage: 'Control' as CheckpointUsage },
        cp('q', 0.1),
        { id: 'r', measured: 100.1, reference: 100, usage: 'gcp' as CheckpointUsage },
      ],
      { minSample: 1 },
    );
    expect(r.status).toBe('refused');
    if (r.status !== 'refused') return;
    expect(r.reason).toBe('unknown-usage');
    expect(r.offendingIds).toEqual(['p', 'r']);
  });

  it('accepts checkpoints explicitly marked independent', () => {
    const usage: CheckpointUsage = 'independent';
    const r = checkpointAccuracy([cp('i1', 0.1, { usage }), cp('i2', -0.1, { usage })], {
      minSample: 2,
    });
    expect(r.status).toBe('reported');
  });
});

describe('checkpointAccuracy sample-size and input refusals', () => {
  it('refuses a sample below the caller minimum as insufficient', () => {
    const r = checkpointAccuracy(FIVE.slice(0, 2), { minSample: 20 });
    expect(r.status).toBe('refused');
    if (r.status !== 'refused') return;
    expect(r.reason).toBe('insufficient');
    expect(r.detail).toContain('20 required');
  });

  it('refuses a nonsensical minimum', () => {
    const r = checkpointAccuracy(FIVE, { minSample: 0 });
    expect(r.status).toBe('refused');
    if (r.status !== 'refused') return;
    expect(r.reason).toBe('invalid-min-sample');
  });

  it('refuses a nonsensical interval multiplier', () => {
    const r = checkpointAccuracy(FIVE, { minSample: 1, ciZ: 0 });
    expect(r.status).toBe('refused');
    if (r.status !== 'refused') return;
    expect(r.reason).toBe('invalid-ci-z');
  });

  it('refuses a repeated checkpoint id', () => {
    const r = checkpointAccuracy([cp('dup', 0.1), cp('dup', 0.2)], { minSample: 1 });
    expect(r.status).toBe('refused');
    if (r.status !== 'refused') return;
    expect(r.reason).toBe('duplicate-id');
    expect(r.offendingIds).toEqual(['dup']);
  });

  it('names the checkpoints it dropped for non-finite values', () => {
    const r = checkpointAccuracy(
      [
        ...FIVE,
        { id: 'nan-measured', measured: Number.NaN, reference: 100, usage: 'independent' },
        { id: 'inf-reference', measured: 100, reference: Number.POSITIVE_INFINITY, usage: 'independent' },
      ],
      { minSample: 5 },
    );
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    // The statistics are over the five usable checkpoints only, and the report
    // says so rather than leaving n to imply the sample was the whole set.
    expect(r.pooled.n).toBe(5);
    expect(r.excludedNonFiniteIds).toEqual(['nan-measured', 'inf-reference']);
  });

  it('reports an empty exclusion list when every checkpoint was usable', () => {
    const r = checkpointAccuracy(FIVE, { minSample: 5 });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    expect(r.excludedNonFiniteIds).toEqual([]);
  });

  it('refuses when no checkpoint carries usable numbers', () => {
    const r = checkpointAccuracy(
      [{ id: 'n1', measured: Number.NaN, reference: 100, usage: 'independent' }],
      { minSample: 1 },
    );
    expect(r.status).toBe('refused');
    if (r.status !== 'refused') return;
    expect(r.reason).toBe('no-valid-residuals');
  });
});

describe('checkpointAccuracy reference uncertainty', () => {
  const withSigma = [
    cp('a', 0.1, { referenceSigma: 0.03 }),
    cp('b', -0.05, { referenceSigma: 0.03 }),
    cp('c', 0.2, { referenceSigma: 0.03 }),
    cp('d', 0, { referenceSigma: 0.03 }),
    cp('e', -0.25, { referenceSigma: 0.03 }),
  ];

  it('does not touch the reported error when no combination is supplied', () => {
    const r = checkpointAccuracy(withSigma, { minSample: 5 });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    expect(r.pooled.referenceRmse).toBeCloseTo(0.03, 12);
    // No default subtraction, and no relabelled RMSE.
    expect(r.pooled.combinedRmse).toBeNull();
    expect(r.pooled.uncertaintyCombinationId).toBeNull();
    expect(r.pooled.rmse).toBeCloseTo(Math.sqrt(0.115 / 5), 12);
  });

  it('applies exactly the combination the caller preregistered', () => {
    const quadratureSum: UncertaintyCombination = {
      id: 'test-quadrature-sum-v1',
      combine: (observed, reference) => Math.sqrt(observed * observed + reference * reference),
    };
    const r = checkpointAccuracy(withSigma, {
      minSample: 5,
      uncertaintyCombination: quadratureSum,
    });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    const observed = Math.sqrt(0.115 / 5);
    expect(r.pooled.combinedRmse).toBeCloseTo(
      Math.sqrt(observed * observed + 0.03 * 0.03),
      12,
    );
    expect(r.pooled.uncertaintyCombinationId).toBe('test-quadrature-sum-v1');
  });

  it('refuses a combination whose OUTPUT is not a usable uncertainty', () => {
    // `combine` is caller-supplied, so its return value is an input to the
    // record. Each of these was published verbatim beside
    // `uncertaintyCombinationId` — the id a reader would trust the number by.
    // A combined uncertainty cannot be non-finite, cannot be negative, and
    // cannot be SMALLER than the observed RMSE it combines, because adding a
    // reference term does not reduce the total.
    const observed = Math.sqrt(0.115 / 5);
    const bad: ReadonlyArray<readonly [string, number]> = [
      ['nan', Number.NaN],
      ['infinite', Number.POSITIVE_INFINITY],
      ['negative', -1],
      ['shrunken', observed / 2],
    ];
    for (const [label, value] of bad) {
      const r = checkpointAccuracy(withSigma, {
        minSample: 5,
        uncertaintyCombination: { id: `test-${label}-v1`, combine: () => value },
      });
      expect(r.status, `a ${label} combined uncertainty was accepted`).toBe('refused');
      if (r.status !== 'refused') continue;
      expect(r.reason).toBe('invalid-uncertainty-combination');
      expect(r.detail).toContain(`test-${label}-v1`);
    }
  });

  it('accepts a combination that returns the observed RMSE unchanged', () => {
    // The refusal above must not catch a zero reference term: a root-sum-square
    // with sigma 0 legitimately returns the observed value.
    const r = checkpointAccuracy(withSigma, {
      minSample: 5,
      uncertaintyCombination: { id: 'test-identity-v1', combine: (o) => o },
    });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    expect(r.pooled.combinedRmse).toBeCloseTo(Math.sqrt(0.115 / 5), 12);
  });

  it('refuses a per-stratum floor that is not a positive integer', () => {
    // Only the POOLED floor was validated. The per-stratum floor decides which
    // strata are reported at all, so a fractional or negative one silently
    // admitted one-point strata whose RMSE is simply its own residual.
    for (const bad of [0, -1, 2.5, Number.NaN]) {
      const r = checkpointAccuracy(withSigma, { minSample: 5, minStratumSample: bad });
      expect(r.status, `minStratumSample ${bad} was accepted`).toBe('refused');
      if (r.status !== 'refused') continue;
      expect(r.reason).toBe('invalid-min-sample');
      expect(r.detail).toContain('minStratumSample');
    }
  });

  it('refuses a negative reference sigma rather than squaring the sign away', () => {
    // referenceRmse is the quadratic mean of the sigmas, so -0.5 and 0.5 both
    // yield 0.5 and the sign error becomes a plausible number.
    const r = checkpointAccuracy(
      [cp('a', 0.1, { referenceSigma: -0.5 }), cp('b', -0.1, { referenceSigma: 0.03 })],
      { minSample: 2 },
    );
    expect(r.status).toBe('refused');
    if (r.status !== 'refused') return;
    expect(r.reason).toBe('invalid-reference-sigma');
    expect(r.offendingIds).toEqual(['a']);
  });

  it('refuses a non-finite reference sigma', () => {
    for (const referenceSigma of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = checkpointAccuracy(
        [cp('a', 0.1, { referenceSigma }), cp('b', -0.1, { referenceSigma: 0.03 })],
        { minSample: 2 },
      );
      expect(r.status).toBe('refused');
      if (r.status !== 'refused') continue;
      expect(r.reason).toBe('invalid-reference-sigma');
    }
  });

  it('accepts a zero reference sigma as a stated perfect reference', () => {
    // Zero says the survey claimed no uncertainty; null says it stated none.
    // Only the second leaves referenceRmse null.
    const r = checkpointAccuracy(
      [cp('a', 0.1, { referenceSigma: 0 }), cp('b', -0.1, { referenceSigma: 0 })],
      { minSample: 2 },
    );
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    expect(r.pooled.referenceRmse).toBe(0);
  });

  it('leaves the combined figure null when no reference sigma was stated', () => {
    const r = checkpointAccuracy(FIVE, {
      minSample: 5,
      uncertaintyCombination: { id: 'unused', combine: () => 0 },
    });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    expect(r.pooled.referenceRmse).toBeNull();
    expect(r.pooled.combinedRmse).toBeNull();
    expect(r.pooled.uncertaintyCombinationId).toBeNull();
  });
});

describe('checkpointAccuracy partial reference-uncertainty coverage', () => {
  const quadratureSum: UncertaintyCombination = {
    id: 'test-quadrature-sum-v1',
    combine: (observed, reference) => Math.sqrt(observed * observed + reference * reference),
  };

  it('refuses a combined RMSE when only some checkpoints state a sigma', () => {
    // Three of five carry a sigma; combining a referenceRmse over those three
    // against the observed RMSE over all five would mismatch populations.
    const mixed = [
      cp('a', 0.1, { referenceSigma: 0.03 }),
      cp('b', -0.05),
      cp('c', 0.2, { referenceSigma: 0.03 }),
      cp('d', 0),
      cp('e', -0.25, { referenceSigma: 0.03 }),
    ];
    const r = checkpointAccuracy(mixed, { minSample: 5, uncertaintyCombination: quadratureSum });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    expect(r.pooled.referenceUncertaintyState).toBe('partial');
    expect(r.pooled.referenceUncertaintyCount).toBe(3);
    expect(r.pooled.referenceUncertaintyCoverage).toBeCloseTo(0.6, 12);
    expect(r.pooled.referenceRmse).toBeNull();
    expect(r.pooled.combinedRmse).toBeNull();
    expect(r.pooled.uncertaintyCombinationId).toBeNull();
    // The plain fit RMSE over all five is untouched.
    expect(r.pooled.rmse).toBeCloseTo(Math.sqrt(0.115 / 5), 12);
  });

  it('still produces a combined RMSE at full coverage', () => {
    const full = FIVE.map((c) => ({ ...c, referenceSigma: 0.03 }));
    const r = checkpointAccuracy(full, { minSample: 5, uncertaintyCombination: quadratureSum });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    const observed = Math.sqrt(0.115 / 5);
    expect(r.pooled.referenceUncertaintyState).toBe('established');
    expect(r.pooled.referenceUncertaintyCount).toBe(5);
    expect(r.pooled.referenceUncertaintyCoverage).toBeCloseTo(1, 12);
    expect(r.pooled.referenceRmse).toBeCloseTo(0.03, 12);
    expect(r.pooled.combinedRmse).toBeCloseTo(Math.sqrt(observed * observed + 0.03 * 0.03), 12);
  });

  it('stays none-stated when no checkpoint states a sigma', () => {
    const r = checkpointAccuracy(FIVE, { minSample: 5, uncertaintyCombination: quadratureSum });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    expect(r.pooled.referenceUncertaintyState).toBe('none-stated');
    expect(r.pooled.referenceUncertaintyCount).toBe(0);
    expect(r.pooled.referenceUncertaintyCoverage).toBeCloseTo(0, 12);
    expect(r.pooled.referenceRmse).toBeNull();
    expect(r.pooled.combinedRmse).toBeNull();
  });
});

describe('checkpointAccuracy compensated summation', () => {
  // Residuals [1e16, 1, -1e16]: the true sum is 1, so the true bias is 1/3.
  // Naive accumulation loses the 1 entirely (1e16 + 1 rounds to 1e16, then
  // -1e16 cancels to 0), reporting bias 0. The Neumaier accumulator keeps it.
  it('keeps the bias where a naive running sum cancels to zero', () => {
    const r = checkpointAccuracy(
      [
        { id: 'big+', reference: 0, measured: 1e16, usage: 'independent' },
        { id: 'one', reference: 0, measured: 1, usage: 'independent' },
        { id: 'big-', reference: 0, measured: -1e16, usage: 'independent' },
      ],
      { minSample: 3 },
    );
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    // Reference: exact integer arithmetic (1e16 and 1 are exact doubles).
    expect(r.pooled.bias).toBeCloseTo(1 / 3, 12);
  });

  it('does not drift over a long alternating tail behind a large head', () => {
    // Head 1e8 followed by 2000 alternating ±0.1 pairs and one final +1:
    // the exact sum is 1e8 + 1. Each ±0.1 pair cancels exactly in real
    // arithmetic; naive floating addition against the 1e8 head leaks rounding
    // error every step, while the compensated bias stays at the true mean.
    const checkpoints = [{ id: 'head', reference: 0, measured: 1e8, usage: 'independent' as const }];
    for (let i = 0; i < 2000; i++) {
      checkpoints.push({ id: `p${i}`, reference: 0, measured: 0.1, usage: 'independent' as const });
      checkpoints.push({ id: `m${i}`, reference: 0, measured: -0.1, usage: 'independent' as const });
    }
    checkpoints.push({ id: 'tail', reference: 0, measured: 1, usage: 'independent' as const });
    const r = checkpointAccuracy(checkpoints, { minSample: 3 });
    expect(r.status).toBe('reported');
    if (r.status !== 'reported') return;
    const n = checkpoints.length;
    // Reference sum computed by pairing: (1e8 + 1) exactly.
    expect(r.pooled.bias! * n).toBeCloseTo(1e8 + 1, 6);
  });
});

describe('independence of a set of IDs', () => {
  it('names an unreadable usage, then a dependent usage, then a repeated ID, and nothing for distinct independent IDs', () => {
    const line = (id: string, usage: string) => ({ id, usage: usage as Checkpoint['usage'] });
    expect(independenceRefusal([line('a', 'independent'), line('b', 'independent')])).toBeNull();
    expect(independenceRefusal([line('a', 'independent'), line('a', 'independent'), line('a', 'independent')])).toMatchObject({ reason: 'duplicate-id', offendingIds: ['a'] });
    expect(independenceRefusal([line('a', 'independent'), line('a', 'control'), line('a', 'independent')])).toMatchObject({ reason: 'leakage', offendingIds: ['a'] });
    expect(independenceRefusal([line('a', 'Control'), line('a', 'control')])).toMatchObject({ reason: 'unknown-usage', offendingIds: ['a'] });
  });

  it('gives the same refusal checkpointAccuracy gives', () => {
    const rows = [cp('a', 1), cp('a', 2)];
    expect(checkpointAccuracy(rows, { minSample: 1 })).toEqual(independenceRefusal(rows));
  });
});
