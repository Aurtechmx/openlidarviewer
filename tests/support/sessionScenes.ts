/**
 * sessionScenes.ts: the open, save, import and held-work code of the app over
 * the fake OPFS, for tests that follow work from one scene to the next.
 *
 * A test file that opens a large LAS mocks `openLocalHeavyLas` with
 * {@link withFakeStorage}. The index build is the hook: a test places work while
 * the preview is up, then lets the build finish, run out of storage, fail or be
 * cancelled.
 */
import { createHash } from 'node:crypto';
import { beforeAll, beforeEach, afterEach, expect, vi } from 'vitest';
import { ArrayBufferRangeSource } from '../../src/io/range/ArrayBufferRangeSource';
import type { HeavyLasBridgeEnv } from '../../src/app/heavyLasTypes';
import { fakeStreaming, lasBytes, makeDeps, makeEnv } from './heavyLasFakes';
import { openScan, type OpenScanDeps } from '../../src/app/openScan';
import { createLayerIdentityService } from '../../src/app/layerIdentityService';
import { createViewBookmarks } from '../../src/app/viewBookmarks';
import { createViewStateCoordinator, type ViewStateCoordinatorDeps } from '../../src/app/viewStateCoordinator';
import { useBoxAsClip } from '../../src/app/boxToClip';
import { createAppContext, type StoredView } from '../../src/app/appContext';
import { importSession as runImport, restoreHeldSessionWork, type SessionIoDeps } from '../../src/app/sessionIo';
import { restoreHeldWorkOntoStream } from '../../src/app/heldWorkRestore';
import { heldSessionClip, heldSessionColours, heldSessionWork, holdSessionWork, clearPendingSessionRestore, pendingSessionWaits, replaceWaitingSessions } from '../../src/app/pendingSessionRestore';
import { createProjectFrameService, projectFrameInputFrom, sceneOriginFor, sessionImportOrigins } from '../../src/app/projectFrame';
import { clearedLasso, createLayerService, layerLeaves } from '../../src/app/LayerService';
import type { SceneFollowDeps } from '../../src/app/sceneFollow';
import { handOverLayer, moveLayerWork } from '../../src/app/layerWorkMove';
import { CrsService, resolveLayerCrs, type CrsOverridePort } from '../../src/geo/CrsService';
import type { CrsOverride } from '../../src/geo/CrsOverrideStore';
import { createCrsCoordinator } from '../../src/app/crsCoordinator';
import { streamCrsReads } from '../../src/app/exportCrsResolver';
import { cloudFileOf, markSourceDigestSettled, rememberCloudFile } from '../../src/io/sourceFiles';
import type { CrsInfo } from '../../src/io/crs';
import { serializeActiveSession, type SessionSnapshotDeps } from '../../src/app/sessionSnapshot';
import * as sessionModule from '../../src/io/session';
import { loadHeldWorkRestore, loadSessionOwnership, loadSessionSourceGate } from '../../src/lazyChunks';
import { AttachmentStore, type AttachmentRef } from '../../src/model/annotationAttachments';
import type { PointCloud } from '../../src/model/PointCloud';
import type { Annotation } from '../../src/render/annotate/types';
import type { AnnotationController } from '../../src/render/annotate/AnnotationController';
import type { MeasureController } from '../../src/render/measure/MeasureController';
import type { WorkOwnership } from '../../src/model/workOwnership';
import type { Measurement } from '../../src/render/measure/types';
import type { ViewStateBundle } from '../../src/io/viewState';
import type { ClipBox } from '../../src/render/clip/clipBox';
import type { ColorMode } from '../../src/render/colorModes';
import type { LassoArmingDeps } from '../../src/ui/LassoVolumeTool';
import type { LoadResult } from '../../src/io/loadFile';
import type { SourceFormat } from '../../src/io/sniffFormat';
import { ownershipViewOf, releaseOpenStreamMarks } from '../../src/app/measurementOwnership';

/** The storage the next open runs in. */
export const heavy: { env: unknown } = { env: null };

/** `openLocalHeavyLas` over the storage in {@link heavy}. */
export function withFakeStorage(actual: typeof import('../../src/app/openLocalHeavyLas')): typeof import('../../src/app/openLocalHeavyLas') {
  return {
    ...actual,
    openLocalHeavyLas: ((file, signal, deps, env) =>
      actual.openLocalHeavyLas(file, signal, deps, { ...env, ...(heavy.env as HeavyLasBridgeEnv) })) as typeof actual.openLocalHeavyLas,
  };
}

