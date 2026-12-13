/**
 * terrainRunnerDensityWiring.test.ts — the APP-LAYER half of the strided-gather
 * density honesty path (v0.4.5 wiring).
 *
 * `densitySampleScale.test.ts` proves the pipeline scales densities when
 * `samplePointScale` is supplied; this test proves the terrain-analysis RUNNER
 * actually supplies it — `totalPoints / sampledPoints` from the gather result —
 * so a strided gather reports the SCAN's density through the real run path.
 * Exercises the worker bridge's main-thread fallback (no Worker in Node).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { analyseContours, type AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { clearTerrainCoreCache } from '../src/terrain/contour/terrainCoreCache';
import type { Viewer } from '../src/render/Viewer';
import type { AnalysePanel } from '../src/ui/AnalysePanel';
import type { CrsService } from '../src/geo/CrsService';
import { spatialContextFrom } from '../src/geo/SpatialContext';

/** Gently sloped plane sampled at exactly 4 pts/m² (0.5 m grid) over 30×30 m. */
function densePlane(): Float32Array {
  const pts: number[] = [];
  for (let x = 0; x < 30; x += 0.5) {
    for (let y = 0; y < 30; y += 0.5) {
      pts.push(x, y, 0.02 * x + 0.01 * y);
    }
  }
  return Float32Array.from(pts);
}

/** Every `stride`-th point — the same uniform subsample the gather takes. */
function strided(full: Float32Array, stride: number): Float32Array {
  const n = full.length / 3;
  const out: number[] = [];
  for (let i = 0; i < n; i += stride) {
    out.push(full[i * 3], full[i * 3 + 1], full[i * 3 + 2]);
  }
  return Float32Array.from(out);
}

/** Build a runner over stubbed deps whose gather returns `positions` + `totalPoints`. */
function makeRunner(
  positions: Float32Array,
  totalPoints: number,
  onResult: (r: AnalyseContoursResult) => void,
  opts: { groundIsDerived?: boolean; classification?: Uint8Array; onFrame?: (f: unknown) => void } = {},
) {
  const fakeViewer = {
    gatherTerrainPositions: () => ({
      positions,
      classification: opts.classification,
      groundIsDerived: opts.groundIsDerived ?? false,
      residentOnly: false,
      sampled: totalPoints > positions.length / 3,
      totalPoints,
    }),
    // The runner measures the loaded scan's in-memory Float32 precision for the
    // Contour Studio launch frame. This stub holds no cloud, so the measurement
    // has no frame to read and the frame carries a null permit — which is what
    // "nothing loaded to measure" means, not "within budget".
    getCloud: () => null,
    // Unplaced: the permit then reads the layer's own frame, as it always did.
    layerProjectOffset: () => null,
    streamingCloud: null,
  } as unknown as Viewer;
  const fakePanel = {
    isVisible: () => true,
    setBusy: () => {},
    setStatus: () => {},
    update: () => {},
    setContourFrame: (f: unknown) => opts.onFrame?.(f),
  } as unknown as AnalysePanel;
  // The runner reads the scan's ONE SpatialContext instead of re-deriving unit
  // / datum / axis from the ResolvedCrs, so the fake answers that too. A null
  // CRS resolves to the explicit unknown frame, exactly as in production.
  const fakeCrs = {
    crsRevision: () => 0,
    current: () => null,
    context: () => spatialContextFrom(null),
  } as unknown as CrsService;
  return createTerrainAnalysisRunner({
    getViewer: () => fakeViewer,
    getAnalysePanel: () => fakePanel,
    getActiveId: () => 'scan-1',
    crsService: fakeCrs,
    onResult,
  });
}

// Each case runs 3,600 points through the real terrain core on the main thread,
// so it is compute-bound rather than waiting on anything. v8 coverage
// instrumentation makes that compute about twenty times slower: measured at
// roughly 3 s per case uninstrumented against 58 s under `--coverage`. The 15 s
// default therefore passes everywhere except the coverage job, where all three
// time out. This budget covers the instrumented cost with room to spare on a
// slower machine. It is not masking a race; nothing here waits on anything.
const INSTRUMENTED_COMPUTE_TIMEOUT_MS = 120_000;

