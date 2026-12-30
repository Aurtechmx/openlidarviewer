/**
 * reproPack.test.ts — reproducibility + calibration evidence.
 *
 * Runs the REAL pure cores over deterministic synthetic fixtures with analytic
 * ground truth and (a) asserts calibration invariants so they are CI-guarded,
 * and (b) under `REPRO=1`, writes `benchmarks/out/metrics.{json,md}` — the
 * paper's Evaluation table. No external data, no network: every number is
 * reproducible from a fixed seed.
 *
 *   npm test                 → runs the assertions in the unit bucket
 *   npm run repro            → also writes the metrics artifacts + figures
 *
 * Metrics:
 *   M1  epoch-registration vertical bias on a synthetic pair with no shared CRS,
 *       matched by index: full-3D ICP absorbs a uniform vertical change into
 *       its z-shift; the horizontal-only fit (applied DOF yaw+xy) preserves
 *       it. Epochs that share a declared CRS run no fit (alignEpochs.ts).
 *   M2  planar alignment recovers a known horizontal misregistration.
 *   M3  stockpile ± band coverage: empirical coverage of the reported 1σ band
 *       against nominal on synthetic piles with a noisy top surface.
 *   M4  report digest is deterministic and detects a changed finding (unkeyed digest; consistency check, not authentication).
 *   M5  terrain complexity: VRM (Sappington et al. 2007) is slope-independent —
 *       a constant 45° plane scores ~0 while an alternating rough surface scores
 *       high — and TPI (Weiss 2001) localises relief (analytic crest value +
 *       ridge class), each with the derived confidence envelope.
 */
import { describe, test, expect, afterAll } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { alignEpochClouds } from '../src/terrain/change/alignEpochs';
import type { EpochCloud } from '../src/terrain/change/compareEpochs';
import { stockpileVolume, type StockpileInput } from '../src/render/measure/stockpileVolume';
import { presentStockpileAreaGrid } from '../src/render/measure/stockpilePresenter';
import { buildReportManifest, verifyReportManifest } from '../src/render/measure/reportManifest';
import { computeTPI, TPI_CLASS } from '../src/terrain/complexity/terrainPositionIndex';
import { computeVRM } from '../src/terrain/complexity/vectorRuggedness';
import { hornSlope, hornSlopeAspect } from '../src/terrain/ground/terrainDerivatives';

/** Deterministic LCG so every metric is reproducible from a fixed seed. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}
const gauss = (r: () => number): number => {
  // Box–Muller.
  const u = Math.max(1e-9, r());
  const v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

/**
 * M3's slab: an L x L top of height H over z=0, 22 x 22 points with Gaussian
 * noise (sigma 0.1 m) from seed 1000 + trial. True volume L^2 * H.
 */
const M3_SLAB = (() => {
  const L = 10, H = 2;
  return {
    L, H, sigmaEps: 0.1, ptsPerSide: 22, trials: 400, trueVolume: L * L * H,
    polygon: [[0, 0, 0], [L, 0, 0], [L, L, 0], [0, L, 0]] as [number, number, number][],
  };
})();
function m3SlabPoints(trial: number): Float32Array {
  const { L, H, sigmaEps, ptsPerSide } = M3_SLAB;
  const r = rng(1000 + trial);
  const pts: number[] = [];
  for (let i = 0; i < ptsPerSide; i++)
    for (let j = 0; j < ptsPerSide; j++) {
      const x = 0.5 + (i / (ptsPerSide - 1)) * (L - 1);
      const y = 0.5 + (j / (ptsPerSide - 1)) * (L - 1);
      pts.push(x, y, H + gauss(r) * sigmaEps);
    }
  return Float32Array.from(pts);
}

const round = (x: number, d = 4): number => Number(x.toFixed(d));
const mean = (a: number[]): number => a.reduce((s, x) => s + x, 0) / (a.length || 1);

/**
 * An irregular terrain-like cloud, as interleaved xyz. The relief varies along
 * both x and y strongly enough for the alignment's observability test: a
 * surface with gentle slopes (RMS about 10 %) is refused as unobservable.
 */
