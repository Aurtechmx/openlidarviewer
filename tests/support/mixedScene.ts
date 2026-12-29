/**
 * tests/support/mixedScene.ts
 *
 * Several scans open at once, read by the shipped parts: the viewer's layer
 * bookkeeping, the layer service, the CRS service, the unit frames, the measure
 * controller, the Measurements panel and the exports. The GPU, the camera and a
 * streamed file are stand-ins. The wiring follows `src/main.ts` and
 * `src/app/measurePanelMount.ts`; `tests/activeScanBesideStream.test.ts` checks
 * that wiring in both files.
 *
 * A test file that draws rows needs
 * `vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }))`.
 */
import * as THREE from 'three/webgpu';
import { FakeEl, installFakeDom } from './measurePanelDom';
import { createAppContext } from '../../src/app/appContext';
import { wireCoordinateHud } from '../../src/app/coordinateHudMount';
import { createCrsCoordinator } from '../../src/app/crsCoordinator';
import { makeExportCrsResolver, makePickFrames, makeStreamingCrsResolver, streamCrsReads } from '../../src/app/exportCrsResolver';
import { exportSiteKml, siteKmlStatus, type KmlActionDeps } from '../../src/app/kmlActions';
import { lassoFrame, lassoSaveTarget, type LassoScans } from '../../src/app/lassoVolumeScan';
import { activeSpatialUpAxis } from '../../src/app/layerUpFrames';
import { createLayerService } from '../../src/app/LayerService';
import { buildMeasureConfidenceContext } from '../../src/app/measureConfidenceContext';
import { bindMeasureUnitFrames } from '../../src/app/measureLayerUnits';
import { buildResultModel } from '../../src/app/measureResultModel';
import { collectMeasurementFindings, exportMeasurementsFile, measurementFileFormats, type MeasurementExportActionDeps } from '../../src/app/measurementExportActions';
import { ownershipViewOf, pickedScanId } from '../../src/app/measurementOwnership';
import { capturePointExportRequest, writePointExport } from '../../src/app/pointExportRequest';
import { createProcessStudioFromShell, type ProcessStudioShell } from '../../src/app/processStudioMount';
import { createProjectFrameService } from '../../src/app/projectFrame';
import { exportGeoContext, generateReportPdf, type GeoExportContext, type ReportExportDeps } from '../../src/app/reportExport';
import { gatherScanStoryInputs } from '../../src/app/scanSummaryFacts';
import { createTerrainAnalysisRunner, terrainBlockReason } from '../../src/app/terrainAnalysisRunner';
import { convertCloudForDownload } from '../../src/convert/convertCloud';
import type { ConvertOptions } from '../../src/convert/types';
import * as kmlExport from '../../src/export/kmlExport';
import * as measurementExport from '../../src/export/measurementExport';
import * as measurementReport from '../../src/export/measurementReport';
import { CrsService, datasetIdentity } from '../../src/geo/CrsService';
import { spatialContextFrom, verticalMetresPerUnit, volumeClaimRefusal, volumeUnitCaveat, type SpatialUpAxis } from '../../src/geo/SpatialContext';
import { computeOrigin, recenter } from '../../src/io/coordinateBridge';
import type { CrsInfo } from '../../src/io/crs';
import * as exporters from '../../src/io/exporters';
import { isPreviewRecord, setStreamRecord, streamRecordOf } from '../../src/io/previewRecord';
import { rememberCloudFile } from '../../src/io/sourceFiles';
import { PointCloud } from '../../src/model/PointCloud';
import type { Annotation } from '../../src/render/annotate/types';
import { InspectTool, type CoordinateContext } from '../../src/render/InspectTool';
import { MeasureController, type MeasurementSummary } from '../../src/render/measure/MeasureController';
import type { MeasureSceneContext } from '../../src/render/measure/measureConfidence';
import { deriveVolumeRecord } from '../../src/render/measure/measureDerivations';
import { lassoStockpileResult } from '../../src/render/measure/stockpilePresenter';
import type { Measurement, MeasurementKind } from '../../src/render/measure/types';
import type { Vec3 } from '../../src/render/navMath';
import type { PointInfo } from '../../src/render/pointInfo';
import { Viewer } from '../../src/render/Viewer';
import { exportDigests } from '../../src/science/exportDigestRecord';
import type { AnalyseContoursResult } from '../../src/terrain/contour/analyseContours';
import type { DxfLinearUnit } from '../../src/terrain/contour/dxfContours';
import type { LaunchFrameContext } from '../../src/terrain/contourStudio/contourStudioLaunchStateFromResult';
import type { AnalysePanel } from '../../src/ui/AnalysePanel';
import type { Inspector } from '../../src/ui/Inspector';
import { lassoPendingSave, showLassoResult } from '../../src/ui/LassoVolumeTool';
import type { MapSheetEnv } from '../../src/ui/mapSheetBuild';
import { MeasurePanel } from '../../src/ui/MeasurePanel';