/** The page globals an open reads, and an empty held-work store before and after each test. */
export function useSessionScenes(): void {
  // Loaded first, so the wait after an open covers the restore and not its imports.
  beforeAll(() => Promise.all([loadHeldWorkRestore(), loadSessionOwnership(), loadSessionSourceGate()]));
  beforeAll(() => {
    const body = { classList: { add: () => {}, remove: () => {} } };
    (globalThis as unknown as { document: unknown }).document = { body };
    (globalThis as unknown as { window: unknown }).window = { requestIdleCallback: () => 1 };
  });
  beforeEach(reset);
  afterEach(reset);
}

export type V3 = [number, number, number];
export const N = 60_000;
export const BYTES = lasBytes(N);
export const NAME = 'big.las';
/** Another file of the same size and origin. */
export const SECOND = BYTES.slice();
new Uint8Array(SECOND)[SECOND.byteLength - 1]! ^= 1;
/** Where the work is placed, in survey coordinates. */
export const P1: V3 = [400012.125, 5200034.5, 57.25];
export const P2: V3 = [400090.0625, 5200101.75, 58.5];

export const reset = (): void => { replaceWaitingSessions(); clearPendingSessionRestore(); holdSessionWork(null); };

export const quota = (): Error => Object.assign(new Error('No space'), { name: 'QuotaExceededError' });
export const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
export const add = (a: readonly number[], b: readonly number[]): V3 => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];

/** Stores that behave as the real ones for the calls an open makes. */
export function stores() {
  let measurements: Measurement[] = [];
  let annotations: Annotation[] = [];
  const claim = (list: Array<Measurement | Annotation>, layerId: string, picks: boolean): void => {
    for (const x of list) {
      if (!x.owner) x.owner = { layerId, frame: 'project' };
      if (picks && !(x as Measurement).pickLayers && x.owner.layerId === layerId) (x as Measurement).pickLayers = [layerId];
    }
  };
  const attachments = new AttachmentStore();
  let noteLayerOf: ((c: unknown) => string | null) | null = null;
  let ownerOf: (() => WorkOwnership | undefined) | null = null;
  const annotate = {
    attachments,
    heldAttachments: null as (() => readonly AttachmentRef[]) | null,
    getAnnotations: () => annotations,
    loadAnnotations: (list: Annotation[]) => { annotations = [...list]; }, loadKeepingCard: (list: Annotation[]) => { annotations = [...list]; },
    reset: () => { attachments.retainOnly(annotate.heldAttachments?.() ?? []); annotations = []; },
    resetHistory: () => {},
    remove: (id: string) => { annotations = annotations.filter((a) => a.id !== id); },
    claimUnowned: (id: string) => claim(annotations, id, false),
    setLayerResolver: (f: typeof noteLayerOf) => { noteLayerOf = f; }, setLayerPresence: () => {}, setOwnerProvider: (f: typeof ownerOf) => { ownerOf = f; },
    settleCard: () => false, forgetHistoryOf: () => {}, heldWork: (): Annotation[] => [],
    moveAnnotations: (move: (a: Annotation) => Annotation) => { annotations = annotations.map(move); },
    layerOf: (c: unknown) => noteLayerOf?.(c) ?? null,
  };
  let layerOf: ((c: unknown) => string | null) | null = null;
  const measure = {
    unitSystem: 'metric' as const,
    unitFrameOf: () => null,
    getMeasurements: () => measurements,
    loadMeasurements: (list: Measurement[]) => { measurements = list; }, loadKeepingDraft: (list: Measurement[]) => { measurements = list; },
    putVertexBack: () => {}, layersMoved: (list: Measurement[] | null) => { if (list) measurements = list; },
    reset: () => { measurements = []; },
    removeMeasurement: (id: string) => { measurements = measurements.filter((m) => m.id !== id); return null; },
    claimUnowned: (id: string) => claim(measurements, id, true),
    setLayerResolver: (f: typeof layerOf) => { layerOf = f; }, setOwnerProvider: (f: typeof ownerOf) => { ownerOf = f; },
    // No shape is drawn in this stand-in, and it keeps no undo steps.
    drafting: false, draftLayers: [] as string[], finishCurrent: () => {}, claimDraft: () => {}, forgetShapes: () => false, heldWork: (): Measurement[] => [],
    layerOf: (c: unknown) => layerOf?.(c) ?? null,
  };
  return { measure, annotate, ownerOf: () => ownerOf?.() };
}

/**
 * What the file of a layer declares: one compound CRS (`shared`), the same CRS
 * with no vertical part (`flat`), another CRS (`other`), or nothing (`none`).
 * Layers of the first kind share one frame in all three axes, `flat` layers in
 * X and Y, and the rest are each drawn from their own origin.
 */
export type LayerCrs = 'shared' | 'flat' | 'other' | 'none';
const UTM = { source: 'wkt', linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false } as const;
const CRS_OF: Record<LayerCrs, CrsInfo | null> = {
  shared: { ...UTM, name: 'WGS 84 / UTM zone 33N + EGM2008', epsg: 32633, verticalEpsg: 3855, verticalUnitToMetres: 1 } as CrsInfo,
  flat: { ...UTM, name: 'WGS 84 / UTM zone 33N', epsg: 32633 } as CrsInfo,
  other: { ...UTM, name: 'WGS 84 / UTM zone 34N', epsg: 32634 } as CrsInfo,
  none: null,
};

