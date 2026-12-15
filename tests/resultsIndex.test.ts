/**
 * resultsIndex.test.ts
 *
 * The Results shelf's read-only index and the shelf's Focus and Export
 * actions. Each result type appears, updates and disappears with its owner;
 * updates arrive through the owners' own signals with no timer; Focus routes
 * and aims without calling into an analysis, so the owner's result is the
 * same object with the same digest afterwards; a result from another layer
 * says so and never changes the active layer; titles render as text.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import {
  contourSource,
  createResultsIndex,
  dtmAim,
  findingsSource,
  measurementSource,
  signalSources,
  terrainSource,
  type ContourReader,
  type DtmExtent,
  type FindingsReader,
  type MeasurementReader,
  type TerrainReader,
} from '../src/app/results/resultsIndex';
import { createResultsShelf } from '../src/app/results/resultsShelf';
import { LAB_OPEN_FALLBACK_MS, mountResultsShelf, poseAt } from '../src/app/results/resultsShelfMount';
import { createScanService } from '../src/app/ScanService';
import {
  announceObservatoryRunner,
  announceTerrainSurfaces,
  labRun,
  observatoryRunnerView,
  observatorySceneTransform,
  publishLabRun,
  requestResultReopen,
  resetResultSignalsForTest,
  resultReopenPending,
  subscribeResultSignals,
  takeResultReopen,
} from '../src/app/results/resultSignals';
import { SessionFindings } from '../src/render/measure/sessionFindings';

beforeAll(installLiveFakeDom);
beforeEach(() => resetResultSignalsForTest());

type M = ReturnType<MeasurementReader['getMeasurements']>[number];
type Layer = NonNullable<ReturnType<NonNullable<ReturnType<ContourReader['getContourLayers']>>['layerFor']>>;

/** A 3 x 2 grid, 2 m cells, origin (10, 20), every cell covered at 5 m. */
function grid(): DtmExtent {
  return { cols: 3, rows: 2, cellSizeM: 2, originH1: 10, originH2: 20, z: new Float32Array(6).fill(5), coverage: new Uint8Array(6).fill(1) };
}

class FakeTerrain implements TerrainReader {
  ref: ReturnType<TerrainReader['resultRef']> = null;
  private fns = new Set<() => void>();
  resultRef() { return this.ref; }
  subscribeResult(fn: () => void) { this.fns.add(fn); return () => { this.fns.delete(fn); }; }
  set(ref: ReturnType<TerrainReader['resultRef']>) { this.ref = ref; for (const f of [...this.fns]) f(); }
  get listeners() { return this.fns.size; }
}

class FakeRunner implements ContourReader {
  layers = new Map<string, Layer>();
  private fns = new Set<() => void>();
  service: { layerFor(id: string): Layer | undefined } | null = null;
  getContourLayers() { return this.service; }
  subscribeDerivedLayers(fn: () => void) { this.fns.add(fn); return () => { this.fns.delete(fn); }; }
  put(id: string, l: Layer) { this.service ??= { layerFor: (x) => this.layers.get(x) }; this.layers.set(id, l); this.emit(); }
  clear() { this.layers.clear(); this.emit(); }
  emit() { for (const f of [...this.fns]) f(); }
}

class FakeExport implements FindingsReader {
  ledger: SessionFindings | null = null;
  private fns = new Set<() => void>();
  findingsLedger() { return this.ledger; }
  watchFindings(fn: () => void) { this.fns.add(fn); return () => { this.fns.delete(fn); }; }
  build() { this.ledger = new SessionFindings(); this.ledger.subscribe(() => { for (const f of [...this.fns]) f(); }); for (const f of [...this.fns]) f(); }
}

function owners(active: () => string | null = () => 'a') {
  const measurements: M[] = [];
  const measure: MeasurementReader = { getMeasurements: () => measurements };
  const terrain = new FakeTerrain();
  const runner = new FakeRunner();
  const exp = new FakeExport();
  const scanIds = ['a', 'b'];
  let t = 1000;
  const index = createResultsIndex([
    measurementSource(() => measure, (id) => id, active),
    terrainSource(() => terrain),
    contourSource(() => runner, () => scanIds, () => terrain),
    signalSources({ observatory: observatoryRunnerView, observatoryToScene: observatorySceneTransform, lab: labRun, subscribe: subscribeResultSignals }, active, () => null),
    findingsSource(() => exp),
  ], () => (t += 1000));
  index.refresh();
  return { index, measurements, terrain, runner, exp };
}

function fakeObservatory() {
  let state: { phase: string; outcome?: { status: string; record?: { id: string }; domain?: { min: [number, number, number]; max: [number, number, number] } } } = { phase: 'idle' };
  const fns = new Set<() => void>();
  return {
    getState: () => state,
    subscribe: (fn: () => void) => { fns.add(fn); return () => { fns.delete(fn); }; },
    set(s: typeof state) { state = s; for (const f of [...fns]) f(); },
  };
}

