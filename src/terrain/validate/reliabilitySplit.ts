/**
 * reliabilitySplit.ts
 *
 * Keeps two different quantities from being reported as if they were the same
 * thing. A DTM cell is either:
 *
 *   - MEASURED — it contains real ground returns. Here we can state an
 *     *empirical reliability*: of the held-out points that landed on measured
 *     cells, what fraction came within a tolerance τ? That is a testable
 *     probability, and it gets a diagnostic interval.
 *
 *   - INTERPOLATED — it was filled across a gap. There is no held-out truth in
 *     a void, so any "confidence" there is *model-based support*, not a
 *     measured probability. Reporting it with the same kind of number invites
 *     over-trust. We report its coverage and label it, and we do NOT attach an
 *     empirical reliability to it.
 *
 * The measured-cell interval is the Wilson score interval, which behaves at
 * small counts where the normal approximation (p ± 1.96·√(p(1−p)/n)) gives
 * bounds outside [0,1] or a zero-width interval at p = 0 or 1. Held-out
 * residuals are spatially correlated, so the count that enters the interval
 * is an effective sample size: the binomial variance divided by the variance
 * of the within-tolerance share estimated from the residuals' own spatial
 * covariance ({@link spatialEffectiveSampleSize}). Coverage is measured in
 * docs/validation/holdout-interval-coverage-protocol.json: the interval held
 * the true share in 350 of 600 held-out synthetic trials, so it is a
 * diagnostic, not a calibrated 95% interval.
 *
 * Pure data, deterministic. No DOM, no I/O.
 */

/** z for a two-sided 95% interval. */
const Z_95 = 1.959963984540054;

export interface EmpiricalReliability {
  /** Held-out points scored on measured cells. */
  readonly n: number;
  /** Points within tolerance τ. */
  readonly within: number;
  /** Empirical reliability, `within / n`. NaN when `n` is 0. */
  readonly reliability: number;
  /** Tolerance the reliability is stated against, in the residual unit. */
  readonly tolerance: number;
  /** Wilson lower bound, clamped to [0,1]. NaN when `n` is 0. */
  readonly ciLow: number;
  /** Wilson upper bound, clamped to [0,1]. NaN when `n` is 0. */
  readonly ciHigh: number;
  /** The interval's confidence level (0.95). */
  readonly ciLevel: number;
  /**
   * Sample size the interval was computed with: the spatial effective sample
   * size when positions were supplied, else `n`. NaN when `n` is 0.
   */
  readonly effectiveN: number;
  /** True when the interval accounts for spatial correlation between residuals. */
  readonly spatiallyAdjusted: boolean;
}

export interface InterpolatedSupport {
  /** Held-out points that landed on interpolated cells. */
  readonly n: number;
  /**
   * Coverage-based support only: the share of the interpolated held-out points
   * within tolerance, offered as a rough indicator, NOT a calibrated
   * probability. Consumers must not present this as a reliability.
   */
  readonly withinFraction: number;
  /** Always false — an interpolated figure is never a calibrated reliability. */
  readonly calibrated: false;
  /** Fixed caption so the distinction is carried into every surface. */
  readonly note: string;
}

export interface ReliabilitySplit {
  readonly measured: EmpiricalReliability;
  readonly interpolated: InterpolatedSupport;
}

/** One held-out residual, tagged by the zone of the cell it landed in. */
export interface ZonedSample {
  readonly absError: number;
  readonly zone: 'measured' | 'interpolated';
  /** Horizontal position of the held-out point, any consistent planar unit. */
  readonly h1?: number;
  readonly h2?: number;
}

/** Horizontal positions matching a residual array index for index. */
export interface SamplePositions {
  readonly h1: ArrayLike<number>;
  readonly h2: ArrayLike<number>;
}

/**
 * Wilson score interval for a binomial proportion `k/n` at 95%. Returns bounds
 * inside [0,1] even at k = 0 or k = n, where the normal approximation fails.
 * `n` may be fractional (an effective sample size, with `k = p·n`).
 */