function terrain(n: number, seed: number): Float32Array {
  const r = rng(seed);
  const f = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const x = r() * 40;
    const y = r() * 25;
    f[i * 3] = x;
    f[i * 3 + 1] = y;
    f[i * 3 + 2] = 2 * Math.sin(x * 0.3) + 1.5 * Math.cos(y * 0.25) + r() * 0.03;
  }
  return f;
}

/** Apply a horizontal (yaw + shift) transform and a uniform vertical change. */
function makeAfter(before: Float32Array, dx: number, dy: number, yawDeg: number, dz: number): Float32Array {
  const c = Math.cos((yawDeg * Math.PI) / 180);
  const s = Math.sin((yawDeg * Math.PI) / 180);
  const f = new Float32Array(before.length);
  for (let i = 0; i < before.length / 3; i++) {
    const x = before[i * 3], y = before[i * 3 + 1], z = before[i * 3 + 2];
    f[i * 3] = c * x - s * y + dx;
    f[i * 3 + 1] = s * x + c * y + dy;
    f[i * 3 + 2] = z + dz;
  }
  return f;
}

const cloud = (positions: Float32Array): EpochCloud => ({ positions });

/** Mean vertical difference of aligned-after vs before over corresponding points. */
function detectedVerticalChange(before: Float32Array, alignedAfter: Float32Array): number {
  let sum = 0;
  const n = before.length / 3;
  for (let i = 0; i < n; i++) sum += alignedAfter[i * 3 + 2] - before[i * 3 + 2];
  return sum / n;
}

// ── The metrics object (also written under REPRO=1) ───────────────────────────
const metrics: Record<string, unknown> = {};

/** 95% Wilson score interval for `k` successes in `n` trials. */
function wilson95(k: number, n: number): [number, number] {
  const z = 1.959963984540054;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const h = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [(c - h) / d, (c + h) / d];
}

