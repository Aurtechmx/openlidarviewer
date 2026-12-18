/**
 * terrainRunnerWithheldRecovery.test.ts: wiring the Withheld-aware recovery
 * gather into the live analysis path (L26).
 *
 * The display gather stamps withheldExcluded === null when a contributing
 * buffer carries no flags channel. A voxel-downsampled cloud carries flags but
 * holds centroids. In either case `run()` resolves the cloud's original File
 * through `deps.getRecoverySource`, re-decodes it, and rasterises over the
 * recovered points. Snapshot (the run's token/dataset/CRS, already
 * captured), Await (the re-decode), Revalidate (`bail()`), Commit (only the
 * winning run's result reaches the panel).
 *
 * Four properties are pinned: the real path lands an "excluded" DTM built
 * from a real synthetic LAS; a refusal (unparseable source) falls back to
 * today's display-derived DTM, unchanged; a dataset or CRS change while the
 * recovery is in flight discards it; and the run's own cancellation
 * (`abortAndClearCache`, the same mechanism a closed scan already uses)
 * reaches the recovery's AbortSignal.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { clearTerrainCoreCache } from '../src/terrain/contour/terrainCoreCache';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { buildLasFile, smallPlane } from './helpers/withheldPlaneLas';
import type { Viewer } from '../src/render/Viewer';
import type { AnalysePanel } from '../src/ui/AnalysePanel';
import type { CrsService } from '../src/geo/CrsService';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';

import { WITHHELD_GATHER_MAX_SOURCE_BYTES } from '../src/terrain/ground/withheldAwareTerrainGather';
import { MAX_WHOLE_FILE_BYTES } from '../src/io/loadPlan';
import { setTerrainCoreClientFactory } from '../src/terrain/worker/computeTerrainCoreAsync';
import { computeTerrainCore, type TerrainCoreParams } from '../src/terrain/contour/analyseContours';

const gatherModule = await import('../src/terrain/ground/withheldAwareTerrainGather');

interface HarnessOpts {
  readonly getActiveId: () => string | null;
  readonly getRecoverySource?: (id: string) => File | null;
  readonly crsRevision?: () => number;
  /** The display gather read a flags channel and left Withheld points out. */
  readonly displayFlagged?: boolean;
  /** The active cloud was voxel-downsampled at load. */
  readonly voxelReduced?: boolean;
}

function harness(opts: HarnessOpts) {
  const updates: AnalyseContoursResult[] = [];
  const statuses: string[] = [];
  const fakeViewer = {
    gatherTerrainPositions: () => ({
      positions: smallPlane(),
      classification: undefined,
      groundIsDerived: false,
      residentOnly: false,
      sampled: false,
      totalPoints: smallPlane().length / 3,
      // "not recorded" unless the test says a flags channel was read: a
      // contributing buffer had no flags channel.
      withheldExcluded: opts.displayFlagged ? true : null,
      withheldExcludedCount: opts.displayFlagged ? 3 : 0,
    }),
    clouds: () => ['scan-1'],
    getCloud: () => (opts.voxelReduced ? { pointReduction: 'voxel-centroids' } : null),
    layerProjectOffset: () => null,
    streamingCloud: null,
  } as unknown as Viewer;
  const fakePanel = {
    isVisible: () => true,
    setBusy: vi.fn(),
    setStatus: (t: string) => { statuses.push(t); },
    update: (r: AnalyseContoursResult) => { updates.push(r); },
    setContourFrame: vi.fn(),
  } as unknown as AnalysePanel;
  const fakeCrs: Pick<CrsService, 'current' | 'context' | 'crsRevision'> = {
    crsRevision: opts.crsRevision ?? (() => 0),
    current: () => null,
    context: () => spatialContextFrom(null),
  };
  const runner = createTerrainAnalysisRunner({
    getViewer: () => fakeViewer,
    getAnalysePanel: () => fakePanel,
    getActiveId: opts.getActiveId,
    crsService: fakeCrs,
    getRecoverySource: opts.getRecoverySource,
  });
  return { runner, updates, statuses };
}

const RECOVERED_STATUS_FRAGMENT = 'excluded from this surface';

/** Runs the analysis once and returns what reached the panel, which is one result. */
async function runOnce(opts: HarnessOpts) {
  const { runner, updates, statuses } = harness(opts);
  await runner.run();
  expect(updates).toHaveLength(1);
  return { dtm: updates[0].dtm, recovered: statuses.some((s) => s.includes(RECOVERED_STATUS_FRAGMENT)) };
}

