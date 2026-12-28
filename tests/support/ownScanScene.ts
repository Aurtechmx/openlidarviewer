/**
 * ownScanScene.ts: the viewer, the layer service, the CRS service, the unit
 * frames and the measure controller of the app over real point clouds, for
 * tests that work on one scan while others are open.
 *
 * The viewer's constructor needs a canvas and a GPU, so its prototype is used
 * with the fields the measuring code reads. The samplers are wired with the
 * lines of that constructor, and the lasso follows the lines of `onCommit` and
 * `saveLassoVolumeIfPending` in `main.ts`. ownScanFigures, ownScanGrades and
 * lassoOwnScan check those lines in `Viewer.ts` and `main.ts`.
 */
import * as THREE from 'three/webgpu';
import { computeOrigin, recenter } from '../../src/io/coordinateBridge';
import { markSourceDigestSettled, rememberCloudFile } from '../../src/io/sourceFiles';
import { setStreamRecord, streamRecordOf } from '../../src/io/previewRecord';
import { PointCloud } from '../../src/model/PointCloud';
import { CrsService } from '../../src/geo/CrsService';
import { createAppContext } from '../../src/app/appContext';
import { createCrsCoordinator } from '../../src/app/crsCoordinator';
import { createLayerIdentityService } from '../../src/app/layerIdentityService';
import { createLayerService } from '../../src/app/LayerService';
import { moveLayerWork } from '../../src/app/layerWorkMove';
import { lassoFrame, lassoSaveTarget, type LassoScans, type LassoSource } from '../../src/app/lassoVolumeScan';
import { bindMeasureUnitFrames } from '../../src/app/measureLayerUnits';
import { buildMeasureConfidenceContext } from '../../src/app/measureConfidenceContext';
import { exportMeasurementIntegrityReport, exportMeasurementsFile } from '../../src/app/measurementExportActions';
import { ownershipViewOf } from '../../src/app/measurementOwnership';
import { createProjectFrameService } from '../../src/app/projectFrame';
import { exportGeoContext, generateReportPdf } from '../../src/app/reportExport';
import { scanFactsFromStatic } from '../../src/app/sessionScanFacts';
import { activeSpatialUpAxis } from '../../src/app/layerUpFrames';
import { spatialContextFrom, verticalMetresPerUnit, volumeClaimRefusal, volumeUnitCaveat } from '../../src/geo/SpatialContext';
import { Viewer } from '../../src/render/Viewer';
import { awaitsPlace, supportLayers, type IntegrableEntry, type WorkFigure, type WorkReads } from '../../src/render/integrableClouds';
import { ClassificationEpochs } from '../../src/render/measure/classificationEpoch';
import type { LassoEmptyReason } from '../../src/render/measure/lassoVolumeCompute';
import { MeasureController } from '../../src/render/measure/MeasureController';
import { deriveVolumeRecord } from '../../src/render/measure/measureDerivations';
import { cloudReduction, gatherVolumeBuffers, samplePolygonVolume } from '../../src/render/measure/polygonVolumeSample';
import { createProfileSectionSeam, seamClassesOf } from '../../src/render/measure/profileSectionSeam';
import { lassoStockpileResult } from '../../src/render/measure/stockpilePresenter';
import type { Measurement, MeasurementKind } from '../../src/render/measure/types';
import type { Vec3 } from '../../src/render/navMath';
import type { Inspector } from '../../src/ui/Inspector';
import { lassoEmptyReasonText, lassoPendingSave, showLassoResult, simplifyLasso, type LassoPendingSave } from '../../src/ui/LassoVolumeTool';
import { MeasurePanel } from '../../src/ui/MeasurePanel';
import { memoryPort } from '../helpers/crsTestKit';
import { installFakeDom, type FakeEl } from './measurePanelDom';

