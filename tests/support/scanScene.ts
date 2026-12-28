/**
 * scanScene.ts: scans open side by side in the app's own viewer, layer service,
 * layer identities, coordinate system service, unit frames and measure and
 * annotation controllers, over real points.
 *
 * There is no page and no GPU: the meshes are plain objects, and a test file
 * installs the page globals with `installFakeDom` from `measurePanelDom`.
 */
import * as THREE from 'three/webgpu';
import { createAppContext, type StoredView } from '../../src/app/appContext';
import { wireCoordinateHud } from '../../src/app/coordinateHudMount';
import { createCrsCoordinator } from '../../src/app/crsCoordinator';
import { makePickFrames } from '../../src/app/exportCrsResolver';
import { createLayerIdentityService } from '../../src/app/layerIdentityService';
import { createLayerService, moveLayerWork } from '../../src/app/LayerService';
import { activeSpatialUpAxis } from '../../src/app/layerUpFrames';
import { bindMeasureUnitFrames } from '../../src/app/measureLayerUnits';
import { pickedScanId, releaseOpenStreamMarks } from '../../src/app/measurementOwnership';
import { createProjectFrameService } from '../../src/app/projectFrame';
import { scanFactsFromStatic } from '../../src/app/sessionScanFacts';
import { openLayerRecord, openStreamScan } from '../../src/app/sessionViewFrame';
import { createViewBookmarks } from '../../src/app/viewBookmarks';
import { CrsService, type CrsOverridePort } from '../../src/geo/CrsService';
import type { CrsOverride } from '../../src/geo/CrsOverrideStore';
import { computeOrigin, recenter } from '../../src/io/coordinateBridge';
import { setStreamRecord, streamRecordOf } from '../../src/io/previewRecord';
import { markSourceDigestSettled, rememberCloudFile } from '../../src/io/sourceFiles';
import { PointCloud } from '../../src/model/PointCloud';
import { AnnotationController } from '../../src/render/annotate/AnnotationController';
import { InspectTool } from '../../src/render/InspectTool';
import { LiveProbe } from '../../src/render/LiveProbe';
import { NavController } from '../../src/render/NavController';
import type { PointInfo } from '../../src/render/pointInfo';
import type { RenderLoopHost } from '../../src/render/renderLoop';
import { MeasureController } from '../../src/render/measure/MeasureController';
import type { MeasurementKind } from '../../src/render/measure/types';
import type { Vec3 } from '../../src/render/navMath';
import { Viewer } from '../../src/render/Viewer';
import type { Inspector } from '../../src/ui/Inspector';
import { FakeEl } from './measurePanelDom';

export const UTM33 = {
  epsg: 32633, name: 'WGS 84 / UTM zone 33N', linearUnit: 'metre', linearUnitToMetres: 1,
  verticalUnitToMetres: 1, verticalDatum: 'EGM2008', isGeographic: false,
};
export const UTM31 = { ...UTM33, epsg: 32631, name: 'WGS 84 / UTM zone 31N' };
const US_FOOT = 1200 / 3937;
export const COLORADO_FT = {
  epsg: 6430, name: 'NAD83(2011) / Colorado North (ftUS)', linearUnit: 'us-survey-foot', linearUnitToMetres: US_FOOT,
  verticalUnitToMetres: US_FOOT, verticalDatum: 'NAVD88', isGeographic: false,
};
export const WGS84 = {
  epsg: 4326, name: 'WGS 84', linearUnit: 'degree', linearUnitToMetres: undefined, verticalUnitToMetres: 1, verticalDatum: 'EGM2008', isGeographic: true,
};

/** A scan of the returns `points`, recentred and labelled as the LAS reader does. `crs` absent: the file declares none. */
export function scanOf(name: string, points: readonly Vec3[], crs?: object): PointCloud {
  const origin = computeOrigin([0, 1, 2].map((k) => Math.min(...points.map((p) => p[k]!))));
  return new PointCloud({
    positions: recenter(Float64Array.from(points.flat()), origin), origin, sourceFormat: 'las', name,
    ...(crs ? { metadata: { crs } as unknown as PointCloud['metadata'] } : {}),
  });
}