describe('the real path: a synthetic over-budget LAS with Withheld points', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    clearTerrainCoreCache();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warnSpy.mockRestore());

  it('lands a DTM stamped "excluded", through the real gatherWithheldAwareTerrainCore', async () => {
    const file = buildLasFile('big.las', 400, 5); // 400 points, 1 in 5 Withheld
    const { runner, updates, statuses } = harness({
      getActiveId: () => 'scan-1',
      getRecoverySource: (id) => (id === 'scan-1' ? file : null),
    });
    await runner.run();
    expect(updates).toHaveLength(1);
    expect(updates[0].dtm.withheldExcluded).toBe(true);
    expect(updates[0].dtm.withheldExcludedCount).toBeGreaterThan(0);
    expect(statuses.some((s) => s.includes(RECOVERED_STATUS_FRAGMENT))).toBe(true);
  }, 120_000);

  it('computes the recovered core in the terrain worker, not on the main thread', async () => {
    // A stand-in worker client that records each job and computes it inline.
    const jobs: { n: number; withheldExcluded: TerrainCoreParams['withheldExcluded'] }[] = [];
    setTerrainCoreClientFactory(async () => ({
      computeCore: async (positions, n, params, classification) => {
        jobs.push({ n, withheldExcluded: params.withheldExcluded });
        return computeTerrainCore(positions, { ...params, classification });
      },
    }));
    try {
      const file = buildLasFile('big.las', 400, 5); // 400 points, 80 of them Withheld
      const { runner, updates } = harness({
        getActiveId: () => 'scan-1',
        getRecoverySource: (id) => (id === 'scan-1' ? file : null),
      });
      await runner.run();
      expect(updates).toHaveLength(1);
      expect(updates[0].dtm.withheldExcluded).toBe(true);
      expect(jobs).toEqual([{ n: 320, withheldExcluded: true }]);
    } finally {
      setTerrainCoreClientFactory(null);
    }
  }, 120_000);

  it('never attempts recovery when no source File is retained for the active cloud', async () => {
    const { runner, updates, statuses } = harness({
      getActiveId: () => 'scan-1',
      getRecoverySource: () => null,
    });
    await runner.run();
    expect(updates).toHaveLength(1);
    expect(updates[0].dtm.withheldExcluded ?? null).toBeNull();
    expect(statuses.some((s) => s.includes(RECOVERED_STATUS_FRAGMENT))).toBe(false);
  }, 120_000);
});

describe('a voxel-reduced cloud with flags', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearTerrainCoreCache();
  });

  const source = () => buildLasFile('big.las', 400, 5);

  it('still reads the original file, because its points are centroids', async () => {
    const run = await runOnce({ getActiveId: () => 'scan-1', getRecoverySource: source, displayFlagged: true, voxelReduced: true });
    expect(run.dtm.withheldExcluded).toBe(true);
    expect(run.recovered).toBe(true);
  }, 120_000);

  it('a whole cloud whose gather read flags is not read again', async () => {
    const spy = vi.spyOn(gatherModule, 'gatherWithheldAwareTerrainCore');
    await runOnce({ getActiveId: () => 'scan-1', getRecoverySource: source, displayFlagged: true });
    expect(spy).not.toHaveBeenCalled();
  }, 120_000);
});

describe('a refusal falls back to the display-derived DTM, unchanged', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    clearTerrainCoreCache();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warnSpy.mockRestore());

  it('an unparseable source is refused and the display core lands "not recorded"', async () => {
    const garbage = new File([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])], 'not-a-las.las');
    const { runner, updates, statuses } = harness({
      getActiveId: () => 'scan-1',
      getRecoverySource: () => garbage,
    });
    await runner.run();
    expect(updates).toHaveLength(1);
    expect(updates[0].dtm.withheldExcluded ?? null).toBeNull();
    expect(statuses.some((s) => s.includes(RECOVERED_STATUS_FRAGMENT))).toBe(false);
  }, 120_000);
});