export const UTM33 = {
  epsg: 32633, name: 'WGS 84 / UTM zone 33N', linearUnit: 'metre', linearUnitToMetres: 1,
  verticalUnitToMetres: 1, verticalDatum: 'EGM2008', isGeographic: false,
};
export const UTM33_NO_DATUM = { ...UTM33, verticalDatum: null };
export const UTM31 = { ...UTM33, epsg: 32631, name: 'WGS 84 / UTM zone 31N' };
export const UTM34 = { ...UTM33, epsg: 32634, name: 'WGS 84 / UTM zone 34N' };
const US_FOOT = 1200 / 3937;
export const COLORADO_FEET = {
  epsg: 6430, name: 'NAD83(2011) / Colorado North (ftUS)', linearUnit: 'us-survey-foot', linearUnitToMetres: US_FOOT,
  verticalUnitToMetres: US_FOOT, verticalDatum: 'NAVD88', isGeographic: false,
};
export const DEGREES = { epsg: 4326, name: 'WGS 84', linearUnit: 'unknown', linearUnitToMetres: 1, isGeographic: true };

/** Where each test scan lies. */
export const AT = {
  utm33: [500_000, 4_500_000, 100], utm31: [400_000, 4_600_000, 80], utm34: [400_000, 4_600_000, 80], colorado: [3_000_000, 1_500_000, 5000], degrees: [10, 45, 100], local: [1000, 2000, 10],
} as const satisfies Record<string, Vec3>;

function scan(name: string, file: readonly Vec3[], crs: object | undefined): PointCloud {
  const origin = computeOrigin([0, 1, 2].map((k) => Math.min(...file.map((p) => p[k]!))));
  return new PointCloud({
    positions: recenter(Float64Array.from(file.flat()), origin), origin, sourceFormat: 'las', name,
    ...(crs ? { metadata: { crs } as unknown as PointCloud['metadata'] } : {}),
  });
}

/** `n` by `n` returns `step` apart, rising by `slope` along x. Return `i * n + j` lies at column i, row j. */
export function gridScan(name: string, min: Vec3, crs: object | undefined, over: { step?: number; n?: number; slope?: number } = {}): PointCloud {
  const { step = 1, n = 21, slope = 0.1 } = over;
  const file: Vec3[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) file.push([min[0] + i * step + 0.25, min[1] + j * step + 0.25, min[2] + i * step * slope + 0.25]);
  return scan(name, file, crs);
}

/** A cone 5 high with a foot of radius 5 in the middle of a flat 20 by 20 field, a return every 0.5. */
export function pileScan(name: string, min: Vec3, crs?: object): PointCloud {
  const file: Vec3[] = [];
  for (let i = 0; i < 41; i++) for (let j = 0; j < 41; j++) {
    const x = i * 0.5, y = j * 0.5;
    file.push([min[0] + x + 0.25, min[1] + y + 0.25, min[2] + Math.max(0, 5 - Math.hypot(x - 10, y - 10)) + 0.25]);
  }
  return scan(name, file, crs);
}

/** The return of {@link pileScan} at x, y of its field. */
export const pileAt = (x: number, y: number): number => x * 2 * 41 + y * 2;
/** A 14 by 14 outline around the foot of the pile. */
export const PILE_RING = [pileAt(3, 3), pileAt(17, 3), pileAt(17, 17), pileAt(3, 17)];
/** A line over the top of the pile. */
export const PILE_LINE = [pileAt(3, 10), pileAt(17, 10)];
/** The same outline as a lasso shape, as x and y of the field. */
export const LASSO_RING = [[3, 3], [17, 3], [17, 17], [3, 17]] as const;
const CANVAS = 1000;

/** The fields a scene entry of the viewer holds, as these tests read and set them. */
interface Entry {
  readonly cloud: PointCloud;
  readonly mesh: { visible: boolean; readonly position: THREE.Vector3 };
  locked?: boolean;
  compatibility?: string;
  mounted?: boolean;
}

/** Install the DOM stub the panel and the controller mount on. */
export function installOwnScanDom(): void {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
}