describe('results index: one test per owner, pushed with no timer', () => {
  it('measurements appear, update and leave on a sync', () => {
    const o = owners();
    o.measurements.push({ id: 'm1', name: 'Distance 1', points: [[0, 0, 0], [2, 0, 0]] });
    o.index.refresh();
    expect(o.index.entries()[0]).toMatchObject({ type: 'measurement', anchor: [1, 0, 0], route: { mode: 'work', page: 'measure' }, exportProduct: 'measurements', sourceIdentity: 'a' });
    o.measurements[0] = { ...o.measurements[0]!, name: 'Kerb height' };
    o.index.refresh();
    expect(o.index.entries()[0]!.title).toBe('Kerb height');
    o.measurements.length = 0;
    o.index.refresh();
    expect(o.index.entries()).toHaveLength(0);
  });

  it('the terrain result arrives on its own signal and aims at the grid extent', () => {
    vi.useFakeTimers();
    const o = owners();
    o.terrain.set({ result: { dtm: grid() }, scanId: 'a', fresh: true, filename: 'site.laz', sceneUpAxis: 'z' });
    expect(vi.getTimerCount()).toBe(0);
    const e = o.index.entries()[0]!;
    expect(e).toMatchObject({ type: 'terrain', title: 'Terrain surface, site.laz', route: { mode: 'analyse', page: 'terrain' }, exportProduct: 'terrain-dem', status: 'ready' });
    expect(e.anchor).toEqual([12, 21, 5]);
    expect(e.fit).toBeCloseTo(Math.hypot(3, 2));
    o.terrain.set({ ...o.terrain.ref!, fresh: false });
    expect(o.index.entries()[0]!.status).toBe('stale');
    o.terrain.set(null);
    expect(o.index.entries()).toHaveLength(0);
    vi.useRealTimers();
  });

  it('contours arrive once the store exists and leave when it clears', () => {
    const o = owners();
    o.runner.put('a', { name: 'Contours, site.laz', visible: true, sourceScanIds: ['a'], bounds: [0, 0, 0, 10, 10, 2] });
    expect(o.index.entries()[0]).toMatchObject({ type: 'contours', anchor: [5, 5, 1], exportProduct: 'contours' });
    o.runner.put('a', { name: 'Contours, site.laz', visible: false, sourceScanIds: ['a'], bounds: null });
    expect(o.index.entries()[0]!.status).toBe('hidden');
    o.runner.clear();
    expect(o.index.entries()).toHaveLength(0);
  });

  it('contours read out of date while the terrain result they came from is', () => {
    const o = owners();
    o.terrain.set({ result: { dtm: grid() }, scanId: 'a', fresh: true, filename: 'site.laz', sceneUpAxis: 'z' });
    o.runner.put('a', { name: 'Contours', visible: true, sourceScanIds: ['a'], bounds: null });
    o.runner.put('b', { name: 'Contours, b', visible: true, sourceScanIds: ['b'], bounds: null });
    const status = (id: string) => o.index.entries().find((e) => e.id === id)!.status;
    expect(status('contours:a')).toBe('ready');
    o.terrain.set({ ...o.terrain.ref!, fresh: false });
    expect(status('contours:a')).toBe('stale');
    // Another scan's layer was not drawn from this result.
    expect(status('contours:b')).toBe('ready');
    o.terrain.set({ ...o.terrain.ref!, fresh: true });
    expect(status('contours:a')).toBe('ready');
  });

  it('a terrain run again, or contours drawn again, take the new run time', () => {
    const o = owners();
    o.terrain.set({ result: { dtm: grid() }, scanId: 'a', fresh: true, filename: null, sceneUpAxis: 'z' });
    o.runner.put('a', { name: 'Contours', visible: true, sourceScanIds: ['a'], bounds: null, generation: 1 });
    const at = (id: string) => o.index.entries().find((e) => e.id === id)!.createdAt;
    const terrainAt = at('terrain:a');
    const contoursAt = at('contours:a');
    // Same result, new freshness or visibility: the time stays.
    o.terrain.set({ ...o.terrain.ref!, fresh: false });
    o.runner.put('a', { name: 'Contours', visible: false, sourceScanIds: ['a'], bounds: null, generation: 1 });
    expect(at('terrain:a')).toBe(terrainAt);
    expect(at('contours:a')).toBe(contoursAt);
    o.terrain.set({ result: { dtm: grid() }, scanId: 'a', fresh: true, filename: null, sceneUpAxis: 'z' });
    expect(at('terrain:a')).toBeGreaterThan(terrainAt);
    o.runner.put('a', { name: 'Contours', visible: true, sourceScanIds: ['a'], bounds: null, generation: 2 });
    expect(at('contours:a')).toBeGreaterThan(contoursAt);
    expect(o.index.entries()[0]!.id).toBe('contours:a');
  });

  it('a Flow Pulse or Terrain Access re-run under the same id takes the new run time', () => {
    const o = owners();
    const at = (id: string) => o.index.entries().find((e) => e.id === id)!.createdAt;
    for (const kind of ['flow-pulse', 'terrain-access'] as const) {
      const first = { layerId: 'a', filename: 'a.laz', outcome: { run: 1 } };
      publishLabRun(kind, first);
      const firstAt = at(`${kind}:a`);
      // The same run published again keeps its time.
      publishLabRun(kind, { ...first });
      expect(at(`${kind}:a`)).toBe(firstAt);
      // A re-run publishes a new outcome under the same id, with no null between.
      publishLabRun(kind, { layerId: 'a', filename: 'a.laz', outcome: { run: 2 } });
      expect(at(`${kind}:a`)).toBeGreaterThan(firstAt);
    }
  });

  it('an Observatory run arrives when the runner commits and leaves when it resets', () => {
    const o = owners();
    const obs = fakeObservatory();
    announceObservatoryRunner(obs);
    expect(o.index.entries()).toHaveLength(0);
    obs.set({ phase: 'committed', outcome: { status: 'ok', record: { id: 'run-1' } } });
    expect(o.index.entries()[0]).toMatchObject({ id: 'observatory:run-1', route: { mode: 'analyse', page: 'observatory' }, sourceIdentity: 'a' });
    obs.set({ phase: 'idle' });
    expect(o.index.entries()).toHaveLength(0);
  });

  it('an Observatory run aims through the overlay transform', () => {
    const o = owners();
    const obs = fakeObservatory();
    // The overlay's world-to-local: subtract the cloud's source origin.
    const origin = [1000, 2000, 100] as const;
    let committed = false;
    announceObservatoryRunner(obs, () => (committed ? (p) => [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]] : null));
    committed = true;
    obs.set({ phase: 'committed', outcome: { status: 'ok', record: { id: 'run-2' }, domain: { min: [1000, 2000, 100], max: [1010, 2020, 104] } } });
    const e = o.index.entries()[0]!;
    expect(e.anchor).toEqual([5, 10, 2]);
    expect(e.fit).toBeCloseTo(Math.hypot(10, 20, 4) / 2);
    expect(e.exportProduct).toBeUndefined();
  });

  it('Flow Pulse and Terrain Access runs arrive when published and leave on invalidation', () => {
    const o = owners();
    const outcome = { ok: true };
    publishLabRun('flow-pulse', { outcome, layerId: 'a', filename: 'site.laz' });
    publishLabRun('terrain-access', { outcome: { ok: true }, layerId: 'a', filename: null });
    const types = o.index.entries().map((e) => e.type).sort();
    expect(types).toEqual(['flow-pulse', 'terrain-access']);
    expect(o.index.entries().find((e) => e.type === 'flow-pulse')).toMatchObject({ title: 'Flow Pulse run, site.laz', route: { mode: 'analyse', page: 'flow-pulse' } });
    expect(labRun('flow-pulse')!.outcome).toBe(outcome);
    publishLabRun('flow-pulse', null);
    publishLabRun('terrain-access', null);
    expect(o.index.entries()).toHaveLength(0);
  });

  it('findings arrive once the ledger is built and follow its changes', () => {
    const o = owners();
    o.exp.build();
    o.exp.ledger!.retarget('a');
    o.exp.ledger!.add({ label: 'Stockpile volume', value: 12.5, unit: 'm³' });
    expect(o.index.entries()[0]).toMatchObject({ type: 'finding', title: 'Stockpile volume, 12.5 m³', sourceIdentity: 'a', route: { mode: 'output', page: null }, exportProduct: 'findings' });
    const id = o.index.entries()[0]!.id;
    o.exp.ledger!.add({ label: 'Area', value: 3, unit: 'm²' });
    expect(o.index.entries().map((e) => e.id)).toContain(id);
    o.exp.ledger!.clear();
    expect(o.index.entries()).toHaveLength(0);
  });

  it('empties when the scan closes', () => {
    const o = owners();
    o.measurements.push({ id: 'm1', name: 'Distance 1', points: [] });
    o.terrain.set({ result: { dtm: grid() }, scanId: 'a', fresh: true, filename: null, sceneUpAxis: 'z' });
    o.runner.put('a', { name: 'Contours', visible: true, sourceScanIds: ['a'], bounds: null });
    publishLabRun('flow-pulse', { outcome: {}, layerId: 'a', filename: null });
    o.index.refresh();
    expect(o.index.entries()).toHaveLength(4);
    o.measurements.length = 0;
    o.terrain.set(null);
    o.runner.clear();
    publishLabRun('flow-pulse', null);
    expect(o.index.entries()).toHaveLength(0);
  });

  it('holds references and display fields only', () => {
    const o = owners();
    o.terrain.set({ result: { dtm: grid() }, scanId: 'a', fresh: true, filename: 'x.laz', sceneUpAxis: 'z' });
    expect(Object.keys(o.index.entries()[0]!).sort()).toEqual(
      ['anchor', 'createdAt', 'exportProduct', 'fit', 'id', 'route', 'sourceIdentity', 'status', 'title', 'type'],
    );
  });

  it('subscribes once per owner and lets go on dispose', () => {
    const o = owners();
    o.index.refresh();
    o.index.refresh();
    expect(o.terrain.listeners).toBe(1);
    o.index.dispose();
    expect(o.terrain.listeners).toBe(0);
  });

  it('maps a stable owner to its layer and stamps the active layer when there is none', () => {
    const ms: M[] = [
      { id: 'm1', name: 'Owned', points: [], owner: { layerId: 'stable-b' } },
      { id: 'm2', name: 'Unowned', points: [] },
    ];
    let active = 'a';
    const index = createResultsIndex([measurementSource(
      () => ({ getMeasurements: () => ms }),
      (stable) => (stable === 'stable-b' ? 'b' : null),
      () => active,
    )]);
    index.refresh();
    active = 'b';
    index.refresh();
    const by = (t: string) => index.entries().find((e) => e.title === t)!.sourceIdentity;
    expect(by('Owned')).toBe('b');
    expect(by('Unowned')).toBe('a');
  });

  it('survives an owner that throws mid-teardown', () => {
    const index = createResultsIndex([{ list: () => { throw new Error('gone'); } }]);
    expect(() => index.refresh()).not.toThrow();
    expect(index.entries()).toHaveLength(0);
  });

  it('places a Y-up grid the way the overlays do', () => {
    expect(dtmAim(grid(), 'y')!.anchor).toEqual([12, 5, -21]);
  });
});

