/**
 * terrainRunnerCapabilityWiring.test.ts
 *
 * The terrain runner hands Contour Studio the scan's coverage and capability
 * verdicts from `ScanFacts`, not from the DTM grid. A strided static read has
 * a grid that reads 'full' and facts that read 'sampled'; the frame must say
 * 'sampled', with the DTM verdict naming it, and must not call the scan
 * streaming. Without facts the frame carries no verdicts, which the permit
 * treats as a shortfall.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { clearTerrainCoreCache } from '../src/terrain/contour/terrainCoreCache';
import { installRecordingDom } from './helpers/recordingDom';
import { scanFacts, terrainRunnerHarness } from './helpers/terrainRunnerHarness';
import type { ScanFacts } from '../src/process/ProcessPlan';
import type { LaunchFrameContext } from '../src/terrain/contourStudio/contourStudioLaunchStateFromResult';

beforeAll(installRecordingDom);

/** Run once over the given facts and return the frame the runner published. */
async function frameFor(getScanFacts?: () => ScanFacts | null, class2Ground = true): Promise<LaunchFrameContext> {
  const h = terrainRunnerHarness({ getScanFacts, class2Ground });
  await h.runner.run();
  return h.frames[0];
}

// The main-thread fallback is compute-bound, and v8 coverage instrumentation
// makes that compute far slower than the 60 s the coverage run allows.
const INSTRUMENTED_COMPUTE_TIMEOUT_MS = 120_000;

describe('terrainAnalysisRunner hands the facts to Contour Studio', { timeout: INSTRUMENTED_COMPUTE_TIMEOUT_MS }, () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    clearTerrainCoreCache();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warnSpy.mockRestore());

  it('a strided static read is sampled, not streaming, and the DTM verdict names it', async () => {
    const f = await frameFor(() => scanFacts('sampled'));
    expect(f.coverage).toBe('sampled');
    expect(f.streaming).toBe(false);
    expect(f.capabilities?.dtm?.readiness).toBe('review');
    expect(f.capabilities?.dtm?.reasonCode).toBe('SAMPLED');
    expect(f.capabilities?.contours?.readiness).toBe('review');
    // The basis the stamp prints: the gather's count of the declared total,
    // under the facts' coverage, never the grid's extent flag.
    expect(f.analysedBasis).toEqual({ analysedPointCount: 400, declaredPointCount: 1_000_000, coverage: 'sampled', loadStride: 2500, interpretationLevel: null });
  });

  it('the frame mints an authorization that is fresh now and stale after the facts change', async () => {
    let live: ScanFacts | null = scanFacts('full');
    const f = await frameFor(() => live);
    const fresh = f.authorizeFor!('contours');
    expect(fresh!.verify(fresh!.token, 'contours').ok).toBe(true);
    live = scanFacts('sampled');
    const later = f.authorizeFor!('contours');
    expect(later!.verify(later!.token, 'contours')).toEqual({ ok: false, reason: 'STALE_AUTHORIZATION' });
  });

  it('without facts the frame mints nothing and carries no verdicts', async () => {
    const f = await frameFor();
    expect(f.authorizeFor).toBeUndefined();
    expect(f.coverage).toBeUndefined();
    expect(f.capabilities).toBeUndefined();
  });

  it('a full static read whose producer class 2 built the surface is ready on both products', async () => {
    const f = await frameFor(() => scanFacts('full'));
    expect(f.coverage).toBe('full');
    expect(f.capabilities?.dtm?.readiness).toBe('ready');
    expect(f.capabilities?.dtm?.reasonCode).toBe('GROUND_TRUSTED');
    expect(f.groundIsDerived).toBe(false);
    // The loaded points the run gathered, for the Integrity row and share basis.
    expect(f.gatheredPointCount).toBe(400);
  });

  it('a full static read whose ground the filter derived is for review, though the scan carries producer class 2', async () => {
    // The facts say producer ground; the gather holds no class, so SMRF ran.
    const f = await frameFor(() => scanFacts('full'), false);
    expect(f.capabilities?.dtm?.readiness).toBe('review');
    expect(f.capabilities?.dtm?.reasonCode).toBe('GROUND_DERIVED');
    expect(f.capabilities?.contours?.reasonCode).toBe('DTM_REVIEW');
    expect(f.groundIsDerived).toBe(true);
  });

  it('a resident streaming set is streaming and resident-only', async () => {
    const f = await frameFor(() => scanFacts('resident-only', 'streaming'));
    expect(f.coverage).toBe('resident-only');
    expect(f.streaming).toBe(true);
    expect(f.capabilities?.dtm?.reasonCode).toBe('RESIDENT_ONLY');
  });
});
