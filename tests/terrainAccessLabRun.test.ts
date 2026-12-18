/**
 * terrainAccessLabRun.test.ts: the Terrain Access lab's two background steps.
 * Each waits with a status line and a Cancel; a cancel leaves what was shown
 * and says so; a failure shows the lab's own failure card; editing the
 * profile or closing the lab stops the worker.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { FakeFieldWorker, settle } from './helpers/fieldSimulationFakeWorker';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';

beforeAll(() => {
  installLiveFakeDom();
  const doc = (globalThis as unknown as { document: { createElement: (t: string) => unknown; createElementNS?: unknown } }).document;
  doc.createElementNS = (_ns: string, tag: string) => doc.createElement(tag);
  const append = FakeEl.prototype.append;
  FakeEl.prototype.append = function (this: FakeEl, ...kids: (FakeEl | string)[]): void {
    append.call(this, ...kids.map((k) => {
      if (typeof k !== 'string') return k;
      const t = new FakeEl('#text');
      t.textContent = k;
      return t;
    }));
  };
  (FakeEl.prototype as unknown as { prepend: (this: FakeEl, node: FakeEl) => void }).prepend = function (this: FakeEl, node: FakeEl): void { this.insertBefore(node, this.firstChild); };
  vi.stubGlobal('Worker', FakeFieldWorker);
});
beforeEach(() => { FakeFieldWorker.all = []; });

const lab = await import('../src/ui/fieldSimulation/terrainAccessLab');
const { labRun, requestResultReopen } = await import('../src/app/results/resultSignals');
const { setLabPageHost } = await import('../src/ui/labSurface');

function flatDtm(cols: number, rows: number): DtmGrid {
  const n = cols * rows;
  return {
    z: new Float32Array(n), coverage: new Uint8Array(n).fill(2), confidence: new Float32Array(n).fill(100),
    counts: new Uint32Array(n).fill(1), interpDistanceCells: new Float32Array(n),
    cols, rows, cellSizeM: 1, originH1: 0, originH2: 0,
    crs: 'EPSG:32610', horizontalEpsg: 32610, verticalDatum: null, verticalEpsg: null,
    verticalUnitToMetres: 1, coverageMode: 'full', sourcePointCount: n,
    analyzedPointCount: n, withheldExcluded: true, meanConfidence: 100, warnings: [],
  } as DtmGrid;
}
const has = (root: FakeEl, cls: string): boolean => !!root.find((e) => e.hasClass(cls));
const byClass = (root: FakeEl, cls: string): FakeEl => {
  const hit = root.find((e) => e.hasClass(cls));
  if (!hit) throw new Error(`no .${cls}`);
  return hit;
};
const key = (k: string) => ({ key: k, preventDefault: () => {} });
const worker = (): FakeFieldWorker => FakeFieldWorker.last();

function mount(dtm = flatDtm(4, 3)) {
  const handle = lab.mountTerrainAccessInteractive({
    dtm, scale: { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true },
    layerId: 'layer-a', filename: 'site', verticalScaleResolved: true,
  });
  return { handle, root: handle.element as unknown as FakeEl };
}
function submit(root: FakeEl): void {
  const values = ['test', '30', '30', '1', '0', '0'];
  root.findAll((e) => e.hasClass('olv-ta-field-input'))
    .forEach((input, i) => { (input as unknown as { value: string }).value = values[i] ?? ''; });
  byClass(root, 'olv-ta-form-submit').fire('click');
}
async function previewed(dtm = flatDtm(4, 3)) {
  const m = mount(dtm);
  submit(m.root);
  worker().answer();
  await settle();
  const canvas = byClass(m.root, 'olv-ta-grid-canvas');
  canvas.fire('keydown', key('Enter'));
  canvas.fire('keydown', key('ArrowRight'));
  canvas.fire('keydown', key('ArrowDown'));
  canvas.fire('keydown', key('Enter'));
  return m;
}
const find = (root: FakeEl): void => { void (byClass(root, 'olv-ta-run') as unknown as { onclick: () => Promise<void> }).onclick(); };

describe('applying a profile', () => {
  it('waits with a status line and a quiet Cancel while the map is built in the worker', async () => {
    const { handle, root } = mount();
    submit(root);
    expect(has(root, 'olv-flow-busy')).toBe(true);
    expect(byClass(root, 'olv-ta-run-status').textContent).toBe(lab.TERRAIN_ACCESS_RUN_STATUS.preview.sent);
    expect(byClass(root, 'olv-ta-run-cancel').hasClass('olv-lt-quiet')).toBe(true);
    expect(worker().newest().job.kind).toBe('terrain-access-preview');
    expect(worker().posted[0].transfer).toBeUndefined();
    worker().answer();
    await settle();
    expect(has(root, 'olv-flow-busy')).toBe(false);
    expect(has(root, 'olv-ta-grid-canvas')).toBe(true);
    handle.dispose();
  });

  it('a cancel returns to the form as typed and says the profile was not applied', async () => {
    const { handle, root } = mount();
    submit(root);
    const w = worker();
    byClass(root, 'olv-ta-run-cancel').fire('click');
    await settle();
    expect(w.terminated).toBe(true);
    expect(byClass(root, 'olv-ta-run-note').textContent).toBe(lab.TERRAIN_ACCESS_PREVIEW_CANCELLED);
    expect(has(root, 'olv-ta-form-submit')).toBe(true);
    expect((root.findAll((e) => e.hasClass('olv-ta-field-input'))[1] as unknown as { value: string }).value).toBe('30');
    handle.dispose();
  });

  it('a failure in the worker shows the failure card and the way back to the form', async () => {
    const { handle, root } = mount();
    submit(root);
    worker().fail('boom');
    await settle();
    expect(root.textContent).toContain('could not finish: boom');
    expect(has(root, 'olv-ta-retry')).toBe(true);
    handle.dispose();
  });

  it('with no Worker the step on the page keeps its Cancel, and a cancel applies nothing', async () => {
    vi.stubGlobal('Worker', undefined);
    try {
      const { handle, root } = mount();
      submit(root);
      expect(byClass(root, 'olv-ta-run-status').textContent).toBe(lab.TERRAIN_ACCESS_RUN_STATUS.preview['on-page']);
      expect((byClass(root, 'olv-ta-run-cancel') as unknown as { hidden?: boolean }).hidden).not.toBe(true);
      byClass(root, 'olv-ta-run-cancel').fire('click');
      await settle();
      expect(byClass(root, 'olv-ta-run-note').textContent).toBe(lab.TERRAIN_ACCESS_PREVIEW_CANCELLED);
      expect(has(root, 'olv-ta-form-submit')).toBe(true);
      expect(has(root, 'olv-ta-grid-canvas')).toBe(false);
      handle.dispose();
    } finally {
      vi.stubGlobal('Worker', FakeFieldWorker);
    }
  });
});

describe('finding a route', () => {
  it('a Results Focus leads the lab with the kept route only over the surface it was built on', async () => {
    const dtm = flatDtm(4, 3);
    const { handle, root } = await previewed(dtm);
    find(root);
    worker().answer();
    await settle();
    expect(labRun('terrain-access')!.surface).toBe(dtm);
    const opened: FakeEl[] = [];
    setLabPageHost((_lab, body) => { opened.push(body as unknown as FakeEl); return { element: body, close: () => {} }; });
    const input = (g: DtmGrid) => ({ dtm: g, scale: { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true }, layerId: 'layer-a', filename: 'site', verticalScaleResolved: true });
    try {
      // The same scan, a new terrain result: the kept route belongs to the old grid.
      requestResultReopen('terrain-access');
      lab.openTerrainAccessLab(input(flatDtm(4, 3)));
      requestResultReopen('terrain-access');
      lab.openTerrainAccessLab(input(dtm));
    } finally {
      setLabPageHost(null);
    }
    expect(has(opened[0]!, 'olv-ta-last-run')).toBe(false);
    expect(has(opened[1]!, 'olv-ta-last-run')).toBe(true);
    handle.dispose();
  });

  it('waits in the run card, then shows the route the worker found', async () => {
    const { handle, root } = await previewed();
    find(root);
    expect(byClass(root, 'olv-ta-run-status').textContent).toBe(lab.TERRAIN_ACCESS_RUN_STATUS.route.sent);
    const job = worker().newest().job;
    expect(job.kind).toBe('terrain-access-route');
    expect(job.kind === 'terrain-access-route' && job.previewDigest).toBeTruthy();
    worker().answer();
    await settle();
    expect(byClass(root, 'olv-ta-run-card').textContent).toContain('geometric traversability screening');
    expect(labRun('terrain-access')).not.toBeNull();
    handle.dispose();
  });

  it('a cancel with no route yet says so and gives the button back', async () => {
    const { handle, root } = await previewed();
    find(root);
    const w = worker();
    byClass(root, 'olv-ta-run-cancel').fire('click');
    await settle();
    expect(w.terminated).toBe(true);
    expect(byClass(root, 'olv-ta-run-note').textContent).toBe(lab.TERRAIN_ACCESS_ROUTE_CANCELLED_NONE);
    expect((byClass(root, 'olv-ta-run') as unknown as { disabled: boolean }).disabled).toBe(false);
    expect(has(root, 'olv-flow-busy')).toBe(false);
    handle.dispose();
  });

  it('a cancel of a second search keeps the route from before, and the next search still answers', async () => {
    const { handle, root } = await previewed();
    find(root);
    worker().answer();
    await settle();
    const before = labRun('terrain-access');
    find(root);
    byClass(root, 'olv-ta-run-cancel').fire('click');
    await settle();
    expect(byClass(root, 'olv-ta-run-note').textContent).toBe(lab.TERRAIN_ACCESS_ROUTE_CANCELLED);
    expect(byClass(root, 'olv-ta-run-card').textContent).toContain('geometric traversability screening');
    expect(labRun('terrain-access')).toBe(before);
    expect((byClass(root, 'olv-ta-export') as unknown as { disabled: boolean }).disabled).toBe(false);
    // The cancel restarted the worker, which holds no map; the answer is still a whole route.
    find(root);
    worker().answer();
    await settle();
    expect(byClass(root, 'olv-ta-run-note').textContent).toBe('');
    expect((labRun('terrain-access')!.outcome as { ok: boolean }).ok).toBe(true);
    handle.dispose();
  });

  it('moving an endpoint during a search stops it', async () => {
    const { handle, root } = await previewed();
    find(root);
    const w = worker();
    byClass(root, 'olv-ta-grid-canvas').fire('keydown', key('Enter'));
    await settle();
    expect(w.terminated).toBe(true);
    expect(has(root, 'olv-flow-busy')).toBe(false);
    handle.dispose();
  });

  it('a failure in the worker shows the failure card and gives the controls back', async () => {
    const { handle, root } = await previewed();
    find(root);
    worker().fail('boom');
    await settle();
    const card = byClass(root, 'olv-ta-run-card').textContent;
    expect(card).toContain('Terrain Access did not run');
    expect(card).toContain('could not finish: boom');
    expect((byClass(root, 'olv-ta-run') as unknown as { disabled: boolean }).disabled).toBe(false);
    handle.dispose();
  });

  it('editing the profile or closing the lab during a search stops the worker and drops the answer', async () => {
    const a = await previewed();
    find(a.root);
    const w1 = worker();
    byClass(a.root, 'olv-ta-retry').fire('click');
    await settle();
    expect(w1.terminated).toBe(true);
    expect(has(a.root, 'olv-ta-form-submit')).toBe(true);
    expect(byClass(a.root, 'olv-ta-run-note').textContent).toBe('');
    a.handle.dispose();

    const b = await previewed();
    find(b.root);
    const w2 = worker();
    b.handle.dispose();
    expect(w2.terminated).toBe(true);
  });
});

const { fakeHost } = await import('./helpers/sceneOverlayHost');
const { overlayRegistry } = await import('../src/app/overlayRegistry');

describe('an earlier Terrain Access page closed after the next one mounted', () => {

  for (const replaced of [false, true]) {
    it(`leaves the new page's map in 3D (${replaced ? 'a new overlay' : 'the same overlay'})`, async () => {
      lab.disposePersistentTerrainAccessOverlay();
      const host = fakeHost();
      let stale = false;
      const base = { scale: { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true }, layerId: 'layer-a', filename: 'site', verticalScaleResolved: true, overlayHost: host };
      // The earlier page, with 'Map in 3D' left off (the default).
      const first = lab.mountTerrainAccessInteractive({ ...base, dtm: flatDtm(4, 3), isStale: () => stale });
      // A new terrain result: the next page mounts before the earlier one closes.
      stale = replaced;
      const next = lab.mountTerrainAccessInteractive({ ...base, dtm: flatDtm(4, 3), isStale: () => false });
      first.dispose();
      const root = next.element as unknown as FakeEl;
      submit(root);
      worker().answer();
      await settle();
      byClass(root, 'olv-ta-overlay-toggle').fire('click');
      expect(host.objects.some((o) => o.visible)).toBe(true);
      expect(overlayRegistry.available().some((e) => e.id === 'terrain-access-map')).toBe(true);
      next.dispose();
      lab.disposePersistentTerrainAccessOverlay();
    });
  }
});

describe('a route found after the terrain result went out of date', () => {
  it('is not drawn in 3D while the result is held, and is drawn once it is current again', async () => {
    const { announceTerrainSurfaces, restateLabRuns, resetResultSignalsForTest } = await import('../src/app/results/resultSignals');
    lab.disposePersistentTerrainAccessOverlay();
    const host = fakeHost();
    const dtm = flatDtm(4, 3);
    let surfaces: { held: object | null; current: object | null } = { held: dtm, current: dtm };
    announceTerrainSurfaces(() => surfaces);
    const handle = lab.mountTerrainAccessInteractive({
      dtm, scale: { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true },
      layerId: 'layer-a', filename: 'site', verticalScaleResolved: true, overlayHost: host,
    });
    const root = handle.element as unknown as FakeEl;
    const route = (): boolean => host.objects.some((o) => o.name === 'olv-terrain-access-route');
    try {
      submit(root);
      worker().answer();
      await settle();
      const canvas = byClass(root, 'olv-ta-grid-canvas');
      canvas.fire('keydown', key('Enter'));
      canvas.fire('keydown', key('ArrowRight'));
      canvas.fire('keydown', key('ArrowDown'));
      canvas.fire('keydown', key('Enter'));
      find(root);
      // The clip box moves, or another scan is made active, while the search runs.
      surfaces = { held: dtm, current: null };
      restateLabRuns();
      worker().answer();
      await settle();
      expect(route()).toBe(false);
      expect(labRun('terrain-access')).not.toBeNull();
      // The result is current again: the route found is drawn.
      surfaces = { held: dtm, current: dtm };
      restateLabRuns();
      expect(route()).toBe(true);
    } finally {
      handle.dispose();
      lab.disposePersistentTerrainAccessOverlay();
      resetResultSignalsForTest();
    }
  });
});

describe('a route still being found when the route is ended', () => {
  it('without a 3D view: a class edit or coordinate system change during the search leaves it out of Results', async () => {
    const { handle, root } = await previewed();
    find(root);
    // A class edit on a scan the result read, or a coordinate system change, ends the route.
    // The terrain runner ends the lab runs on that path.
    (await import('../src/app/terrainAnalysisRunner')).createTerrainAnalysisRunner({
      getViewer: () => null as never, getAnalysePanel: () => null as never, getActiveId: () => 'a',
      crsService: { current: () => null, context: () => null } as never,
    }).endLabRuns();
    worker().answer();
    await settle();
    expect(labRun('terrain-access')).toBeNull();
    expect(has(root, 'olv-flow-busy')).toBe(false);
    expect(byClass(root, 'olv-ta-live').textContent).toBe(lab.TERRAIN_ACCESS_STALE_REASON);
    expect(byClass(root, 'olv-ta-run-card').textContent).toContain(lab.TERRAIN_ACCESS_STALE_REASON);
    handle.dispose();
  });

  it('with a 3D view: it is neither listed nor drawn', async () => {
    lab.disposePersistentTerrainAccessOverlay();
    const host = fakeHost();
    const handle = lab.mountTerrainAccessInteractive({
      dtm: flatDtm(4, 3), scale: { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true },
      layerId: 'layer-a', filename: 'site', verticalScaleResolved: true, overlayHost: host,
    });
    const root = handle.element as unknown as FakeEl;
    submit(root);
    worker().answer();
    await settle();
    const canvas = byClass(root, 'olv-ta-grid-canvas');
    canvas.fire('keydown', key('Enter'));
    canvas.fire('keydown', key('ArrowRight'));
    canvas.fire('keydown', key('ArrowDown'));
    canvas.fire('keydown', key('Enter'));
    find(root);
    lab.disposePersistentTerrainAccessOverlay();
    worker().answer();
    await settle();
    expect(labRun('terrain-access')).toBeNull();
    expect(host.objects.some((o) => o.name === 'olv-terrain-access-route')).toBe(false);
    handle.dispose();
  });

  it('a new terrain result during the search leaves it out of Results', async () => {
    const { announceTerrainSurfaces, restateLabRuns, resetResultSignalsForTest } = await import('../src/app/results/resultSignals');
    const dtm = flatDtm(4, 3);
    let surfaces: { held: object | null; current: object | null } = { held: dtm, current: dtm };
    announceTerrainSurfaces(() => surfaces);
    try {
      const { handle, root } = await previewed(dtm);
      find(root);
      const next = flatDtm(4, 3);
      surfaces = { held: next, current: next };
      restateLabRuns();
      worker().answer();
      await settle();
      expect(labRun('terrain-access')).toBeNull();
      handle.dispose();
    } finally {
      resetResultSignalsForTest();
    }
  });
});

describe('a kept route over a remounted page', () => {
  const routeDrawn = (host: ReturnType<typeof fakeHost>): boolean => host.objects.some((o) => o.name === 'olv-terrain-access-route');
  const scale = { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true };
  const inputOf = (dtm: DtmGrid, host: ReturnType<typeof fakeHost>) => ({ dtm, scale, layerId: 'layer-a', filename: 'site', verticalScaleResolved: true, overlayHost: host });

  /** A page on a current result with a route found and drawn, the map left off. */
  async function routed(dtm: DtmGrid, host: ReturnType<typeof fakeHost>) {
    const handle = lab.mountTerrainAccessInteractive(inputOf(dtm, host));
    const root = handle.element as unknown as FakeEl;
    submit(root);
    worker().answer();
    await settle();
    const canvas = byClass(root, 'olv-ta-grid-canvas');
    canvas.fire('keydown', key('Enter'));
    canvas.fire('keydown', key('ArrowRight'));
    canvas.fire('keydown', key('ArrowDown'));
    canvas.fire('keydown', key('Enter'));
    find(root);
    worker().answer();
    await settle();
    return { handle, root };
  }

  async function withSurfaces(run: (set: (current: boolean) => void, dtm: DtmGrid, host: ReturnType<typeof fakeHost>) => Promise<void>): Promise<void> {
    const { announceTerrainSurfaces, restateLabRuns, resetResultSignalsForTest } = await import('../src/app/results/resultSignals');
    lab.disposePersistentTerrainAccessOverlay();
    const dtm = flatDtm(4, 3);
    let surfaces: { held: object | null; current: object | null } = { held: dtm, current: dtm };
    announceTerrainSurfaces(() => surfaces);
    try {
      await run((current) => { surfaces = { held: dtm, current: current ? dtm : null }; restateLabRuns(); }, dtm, fakeHost());
    } finally {
      lab.disposePersistentTerrainAccessOverlay();
      resetResultSignalsForTest();
    }
  }

  it('is drawn again when the result is current again, after the page that found it closed', async () => {
    await withSurfaces(async (set, dtm, host) => {
      const first = await routed(dtm, host);
      expect(routeDrawn(host)).toBe(true);
      const kept = labRun('terrain-access');
      // A Results Focus mounts the next page before the first one closes.
      const next = lab.mountTerrainAccessInteractive(inputOf(dtm, host));
      first.handle.dispose();
      expect(routeDrawn(host)).toBe(true);
      set(false);
      expect(routeDrawn(host)).toBe(false);
      set(true);
      expect(routeDrawn(host)).toBe(true);
      expect(labRun('terrain-access')).toBe(kept);
      next.dispose();
    });
  });

  it('stays drawn and listed after its page closes with the map off', async () => {
    await withSurfaces(async (set, dtm, host) => {
      const { handle } = await routed(dtm, host);
      handle.dispose();
      expect(routeDrawn(host)).toBe(true);
      expect(labRun('terrain-access')).not.toBeNull();
      set(false);
      set(true);
      expect(routeDrawn(host)).toBe(true);
    });
  });

  it('leaves Results, the 3D view and the page when the reopened page applies a profile', async () => {
    await withSurfaces(async (_set, dtm, host) => {
      const first = await routed(dtm, host);
      const opened: FakeEl[] = [];
      setLabPageHost((_lab, body) => { opened.push(body as unknown as FakeEl); return { element: body, close: () => first.handle.dispose() }; });
      let page: { close(): void } | null = null;
      try {
        requestResultReopen('terrain-access');
        page = lab.openTerrainAccessLab(inputOf(dtm, host));
      } finally {
        setLabPageHost(null);
      }
      const root = opened[0]!;
      expect(has(root, 'olv-ta-last-run')).toBe(true);
      submit(root);
      worker().answer();
      await settle();
      expect(labRun('terrain-access')).toBeNull();
      expect(routeDrawn(host)).toBe(false);
      expect(has(root, 'olv-ta-last-run')).toBe(false);
      page.close();
    });
  });

  /** A Results Focus on the route the first page found; the first page closes when this one opens. */
  function focusReopen(dtm: DtmGrid, host: ReturnType<typeof fakeHost>, first: { handle: { dispose(): void } }) {
    const opened: FakeEl[] = [];
    setLabPageHost((_lab, body) => { opened.push(body as unknown as FakeEl); return { element: body, close: () => first.handle.dispose() }; });
    let page: { close(): void };
    try {
      requestResultReopen('terrain-access');
      page = lab.openTerrainAccessLab(inputOf(dtm, host));
    } finally {
      setLabPageHost(null);
    }
    return { page, root: opened[0]! };
  }
  /** A profile no cell can satisfy: the vehicle is wider than the grid. */
  function submitTooWide(root: FakeEl): void {
    const values = ['test', '30', '30', '1', '500', '0'];
    root.findAll((e) => e.hasClass('olv-ta-field-input'))
      .forEach((input, i) => { (input as unknown as { value: string }).value = values[i] ?? ''; });
    byClass(root, 'olv-ta-form-submit').fire('click');
  }

  for (const how of ['is refused', 'fails'] as const) {
    it(`leaves Results, the 3D view and the page when the reopened page applies a profile that ${how}`, async () => {
      await withSurfaces(async (_set, dtm, host) => {
        const first = await routed(dtm, host);
        const { page, root } = focusReopen(dtm, host, first);
        expect(has(root, 'olv-ta-last-run')).toBe(true);
        expect(routeDrawn(host)).toBe(true);
        if (how === 'is refused') {
          submitTooWide(root);
          worker().answer();
        } else {
          submit(root);
          worker().fail('boom');
        }
        await settle();
        expect(root.textContent).toContain('Terrain Access did not run');
        expect(has(root, 'olv-ta-last-run')).toBe(false);
        expect(labRun('terrain-access')).toBeNull();
        expect(routeDrawn(host)).toBe(false);
        // Edit profile and closing the page leave it gone.
        byClass(root, 'olv-ta-retry').fire('click');
        expect(labRun('terrain-access')).toBeNull();
        expect(routeDrawn(host)).toBe(false);
        page.close();
        expect(labRun('terrain-access')).toBeNull();
        expect(routeDrawn(host)).toBe(false);
      });
    });
  }

  it('a refused profile on the reopened page takes the earlier map out of the 3D view', async () => {
    await withSurfaces(async (_set, dtm, host) => {
      const first = await routed(dtm, host);
      byClass(first.root, 'olv-ta-overlay-toggle').fire('click');
      const mapListed = (): boolean => overlayRegistry.available().some((e) => e.id === 'terrain-access-map');
      expect(mapListed()).toBe(true);
      const { page, root } = focusReopen(dtm, host, first);
      expect(mapListed()).toBe(true);
      submitTooWide(root);
      worker().answer();
      await settle();
      expect(mapListed()).toBe(false);
      expect(host.objects.some((o) => o.visible)).toBe(false);
      page.close();
    });
  });

  it('an applied profile with the map off leaves no earlier map to switch on', async () => {
    await withSurfaces(async (_set, dtm, host) => {
      const first = await routed(dtm, host);
      const toggle = byClass(first.root, 'olv-ta-overlay-toggle');
      toggle.fire('click');
      toggle.fire('click');
      const mapListed = (): boolean => overlayRegistry.available().some((e) => e.id === 'terrain-access-map');
      // Drawn once, then hidden: the list can switch it back on.
      expect(mapListed()).toBe(true);
      const { page, root } = focusReopen(dtm, host, first);
      submitTooWide(root);
      byClass(root, 'olv-ta-run-cancel').fire('click');
      await settle();
      // A cancelled profile keeps what was there.
      expect(mapListed()).toBe(true);
      submit(root);
      worker().answer();
      await settle();
      expect(has(root, 'olv-ta-grid-canvas')).toBe(true);
      expect(mapListed()).toBe(false);
      page.close();
    });
  });

  for (const when of ['with the form open', 'after a cancelled profile'] as const) {
    it(`a page opened again with no route of its own keeps the earlier map and route when Access map is switched off and on ${when}`, async () => {
      await withSurfaces(async (_set, dtm, host) => {
        const first = await routed(dtm, host);
        byClass(first.root, 'olv-ta-overlay-toggle').fire('click');
        const kept = labRun('terrain-access');
        const drawn = host.objects.slice();
        // The palette opens the page again with nothing reused; the earlier page closes after it mounts.
        const next = lab.mountTerrainAccessInteractive(inputOf(dtm, host));
        first.handle.dispose();
        const root = next.element as unknown as FakeEl;
        if (when === 'after a cancelled profile') {
          submit(root);
          byClass(root, 'olv-ta-run-cancel').fire('click');
          await settle();
          expect(byClass(root, 'olv-ta-run-note').textContent).toBe(lab.TERRAIN_ACCESS_PREVIEW_CANCELLED);
        }
        const row = (): { set(on: boolean): void } | undefined => overlayRegistry.available().find((e) => e.id === 'terrain-access-map');
        expect(row()).toBeDefined();
        row()!.set(false);
        row()!.set(true);
        expect(row()).toBeDefined();
        expect(labRun('terrain-access')).toBe(kept);
        expect(routeDrawn(host)).toBe(true);
        expect(host.objects).toEqual(drawn);
        next.dispose();
      });
    });
  }

  it('a cancelled profile on the reopened page keeps the route in Results and in 3D', async () => {
    await withSurfaces(async (_set, dtm, host) => {
      const first = await routed(dtm, host);
      const kept = labRun('terrain-access');
      const { page, root } = focusReopen(dtm, host, first);
      submit(root);
      byClass(root, 'olv-ta-run-cancel').fire('click');
      await settle();
      expect(labRun('terrain-access')).toBe(kept);
      expect(routeDrawn(host)).toBe(true);
      expect(has(root, 'olv-ta-last-run')).toBe(true);
      page.close();
      expect(labRun('terrain-access')).toBe(kept);
      expect(routeDrawn(host)).toBe(true);
    });
  });

  it('Edit the profile on the page that found the route removes it, and a cancelled Apply profile brings nothing back', async () => {
    await withSurfaces(async (_set, dtm, host) => {
      const { handle, root } = await routed(dtm, host);
      byClass(root, 'olv-ta-overlay-toggle').fire('click');
      const mapListed = (): boolean => overlayRegistry.available().some((e) => e.id === 'terrain-access-map');
      expect(mapListed()).toBe(true);
      expect(labRun('terrain-access')).not.toBeNull();
      expect(routeDrawn(host)).toBe(true);
      byClass(root, 'olv-ta-retry').fire('click');
      expect(labRun('terrain-access')).toBeNull();
      expect(routeDrawn(host)).toBe(false);
      expect(mapListed()).toBe(false);
      expect(has(root, 'olv-ta-form-submit')).toBe(true);
      submit(root);
      byClass(root, 'olv-ta-run-cancel').fire('click');
      await settle();
      expect(labRun('terrain-access')).toBeNull();
      expect(routeDrawn(host)).toBe(false);
      handle.dispose();
      expect(labRun('terrain-access')).toBeNull();
      expect(routeDrawn(host)).toBe(false);
    });
  });

  it('a refused search replaces the route in Results and in 3D', async () => {
    await withSurfaces(async (_set, dtm, host) => {
      const { handle, root } = await routed(dtm, host);
      expect(labRun('terrain-access')).not.toBeNull();
      find(root);
      const w = worker();
      const { jobId } = w.newest();
      w.onmessage!({ data: { jobId, type: 'started' } });
      w.onmessage!({ data: { jobId, type: 'done', reply: { kind: 'terrain-access-route', form: 'refusal', refusal: { ok: false, code: 'NO_ROUTE', reason: 'No route.' } } } });
      await settle();
      expect(byClass(root, 'olv-ta-run-card').textContent).toContain('No route.');
      expect(labRun('terrain-access')).toBeNull();
      expect(routeDrawn(host)).toBe(false);
      handle.dispose();
    });
  });

  it('a search refused as out of date ends the route on the page, in Results and in 3D', async () => {
    await withSurfaces(async (set, dtm, host) => {
      let stale = false;
      const handle = lab.mountTerrainAccessInteractive({ ...inputOf(dtm, host), isStale: () => stale });
      const root = handle.element as unknown as FakeEl;
      submit(root);
      worker().answer();
      await settle();
      const canvas = byClass(root, 'olv-ta-grid-canvas');
      canvas.fire('keydown', key('Enter'));
      canvas.fire('keydown', key('ArrowRight'));
      canvas.fire('keydown', key('ArrowDown'));
      canvas.fire('keydown', key('Enter'));
      find(root);
      worker().answer();
      await settle();
      expect(labRun('terrain-access')).not.toBeNull();
      expect(byClass(root, 'olv-ta-stats').children.length).toBeGreaterThan(0);
      const exportButton = byClass(root, 'olv-ta-export') as unknown as { disabled: boolean };
      expect(exportButton.disabled).toBe(false);
      // The clip box turns on with the page open, then Find route is pressed.
      stale = true;
      set(false);
      find(root);
      await settle();
      expect(byClass(root, 'olv-ta-run-card').textContent).toContain(lab.TERRAIN_ACCESS_STALE_REASON);
      expect(byClass(root, 'olv-ta-stats').children.length).toBe(0);
      expect(exportButton.disabled).toBe(true);
      expect(labRun('terrain-access')).toBeNull();
      // The clip box turns off: the route is not listed or drawn again.
      stale = false;
      set(true);
      expect(labRun('terrain-access')).toBeNull();
      expect(routeDrawn(host)).toBe(false);
      handle.dispose();
    });
  });

  it('a map and route made with Map in 3D off are the run Results lists when Access map is switched on after the page closes', async () => {
    const { TerrainAccessOverlay } = await import('../src/render/TerrainAccessOverlay');
    const geometry = await import('../src/render/terrainAccessOverlayGeometry');
    const maps: { verts: Float32Array }[] = [];
    const routes: { verts: Float32Array }[] = [];
    const setMap = TerrainAccessOverlay.prototype.setMap;
    const setRoute = TerrainAccessOverlay.prototype.setRoute;
    const mapSpy = vi.spyOn(TerrainAccessOverlay.prototype, 'setMap').mockImplementation(function (this: InstanceType<typeof TerrainAccessOverlay>, b) { maps.push(b); setMap.call(this, b); });
    const routeSpy = vi.spyOn(TerrainAccessOverlay.prototype, 'setRoute').mockImplementation(function (this: InstanceType<typeof TerrainAccessOverlay>, b) { routes.push(b); setRoute.call(this, b); });
    try {
      await withSurfaces(async (_set, dtm, host) => {
        const frame = geometry.terrainAccessOverlayFrame(undefined, dtm.originH1, dtm.originH2, dtm.cellSizeM, dtm.verticalUnitToMetres);
        const row = (): { set(on: boolean): void } | undefined => overlayRegistry.available().find((e) => e.id === 'terrain-access-map');
        const { handle, root } = await routed(dtm, host);
        const toggle = byClass(root, 'olv-ta-overlay-toggle');
        toggle.fire('click');
        toggle.fire('click');
        // A second route, to a new goal, found while the map is off.
        const canvas = byClass(root, 'olv-ta-grid-canvas');
        canvas.fire('keydown', key('ArrowRight'));
        canvas.fire('keydown', key('Enter'));
        find(root);
        worker().answer();
        await settle();
        const listed = labRun('terrain-access')!.outcome as import('../src/simulation/terrainAccess/terrainAccessRunner').TerrainAccessResult;
        expect(listed.ok).toBe(true);
        expect(routes.at(-1)!.verts).toEqual(geometry.buildTerrainAccessRouteBuffers(listed.grid, listed.path, frame).verts);
        handle.dispose();
        expect(row()).toBeDefined();
        row()!.set(true);
        expect(labRun('terrain-access')!.outcome).toBe(listed);
        expect(maps.at(-1)!.verts).toEqual(geometry.buildTerrainAccessMapBuffers(listed.grid, listed.map, frame).verts);
        expect(routes.at(-1)!.verts).toEqual(geometry.buildTerrainAccessRouteBuffers(listed.grid, listed.path, frame).verts);
        expect(routeDrawn(host)).toBe(true);

        // A page opened again applies a profile and finds a route with the map off: no earlier map is left to switch on.
        row()!.set(false);
        const { page, root: again } = focusReopen(dtm, host, { handle: { dispose: () => {} } });
        submit(again);
        worker().answer();
        await settle();
        const grid = byClass(again, 'olv-ta-grid-canvas');
        grid.fire('keydown', key('Enter'));
        grid.fire('keydown', key('ArrowRight'));
        grid.fire('keydown', key('ArrowRight'));
        grid.fire('keydown', key('Enter'));
        find(again);
        worker().answer();
        await settle();
        const latest = labRun('terrain-access')!.outcome as typeof listed;
        expect(latest).not.toBe(listed);
        expect(latest.path.length).toBeGreaterThan(1);
        page.close();
        expect(row()).toBeUndefined();
        expect(routes.at(-1)!.verts).toEqual(geometry.buildTerrainAccessRouteBuffers(latest.grid, latest.path, frame).verts);
        expect(routeDrawn(host)).toBe(true);
      });
    } finally {
      mapSpy.mockRestore();
      routeSpy.mockRestore();
    }
  });
});