/** EPSG:32633 with metres up and a named vertical datum. */
export const UTM33: CrsInfo = {
  source: 'wkt', epsg: 32633, name: 'WGS 84 / UTM zone 33N', linearUnit: 'metre', linearUnitToMetres: 1,
  verticalUnitToMetres: 1, verticalDatum: 'EGM2008', isGeographic: false,
};
/** The same grid with no vertical datum: its heights are not proven to match another scan's. */
export const UTM33_NO_DATUM: CrsInfo = { ...UTM33, verticalDatum: undefined };
/** The same grid with neither a vertical unit nor a vertical datum. */
export const UTM33_FLAT: CrsInfo = { ...UTM33_NO_DATUM, verticalUnitToMetres: undefined };
export const UTM31: CrsInfo = { ...UTM33, epsg: 32631, name: 'WGS 84 / UTM zone 31N' };
export const US_FOOT = 1200 / 3937;
/** NAD83(2011) / Colorado North, US survey feet on every axis. */
export const COLORADO_FEET: CrsInfo = {
  source: 'wkt', epsg: 6430, name: 'NAD83(2011) / Colorado North (ftUS)', linearUnit: 'us-survey-foot', linearUnitToMetres: US_FOOT,
  verticalUnitToMetres: US_FOOT, verticalDatum: 'NAVD88', isGeographic: false,
};

/** A square of returns `step` apart on a slope of one in ten along x. The returns sit a quarter unit in from `min`; `classes` are given to them in turn. */
export function gridTile(name: string, min: Vec3, crs: CrsInfo | undefined, more: { step?: number; n?: number; format?: string; slope?: number; classes?: readonly number[] } = {}): PointCloud {
  const { step = 1, n = 21, format = 'las', slope = 0.1 } = more;
  const file: number[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) file.push(min[0] + i * step + 0.25, min[1] + j * step + 0.25, min[2] + i * step * slope + 0.25);
  const origin = computeOrigin([min[0] + 0.25, min[1] + 0.25, min[2] + 0.25]);
  return new PointCloud({
    positions: recenter(Float64Array.from(file), origin), origin, sourceFormat: format as never, name,
    ...(crs ? { metadata: { crs } as unknown as PointCloud['metadata'] } : {}),
    ...(more.classes ? { classification: Uint8Array.from({ length: n * n }, (_, i) => more.classes![i % more.classes!.length]!) } : {}),
  });
}

/** The index of the return `i` steps along x and `j` along y in a tile of `n` by `n`. */
export const at = (i: number, j: number, n = 21): number => i * n + j;