export function wilsonInterval(k: number, n: number): { low: number; high: number } {
  if (n <= 0) return { low: Number.NaN, high: Number.NaN };
  const z = Z_95;
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return {
    low: Math.max(0, centre - half),
    high: Math.min(1, centre + half),
  };
}

/** Grid side cap for the covariance estimate, in cells per axis. */
const COVARIANCE_GRID_MAX = 128;
/** Largest covariance lag considered, as a share of the shorter grid side. */
const COVARIANCE_MAX_LAG_SHARE = 0.25;

export interface SpatialEffectiveSize {
  /** Effective sample size, in (0, n]. */
  readonly effectiveN: number;
  /** Estimated variance of the within-tolerance share. */
  readonly variance: number;
  /** Lag (planar unit) up to which covariance was summed. */
  readonly windowLag: number;
}

/**
 * Effective sample size of the share of `indicators` equal to 1, given the
 * positions of the samples. The variance of the share is the sum of the
 * indicator covariances over sample pairs divided by n². Pairs are binned on
 * a grid (cell side the mean sample spacing, at most COVARIANCE_GRID_MAX cells
 * per axis) and grouped into distance classes one cell wide. Covariance is
 * summed over the classes up to, not including, the first class whose
 * covariance sum is not positive (the 2-D analogue of the initial positive
 * sequence rule), and at most to a quarter of the shorter grid side. Centring
 * on the sample's own share biases each pair's product low by about the
 * variance of the share; dividing by (1 − f), with f the share of pairs inside
 * the window, removes that bias. The effective size is the binomial variance
 * divided by this variance, capped at n.
 *
 * Returns null when there are fewer than two finite samples or the share is
 * 0 or 1 (no variance to estimate).
 */
