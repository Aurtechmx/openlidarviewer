/**
 * volumeBandCurvatureHeldOut.test.ts: the held-out check of the volume band
 * with the curvature term, as frozen in
 * docs/validation/volume-band-curvature-protocol.json.
 *
 * Nine scenarios, 200 trials each, drawn with mulberry32 at seeds disjoint
 * from every development scene: six curved surfaces and the plane, heavy-tailed
 * noise and density-step types of the earlier protocol. A trial is covered
 * when the result is not withheld and |volume - truth| <= sigma. The protocol
 * also bounds each scenario's mean volume error, because the curvature term
 * moves the volume. The counts are recorded in
 * docs/validation/volume-band-curvature-results.json; a plain run recomputes
 * them and holds them to the record, so the result cannot drift from the code.
 * OLV_UPDATE_BASELINE=1 rewrites the record from this run.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stockpileVolume } from '../../src/render/measure/stockpileVolume';
import { CUT_FILL_VOLUME_METHOD } from '../../src/render/measure/volume';
import { methodRef, methodTag } from '../../src/science/methodRegistry';
import type { Vec3 } from '../../src/render/navMath';

const PROTOCOL_PATH = fileURLToPath(new URL('../../docs/validation/volume-band-curvature-protocol.json', import.meta.url));
const RESULTS_PATH = fileURLToPath(new URL('../../docs/validation/volume-band-curvature-results.json', import.meta.url));
const UPDATE = process.env.OLV_UPDATE_BASELINE === '1';

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r: () => number): number => {
  const u = Math.max(1e-12, r());
  const v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};
const laplace = (r: () => number, b: number): number => {
  const u = r() - 0.5;
  return -b * Math.sign(u) * Math.log(Math.max(1e-12, 1 - 2 * Math.abs(u)));
};
const regular = (n: number, radius: number, startDeg: number): Vec3[] =>
  Array.from({ length: n }, (_, k) => {
    const a = ((startDeg + (360 * k) / n) * Math.PI) / 180;
    return [radius * Math.cos(a), radius * Math.sin(a), 0] as Vec3;
  });
const area = (n: number, R: number): number => (n / 2) * R * R * Math.sin((2 * Math.PI) / n);
const polar = (n: number, R: number): number =>
  ((n * R ** 4) / 12) * Math.sin((2 * Math.PI) / n) * (2 + Math.cos((2 * Math.PI) / n));
const rect = (x0: number, x1: number, y0: number, y1: number): Vec3[] =>
  [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]];
const deg = Math.PI / 180;

/** Integral of exp(-x^2 / 12.5) over [-8, 8], composite Simpson, 20000 intervals. */
const GAUSS_G = (() => {
  const n = 20000, a = -8, h = 16 / n;
  const f = (x: number): number => Math.exp((-x * x) / 12.5);
  let s = f(a) + f(8);
  for (let i = 1; i < n; i++) s += (i % 2 ? 4 : 2) * f(a + i * h);
  return (s * h) / 3;
})();

interface Scenario {
  readonly id: string;
  readonly seedBase: number;
  readonly polygon: Vec3[];
  readonly truthM3: number;
  readonly points: (r: () => number) => number[];
}

/** n points uniform on the box, x drawn, then y, then the height. */
function uniform(n: number, x0: number, x1: number, y0: number, y1: number, z: (x: number, y: number, r: () => number) => number): (r: () => number) => number[] {
  return (r) => {
    const p: number[] = [];
    for (let i = 0; i < n; i++) {
      const x = x0 + (x1 - x0) * r();
      const y = y0 + (y1 - y0) * r();
      p.push(x, y, z(x, y, r));
    }
    return p;
  };
}

const S3 = 3 * Math.sqrt(3);

