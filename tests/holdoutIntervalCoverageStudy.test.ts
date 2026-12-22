/**
 * Coverage study for the measured-cell reliability interval, run on request:
 *
 *   OLV_HOLDOUT_COVERAGE=dev npx vitest run tests/holdoutIntervalCoverageStudy.test.ts
 *   OLV_HOLDOUT_COVERAGE=heldout npx vitest run tests/holdoutIntervalCoverageStudy.test.ts
 *
 * Protocol: docs/validation/holdout-interval-coverage-protocol.json. Each mode
 * writes one result file (see `write`). Skipped in the normal unit run.
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  leaveOneOutTruth, runTrial, type CoverageScenario, type FieldFamily, type TrialResiduals,
} from './support/holdoutCoverageGenerator';
import { empiricalReliability, wilsonInterval } from '../src/terrain/validate/reliabilitySplit';

const MODE = process.env.OLV_HOLDOUT_COVERAGE;
const ROOT = new URL('../', import.meta.url);

/** Development scenarios (Gaussian-covariance family, seeds 100000+). */
const DEV_SCENARIOS: readonly CoverageScenario[] = [
  { key: 'D1', width: 160, height: 160, density: 2, cellSizeM: 1, slope: 0.1, terrainSd: 0.2, terrainRange: 5, noiseSd: 0.05, noiseLogAmp: 0.5, noiseRange: 7 },
  { key: 'D2', width: 200, height: 200, density: 1, cellSizeM: 2, slope: 0.05, terrainSd: 0.4, terrainRange: 12, noiseSd: 0.07, noiseLogAmp: 0.35, noiseRange: 15 },
  { key: 'D3', width: 150, height: 200, density: 4, cellSizeM: 1, slope: 0.12, terrainSd: 0.08, terrainRange: 3, noiseSd: 0.04, noiseLogAmp: 0.55, noiseRange: 4 },
  { key: 'D4', width: 180, height: 180, density: 2, cellSizeM: 1, slope: 0.07, terrainSd: 0.3, terrainRange: 6, noiseSd: 0.04, noiseLogAmp: 0, noiseRange: 6 },
  { key: 'D5', width: 200, height: 200, density: 2.5, cellSizeM: 1, slope: 0.03, terrainSd: 0.03, terrainRange: 8, noiseSd: 0.12, noiseLogAmp: 0.4, noiseRange: 10 },
];
const DEV_TRIALS = 100;

interface Protocol {
  readonly trialCount: number;
  readonly heldOutGenerator: { readonly scenarios: CoverageScenario[]; readonly trialsPerScenario: number };
}

function binomialAcceptance(n: number, p: number): { a: number; b: number } {
  const lg = (k: number): number => { let s = 0; for (let i = 2; i <= k; i++) s += Math.log(i); return s; };
  const pmf = (k: number): number => Math.exp(lg(n) - lg(k) - lg(n - k) + k * Math.log(p) + (n - k) * Math.log(1 - p));
  let c = 0;
  let a = 0;
  for (let k = 0; k <= n; k++) { if (c + pmf(k) > 0.025) { a = k; break; } c += pmf(k); }
  c = 0;
  let b = n;
  for (let k = n; k >= 0; k--) { if (c + pmf(k) > 0.025) { b = k; break; } c += pmf(k); }
  return { a, b };
}