/** `bytes`: the content of the file, when it is not the one its name and origin give. `format`: LAS when absent. */
export interface StaticLayer { id: string; name: string; origin: V3; crs?: LayerCrs; bytes?: ArrayBuffer; format?: SourceFormat }

/** The content of the file of a layer: one file for one name and origin, another for any other. */
export function fileBytes(s: Pick<StaticLayer, 'name' | 'origin'>): ArrayBuffer {
  const bytes = lasBytes(10).slice();
  const view = new Uint8Array(bytes);
  const hash = createHash('sha256').update(`${s.name}|${s.origin.join()}`).digest();
  view.set(hash.subarray(0, 16), view.length - 16);
  return bytes;
}

/** A store of picked coordinate systems, kept in memory. Two apps given one store share it, as two pages of one browser do. */
export function pickStore(): CrsOverridePort {
  const kept = new Map<string, CrsOverride>();
  return {
    get: (k) => kept.get(k),
    set: (k, v) => { kept.set(k, { ...v, updatedAt: 1 }); return true; },
    clear: (k) => { kept.delete(k); return true; },
    keys: () => [...kept.keys()],
  };
}

export interface AppOptions {
  /** The replacement sample's own origin; the preview's when absent. */
  sampleOrigin?: V3;
  /** Static layers open first: viewer id and origin. */
  statics?: StaticLayer[];
  /** What the file of the sample declares; `shared` when absent. */
  sampleCrs?: LayerCrs;
  /** Where picked coordinate systems are stored; a store of its own when absent. */
  picks?: CrsOverridePort;
  /** Why the sample load fails, when it does. */
  loadError?: Error;
  /** Runs while the sample loads. */
  duringSample?: () => void;
  /** The real controllers, where the test drives them. */
  annotate?: AnnotationController;
  measure?: MeasureController;
  /** Drops the lasso result that waits for Save. */
  clearLasso?: LassoArmingDeps['clearPending'];
  /** The Clip panel, where the test drives it. */
  clipPanel?: SceneFollowDeps['clipPanel'] & ViewStateCoordinatorDeps['clipPanel'];
}

/** The app with the static layers of `opts` opened as files, the first one active. */
export async function app(opts: AppOptions = {}) {
  const a = makeApp(opts);
  for (const s of opts.statics ?? []) await a.openStatic(s);
  if (opts.statics?.length) a.deps.scans.setActive(opts.statics[0]!.id);
  a.toasts.length = 0;
  return a;
}

