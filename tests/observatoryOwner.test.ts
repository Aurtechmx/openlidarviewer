/** An Observatory result belongs to the scan it was run on: its frame, its place in the scene and its lifetime. */
import type { AcquisitionStation } from '../src/model/AcquisitionStations';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invalidateObservatoryOverlay } from '../src/lazyChunks';
import { wireFrameChange } from '../src/app/classLegendRefresh';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { getObservatoryRunner, resetObservatoryRunnerForTest, openObservatoryRun } from '../src/app/openObservatoryRun';
import { requestResultReopen, resetResultSignalsForTest, observatorySceneTransform } from '../src/app/results/resultSignals';
import { runObservatoryOverCloud, type ObservatoryCloudInput } from '../src/app/observatoryFromCloud';
import { spatialContextFrom } from '../src/geo/SpatialContext';
const show = vi.hoisted(() => vi.fn());
vi.mock('../src/lazyChunks', async (original) => ({
  ...await original<typeof import('../src/lazyChunks')>(),
  loadObservatoryPanel: async () => ({ openObservatoryPanel: show }),
}));

function station(id: string, start: number, end: number, origin: readonly [number, number, number]): AcquisitionStation {
  return { id, source: 'ptx-block', pose: { worldTranslation: origin, localPositionSource: 'not-applicable' }, recordRange: { start, end }, originStatus: 'DECLARED' };
}
  const positions = new Float32Array([
    5, 0.20, 0.20, 5, 0.21, 0.20, 5, 0.19, 0.20, 5, 0.20, 0.21, 5, 0.20, 0.19,
    2, 0, 0, // a lone near point on roughly the same bearing
  ]);
  const cloud: ObservatoryCloudInput = {
    positions,
    sourceOrigin: [0, 0, 0],
    bounds: () => ({ min: [0, -1, -1], max: [6, 1, 1] }),
    acquisitionStations: {
      kind: 'acquisition-stations',
      stations: [station('station-1', 0, positions.length / 3, [0, 0, 0])],
    },
  };
function service(revisions: number[]) {
  let fn: ((r: null) => void) | null = null;
  let i = 0;
  return {
    subscribe: (f: (r: null) => void) => { fn = f; },
    crsRevision: () => revisions[Math.min(i, revisions.length - 1)],
    fire: () => { i++; fn?.(null); },
  };
}
afterEach(() => { resetObservatoryRunnerForTest(); resetResultSignalsForTest(); show.mockClear(); });
function fixture() {
  const crs = service([1, 2]);
  let active = cloud;
  const options = { filename: 'fixture.ptx', buildTag: 'test', metresPerUnit: 1, voxelEdge: 0.5 };
  const runner = getObservatoryRunner({
    getActiveCloud: () => active,
    getDatasetId: () => active === cloud ? 'a' : 'b',
    getCrsRevision: () => crs.crsRevision()!,
    compute: runObservatoryOverCloud, buildOptions: () => options,
  });
  const state = runner.run();
  if (state.phase !== 'committed' || state.outcome.status !== 'ok') throw new Error('Expected a real run');
  const move = () => { active = { ...cloud, sourceOrigin: [1000,0,0] }; };
  return { crs, runner, state, move, active: () => active };
}

it.each([false, true])('a coordinate system change ends the result, with derived classes: %s', (derived) => {
  const { crs, runner } = fixture();
  const clear = vi.fn();
  runner.setOverlayClear(clear);
  const terrain = createTerrainAnalysisRunner({
    getViewer: () => null as never, getAnalysePanel: () => null as never, getActiveId: () => 'a',
    crsService: { current: () => null, context: () => null } as never,
  });
  wireFrameChange({
    crsService: crs as never, onResolved: () => {}, cancelFullCloudGrade: () => {},
    invalidate: () => derived ? ['a'] : [], noteStale: () => {},
    endLabRuns: () => terrain.endLabRuns(), clearTerrainCache: () => terrain.abortAndClearCache(),
  });
  crs.fire();
  expect(runner.getState().phase).not.toBe('committed');
  expect(clear).toHaveBeenCalled();
});

it('Focus draws the result where its own scan is while another scan is active', async () => {
  const { crs, runner, state, move, active } = fixture();
  const world = [5, 0.2, 0.2] as const;
  const before = observatorySceneTransform()!(world);
  move();
  requestResultReopen('observatory');
  await openObservatoryRun({
    scans: { activeCloud: active, activeId: 'b' }, showAnalyseMode: () => {}, buildTag: 'test',
    overlayHost: () => null, crs: { crsRevision: () => crs.crsRevision()!, context: () => spatialContextFrom(null) },
  }, true);
  expect(runner.getState()).toBe(state);
  expect(show.mock.calls[0]?.[0].worldToLocal(world)).toEqual(before);
});

describe('a scan drawn beside another one', () => {
  const open = (origins: Record<string, readonly [number, number, number]>) => {
    const runner = getObservatoryRunner({
      getActiveCloud: () => cloud, getDatasetId: () => 'a', getCrsRevision: () => 1,
      sceneOriginOf: (id) => origins[id] ?? null,
      compute: runObservatoryOverCloud, buildOptions: () => ({ filename: null, buildTag: 'test', metresPerUnit: 1, voxelEdge: 0.5 }),
    });
    runner.run();
    return runner;
  };

  it('has its result placed where the scan is drawn', () => {
    open({ a: [-100, 0, 0] });
    expect(observatorySceneTransform()!([5, 0, 0])).toEqual([105, 0, 0]);
  });

  it('keeps its result while it stays, and loses it when it moves or closes', () => {
    const origins: Record<string, readonly [number, number, number]> = { a: [-100, 0, 0] };
    const runner = open(origins);
    invalidateObservatoryOverlay(true);
    expect(runner.getState().phase).toBe('committed');
    origins.a = [0, 0, 0];
    invalidateObservatoryOverlay(true);
    expect(runner.getState().phase).toBe('idle');
    runner.run();
    delete origins.a;
    invalidateObservatoryOverlay(true);
    expect(runner.getState().phase).toBe('idle');
  });
});

it.each(['stays', 'was closed'])('Focus computes nothing on the active scan when the scan of the result %s', async (mode) => {
  const origins: Record<string, readonly [number, number, number]> = { a: [0, 0, 0] };
  const compute = vi.fn(runObservatoryOverCloud);
  const runner = getObservatoryRunner({
    getActiveCloud: () => cloud, getDatasetId: () => 'a', getCrsRevision: () => 1, sceneOriginOf: (id) => origins[id] ?? null,
    compute, buildOptions: () => ({ filename: null, buildTag: 'test', metresPerUnit: 1, voxelEdge: 0.5 }),
  });
  runner.run();
  requestResultReopen('observatory');
  const opened = openObservatoryRun({
    scans: { activeCloud: () => cloud, activeId: 'b' }, showAnalyseMode: () => {}, buildTag: 'test',
    overlayHost: () => null, crs: { crsRevision: () => 1, context: () => spatialContextFrom(null) },
  }, true);
  if (mode === 'was closed') {
    delete origins.a;
    invalidateObservatoryOverlay(true);
  }
  await opened;
  expect(compute).toHaveBeenCalledTimes(1);
  expect(runner.getState().phase).toBe(mode === 'stays' ? 'committed' : 'idle');
});