describe('results shelf actions', () => {
  function shelfFor(active: string | null) {
    const o = owners(() => 'a');
    const result = { dtm: grid(), digest: 'sha256:abc' };
    o.terrain.set({ result, scanId: 'a', fresh: true, filename: 'north.laz', sceneUpAxis: 'z' });
    o.measurements.push({ id: 'm1', name: '<img src=x onerror=alert(1)>', points: [[4, 4, 4]], owner: { layerId: 'a' } });
    o.index.refresh();
    const navigate = vi.fn();
    const aim = vi.fn();
    const exportTo = vi.fn(() => true);
    const shelf = createResultsShelf({
      index: o.index,
      navigate,
      aim,
      exportTo,
      activeLayerId: () => active,
      layerName: (id) => (id === 'a' ? 'north.laz' : 'south.laz'),
    });
    return { o, shelf, navigate, aim, exportTo, result };
  }

  it('routes to the owning page and aims without recomputing', () => {
    const s = shelfFor('a');
    const before = JSON.stringify({ ...s.result, dtm: { ...s.result.dtm, z: Array.from(s.result.dtm.z) } });
    const ref = s.result;
    expect(s.shelf.focusResult('measurement:m1')).toBe(true);
    expect(s.navigate).toHaveBeenCalledWith({ mode: 'work', page: 'measure' });
    expect(s.aim).toHaveBeenCalledWith([4, 4, 4], null);
    expect(s.shelf.focusResult('terrain:a')).toBe(true);
    expect(s.navigate).toHaveBeenLastCalledWith({ mode: 'analyse', page: 'terrain' });
    expect(s.aim).toHaveBeenLastCalledWith([12, 21, 5], expect.closeTo(Math.hypot(3, 2)));
    expect(JSON.stringify({ ...s.result, dtm: { ...s.result.dtm, z: Array.from(s.result.dtm.z) } })).toBe(before);
    expect(s.o.terrain.ref!.result).toBe(ref);
  });

  it('Export hands the product to the Export mode', () => {
    const s = shelfFor('a');
    const root = s.shelf.element as unknown as FakeEl;
    root.find((e) => e.dataset.resultId === 'terrain:a')!.find((e) => e.hasClass('olv-results-export'))!.fire('click');
    expect(s.exportTo).toHaveBeenCalledWith('terrain-dem');
    expect(root.find((e) => e.hasClass('olv-results-live'))!.ownText).toBe('Export opened with Terrain surface, north.laz selected.');
  });

  it('a profile row opens the Profile Workbench, and says when it cannot', () => {
    const o = owners(() => 'a');
    o.measurements.push({ id: 'p1', name: 'Profile 1', kind: 'profile', points: [[0, 0, 0], [1, 0, 0]], owner: { layerId: 'a' } });
    o.measurements.push({ id: 'd1', name: 'Distance 1', kind: 'distance', points: [[0, 0, 0], [1, 0, 0]], owner: { layerId: 'a' } });
    o.index.refresh();
    let ok = true;
    const openWorkbench = vi.fn(() => ok);
    const shelf = createResultsShelf({
      index: o.index, navigate: vi.fn(), aim: vi.fn(), exportTo: vi.fn(() => true),
      activeLayerId: () => 'a', layerName: () => 'north.laz', openWorkbench,
    });
    const root = shelf.element as unknown as FakeEl;
    const button = (id: string) => root.find((e) => e.dataset.resultId === id)!.find((e) => e.hasClass('olv-results-workbench'));
    expect(button('measurement:d1')).toBeUndefined();
    const wb = button('measurement:p1')!;
    expect(wb.getAttribute('aria-label')).toBe('Workbench: Profile 1');
    wb.fire('click');
    expect(openWorkbench).toHaveBeenCalledWith('p1');
    const live = root.find((e) => e.hasClass('olv-results-live'))!;
    expect(live.ownText).toBe('Opening Profile 1 in the Profile Workbench.');
    ok = false;
    wb.fire('click');
    expect(live.ownText).toBe('Profile 1 cannot open in the Profile Workbench: it has no chart. Its row on the Measure page says why.');
  });

  function exportShelf(over: Partial<Parameters<typeof createResultsShelf>[0]> = {}) {
    const o = owners(() => 'a');
    for (const n of [1, 2]) o.measurements.push({ id: `p${n}`, name: `Profile ${n}`, kind: 'profile', points: [[0, 0, 0], [1, 0, 0]], owner: { layerId: 'a' } });
    o.measurements.push({ id: 'd1', name: 'Distance 1', kind: 'distance', points: [[0, 0, 0], [1, 0, 0]], owner: { layerId: 'a' } });
    o.index.refresh();
    const exportProfile = vi.fn(async (_id: string) => {});
    const exportTo = vi.fn(() => true);
    const notify = vi.fn();
    const shelf = createResultsShelf({
      index: o.index, navigate: vi.fn(), aim: vi.fn(), exportTo, exportProfile, notify,
      activeLayerId: () => 'a', layerName: (id) => ({ a: 'north.laz', b: 'south.laz' })[id] ?? null, ...over,
    });
    const root = shelf.element as unknown as FakeEl;
    const button = (id: string) => root.find((e) => e.dataset.resultId === id)!.find((e) => e.hasClass('olv-results-export'));
    const live = () => root.find((e) => e.hasClass('olv-results-live'))!.ownText;
    return { o, root, button, live, exportProfile, exportTo, notify };
  }

  it('Export on the second of two profiles opens that profile, not the collection', async () => {
    const s = exportShelf();
    const btn = s.button('measurement:p2')!;
    expect(btn.getAttribute('aria-label')).toBe('Export Profile 2 as PDF');
    btn.fire('click');
    await Promise.resolve();
    expect(s.exportProfile.mock.calls).toEqual([['p2']]);
    expect(s.exportTo).not.toHaveBeenCalled();
    expect(s.live()).toBe('Opening the PDF export of Profile 2.');
  });

  it('a second press while the dialog is open does nothing, and a later one opens again', async () => {
    let close!: () => void;
    const exportProfile = vi.fn(() => new Promise<void>((r) => { close = r; }));
    const s = exportShelf({ exportProfile });
    s.button('measurement:p1')!.fire('click');
    s.button('measurement:p2')!.fire('click');
    expect(exportProfile.mock.calls).toEqual([['p1']]);
    close();
    await new Promise((r) => setTimeout(r));
    s.button('measurement:p2')!.fire('click');
    expect(exportProfile).toHaveBeenLastCalledWith('p2');
  });

  it('other measurements export together, from a control that says so', () => {
    const s = exportShelf();
    expect(s.button('measurement:d1')).toBeUndefined();
    const all = s.root.find((e) => e.hasClass('olv-results-export-all'))!;
    expect(all.getAttribute('aria-label')).toBe('Export all measurements');
    all.fire('click');
    expect(s.exportTo).toHaveBeenCalledWith('measurements');
    expect(s.exportProfile).not.toHaveBeenCalled();
    expect(s.live()).toBe('Export opened with all measurements selected.');
  });

  it('a profile deleted since the list was drawn is refused, and no neighbour is exported', () => {
    const s = exportShelf();
    const btn = s.button('measurement:p2')!;
    s.o.measurements.splice(1, 1);
    btn.fire('click');
    expect(s.exportProfile).not.toHaveBeenCalled();
    expect(s.notify).toHaveBeenCalledWith('Profile 2 is no longer available, so it was not exported.');
  });

  it('a profile of a closed or hidden scan is refused with the reason', () => {
    const closed = exportShelf({ activeLayerId: () => 'b', layerName: (id) => (id === 'b' ? 'south.laz' : null) });
    closed.button('measurement:p2')!.fire('click');
    expect(closed.exportProfile).not.toHaveBeenCalled();
    expect(closed.notify).toHaveBeenCalledWith(expect.stringContaining('the scan it was made on is closed'));
    const hidden = exportShelf({ layerHidden: (id) => id === 'a' });
    hidden.button('measurement:p2')!.fire('click');
    expect(hidden.exportProfile).not.toHaveBeenCalled();
    expect(hidden.notify).toHaveBeenCalledWith(expect.stringContaining('north.laz is hidden'));
  });

  it('a profile of another open scan still exports: its dialog names that scan', () => {
    const s = exportShelf({ activeLayerId: () => 'b' });
    s.button('measurement:p2')!.fire('click');
    expect(s.exportProfile).toHaveBeenCalledWith('p2');
  });

  it('passes on the reason the export gives, and says when it could not open', async () => {
    const refused = exportShelf({ exportProfile: () => Promise.reject(Object.assign(new Error('Not exported: why.'), { name: 'ProfileExportRefusal' })) });
    refused.button('measurement:p1')!.fire('click');
    await new Promise((r) => setTimeout(r));
    expect(refused.notify).toHaveBeenCalledWith('Profile 1: Not exported: why.');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = exportShelf({ exportProfile: () => Promise.reject(new Error('chunk')) });
    failed.button('measurement:p1')!.fire('click');
    await new Promise((r) => setTimeout(r));
    log.mockRestore();
    expect(failed.notify).toHaveBeenCalledWith(expect.stringMatching(/^The export of Profile 1 did not open\. /));
  });

  it('through the mount, only a profile with a chart reaches the export, and its scan must be shown', async () => {
    installLiveFakeDom();
    const ms = ['p1', 'p2'].map((id) => ({ id, name: id, kind: 'profile', points: [] }));
    let shown = true;
    let active = 'a';
    let open = ['a'];
    const exportProfile = vi.fn(async (_id: string) => {});
    const notify = vi.fn();
    const mounted = mountResultsShelf({
      viewer: {
        measure: { getMeasurements: () => ms, getSummaries: () => [{ id: 'p1' }, { id: 'p2', profileChart: [1, 2] }] },
        clouds: () => open, isCloudVisible: () => shown, getCloud: (id) => (open.includes(id) ? { name: `${id}.laz` } : undefined),
        getCameraPose: () => ({ position: [0, 0, 1], target: [0, 0, 0] }), applyCameraPose: vi.fn(),
      },
      identity: { stableIdFor: (id) => id },
      scans: { activeExportTargetId: () => active, onActiveChange: () => () => {} },
      terrainRunner: new FakeRunner(),
    }, () => null, null, vi.fn(), undefined, undefined, exportProfile, notify);
    const press = async (id: string) => {
      (mounted.element as unknown as FakeEl).find((e) => e.dataset.resultId === `measurement:${id}`)!.find((e) => e.hasClass('olv-results-export'))!.fire('click');
      await new Promise((r) => setTimeout(r));
    };
    await press('p1');
    expect(exportProfile).not.toHaveBeenCalled();
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('it has no chart'));
    await press('p2');
    expect(exportProfile.mock.calls).toEqual([['p2']]);
    shown = false;
    await press('p2');
    expect(exportProfile).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('a.laz is hidden'));
    // The scan was only the active one when the profile was drawn, so closing it withholds nothing.
    shown = true;
    active = 'b';
    open = ['b'];
    await press('p2');
    expect(exportProfile).toHaveBeenCalledTimes(2);
    mounted.dispose();
  });

  it('a terrain result of another scan, or a hidden contour layer, is refused', () => {
    const s = shelfFor('b');
    const root = s.shelf.element as unknown as FakeEl;
    root.find((e) => e.dataset.resultId === 'terrain:a')!.find((e) => e.hasClass('olv-results-export'))!.fire('click');
    expect(s.exportTo).not.toHaveBeenCalled();
    expect(root.find((e) => e.hasClass('olv-results-live'))!.ownText).toContain('it is from north.laz. Make that scan active');
    const c = exportShelf();
    c.o.runner.put('a', { name: 'Contours', visible: false, sourceScanIds: ['a'], bounds: null });
    c.button('contours:a')!.fire('click');
    expect(c.exportTo).not.toHaveBeenCalled();
    expect(c.notify).toHaveBeenCalledWith('Contours is hidden. Show it, then export again.');
  });

  it('names another source and leaves the active layer alone', () => {
    const s = shelfFor('b');
    const root = s.shelf.element as unknown as FakeEl;
    const row = root.find((e) => e.dataset.resultId === 'terrain:a')!;
    expect(row.hasClass('is-other-source')).toBe(true);
    expect(row.textContent).toContain('From north.laz');
    s.shelf.focusResult('terrain:a');
    const live = root.find((e) => e.hasClass('olv-results-live'))!;
    expect(live.ownText).toBe('Showing Terrain surface, north.laz from north.laz. The active layer is unchanged.');
  });

  it('moves the other-layer note when the active layer changes', () => {
    let active = 'a';
    const o = owners();
    o.terrain.set({ result: { dtm: grid() }, scanId: 'a', fresh: true, filename: 'north.laz', sceneUpAxis: 'z' });
    const shelf = createResultsShelf({ index: o.index, navigate: vi.fn(), aim: vi.fn(), exportTo: vi.fn(() => true), activeLayerId: () => active, layerName: () => 'north.laz' });
    const row = () => (shelf.element as unknown as FakeEl).find((e) => e.dataset.resultId === 'terrain:a')!;
    expect(row().hasClass('is-other-source')).toBe(false);
    active = 'b';
    shelf.sync();
    expect(row().hasClass('is-other-source')).toBe(true);
  });

  it('re-renders the other-layer notes on the active-layer signal', () => {
    installLiveFakeDom();
    const context = { scan: { activeId: 'a' } } as unknown as Parameters<typeof createScanService>[0]['context'];
    const scans = createScanService({ getViewer: () => ({ streamingCloud: null }) as never, context });
    const terrain = Object.assign(new FakeTerrain(), {
      exportProductStatus: () => ({ ready: true, reason: '' }),
      exportProduct: () => ({ ok: true as const }),
    });
    terrain.ref = { result: { dtm: grid() }, scanId: 'a', fresh: true, filename: 'north.laz', sceneUpAxis: 'z' };
    const pose = { position: [0, 0, 10] as [number, number, number], target: [0, 0, 0] as [number, number, number] };
    const mounted = mountResultsShelf({
      viewer: { measure: { getMeasurements: () => [] }, clouds: () => ['a', 'b'], getCloud: (id) => ({ name: `${id}.laz` }), getCameraPose: () => pose, applyCameraPose: vi.fn() },
      identity: { stableIdFor: (id) => id },
      scans,
      terrainRunner: new FakeRunner(),
    }, () => terrain, null, vi.fn());
    const row = () => (mounted.element as unknown as FakeEl).find((e) => e.dataset.resultId === 'terrain:a')!;
    expect(row().hasClass('is-other-source')).toBe(false);
    scans.setActive('b');
    expect(row().hasClass('is-other-source')).toBe(true);
    expect(row().textContent).toContain('From a.laz');
    scans.setActive('a');
    expect(row().hasClass('is-other-source')).toBe(false);
  });

  it('the active-layer signal fires on a streaming attach and detach', () => {
    const viewer = { streamingCloud: null as { id: string } | null };
    const context = { scan: { activeId: 'a' } } as unknown as Parameters<typeof createScanService>[0]['context'];
    const scans = createScanService({ getViewer: () => viewer as never, context });
    const fn = vi.fn();
    scans.onActiveChange(fn);
    // A streaming open attaches first, then retires the static layers.
    viewer.streamingCloud = { id: 'stream-1' };
    scans.clearIf('a');
    expect(scans.activeExportTargetId()).toBe('stream-1');
    expect(fn).toHaveBeenCalledTimes(1);
    // Streaming to streaming, with no static layer to clear.
    viewer.streamingCloud = { id: 'stream-2' };
    scans.syncActive();
    expect(fn).toHaveBeenCalledTimes(2);
    scans.syncActive();
    expect(fn).toHaveBeenCalledTimes(2);
    // Close: the detach alone changes the identity.
    viewer.streamingCloud = null;
    scans.syncActive();
    expect(fn).toHaveBeenCalledTimes(3);
    expect(scans.activeExportTargetId()).toBeNull();
  });

  it('renders titles as text and shows the count', () => {
    const s = shelfFor('a');
    const root = s.shelf.element as unknown as FakeEl;
    const title = root.find((e) => e.hasClass('olv-results-title') && e.ownText.startsWith('<img'))!;
    expect(title.children).toHaveLength(0);
    expect(root.find((e) => e.hasClass('olv-results-count'))!.ownText).toBe('2');
    const toggle = root.find((e) => e.hasClass('olv-results-toggle'))!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    s.shelf.setExpanded(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const groups = root.findAll((e) => e.hasClass('olv-results-group')).map((g) => g.ownText);
    expect(groups).toEqual(['Measurements', 'Terrain']);
  });

  it('keeps the viewing distance, or fits a radius', () => {
    expect(poseAt({ position: [10, 0, 5], target: [0, 0, 0] }, [1, 2, 3]))
      .toEqual({ position: [11, 2, 8], target: [1, 2, 3] });
    const fitted = poseAt({ position: [10, 0, 0], target: [0, 0, 0] }, [1, 2, 3], 5);
    expect(fitted.position).toEqual([13, 2, 3]);
  });
});

