/**
 * contourRunNoLines.test.ts
 *
 * A terrain run whose interval crosses no level draws no contour lines. Then
 * nothing may say contours were made: the Products list marks only the DTM,
 * Created layers lists no contour layer (and an earlier run's layer goes), and
 * the Studio's line exports are off with the reason.
 *
 * The Studio's GeoJSON is the WGS 84 file. When the frame has no longitude and
 * latitude conversion the button is off and names Complete (ZIP), which holds
 * the source-CRS GeoJSON.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import type * as THREE from 'three/webgpu';
import { productsMadeByRun } from '../src/app/processStudioMount';
import { createContourLayerService, contourLayerId } from '../src/app/contourLayerService';
import { DerivedLayerStore } from '../src/model/DerivedLayer';
import type { ContourOverlay } from '../src/render/ContourOverlay';
import type { ContourFeatureModel } from '../src/terrain/contour/contourFeatureModel';
import type { AnalyseContoursResult } from '../src/terrain/contour/analyseContours';
import { contourStudioRefusals, NO_CONTOUR_LINES } from '../src/ui/contourStudioMount';
import { resolveLocalToLonLat, LONLAT_NO_CRS } from '../src/export/lonLatMapper';
import { renderContourStudioWorkspace } from '../src/ui/contourStudioWorkspace';
import { createContourStudioController } from '../src/terrain/contourStudio/contourStudioController';
import type { ContourStudioLaunchState } from '../src/terrain/contourStudio/contourStudioLaunchState';
import { lonLatRefusedFor } from '../src/ui/AnalysePanel';
import { createTerrainAnalysisRunner } from '../src/app/terrainAnalysisRunner';
import { clearTerrainCoreCache } from '../src/terrain/contour/terrainCoreCache';
import type { Viewer } from '../src/render/Viewer';
import type { AnalysePanel } from '../src/ui/AnalysePanel';
import type { CrsService } from '../src/geo/CrsService';
import { spatialContextFrom } from '../src/geo/SpatialContext';

vi.mock('../src/ui/DerivedLayersList', () => ({
  createDerivedLayersList: () => ({ element: {} }),
}));

const withLines = { model: { features: [{}] } } as unknown as AnalyseContoursResult;
const noLines = { model: { features: [] } } as unknown as AnalyseContoursResult;

describe('Products after a run', () => {
  it('marks the contours produced only when lines were drawn', () => {
    expect(productsMadeByRun(withLines)).toEqual(['dtm', 'contours']);
    expect(productsMadeByRun(noLines)).toEqual(['dtm']);
  });
});

describe('contour layer service: removeForScan', () => {
  function setup() {
    const disposed: number[] = [];
    const store = new DerivedLayerStore();
    const service = createContourLayerService({
      host: { add: () => {}, remove: () => {} },
      store,
      makeOverlay: () => {
        const i = disposed.push(0) - 1;
        return {
          setModel: () => {}, setVisible: () => {}, setOpacity: () => {},
          setHeightOffset: () => {}, setIndexEmphasis: () => {},
          dispose: () => { disposed[i]++; },
        } as unknown as ContourOverlay;
      },
    });
    return { service, store, disposed };
  }
  const model = { features: [{}] } as unknown as ContourFeatureModel;

  it('drops the scan contour layer and stops drawing it, keeping other products', () => {
    const { service, store, disposed } = setup();
    store.put({ id: 'slope:scan-a', type: 'slope', name: 'Slope', sourceScanIds: ['scan-a'] });
    service.show({ scanId: 'scan-a', model, upAxis: 'z', renderOrigin: null });
    service.removeForScan('scan-a');
    expect(store.get(contourLayerId('scan-a'))).toBeUndefined();
    expect(store.get('slope:scan-a')).toBeDefined();
    expect(disposed).toEqual([1]);
  });

  it('leaves the contours of another scan on screen', () => {
    const { service, store, disposed } = setup();
    service.show({ scanId: 'scan-a', model, upAxis: 'z', renderOrigin: null });
    service.show({ scanId: 'scan-b', model, upAxis: 'z', renderOrigin: null });
    service.removeForScan('scan-a');
    expect(store.list().map((l) => l.id)).toEqual([contourLayerId('scan-b')]);
    expect(disposed).toEqual([0]);
  });
});

describe('Studio refusals', () => {
  it('refuses every product made of the lines when none were drawn', () => {
    const r = contourStudioRefusals(noLines, null);
    expect(Object.keys(r).sort()).toEqual(['deliverable', 'dxf', 'geojson', 'pdf', 'png', 'svg']);
    expect(new Set(Object.values(r))).toEqual(new Set([NO_CONTOUR_LINES]));
  });

  it('refuses the WGS 84 GeoJSON when there is no lon/lat conversion, naming Complete (ZIP)', () => {
    expect(contourStudioRefusals(withLines, null)).toEqual({});
    const r = contourStudioRefusals(withLines, { reason: "This scan's CRS isn't supported for longitude and latitude export yet." });
    expect(r).toEqual({
      geojson: "This scan's CRS isn't supported for longitude and latitude export yet. "
        + 'Complete (ZIP) holds the contours as GeoJSON in the source CRS.',
    });
    expect(contourStudioRefusals(withLines, { reason: null }).geojson)
      .toBe('No conversion to WGS 84 longitude and latitude is available for this CRS. Complete (ZIP) holds the contours as GeoJSON in the source CRS.');    // A scan with no coordinate system has no source CRS to point to.
    const local = resolveLocalToLonLat({ kind: 'local', name: 'Local coordinates (no CRS)', linearUnit: 'unknown', linearUnitToMetres: 1, source: 'default-assumption', confidence: 'low' } as never, [0, 0, 0]);
    expect(local).toEqual({ ok: false, reason: LONLAT_NO_CRS });
    expect(contourStudioRefusals(withLines, { reason: LONLAT_NO_CRS })).toEqual({
      geojson: 'This scan has no coordinate system, so it cannot be converted to longitude and latitude.',
    });
  });

  it('reads the refusal from the map context only when it has no lon/lat converter', () => {
    expect(lonLatRefusedFor(undefined)).toBeNull();
    expect(lonLatRefusedFor({ worldToLonLat: () => [0, 0, 0] })).toBeNull();
    expect(lonLatRefusedFor({ lonLatRefusal: 'No datum.' })).toEqual({ reason: 'No datum.' });
    expect(lonLatRefusedFor({})).toEqual({ reason: null });
  });
});

class FakeEl {
  readonly tagName: string;
  className = '';
  textContent = '';
  title = '';
  type = '';
  disabled = false;
  hidden = false;
  open = false;
  readonly children: FakeEl[] = [];
  readonly classList = { contains: (c: string): boolean => this.className.split(/\s+/).includes(c) };
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  append(...kids: FakeEl[]): void { for (const k of kids) this.children.push(k); }
  replaceChildren(): void { this.children.length = 0; }
  setAttribute(): void {}
  addEventListener(): void {}
  byClass(c: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl): void => { if (n.classList.contains(c)) out.push(n); n.children.forEach(walk); };
    walk(this); return out;
  }
}

describe('Studio export bar with refusals', () => {
  beforeAll(() => {
    (globalThis as unknown as { document: unknown }).document = { createElement: (tag: string) => new FakeEl(tag) };
  });
  const launch: ContourStudioLaunchState = {
    status: 'available', title: 't', message: 'm', visible: true, actionEnabled: true, actionLabel: 'Create Contour Deliverable',
  };

  it('disables a refused product with its reason, and shows the reason under the exports', () => {
    const why = 'No lon/lat. Complete (ZIP) holds the contours as GeoJSON in the source CRS.';
    const root = renderContourStudioWorkspace({
      controller: createContourStudioController(), launch, onExport: () => {}, refusals: { geojson: why },
    }) as unknown as FakeEl;
    const btn = (label: string) => root.byClass('olv-cs-export-btn').find((b) => b.textContent === label)!;
    expect(btn('GeoJSON').disabled).toBe(true);
    expect(btn('GeoJSON').title).toBe(why);
    expect(btn('DXF').disabled).toBe(false);
    expect(btn('Complete (ZIP)').disabled).toBe(false);
    expect(root.byClass('olv-cs-export-refusal').map((p) => p.textContent)).toEqual([why]);
  });

  it('turns off the map sheet and every line file when no lines were drawn, once with the reason', () => {
    const root = renderContourStudioWorkspace({
      controller: createContourStudioController(), launch, onExport: () => {}, refusals: contourStudioRefusals(noLines, null),
    }) as unknown as FakeEl;
    const off = root.byClass('olv-cs-export-btn').filter((b) => b.disabled).map((b) => b.textContent);
    expect(off).toEqual(['Contour map sheet (PDF)', 'GeoJSON', 'DXF', 'Complete (ZIP)', 'PNG', 'SVG']);
    expect(root.byClass('olv-cs-export-refusal').map((p) => p.textContent)).toEqual([NO_CONTOUR_LINES]);
  });
});

describe('terrain runner: a run with no lines lists no contour layer', { timeout: 120_000 }, () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => warnSpy.mockRestore());

  it('removes the contour layer an earlier run drew', async () => {
    clearTerrainCoreCache();
    // 100.00 to 100.16: a 0.05 interval draws lines, a 10 interval draws none.
    const pts: number[] = [];
    for (let x = 0; x <= 20; x++) for (let y = 0; y <= 20; y++) pts.push(x, y, 100 + 0.008 * x);
    const positions = Float32Array.from(pts);
    const added: THREE.Object3D[] = [];
    const removed: THREE.Object3D[] = [];
    const controls: unknown[] = [];
    const viewer = {
      gatherTerrainPositions: () => ({
        positions, classification: undefined, groundIsDerived: false, residentOnly: false,
        sampled: false, totalPoints: positions.length / 3, sourceUpAxis: 'z' as const,
      }),
      clouds: () => ['scan-1'],
      getCloud: () => ({ sourceFormat: 'las', sourceOrigin: [0, 0, 0], bounds: () => ({ min: [0, 0, 100], max: [20, 20, 100.16] }) }),
      layerProjectOffset: () => null,
      streamingCloud: null,
      derivedLayerHost: () => ({
        add: (o: THREE.Object3D) => { added.push(o); },
        remove: (o: THREE.Object3D) => { removed.push(o); },
        requestFrame: () => {},
      }),
    } as unknown as Viewer;
    const panel = {
      isVisible: () => true, setBusy: () => {}, setStatus: () => {}, update: () => {},
      setContourFrame: () => {}, setDerivedLayersList: () => {}, syncContourVisible: () => {},
      setContourLayerControls: (c: unknown) => { controls.push(c); },
    } as unknown as AnalysePanel;
    const runner = createTerrainAnalysisRunner({
      getViewer: () => viewer,
      getAnalysePanel: () => panel,
      getActiveId: () => 'scan-1',
      crsService: { crsRevision: () => 0, current: () => null, context: () => spatialContextFrom(null) } as unknown as CrsService,
    });

    await runner.run(0.05);
    await vi.waitFor(() => expect(controls.at(-1)).toBeTruthy(), { timeout: 20_000 });
    expect(added.length).toBeGreaterThan(0);

    await runner.run(10);
    await vi.waitFor(() => expect(controls.at(-1)).toBeNull(), { timeout: 20_000 });
    expect(removed.length).toBeGreaterThan(0);
  });
});