function evaluate(
  scenarios: readonly CoverageScenario[], trialsPer: number, seedBase: number, family: FieldFamily,
) {
  const perScenario: Record<string, unknown>[] = [];
  const trialsOut: Record<string, unknown>[] = [];
  let nInterval = 0;
  let covered = 0;
  let coveredWilson = 0;
  let refusals = 0;
  const widths: number[] = [];
  for (let s = 0; s < scenarios.length; s++) {
    const sc = scenarios[s];
    const trials: TrialResiduals[] = [];
    for (let t = 0; t < trialsPer; t++) trials.push(runTrial(sc, seedBase + 1000 * s + t, family));
    const truth = leaveOneOutTruth(trials);
    let scCov = 0;
    let scN = 0;
    let scWil = 0;
    trials.forEach((tr, i) => {
      const errs = Array.from(tr.absError);
      const k = errs.filter((e) => e <= tr.tau).length;
      const w = wilsonInterval(k, errs.length);
      const wCov = truth[i] >= w.low && truth[i] <= w.high;
      if (wCov) { coveredWilson++; scWil++; }
      const rel = empiricalReliability(errs, tr.tau, { h1: Array.from(tr.h1), h2: Array.from(tr.h2) });
      const has = Number.isFinite(rel.ciLow) && Number.isFinite(rel.ciHigh);
      const cov = has && truth[i] >= rel.ciLow && truth[i] <= rel.ciHigh;
      if (has) { nInterval++; scN++; widths.push(rel.ciHigh - rel.ciLow); } else refusals++;
      if (cov) { covered++; scCov++; }
      trialsOut.push({
        scenario: sc.key, seed: tr.seed, n: errs.length, tau: tr.tau, reliability: k / errs.length,
        truth: truth[i], ciLow: has ? rel.ciLow : null, ciHigh: has ? rel.ciHigh : null,
        effectiveN: rel.effectiveN ?? null, covered: cov, wilsonLow: w.low, wilsonHigh: w.high, wilsonCovered: wCov,
      });
    });
    perScenario.push({
      key: sc.key, trials: trialsPer, intervals: scN, covered: scCov,
      coverage: scN > 0 ? scCov / scN : null, wilsonCoverage: scWil / trialsPer,
    });
  }
  widths.sort((x, y) => x - y);
  return {
    trials: scenarios.length * trialsPer, intervals: nInterval, refusals, covered,
    coverage: nInterval > 0 ? covered / nInterval : null,
    wilsonCovered: coveredWilson, wilsonCoverage: coveredWilson / (scenarios.length * trialsPer),
    medianWidth: widths.length ? widths[Math.floor(widths.length / 2)] : null,
    perScenario, trialRecords: trialsOut,
  };
}

/**
 * The unit run checks that tests leave the tree unchanged, so the result file
 * goes to OLV_HOLDOUT_COVERAGE_OUT when set and is copied into
 * docs/validation/evidence/ afterwards.
 */
function write(name: string, body: unknown): void {
  const out = process.env.OLV_HOLDOUT_COVERAGE_OUT;
  const dir = out ? new URL(`file://${out.endsWith('/') ? out : `${out}/`}`) : new URL('docs/validation/evidence/', ROOT);
  mkdirSync(dir, { recursive: true });
  writeFileSync(new URL(name, dir), `${JSON.stringify(body, null, 1)}\n`);
}

describe.skipIf(MODE !== 'dev')('reliability interval coverage, development scenarios', () => {
  it('measures coverage', () => {
    const r = evaluate(DEV_SCENARIOS, DEV_TRIALS, 100000, 'gaussian');
    write('holdout-interval-coverage-dev.json', {
      protocol: 'docs/validation/holdout-interval-coverage-protocol.json',
      set: 'development', family: 'gaussian', scenarios: DEV_SCENARIOS, ...r,
    });
    expect(r.trialRecords).toHaveLength(r.trials);
  }, 3_600_000);
});

describe.skipIf(MODE !== 'heldout')('reliability interval coverage, held-out scenarios', () => {
  it('runs the frozen held-out set once', () => {
    const protocol = JSON.parse(
      readFileSync(new URL('docs/validation/holdout-interval-coverage-protocol.json', ROOT), 'utf8'),
    ) as Protocol;
    const g = protocol.heldOutGenerator;
    const r = evaluate(g.scenarios, g.trialsPerScenario, 900000, 'exponential');
    const { a, b } = binomialAcceptance(r.intervals, 0.95);
    const pass = r.intervals >= 500 && r.covered >= a && r.covered <= b;
    write('holdout-interval-coverage-heldout.json', {
      protocol: 'docs/validation/holdout-interval-coverage-protocol.json',
      set: 'held-out', family: 'exponential', passRange: { coveredMin: a, coveredMax: b },
      result: pass ? 'PASS' : 'FAIL', ...r,
    });
    expect(r.trialRecords).toHaveLength(r.trials);
  }, 3_600_000);
});