describe('reproducibility + calibration', () => {
  test('M1: full-3D registration absorbs vertical change; horizontal-only preserves it', () => {
    const before = terrain(300, 1);
    const dzSweep = [0.1, 0.3, 0.5, 1.0];
    const rows = dzSweep.map((dz) => {
      const after = makeAfter(before, 3, -2, 2, dz);
      const h = alignEpochClouds(cloud(before), cloud(after), { horizontalOnly: true });
      const f = alignEpochClouds(cloud(before), cloud(after), { horizontalOnly: false });
      // Both fits ran: neither result is the unaligned cloud.
      expect([h.alignment.applied, h.alignment.appliedDof]).toEqual([true, 'yaw+xy']);
      expect([f.alignment.applied, f.alignment.appliedDof]).toEqual([true, 'yaw+xyz']);
      const detH = detectedVerticalChange(before, h.after.positions);
      const detF = detectedVerticalChange(before, f.after.positions);
      return { dz, biasHorizontalM: round(Math.abs(detH - dz)), biasFull3dM: round(Math.abs(detF - dz)) };
    });
    metrics.M1_registration_vertical_bias = rows;
    const meanH = mean(rows.map((r) => r.biasHorizontalM));
    const meanF = mean(rows.map((r) => r.biasFull3dM));
    metrics.M1_mean_bias = { horizontalOnlyM: round(meanH), full3dM: round(meanF) };
    // Horizontal-only preserves the vertical signal; full-3D absorbs most of it.
    expect(meanH).toBeLessThan(0.05);
    expect(meanF).toBeGreaterThan(meanH * 3);
  });

  test('M2: planar alignment recovers a known horizontal misregistration', () => {
    const before = terrain(300, 7);
    const after = makeAfter(before, 4.0, -3.0, 0, 0);
    const r = alignEpochClouds(cloud(before), cloud(after), { horizontalOnly: true });
    // The applied transform maps after→before; its x/y shift should be ≈ (−4,+3).
    const errXY = Math.hypot(r.alignment.translation[0] + 4, r.alignment.translation[1] - 3);
    metrics.M2_alignment_recovery = {
      appliedShiftXYm: [round(r.alignment.translation[0]), round(r.alignment.translation[1])],
      residualM: round(r.alignment.solverResidualM),
      recoveryErrorM: round(errXY),
    };
    expect(r.alignment.applied).toBe(true);
    expect(errXY).toBeLessThan(0.3);
  });

  test('M3: the stockpile model band\'s empirical ±1σ coverage, stated against its 95% interval', () => {
    // A flat L×L slab of height H over an explicit base at z=0, with a noisy top
    // surface (sigma_eps). True volume = L^2 * H. A calibrated 1σ band would cover
    // that truth in about 68% of noise realisations; this measures how often the
    // band does, and says "calibrated" only when the 95% Wilson interval of the
    // measured coverage contains 68%. This slab is the scenario the band model
    // was diagnosed on, so its coverage is a target, not evidence; the held-out
    // checks are tests/benchmark/volumeBandCoverageHeldOut.test.ts and
    // tests/benchmark/volumeBandCurvatureHeldOut.test.ts.
    const { trials, trueVolume, polygon } = M3_SLAB;
    let within1 = 0;
    const relErrs: number[] = [];
    for (let t = 0; t < trials; t++) {
      const input: StockpileInput = {
        polygon,
        positions: m3SlabPoints(t),
        base: { mode: 'explicit', z: 0 },
      };
      const res = stockpileVolume(input);
      if (Math.abs(res.volume - trueVolume) <= res.sigma) within1 += 1;
      relErrs.push(Math.abs(res.volume - trueVolume) / trueVolume);
    }
    const coverage1sigma = within1 / trials;
    const wilson = wilson95(within1, trials);
    const calibrated = wilson[0] <= 0.68 && 0.68 <= wilson[1];
    metrics.M3_stockpile_band_coverage = {
      nominal1sigma: 0.68,
      empirical1sigma: round(coverage1sigma, 3),
      wilson95: [round(wilson[0], 3), round(wilson[1], 3)],
      calibrated,
      trials,
      meanRelErrorPct: round(mean(relErrs) * 100, 3),
      trueVolumeM3: trueVolume,
    };
    expect(wilson[0]).toBeLessThanOrEqual(coverage1sigma);
    expect(coverage1sigma).toBeLessThanOrEqual(wilson[1]);
    // The measured coverage is 283 of 400 at these seeds and its interval
    // contains 68% (olv.volume.stockpile-area-grid v6; v5 gave 278, v4 242).
    // Should an estimator change move it, this fails so the generated
    // statement and the register are revisited with it.
    expect(within1).toBe(283);
    expect(calibrated).toBe(true);
  });

  test('M3: the lasso presenter\'s surface term gives the same coverage as stockpileVolume', () => {
    // The lasso path integrates with presentStockpileAreaGrid over the base
    // stockpileVolume fits. Over the same explicit base at z=0 (M3 does not
    // exercise the fitted base or its uncertainty), both give the same volume
    // and band on every trial, so M3's coverage is also the presenter's.
    const { trials, trueVolume, polygon } = M3_SLAB;
    let within1 = 0;
    for (let t = 0; t < trials; t++) {
      const positions = m3SlabPoints(t);
      const res = stockpileVolume({ polygon, positions, base: { mode: 'explicit', z: 0 } });
      const view = presentStockpileAreaGrid(polygon, positions, { z: 0, uncertainty: 0 }, { sourceComplete: true, sampled: false, streaming: false });
      expect(view.volumeM3).toBeCloseTo(res.volume, 6);
      expect(view.surfaceTermM3).toBeCloseTo(res.sigma, 6);
      if (Math.abs(view.volumeM3 - trueVolume) <= view.surfaceTermM3) within1 += 1;
    }
    expect(within1).toBe(283);
  });

  test('M4: the report digest is deterministic and detects a changed finding (unkeyed digest; consistency check, not authentication)', () => {
    const input = {
      dataset: { id: 'repro-site' },
      generatedAt: '2026-06-30T00:00:00Z',
      classificationEpoch: 0,
      software: '0.5.3',
      findings: [{ label: 'Stockpile volume', value: 1254, unit: 'm³', sigma: 41, confidence: 'medium' }],
    };
    const a = buildReportManifest(input);
    const b = buildReportManifest(input);
    const changed = { ...a, findings: [{ ...a.findings[0], value: 9999 }] };
    metrics.M4_digest = {
      deterministic: a.digest === b.digest,
      algorithm: a.digestAlgorithm,
      intactVerifies: verifyReportManifest(a),
      changedFindingDetected: !verifyReportManifest(changed),
    };
    expect(a.digest).toBe(b.digest);
    expect(verifyReportManifest(a)).toBe(true);
    expect(verifyReportManifest(changed)).toBe(false);
  });

  test('M5: VRM is slope-independent; TPI localises relief (analytic fixtures)', () => {
    const makeGrid = (cols: number, rows: number, f: (r: number, c: number) => number) => {
      const z = new Float32Array(cols * rows);
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) z[r * cols + c] = f(r, c);
      return z;
    };

    // (a) constant 45° plane, 20×20 — steep but perfectly smooth.
    const cols = 20;
    const rows = 20;
    const plane = makeGrid(cols, rows, (_r, c) => c);
    const dPlane = hornSlopeAspect(plane, cols, rows, 1);
    const vrmPlane = computeVRM(dPlane.slope, dPlane.aspect, cols, rows, { windowCells: 3 });

    // (b) alternating rough surface (triangle wave, period 4, ±1 m), 16×9 —
    // the same 45° faces, but decoherent normals.
    const wave = [0, 1, 0, -1];
    const rough = makeGrid(16, 9, (_r, c) => wave[c % 4]);
    const dRough = hornSlopeAspect(rough, 16, 9, 1);
    const vrmRough = computeVRM(dRough.slope, dRough.aspect, 16, 9, { windowCells: 3 });

    // (c) single ridge, 9×9 (z=10 on row 4), radius-1 TPI: crest TPI = +5
    // exactly (hand-computed), standardised > +1 SD → class ridge.
    const ridge = makeGrid(9, 9, (r) => (r === 4 ? 10 : 0));
    const tpiRidge = computeTPI(ridge, 9, 9, { radiusCells: 1, slope: hornSlope(ridge, 9, 9, 1) });
    const crest = tpiRidge.tpi[4 * 9 + 4];
    const crestClass = tpiRidge.classes![4 * 9 + 4];

    const slopeDeg = (Math.atan(dPlane.slope[10 * cols + 10]) * 180) / Math.PI;
    metrics.M5_terrain_complexity = {
      planeSlopeDeg: round(slopeDeg, 2),
      planeVrmMedian: round(vrmPlane.summary.median, 6),
      planeVrmIqr: round(vrmPlane.summary.iqr, 6),
      roughVrmMedian: round(vrmRough.summary.median, 6),
      roughVrmIqr: round(vrmRough.summary.iqr, 6),
      ridgeCrestTpi: round(crest, 4),
      ridgeCrestStdTpi: round(tpiRidge.stdTpi[4 * 9 + 4], 4),
      ridgeCrestClassIsRidge: crestClass === TPI_CLASS.ridge,
      envelopeConfidence: {
        planeVrm: vrmPlane.confidence,
        ridgeTpi: tpiRidge.confidence,
      },
    };
    // Slope-independence: 45° of steepness contributes ~0 ruggedness…
    expect(slopeDeg).toBeCloseTo(45, 6);
    expect(vrmPlane.summary.median).toBeLessThan(1e-12);
    // …while the rough surface is decisively above it, with dispersion reported.
    expect(vrmRough.summary.median).toBeGreaterThan(0.05);
    // TPI: analytic crest value and class.
    expect(crest).toBeCloseTo(5, 6);
    expect(crestClass).toBe(TPI_CLASS.ridge);
    // The envelope confidence is derived (data support < 100%), never a constant.
    expect(vrmPlane.confidence).toBeGreaterThan(0);
    expect(vrmPlane.confidence).toBeLessThan(100);
  });
});

