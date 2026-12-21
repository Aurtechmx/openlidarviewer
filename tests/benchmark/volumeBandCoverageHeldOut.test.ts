/**
 * volumeBandCoverageHeldOut.test.ts: the held-out coverage check of the volume
 * band, as frozen in docs/validation/volume-band-coverage-protocol.json.
 *
 * Four scenarios, 300 trials each, none of them the M3 slab the band model was
 * diagnosed on. A trial is covered when the result is not withheld and
 * |volume - truth| <= sigma. The counts are recorded in
 * docs/validation/volume-band-coverage-results.json. While the shipping
 * methods are the ones the record names, a plain run recomputes the counts and
 * holds them to the record, so the result cannot drift from the code. Once a
 * method version moves, the record stands as the result for the versions it
 * names: the run checks that they are older than the shipping ones, leaves
 * the file as it is, and runs the same scenes against the shipping methods.
 * Those scenes are seen, so that run is the development target of
 * docs/validation/volume-band-curvature-protocol.json, not evidence; its
 * counts are pinned below and copied into
 * docs/validation/volume-band-curvature-results.json. The held-out check of
 * that protocol is tests/benchmark/volumeBandCurvatureHeldOut.test.ts.
 * OLV_UPDATE_BASELINE=1 rewrites the record only while the shipping methods
 * are the ones it names.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stockpileVolume } from '../../src/render/measure/stockpileVolume';
import { CUT_FILL_VOLUME_METHOD } from '../../src/render/measure/volume';
import { methodRef, methodTag } from '../../src/science/methodRegistry';
import type { Vec3 } from '../../src/render/navMath';

const PROTOCOL_PATH = fileURLToPath(new URL('../../docs/validation/volume-band-coverage-protocol.json', import.meta.url));
const RESULTS_PATH = fileURLToPath(new URL('../../docs/validation/volume-band-coverage-results.json', import.meta.url));
const UPDATE = process.env.OLV_UPDATE_BASELINE === '1';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}
const gauss = (r: () => number): number => {
  const u = Math.max(1e-9, r());
  const v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};
const laplace = (r: () => number, b: number): number => {
  const u = r() - 0.5;
  return -b * Math.sign(u) * Math.log(1 - 2 * Math.abs(u));
};
const regular = (n: number, radius: number, startDeg: number): Vec3[] =>
  Array.from({ length: n }, (_, k) => {
    const a = ((startDeg + (360 * k) / n) * Math.PI) / 180;
    return [radius * Math.cos(a), radius * Math.sin(a), 0] as Vec3;
  });

interface Scenario {
  readonly id: string;
  readonly seedBase: number;
  readonly polygon: Vec3[];
  readonly truthM3: number;
  readonly points: (r: () => number) => number[];
}

const S32 = Math.sin((2 * Math.PI) / 32);
const C32 = Math.cos((2 * Math.PI) / 32);
const A32 = 16 * 49 * S32;
const J32 = ((32 * 7 ** 4) / 12) * S32 * (2 + C32);

const SCENARIOS: readonly Scenario[] = [
  {
    id: 'ho-tilted-plane',
    seedBase: 710000,
    polygon: [[0, 0, 0], [16, 0, 0], [16, 9, 0], [0, 9, 0]],
    truthM3: 216,
    points: (r) => {
      const p: number[] = [];
      for (let i = 0; i < 1152; i++) {
        const x = 16 * r();
        const y = 9 * r();
        p.push(x, y, 1.2 + 0.06 * x - 0.04 * y + 0.04 * gauss(r));
      }
      return p;
    },
  },
  {
    id: 'ho-pentagon-laplace',
    seedBase: 720000,
    polygon: regular(5, 6, 90),
    truthM3: 1.5 * 2.5 * 36 * Math.sin((72 * Math.PI) / 180),
    points: (r) => {
      const p: number[] = [];
      for (let i = 0; i <= 40; i++) {
        for (let j = 0; j <= 40; j++) {
          const x = -6 + 0.3 * i + 0.15 * (r() - 0.5);
          const y = -6 + 0.3 * j + 0.15 * (r() - 0.5);
          p.push(x, y, 1.5 + laplace(r, 0.03));
        }
      }
      return p;
    },
  },
  {
    id: 'ho-paraboloid-mound',
    seedBase: 730000,
    polygon: regular(32, 7, 0),
    truthM3: 0.4 * A32 + 2.5 * (A32 - J32 / 49),
    points: (r) => {
      const p: number[] = [];
      for (let i = 0; i < 1960; i++) {
        const x = -7 + 14 * r();
        const y = -7 + 14 * r();
        const r2 = x * x + y * y;
        const surface = r2 <= 49 ? 0.4 + 2.5 * (1 - r2 / 49) : 0.4;
        p.push(x, y, surface + 0.05 * gauss(r));
      }
      return p;
    },
  },
  {
    id: 'ho-density-step',
    seedBase: 740000,
    polygon: [[0, 0, 0], [12, 0, 0], [12, 12, 0], [0, 12, 0]],
    truthM3: 144,
    points: (r) => {
      const p: number[] = [];
      for (let i = 0; i < 288; i++) {
        const x = 6 * r();
        const y = 12 * r();
        p.push(x, y, 1 + 0.15 * gauss(r));
      }
      for (let i = 0; i < 1152; i++) {
        const x = 6 + 6 * r();
        const y = 12 * r();
        p.push(x, y, 1 + 0.15 * gauss(r));
      }
      return p;
    },
  },
];
const TRIALS = 300;

interface ScenarioResult {
  readonly id: string;
  readonly trials: number;
  readonly covered: number;
  readonly coverage: number;
  readonly withheld: number;
  readonly meanErrorM3: number;
  readonly sdErrorM3: number;
  readonly rmsSigmaM3: number;
  readonly inRange99: boolean;
}

function runScenario(s: Scenario): ScenarioResult {
  let covered = 0, withheld = 0, sumE = 0, sumE2 = 0, sumS2 = 0;
  for (let t = 0; t < TRIALS; t++) {
    const positions = Float32Array.from(s.points(rng(s.seedBase + t)));
    const res = stockpileVolume({ polygon: s.polygon, positions, base: { mode: 'explicit', z: 0 } });
    const err = res.volume - s.truthM3;
    if (res.withheldReason) withheld++;
    else if (Math.abs(err) <= res.sigma) covered++;
    sumE += err;
    sumE2 += err * err;
    sumS2 += res.sigma * res.sigma;
  }
  const mean = sumE / TRIALS;
  return {
    id: s.id,
    trials: TRIALS,
    covered,
    coverage: Number((covered / TRIALS).toFixed(4)),
    withheld,
    meanErrorM3: Number(mean.toFixed(4)),
    sdErrorM3: Number(Math.sqrt((sumE2 - TRIALS * mean * mean) / (TRIALS - 1)).toFixed(4)),
    rmsSigmaM3: Number(Math.sqrt(sumS2 / TRIALS).toFixed(4)),
    inRange99: covered >= 184 && covered <= 225,
  };
}

/** Covered counts of the shipping methods on these scenes, of 300 each. */
const DEVELOPMENT_COVERED: Record<string, number> = {
  'ho-tilted-plane': 202,
  'ho-pentagon-laplace': 217,
  'ho-paraboloid-mound': 201,
  'ho-density-step': 198,
};