describe('terrainAnalysisRunner density wiring (samplePointScale)', { timeout: INSTRUMENTED_COMPUTE_TIMEOUT_MS }, () => {
  // Node has no Worker, so the runner's terrain-core offload announces its
  // (expected) fallback on console.warn before computing on the main thread.
  // Silenced — the assertions here read density figures, not the console.
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warnSpy.mockRestore());

  const full = densePlane(); // 3600 points, 4 pts/m² by construction
  const quarter = strided(full, 4); // 900 points reach the analysis
  // The runner derives cellSizeM = max(0.25, extent / 256) — reproduce it so
  // the reference pipeline run below shares the exact grid.
  const extent = Math.max(29.5, 29.5, 1);
  const cellSizeM = Math.max(0.25, extent / 256);

  it('a strided gather reports the SCAN density, 4× the unscaled run', async () => {
    clearTerrainCoreCache();
    let got: AnalyseContoursResult | null = null;
    const runner = makeRunner(quarter, full.length / 3, (r) => {
      got = r;
    });
    await runner.run();
    expect(got).not.toBeNull();
    // Reference: the same subsample through the pipeline WITHOUT the scale.
    const unscaled = analyseContours(quarter, { cellSizeM });
    const scaled = (got as unknown as AnalyseContoursResult).cellMetrics.meanDensity;
    expect(scaled).toBeCloseTo(unscaled.cellMetrics.meanDensity * 4, 6);
  });

  it('an un-strided gather (totalPoints == sampled) scales by exactly 1', async () => {
    clearTerrainCoreCache();
    let got: AnalyseContoursResult | null = null;
    const runner = makeRunner(quarter, quarter.length / 3, (r) => {
      got = r;
    });
    await runner.run();
    expect(got).not.toBeNull();
    const unscaled = analyseContours(quarter, { cellSizeM });
    expect((got as unknown as AnalyseContoursResult).cellMetrics.meanDensity).toBeCloseTo(
      unscaled.cellMetrics.meanDensity,
      6,
    );
  });

  it('a degenerate totalPoints (0 / NaN) falls back to scale 1, never 0', async () => {
    clearTerrainCoreCache();
    let got: AnalyseContoursResult | null = null;
    const runner = makeRunner(quarter, Number.NaN, (r) => {
      got = r;
    });
    await runner.run();
    expect(got).not.toBeNull();
    const unscaled = analyseContours(quarter, { cellSizeM });
    expect((got as unknown as AnalyseContoursResult).cellMetrics.meanDensity).toBeCloseTo(
      unscaled.cellMetrics.meanDensity,
      6,
    );
  });
});

/**
 * Ground provenance survives the trip from the gather to the review panel.
 *
 * The review row said "Classified ground" from cell counts alone, so a scan
 * whose ground the viewer DERIVED was presented as a producer's survey
 * classification. The label logic is unit-tested next to the row; this pins
 * the wire that feeds it, which is the part that silently goes missing.
 */
describe('terrainAnalysisRunner ground provenance wiring', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warnSpy.mockRestore());

  const plane = densePlane();

  // The frame's ground is the producer's only when class 2 built the surface
  // and the gather vouches for it. SMRF ground is derived whatever the gather says.
  it.each([
    ['class 2 ran, gather vouches', false, true, false],
    ['class 2 ran, gather does not vouch', true, true, true],
    ['SMRF ran, gather vouches', false, false, true],
    ['SMRF ran, gather does not vouch', true, false, true],
  ])('%s: the frame reads groundIsDerived from the run', async (_name, gatherDerived, class2, expected) => {
    clearTerrainCoreCache();
    let frame: { groundIsDerived?: boolean } | null = null;
    const runner = makeRunner(plane, plane.length / 3, () => {}, {
      groundIsDerived: gatherDerived,
      ...(class2 ? { classification: new Uint8Array(plane.length / 3).fill(2) } : {}),
      onFrame: (f) => { frame = f as { groundIsDerived?: boolean }; },
    });
    await runner.run();
    expect(frame).not.toBeNull();
    expect((frame as unknown as { groundIsDerived?: boolean }).groundIsDerived).toBe(expected);
  });
});