afterAll(() => {
  if (!process.env.REPRO) return;
  const outDir = resolve(process.cwd(), 'benchmarks/out');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, 'metrics.json'), JSON.stringify(metrics, null, 2) + '\n');

  const m1 = metrics.M1_mean_bias as { horizontalOnlyM: number; full3dM: number };
  const m2 = metrics.M2_alignment_recovery as { residualM: number; recoveryErrorM: number };
  const m3 = metrics.M3_stockpile_band_coverage as { empirical1sigma: number; wilson95: [number, number]; calibrated: boolean; meanRelErrorPct: number; trials: number };
  const m4 = metrics.M4_digest as { deterministic: boolean; algorithm: string; changedFindingDetected: boolean };
  const m5 = metrics.M5_terrain_complexity as {
    planeSlopeDeg: number;
    planeVrmMedian: number;
    planeVrmIqr: number;
    roughVrmMedian: number;
    roughVrmIqr: number;
    ridgeCrestTpi: number;
    ridgeCrestClassIsRidge: boolean;
  };
  const md = `# OpenLiDARViewer — reproducible evaluation

Generated by \`npm run repro\` from deterministic synthetic fixtures with analytic
ground truth. No external data. Regenerate with a single command.

| # | Metric | Result |
|---|--------|--------|
| M1 | Mean detected-vertical-change error, horizontal-only registration | ${m1.horizontalOnlyM} m |
| M1 | Mean detected-vertical-change error, registration of yaw and XYZ shift | ${m1.full3dM} m |
| M2 | Planar alignment horizontal-recovery error (known 5 m shift) | ${m2.recoveryErrorM} m (residual ${m2.residualM} m) |
| M3 | Stockpile model band ±1σ empirical coverage (nominal 0.68, ${m3.trials} trials; 95% Wilson interval) | ${m3.empirical1sigma} (${m3.wilson95[0]}–${m3.wilson95[1]}) |
| M3 | Stockpile mean relative volume error | ${m3.meanRelErrorPct} % |
| M4 | Report digest deterministic / detects a changed finding (${m4.algorithm}, unkeyed; consistency check, not authentication) | ${m4.deterministic && m4.changedFindingDetected ? 'yes / yes' : 'FAIL'} |
| M5 | VRM median (interquartile range) on a constant ${m5.planeSlopeDeg}° plane (slope-independence) | ${m5.planeVrmMedian} (${m5.planeVrmIqr}) |
| M5 | VRM median (interquartile range) on the alternating rough surface (same 45° faces) | ${m5.roughVrmMedian} (${m5.roughVrmIqr}) |
| M5 | TPI at a synthetic ridge crest (analytic truth +5) / classified ridge | ${m5.ridgeCrestTpi} / ${m5.ridgeCrestClassIsRidge ? 'yes' : 'FAIL'} |

M1 evidences the change-detection design choice on a synthetic pair with no
shared CRS: a registration of yaw and XYZ shift absorbs a true uniform vertical change
into its z-shift (large detected-change error), while the horizontal-only
constraint preserves it (near-zero error). Epochs that share a declared CRS are
compared as supplied and run no fit. M3
${m3.calibrated
    ? 'measures a band coverage whose 95% interval contains the nominal 68% on this synthetic slab; that is not a calibration of the band on real surveys.'
    : `measures the model band covering the true volume in ${Math.round(m3.empirical1sigma * 100)}% of trials, whose 95% interval (${Math.round(m3.wilson95[0] * 100)}–${Math.round(m3.wilson95[1] * 100)}%) excludes the nominal 68%: the band is an uncalibrated surface-spread diagnostic, not a confidence interval.`} M5
evidences the terrain-complexity design choice: VRM (Sappington et al. 2007)
separates ruggedness from steepness — a constant 45° plane scores ~0 while a
rough surface with the same face slope scores high — and TPI (Weiss 2001)
reproduces the analytic crest value with the correct slope-position class.
`;
  writeFileSync(resolve(outDir, 'metrics.md'), md);
});