export function makeApp(opts: AppOptions) {
  const base = makeDeps();
  const fakes = stores();
  const work = { ...fakes, ...(opts.annotate ? { annotate: opts.annotate as unknown as typeof fakes.annotate } : {}), ...(opts.measure ? { measure: opts.measure as unknown as typeof fakes.measure } : {}) };
  const clouds = new Map<string, PointCloud>();
  let stream: { renderOrigin: V3; close?(): Promise<void> } | null = null;
  // `dense`: read at a higher density, so the extent of the points is larger.
  const cloudOf = (name: string, origin: V3, crs: LayerCrs = 'shared', dense = false, format: SourceFormat = 'las'): PointCloud => ({
    name, pointCount: dense ? 9000 : 1000, declaredPointCount: N, sourceFormat: format, sourceOrigin: origin, origin, rebaseQuantum: () => ({ horizontal: 0, vertical: 0 }),
    metadata: { crs: CRS_OF[crs] }, bounds: () => ({ min: [0.5, 0.5, 0], max: dense ? [290.25, 440.5, 4.875] : [290, 440, 4.8] }), attributes: {},
  } as unknown as PointCloud);
  let clip: ClipBox | null = null;
  /** The clip box goes with the scene, as `retireSceneState` in main.ts does it. */
  const retireClip = (): void => { clip = null; opts.clipPanel?.setVisible(false); };
  /** The colour mode of each layer and of the stream, the hidden classes and the filter windows on screen. */
  const shown = { modes: new Map<string, ColorMode>(), stream: 'rgb' as ColorMode, hidden: [] as number[], elevation: null as [number, number] | null, intensity: null as [number, number] | null };
  /** Where the layer service placed each layer in the project frame. */
  const placements = new Map<string, V3>();
  const detach = (): void => { const s = stream; stream = null; void s?.close?.(); };
  const viewer = {
    ...base.viewer, measure: work.measure, annotate: work.annotate,
    get hasStreamingCloud() { return stream !== null; },
    get streamingCloud() { return stream; },
    attachStreamingCloud: (s: unknown) => { detach(); stream = s as typeof stream; return Promise.resolve(); },
    detachStreamingCloud: detach,
    clouds: () => [...clouds.keys()],
    getCloud: (id: string) => clouds.get(id),
    /** The camera on screen, in scene coordinates. */
    pose: { target: [0, 0, 0] as V3, position: [0, 0, 0] as V3 },
    getClip: () => clip, setClip: (c: ClipBox | null) => { clip = c; },
    cameraGoal: () => viewer.pose,
    /** Counts the moves that put the camera on another place, as the viewer does; a move by hand is none. */
    cameraPlaced: 0,
    frameAll: () => { viewer.cameraPlaced++; },
    moveCameraBy: (d: readonly number[]) => { viewer.pose = { target: add(viewer.pose.target, d), position: add(viewer.pose.position, d) }; },
    getCameraPose: () => ({ ...viewer.pose }), getCameraState: () => ({ ...viewer.pose, mode: 'orbit' as const }),
    applyCameraPose: (p: { target: readonly number[]; position: readonly number[] }) => { viewer.cameraPlaced++; viewer.pose = { target: [...p.target] as V3, position: [...p.position] as V3 }; },
    applyCameraState: (p: { target: readonly number[]; position: readonly number[] }) => { viewer.applyCameraPose(p); },
    /** The orbit pivot goes to the note, or its saved camera is restored, as the viewer does. */
    jumpToAnnotation: (id: string) => {
      const n = work.annotate.getAnnotations().find((x) => x.id === id);
      if (n?.cameraState) { viewer.applyCameraState(n.cameraState); return; }
      if (n) { viewer.cameraPlaced++; const p: V3 = [n.localPosition.x, n.localPosition.y, n.localPosition.z]; viewer.pose = { target: p, position: add(p, sub(viewer.pose.position, viewer.pose.target)) }; }
    },
    frameClip: () => { if (clip) { viewer.cameraPlaced++; viewer.pose = { target: [...clip.box.min] as V3, position: add(clip.box.min, [5.5, 5, 5]) }; } },
    pointSize: 2, edlEnabled: true, edlStrength: 1, pointSizeMode: 'adaptive', antialiasing: true, twoFingerTwistEnabled: false, splatMode: 'off',
    activeColorMode: (): ColorMode => (stream ? shown.stream : viewer.colorModeOf([...clouds.keys()][0] ?? '') ?? 'rgb'),
    colorModeOf: (id: string): ColorMode | undefined => (clouds.has(id) ? shown.modes.get(id) ?? 'rgb' : undefined),
    setStreamingColorMode: (m: ColorMode) => { shown.stream = m; },
    setPointSize: () => {}, setPointSizeMode: () => {}, setEdlEnabled: () => {}, setEdlStrength: () => {}, setAntialiasing: () => {},
    setElevationFilter: () => {}, setIntensityFilter: () => {},
    addCloud: (c: PointCloud) => { rememberCloudFile(c, new File([], c.name)); const id = opening?.id ?? `cloud_${added++}`; clouds.set(id, c); return id; },
    layerProjectOffset: (id: string) => placements.get(id) ?? null,
    setLayerPlacement: (id: string, p: { sourceToProject: V3 } | null) => { if (p) placements.set(id, [...p.sourceToProject]); else placements.delete(id); },
    setCloudMounted: () => {}, setCloudCompatibility: () => {}, isCloudLocked: () => false, setCloudVisible: () => {}, setInspectCoordinateContext: () => {},
    refreshProjectSharedElevation: () => {}, projectSharedElevationRange: () => null, projectSharedElevation: false,
    setCoverageGrid: () => {}, setColorMode: (id: string, m: ColorMode) => { shown.modes.set(id, m); }, elevationExtent: () => null, intensityExtent: () => null, reconfigureForClouds: () => {},
  };
  const identity = createLayerIdentityService();
  let activeId: string | null = null;
  const onActive: Array<() => void> = [];
  const scans = { get activeId() { return activeId; }, onActiveChange: (fn: () => void) => onActive.push(fn) };
  const select = (id: string | null): void => { activeId = id; for (const fn of onActive) fn(); };
  /** An open is in progress. */
  let loading = false;
  let opening: (StaticLayer & { dense?: boolean }) | null = null;
  let added = 0;
  const openStatic = async (s: StaticLayer & { dense?: boolean }): Promise<void> => {
    opening = s;
    heavy.env = {};
    await openScan(new File([s.bytes ?? fileBytes(s)], s.name), deps);
    opening = null;
  };
  const context = createAppContext();
  const projectFrame = createProjectFrameService(context);
  const quiet = new Proxy({}, { get: () => () => {} });
  const crsService = new CrsService(opts.picks ?? pickStore());
  const streamCrs = streamCrsReads(crsService, () => (activeId ? stream : null) as never);
  const layerService = createLayerService({
    getViewer: () => viewer as never, getInspector: () => quiet as never, context, refreshCompass: () => {}, projectFrame, identity,
    onLayersMoved: (moved, say) => moveLayerWork(moved, { viewer: viewer as never, identity, views: views(), showToast: say }), scans,
    isOpening: () => loading || pendingSessionWaits(), showToast: (m) => { toasts.push(m); }, clipPanel: opts.clipPanel,
    resolveCrs: (name, detected, identity) => crsService.resolveFor({ name, detected: detected ?? undefined, source: 'las-vlr', identity }),
  });
  const crsCoordinator = createCrsCoordinator({
    crsService, getViewer: () => viewer as never, isViewerReady: () => true, getActiveId: () => activeId, debug: false,
    onOverrideApplied: () => layerService.refreshCrsFlags(),
  });
  /** Make a layer the active one, as a click in the Layers panel does. */
  const activate = (id: string): void => { select(id); crsCoordinator.refreshCrsForStaticCloud(clouds.get(id)!); };
  const bookmarks = createViewBookmarks(context);
  const views = (): readonly StoredView[] => context.viewBookmarks.savedViews;
  const toasts: string[] = [];
  const errors: string[] = [];
  let cancel: (() => void) | null = null;
  const listed = { views: [] as string[] };
  const viewStates = createViewStateCoordinator({
    getViewer: () => viewer as never, inspector: quiet as never, bookmarks, hasScan: () => clouds.size > 0 || stream !== null, getActiveScanId: () => activeId,
    classLegend: { getVisibility: () => ({ hiddenCodes: () => shown.hidden }), applyFilter: (codes) => { shown.hidden = [...codes]; } }, clipPanel: opts.clipPanel ?? { setVisible: () => {}, setState: () => {}, clear: () => {} },
    layers: { identity, liveLayers: () => io.liveLayers?.() ?? [], showToast: (m) => { toasts.push(m); } },
    getPointFilters: () => shown, onElevationFilterRestored: (w) => { shown.elevation = w; }, onIntensityFilterRestored: (w) => { shown.intensity = w; },
    followScene: (on) => layerService.followScene(on), sceneScans: () => layerService.sceneScans(), sunShading: { settings: () => null, restore: () => {} },
  } satisfies ViewStateCoordinatorDeps);
  /** Use a Box measurement as the clip, as its row in the Measurements list does. */
  const useBox = (id: string): boolean => useBoxAsClip({
    measurements: () => work.measure.getMeasurements(), activeLayerId: () => (activeId ? identity.stableIdFor(activeId) : null),
    layerCount: () => clouds.size, adoptClip: (c) => viewer.setClip(c), openClipPage: () => {}, frameClip: () => viewer.frameClip(),
    placeOn: (set, ids) => layerService.placeScene(set, ids), toast: () => {},
  }, id);
  const s = fakeStreaming(viewer as never);
  const frame = () => projectFrame.frame;
  const placement = layerService.placementOf;
  const sceneOrigin = (): V3 => {
    const c = activeId ? clouds.get(activeId) : undefined;
    return c ? sceneOriginFor(frame()?.projectOrigin, c.sourceOrigin, placement(activeId!)) : stream?.renderOrigin ?? [0, 0, 0];
  };
  const confirm = vi.fn(() => Promise.resolve(true));
  /** The live camera and clip box a save records, and those the last import applied. */
  const live: { state: ViewStateBundle; applied: ViewStateBundle | null } = { state: {}, applied: null };
  const io = {
    viewerReady: Promise.resolve(), getViewer: () => viewer, loadSession: () => Promise.resolve(sessionModule), appVersion: 'test',
    getActiveScanId: () => activeId, getActiveLayerId: () => (activeId ? identity.stableIdFor(activeId) : null),
    getActiveCloud: () => (activeId ? clouds.get(activeId) ?? null : null),
    ...sessionImportOrigins({
      frame, activeId: () => activeId, viewerIds: () => [...clouds.keys()], stableIdFor: identity.stableIdFor,
      cloud: (v) => clouds.get(v), placement, fallback: sceneOrigin, record: identity.recordFor, crs: crsService,
    }),
    sourceIdentity: { digest: () => Promise.resolve({ sha256: null, note: 'not available' }), hashForSave: () => Promise.resolve(null), confirm },
    bookmarks, currentViews: views, setInspectorViews: (n: string[]) => { listed.views = n; },
    restoreLayerGroups: () => {}, refreshMeasurePanel: () => {}, refreshAnnotationPanel: () => {}, 
    applyViewState: (s: ViewStateBundle, layerId?: string | null, clipLayerId?: string | null) => {
      live.applied = s;
      viewStates.apply(s, layerId, clipLayerId);
    },
    restoreLayerColors: viewStates.restoreLayerColors,
    refreshLayerFrames: () => layerService.refreshCrsFlags(), retireSceneState: retireClip, keepClip: () => layerService.keepClip(), setCrsOverride: (args: Parameters<CrsService['setOverride']>[0]) => crsService.setOverride(args), currentCrs: () => crsService.current(), streamCrs: () => streamCrs.current(), showToast: (m: string) => { toasts.push(m); }, setDropError: (m: string) => { errors.push(m); },
  } as unknown as SessionIoDeps;
  Object.assign(s.streaming, {
    crsCoordinator, bookmarks, showToast: (m: string) => { toasts.push(m); }, refreshViewsUI: () => { listed.views = bookmarks.names(); },
    restoreHeldWork: () => restoreHeldWorkOntoStream(io), followScene: () => layerService.followScene(), releaseClip: () => layerService.releaseClip(), keepClip: () => layerService.keepClip(),
  });
  let sampled = 0;
  const deps = {
    ...base.deps,
    getViewer: () => viewer, viewerReady: Promise.resolve(), getStreamingDeps: () => s.streaming,
    importSession: (f: File, o = {}) => runImport(f, o, io),
    restoreHeldWork: (v: string) => restoreHeldSessionWork(io, identity.stableIdFor(v)),
    isLoading: () => false, setLoading: (on: boolean) => { loading = on; }, showToast: (m: string) => { toasts.push(m); },
    dropZone: {
      setOpening: () => {}, setProgress: () => {}, setPreload: () => {},
      setCancelHandler: (f: (() => void) | null) => { cancel = f ?? cancel; }, setError: (m: string) => { errors.push(m); },
    },
    loadLocalSource: (s: { name?: string }): Promise<LoadResult> => {
      if (opening) return Promise.resolve({ cloud: cloudOf(opening.name, opening.origin, opening.crs, opening.dense, opening.format), originalPointCount: 1000, downsampled: false });
      sampled++;
      opts.duringSample?.();
      if (opts.loadError) return Promise.reject(opts.loadError);
      return Promise.resolve({ cloud: cloudOf(s.name ?? NAME, opts.sampleOrigin ?? previewOrigin, opts.sampleCrs), originalPointCount: N, downsampled: true });
    },
    closeStreaming: () => { detach(); layerService.followScene(); crsCoordinator.streamSceneChanged(); },
    // An open makes its layer active before the layer has a record, and reads its coordinate system later.
    scans: { setActive: (id: string) => { if (identity.recordFor(id)) activate(id); else select(id); }, get activeId() { return activeId; } },
    layerIdentity: identity,
    inspector: new Proxy({ setViews: (n: string[]) => { listed.views = n; } }, { get: (t, k) => (t as Record<PropertyKey, unknown>)[k] ?? (() => {}) }),
    exportPanel: { setImageExportEnabled: () => {}, setImageExportAvailability: () => {} },
    inspectorCards: { refreshProvenance: () => {}, refreshDatasetIntelligenceFromStaticCloud: () => {} },
    crsCoordinator,
    navBar: { element: { classList: { add: () => {}, remove: () => {} } }, setMode: () => {}, flashHelp: () => {}, flashFirstUseHint: () => {} },
    stage: { hideEmptyState: () => {}, showEmptyState: () => {} },
    bookmarks, layerService,
    setLayerVisible: () => {}, rememberSourceFile: () => {}, rememberReduced: () => {}, refreshAnnotationPanel: () => {}, setCurrentColorMode: () => {},
    loadApplyDisplayProfile: () => Promise.resolve({ applyDisplayProfile: () => {} }), runModules: () => Promise.resolve([]), currentClassScope: () => ({}),
    prewarmExportStudio: () => {}, getPendingShareState: () => null, bareMode: true, revealAnalysePanel: () => {}, refreshClassLegend: () => {},
    benchmark: false, getDebugOverlay: () => null,
  } as unknown as OpenScanDeps;

  let previewOrigin: V3 = [0, 0, 0];
  /** Open the file; `during` runs while the preview is up, then the build goes on or throws what it returns. `more` is set on the storage the open runs in. */
  const open = async (during: (o: V3) => Error | void | Promise<Error | void>, bytes = BYTES, fname = NAME, more: Partial<HeavyLasBridgeEnv> = {}): Promise<void> => {
    const env = { ...makeEnv(new ArrayBufferRangeSource(bytes)), ...more };
    const build = env.runIndex;
    env.runIndex = async (req) => {
      previewOrigin = [...stream!.renderOrigin];
      const err = await during(previewOrigin);
      if (err) throw err;
      req.signal?.throwIfAborted();
      return build(req);
    };
    heavy.env = env;
    await openScan(new File([bytes], fname), deps);
    // Restores that the open does not wait for.
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
  };
  /** What a save reads. `onScreen` saves the camera and the clip box on screen, else those of {@link live}. */
  const saveDeps = (onScreen = false): SessionSnapshotDeps => ({
    getViewer: () => viewer as never, activeCloud: () => (activeId ? clouds.get(activeId)! : null), analysedResult: () => null, verticalUnitToMetres: () => null,
    captureViewState: () => { if (!onScreen) return live.state; const { camera, clip: box } = viewStates.capture(); return { camera, clip: box }; }, ...(onScreen ? { sceneScans: () => layerService.sceneScans() } : {}), savedViews: views, origin: sceneOrigin, crs: () => crsService.current(), streamCrs: () => streamCrs.current(), layerCrs: (c) => resolveLayerCrs(crsService, c), layerGroups: () => [],
    ownershipView: () => ownershipViewOf(viewer, identity.stableIdFor, activeId), heldWork: heldSessionWork, heldColours: heldSessionColours, heldClip: heldSessionClip, appVersion: 'test',
    onWithheld: (m) => { toasts.push(`withheld: ${m}`); },
    projectFrame: (force) => projectFrameInputFrom({ frame: frame(), layerIds: [...clouds.keys()], cloud: (id) => clouds.get(id), record: identity.recordFor, placement }, force),
  });
  /** Save the session. */
  const save = (onScreen = false): ReturnType<typeof sessionModule.parseSession> => sessionModule.parseSession(serializeActiveSession(sessionModule, saveDeps(onScreen)));
  /** The steps of `removeCloud` in main.ts that apply here, in the same order. */
  const removeStatic = (id: string): void => {
    const left = layerLeaves(viewer as never, id, { identity, lastDrawn: layerService.lastDrawn, bookmarks, refreshViewsUI: () => { listed.views = bookmarks.names(); }, clearLasso: opts.clearLasso });
    crsCoordinator.forgetLayer(clouds.get(id));
    clouds.delete(id);
    placements.delete(id);
    const [next] = clouds.keys();
    if (activeId === id && next) activate(next); else { if (activeId === id) select(null); crsCoordinator.streamSceneChanged(); }
    layerService.refreshCrsFlags(left);
    if (clouds.size === 0) { releaseOpenStreamMarks(viewer as never); if (stream) crsCoordinator.refreshCrsForStreamingCloud(stream as never); }
  };
  /**
   * Read the layer again at a higher density, as the Export panel does. `during` runs while both copies are open.
   * The origin of the copy is `by` away, as that of an XYZ or PLY read at another density can be.
   */
  const reload = async (id: string, during?: (copy: string) => void, by: V3 = [0, 0, 0]): Promise<string> => {
    const c = clouds.get(id)!;
    const crs = (Object.keys(CRS_OF) as LayerCrs[]).find((k) => CRS_OF[k] === (c.metadata?.crs ?? null))!;
    const copy = `${id}+`;
    const from = [...c.sourceOrigin] as V3;
    await openStatic({ id: copy, name: c.name, origin: add(from, by), crs, dense: true, bytes: fileBytes({ name: c.name, origin: from }) });
    during?.(copy);
    if (!handOverLayer({ viewer: viewer as never, identity, views: views(), showToast: (m) => { toasts.push(m); } }, id, copy)) throw new Error('the reload was refused');
    removeStatic(id);
    return copy;
  };
  return {
    /** Pick a coordinate system for the active scan in the Inspector. */
    pickCrs: (epsg: number | null, kind: 'projected' | 'detected' = 'projected') => crsCoordinator.handleCrsOverride({ epsg, kind }),
    /** The checksum of the file of an open scan is computed: a pick stored for the file applies. */
    checksum: async (scan: string | object): Promise<void> => {
      const file = cloudFileOf(typeof scan === 'string' ? clouds.get(scan)! : scan);
      if (file) markSourceDigestSettled(file, createHash('sha256').update(new Uint8Array(await file.arrayBuffer())).digest('hex'));
    },
    /** Save, restore: the saved views as their panel does. */
    /** Go to a note from the annotation list. */
    goToNote: (id: string) => layerService.jumpToNote(id), layerService,
    shown, capture: () => viewStates.capture(),
    saveView: () => viewStates.saveCurrentView(), restoreView: (i: number) => viewStates.applyView(i), useBox, refreshFrames: () => layerService.refreshCrsFlags(),
    crsService, crsCoordinator, streamCrs, removeStatic, reload, open, openStatic, save, saveDeps, live, viewer, work, clouds, bookmarks, views, toasts, errors, listed, identity, confirm, io, deps, streaming: s.streaming,
    cancel: () => cancel?.(), active: () => activeId, sampled: () => sampled, sceneOrigin,
    /** What Close scan does once its question is answered. main.ts passes `keepHeld` true. */
    closeScan: (keepHeld = false) => {
      detach(); clouds.clear(); placements.clear(); layerService.refreshCrsFlags();
      if (opts.clearLasso?.()) toasts.push(clearedLasso());
      retireClip(); select(null); work.measure.reset(); work.annotate.reset(); bookmarks.clear(); clearPendingSessionRestore(keepHeld);
    },
  };
}
export type App = Awaited<ReturnType<typeof app>>;

