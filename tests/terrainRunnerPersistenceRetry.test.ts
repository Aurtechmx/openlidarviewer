/**
 * terrainRunnerPersistenceRetry.test.ts
 *
 * The on-device terrain core tier is armed once per session. When arming fails
 * (its chunk did not load), the next run tries again instead of keeping the
 * tier off until the page is reloaded.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { clearTerrainCoreCache, setTerrainCorePersistence } from '../src/terrain/contour/terrainCoreCache';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import type { Viewer } from '../src/render/Viewer';
import type { AnalysePanel } from '../src/ui/AnalysePanel';
import type { CrsService } from '../src/geo/CrsService';

const arm = vi.hoisted(() => ({ calls: 0, fail: true }));
vi.mock('../src/terrain/contour/terrainCoreStore', async (orig) => ({
  ...(await orig<typeof import('../src/terrain/contour/terrainCoreStore')>()),
  armTerrainCorePersistence: async () => {
    arm.calls++;
    if (arm.fail) throw new Error('chunk did not load');
  },
}));

function smallPlane(): Float32Array {
  const pts: number[] = [];
  for (let x = 0; x < 10; x += 0.5) {
    for (let y = 0; y < 10; y += 0.5) pts.push(x, y, 0.02 * x + 0.01 * y);
  }
  return Float32Array.from(pts);
}

function runner(positions: Float32Array) {
  const viewer = {
    gatherTerrainPositions: () => ({
      positions, classification: undefined, groundIsDerived: false, residentOnly: false, sampled: false, totalPoints: positions.length / 3,
    }),
    clouds: () => ['scan-1'],
    getCloud: () => null,
    layerProjectOffset: () => null,
    streamingCloud: null,
  } as unknown as Viewer;
  const panel = {
    isVisible: () => true, setBusy: vi.fn(), setStatus: vi.fn(), update: vi.fn(), setContourFrame: vi.fn(),
  } as unknown as AnalysePanel;
  const crs = { crsRevision: () => 0, current: () => null, context: () => spatialContextFrom(null) } as unknown as CrsService;
  return createTerrainAnalysisRunner({
    getViewer: () => viewer, getAnalysePanel: () => panel, getActiveId: () => 'scan-1', crsService: crs,
  });
}

describe('arming the on-device terrain core tier', () => {
  beforeEach(() => {
    clearTerrainCoreCache();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    arm.calls = 0;
    arm.fail = true;
  });
  afterEach(() => {
    setTerrainCorePersistence(null);
    clearTerrainCoreCache();
    vi.restoreAllMocks();
  });

  it('is tried again on the next run after a failure, and only until it succeeds', { timeout: 120_000 }, async () => {
    const r = runner(smallPlane());
    await r.run();
    expect(arm.calls).toBe(1);
    arm.fail = false;
    clearTerrainCoreCache();
    await r.run();
    expect(arm.calls).toBe(2);
    clearTerrainCoreCache();
    await r.run();
    expect(arm.calls).toBe(2);
  });
});