describe('shelf Focus on a lab or Observatory result opens its modal', () => {
  function mountWith(runAction: (id: string) => void, notify?: (message: string) => void) {
    installLiveFakeDom();
    resetResultSignalsForTest();
    const context = { scan: { activeId: 'a' } } as unknown as Parameters<typeof createScanService>[0]['context'];
    const scans = createScanService({ getViewer: () => ({ streamingCloud: null }) as never, context });
    const pose = { position: [0, 0, 10] as [number, number, number], target: [0, 0, 0] as [number, number, number] };
    const navigate = vi.fn();
    const mounted = mountResultsShelf({
      viewer: { measure: { getMeasurements: () => [] }, clouds: () => ['a'], getCloud: (id) => ({ name: `${id}.laz` }), getCameraPose: () => pose, applyCameraPose: vi.fn() },
      identity: { stableIdFor: (id) => id },
      scans,
      terrainRunner: new FakeRunner(),
    }, () => null, null, navigate, runAction, undefined, undefined, notify);
    return { mounted, navigate };
  }

  it('runs the lab action with a reopen request and does not route', () => {
    const outcome = { ok: true };
    const seen: Array<[string, boolean]> = [];
    const { mounted, navigate } = mountWith((id) => { seen.push([id, resultReopenPending('flow-pulse')]); });
    publishLabRun('flow-pulse', { outcome, layerId: 'a', filename: 'a.laz' });
    mounted.refresh();
    expect(mounted.focusResult('flow-pulse:a')).toBe(true);
    expect(seen).toEqual([['analyse.flowPulse', true]]);
    expect(navigate).not.toHaveBeenCalled();
    // The modal takes the request when it opens; the kept run is the same object.
    expect(takeResultReopen('flow-pulse')).toBe(true);
    expect(labRun('flow-pulse')!.outcome).toBe(outcome);
  });

  it('opens the Observatory without a rerun request left behind', () => {
    const ids: string[] = [];
    const { mounted } = mountWith((id) => { ids.push(id); expect(takeResultReopen('observatory')).toBe(true); });
    const obs = fakeObservatory();
    announceObservatoryRunner(obs);
    obs.set({ phase: 'committed', outcome: { status: 'ok', record: { id: 'r1' } } });
    mounted.refresh();
    expect(mounted.focusResult('observatory:r1')).toBe(true);
    expect(ids).toEqual(['analyse.observatory']);
    expect(resultReopenPending('observatory')).toBe(false);
  });

  it('falls back to the lab page route when the lab never opens', () => {
    vi.useFakeTimers();
    try {
      const { mounted, navigate } = mountWith(() => { /* the lab chunk failed: nothing takes the request */ });
      publishLabRun('terrain-access', { outcome: { ok: true }, layerId: 'a', filename: null });
      mounted.refresh();
      mounted.focusResult('terrain-access:a');
      expect(navigate).not.toHaveBeenCalled();
      vi.advanceTimersByTime(LAB_OPEN_FALLBACK_MS);
      expect(navigate).toHaveBeenCalledWith({ mode: 'analyse', page: 'terrain-access' });
      // The request stays for a chunk that loads late.
      expect(resultReopenPending('terrain-access')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a modal chunk that loads after the fallback still reopens the kept run', () => {
    vi.useFakeTimers();
    try {
      let late: boolean | null = null;
      // The lab chunk resolves after the fallback window: the modal then asks
      // whether to reuse its run.
      const { mounted, navigate } = mountWith(() => {
        setTimeout(() => { late = takeResultReopen('flow-pulse'); }, LAB_OPEN_FALLBACK_MS + 4_000);
      });
      publishLabRun('flow-pulse', { outcome: { ok: true }, layerId: 'a', filename: null });
      mounted.refresh();
      mounted.focusResult('flow-pulse:a');
      vi.advanceTimersByTime(LAB_OPEN_FALLBACK_MS);
      expect(navigate).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(4_000);
      expect(late).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a modal that takes the request cancels the fallback timer', () => {
    vi.useFakeTimers();
    try {
      const { mounted, navigate } = mountWith(() => { takeResultReopen('terrain-access'); });
      publishLabRun('terrain-access', { outcome: { ok: true }, layerId: 'a', filename: null });
      mounted.refresh();
      mounted.focusResult('terrain-access:a');
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(LAB_OPEN_FALLBACK_MS);
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('dispose cancels a pending fallback and drops the toggle listener', () => {
    vi.useFakeTimers();
    try {
      const { mounted, navigate } = mountWith(() => { /* never opens */ });
      publishLabRun('terrain-access', { outcome: { ok: true }, layerId: 'a', filename: null });
      mounted.refresh();
      const toggle = (mounted.element as unknown as FakeEl).find((e) => e.hasClass('olv-results-toggle'))!;
      const before = toggle.listenerCount('click');
      mounted.focusResult('terrain-access:a');
      mounted.dispose();
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(LAB_OPEN_FALLBACK_MS);
      expect(navigate).not.toHaveBeenCalled();
      expect(toggle.listenerCount('click')).toBe(before - 1);
    } finally {
      vi.useRealTimers();
    }
  });

  for (const [kind, title] of [['flow-pulse', 'Flow Pulse run, b.laz'], ['terrain-access', 'Terrain Access route, b.laz']] as const) {
    it(`a ${kind} run from another scan runs nothing, keeps the run and names the scan to make active`, () => {
      vi.useFakeTimers();
      try {
        const ids: string[] = [];
        const { mounted, navigate } = mountWith((id) => { ids.push(id); });
        const outcome = { ok: true };
        publishLabRun(kind, { outcome, layerId: 'b', filename: 'b.laz' });
        mounted.refresh();
        expect(mounted.focusResult(`${kind}:b`)).toBe(true);
        vi.advanceTimersByTime(LAB_OPEN_FALLBACK_MS);
        expect(ids).toEqual([]);
        expect(navigate).not.toHaveBeenCalled();
        expect(resultReopenPending(kind)).toBe(false);
        expect(labRun(kind)!.outcome).toBe(outcome);
        const live = (mounted.element as unknown as FakeEl).find((e) => e.hasClass('olv-results-live'))!;
        expect(live.ownText).toBe(`${title} was not opened: it is from b.laz. Make that scan active, then press Focus again.`);
      } finally {
        vi.useRealTimers();
      }
    });
  }

  for (const [kind, title] of [['flow-pulse', 'Flow Pulse run, a.laz'], ['terrain-access', 'Terrain Access route, a.laz']] as const) {
    it(`an out-of-date ${kind} run from the active scan says terrain runs again, not that the run is shown`, () => {
      const ids: string[] = [];
      const notify = vi.fn();
      const { mounted } = mountWith((id) => { ids.push(id); }, notify);
      const surface = {};
      // The clip box moved: the result the run was built on is held but out of date.
      announceTerrainSurfaces(() => ({ held: surface, current: null }));
      publishLabRun(kind, { outcome: { ok: true }, layerId: 'a', filename: 'a.laz', surface });
      mounted.refresh();
      expect(mounted.focusResult(`${kind}:a`)).toBe(true);
      expect(ids).toHaveLength(1);
      const live = (mounted.element as unknown as FakeEl).find((e) => e.hasClass('olv-results-live'))!;
      expect(live.ownText).toBe(`${title} is out of date. Terrain analysis runs again on the Terrain page.`);
      // Sighted users see it too: the same text goes to the app toast.
      expect(notify).toHaveBeenCalledWith(`${title} is out of date. Terrain analysis runs again on the Terrain page.`);
      mounted.dispose();
    });
  }

  it('a current lab run from the active scan is announced as shown', () => {
    const { mounted } = mountWith(() => {});
    const surface = {};
    announceTerrainSurfaces(() => ({ held: surface, current: surface }));
    publishLabRun('flow-pulse', { outcome: { ok: true }, layerId: 'a', filename: 'a.laz', surface });
    mounted.refresh();
    mounted.focusResult('flow-pulse:a');
    const live = (mounted.element as unknown as FakeEl).find((e) => e.hasClass('olv-results-live'))!;
    expect(live.ownText).toBe('Showing Flow Pulse run, a.laz.');
    mounted.dispose();
  });

  it('a request is taken once', () => {
    resetResultSignalsForTest();
    requestResultReopen('observatory');
    expect(takeResultReopen('observatory')).toBe(true);
    expect(takeResultReopen('observatory')).toBe(false);
  });
});

describe('Export terrain lane follows the active scan', () => {
  it('re-renders the lane when the active scan changes, so a button disabled for another scan comes back', () => {
    installLiveFakeDom();
    const context = { scan: { activeId: 'a' } } as unknown as Parameters<typeof createScanService>[0]['context'];
    const scans = createScanService({ getViewer: () => ({ streamingCloud: null }) as never, context });
    const terrain = Object.assign(new FakeTerrain(), {
      exportProductStatus: () => (scans.activeId === 'a'
        ? { ready: true, reason: '' }
        : { ready: false, reason: 'different scan' }),
      exportProduct: () => ({ ok: true as const }),
    });
    terrain.ref = { result: { dtm: grid() }, scanId: 'a', fresh: true, filename: 'north.laz', sceneUpAxis: 'z' };
    const seen: string[] = [];
    const exportPanel = {
      element: new FakeEl('div') as unknown as HTMLElement,
      select: () => true,
      findingsCount: () => 0,
      setTerrainExports: (lane: { status?: (k: 'contours') => { ready: boolean } } | null) => {
        if (lane?.status) seen.push(lane.status('contours').ready ? 'ready' : 'refused');
      },
    };
    mountResultsShelf({
      viewer: { measure: { getMeasurements: () => [] }, clouds: () => ['a', 'b'], getCloud: (id: string) => ({ name: `${id}.laz` }), getCameraPose: () => ({ position: [0, 0, 1], target: [0, 0, 0] }), applyCameraPose: vi.fn() },
      identity: { stableIdFor: (id: string) => id },
      scans,
      terrainRunner: new FakeRunner(),
    } as never, () => terrain, exportPanel as never, vi.fn());
    seen.length = 0;
    scans.setActive('b');
    expect(seen.at(-1)).toBe('refused');
    scans.setActive('a');
    expect(seen.at(-1)).toBe('ready');
  });

  it('lists the streamed scan\'s contour layer, which the loaded-scan list leaves out', () => {
    installLiveFakeDom();
    const runner = new FakeRunner();
    runner.put('streaming-scan_1', { name: 'Contours', visible: true, sourceScanIds: ['streaming-scan_1'], bounds: null });
    const mounted = mountResultsShelf({
      viewer: {
        measure: { getMeasurements: () => [] }, clouds: () => [], getCloud: () => undefined,
        streamingCloud: { id: 'streaming-scan_1', name: 'survey.copc.laz' },
        getCameraPose: () => ({ position: [0, 0, 1], target: [0, 0, 0] }), applyCameraPose: vi.fn(),
      },
      identity: { stableIdFor: (id: string) => id },
      scans: { activeExportTargetId: () => 'streaming-scan_1', onActiveChange: () => () => {} },
      terrainRunner: runner,
    } as never, () => null, null, vi.fn());
    const row = (mounted.element as unknown as FakeEl).find((e) => e.dataset.resultId === 'contours:streaming-scan_1');
    expect(row).toBeTruthy();
    mounted.dispose();
  });

  it('names the layer a measurement was picked on, not the layer active when it was drawn', () => {
    const ms = [{ id: 'm1', name: 'Box', points: [], pickLayers: ['stable-a'], owner: { layerId: 'stable-b' } }];
    let open = new Map([['stable-a', 'a'], ['stable-b', 'b']]);
    const make = () => createResultsIndex([measurementSource(
      () => ({ getMeasurements: () => ms }),
      (stable) => open.get(stable) ?? null,
      () => 'b',
    )]);
    let index = make();
    index.refresh();
    expect(index.entries()[0]!.sourceIdentity).toBe('a');
    // Its pick layer closed: the identity no longer resolves, so the shelf says a closed layer.
    open = new Map([['stable-b', 'b']]);
    index = make();
    index.refresh();
    expect(index.entries()[0]!.sourceIdentity).toBe('stable-a');
    // Only the draw-time active layer closed: the pick layer still stands.
    open = new Map([['stable-a', 'a']]);
    index = make();
    index.refresh();
    expect(index.entries()[0]!.sourceIdentity).toBe('a');
  });

  it('prefers the active layer among several open pick layers', () => {
    const ms = [{ id: 'm1', name: 'Span', points: [], pickLayers: ['stable-a', 'stable-b'] }];
    const index = createResultsIndex([measurementSource(
      () => ({ getMeasurements: () => ms }),
      (stable) => (stable === 'stable-a' ? 'a' : 'b'),
      () => 'b',
    )]);
    index.refresh();
    expect(index.entries()[0]!.sourceIdentity).toBe('b');
  });

  describe('the row names the survey with one layer open', () => {
    type Owned = { id: string; name: string; points: []; owner?: { layerId: string } };
    function shelfOver(ms: Owned[], active: () => string | null, names: Record<string, string>) {
      const index = createResultsIndex([measurementSource(
        () => ({ getMeasurements: () => ms }),
        (stable) => (stable in names ? stable : null),
        active,
      )]);
      index.refresh();
      const shelf = createResultsShelf({
        index, navigate: vi.fn(), aim: vi.fn(), exportTo: vi.fn(() => true),
        activeLayerId: active, layerName: (id) => names[id] ?? null,
      });
      const meta = (id: string) => (shelf.element as unknown as FakeEl)
        .find((e) => e.dataset.resultId === `measurement:${id}`)!
        .find((e) => e.hasClass('olv-results-meta'))!.ownText;
      return { index, shelf, meta };
    }

    it('labels an unrecorded layer as the active one, by its file name', () => {
      const { meta } = shelfOver([{ id: 'm1', name: 'Distance 1', points: [] }], () => 'a', { a: 'survey-14.las' });
      expect(meta('m1')).toMatch(/· Ready · Active layer: survey-14\.las$/);
    });

    it('names a recorded layer, and refreshes when ownership is recorded for the same layer', () => {
      const ms: Owned[] = [{ id: 'm1', name: 'Distance 1', points: [] }];
      const { index, meta } = shelfOver(ms, () => 'a', { a: 'survey-14.las' });
      expect(meta('m1')).toContain('Active layer: survey-14.las');
      ms[0] = { ...ms[0]!, owner: { layerId: 'a' } };
      index.refresh();
      expect(index.entries()[0]!.sourceIdentity).toBe('a');
      expect(meta('m1')).toMatch(/· Ready · From survey-14\.las$/);
    });

    it('still says nothing when no layer is known, and "a closed layer" when its layer closed', () => {
      const none = shelfOver([{ id: 'm1', name: 'Distance 1', points: [] }], () => null, {});
      expect(none.meta('m1')).toMatch(/· Ready$/);
      const closed = shelfOver([{ id: 'm2', name: 'Distance 2', points: [], owner: { layerId: 'gone' } }], () => 'a', { a: 'survey-14.las' });
      expect(closed.meta('m2')).toMatch(/· Ready · From a closed layer$/);
    });
  });
});