export function spatialEffectiveSampleSize(
  indicators: ArrayLike<number>,
  pos: SamplePositions,
): SpatialEffectiveSize | null {
  const n = indicators.length;
  if (n < 2 || pos.h1.length !== n || pos.h2.length !== n) return null;
  let k = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pos.h1[i];
    const y = pos.h2[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    k += indicators[i];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const p = k / n;
  const v0 = p * (1 - p);
  if (!(v0 > 0)) return null;
  const w = x1 - x0;
  const h = y1 - y0;
  const spacing = Math.sqrt((w * h) / n);
  const cell = Math.max(spacing, Math.max(w, h) / COVARIANCE_GRID_MAX);
  if (!(cell > 0)) return null;
  const cols = Math.floor(w / cell) + 1;
  const rows = Math.floor(h / cell) + 1;
  const sum = new Float64Array(cols * rows);
  const cnt = new Float64Array(cols * rows);
  for (let i = 0; i < n; i++) {
    const c = Math.min(cols - 1, Math.floor((pos.h1[i] - x0) / cell));
    const r = Math.min(rows - 1, Math.floor((pos.h2[i] - y0) / cell));
    sum[r * cols + c] += indicators[i] - p;
    cnt[r * cols + c] += 1;
  }
  const maxLag = Math.floor(Math.min(cols, rows) * COVARIANCE_MAX_LAG_SHARE);
  const classes = maxLag + 1;
  const cross = new Float64Array(classes);
  const pairs = new Float64Array(classes);
  for (let dy = -maxLag; dy <= maxLag; dy++) {
    for (let dx = -maxLag; dx <= maxLag; dx++) {
      const b = Math.round(Math.hypot(dx, dy));
      if (b > maxLag) continue;
      let s = 0;
      let q = 0;
      const r0 = Math.max(0, -dy);
      const r1 = Math.min(rows, rows - dy);
      const c0 = Math.max(0, -dx);
      const c1 = Math.min(cols, cols - dx);
      for (let r = r0; r < r1; r++) {
        const o = r * cols;
        const o2 = (r + dy) * cols + dx;
        for (let c = c0; c < c1; c++) {
          s += sum[o + c] * sum[o2 + c];
          q += cnt[o + c] * cnt[o2 + c];
        }
      }
      cross[b] += s;
      pairs[b] += q;
    }
  }
  // Class 0 holds every same-cell pair, each sample with itself included.
  let window = 1;
  while (window < classes && cross[window] > 0) window++;
  let s = 0;
  let q = 0;
  for (let b = 0; b < window; b++) {
    s += cross[b];
    q += pairs[b];
  }
  const f = q / (n * n);
  const binomial = v0 / n;
  const variance = Math.max(binomial, f < 1 ? s / (n * n) / (1 - f) : binomial);
  return { effectiveN: v0 / variance, variance, windowLag: window * cell };
}

/**
 * Empirical reliability of a set of absolute residuals at tolerance `tol`: the
 * fraction within τ, with a Wilson 95% interval. This is the measured-cell
 * figure; feed it only residuals from measured cells. With `positions`, the
 * interval uses the spatial effective sample size; without them it treats the
 * residuals as independent and says so (`spatiallyAdjusted: false`).
 */
export function empiricalReliability(
  absErrors: readonly number[],
  tol: number,
  positions?: SamplePositions,
): EmpiricalReliability {
  const keep: number[] = [];
  for (let i = 0; i < absErrors.length; i++) if (Number.isFinite(absErrors[i])) keep.push(i);
  const n = keep.length;
  const ind = new Float64Array(n);
  let within = 0;
  keep.forEach((src, j) => {
    if (absErrors[src] <= tol) {
      ind[j] = 1;
      within++;
    }
  });
  if (n === 0) {
    return {
      n: 0, within: 0, reliability: Number.NaN, tolerance: tol,
      ciLow: Number.NaN, ciHigh: Number.NaN, ciLevel: 0.95,
      effectiveN: Number.NaN, spatiallyAdjusted: false,
    };
  }
  const p = within / n;
  let effectiveN = n;
  let spatiallyAdjusted = false;
  if (positions && positions.h1.length === absErrors.length && positions.h2.length === absErrors.length) {
    const ess = spatialEffectiveSampleSize(ind, {
      h1: keep.map((i) => positions.h1[i]),
      h2: keep.map((i) => positions.h2[i]),
    });
    if (ess) {
      effectiveN = ess.effectiveN;
      spatiallyAdjusted = true;
    }
  }
  const { low, high } = wilsonInterval(p * effectiveN, effectiveN);
  return {
    n, within, reliability: p, tolerance: tol,
    ciLow: low, ciHigh: high, ciLevel: 0.95,
    effectiveN, spatiallyAdjusted,
  };
}

/**
 * Split held-out samples by zone and report each honestly: measured cells get
 * an empirical reliability with a CI; interpolated cells get labelled
 * model-based support with no reliability claim.
 */
export function splitReliability(
  samples: readonly ZonedSample[],
  tol: number,
): ReliabilitySplit {
  const measuredErrors: number[] = [];
  const mh1: number[] = [];
  const mh2: number[] = [];
  let positioned = true;
  const interpErrors: number[] = [];
  for (const s of samples) {
    if (!Number.isFinite(s.absError)) continue;
    if (s.zone === 'measured') {
      measuredErrors.push(s.absError);
      const x = s.h1 ?? Number.NaN;
      const y = s.h2 ?? Number.NaN;
      if (!Number.isFinite(x) || !Number.isFinite(y)) positioned = false;
      mh1.push(x);
      mh2.push(y);
    } else {
      interpErrors.push(s.absError);
    }
  }
  let interpWithin = 0;
  for (const e of interpErrors) if (e <= tol) interpWithin++;
  return {
    measured: empiricalReliability(measuredErrors, tol, positioned ? { h1: mh1, h2: mh2 } : undefined),
    interpolated: {
      n: interpErrors.length,
      withinFraction: interpErrors.length > 0 ? interpWithin / interpErrors.length : Number.NaN,
      calibrated: false,
      note: 'Model-based support over interpolated cells: not a calibrated reliability.',
    },
  };
}
