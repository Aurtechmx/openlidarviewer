/**
 * terrainRunnerStoppedCacheRead.test.ts
 *
 * A run whose request is stopped while its core is still being read from the
 * on-device cache must not put that core on the panel when the read returns.
 * A classification edit stops the request without changing the scan id or the
 * CRS revision, so only the request's own signal says the run is over.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import {
  clearTerrainCoreCache,
  setTerrainCorePersistence,
  type TerrainCorePersistenceTier,
} from '../src/terrain/contour/terrainCoreCache';
import type { TerrainCore } from '../src/terrain/contour/analyseContours';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import type { Viewer } from '../src/render/Viewer';
import type { AnalysePanel } from '../src/ui/AnalysePanel';
import type { CrsService } from '../src/geo/CrsService';

// The test sets the cache tier itself; the real one must not replace it.
vi.mock('../src/terrain/contour/terrainCoreStore', async (orig) => ({
  ...(await orig<typeof import('../src/terrain/contour/terrainCoreStore')>()),
  armTerrainCorePersistence: async () => {},
}));

function smallPlane(): Float32Array {
  const pts: number[] = [];
  for (let x = 0; x < 10; x += 0.5) {
    for (let y = 0; y < 10; y += 0.5) pts.push(x, y, 0.02 * x + 0.01 * y);
  }
  return Float32Array.from(pts);
}

function harness(positions: Float32Array) {
  const update = vi.fn();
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
    isVisible: () => true, setBusy: vi.fn(), setStatus: vi.fn(), update, setContourFrame: vi.fn(),
  } as unknown as AnalysePanel;
  const crs = { crsRevision: () => 0, current: () => null, context: () => spatialContextFrom(null) } as unknown as CrsService;
  const runner = createTerrainAnalysisRunner({
    getViewer: () => viewer, getAnalysePanel: () => panel, getActiveId: () => 'scan-1', crsService: crs,
  });
  return { runner, update };
}

describe('a run stopped while its cached core is read', () => {
  beforeEach(() => {
    clearTerrainCoreCache();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    setTerrainCorePersistence(null);
    clearTerrainCoreCache();
    vi.restoreAllMocks();
  });

  it('does not apply the core when the read returns after the stop', { timeout: 120_000 }, async () => {
    let stored: TerrainCore | null = null;
    let lookup: TerrainCorePersistenceTier['lookup'] = async () => ({ miss: 'absent' });
    setTerrainCorePersistence({
      lookup: (p, params) => lookup(p, params),
      persist: async (_p, _params, core) => { stored = core; return true; },
    });
    const h = harness(smallPlane());
    // The first run computes the core and stores it on the device.
    await h.runner.run();
    await vi.waitFor(() => expect(stored).not.toBeNull());
    expect(h.update).toHaveBeenCalledTimes(1);

    // The next run finds it there, but the read is held until released.
    clearTerrainCoreCache();
    let release = (): void => {};
    let asked = false;
    lookup = () => {
      asked = true;
      return new Promise((resolve) => { release = () => resolve({ core: stored! }); });
    };
    const pending = h.runner.run();
    await vi.waitFor(() => expect(asked).toBe(true));
    // A classification edit: same scan, same CRS revision.
    h.runner.abortAndClearCache();
    release();
    await pending;
    expect(h.update).toHaveBeenCalledTimes(1);
  });

  it('lets an interval change finish while the previous lookup is still waiting', { timeout: 30_000 }, async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const lookup = vi.fn(async () => {
      if (lookup.mock.calls.length === 1) await pending;
      return { miss: 'not-found' };
    });
    setTerrainCorePersistence({ lookup, persist: async () => true });
    const h = harness(smallPlane());
    const first = h.runner.run();
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));
    const newer = h.runner.run(1);
    try {
      // The newer run cancels the first and does its own lookup.
      await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2), { timeout: 3000 });
    } finally {
      release();
      await Promise.all([first, newer]);
    }
    expect(h.update).toHaveBeenCalledTimes(1);
  });
});