const SCENARIOS: readonly Scenario[] = [
  {
    id: 'ho2-paraboloid-fine',
    seedBase: 2110000,
    polygon: regular(24, 6, 0),
    truthM3: 0.3 * area(24, 6) + 3 * (area(24, 6) - polar(24, 6) / 36),
    points: uniform(2304, -6, 6, -6, 6, (x, y, r) => {
      const r2 = x * x + y * y;
      return (r2 <= 36 ? 0.3 + 3 * (1 - r2 / 36) : 0.3) + 0.03 * gauss(r);
    }),
  },
  {
    id: 'ho2-paraboloid-coarse',
    seedBase: 2120000,
    polygon: regular(16, 5, 0),
    truthM3: 0.5 * area(16, 5) + 4 * (area(16, 5) - polar(16, 5) / 25),
    points: uniform(400, -5, 5, -5, 5, (x, y, r) => {
      const r2 = x * x + y * y;
      return (r2 <= 25 ? 0.5 + 4 * (1 - r2 / 25) : 0.5) + 0.05 * gauss(r);
    }),
  },
  {
    id: 'ho2-elliptic-bowl-rotated',
    seedBase: 2130000,
    polygon: rect(-6, 6, -4, 4),
    truthM3: 0.4 * 96 + 0.02 * 992 + 0.05 * 672,
    points: uniform(864, -6, 6, -4, 4, (x, y, r) => {
      const u = x * Math.cos(30 * deg) + y * Math.sin(30 * deg);
      const v = -x * Math.sin(30 * deg) + y * Math.cos(30 * deg);
      return 0.4 + 0.02 * u * u + 0.05 * v * v + 0.04 * gauss(r);
    }),
  },
  {
    id: 'ho2-gaussian-mound',
    seedBase: 2140000,
    polygon: rect(-8, 8, -8, 8),
    truthM3: 0.2 * 256 + 2.5 * GAUSS_G * GAUSS_G,
    points: uniform(1536, -8, 8, -8, 8, (x, y, r) => 0.2 + 2.5 * Math.exp(-(x * x + y * y) / 12.5) + 0.05 * gauss(r)),
  },
  {
    id: 'ho2-ridge-rotated',
    seedBase: 2150000,
    polygon: rect(-6, 6, -6, 6),
    truthM3: 2.5 * 144 - 0.03 * 1728,
    points: uniform(720, -6, 6, -6, 6, (x, y, r) => {
      const w = x * Math.cos(20 * deg) + y * Math.sin(20 * deg);
      return 2.5 - 0.03 * w * w + 0.06 * gauss(r);
    }),
  },
  {
    id: 'ho2-saddle',
    seedBase: 2160000,
    polygon: rect(-6, 6, -6, 6),
    truthM3: 1.5 * 144,
    points: uniform(1152, -6, 6, -6, 6, (x, y, r) => 1.5 + 0.04 * (x * x - y * y) + 0.04 * gauss(r)),
  },
  {
    id: 'ho2-tilted-plane',
    seedBase: 2170000,
    polygon: regular(6, 6, 0),
    truthM3: 0.8 * area(6, 6),
    points: uniform(1122, -6, 6, -S3, S3, (x, y, r) => 0.8 + 0.05 * x + 0.03 * y + 0.05 * gauss(r)),
  },
  {
    id: 'ho2-heptagon-laplace',
    seedBase: 2180000,
    polygon: regular(7, 5, 90),
    truthM3: 1.2 * area(7, 5),
    points: (r) => {
      const p: number[] = [];
      for (let i = 0; i <= 28; i++) {
        for (let j = 0; j <= 28; j++) {
          const x = -5 + 0.36 * i + 0.18 * (r() - 0.5);
          const y = -5 + 0.36 * j + 0.18 * (r() - 0.5);
          p.push(x, y, 1.2 + laplace(r, 0.04));
        }
      }
      return p;
    },
  },
  {
    id: 'ho2-density-step',
    seedBase: 2190000,
    polygon: rect(0, 10, 0, 10),
    truthM3: 90,
    points: (r) => [
      ...uniform(150, 0, 5, 0, 10, (_x, _y, rr) => 0.9 + 0.12 * gauss(rr))(r),
      ...uniform(600, 5, 10, 0, 10, (_x, _y, rr) => 0.9 + 0.12 * gauss(rr))(r),
    ],
  },
];
const TRIALS = 200;
const PRIMARY: readonly [number, number] = [1190, 1267];
const PER_SCENARIO: readonly [number, number] = [118, 154];
const VOLUME_ERROR_SIGMAS = 0.25;

/** Development target on the seen scenes (tests/benchmark/volumeBandCoverageHeldOut.test.ts and tests/reproPack.test.ts). */
const DEVELOPMENT = {
  note: 'Seen scenes; the development target of the protocol, not evidence.',
  m3Slab: { trials: 400, covered: 283, range: [255, 291], source: 'tests/reproPack.test.ts (M3)' },
  earlierHeldOut: {
    trialsPerScenario: 300,
    range: [184, 225],
    covered: { 'ho-tilted-plane': 202, 'ho-pentagon-laplace': 217, 'ho-paraboloid-mound': 201, 'ho-density-step': 198 },
    coveredBefore: { 'ho-tilted-plane': 201, 'ho-pentagon-laplace': 216, 'ho-paraboloid-mound': 181, 'ho-density-step': 200 },
    source: 'tests/benchmark/volumeBandCoverageHeldOut.test.ts',
  },
};