/** The page the panel and the measure bar draw on. Call it before a scene is opened. */
export function installPage(): void {
  installFakeDom({ ns: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
}

interface Entry { readonly cloud: PointCloud; readonly mesh: { readonly position: THREE.Vector3; visible: boolean }; readonly compatibility?: string; readonly mounted?: boolean }

/** What the report assembly handed to the report engine. */
export interface ReportSeen {
  readonly subtitle: string;
  readonly metadata: { readonly fileName: string; readonly format: string; readonly sourcePointCount: number; readonly crsName?: string };
  readonly measurements: readonly Measurement[];
  readonly measurementsWithheld: string | null;
  readonly measurementValues: ReadonlyMap<string, string>;
  readonly annotations: readonly Annotation[];
  readonly annotationsWithheld: string | null;
  readonly unitToMetres: number;
  readonly sourceMetadata?: unknown;
  readonly provenance?: { readonly label: string };
  readonly terrainSummaryFacts?: { readonly reliefM: number | null; readonly rmseZM: number | null };
}

export function openMixedScene() {
  const none = (): void => {};
  const measure = new MeasureController({ onExit: none, getPickRay: () => null, getPointAt: () => null } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  const viewer = Object.create(Viewer.prototype) as Viewer;
  const annotations: Annotation[] = [];
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  const inspect = new InspectTool(() => camera, new FakeEl('canvas') as unknown as HTMLCanvasElement, { onExit: none });
  const fields: Record<string, unknown> = {
    _measure: measure, _annotate: { getAnnotations: () => annotations }, _clouds: new Map(), _nextId: 1, _streaming: null, _upAuthority: null, layerUp: null, layerSourceId: null,
    _resetGpuErrorHistory: none, _notifyColorContextChanged: none, refreshProjectSharedElevation: none, projectSharedElevationRange: () => null,
    _meshForCloud: () => ({ mesh: { visible: true, position: new THREE.Vector3(), geometry: { dispose: none } }, material: { dispose: none }, colorAttr: {} }),
    _scene: { add: none, remove: none }, _organized: { register: none, forget: none, layerIdOf: (c: unknown) => idOf(c) }, _demand: { changed: none },
    _classHistory: new Map(), _classEpochs: { forget: none, current: () => 0 }, _selectionSnapshots: new Map(), _streamingHeartbeat: { stop: none },
    _streamingPickData: new Map(), profileSeam: { fullyResident: () => false },
    _worldUp: new THREE.Vector3(0, 0, 1), _nav: { setWorldUp: none, setBaseSpeed: none, setHasCloud: none },
    _camera: camera, _controls: { target: new THREE.Vector3(), update: none },
    _edlNear: { value: 0 }, _edlFar: { value: 0 }, _attnRef: { value: 0 },
    _inspect: inspect,
  };
  for (const [k, value] of Object.entries(fields)) Object.defineProperty(viewer, k, { value, writable: true, configurable: true });
  const entries = (): Map<string, Entry> => (viewer as unknown as { _clouds: Map<string, Entry> })._clouds;
  measure.setSnapLayers(() => entries() as never, () => !!viewer.streamingCloud);

  // A scan opened again keeps its id; of two open scans of one file name the later one gets another.
  const second = new Set<string>();
  const stableIdFor = (id: string): string | null => { const c = viewer.getCloud(id); return c ? `layer-${c.name}${second.has(id) ? '-2' : ''}` : null; };
  const idOf = (c: unknown): string | undefined => viewer.clouds().find((i) => viewer.getCloud(i) === c);
  viewer.layerSourceId = (c) => stableIdFor(idOf(c) ?? '');
  // `openScan.ts`: a pick records its layer once two are open, a stream counted as one. A pick on the stream records the stream.
  measure.setLayerResolver(
    (c) => {
      const open = viewer.clouds().length, stream = streamRecordOf(c);
      if (stream) return open > 0 || isPreviewRecord((c as { id: string }).id) ? stream.layerId : null;
      return open > (streamRecordOf(viewer.streamingCloud) ? 0 : 1) ? stableIdFor(idOf(c) ?? '') : null;
    },
    (c) => pickedScanId(viewer as unknown as Parameters<typeof pickedScanId>[0], stableIdFor, c),
  );

  const context = createAppContext();
  const stored = new Map<string, object>();
  const crs = new CrsService({
    get: (k: string) => stored.get(k), set: (k: string, o: object) => { stored.set(k, { ...o, updatedAt: 1 }); }, clear: (k: string) => { stored.delete(k); },
  } as never);
  let active: string | null = null;
  const scans = { get activeId() { return active; }, activeCloud: () => (active ? viewer.getCloud(active) ?? null : null) };
  const units = bindMeasureUnitFrames(measure, {
    activeId: () => active, clouds: () => viewer.clouds(), cloud: (id) => viewer.getCloud(id), stableIdFor, crs,
    projectOffset: (id) => viewer.layerProjectOffset(id), streaming: () => viewer.streamingCloud,
  });
  crs.subscribe(() => units.onCrsChange());
  const activeScan = { activeCloud: () => scans.activeCloud(), streaming: () => !!viewer.streamingCloud, crs };
  const streamCrs = streamCrsReads(crs, () => (active ? viewer.streamingCloud : null));
  viewer.setExportCrsResolver(makeExportCrsResolver({
    current: () => crs.current(), activeCloud: () => scans.activeCloud(),
    resolveForCloud: (c) => crs.resolveFor({ name: c.name, detected: c.metadata?.crs ?? undefined, source: 'las-vlr', identity: datasetIdentity(c) }),
  }));
  viewer.setResolvedActiveCrs(makeStreamingCrsResolver(() => viewer.streamingCloud, crs));
  viewer.setPickFrames(makePickFrames(viewer, crs));
  const lassoScans = (): LassoScans => ({ viewer, crs, activeId: active, stableIdFor });
  const service = createLayerService({
    getViewer: () => viewer, getInspector: () => new Proxy({}, { get: () => none }) as Inspector,
    context, refreshCompass: none, projectFrame: createProjectFrameService(context),
    resolveCrs: (name, detected, identity) => crs.resolveFor({ name, detected: detected ?? undefined, source: 'las-vlr', identity }),
  });
  const frameChanges: object[] = [];
  const coordinator = createCrsCoordinator({
    crsService: crs, getViewer: () => viewer, isViewerReady: () => true, getActiveId: () => active, debug: false,
    onOverrideApplied: () => service.refreshCrsFlags(), onFrameChange: [(source) => { frameChanges.push(source); }],
  });
  const resolveActive = (): void => {
    const c = scans.activeCloud();
    if (c) coordinator.refreshCrsForStaticCloud(c);
  };
  const streamSceneChanged = (): void => coordinator.streamSceneChanged();
  const publishStream = (): void => coordinator.refreshCrsForStreamingCloud(viewer.streamingCloud as unknown as Parameters<typeof coordinator.refreshCrsForStreamingCloud>[0]);
  let streams = 0;

  const said: string[] = [];
  const files: { name: string; text: string }[] = [];
  const reports: ReportSeen[] = [];
  /** The run the Analyse panel holds. */
  let terrain: AnalyseContoursResult | null = null;
  const baseName = (n: string): string => n.replace(/\.[^.]+$/, '');
  const save = (name: string, text: string): void => { files.push({ name, text }); };
  const ownership = () => ownershipViewOf(viewer, stableIdFor, active);
  const reportDeps: ReportExportDeps = {
    viewerReady: Promise.resolve(), getViewer: () => viewer, scans: scans as unknown as ReportExportDeps['scans'],
    crsCurrent: () => crs.current(), measurementOwnership: ownership, loadMeasurementFormats: async () => () => measurementFileFormats(exportDeps),
    classScopeStamp: () => '', baseName, dropZone: { setError: (m) => { said.push(m); } }, debug: true,
    terrainResult: () => terrain,
    loadReportEngine: (async () => ({
      DEFAULT_TEMPLATE_ID: 'survey-summary', normalizeReportTemplateId: (i: string) => i, getReportTemplate: () => ({ label: 'Survey Summary' }), resolveExportDigests: async () => ({}),
      composeReportInputs: (i: unknown) => i, generateReport: async (i: ReportSeen) => { reports.push(i); return { blob: new Blob([]), failedSections: [] }; },
    })) as unknown as ReportExportDeps['loadReportEngine'],
  };
  const geo = (): GeoExportContext => exportGeoContext(reportDeps);
  const activeUpAxis = (): SpatialUpAxis => activeSpatialUpAxis(activeScan);
  const exportDeps: MeasurementExportActionDeps = {
    measure, geo, layers: { view: viewer, stableIdFor },
    frameSource: { activeId: () => active, activeGeo: geo, activeUpAxis, cloud: (id) => viewer.getCloud(id), classificationEpoch: () => 0, crs },
    refuse: (m) => { said.push(m); }, notify: (m) => { said.push(m); }, upAxis: activeUpAxis, baseName, downloadText: save, downloadCsv: save,
    loadMeasurementExport: async () => measurementExport, loadMeasurementReport: async () => measurementReport,
    activeClassificationEpoch: () => 0, appVersion: 'test', now: () => '2026-01-01T00:00:00.000Z',
  };
  const kmlDeps: KmlActionDeps = {
    hasViewer: () => true, geo,
    crsCurrent: () => crs.current(),
    upAxis: activeUpAxis, isGeographic: () => crs.context().horizontalMetricRefused, verticalRefused: () => crs.context().verticalMetricRefused,
    annotations: () => annotations, measurements: () => measure.getMeasurements(), layerCount: () => viewer.clouds().length,
    sceneOffset: () => (active ? viewer.layerProjectOffset(active) : null), sourceScan: () => [scans.activeCloud(), viewer.streamingCloud],
    measurementOwnership: ownership, viewpoints: () => [], worldUp: () => measure.worldUp, unitToMetres: () => measure.unitToMetres,
    scanExtent: () => {
      const c = scans.activeCloud();
      if (!c) return null;
      const b = c.bounds();
      return { extent: { minX: b.min[0], minY: b.min[1], maxX: b.max[0], maxY: b.max[1] }, basis: 'the resident points', upAxis: activeUpAxis() };
    },
    scanHullPositions: () => null, baseName, downloadText: save, setError: (m) => { said.push(m); }, loadKmlExport: async () => kmlExport,
  };
  /** What one export wrote and said. */
  const run = async (go: () => Promise<unknown>): Promise<{ files: { name: string; text: string }[]; said: string[] }> => {
    files.length = 0;
    said.length = 0;
    await go();
    return { files: files.splice(0), said: said.splice(0) };
  };

  const facts = (): MeasureSceneContext => buildMeasureConfidenceContext(viewer, crs.current(), crs.context());
  const panel = (): FakeEl => {
    const p = new MeasurePanel({ onDelete: none, onRename: none, onExport: none, onImport: none, getUnitSystem: () => measure.unitSystem });
    p.setConfidenceContext(facts());
    p.update(measure.getSummaries());
    return p.element as unknown as FakeEl;
  };

  const scene = {
    measure, viewer, crs, coordinator, units, service, annotations, scans, stableIdFor, reportDeps, exportDeps, kmlDeps,
    /** The systems stored on this computer, by key. */
    stored,
    /** The system a reader of the stream takes. */
    streamCrs,
    /** The scan each frame change was reported for. */
    frameChanges,
    /** Process Studio over the scene, reading the classes `classLegend` shows. */
    studio: (classLegend: ProcessStudioShell['classLegend']) => createProcessStudioFromShell({
      getViewer: () => viewer, getActiveCloud: () => scans.activeCloud(), getActiveLayerId: () => active ?? (viewer.streamingCloud as { readonly id: string } | null)?.id ?? null,
      crsService: crs, classLegend, resolveLayerCrs: (name, detected, identity) => crs.resolveFor({ name, detected: detected ?? undefined, source: 'las-vlr', identity }),
      soloLayer: none, classifyScan: none, focusCrs: none, focusLayers: none, addDataset: none,
    }),
    /** The context the point inspector uses to place a pick whose scan gives no frame. */
    inspectContext: () => (inspect as unknown as { readonly _coordContext: CoordinateContext })._coordContext,
    /** Open a scan. It becomes the active one; the work of a scan that was open alone is stamped as its own. */
    open(cloud: PointCloud): string {
      const prior = viewer.clouds();
      const id = viewer.addCloud(cloud);
      if (prior.some((i) => viewer.getCloud(i)!.name === cloud.name)) second.add(id);
      if (prior.length === 1) measure.claimUnowned(stableIdFor(prior[0]!)!);
      active = id;
      resolveActive();
      service.refreshCrsFlags();
      return id;
    },
    /** Click the row of a scan. */
    activate(id: string): void {
      if (active === id) return;
      active = id;
      resolveActive();
    },
    /** Remove a scan. The survivor becomes active only when the active one was removed; with none left a stream is the whole scene. */
    remove(id: string): void {
      coordinator.forgetLayer(viewer.getCloud(id));
      viewer.removeCloud(id);
      if (active === id) { active = viewer.clouds()[0] ?? null; resolveActive(); } else streamSceneChanged();
      service.refreshCrsFlags();
      if (!active && viewer.streamingCloud) publishStream();
    },
    /** Set the coordinate system by hand on the Coordinate system card. */
    setCrs(epsg: number, kind: 'projected' | 'geographic' = 'projected'): void { coordinator.handleCrsOverride({ epsg, kind }); },
    /** "Use detected" on the same card. */
    useDetected(): void { coordinator.handleCrsOverride({ epsg: null, kind: 'detected' }); },
    /** Open a large LAS streamed from disk beside the scans, or in place of the one that is open (`heavyReplace.ts`, `activateCommittedStreamingCloud`). The active scan stays. `node` holds the points of it that are loaded. */
    stream(crsInfo: CrsInfo | undefined, renderOrigin: Vec3 = [400_000, 4_600_000, 80], more: { readonly name?: string; readonly file?: File; readonly node?: Float32Array } = {}) {
      const sole = viewer.clouds();
      const { name = 'stream.las' } = more;
      const cloud = {
        id: `stream-${++streams}`, kind: 'tiles', name, sourcePointCount: 9_000_000, residentPointCount: 1000, renderOrigin,
        frame: { renderWorldUp: () => [0, 0, 1] }, localBounds: () => [0, 0, 0, 100, 100, 50], dataBounds: () => [0, 0, 0, 100, 100, 50],
        counts: () => ({ resident: 1, known: 9 }), availableColorModes: () => ['rgb'], crs: () => crsInfo, close: async () => {},
      };
      if (more.file) rememberCloudFile(cloud, more.file);
      setStreamRecord(cloud, { layerId: viewer.clouds().some((i) => viewer.getCloud(i)!.name === name) ? `layer-${name}-2` : `layer-${name}`, sourceFingerprint: 'stream', sourceName: name, sourceOrigin: renderOrigin, sourceToProject: [0, 0, 0], upAxis: 'z' });
      Object.assign(viewer, { _streaming: { cloud, scheduler: { stop: none }, renderer: { dispose: none, residentChunks: () => [{ positions: more.node ?? new Float32Array(0) }] } } });
      Object.assign(viewer, { _streamingPickData: new Map(more.node ? [[{}, { key: '0-0-0-0', depth: 0, decoded: { pointCount: more.node.length / 3, positions: more.node } }]] : []) });
      (viewer as unknown as { _configureForStreaming(c: unknown): void })._configureForStreaming(cloud);
      if (sole.length === 1) measure.claimUnowned(stableIdFor(sole[0]!)!);
      publishStream();
      return cloud;
    },
    /** Close the stream; the scans stay (`closeStreaming` in `main.ts`). */
    closeStream(): void {
      Object.assign(viewer, { _streaming: null });
      streamSceneChanged();
    },
    /** Where return `i` of a scan is drawn. */
    drawn(id: string, i: number): Vec3 {
      const { position } = entries().get(id)!.mesh, p = viewer.getCloud(id)!.positions;
      return [p[i * 3]! + position.x, p[i * 3 + 1]! + position.y, p[i * 3 + 2]! + position.z];
    },
    /** Click the returns `picks` with the tool `kind`, as the pick path hands them over, and finish. */
    draw(kind: MeasurementKind, picks: readonly (readonly [id: string, i: number])[], finish = true): Measurement | undefined {
      measure.setActive(true);
      measure.setKind(kind);
      for (const [id, i] of picks) measure.addPoint(scene.drawn(id, i), viewer.getCloud(id));
      if (finish) measure.finishCurrent();
      return measure.getMeasurements()[measure.getMeasurements().length - 1];
    },
    /** Click return `i` of a scan with the tool that is open. */
    click(id: string, i: number): void { measure.addPoint(scene.drawn(id, i), viewer.getCloud(id)); },
    /** Press the handle `vi` of a measurement, move it over the returns `over` one frame at a time, and release it on the last. */
    drag(id: string, vi: number, over: readonly (readonly [id: string, i: number])[]): void {
      const hand = measure as unknown as { _handlePointerDown(e: unknown): void; _handleDragMove(e: unknown): void; _applyDrag(): void; _endDrag(e: unknown): void; _draw: { element: { getBoundingClientRect?: () => unknown } } };
      hand._draw.element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 1000 });
      let at = over[0]!;
      measure.setPicker(() => ({ point: scene.drawn(at[0], at[1]), layer: viewer.getCloud(at[0]) }));
      const pointer = (x: number): unknown => ({ clientX: x, clientY: 0, pointerId: 1, pointerType: 'mouse', buttons: 1, preventDefault: none, target: { dataset: { mid: id, vi: String(vi) } } });
      hand._handlePointerDown(pointer(0));
      over.forEach((o, i) => { at = o; hand._handleDragMove(pointer(100 + i * 50)); hand._applyDrag(); });
      hand._endDrag(pointer(100 + (over.length - 1) * 50));
    },
    /** Move the pointer onto return `i` of a scan. */
    hover(id: string, i: number): void {
      measure.setPicker(() => ({ point: scene.drawn(id, i), layer: viewer.getCloud(id) }));
      measure.setCursor(measure.pickAt(0, 0)!.point);
    },
    /** The coordinate readout with the probe on return `i` of a scan, or on point `i` of the stream, wired as in `src/main.ts`. */
    readout(id: string | 'stream', i = 0): string {
      const picked = viewer as unknown as { _infoForHit(hit: unknown): PointInfo; _infoForStreamingHit(hit: unknown): PointInfo; _streamingPickData: Map<unknown, { decoded: { positions: Float32Array } }> };
      const place = (p: ArrayLike<number>, k: number): THREE.Vector3 => new THREE.Vector3(p[k], p[k + 1], p[k + 2]);
      let hud: FakeEl | null = null;
      const show = wireCoordinateHud({ mount: (el) => { hud = el as unknown as FakeEl; }, activeCrs: () => crs.current() ?? undefined, upAxis: activeUpAxis });
      if (id === 'stream') {
        const { decoded } = [...picked._streamingPickData.values()][0]!;
        show(picked._infoForStreamingHit({ decoded, index: i, point: place(decoded.positions, i * 3), streamingRefining: false }));
      } else show(picked._infoForHit({ cloud: viewer.getCloud(id), index: i, point: place(scene.drawn(id, i), 0) }));
      return (hud as unknown as FakeEl).textContent.replace(/\s+/g, ' ').trim();
    },
    /** Hide a scan, or show it, as the eye on its row does. */
    hide(id: string): void { entries().get(id)!.mesh.visible = false; },
    show(id: string): void { entries().get(id)!.mesh.visible = true; },
    /**
     * Measure the square from 2 to 18 along x and y with the lasso, looking
     * down, as `src/main.ts` does: what its message says, whether it offers
     * Save, and what Save says and puts in the list.
     */
    lasso(): { said: string; save: (() => { said: string; saved: Measurement | undefined }) | null } {
      const eye = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
      eye.position.set(10, 10, 60);
      eye.lookAt(10, 10, 0);
      eye.updateMatrixWorld(true);
      const parts: Record<string, unknown> = {
        _canvas: { clientWidth: 400, clientHeight: 400 }, _activeCamera: () => eye, _clip: null, _streamingCoverage: () => null,
        _pickAccept: () => null, _currentFilterWindow: () => null, _elevLayerOf: () => null, _primaryElevLayer: () => null,
      };
      for (const [k, value] of Object.entries(parts)) Object.defineProperty(viewer, k, { value, writable: true, configurable: true });
      let said = '';
      const show = (m: string): void => { said = m; };
      const on = lassoFrame(lassoScans()), ctx = on.crs ? spatialContextFrom(on.crs) : crs.context(), lin = ctx.linearUnitToMetres, vert = verticalMetresPerUnit(ctx, 'horizontal') ?? lin;
      const ring = [[154, 154], [246, 154], [246, 246], [154, 246]].map(([x, y]) => ({ x: x!, y: y! }));
      const out = viewer.computeLassoVolume(ring, 0.05, lin, ctx.linearUnitKnown, vert, undefined, undefined, active)!;
      const ps = deriveVolumeRecord(out.result, out.referenceZ, out.volumeMethod), stock = lassoStockpileResult(ps, out.stockpileInputs, lin * lin * vert);
      const from = on.sourceOf(out), pending = { ...lassoPendingSave(out, stock.record ?? ps)!, ...from };
      const refused = volumeClaimRefusal(ctx, on.verdict);
      if (refused) return { said: `Volume can't be claimed in ${on.crsName}: ${refused}`, save: null };
      showLassoResult(show, {
        headline: stock.headline, brief: stock.brief, footprintAreaM2: out.result.footprintArea * lin * lin, selectedCount: out.selectedCount,
        streamed: out.stockpileInputs.options.streamingContributed, budgetCaption: from.clause, crsCaveat: volumeUnitCaveat(ctx), clause: out.selectionBasis.clause, suffix: stock.suffix,
      }, { again: none });
      const save = (): { said: string; saved: Measurement | undefined } => {
        const { layer, refusal } = lassoSaveTarget(lassoScans(), pending);
        if (refusal) return { said: refusal, saved: undefined };
        const id = measure.addLassoVolumeMeasurement({ polygon: pending.polygon, volume: pending.volume, residentOnly: pending.residentOnly, stream: viewer.streamingCloud, layer, up: pending.up });
        return { said: 'Saved to Measurements list.', saved: measure.getMeasurements().find((m) => m.id === id) };
      };
      return { said, save: on.verdict.canSaveMeasurement ? save : null };
    },
    /**
     * Press Run on the Terrain page, as `terrainRunner` of `src/main.ts` is
     * wired: the run the panel then holds, how the contour launcher is told of
     * its frame, and the last status. `during` happens while the run computes.
     */
    async analyse(during: () => void = none): Promise<{ result: AnalyseContoursResult | null; frame: LaunchFrameContext | null; said: string | null }> {
      let frame: LaunchFrameContext | null = null, status: string | null = null;
      const analysePanel = new Proxy({
        isVisible: () => true, setStatus: (m: string) => { status = m; }, update: (r: AnalyseContoursResult) => { terrain = r; }, setContourFrame: (f: LaunchFrameContext) => { frame = f; },
      } as Record<string | symbol, unknown>, { get: (t, k) => t[k] ?? none }) as unknown as AnalysePanel;
      const runner = createTerrainAnalysisRunner({
        getViewer: () => viewer, getAnalysePanel: () => analysePanel, getActiveId: () => active ?? viewer.streamingCloud?.id ?? null,
        runCrsRefusal: () => terrainBlockReason(viewer, scans.activeCloud(), crs), crsService: crs,
      });
      terrain = null;
      const run = runner.run(0.5);
      during();
      await run;
      return { result: terrain, frame, said: status };
    },
    /** What the Analyse panel gives of the held run to the dialogs that read it. `frame` is what `analyse` returned with the run. */
    heldPanel(frame: LaunchFrameContext | null) {
      const result = terrain!, cloud = scans.activeCloud()!, cur = crs.current(), ctx = crs.context();
      const [worldOriginX, worldOriginY, worldOriginZ] = cloud.sourceOrigin;
      const verticalUnitToMetres = verticalMetresPerUnit(ctx, 'horizontal-when-known') ?? null, wkt = cur?.wkt ?? null, linearUnit = cur?.linearUnit as DxfLinearUnit | undefined;
      const facts = {
        result, isGeographic: ctx.isGeographic, worldOriginX, worldOriginY, worldOriginZ, wkt, crsName: cur?.name ?? null, linearUnit: linearUnit ?? null,
        resolvedUnitToMetres: ctx.linearUnitKnown ? ctx.linearUnitToMetres : null, verticalUnitToMetres, sceneUpAxis: 'z' as const, layerId: active!, filename: baseName(cloud.name),
      };
      const env: MapSheetEnv = {
        mapContext: () => ({ linearUnit, sceneUpAxis: 'z', verticalUnitToMetres, wkt }), basename: () => facts.filename, analysedBasis: { coverage: 'full', analysedPointCount: 1000, declaredPointCount: 1000, loadStride: null }, groundIsDerived: true,
        digests: async () => exportDigests(null, cur), refusal: () => null,
      };
      return {
        flowPulseInput: () => facts, mapSheetSource: () => ({ result, env, frame }), currentResultForProvenance: () => terrain, currentAnalysedBasis: () => null,
        resultRef: () => null, subscribeResult: () => none,
      };
    },
    /** What the layer list states of each open scan: its frame, and where it is placed. */
    states(): { name: string; compatibility: string | undefined; mounted: boolean | undefined; offset: readonly number[] | null }[] {
      return viewer.clouds().map((id) => { const e = entries().get(id)!; return { name: e.cloud.name, compatibility: e.compatibility, mounted: e.mounted, offset: viewer.layerProjectOffset(id) }; });
    },
    facts,
    summary: (id: string): MeasurementSummary => measure.getSummaries().find((s) => s.id === id)!,
    value: (id: string): string => scene.summary(id).value,
    /** The result card of a measurement, and the text its Copy writes. */
    card: (id: string) => buildResultModel(scene.summary(id), facts()),
    /** The rows of the Measurements panel, as text. */
    rows: (): string[] => panel().querySelectorAll('.olv-mp-row-stack').map((r) => r.textContent.replace(/\s+/g, ' ')),
    /** Under each row: the context line with its reason, and the note on the unit its heights are read in. */
    notes: (): { context: string; heightUnit: string | null }[] => panel().querySelectorAll('.olv-mp-row-stack').map((r) => ({
      context: r.querySelectorAll('.olv-mp-confidence')[0]!.title,
      heightUnit: r.querySelectorAll('.olv-mp-vunit-note')[0]?.textContent ?? null,
    })),
    /** Every label on the scene, by whether it is a headline. */
    labels: (): { text: string; primary: boolean }[] =>
      (measure as unknown as { _buildModel(): { labels: { text: string; primary: boolean }[] } })._buildModel().labels.map((l) => ({ text: l.text, primary: l.primary })),
    csv: () => run(() => exportMeasurementsFile('csv', exportDeps)),
    geojson: () => run(() => exportMeasurementsFile('geojson', exportDeps)),
    kml: () => run(async () => { const s = siteKmlStatus(kmlDeps); if (s.ready) await exportSiteKml(kmlDeps); else said.push(s.reason); }),
    /** The files the PLY, OBJ, XYZ and CSV buttons of the Export panel write for the active scan. */
    async pointFile(format: exporters.ExportFormat): Promise<{ name: string; text: string }[]> {
      const captured = capturePointExportRequest(format, {
        activeCloud: () => scans.activeCloud(), activeId: () => active, clipOffset: () => (active ? viewer.layerProjectOffset(active) : null),
        crs: () => crs.current(), isGeographic: () => crs.context().isGeographic, baseName,
      });
      if (!captured || !('request' in captured)) throw new Error(JSON.stringify(captured));
      const { request } = captured;
      return (await run(() => writePointExport(request, { loadExporters: async () => exporters, download: (name, bytes) => save(name, new TextDecoder('latin1').decode(bytes)) }))).files;
    },
    /** The file its Convert button writes for the active scan, and the report on it. */
    converted: (opts: ConvertOptions) => convertCloudForDownload(scans.activeCloud()!, { ...opts, resolvedSourceCrs: crs.current() }),
    /** The facts the scan story and the export health are built from. */
    story: () => gatherScanStoryInputs({
      cloud: scans.activeCloud(), streaming: viewer.streamingCloud, facts: () => null, datasetIntelligence: () => null, crs: () => crs.current(), streamDecoderOnly: () => false,
    }),
    /** What the findings list takes, and what it says of the rest. */
    findings: async () => { said.length = 0; const listed = await collectMeasurementFindings(exportDeps); return { listed, said: said.splice(0) }; },
    /** The report on the scene, as the engine is given it. */
    async report(): Promise<ReportSeen> {
      reports.length = 0;
      await generateReportPdf('survey-summary', reportDeps, none);
      return reports[0]!;
    },
  };
  return scene;
}

export type MixedScene = ReturnType<typeof openMixedScene>;

/** The rows of a CSV as objects by column. */
export function csvRows(text: string): Record<string, string>[] {
  const [head, ...lines] = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const names = head!.split(',');
  return lines.map((l) => { const c = l.split(','); return Object.fromEntries(names.map((n, i) => [n, c[i] ?? ''])); });
}