export const PHOTO = new Blob(['photo']);
export const REF: AttachmentRef = { id: 'att-1', name: 'photo.png', mediaType: 'image/png', bytes: PHOTO.size, sha256: 'a'.repeat(64) };

/** What a measurement picked on `cloud` records, as the measure controller records it. */
export function pickMarks(a: App, cloud: unknown): Pick<Measurement, 'owner' | 'pickLayers'> {
  const id = a.work.measure.layerOf(cloud);
  const owner = a.work.ownerOf();
  return { ...(id ? { pickLayers: [id] } : {}), ...(owner ? { owner } : {}) };
}

/** Who owns a note picked on the stream, as the annotation controller records it. */
export function noteMarks(a: App): Pick<Annotation, 'owner'> {
  const id = a.work.annotate.layerOf(a.viewer.streamingCloud);
  const owner = id ? { layerId: id, frame: 'source-local' as const } : a.work.ownerOf();
  return owner ? { owner } : {};
}

/** One measurement, one note linked to it with an attached file, and one saved view, placed on the preview. */
export function place(a: App, o: V3, id = ''): void {
  a.work.measure.getMeasurements().push({ id: `m${id}`, kind: 'distance', name: 'Distance 1', closed: false, points: [sub(P1, o), sub(P2, o)], ...pickMarks(a, a.viewer.streamingCloud) } as Measurement);
  a.work.annotate.attachments.put(REF, PHOTO);
  const l = sub(P1, o);
  a.work.annotate.getAnnotations().push({
    id: `a${id}`, title: 'Crack', note: '', type: 'note', createdAt: 1, updatedAt: 1, linkedMeasurementId: `m${id}`, attachments: [REF], layerId: NAME,
    localPosition: { x: l[0], y: l[1], z: l[2] }, worldPosition: { x: P1[0], y: P1[1], z: P1[2] }, ...noteMarks(a),
  } as unknown as Annotation);
  a.bookmarks.add({ pose: { position: sub(P2, o), target: l } as StoredView['pose'] });
}