const versionOf = (tag: string): number => Number(tag.slice(tag.lastIndexOf('@') + 1));
const idOf = (tag: string): string => tag.slice(0, tag.lastIndexOf('@'));

describe('volume band held-out coverage', () => {
  it('runs the frozen protocol and matches the recorded result', () => {
    const shipping = [CUT_FILL_VOLUME_METHOD, methodTag(methodRef('olv.volume.stockpile-area-grid'))];
    const recordedMethods = (JSON.parse(readFileSync(RESULTS_PATH, 'utf8')) as { methods: string[] }).methods;
    if (recordedMethods.join() !== shipping.join()) {
      // The record is the result for the versions it names, all older than
      // the shipping ones, which give other counts on the same scenes. It is
      // never rewritten, a baseline refresh included: the held-out result of
      // the shipping versions goes in a new record.
      expect(recordedMethods.map(idOf)).toEqual(shipping.map(idOf));
      recordedMethods.forEach((tag, i) => expect(versionOf(tag)).toBeLessThan(versionOf(shipping[i])));
      // Development target of the curvature protocol on these seen scenes:
      // every count inside 184 to 225 of 300, and the mound's mean volume
      // error at most 0.25 times its RMS sigma.
      for (const r of SCENARIOS.map(runScenario)) {
        expect(r.covered, r.id).toBe(DEVELOPMENT_COVERED[r.id]);
        expect(r.inRange99, r.id).toBe(true);
        expect(r.withheld, r.id).toBe(0);
        if (r.id === 'ho-paraboloid-mound') expect(Math.abs(r.meanErrorM3)).toBeLessThanOrEqual(0.25 * r.rmsSigmaM3);
      }
      return;
    }
    const protocol = JSON.parse(readFileSync(PROTOCOL_PATH, 'utf8'));
    expect(protocol.heldOutSet.scenarios.map((s: { id: string }) => s.id)).toEqual(SCENARIOS.map((s) => s.id));
    expect(protocol.heldOutSet.totalTrials).toBe(TRIALS * SCENARIOS.length);

    const scenarios = SCENARIOS.map(runScenario);
    const covered = scenarios.reduce((a, s) => a + s.covered, 0);
    const trials = TRIALS * SCENARIOS.length;
    const primaryPass = covered >= 787 && covered <= 851;
    const pass = primaryPass && scenarios.every((s) => s.inRange99);
    const result = {
      schemaVersion: 1,
      label: 'volume-band-coverage-results',
      protocol: 'docs/validation/volume-band-coverage-protocol.json',
      test: 'tests/benchmark/volumeBandCoverageHeldOut.test.ts',
      runCommand: 'npx vitest run tests/benchmark/volumeBandCoverageHeldOut.test.ts',
      methods: shipping,
      nominalCoverage: protocol.nominalCoverage,
      diagnosisSet: { trials: 400, coveredBefore: 242, coveredAfter: 278, source: 'tests/reproPack.test.ts (M3)' },
      heldOut: {
        trials,
        covered,
        coverage: Number((covered / trials).toFixed(4)),
        primaryRange: [787, 851],
        primaryPass,
        perScenarioRange: [184, 225],
        scenarios,
      },
      pass,
    };

    if (UPDATE) {
      const previous = (() => {
        try { return JSON.parse(readFileSync(RESULTS_PATH, 'utf8')); } catch { return null; }
      })();
      const out = { ...result, runAt: previous?.runAt ?? new Date().toISOString().slice(0, 10) };
      writeFileSync(RESULTS_PATH, `${JSON.stringify(out, null, 2)}\n`);
      return;
    }
    const recorded = JSON.parse(readFileSync(RESULTS_PATH, 'utf8'));
    const { runAt: _runAt, ...rest } = recorded;
    expect(rest).toEqual(result);
  }, 120_000);
});
