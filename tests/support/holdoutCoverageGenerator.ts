/**
 * Synthetic scenes for the measured-cell reliability interval coverage study
 * (docs/validation/holdout-interval-coverage-protocol.json). Correlated
 * terrain relief plus noise whose amplitude varies over a correlated field,
 * built from random Fourier features. The 'exponential' family is the
 * protocol's held-out generator; 'gaussian' is its development generator.
 */
import type { TerrainPoint } from '../../src/terrain/TerrainContracts';
import { holdoutValidateDtm } from '../../src/terrain/validate/holdoutRmse';

export type FieldFamily = 'exponential' | 'gaussian';

export interface CoverageScenario {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly density: number;
  readonly cellSizeM: number;
  readonly slope: number;
  readonly terrainSd: number;
  readonly terrainRange: number;
  readonly noiseSd: number;
  readonly noiseLogAmp: number;
  readonly noiseRange: number;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalPair(rng: () => number): [number, number] {
  let u = rng();
  while (u <= 0) u = rng();
  const v = rng();
  const r = Math.sqrt(-2 * Math.log(u));
  return [r * Math.cos(2 * Math.PI * v), r * Math.sin(2 * Math.PI * v)];
}

const FEATURES = 256;

interface Field { readonly wx: Float64Array; readonly wy: Float64Array; readonly phi: Float64Array }

function drawField(rng: () => number, range: number, family: FieldFamily): Field {
  const wx = new Float64Array(FEATURES);
  const wy = new Float64Array(FEATURES);
  const phi = new Float64Array(FEATURES);
  for (let m = 0; m < FEATURES; m++) {
    const [zx, zy] = normalPair(rng);
    if (family === 'exponential') {
      const [u] = normalPair(rng);
      const s = 1 / (range * Math.max(Math.abs(u), 1e-12));
      wx[m] = zx * s;
      wy[m] = zy * s;
    } else {
      const s = Math.SQRT2 / range;
      wx[m] = zx * s;
      wy[m] = zy * s;
    }
    phi[m] = 2 * Math.PI * rng();
  }
  return { wx, wy, phi };
}

function evalField(f: Field, x: number, y: number): number {
  let s = 0;
  for (let m = 0; m < FEATURES; m++) s += Math.cos(f.wx[m] * x + f.wy[m] * y + f.phi[m]);
  return s * Math.sqrt(2 / FEATURES);
}

export function generateScene(sc: CoverageScenario, seed: number, family: FieldFamily): TerrainPoint[] {
  const rng = mulberry32(seed);
  const n = Math.round(sc.density * sc.width * sc.height);
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = rng() * sc.width;
    ys[i] = rng() * sc.height;
  }
  const terrain = drawField(rng, sc.terrainRange, family);
  const noiseAmp = drawField(rng, sc.noiseRange, family);
  const pts: TerrainPoint[] = new Array(n);
  let pair: [number, number] = [0, 0];
  for (let i = 0; i < n; i++) {
    if (i % 2 === 0) pair = normalPair(rng);
    const eps = pair[i % 2];
    const x = xs[i];
    const y = ys[i];
    const amp = sc.noiseLogAmp === 0 ? 1 : Math.exp(sc.noiseLogAmp * evalField(noiseAmp, x, y));
    const z =
      sc.slope * x + 2 * Math.sin((2 * Math.PI * y) / 150) +
      sc.terrainSd * evalField(terrain, x, y) +
      sc.noiseSd * amp * eps;
    pts[i] = { x, y, z };
  }
  return pts;
}

export interface TrialResiduals {
  readonly seed: number;
  readonly tau: number;
  /** Measured-cell residuals: abs error, h1, h2. */
  readonly absError: Float64Array;
  readonly h1: Float64Array;
  readonly h2: Float64Array;
}

export function runTrial(sc: CoverageScenario, seed: number, family: FieldFamily): TrialResiduals {
  const pts = generateScene(sc, seed, family);
  const mask = new Uint8Array(pts.length).fill(1);
  const rep = holdoutValidateDtm(pts, mask, {
    cellSizeM: sc.cellSizeM,
    seed,
    holdoutFraction: 0.2,
    aggregation: 'median',
    despike: true,
    collectSamples: true,
  });
  const ms = (rep.samples ?? []).filter((s) => s.zone === 'measured');
  const absError = new Float64Array(ms.length);
  const h1 = new Float64Array(ms.length);
  const h2 = new Float64Array(ms.length);
  ms.forEach((s, i) => {
    absError[i] = s.absError;
    h1[i] = s.h1 ?? Number.NaN;
    h2[i] = s.h2 ?? Number.NaN;
  });
  return { seed, tau: rep.rmse, absError, h1, h2 };
}

/** Leave-one-out pooled truth for each trial of one scenario. */
export function leaveOneOutTruth(trials: readonly TrialResiduals[]): number[] {
  const all: number[] = [];
  for (const t of trials) for (const e of t.absError) all.push(e);
  all.sort((a, b) => a - b);
  const countLe = (sorted: ArrayLike<number>, v: number): number => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] <= v) lo = mid + 1; else hi = mid;
    }
    return lo;
  };
  const sortedPer = trials.map((t) => Float64Array.from(t.absError).sort());
  const total = all.length;
  return trials.map((t, i) => {
    const own = sortedPer[i];
    const k = countLe(all, t.tau) - countLe(own, t.tau);
    return k / (total - own.length);
  });
}