/** The work is in the scene, at its survey coordinates in the scene frame `o`. */
export function expectPlaced(a: App, o: V3, id = '', files = true): void {
  const m = a.work.measure.getMeasurements().find((x) => x.id === `m${id}`)!;
  const n = a.work.annotate.getAnnotations().find((x) => x.id === `a${id}`)!;
  expect(m.points.map((p) => add(p, o))).toEqual([P1, P2]);
  expect(add([n.localPosition.x, n.localPosition.y, n.localPosition.z], o)).toEqual(P1);
  expect(n.worldPosition).toEqual({ x: P1[0], y: P1[1], z: P1[2] });
  expect(n.linkedMeasurementId).toBe(m.id);
  expect(n.attachments).toEqual([REF]);
  // A session file names the attached files and does not hold them.
  if (files) expect(a.work.annotate.attachments.get(REF)).toBeDefined();
}
/** The survey positions of the target and the camera of each listed view, drawn from `o`. */
export const viewsAt = (a: App, o: readonly number[]): V3[][] => a.views().map((v) => [add(v.pose.target, o), add(v.pose.position, o)]);
export const OTHER: StaticLayer = { id: 's1', name: 'other.las', origin: [399000, 5199000, 10] };
export const settled = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
export type Doc = ReturnType<App['save']>;
export const sessionFile = (doc: Doc): File => new File([JSON.stringify(doc)], 's.olvsession');

/** The survey coordinates a saved item reads back to, through the record its owner names. */
export function savedAt(doc: Doc, id: string): V3[] {
  const m = doc.measurements.find((x) => x.id === id);
  const n = doc.annotations.find((x) => x.id === id);
  const owner = (m ?? n)!.owner;
  const layer = doc.projectFrame?.layers.find((l) => l.layerId === owner?.layerId);
  const at = layer && owner?.frame === 'source-local' ? layer.sourceOrigin : doc.projectFrame?.projectOrigin ?? doc.origin;
  return m ? m.points.map((p) => add(p, at)) : [add([n!.localPosition.x, n!.localPosition.y, n!.localPosition.z], at)];
}

export function kept(what: string): string {
  return `${what} placed on the preview of “big.las” are kept. Open the file again to put them back; you may be asked to confirm that it is the same file. Save session writes them to a file, except while a streamed scan is the only one open.`;
}
export const KEPT = kept('1 measurement, 1 annotation and 1 saved view');