/** A grid of `n` by `n` returns, `step` apart from a quarter unit inside `min`, rising by a tenth of the way along X. */
export function gridScan(name: string, min: Vec3, crs?: object, step = 1, n = 21): PointCloud {
  const points: Vec3[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) points.push([min[0] + i * step + 0.25, min[1] + j * step + 0.25, min[2] + i * step * 0.1 + 0.25]);
  return scanOf(name, points, crs);
}

/** The picked coordinate systems of one browser, by dataset key. */
export type StoredSystems = Map<string, CrsOverride>;
const portOf = (kept: StoredSystems): CrsOverridePort => ({
  get: (k) => kept.get(k), set: (k, v) => { kept.set(k, { ...v, updatedAt: 1 }); return true; },
  clear: (k) => { kept.delete(k); return true; }, keys: () => [...kept.keys()],
});

export function scanScene(stored: StoredSystems = new Map()) {
  const none = (): void => {};
  const measure = new MeasureController({ onExit: none } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  const annotate = new AnnotationController();
  const viewer = Object.create(Viewer.prototype) as Viewer;
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  const canvas = Object.assign(new FakeEl('canvas'), { clientWidth: 1000, clientHeight: 1000 }) as unknown as HTMLCanvasElement;
  const controls = { target: new THREE.Vector3(), update: none };
  const inspect = new InspectTool(() => camera, canvas, { onExit: none });
  const probe = new LiveProbe((info) => inspect.frameOf(info).crs);
  /** What the constructor of the viewer sets, with nothing on the GPU. */
  const own: Record<string, unknown> = {
    _measure: measure, _annotate: annotate, _clouds: new Map(), _nextId: 1, _streaming: null, _upAuthority: null, layerUp: null, layerSourceId: null,
    _resetGpuErrorHistory: none, _notifyColorContextChanged: none, refreshProjectSharedElevation: none, projectSharedElevationRange: () => null,
    _meshForCloud: () => ({ mesh: { visible: true, position: new THREE.Vector3(), geometry: { dispose: none } }, material: { dispose: none }, colorAttr: {} }),
    _scene: { add: none, remove: none }, _demand: { changed: none },
    _classHistory: new Map(), _classEpochs: { forget: none }, _selectionSnapshots: new Map(), _streamingHeartbeat: { stop: none },
    _worldUp: new THREE.Vector3(0, 0, 1), _canvas: canvas, _camera: camera, _controls: controls,
    // The app's navigation, so the camera moves with its scan; it takes no input here.
    _nav: Object.assign(Object.create(NavController.prototype) as object, {
      setWorldUp: none, setBaseSpeed: none, setHasCloud: none, setInputEnabled: none, _camera: camera, _controls: controls, _mode: 'orbit', _tween: null, _placed: 0,
    }),
    _edlNear: { value: 0 }, _edlFar: { value: 0 }, _attnRef: { value: 0 },
    // The pick: no class, height or intensity filter and no clip.
    _inspect: inspect, _probe: probe, _toolMode: 'none', _measureListeners: {}, _inspectListeners: {}, _annotateListeners: {}, _orthographic: false,
    _pickNdc: new THREE.Vector2(), _raycaster: new THREE.Raycaster(), _syncActiveCamera: none, _activeCamera: () => camera,
    _classFiltered: false, _classMaskUniform: { array: new Float32Array(256).fill(1) }, _elevFilterWorld: null, _elevGpu: { isActive: () => false },
    _elevLayerOf: () => ({ originAlongAxis: 0, axis: 2 }), _intenFilterEnabled: { value: 0 }, _intenFilterMin: { value: 0 }, _intenFilterMax: { value: 65535 },
    _clip: null, _streamingPickData: new Map(), _streamingMeshes: new Set(),
    _organized: { register: none, forget: none, publishPick: none, layerIdOf: (c: unknown) => viewer.clouds().find((id) => viewer.getCloud(id) === c) },
  };
  for (const [k, value] of Object.entries(own)) Object.defineProperty(viewer, k, { value, writable: true, configurable: true });
  const meshOf = (id: string) => (viewer as unknown as { _clouds: Map<string, { mesh: { position: THREE.Vector3 } }> })._clouds.get(id)!.mesh;

  const crs = new CrsService(portOf(stored));
  const context = createAppContext();
  const identity = createLayerIdentityService();
  const savedViews: StoredView[] = context.viewBookmarks.savedViews;
  const toasts: string[] = [];
  let active: string | null = null;
  let activeChanged: () => void = none;
  const units = bindMeasureUnitFrames(measure, {
    activeId: () => active, clouds: () => viewer.clouds(), cloud: (id) => viewer.getCloud(id), stableIdFor: identity.stableIdFor, crs,
    projectOffset: (id) => viewer.layerProjectOffset(id), streaming: () => viewer.streamingCloud,
  });
  crs.subscribe(() => units.onCrsChange());
  const service = createLayerService({
    getViewer: () => viewer, getInspector: () => new Proxy({}, { get: () => none }) as Inspector,
    context, refreshCompass: none, projectFrame: createProjectFrameService(context), identity,
    scans: { get activeId() { return active; }, onActiveChange: (fn) => { activeChanged = fn; } },
    showToast: (m) => { toasts.push(m); }, isOpening: () => false,
    onLayersMoved: (moved, say) => moveLayerWork(moved, { viewer, identity, views: savedViews, showToast: say }),
    resolveCrs: (name, detected, id) => crs.resolveFor({ name, detected: detected ?? undefined, source: 'las-vlr', identity: id }),
  });
  const coordinator = createCrsCoordinator({
    crsService: crs, getViewer: () => viewer, isViewerReady: () => true, getActiveId: () => active, debug: true,
    onOverrideApplied: () => service.refreshCrsFlags(),
  });
  measure.setSnapLayers(() => (viewer as unknown as { _clouds: Map<string, never> })._clouds, () => !!viewer.streamingCloud);
  // As `openScan` wires them: a pick names its scan once two scans are open.
  const layerOf = (c: unknown): string | null => {
    const open = viewer.clouds();
    const stream = streamRecordOf(c);
    if (stream) return open.length > 0 ? stream.layerId : null;
    return open.length > (streamRecordOf(viewer.streamingCloud) ? 0 : 1) ? identity.stableIdFor(open.find((id) => viewer.getCloud(id) === c) ?? '') : null;
  };
  measure.setLayerResolver(layerOf, (c) => pickedScanId(viewer, identity.stableIdFor, c));
  annotate.setLayerResolver(layerOf);
  viewer.layerSourceId = (c) => identity.stableIdFor(viewer.clouds().find((id) => viewer.getCloud(id) === c) ?? '');
  // And a saved view names the scan it is made on.
  const bookmarks = createViewBookmarks(context);
  const recordOf = (id: string | null | undefined) => (id ? openLayerRecord(viewer, identity, id) : null);
  bookmarks.setScanResolver((layerId) => {
    if (layerId !== undefined) return recordOf(viewer.clouds().find((id) => identity.stableIdFor(id) === layerId));
    if (viewer.streamingCloud) return openStreamScan(viewer.streamingCloud) ?? undefined;
    return active ? recordOf(active) : undefined;
  });

  // As the shell wires the point readouts: they read a point in the frame of its scan, and the corner hears each point the probe finds.
  viewer.setPickFrames(makePickFrames(viewer, crs));
  const corner: { element: FakeEl | null } = { element: null };
  const readCorner = wireCoordinateHud({
    mount: (element) => { corner.element = element as unknown as FakeEl; }, activeCrs: () => crs.current() ?? undefined,
    upAxis: () => activeSpatialUpAxis({ activeCloud: () => (active ? viewer.getCloud(active) : null), streaming: () => !!viewer.streamingCloud, crs }),
  });
  Object.assign(viewer, { _probeListeners: { onHoverInfo: readCorner } });

  const activate = (id: string): void => { active = id; activeChanged(); coordinator.refreshCrsForStaticCloud(viewer.getCloud(id)!); };
  const files = new Map<string, File>();
  const textOf = (e: FakeEl): string => e.textContent.replace(/\s+/g, ' ');
  /** Look straight down on a place in the scene from `above` units over it. */
  const lookAt = ([x, y, z]: Vec3, above = 3): void => {
    camera.up.set(0, 1, 0); camera.position.set(x, y, z + above); camera.lookAt(x, y, z);
    camera.updateMatrixWorld(true); camera.updateProjectionMatrix();
  };

  return {
    viewer, measure, annotate, inspect, probe, crs, service, coordinator, identity, savedViews, toasts,
    /** Save the view from `position` to `target`, on the streamed scan while one is open, else on the active one. Gives its name back. */
    saveView: (position: Vec3, target: Vec3): string => bookmarks.add({ pose: { position: [...position], target: [...target] } }),
    active: () => active, activate,
    /** The record id of an open layer. */
    layer: (id: string): string => identity.stableIdFor(id)!,
    /** Open a scan and make it active. */
    open(cloud: PointCloud): string {
      const prior = viewer.clouds();
      const file = new File([cloud.name], cloud.name);
      rememberCloudFile(cloud, file);
      const id = viewer.addCloud(cloud);
      files.set(id, file);
      active = id;
      activeChanged();
      identity.bindOnLoad(id, { ...scanFactsFromStatic(cloud), origin: cloud.sourceOrigin }, cloud.name, prior);
      identity.ensureStoresWired([measure, annotate], () => active, () => viewer.clouds().length);
      const sole = prior.length === 1 ? identity.stableIdFor(prior[0]!) : null;
      if (sole) { measure.claimUnowned(sole); annotate.claimUnowned(sole); }
      coordinator.refreshCrsForStaticCloud(cloud);
      service.refreshCrsFlags();
      return id;
    },
    /** Remove a scan from the Layers panel. The first one left is made active when it was the active one. */
    remove(id: string): void {
      coordinator.forgetLayer(viewer.getCloud(id));
      viewer.removeCloud(id);
      const [next] = viewer.clouds();
      if (active === id) { if (next) activate(next); else { active = null; activeChanged(); } }
      service.refreshCrsFlags();
      // With no layer left beside it, the streamed scan is the one open scan.
      const stream = viewer.streamingCloud;
      if (!next && stream) { releaseOpenStreamMarks(viewer); coordinator.refreshCrsForStreamingCloud(stream as unknown as Parameters<typeof coordinator.refreshCrsForStreamingCloud>[0]); }
    },
    /** Pick a coordinate system for the active scan in the Inspector. */
    setCrs: (epsg: number): void => { coordinator.handleCrsOverride({ epsg, kind: 'projected' }); },
    /** The checksum of the file of an open scan is computed. A system stored for a file with this checksum applies. */
    checksum: (id: string, digit: string): void => markSourceDigestSettled(files.get(id)!, digit.repeat(64)),
    /** A large scan streamed from disk opens beside the layers and publishes its system as the current one. `resident` are its loaded points, relative to `renderOrigin`. */
    stream(renderOrigin: Vec3, info: object | null, resident: readonly Vec3[] = []) {
      const cloud = {
        id: 'stream-1', kind: 'tiles', name: 'stream.las', sourcePointCount: 9_000_000, residentPointCount: 1000, renderOrigin,
        frame: { renderWorldUp: () => [0, 0, 1] }, localBounds: () => [0, 0, 0, 100, 100, 50], dataBounds: () => [0, 0, 0, 100, 100, 50],
        counts: () => ({ resident: 1, known: 9 }), availableColorModes: () => ['rgb'], crs: () => info, close: async () => {},
      };
      setStreamRecord(cloud, { layerId: 'stream', sourceFingerprint: 'stream', sourceName: 'stream.las', sourceOrigin: renderOrigin, sourceToProject: [0, 0, 0], upAxis: 'z' });
      Object.assign(viewer, { _streaming: { cloud, scheduler: { stop: none }, renderer: { dispose: none } } });
      (viewer as unknown as { _configureForStreaming(c: unknown): void })._configureForStreaming(cloud);
      if (resident.length > 0) {
        const mesh = { visible: true, parent: {} };
        const own = viewer as unknown as { _streamingMeshes: Set<unknown>; _streamingPickData: Map<unknown, unknown> };
        own._streamingMeshes.add(mesh);
        own._streamingPickData.set(mesh, { decoded: { pointCount: resident.length, positions: Float32Array.from(resident.flat()) }, depth: 0, key: '0-0-0-0' });
      }
      coordinator.refreshCrsForStreamingCloud(cloud as unknown as Parameters<typeof coordinator.refreshCrsForStreamingCloud>[0]);
      return cloud;
    },
    /** Return `i` of the scan `id`, where it is drawn in the scene. */
    drawn(id: string, i: number): Vec3 {
      const { x, y, z } = meshOf(id).position;
      const p = viewer.getCloud(id)!.positions;
      return [p[i * 3]! + x, p[i * 3 + 1]! + y, p[i * 3 + 2]! + z];
    },
    /** Click on the returns `at` of the scan `id` with the Measure tool. */
    click(id: string, at: readonly number[]): void {
      for (const i of at) measure.addPoint(this.drawn(id, i), viewer.getCloud(id));
    },
    lookAt,
    /** Where a place in the scene is on the canvas, in its pixels. */
    onCanvas(place: Vec3): { readonly x: number; readonly y: number } {
      camera.updateMatrixWorld(true);
      const p = new THREE.Vector3(...place).project(camera);
      return { x: (p.x + 1) * 500, y: (1 - p.y) * 500 };
    },
    /** Choose a measuring tool. */
    tool(kind: MeasurementKind): void { measure.setActive(true); measure.setKind(kind); },
    /** Click on a place in the scene with the Inspect tool or the Probe on: the ray, the pick, the point record and the card. */
    pressAt(place: Vec3): void {
      lookAt(place);
      (viewer as unknown as { _handleInspectClick(e: unknown, c: unknown): void })._handleInspectClick({ offsetX: 500, offsetY: 500 }, canvas);
    },
    /** Take the Inspect tool and click on a place in the scene. */
    inspectAt(place: Vec3): void {
      viewer.setInspectMode(true);
      this.pressAt(place);
    },
    /** Rest the cursor on a place in the scene with the Probe on, as one drawn frame does. */
    hoverAt(place: Vec3): PointInfo | null {
      lookAt(place);
      viewer.setProbeMode(true);
      const frame = (viewer as unknown as { _buildRenderLoopHost(): RenderLoopHost })._buildRenderLoopHost();
      const info = frame.probePickStatic(0, 0) ?? frame.probePickStreaming(0, 0);
      frame.updateProbe(info, 500, 500);
      return info;
    },
    /** The open Point card as it reads: its title, its headings and its rows. Null while it is closed. */
    card(): { readonly title: string; readonly groups: readonly string[]; readonly rows: Readonly<Record<string, string>> } | null {
      const card = inspect.card as unknown as FakeEl;
      if (card.classList.contains('olv-hidden')) return null;
      return {
        title: card.querySelectorAll('.olv-inspect-card-title').map(textOf).join(''),
        groups: card.querySelectorAll('.olv-inspect-group').map(textOf),
        rows: Object.fromEntries(card.querySelectorAll('.olv-inspect-row').map((r) => [textOf(r.querySelector('.olv-inspect-row-label')!), textOf(r.querySelector('.olv-inspect-row-value')!)])),
      };
    },
    /** The text beside the cursor while the Probe is on. */
    probeText: (): string => textOf(probe.element as unknown as FakeEl),
    /** The text of the corner readout. */
    cornerText: (): string => (corner.element?.classList.contains('olv-hidden') ? '' : textOf(corner.element!)),
  };
}
export type ScanScene = ReturnType<typeof scanScene>;
