/**
 * terrainRequests.test.ts
 *
 * The latest analysis click wins, whichever control it was, whatever order the
 * reads and computations finish in.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TerrainRequests } from '../src/app/terrainRequests';
import { analyseArea, planArea, areaRunFrom, readPlannedArea, type AreaPlan } from '../src/app/areaAnalysis';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { analysePanelDom } from './helpers/areaPanelDom';
import { TERRAIN_RUN_TIMEOUT_MS } from './helpers/terrainRunTimeout';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { POLYGON, buildStockpileCopc, rawChunkDecoder } from './fixtures/copc/stockpileCopc';

vi.mock('../src/ui/DerivedLayersList', () => ({ createDerivedLayersList: () => ({ element: {} }) }));

describe('the order of requests', () => {
  it('refuses an older ticket, stops the request before, and leaves a click that is refused out of it', () => {
    const r = new TerrainRequests();
    const first = r.ticket();
    const whole = r.begin()!;
    expect(r.begin(first)).toBeNull();
    expect(whole.isCurrent()).toBe(true);
    r.ticket(); // a click that could not run
    expect(whole.signal.aborted).toBe(false);
    const next = r.begin()!;
    expect(whole.isCurrent()).toBe(false);
    expect(whole.stoppedBy()).toBe('superseded');
    next.cancel();
    r.clear();
    expect(next.stoppedBy()).toBe('cancelled');
    expect(next.isCurrent()).toBe(true);
  });
  it('stops the current request when its scan goes away', () => {
    const r = new TerrainRequests();
    const a = r.begin()!;
    r.clear();
    expect(a.signal.aborted).toBe(true);
    expect(a.stoppedBy()).toBe('cleared');
  });
});

const UTM = { kind: 'projected', name: 'UTM 13N', epsg: 32613, linearUnitToMetres: 1, linearUnitKnown: true, linearUnit: 'metre' };
const crs = { crsRevision: () => 0, current: () => UTM, context: () => spatialContextFrom(UTM as never) } as never;

async function app() {
  analysePanelDom();
  const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource((await buildStockpileCopc()).buffer), 's.copc.laz');
  const [ox, oy] = cloud.renderOrigin;
  const m = { id: 'm1', kind: 'area', name: 'Polygon 1', closed: true, points: POLYGON.map(([x, y]) => [x - ox, y - oy, 0]) };
  const state = { result: null as AnalyseContoursResult | null, status: '', busy: false, updates: 0 };
  const positions = new Float32Array(900 * 3);
  for (let i = 0; i < 900; i++) positions.set([i % 30, Math.floor(i / 30), Math.sin(i)], i * 3);
  const viewer = {
    gatherTerrainPositions: () => ({ positions, groundIsDerived: true, residentOnly: true, sampled: false, totalPoints: 900, sourceUpAxis: 'z', withheldExcluded: true, withheldExcludedCount: 0 }),
    clouds: () => [], getCloud: () => null, layerProjectOffset: () => null, streamingCloud: cloud, streamingDecoder: rawChunkDecoder,
    measure: { getMeasurements: () => [m] }, hasStreamingCloud: true,
  };
  const panel = {
    isVisible: () => true, setBusy: (b: boolean) => { state.busy = b; }, setStatus: (t: string) => { state.status = t; }, setContourFrame() {},
    resultRef: () => null, setStaleNotice() {}, update: (r: AnalyseContoursResult) => { state.result = r; state.updates++; }, setDerivedLayersList() {}, setContourLayerControls() {},
    element: { prepend: (strip: unknown) => { strips.push(strip); } },
  };
  const strips: unknown[] = [];
  const runner = createTerrainAnalysisRunner({ getViewer: () => viewer as never, getAnalysePanel: () => panel as never, getActiveId: () => 's', crsService: crs });
  // Holds the next node reads until released.
  let release = (): void => {};
  const hold = (): void => {
    const gate = new Promise<void>((r) => { release = r; });
    const orig = cloud.source.readNodeChunk.bind(cloud.source);
    cloud.source.readNodeChunk = async (n, s) => { await gate; return orig(n, s); };
  };
  const toasts: string[] = [];
  // A 2 m grid keeps each run short.
  const quick = { ...runner, runArea: (a: Parameters<typeof runner.runArea>[0]) => runner.runArea({ ...a, coreParams: { ...a.coreParams, cellSizeM: 2 } }) };
  const area = (ticket?: number): Promise<void> => analyseArea('m1', { getViewer: () => viewer as never, crsService: crs, runner: () => quick, showPanel: async () => panel as never, toast: (t) => { toasts.push(t); } }, ticket);
  return { state, runner, area, hold, release: () => release(), toasts, strips, cloud, viewer, panel };
}

describe('the latest click keeps the panel', { timeout: TERRAIN_RUN_TIMEOUT_MS }, () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });

  it('area, then whole scan: the late area read changes nothing', async () => {
    const a = await app();
    a.hold();
    const pending = a.area();
    await a.runner.run();
    const shown = a.state.result;
    expect(shown?.drawnArea).toBeUndefined();
    a.release();
    await pending;
    expect(a.state.result).toBe(shown);
    expect(a.state.updates).toBe(1);
    expect(a.state.status).not.toContain('inside Polygon 1');
    expect(a.toasts).toEqual(['Analysis of Polygon 1 stopped: a newer analysis was started.']);
    expect((await a.runner.buildResultForExport({ intervalM: 1, shapeStyle: 'crisp' })).dtm).toBe(shown!.dtm);
  });

  it('whole scan, then area: the area lands and the run before does not', async () => {
    const a = await app();
    const whole = a.runner.run();
    expect(a.state.busy).toBe(true);
    const area = a.area();
    expect(a.state.busy).toBe(false);
    await Promise.all([whole, area]);
    expect(a.state.result?.drawnArea).toBe(true);
    expect(a.state.updates).toBe(1);
  });

  it('whole scan, then an area that is cancelled: nothing lands and the panel is not left busy', async () => {
    const a = await app();
    a.hold();
    const whole = a.runner.run();
    const area = a.area();
    await vi.waitFor(() => expect(a.strips).toHaveLength(1));
    const strip = a.strips[0] as { children: Array<{ tagName: string; fire(t: string): void }> };
    strip.children.find((c) => c.tagName === 'button')!.fire('click');
    a.release();
    await Promise.all([whole, area]);
    expect(a.state.updates).toBe(0);
    expect(a.state.busy).toBe(false);
    expect(a.toasts).toEqual(['Analysis of Polygon 1 cancelled.']);
  });

  it('rapid clicks on both leave the last', async () => {
    const a = await app();
    const all = [a.area(), a.runner.run(), a.area(), a.area(), a.runner.run(), a.runner.run()];
    await Promise.all(all);
    expect(a.state.result?.drawnArea).toBeUndefined();
    expect(a.state.updates).toBe(1);
    await Promise.all([a.runner.run(), a.runner.run(), a.area(), a.area()]);
    expect(a.state.result?.drawnArea).toBe(true);
    expect(a.state.updates).toBe(2);
    expect(a.state.busy).toBe(false);
  });

  it('an area click whose code arrives after a newer run was clicked is refused', async () => {
    const a = await app();
    const ticket = a.runner.ticket();
    await a.runner.run();
    const shown = a.state.result;
    await a.area(ticket);
    expect(a.state.result).toBe(shown);
    expect(a.toasts).toEqual(['Polygon 1 was not analysed: a newer analysis was started.']);
  });

  it('a newer run while the area is computing keeps the panel too', async () => {
    const a = await app();
    const plan = planArea(a.viewer.measure.getMeasurements()[0] as never, a.viewer as never, crs) as AreaPlan;
    const request = a.runner.beginArea(a.runner.ticket())!;
    const run = areaRunFrom(plan, await readPlannedArea(plan), crs, request.signal);
    const area = a.runner.runArea({ ...run, coreParams: { ...run.coreParams, cellSizeM: 2 }, request });
    await a.runner.run();
    expect(await area).toBe(false);
    expect(a.state.result?.drawnArea).toBeUndefined();
    expect(a.state.updates).toBe(1);
  });

  it('closing the scan stops an area read', async () => {
    const a = await app();
    a.hold();
    const pending = a.area();
    a.runner.abortAndClearCache();
    a.release();
    await pending;
    expect(a.state.updates).toBe(0);
    expect(a.toasts[0]).toMatch(/the scan or its classes changed/);
  });
});