interface ScenarioResult {
  readonly id: string;
  readonly trials: number;
  readonly truthM3: number;
  readonly covered: number;
  readonly coverage: number;
  readonly withheld: number;
  readonly meanErrorM3: number;
  readonly sdErrorM3: number;
  readonly rmsSigmaM3: number;
  readonly meanErrorOverRmsSigma: number;
  readonly inRange: boolean;
  readonly volumeErrorPass: boolean;
}

function runScenario(s: Scenario): ScenarioResult {
  let covered = 0, withheld = 0, sumE = 0, sumE2 = 0, sumS2 = 0;
  for (let t = 0; t < TRIALS; t++) {
    const positions = Float32Array.from(s.points(mulberry32(s.seedBase + t)));
    const res = stockpileVolume({ polygon: s.polygon, positions, base: { mode: 'explicit', z: 0 } });
    const err = res.volume - s.truthM3;
    if (res.withheldReason) withheld++;
    else if (Math.abs(err) <= res.sigma) covered++;
    sumE += err;
    sumE2 += err * err;
    sumS2 += res.sigma * res.sigma;
  }
  const mean = sumE / TRIALS;
  const rms = Math.sqrt(sumS2 / TRIALS);
  return {
    id: s.id,
    trials: TRIALS,
    truthM3: Number(s.truthM3.toFixed(4)),
    covered,
    coverage: Number((covered / TRIALS).toFixed(4)),
    withheld,
    meanErrorM3: Number(mean.toFixed(4)),
    sdErrorM3: Number(Math.sqrt((sumE2 - TRIALS * mean * mean) / (TRIALS - 1)).toFixed(4)),
    rmsSigmaM3: Number(rms.toFixed(4)),
    meanErrorOverRmsSigma: Number((mean / rms).toFixed(4)),
    inRange: covered >= PER_SCENARIO[0] && covered <= PER_SCENARIO[1],
    volumeErrorPass: Math.abs(mean) <= VOLUME_ERROR_SIGMAS * rms,
  };
}

describe('volume band held-out coverage with the curvature term', () => {
  it('runs the frozen protocol and matches the recorded result', () => {
    const protocol = JSON.parse(readFileSync(PROTOCOL_PATH, 'utf8'));
    expect(protocol.heldOutSet.scenarios.map((s: { id: string }) => s.id)).toEqual(SCENARIOS.map((s) => s.id));
    expect(protocol.heldOutSet.scenarios.map((s: { seedBase: number }) => s.seedBase)).toEqual(SCENARIOS.map((s) => s.seedBase));
    expect(protocol.heldOutSet.trialsPerScenario).toBe(TRIALS);
    expect(protocol.heldOutSet.totalTrials).toBe(TRIALS * SCENARIOS.length);
    expect(protocol.acceptance.primary).toContain(`${PRIMARY[0]} to ${PRIMARY[1]}`);
    expect(protocol.acceptance.perScenario).toContain(`${PER_SCENARIO[0]} to ${PER_SCENARIO[1]}`);
    expect(protocol.acceptance.volumeError).toContain(`${VOLUME_ERROR_SIGMAS} times its RMS sigma`);

    const scenarios = SCENARIOS.map(runScenario);
    const covered = scenarios.reduce((a, s) => a + s.covered, 0);
    const trials = TRIALS * SCENARIOS.length;
    const primaryPass = covered >= PRIMARY[0] && covered <= PRIMARY[1];
    const perScenarioPass = scenarios.every((s) => s.inRange);
    const volumeErrorPass = scenarios.every((s) => s.volumeErrorPass);
    const result = {
      schemaVersion: 1,
      label: 'volume-band-curvature-results',
      protocol: 'docs/validation/volume-band-curvature-protocol.json',
      test: 'tests/benchmark/volumeBandCurvatureHeldOut.test.ts',
      runCommand: 'npx vitest run tests/benchmark/volumeBandCurvatureHeldOut.test.ts',
      methods: [CUT_FILL_VOLUME_METHOD, methodTag(methodRef('olv.volume.stockpile-area-grid'))],
      nominalCoverage: protocol.nominalCoverage,
      developmentSet: DEVELOPMENT,
      heldOut: {
        trials,
        covered,
        coverage: Number((covered / trials).toFixed(4)),
        primaryRange: PRIMARY,
        primaryPass,
        perScenarioRange: PER_SCENARIO,
        perScenarioPass,
        volumeErrorBound: `|mean error| <= ${VOLUME_ERROR_SIGMAS} x RMS sigma`,
        volumeErrorPass,
        scenarios,
      },
      pass: primaryPass && perScenarioPass && volumeErrorPass,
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
    expect(rest).toEqual(JSON.parse(JSON.stringify(result)));
  }, 300_000);
});