describe('a change mid-gather discards the recovered result (§18 revalidate)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearTerrainCoreCache();
  });

  it('a dataset change while the recovery is in flight is never committed', async () => {
    let activeId: string | null = 'scan-1';
    const { runner, updates } = harness({
      getActiveId: () => activeId,
      getRecoverySource: () => new File([new Uint8Array(8)], 'irrelevant.las'),
    });
    const spy = vi.spyOn(gatherModule, 'gatherWithheldAwareTerrainCore').mockImplementation(async () => {
      // The dataset changes while this call is in flight, before it resolves.
      queueMicrotask(() => { activeId = 'scan-2'; });
      return { core: {} as never, sample: {} as never, totalPoints: 1 };
    });
    await runner.run();
    expect(updates).toHaveLength(0);
    spy.mockRestore();
  }, 120_000);

  it('a CRS revision change while the recovery is in flight is never committed', async () => {
    let rev = 0;
    const { runner, updates } = harness({
      getActiveId: () => 'scan-1',
      crsRevision: () => rev,
      getRecoverySource: () => new File([new Uint8Array(8)], 'irrelevant.las'),
    });
    const spy = vi.spyOn(gatherModule, 'gatherWithheldAwareTerrainCore').mockImplementation(async () => {
      queueMicrotask(() => { rev += 1; });
      return { core: {} as never, sample: {} as never, totalPoints: 1 };
    });
    await runner.run();
    expect(updates).toHaveLength(0);
    spy.mockRestore();
  }, 120_000);
});

describe('the existing analysis cancellation reaches the recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearTerrainCoreCache();
  });

  it('abortAndClearCache aborts the signal handed to gatherWithheldAwareTerrainCore', async () => {
    let capturedSignal: AbortSignal | undefined;
    const { runner } = harness({
      getActiveId: () => 'scan-1',
      getRecoverySource: () => new File([new Uint8Array(8)], 'irrelevant.las'),
    });
    const spy = vi.spyOn(gatherModule, 'gatherWithheldAwareTerrainCore')
      .mockImplementation((_buffer, _name, _params, options) => {
        capturedSignal = options?.signal;
        // Cancel once inside the pending call, the same window a scan close
        // already cancels in.
        queueMicrotask(() => { runner.abortAndClearCache(); });
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      });
    await runner.run();
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal!.aborted).toBe(true);
    spy.mockRestore();
  }, 120_000);
});

describe('an oversized source is refused before it is read', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearTerrainCoreCache();
  });

  function sizedFile(size: number): { file: File; read: ReturnType<typeof vi.fn> } {
    const read = vi.fn(async () => new ArrayBuffer(8));
    const file = { name: 'huge.laz', size, arrayBuffer: read } as unknown as File;
    return { file, read };
  }

  it('a File over the gather ceiling never has arrayBuffer() called and lands "not recorded"', async () => {
    const { file, read } = sizedFile(WITHHELD_GATHER_MAX_SOURCE_BYTES + 1);
    const gatherSpy = vi.spyOn(gatherModule, 'gatherWithheldAwareTerrainCore');
    const { runner, updates, statuses } = harness({
      getActiveId: () => 'scan-1',
      getRecoverySource: () => file,
    });
    await runner.run();
    expect(read).not.toHaveBeenCalled();
    expect(gatherSpy).not.toHaveBeenCalled();
    expect(updates).toHaveLength(1);
    expect(updates[0].dtm.withheldExcluded ?? null).toBeNull();
    expect(statuses.some((s) => s.includes(RECOVERED_STATUS_FRAGMENT))).toBe(false);
  }, 120_000);

  it('the gather ceiling sits inside the whole-file cap', () => {
    expect(WITHHELD_GATHER_MAX_SOURCE_BYTES).toBeLessThanOrEqual(MAX_WHOLE_FILE_BYTES);
  });

  it.each([MAX_WHOLE_FILE_BYTES + 1, 4_000_000_000, 4 * 1024 ** 3])(
    'a %d-byte File over the whole-file cap is never read',
    async (size) => {
      const { file, read } = sizedFile(size);
      const gatherSpy = vi.spyOn(gatherModule, 'gatherWithheldAwareTerrainCore');
      const { runner, updates } = harness({
        getActiveId: () => 'scan-1',
        getRecoverySource: () => file,
      });
      await runner.run();
      expect(read).not.toHaveBeenCalled();
      expect(gatherSpy).not.toHaveBeenCalled();
      expect(updates).toHaveLength(1);
      expect(updates[0].dtm.withheldExcluded ?? null).toBeNull();
    },
    120_000,
  );

  it('a File at the ceiling still takes the recovery path', async () => {
    const { file, read } = sizedFile(WITHHELD_GATHER_MAX_SOURCE_BYTES);
    const gatherSpy = vi.spyOn(gatherModule, 'gatherWithheldAwareTerrainCore').mockResolvedValue(null);
    const { runner } = harness({
      getActiveId: () => 'scan-1',
      getRecoverySource: () => file,
    });
    await runner.run();
    expect(read).toHaveBeenCalledTimes(1);
    expect(gatherSpy).toHaveBeenCalledTimes(1);
  }, 120_000);
});