export function ownScanScene() {
  const none = (): void => {};
  const measure = new MeasureController({ onExit: none });
  const viewer = Object.create(Viewer.prototype) as Viewer;
  const fields: Record<string, unknown> = {
    _measure: measure, _annotate: { getAnnotations: () => [], settleCard: none, moveAnnotations: none }, _clouds: new Map(), _nextId: 1, _streaming: null, _streamingPickData: new Map(),
    _upAuthority: null, layerUp: null, layerSourceId: null,
    _resetGpuErrorHistory: none, _notifyColorContextChanged: none, refreshProjectSharedElevation: none, projectSharedElevationRange: () => null,
    _meshForCloud: () => ({ mesh: { visible: true, position: new THREE.Vector3(), geometry: { dispose: none } }, material: { dispose: none }, colorAttr: {} }),
    _scene: { add: none, remove: none }, _organized: { register: none, forget: none }, _demand: { changed: none },
    _classHistory: new Map(), _classEpochs: new ClassificationEpochs(), _selectionSnapshots: new Map(), _streamingHeartbeat: { stop: none },
    _worldUp: new THREE.Vector3(0, 0, 1), _nav: { setWorldUp: none, setBaseSpeed: none, setHasCloud: none },
    _camera: new THREE.PerspectiveCamera(50, 1, 0.1, 1000), _controls: { target: new THREE.Vector3(), update: none },
    _edlNear: { value: 0 }, _edlFar: { value: 0 }, _attnRef: { value: 0 }, _inspect: { setCoordinateContext: none },
    _canvas: { clientWidth: CANVAS, clientHeight: CANVAS }, _orthographic: false, _clip: null, _elevFilterWorld: null, _elevGpu: { isActive: () => false },
    _classFiltered: false, _classMaskUniform: { array: [] }, _intenFilterEnabled: { value: 0 }, _intenFilterMin: { value: 0 }, _intenFilterMax: { value: 0 }, _colorLegend: { intensityExtent: () => null },
  };
  for (const [k, value] of Object.entries(fields)) Object.defineProperty(viewer, k, { value, writable: true, configurable: true });
  const inside = viewer as unknown as {
    _clouds: Map<string, Entry & Record<string, unknown>>;
    _streamingPickData: Map<string, { key: string; decoded: { positions: Float32Array } }>;
    _streamingMayCombine(statics: number): boolean;
    _workReads(on?: readonly string[]): WorkReads<Entry>;
    _workRefusal(figure: WorkFigure, on: readonly string[], apart?: boolean): string | null;
    readonly _camera: THREE.PerspectiveCamera;
  };

  // The lines of the viewer's constructor.
  measure.setSnapLayers(() => inside._clouds as never, () => !!viewer.streamingCloud, (on) => supportLayers(inside._clouds as never, on, (e: IntegrableEntry & Pick<Entry, 'cloud'>) => viewer.layerSourceId?.(e.cloud) ?? e.cloud.name));
  const seam = createProfileSectionSeam({
    layers: () => [...inside._clouds.values()].map((e) => ({
      mesh: e.mesh, locked: e.locked, compatibility: e.compatibility as never, mounted: e.mounted, placement: e.placement as never,
      id: viewer.layerSourceId?.(e.cloud) ?? e.cloud.name, displayName: e.cloud.name, positions: e.cloud.positions,
      channels: { rgb: e.cloud.colors, intensity: e.cloud.intensity, classification: e.cloud.classification, classificationFlags: e.cloud.classificationFlags } as never,
      bounds: null, truncation: null, reductionSource: e.cloud, classes: seamClassesOf(e.cloud, 0),
    })),
    residentNodes: () => [...inside._streamingPickData.values()].map((e) => ({ key: e.key, positions: e.decoded.positions, channels: null })),
    streamingMayCombine: (statics) => inside._streamingMayCombine(statics),
    worldUp: () => measure.worldUp,
    streamingCoverage: () => (viewer.streamingCloud ? { residentNodes: 1, knownNodes: 9 } as never : null),
    streamingLayerId: () => streamRecordOf(viewer.streamingCloud)?.layerId ?? null,
  });
  Object.defineProperty(viewer, 'profileSeam', { value: seam, configurable: true });
  measure.setProfileSampler((a, b, opts) => seam.sampleSeries(a, b, opts));
  measure.profileChartRefusal = (on, apart) => inside._workRefusal('profile', on, apart);
  measure.volumeRefusal = (on, apart) => inside._workRefusal('volume', on, apart);
  measure.scanUnplaced = () => [...inside._clouds.values()].some((e) => awaitsPlace(e as IntegrableEntry));
  measure.setVolumeSampler((polygon, referenceZ, up = measure.worldUp, on) => {
    const reads = inside._workReads(on);
    const { buffers, total, streamingPoints, reductions } = gatherVolumeBuffers(
      reads.clouds as never, (n) => (reads.stream && inside._streamingMayCombine(n) ? [...inside._streamingPickData.values()].map((e) => e.decoded) : []) as never, cloudReduction as never,
    );
    return total === 0 ? null : { record: samplePolygonVolume(buffers, total, polygon, referenceZ, up, reductions), residentOnly: streamingPoints > 0 };
  });

  // Each file is given the id `layer-` and its name, and gets it back when it opens again.
  let opening = '';
  const identity = createLayerIdentityService({ generateId: () => `layer-${opening}` });
  const stableIdFor = (id: string): string => identity.stableIdFor(id)!;
  const cloudIdOf = (cloud: unknown): string => viewer.clouds().find((i) => viewer.getCloud(i) === cloud) ?? '';
  const streamId = (): string | null => streamRecordOf(viewer.streamingCloud)?.layerId ?? null;
  let active: string | null = null;
  // `openScan.ts` layerOf: a layer has a stable id for a pick while another scan is open beside it.
  measure.setLayerResolver((layer) => {
    const open = viewer.clouds().length, id = cloudIdOf(layer);
    if (layer != null && layer === viewer.streamingCloud) return open > 0 ? streamId() : null;
    return id && open > (viewer.streamingCloud ? 0 : 1) ? stableIdFor(id) : null;
  });
  identity.ensureStoresWired([measure], () => active, () => viewer.clouds().length);

  const context = createAppContext();
  const crs = new CrsService(memoryPort());
  const units = bindMeasureUnitFrames(measure, {
    activeId: () => active, clouds: () => viewer.clouds(), cloud: (id) => viewer.getCloud(id), stableIdFor, crs,
    projectOffset: (id) => viewer.layerProjectOffset(id), streaming: () => viewer.streamingCloud,
  });
  crs.subscribe(() => units.onCrsChange());
  const toasts: string[] = [];
  const service = createLayerService({
    identity, showToast: (m) => { toasts.push(m); },
    onLayersMoved: (moved, tell) => moveLayerWork(moved, { viewer, identity, views: [], showToast: tell }),
    getViewer: () => viewer,
    getInspector: () => new Proxy({}, { get: () => none }) as Inspector,
    context, refreshCompass: none, projectFrame: createProjectFrameService(context),
    resolveCrs: (name, detected, identity) => crs.resolveFor({ name, detected: detected ?? undefined, source: 'las-vlr', identity }),
  });
  const coordinator = createCrsCoordinator({
    crsService: crs, getViewer: () => viewer, isViewerReady: () => true, getActiveId: () => active, debug: true, onOverrideApplied: () => service.refreshCrsFlags(),
  });
  const activate = (id: string): void => {
    active = id;
    coordinator.refreshCrsForStaticCloud(viewer.getCloud(id)!);
  };
  const files = new Map<string, File>();
  const settle = (id: string): void => {
    const name = viewer.getCloud(id)!.name;
    markSourceDigestSettled(files.get(id)!, [...name].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('').padEnd(64, '0').slice(0, 64));
  };

  const activeCloud = (): PointCloud | null => (active ? viewer.getCloud(active) ?? null : null);
  const said: string[] = [];
  const saved: { name: string; text: string }[] = [];
  const reports: Record<string, unknown>[] = [];
  const save = (name: string, text: string): void => { saved.push({ name, text }); };
  const reportDeps = {
    viewerReady: Promise.resolve(), getViewer: () => viewer, scans: { get activeId() { return active; }, activeCloud }, crsCurrent: () => crs.current(), classScopeStamp: () => '',
    baseName: (n: string) => n.replace(/\.[^.]+$/, ''), dropZone: { setError: (m: string) => said.push(m) }, debug: true, measurementOwnership: () => ownershipViewOf(viewer, stableIdFor, active),
    loadReportEngine: async () => ({
      DEFAULT_TEMPLATE_ID: 'survey-summary', normalizeReportTemplateId: (i: string) => i, getReportTemplate: () => ({ label: 'Survey Summary' }), resolveExportDigests: async () => ({}),
      composeReportInputs: (i: unknown) => i, generateReport: async (i: unknown) => { reports.push(i as Record<string, unknown>); return { blob: new Blob([]), failedSections: [] }; },
    }),
  };
  const geo = () => exportGeoContext(reportDeps as never);
  const upAxis = () => activeSpatialUpAxis({ activeCloud: () => activeCloud() ?? undefined, streaming: () => !!viewer.streamingCloud, crs } as never);
  const exportDeps = {
    measure, geo, layers: { view: viewer, stableIdFor }, frameSource: { activeId: () => active, activeGeo: geo, activeUpAxis: upAxis, cloud: (id: string) => viewer.getCloud(id), classificationEpoch: () => 0, crs },
    refuse: (m: string) => said.push(m), upAxis, baseName: reportDeps.baseName, downloadText: save, downloadCsv: save, notify: none,
    loadMeasurementExport: () => import('../../src/export/measurementExport'), loadMeasurementReport: () => import('../../src/export/measurementReport'),
    activeClassificationEpoch: () => 0, appVersion: 'test', now: () => '2026-12-27T00:00:00.000Z',
  };

  const lassoScans = (): LassoScans => ({ viewer, crs, activeId: active, stableIdFor });
  let pendingLasso: (LassoPendingSave & LassoSource) | null = null;
  let toast = { text: '', actions: [] as string[] };
  const show = (text: string, actions: readonly { readonly label: string }[] = []): void => { toast = { text, actions: actions.map((a) => a.label) }; };

  return {
    viewer, measure, seam, crs, units, service, stableIdFor, activate, settle, toasts,
    active: () => active,
    /** Set the coordinate system of the active scan by hand. */
    override: (o: Parameters<typeof coordinator.handleCrsOverride>[0]): void => coordinator.handleCrsOverride(o),
    entry: (id: string): Entry => inside._clouds.get(id)!,

    /**
     * Open a scan the way `openScan.ts` does. With `settled: false` its checksum
     * is still running. `pause` runs where the open waits for a frame, before
     * the scan is placed.
     */
    open(cloud: PointCloud, over: { settled?: boolean; pause?: () => void } = {}): string {
      const file = new File(['x'], cloud.name);
      rememberCloudFile(cloud, file);
      const prior = viewer.clouds();
      const id = viewer.addCloud(cloud);
      files.set(id, file);
      if (over.settled !== false) settle(id);
      opening = cloud.name;
      identity.bindOnLoad(id, { ...scanFactsFromStatic(cloud), origin: cloud.sourceOrigin }, cloud.name, prior);
      if (prior.length === 1) measure.claimUnowned(stableIdFor(prior[0]!));
      viewer.layerSourceId = (c) => stableIdFor(cloudIdOf(c));
      activate(id);
      over.pause?.();
      service.refreshCrsFlags();
      return id;
    },
    /** Close a scan the way `main.ts` removeCloud does. */
    remove(id: string): void {
      const cloud = viewer.getCloud(id)!;
      viewer.removeCloud(id);
      const [survivor] = viewer.clouds();
      if (active === id) {
        if (survivor) activate(survivor);
        else active = null;
      }
      service.refreshCrsFlags();
      coordinator.forgetLayer(cloud);
    },
    show(id: string, on: boolean): void { inside._clouds.get(id)!.mesh.visible = on; measure.invalidateSnap(); },
    lock(id: string, on: boolean): void { inside._clouds.get(id)!.locked = on; measure.invalidateSnap(); },
    /** A large LAS streamed beside the static layers, with `positions` loaded so far. */
    stream(renderOrigin: Vec3, positions: Float32Array, crsInfo: object): unknown {
      const cloud = {
        id: 'stream-1', kind: 'tiles', name: 'stream.las', sourcePointCount: 9_000_000, residentPointCount: positions.length / 3, renderOrigin, frame: { renderWorldUp: () => [0, 0, 1] },
        localBounds: () => [0, 0, 0, 100, 100, 50], dataBounds: () => [0, 0, 0, 100, 100, 50], counts: () => ({ resident: 1, known: 9 }), availableColorModes: () => ['rgb'], crs: () => crsInfo, close: async () => {}, octree: { store: { size: 9 }, isComplete: true },
      };
      setStreamRecord(cloud, { layerId: 'stream', sourceFingerprint: 'stream', sourceName: 'stream.las', sourceOrigin: renderOrigin, sourceToProject: [0, 0, 0], upAxis: 'z' } as never);
      Object.assign(viewer, { _streaming: { cloud, scheduler: { stop: none }, renderer: { dispose: none, residentChunks: () => [{ positions }] } } });
      inside._streamingPickData.set('0-0-0-0', { key: '0-0-0-0', decoded: { positions } });
      coordinator.refreshCrsForStreamingCloud(cloud as never);
      return cloud;
    },

    /** The scene position return `i` of scan `id` is drawn at. */
    drawn(id: string, i: number): Vec3 {
      const at = inside._clouds.get(id)!.mesh.position, p = viewer.getCloud(id)!.positions;
      return [p[i * 3]! + at.x, p[i * 3 + 1]! + at.y, p[i * 3 + 2]! + at.z];
    },
    /** Draw a measurement on returns of scan `id`, or on the given positions as picks of it. */
    draw(id: string, kind: MeasurementKind, picks: readonly (number | Vec3)[]): Measurement {
      measure.setActive(true);
      measure.setKind(kind);
      for (const p of picks) measure.addPoint(typeof p === 'number' ? this.drawn(id, p) : p, viewer.getCloud(id));
      measure.finishCurrent();
      return measure.getMeasurements().at(-1)!;
    },
    /** Drag vertex `vi` of a measurement to `to`, picked on scan `id` or on none, or with a null `to` where nothing is under the pointer. */
    drag(m: Measurement, vi: number, to: Vec3 | null, id?: string): void {
      const rect = () => ({ left: 0, top: 0, width: 200, height: 100 });
      const hand = measure as unknown as { _lastCanvas: unknown; _draw: { element: { getBoundingClientRect: unknown } }; _handlePointerDown(e: unknown): void; _handleDragMove(e: unknown): void; _endDrag(e: unknown): void };
      measure.setActive(true);
      measure.setPicker(() => to && { point: to, layer: id === undefined ? undefined : viewer.getCloud(id) });
      hand._lastCanvas = { clientWidth: 200, clientHeight: 100, getBoundingClientRect: rect };
      hand._draw.element.getBoundingClientRect = rect;
      hand._handlePointerDown({ target: { dataset: { mid: m.id, vi: String(vi) } }, clientX: 50, clientY: 50, preventDefault: none });
      hand._handleDragMove({ clientX: 70, clientY: 50, pointerType: 'mouse' });
      hand._endDrag({ clientX: 70, clientY: 50 });
    },
    /**
     * Draw a lasso from straight above around `ring`, x and y of scan `id` or of
     * the scene without one, and give the toast it shows.
     */
    lasso(id: string | null, ring: readonly (readonly [number, number])[] = LASSO_RING): { text: string; actions: string[] } {
      const at = id === null ? new THREE.Vector3() : inside._clouds.get(id)!.mesh.position, cam = inside._camera;
      const [cx, cy] = [0, 1].map((k) => ring.reduce((sum, p) => sum + p[k]!, 0) / ring.length) as [number, number];
      cam.position.set(cx + at.x, cy + at.y, at.z + 60); cam.up.set(0, 1, 0); cam.lookAt(cx + at.x, cy + at.y, at.z);
      cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
      const drawn = ring.map(([x, y]) => { const p = new THREE.Vector3(x + at.x, y + at.y, 0.25 + at.z).project(cam); return { x: (p.x * 0.5 + 0.5) * CANVAS, y: (1 - (p.y * 0.5 + 0.5)) * CANVAS }; });

      const on = lassoFrame(lassoScans()), ctx = on.crs ? spatialContextFrom(on.crs) : crs.context(), lin = ctx.linearUnitToMetres;
      const vert = verticalMetresPerUnit(ctx, 'horizontal') ?? lin;
      let empty: LassoEmptyReason = 'too-few';
      const out = viewer.computeLassoVolume(simplifyLasso(drawn), 0.05, lin, ctx.linearUnitKnown, vert, 'through-surfaces', (r) => { empty = r; }, active);
      if (out === null) { pendingLasso = null; show(lassoEmptyReasonText(empty)); return toast; }
      const lin2 = lin * lin, vol = lin2 * vert;
      const ps = deriveVolumeRecord(out.result, out.referenceZ, out.volumeMethod), stock = lassoStockpileResult(ps, out.stockpileInputs, vol);
      const save = lassoPendingSave(out, stock.record ?? ps), from = on.sourceOf(out); pendingLasso = save && { ...save, ...from };
      const budgetCaption = from.clause;
      const crsVerdict = on.verdict, volumeRefused = volumeClaimRefusal(ctx, crsVerdict);
      if (volumeRefused) { show(`Volume can't be claimed in ${on.crsName}: ${volumeRefused}`, [{ label: 'Learn why' }]); pendingLasso = null; return toast; }
      showLassoResult(show, {
        headline: stock.headline, brief: stock.brief, footprintAreaM2: out.result.footprintArea * lin2, selectedCount: out.selectedCount, streamed: out.stockpileInputs.options.streamingContributed === true,
        hullFootprint: out.footprintBasis === 'convex-hull', budgetCaption, crsCaveat: volumeUnitCaveat(ctx), clause: out.selectionBasis.clause, suffix: stock.suffix, obliqueClause: stock.obliqueClause,
        unresolved: measure.lassoUnresolved(out.polygon3D, stock.record ?? ps, from.scans[0]?.layer),
      }, { again: none, ...(pendingLasso && crsVerdict.canSaveMeasurement ? { save: none } : {}) });
      return toast;
    },
    /** Press Save on the lasso result and give the toast; the volume saved is the last measurement. */
    saveLasso(): string {
      if (!pendingLasso) return '';
      const payload = pendingLasso;
      pendingLasso = null;
      const { layer, refusal } = lassoSaveTarget(lassoScans(), payload);
      if (refusal) return refusal;
      const id = measure.addLassoVolumeMeasurement({
        polygon: payload.polygon.map((p) => [p[0], p[1], p[2]] as Vec3), volume: payload.volume,
        residentOnly: payload.residentOnly, stream: viewer.streamingCloud, layer, up: payload.up,
      });
      return id ? 'Saved to Measurements list.' : 'Lasso volume could not be saved: try drawing the shape again.';
    },
    /** The text of each row of the Measurements panel. */
    rows(): string[] {
      const panel = new MeasurePanel({ onDelete: none, onRename: none, onExport: none, onImport: none, getUnitSystem: () => 'metric' });
      panel.setConfidenceContext(buildMeasureConfidenceContext({ measure, clouds: () => viewer.clouds() }, crs.current() as never, crs.context()));
      panel.update(measure.getSummaries());
      return (panel.element as unknown as FakeEl).querySelectorAll('.olv-mp-row-stack').map((r) => r.textContent.replace(/\s+/g, ' '));
    },
    /** The measurements file in `format`, `json` for the integrity report, or what the export said about writing none. */
    async file(format: 'csv' | 'geojson' | 'json'): Promise<{ text: string | null; said: string[] }> {
      saved.length = 0; said.length = 0;
      await (format === 'json' ? exportMeasurementIntegrityReport(exportDeps as never) : exportMeasurementsFile(format, exportDeps as never));
      return { text: saved[0]?.text ?? null, said: [...said] };
    },
    /** What the PDF report is composed from. */
    async report(): Promise<{ measurements: { name: string }[]; measurementValues: Map<string, string>; measurementsWithheld: string | null }> {
      reports.length = 0;
      await generateReportPdf('survey-summary', reportDeps as never, () => {});
      return reports[0] as never;
    },
  };
}

export type OwnScanScene = ReturnType<typeof ownScanScene>;

/** The columns of a measurements CSV, one record per row. */
export function csvRecords(text: string): Record<string, string>[] {
  const [head, ...lines] = text.trim().split('\n').map((l) => l.split(','));
  return lines.map((c) => Object.fromEntries(head!.map((h, i) => [h, c[i] ?? ''])));
}
