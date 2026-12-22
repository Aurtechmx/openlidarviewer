/**
 * previewWorkKept.test.ts: work placed on the preview of a large LAS stays
 * through every way the preview comes down.
 *
 * `openScan` runs with the real out-of-core executor over the fake OPFS. The
 * index build is the hook: each test places work while the preview is up, then
 * lets the build finish, run out of storage, fail or be cancelled.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import type { HeavyLasBridgeEnv } from '../src/app/heavyLasTypes';
import { fakeStreaming, lasBytes, makeDeps, makeEnv } from './support/heavyLasFakes';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

const heavy = vi.hoisted(() => ({ env: null as unknown }));
vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const actual = await importActual<typeof import('../src/app/openLocalHeavyLas')>();
  return {
    ...actual,
    openLocalHeavyLas: ((file, signal, deps, env) =>
      actual.openLocalHeavyLas(file, signal, deps, { ...env, ...(heavy.env as HeavyLasBridgeEnv) })) as typeof actual.openLocalHeavyLas,
  };
});

import { openScan, type OpenScanDeps } from '../src/app/openScan';
import { createLayerIdentityService } from '../src/app/layerIdentityService';
import { createViewBookmarks } from '../src/app/viewBookmarks';
import type { AppContext, StoredView } from '../src/app/appContext';
import { importSession as runImport, restoreHeldSessionWork, type SessionIoDeps } from '../src/app/sessionIo';
import { restoreHeldWorkOntoStream, restoreStoredHeldWork, storedHeldWorkMatchesOpen } from '../src/app/heldWorkRestore';
import { heldWorkFromSession, heldWorkToJson } from '../src/app/heldWorkDoc';
import { withSavedViews } from '../src/io/sessionFrame';
import { heldSessionWork, holdSessionWork, clearPendingSessionRestore, markPendingSessionRestore, replaceWaitingSessions } from '../src/app/pendingSessionRestore';
import { projectFrameInputFrom, sessionImportOrigins } from '../src/app/projectFrame';
import { annotationsOwnedByActive, measurementsOwnedByActive, ownershipViewOf } from '../src/app/measurementOwnership';
import { serializeActiveSession } from '../src/app/sessionSnapshot';
import * as sessionModule from '../src/io/session';
import { loadHeldWorkRestore, loadSessionOwnership, loadSessionSourceGate } from '../src/lazyChunks';
import { fingerprintKey } from '../src/model/layerFingerprintKey';
import { AttachmentStore, type AttachmentRef } from '../src/model/annotationAttachments';
import type { PointCloud } from '../src/model/PointCloud';
import type { Annotation } from '../src/render/annotate/types';
import type { AnnotationController } from '../src/render/annotate/AnnotationController';
import type { MeasureController } from '../src/render/measure/MeasureController';
import type { WorkOwnership } from '../src/model/workOwnership';
import type { Measurement } from '../src/render/measure/types';
import type { ViewStateBundle } from '../src/io/viewState';
import type { PreviewCloudSource } from '../src/io/heavy/OlvTileSource';
import type { LoadResult } from '../src/io/loadFile';

type V3 = [number, number, number];
const N = 60_000;
const BYTES = lasBytes(N);
const NAME = 'big.las';
/** Another file of the same size and origin. */
const SECOND = BYTES.slice();
new Uint8Array(SECOND)[SECOND.byteLength - 1]! ^= 1;
/** Where the work is placed, in survey coordinates. */
const P1: V3 = [400012.125, 5200034.5, 57.25];
const P2: V3 = [400090.0625, 5200101.75, 58.5];

// Loaded first, so the wait after an open covers the restore and not its imports.
beforeAll(() => Promise.all([loadHeldWorkRestore(), loadSessionOwnership(), loadSessionSourceGate()]));
beforeAll(() => {
  const body = { classList: { add: () => {}, remove: () => {} } };
  (globalThis as unknown as { document: unknown }).document = { body };
  (globalThis as unknown as { window: unknown }).window = { requestIdleCallback: () => 1 };
});
const reset = (): void => { replaceWaitingSessions(); clearPendingSessionRestore(); holdSessionWork(null); };
beforeEach(reset);
afterEach(reset);

const quota = (): Error => Object.assign(new Error('No space'), { name: 'QuotaExceededError' });
const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];

/** Stores that behave as the real ones for the calls an open makes. */
function stores() {
  let measurements: Measurement[] = [];
  let annotations: Annotation[] = [];
  const claim = (list: Array<Measurement | Annotation>, layerId: string, picks: boolean): void => {
    for (const x of list) {
      if (!x.owner) x.owner = { layerId, frame: 'project' };
      if (picks && !(x as Measurement).pickLayers) (x as Measurement).pickLayers = [layerId];
    }
  };
  const attachments = new AttachmentStore();
  let noteLayerOf: ((c: unknown) => string | null) | null = null;
  let ownerOf: (() => WorkOwnership | undefined) | null = null;
  const annotate = {
    attachments,
    heldAttachments: null as (() => readonly AttachmentRef[]) | null,
    getAnnotations: () => annotations,
    loadAnnotations: (list: Annotation[]) => { annotations = list; },
    reset: () => { attachments.retainOnly(annotate.heldAttachments?.() ?? []); annotations = []; },
    resetHistory: () => {},
    remove: (id: string) => { annotations = annotations.filter((a) => a.id !== id); },
    claimUnowned: (id: string) => claim(annotations, id, false),
    setLayerResolver: (f: typeof noteLayerOf) => { noteLayerOf = f; }, setLayerPresence: () => {}, setOwnerProvider: (f: typeof ownerOf) => { ownerOf = f; },
    settleCard: () => false, forgetHistoryOf: () => {},
    layerOf: (c: unknown) => noteLayerOf?.(c) ?? null,
  };
  let layerOf: ((c: unknown) => string | null) | null = null;
  const measure = {
    unitSystem: 'metric' as const,
    unitFrameOf: () => null,
    getMeasurements: () => measurements,
    loadMeasurements: (list: Measurement[]) => { measurements = list; },
    clear: () => { measurements = []; },
    removeMeasurement: (id: string) => { measurements = measurements.filter((m) => m.id !== id); return null; },
    claimUnowned: (id: string) => claim(measurements, id, true),
    setLayerResolver: (f: typeof layerOf) => { layerOf = f; }, setOwnerProvider: (f: typeof ownerOf) => { ownerOf = f; },
    drafting: false, finishCurrent: () => {},
    layerOf: (c: unknown) => layerOf?.(c) ?? null,
  };
  return { measure, annotate, ownerOf: () => ownerOf?.() };
}

interface StaticLayer { id: string; name: string; origin: V3 }
interface AppOptions {
  /** The replacement sample's own origin; the preview's when absent. */
  sampleOrigin?: V3;
  /** Static layers open first: viewer id and origin. */
  statics?: StaticLayer[];
  /** Why the sample load fails, when it does. */
  loadError?: Error;
  /** Runs while the sample loads. */
  duringSample?: () => void;
  /** The real controllers, where the test drives them. */
  annotate?: AnnotationController;
  measure?: MeasureController;
}

/** The app with the static layers of `opts` opened as files, the first one active. */
async function app(opts: AppOptions = {}) {
  const a = makeApp(opts);
  for (const s of opts.statics ?? []) await a.openStatic(s);
  if (opts.statics?.length) a.deps.scans.setActive(opts.statics[0]!.id);
  a.toasts.length = 0;
  return a;
}

function makeApp(opts: AppOptions) {
  const base = makeDeps();
  const fakes = stores();
  const work = { ...fakes, ...(opts.annotate ? { annotate: opts.annotate as unknown as typeof fakes.annotate } : {}), ...(opts.measure ? { measure: opts.measure as unknown as typeof fakes.measure } : {}) };
  const clouds = new Map<string, PointCloud>();
  let stream: { renderOrigin: V3; close?(): Promise<void> } | null = null;
  const anchor = opts.statics?.[0]?.origin ?? null;
  const cloudOf = (name: string, origin: V3): PointCloud => ({
    name, pointCount: 1000, declaredPointCount: N, sourceFormat: 'las', sourceOrigin: origin, origin,
    metadata: null, bounds: () => ({ min: [0.5, 0.5, 0], max: [290, 440, 4.8] }), attributes: {},
  } as unknown as PointCloud);
  const detach = (): void => { const s = stream; stream = null; void s?.close?.(); };
  const viewer = {
    ...base.viewer, measure: work.measure, annotate: work.annotate,
    get hasStreamingCloud() { return stream !== null; },
    get streamingCloud() { return stream; },
    attachStreamingCloud: async (s: unknown) => { detach(); stream = s as typeof stream; },
    detachStreamingCloud: detach,
    clouds: () => [...clouds.keys()],
    getCloud: (id: string) => clouds.get(id),
    addCloud: (c: PointCloud) => { const id = opening?.id ?? `cloud_${clouds.size}`; clouds.set(id, c); return id; },
    layerProjectOffset: (id: string) => (anchor && clouds.size > 1 ? sub(clouds.get(id)!.sourceOrigin, anchor) : null),
    setCoverageGrid: () => {}, setColorMode: () => {}, elevationExtent: () => null, intensityExtent: () => null, reconfigureForClouds: () => {},
  };
  const identity = createLayerIdentityService();
  let activeId: string | null = null;
  let opening: StaticLayer | null = null;
  const openStatic = async (s: StaticLayer): Promise<void> => {
    opening = s;
    heavy.env = {};
    await openScan(new File([lasBytes(10)], s.name), deps);
    opening = null;
  };
  const context = { viewBookmarks: { savedViews: [], viewCounter: 0 } } as unknown as AppContext;
  const bookmarks = createViewBookmarks(context);
  const views = (): readonly StoredView[] => context.viewBookmarks.savedViews;
  const toasts: string[] = [];
  const errors: string[] = [];
  let cancel: (() => void) | null = null;
  const listed = { views: [] as string[] };
  const s = fakeStreaming(viewer as never);
  const frame = () => (anchor && clouds.size > 1 ? { projectOrigin: anchor } : null);
  const placement = () => (frame() ? { vertical: true } : null);
  const sceneOrigin = (): V3 => {
    const c = activeId ? clouds.get(activeId) : undefined;
    return frame()?.projectOrigin ?? (c?.sourceOrigin as V3 | undefined) ?? stream?.renderOrigin ?? [0, 0, 0];
  };
  const confirm = vi.fn(async () => true);
  /** The live camera and clip box a save records, and those the last import applied. */
  const live: { state: ViewStateBundle; applied: ViewStateBundle | null } = { state: {}, applied: null };
  const io = {
    viewerReady: Promise.resolve(), getViewer: () => viewer, loadSession: async () => sessionModule, appVersion: 'test',
    getActiveScanId: () => activeId, getActiveLayerId: () => (activeId ? identity.stableIdFor(activeId) : null),
    getActiveCloud: () => (activeId ? clouds.get(activeId) ?? null : null),
    ...sessionImportOrigins({
      frame, activeId: () => activeId, viewerIds: () => [...clouds.keys()], stableIdFor: identity.stableIdFor,
      cloud: (v) => clouds.get(v), placement, fallback: sceneOrigin, record: identity.recordFor,
    }),
    sourceIdentity: { digest: async () => ({ sha256: null, note: 'not available' }), hashForSave: async () => null, confirm },
    bookmarks, currentViews: views, setInspectorViews: (n: string[]) => { listed.views = n; },
    restoreLayerGroups: () => {}, refreshMeasurePanel: () => {}, refreshAnnotationPanel: () => {}, applyViewState: (s: ViewStateBundle) => { live.applied = s; },
    setCrsOverride: () => null, showToast: (m: string) => { toasts.push(m); }, setDropError: (m: string) => { errors.push(m); },
  } as unknown as SessionIoDeps;
  Object.assign(s.streaming, {
    bookmarks, showToast: (m: string) => { toasts.push(m); }, refreshViewsUI: () => { listed.views = bookmarks.names(); },
    restoreHeldWork: () => restoreHeldWorkOntoStream(io),
  });
  let sampled = 0;
  const deps = {
    ...base.deps,
    getViewer: () => viewer, viewerReady: Promise.resolve(), getStreamingDeps: () => s.streaming,
    importSession: (f: File, o = {}) => runImport(f, o, io),
    restoreHeldWork: (v: string) => restoreHeldSessionWork(io, identity.stableIdFor(v)),
    isLoading: () => false, setLoading: () => {}, showToast: (m: string) => { toasts.push(m); },
    dropZone: {
      setOpening: () => {}, setProgress: () => {}, setPreload: () => {},
      setCancelHandler: (f: (() => void) | null) => { cancel = f ?? cancel; }, setError: (m: string) => { errors.push(m); },
    },
    loadLocalSource: async (s: { name?: string }): Promise<LoadResult> => {
      if (opening) return { cloud: cloudOf(opening.name, opening.origin), originalPointCount: 1000, downsampled: false };
      sampled++;
      opts.duringSample?.();
      if (opts.loadError) throw opts.loadError;
      return { cloud: cloudOf(s.name ?? NAME, opts.sampleOrigin ?? previewOrigin), originalPointCount: N, downsampled: true };
    },
    closeStreaming: detach,
    scans: { setActive: (id: string) => { activeId = id; }, get activeId() { return activeId; } },
    layerIdentity: identity,
    inspector: new Proxy({ setViews: (n: string[]) => { listed.views = n; } }, { get: (t, k) => (t as Record<PropertyKey, unknown>)[k] ?? (() => {}) }),
    exportPanel: { setImageExportEnabled: () => {}, setImageExportAvailability: () => {} },
    inspectorCards: { refreshProvenance: () => {}, refreshDatasetIntelligenceFromStaticCloud: () => {} },
    crsCoordinator: { refreshCrsForStaticCloud: () => {} },
    navBar: { element: { classList: { add: () => {}, remove: () => {} } }, setMode: () => {}, flashHelp: () => {}, flashFirstUseHint: () => {} },
    stage: { hideEmptyState: () => {}, showEmptyState: () => {} },
    bookmarks, layerService: { refreshCrsFlags: () => {} },
    setLayerVisible: () => {}, rememberSourceFile: () => {}, rememberReduced: () => {}, refreshAnnotationPanel: () => {}, setCurrentColorMode: () => {},
    loadApplyDisplayProfile: async () => ({ applyDisplayProfile: () => {} }), runModules: async () => [], currentClassScope: () => ({}),
    prewarmExportStudio: () => {}, getPendingShareState: () => null, bareMode: true, revealAnalysePanel: () => {}, refreshClassLegend: () => {},
    benchmark: false, getDebugOverlay: () => null,
  } as unknown as OpenScanDeps;

  let previewOrigin: V3 = [0, 0, 0];
  /** Open the file; `during` runs while the preview is up, then the build goes on or throws what it returns. */
  const open = async (during: (o: V3) => Error | void | Promise<Error | void>, bytes = BYTES, fname = NAME): Promise<void> => {
    const env = makeEnv(new ArrayBufferRangeSource(bytes));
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
  const save = (): ReturnType<typeof sessionModule.parseSession> => sessionModule.parseSession(serializeActiveSession(sessionModule, {
    getViewer: () => viewer as never, activeCloud: () => (activeId ? clouds.get(activeId)! : null), analysedResult: () => null, verticalUnitToMetres: () => null,
    captureViewState: () => live.state, savedViews: views, origin: sceneOrigin, crs: () => null, layerGroups: () => [],
    ownershipView: () => ownershipViewOf(viewer, identity.stableIdFor, activeId), heldWork: heldSessionWork, appVersion: 'test',
    onWithheld: (m) => { toasts.push(`withheld: ${m}`); },
    projectFrame: (force) => projectFrameInputFrom({ frame: frame(), layerIds: [...clouds.keys()], cloud: (id) => clouds.get(id), record: identity.recordFor, placement }, force),
  }));
  return {
    removeStatic: (id: string) => { clouds.delete(id); activeId = [...clouds.keys()][0] ?? null; },
    open, openStatic, save, live, viewer, work, clouds, bookmarks, views, toasts, errors, listed, identity, confirm, io, deps,
    cancel: () => cancel?.(), active: () => activeId, sampled: () => sampled, sceneOrigin, closeScan: () => {
      // What Close scan does once its question is answered.
      detach(); clouds.clear(); activeId = null; work.measure.clear(); work.annotate.reset(); bookmarks.clear(); clearPendingSessionRestore();
    },
  };
}
type App = Awaited<ReturnType<typeof app>>;

const PHOTO = new Blob(['photo']);
const REF: AttachmentRef = { id: 'att-1', name: 'photo.png', mediaType: 'image/png', bytes: PHOTO.size, sha256: 'a'.repeat(64) };

/** What a measurement picked on `cloud` records, as the measure controller records it. */
function pickMarks(a: App, cloud: unknown): Pick<Measurement, 'owner' | 'pickLayers'> {
  const id = a.work.measure.layerOf(cloud);
  const owner = a.work.ownerOf();
  return { ...(id ? { pickLayers: [id] } : {}), ...(owner ? { owner } : {}) };
}

/** Who owns a note picked on the stream, as the annotation controller records it. */
function noteMarks(a: App): Pick<Annotation, 'owner'> {
  const id = a.work.annotate.layerOf(a.viewer.streamingCloud);
  const owner = id ? { layerId: id, frame: 'source-local' as const } : a.work.ownerOf();
  return owner ? { owner } : {};
}

/** One measurement, one note linked to it with an attached file, and one saved view, placed on the preview. */
function place(a: App, o: V3, id = ''): void {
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
function expectPlaced(a: App, o: V3, id = '', files = true): void {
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
const viewsAt = (a: App, o: readonly number[]): V3[][] => a.views().map((v) => [add(v.pose.target, o), add(v.pose.position, o)]);
const OTHER: StaticLayer = { id: 's1', name: 'other.las', origin: [399000, 5199000, 10] };
const settled = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
type Doc = ReturnType<App['save']>;
const sessionFile = (doc: Doc): File => new File([JSON.stringify(doc)], 's.olvsession');

/** The survey coordinates a saved item reads back to, through the record its owner names. */
function savedAt(doc: Doc, id: string): V3[] {
  const m = doc.measurements.find((x) => x.id === id);
  const n = doc.annotations.find((x) => x.id === id);
  const owner = (m ?? n)!.owner;
  const layer = doc.projectFrame?.layers.find((l) => l.layerId === owner?.layerId);
  const at = layer && owner?.frame === 'source-local' ? layer.sourceOrigin : doc.projectFrame?.projectOrigin ?? doc.origin;
  return m ? m.points.map((p) => add(p, at)) : [add([n!.localPosition.x, n!.localPosition.y, n!.localPosition.z], at)];
}

function kept(what: string): string {
  return `${what} placed on the preview of “big.las” are kept. Open the file again to put them back; you may be asked to confirm that it is the same file. Save session writes them to a file, except while a streamed scan is the only one open.`;
}
const KEPT = kept('1 measurement, 1 annotation and 1 saved view');

describe('the browser runs out of storage during the build', () => {
  it.each<[string, V3 | undefined]>([
    ['the same render origin', undefined],
    ['another render origin', [398750.5, 5201200.25, 12.75]],
  ])('keeps the work on the sample at its survey coordinates, with %s', async (_what, sampleOrigin) => {
    const a = await app({ sampleOrigin });
    let from: V3 = [0, 0, 0];
    await a.open((o) => { from = o; place(a, o); return quota(); });
    const to = sampleOrigin ?? from;
    expect(a.sampled()).toBe(1);
    expectPlaced(a, to);
    expect(a.views().map((v) => [v.name, add(v.pose.position, to), add(v.pose.target, to)])).toEqual([['View 1', P2, P1]]);
    expect(a.listed.views).toEqual(['View 1']);
    // The sample's own notice, and nothing about held work.
    expect(a.toasts).toHaveLength(1);
    expect(a.toasts[0]).toMatch(/^Opened an even sample/);
    expect(heldSessionWork()).toBeNull();
  });

  it('names the sample as the owner, and the outputs and a saved session hold the work', async () => {
    const a = await app({ sampleOrigin: [398750.5, 5201200.25, 12.75] });
    await a.open((o) => { place(a, o); return quota(); });
    const id = a.identity.stableIdFor(a.active()!);
    expect(id).toBeTruthy();
    expect(a.work.measure.getMeasurements()[0]!.owner?.layerId).toBe(id);
    expect(a.work.annotate.getAnnotations()[0]!.owner?.layerId).toBe(id);
    const view = ownershipViewOf(a.viewer, a.identity.stableIdFor, a.active());
    expect(measurementsOwnedByActive(a.work.measure.getMeasurements(), view).withheldCount).toBe(0);
    expect(annotationsOwnedByActive(a.work.annotate.getAnnotations(), view).withheldCount).toBe(0);
    const doc = a.save();
    expect(doc.measurements.map((m) => m.points.map((p) => add(p, doc.origin)))).toEqual([[P1, P2]]);
    expect(doc.annotations.map((n) => n.id)).toEqual(['a']);
    expect(doc.views.map((v) => add(v.camera.target, doc.origin))).toEqual([P1]);
  });

  it('beside a static layer, places the work in the shared frame and leaves the layer its own', async () => {
    const A: V3 = [399000, 5199000, 10];
    const a = await app({ statics: [{ id: 's1', name: 'other.las', origin: A }], sampleOrigin: [398750.5, 5201200.25, 12.75] });
    a.work.measure.getMeasurements().push({ id: 'old', kind: 'distance', name: 'Distance 1', closed: false, points: [[1, 2, 3]] } as unknown as Measurement);
    const s1 = a.identity.stableIdFor('s1')!;
    await a.open((o) => {
      place(a, o);
      // A pick on the static layer while the preview is up.
      const pick = a.work.measure.layerOf(a.clouds.get('s1'));
      a.work.measure.getMeasurements().push({ id: 'onStatic', kind: 'distance', name: 'Distance 2', closed: false, points: [[4, 5, 6]], ...(pick ? { pickLayers: [pick] } : {}) } as unknown as Measurement);
      return quota();
    });
    const sample = a.identity.stableIdFor(a.active()!)!;
    expect(sample).not.toBe(s1);
    expectPlaced(a, A);
    const by = Object.fromEntries(a.work.measure.getMeasurements().map((m) => [m.id, [m.owner, m.pickLayers, m.points[0]]]));
    expect(by.old).toEqual([{ layerId: s1, frame: 'project' }, [s1], [1, 2, 3]]);
    expect(by.onStatic).toEqual([{ layerId: s1, frame: 'project' }, [s1], [4, 5, 6]]);
    expect(by.m!.slice(0, 2)).toEqual([{ layerId: sample, frame: 'project' }, [sample]]);
    expect(a.work.annotate.getAnnotations()[0]!.owner).toEqual({ layerId: sample, frame: 'project' });
  });

  it('with no work on the preview, adds nothing and says nothing more', async () => {
    const a = await app();
    await a.open(() => quota());
    expect(a.toasts).toHaveLength(1);
    expect(a.work.measure.getMeasurements()).toEqual([]);
    expect(a.views()).toEqual([]);
    expect(heldSessionWork()).toBeNull();
  });

  it.each<[string, Error]>([['fails', new Error('decode failed')], ['is cancelled', Object.assign(new Error('x'), { name: 'LoadCancelledError' })]])(
    'holds the work and says so when the sample load %s', async (_what, loadError) => {
      const { LoadCancelledError } = await import('../src/io/loadFile');
      const a = await app({ loadError: loadError.name === 'LoadCancelledError' ? new LoadCancelledError() : loadError });
      await a.open((o) => { place(a, o); return quota(); });
      expect(a.toasts).toEqual([KEPT]);
      expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['m']);
      expect(a.work.measure.getMeasurements()).toEqual([]);
    });
});

describe('the build is cancelled or fails', () => {
  const ends: Array<[string, (a: App) => Error | void]> = [
    ['Cancel', (a) => { a.cancel(); }],
    ['a failed build', () => new Error('bad chunk')],
  ];

  it.each(ends)('%s holds the work and names the count and the file', async (_what, end) => {
    const a = await app();
    await a.open((o) => { place(a, o); return end(a); });
    expect(a.sampled()).toBe(0);
    expect(a.toasts).toEqual([KEPT]);
    expect(a.work.measure.getMeasurements()).toEqual([]);
    expect(a.work.annotate.getAnnotations()).toEqual([]);
    expect(a.views()).toEqual([]);
    expect(a.listed.views).toEqual([]);
  });

  it.each(ends)('%s with no work on the preview says nothing', async (_what, end) => {
    const a = await app();
    await a.open(() => end(a));
    expect(a.toasts).toEqual([]);
    expect(heldSessionWork()).toBeNull();
  });

  it('Save session writes the held work with no scan open', async () => {
    const a = await app();
    await a.open((o) => { place(a, o); a.cancel(); });
    const doc = a.save();
    expect(a.toasts).toEqual([KEPT]);
    expect(doc.upAxis).toBe('z');
    const at = doc.projectFrame!.layers.find((l) => l.layerId === doc.measurements[0]!.owner!.layerId)!.sourceOrigin;
    expect(doc.measurements[0]!.points.map((p) => add(p, at))).toEqual([P1, P2]);
    expect(doc.annotations.map((n) => n.id)).toEqual(['a']);
    expect(doc.views.map((v) => add(v.camera.target, doc.origin))).toEqual([P1]);
  });

  it('places the held work when the file opens as a sample', async () => {
    const a = await app();
    await a.open((o) => { place(a, o); a.cancel(); });
    await a.open(() => quota());
    expect(a.confirm).toHaveBeenCalledTimes(1);
    expectPlaced(a, a.sceneOrigin());
    expect(a.views().map((v) => v.name)).toEqual(['View 1']);
    expect(heldSessionWork()).toBeNull();
  });

  it('places the held work when the index of the file completes', async () => {
    const a = await app();
    await a.open((o) => { place(a, o); a.cancel(); });
    await a.open(() => {});
    expect(a.viewer.hasStreamingCloud).toBe(true);
    expect(a.confirm).toHaveBeenCalledTimes(1);
    expectPlaced(a, a.sceneOrigin());
    expect(a.views().map((v) => v.name)).toEqual(['View 1']);
    expect(heldSessionWork()).toBeNull();
  });

  it('keeps the held work, and its attached file, when another scan opens and closes', async () => {
    const a = await app();
    await a.open((o) => { place(a, o); a.cancel(); });
    heavy.env = {};
    await openScan(new File(['1 2 3\n4 5 6\n'], 'small.xyz'), a.deps);
    expect([...a.clouds.values()].map((c) => c.name)).toEqual(['small.xyz']);
    expect(a.work.measure.getMeasurements()).toEqual([]);
    a.closeScan();
    expect(heldSessionWork()?.annotations.map((n) => n.id)).toEqual(['a']);
    expect(a.work.annotate.attachments.get(REF)).toBeDefined();
  });

  it('keeps work held from an earlier import as it was, beside its own', async () => {
    const earlier = {
      upAxis: 'z' as const, projectOrigin: [1, 2, 3] as V3,
      layers: [{ layerId: 'other', sourceFingerprint: 'f\0b.las', sourceName: 'b.las', sourceOrigin: [1, 2, 3] as V3, sourceToProject: [0, 0, 0] as V3, upAxis: 'z' as const }],
      measurements: [{ id: 'e', kind: 'distance', name: 'E', closed: false, points: [[7, 8, 9]], owner: { layerId: 'other', frame: 'project' } } as unknown as Measurement], annotations: [],
    };
    holdSessionWork(earlier);
    const a = await app();
    await a.open((o) => { place(a, o); a.cancel(); });
    expect(a.toasts).toEqual([KEPT]);
    const held = heldSessionWork()!;
    expect(held.projectOrigin).toEqual(earlier.projectOrigin);
    expect(held.layers[0]).toBe(earlier.layers[0]);
    expect(held.measurements[0]).toBe(earlier.measurements[0]);
    expect(held.measurements.map((m) => m.id)).toEqual(['e', 'm']);
    // Saved from there, the view is in the frame of the file, which a reader that ignores its scan can use.
    const doc = a.save();
    expect(doc.views.map((v) => add(v.camera.target, doc.origin))).toEqual([P1]);
    await a.open(() => quota());
    expectPlaced(a, a.sceneOrigin());
    expect(heldSessionWork()).toEqual(earlier);
  });

  it('keeps the held work when a session is imported afterwards', async () => {
    const a = await app();
    await a.open((o) => { place(a, o); a.cancel(); });
    const other = a.save();
    const doc = JSON.stringify({ ...other, projectFrame: undefined, measurements: [], annotations: [], views: [] });
    expect(await runImport(new File([doc], 'x.olvsession'), {}, a.io)).toBe(true);
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['m']);
  });

  it('leaves the work of a static layer beside the preview in the scene, in the form a lone layer has', async () => {
    const a = await app({ statics: [{ id: 's1', name: 'other.las', origin: [399000, 5199000, 10] }] });
    a.work.measure.getMeasurements().push({ id: 'old', kind: 'distance', name: 'D', closed: false, points: [[1, 2, 3]] } as unknown as Measurement);
    let streamOrigin!: V3;
    await a.open((o) => {
      streamOrigin = o;
      place(a, o);
      a.work.measure.getMeasurements().push({ id: 'onStatic', kind: 'distance', name: 'D', closed: false, points: [[4, 5, 6]], pickLayers: [a.work.measure.layerOf(a.clouds.get('s1'))!] } as unknown as Measurement);
      a.cancel();
    });
    expect(a.work.measure.getMeasurements().map((m) => [m.id, m.owner, m.pickLayers])).toEqual([['old', undefined, undefined], ['onStatic', undefined, undefined]]);
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['m']);
    // A view beside a static layer stays in the list.
    expect(a.views().map((v) => add(v.pose.target, streamOrigin))).toEqual([P1]);
    expect(a.toasts).toEqual([`${kept('1 measurement and 1 annotation')} 1 saved view made during the preview stays in the list.`]);
  });

  it('Close scan while the preview is up holds nothing', async () => {
    const a = await app();
    await a.open((o) => { place(a, o); a.closeScan(); });
    expect(a.toasts).toEqual([]);
    expect(heldSessionWork()).toBeNull();
  });
});

describe('the index completes over the preview', () => {
  it('beside a static layer, a pick names the scan it landed on while the stream is open', async () => {
    const a = await app({ statics: [OTHER] });
    const s1 = a.clouds.get('s1');
    expect(a.work.measure.layerOf(s1)).toBeNull();
    const seen: Array<string | null> = [];
    await a.open(() => { seen.push(a.work.measure.layerOf(s1), a.work.measure.layerOf(a.viewer.streamingCloud)); });
    const stream = a.viewer.streamingCloud;
    expect(seen[0]).toBe(a.identity.stableIdFor('s1'));
    expect(seen[1]).toMatch(/^preview-/);
    // The finished index keeps the record id of its preview.
    expect([a.work.measure.layerOf(s1), a.work.measure.layerOf(stream)]).toEqual(seen);
    a.viewer.detachStreamingCloud();
    expect(a.work.measure.layerOf(s1)).toBeNull();
  });

  it('leaves the work with the finished scan, and a saved session reopens it in place', async () => {
    const a = await app();
    await a.open((o) => { place(a, o); });
    expect(a.toasts).toEqual([]);
    expectPlaced(a, a.sceneOrigin());
    expect(viewsAt(a, a.sceneOrigin())).toEqual([[P1, P2]]);
    const view = ownershipViewOf(a.viewer, a.identity.stableIdFor, a.active());
    expect(measurementsOwnedByActive(a.work.measure.getMeasurements(), view).own).toHaveLength(1);
    expect(annotationsOwnedByActive(a.work.annotate.getAnnotations(), view).own).toHaveLength(1);
    const doc = a.save();
    expect(doc.scanSummary?.fileName).toBe(NAME);
    const b = await app();
    await b.open(() => {});
    expect(await runImport(new File([JSON.stringify(doc)], 's.olvsession'), {}, b.io)).toBe(true);
    const m = b.work.measure.getMeasurements()[0]!;
    expect(m.points.map((p) => add(p, b.sceneOrigin()))).toEqual([P1, P2]);
    expect(b.work.annotate.getAnnotations()).toHaveLength(1);
  });

  it('beside a static layer, owns the work by the streamed scan and saves it at its survey coordinates', async () => {
    const a = await app({ statics: [OTHER] });
    a.work.measure.getMeasurements().push({ id: 'old', kind: 'distance', name: 'D', closed: false, points: [[1, 2, 3], [4, 5, 6]] } as unknown as Measurement);
    await a.open((o) => { place(a, o); });
    // Work placed once the index is complete is owned the same way.
    place(a, a.viewer.streamingCloud!.renderOrigin, '2');
    const s1 = a.identity.stableIdFor('s1');
    const by = Object.fromEntries(a.work.measure.getMeasurements().map((m) => [m.id, m.owner?.layerId]));
    expect(by.old).toBe(s1);
    const view = ownershipViewOf(a.viewer, a.identity.stableIdFor, a.active());
    const own = measurementsOwnedByActive(a.work.measure.getMeasurements(), view);
    expect(own.own.map((m) => m.id)).toEqual(['old']);
    expect(own.withheld).toContain('big.las, which is streamed beside other scans; close the other scans to report them');
    expect(annotationsOwnedByActive(a.work.annotate.getAnnotations(), view).own).toEqual([]);

    const doc = a.save();
    expect(a.toasts).toEqual([]);
    expect(savedAt(doc, 'm')).toEqual([P1, P2]);
    expect(savedAt(doc, 'm2')).toEqual([P1, P2]);
    expect(savedAt(doc, 'a')).toEqual([P1]);
    expect(savedAt(doc, 'old')).toEqual([add([1, 2, 3], OTHER.origin), add([4, 5, 6], OTHER.origin)]);
    expect(doc.annotations[0]!.linkedMeasurementId).toBe('m');

    // The saved session puts each item back where it was, on a page with both scans open.
    const b = await app({ statics: [OTHER] });
    await b.open(() => {});
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
    await settled();
    const again = b.save();
    for (const id of ['m', 'm2', 'a', 'old']) expect(savedAt(again, id)).toEqual(savedAt(doc, id));
    expectPlaced(b, b.viewer.streamingCloud!.renderOrigin, '', false);
    expect(heldSessionWork()).toBeNull();
  });

  it('beside a static layer, a file with only the streamed scan open afterwards holds the work with no owner', async () => {
    const { releaseOpenStreamMarks } = await import('../src/app/measurementOwnership');
    const a = await app({ statics: [OTHER] });
    await a.open((o) => { place(a, o); });
    a.removeStatic('s1');
    releaseOpenStreamMarks(a.viewer as never);
    const view = ownershipViewOf(a.viewer, a.identity.stableIdFor, a.active());
    expect(measurementsOwnedByActive(a.work.measure.getMeasurements(), view).own).toHaveLength(1);
    const doc = a.save();
    expect(doc.measurements[0]!.owner).toBeUndefined();
    expect(savedAt(doc, 'm')).toEqual([P1, P2]);
  });

  it('keeps the preview work when a session imported with no scan open is dropped', async () => {
    const a = await app();
    a.work.measure.getMeasurements().push({ id: 'fromSession', kind: 'distance', name: 'S', closed: false, points: [[1, 2, 3]] } as unknown as Measurement);
    markPendingSessionRestore(new File(['{}'], 'waiting.olvsession'));
    await a.open((o) => { place(a, o); });
    expect(a.work.measure.getMeasurements().map((m) => m.id)).toEqual(['m']);
    expectPlaced(a, a.sceneOrigin());
    expect(a.views().map((v) => v.name)).toEqual(['View 1']);
  });

  it('moves the work to a finished source with another origin', async () => {
    const { followPreviewWork } = await import('../src/app/previewWork');
    const a = await app();
    const from: V3 = [400000, 5200000, 55];
    const to: V3 = [398750.5, 5201200.25, 12.75];
    const source = { name: NAME, renderOrigin: from } as unknown as PreviewCloudSource;
    const { deps } = makeDeps();
    const record = { layerId: 'preview-x', sourceFingerprint: 'f', sourceName: NAME, sourceOrigin: from, sourceToProject: [0, 0, 0] as V3, upAxis: 'z' as const };
    const follow = followPreviewWork(source, record, { ...deps, getViewer: () => a.viewer as never });
    place(a, from);
    follow.settle(to, () => {})();
    expectPlaced(a, to);
  });
});

describe('which work is the preview\'s', () => {
  const lasso = (): Measurement => ({ id: 'lasso', kind: 'volume', name: 'Lasso volume 1', closed: true, points: [[1, 1, 1], [2, 1, 1], [2, 2, 1]] } as unknown as Measurement);

  it.each<[string, (a: App) => Error | void]>([['Cancel', (a) => { a.cancel(); }], ['a storage failure', () => quota()]])(
    'a lasso volume on the one static layer stays that layer\'s after %s', async (_what, end) => {
      const a = await app({ statics: [OTHER], sampleOrigin: [398750.5, 5201200.25, 12.75] });
      await a.open(() => { a.work.measure.getMeasurements().push(lasso()); return end(a); });
      const m = a.work.measure.getMeasurements()[0]!;
      expect(m.points[0]).toEqual([1, 1, 1]);
      expect(m.owner?.layerId ?? a.identity.stableIdFor('s1')).toBe(a.identity.stableIdFor('s1'));
      expect(heldSessionWork()).toBeNull();
      expect(a.toasts.join(' ')).not.toContain('placed on the preview');
    });

  it.each<[string, (a: App) => Error | void]>([['the index completes', () => {}], ['Cancel', (a) => { a.cancel(); }], ['a storage failure', () => quota()]])(
    'a note on a static layer with the same file name stays on it when %s', async (_what, end) => {
      const a = await app({ statics: [OTHER, { id: 's2', name: NAME, origin: [400000, 5200000, 55] }], sampleOrigin: [398750.5, 5201200.25, 12.75] });
      const s2 = a.identity.stableIdFor('s2')!;
      const l = sub(P1, OTHER.origin);
      const note = { id: 'n', title: 'N', note: '', type: 'note', createdAt: 1, updatedAt: 1, layerId: NAME, localPosition: { x: l[0], y: l[1], z: l[2] }, owner: { layerId: s2, frame: 'project' } } as unknown as Annotation;
      await a.open(() => { a.work.annotate.getAnnotations().push(note); return end(a); });
      const n = a.work.annotate.getAnnotations().find((x) => x.id === 'n')!;
      expect(n.owner).toEqual({ layerId: s2, frame: 'project' });
      expect(add([n.localPosition.x, n.localPosition.y, n.localPosition.z], OTHER.origin)).toEqual(P1);
      expect(heldSessionWork()).toBeNull();
    });

  it('views saved beside a static layer stay in the list, and the notice says they were not moved', async () => {
    const a = await app({ statics: [OTHER] });
    let streamOrigin!: V3;
    await a.open((o) => { streamOrigin = o; place(a, o); return quota(); });
    expect(viewsAt(a, streamOrigin)).toEqual([[P1, P2]]);
    expect(a.toasts.at(-1)).toMatch(/ 1 saved view made during the preview was not moved with the scan, so it may not frame it\.$/);
  });

  it.each<[string, (a: App) => Error | void]>([['the sample opens', () => quota()], ['the build is cancelled', (a) => { a.cancel(); }]])(
    'when the one static layer closes during the build, the saved view goes with the work as %s', async (_what, end) => {
      const a = await app({ statics: [OTHER] });
      const ownership = await import('../src/app/measurementOwnership') as { releaseOpenStreamMarks?: (v: never) => void };
      await a.open((o) => {
        // As the app removes a layer: the work placed before it closed is followed too.
        place(a, o);
        a.removeStatic('s1');
        ownership.releaseOpenStreamMarks?.(a.viewer as never);
        return end(a);
      });
      if (a.sampled() === 0) {
        expect(a.toasts).toEqual([KEPT]);
        expect(heldSessionWork()?.views).toHaveLength(1);
        return;
      }
      expectPlaced(a, a.sceneOrigin());
      expect(a.views().map((v) => add(v.pose.target, a.sceneOrigin()))).toEqual([P1]);
    });
});

describe('work held after the preview', () => {
  it('goes back beside a static layer when the index of the file completes', async () => {
    const a = await app({ statics: [OTHER] });
    await a.open((o) => { place(a, o); a.cancel(); });
    expect(a.work.measure.getMeasurements()).toEqual([]);
    await a.open(() => {});
    expect(a.confirm).toHaveBeenCalledTimes(1);
    expect(heldSessionWork()).toBeNull();
    expectPlaced(a, a.viewer.streamingCloud!.renderOrigin);
    expect(a.toasts.at(-1)).toMatch(/^Put back 1 measurement and 1 annotation on the streamed scan “big\.las”\./);
    expect(savedAt(a.save(), 'm')).toEqual([P1, P2]);
  });

  const imported = (upAxis: 'y' | 'z', name = 'b.ply') => ({
    upAxis, projectOrigin: [1, 2, 3] as V3,
    layers: [{ layerId: 'other', sourceFingerprint: `f\0${name}`, sourceName: name, sourceOrigin: [1, 2, 3] as V3, sourceToProject: [0, 0, 0] as V3, upAxis }],
    measurements: [{ id: 'e', kind: 'distance', name: 'E', closed: false, points: [[7, 8, 9]], owner: { layerId: 'other', frame: 'project' } } as unknown as Measurement], annotations: [],
  });

  it('goes back when an earlier import held beside it is Y-up, and keeps its own up axis', async () => {
    holdSessionWork(imported('y'));
    const a = await app();
    await a.open((o) => {
      place(a, o);
      a.work.measure.getMeasurements().push({ id: 'v', kind: 'volume', name: 'V', closed: true, points: [sub(P1, o)], volume: { cut: 1 } } as unknown as Measurement);
      a.cancel();
    });
    expect(heldSessionWork()?.measurements.find((m) => m.id === 'v')?.derivedUpAxis).toBe('z');
    await a.open(() => {});
    expectPlaced(a, a.sceneOrigin());
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['e']);
  });

  it('says only what it put back when it is one saved view', async () => {
    const a = await app();
    await a.open((o) => { a.bookmarks.add({ pose: { position: sub(P2, o), target: sub(P1, o) } as StoredView['pose'] }); a.cancel(); });
    await a.open(() => quota());
    expect(a.toasts).toContain('Put back 1 saved view on “big.las”.');
  });

  it.each<[string, () => Error | void]>([['the sample', () => quota()], ['the finished scan', () => {}]])(
    'a session saved after Cancel puts the work on %s in a new page', async (_what, end) => {
      const a = await app();
      await a.open((o) => { place(a, o); a.cancel(); });
      const doc = a.save();
      reset();
      const b = await app();
      expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
      expect(b.toasts.at(-1)).toContain('1 measurement, 1 annotation and 1 saved view wait for “big.las”: open it to place them.');
      await b.open(end);
      expectPlaced(b, b.sceneOrigin(), '', false);
      expect(b.work.measure.getMeasurements()).toHaveLength(1);
      expect(b.views().map((v) => add(v.pose.target, b.sceneOrigin()))).toEqual([P1]);
      expect(heldSessionWork()).toBeNull();
      expect(b.toasts.join(' ')).not.toContain('was not applied');
    });

  it.each<[string, (a: App) => Error | void]>([['the sample opens', () => quota()], ['the index completes', () => {}], ['the build is cancelled', (a) => { a.cancel(); }]])(
    'a session saved after Cancel and imported on the preview is there once when %s', async (_what, end) => {
      const a = await app();
      await a.open((o) => { place(a, o); a.cancel(); });
      const doc = a.save();
      reset();
      const b = await app({ sampleOrigin: [398750.5, 5201200.25, 12.75] });
      await b.open(async () => { expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true); return end(b); });
      if (b.sampled() === 0 && !b.viewer.hasStreamingCloud) {
        expect(b.toasts.at(-1)).toBe(KEPT);
        expect(b.work.measure.getMeasurements()).toEqual([]);
        await b.open(() => {});
      }
      expectPlaced(b, b.sceneOrigin(), '', false);
      expect(b.work.measure.getMeasurements()).toHaveLength(1);
      expect(b.work.annotate.getAnnotations()).toHaveLength(1);
      expect(b.views().map((v) => add(v.pose.target, b.sceneOrigin()))).toEqual([P1]);
      expect(heldSessionWork()).toBeNull();
    });

  it('a session saved after Cancel and imported on the finished scan is placed after one question', async () => {
    const a = await app();
    await a.open((o) => { place(a, o); a.cancel(); });
    const doc = a.save();
    reset();
    const b = await app();
    await b.open(() => {});
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
    await settled();
    expect(b.confirm).toHaveBeenCalledTimes(1);
    expectPlaced(b, b.sceneOrigin(), '', false);
    expect(viewsAt(b, b.sceneOrigin())).toEqual([[P1, P2]]);
    expect(heldSessionWork()).toBeNull();
    // The work is the open scan's, so a session saved from here holds it.
    expect(savedAt(b.save(), 'm')).toEqual([P1, P2]);
  });

  it.each<[string, () => Error | void]>([['as a sample', () => quota()], ['with its index complete', () => {}]])(
    'is there once when its session is imported in the same page and the file opens %s', async (_what, end) => {
      const a = await app();
      await a.open((o) => { place(a, o); a.cancel(); });
      expect(await runImport(sessionFile(a.save()), {}, a.io)).toBe(true);
      await a.open(end);
      expectPlaced(a, a.sceneOrigin());
      expect(a.work.measure.getMeasurements()).toHaveLength(1);
      expect(a.views().map((v) => v.name)).toEqual(['View 1']);
      expect(heldSessionWork()).toBeNull();
      expect(a.save().views).toHaveLength(1);
    });

  it('goes back with work an earlier import holds for the same file', async () => {
    const a = await app();
    await a.open(() => quota());
    const o = a.sceneOrigin();
    a.work.measure.getMeasurements().push({ id: 'e', kind: 'distance', name: 'E', closed: false, points: [sub(P1, o), sub(P2, o)] } as Measurement);
    const live = a.io.liveLayers!().find((l) => l.layerId === a.identity.stableIdFor(a.active()!))!;
    const earlier = {
      upAxis: 'z' as const, projectOrigin: o,
      layers: [{ layerId: 'saved', sourceFingerprint: live.fingerprint, sourceName: NAME, sourceOrigin: o, sourceToProject: [0, 0, 0] as V3, upAxis: 'z' as const }],
      measurements: [{ ...a.work.measure.getMeasurements()[0]!, owner: { layerId: 'saved', frame: 'project' as const }, pickLayers: undefined }], annotations: [],
    };
    a.closeScan();
    holdSessionWork(earlier);
    await a.open((p) => { place(a, p); a.cancel(); });
    await a.open(() => quota());
    expect(a.work.measure.getMeasurements().map((m) => m.id).sort()).toEqual(['e', 'm']);
    expectPlaced(a, a.sceneOrigin());
    expect(heldSessionWork()).toBeNull();
    expect(a.toasts.join(' ')).not.toContain('still waiting');
  });
});

/** A LAS whose header declares every point of `N` and whose file ends before them. */
const truncated = (): ArrayBuffer => BYTES.slice(0, Math.floor(BYTES.byteLength * 0.9));

/** A LAS with zero header bounds and one point 30 m up, at a record the preview does not sample. */
function noHeaderBounds(): ArrayBuffer {
  const bytes = BYTES.slice(0);
  const v = new DataView(bytes);
  for (let at = 179; at < 227; at += 8) v.setFloat64(at, 0, true);
  const [first, length, scale, offset] = [v.getUint32(96, true), v.getUint16(105, true), v.getFloat64(147, true), v.getFloat64(171, true)];
  v.setInt32(first + SKIPPED_RECORD * length + 8, Math.round((85 - offset) / scale), true);
  return bytes;
}
const SKIPPED_RECORD = N - 1;

describe('the finished scan states other facts than its preview', () => {
  it.each<[string, () => ArrayBuffer]>([['a truncated file', truncated], ['a file with no usable header bounds', noHeaderBounds]])(
    'puts the work held after Cancel back on %s when its index completes', async (_what, make) => {
      const bytes = make();
      const a = await app();
      let height = 0;
      await a.open((o) => {
        const b = (a.viewer.streamingCloud as unknown as PreviewCloudSource).dataBounds();
        height = b[5] - b[2];
        place(a, o); a.cancel();
      }, bytes);
      expect(height).toBeLessThan(6);
      await a.open(() => {}, bytes);
      expect(a.confirm).toHaveBeenCalledTimes(1);
      expectPlaced(a, a.sceneOrigin());
      expect(a.views()).toHaveLength(1);
      expect(heldSessionWork()).toBeNull();
    });

  it('leaves the work held when another file of the same name opens', async () => {
    const a = await app();
    await a.open((o) => { place(a, o); a.cancel(); });
    await a.open(() => {}, lasBytes(N / 2));
    expect(a.confirm).not.toHaveBeenCalled();
    expect(a.work.measure.getMeasurements()).toEqual([]);
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['m']);
  });
});

describe('a session saved on the sample', () => {
  const onSample = async (): Promise<Doc> => {
    const a = await app({ sampleOrigin: [399990, 5199990, 50] });
    await a.open((o) => { place(a, o); return quota(); });
    const doc = a.save();
    reset();
    return doc;
  };
  const expectWhole = (a: App): void => {
    expectPlaced(a, a.sceneOrigin(), '', false);
    a.toasts.length = 0;
    const doc = a.save();
    expect(a.toasts).toEqual([]);
    expect(savedAt(doc, 'm')).toEqual([P1, P2]);
    expect(savedAt(doc, 'a')).toEqual([P1]);
  };

  it('belongs to the finished scan it is imported on, for outputs and the next save', async () => {
    const doc = await onSample();
    const b = await app();
    await b.open(() => {});
    // The sample's origin differs from the stream's, which the import asks about.
    await runImport(sessionFile(doc), { skipScanConfirm: true }, b.io);
    const view = ownershipViewOf(b.viewer, b.identity.stableIdFor, b.active());
    expect(measurementsOwnedByActive(b.work.measure.getMeasurements(), view).withheld).toBeNull();
    expect(annotationsOwnedByActive(b.work.annotate.getAnnotations(), view).withheld).toBeNull();
    expectWhole(b);
  });

  it.each<[string, (a: App) => Error | void]>([['the sample opens', () => quota()], ['the index completes', () => {}]])(
    'is the preview\'s work when imported on the preview, and is kept when %s', async (_what, end) => {
      const doc = await onSample();
      const b = await app({ sampleOrigin: [398750.5, 5201200.25, 12.75] });
      await b.open(async () => { expect(await runImport(sessionFile(doc), { skipScanConfirm: true }, b.io)).toBe(true); return end(b); });
      expectWhole(b);
    });

  it.each<[string, (a: App) => void]>([['Cancel', (a) => a.cancel()], ['the index completes', () => {}]])(
    'goes on the finished scan with the work of a second open of the file, saved after %s', async (_what, end) => {
      const a = await app();
      await a.open(() => quota());
      const o = a.sceneOrigin();
      a.work.measure.getMeasurements().push({ id: 's', kind: 'distance', name: 'D', closed: false, points: [sub(P1, o), sub(P2, o)] } as unknown as Measurement);
      await a.open((at) => { place(a, at); end(a); });
      const doc = a.save();
      expect(doc.projectFrame?.layers.map((l) => l.sourceName)).toEqual([NAME, NAME]);
      reset();
      const b = await app();
      await b.open(() => {});
      expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
      await settled();
      expect(b.work.measure.getMeasurements().map((m) => m.id).sort()).toEqual(['m', 's']);
      expectPlaced(b, b.sceneOrigin(), '', false);
      expect(heldSessionWork()).toBeNull();
      expect(b.toasts.filter((t) => t.includes('waiting for') || t.includes('were not applied'))).toEqual([]);
      const again = b.save();
      expect(savedAt(again, 's')).toEqual([P1, P2]);
      expect(savedAt(again, 'm')).toEqual([P1, P2]);
    });

  it('is held after Cancel when imported on the preview', async () => {
    const doc = await onSample();
    const b = await app();
    await b.open(async () => { await runImport(sessionFile(doc), { skipScanConfirm: true }, b.io); b.cancel(); });
    expect(b.toasts.at(-1)).toBe(KEPT);
    expect(b.work.measure.getMeasurements()).toEqual([]);
    expect(b.work.annotate.getAnnotations()).toEqual([]);
    await b.open(() => {});
    expectWhole(b);
  });
});

describe('a session saved with the sample active beside another static layer', () => {
  const besideOther = async (): Promise<Doc> => {
    const a = await app({ statics: [OTHER], sampleOrigin: [399990, 5199990, 50] });
    await a.open((o) => { place(a, o); return quota(); });
    const doc = a.save();
    expect(doc.scanSummary?.fileName).toBe(NAME);
    expect(doc.projectFrame?.layers.map((l) => l.sourceName).sort()).toEqual([NAME, OTHER.name]);
    reset();
    return doc;
  };

  it('puts the work of the sample on the finished scan once Apply anyway is chosen', async () => {
    const doc = await besideOther();
    const b = await app();
    await b.open(() => {});
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(false);
    expect(b.toasts.at(-1)).toContain("This session's scan couldn't be fully verified");
    expect(b.work.measure.getMeasurements()).toEqual([]);
    expect(await runImport(sessionFile(doc), { skipScanConfirm: true }, b.io)).toBe(true);
    await settled();
    expectPlaced(b, b.sceneOrigin(), '', false);
    expect(heldSessionWork()).toBeNull();
    expect(b.toasts.join(' ')).not.toContain('waiting for');
    expect(viewsAt(b, b.sceneOrigin())).toEqual([[P1, P2]]);
    expect(b.toasts.join(' ')).toContain('1 measurement, 1 annotation and 1 saved view go on “big.las” once it is confirmed as the same file.');
  });

  it('keeps the work held when the file is not confirmed as the same one', async () => {
    const doc = await besideOther();
    const b = await app();
    await b.open(() => {});
    b.confirm.mockResolvedValue(false);
    expect(await runImport(sessionFile(doc), { skipScanConfirm: true }, b.io)).toBe(true);
    await settled();
    expect(b.work.measure.getMeasurements()).toEqual([]);
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['m']);
  });
});

describe('the stored copy of held work', () => {
  const viewOnly = (a: App) => (o: V3): void => { a.bookmarks.add({ pose: { position: sub(P2, o), target: sub(P1, o) } as StoredView['pose'] }); a.cancel(); };

  it.each<[string, (a: App) => (o: V3) => void]>([['with its measurement and note', (a) => (o) => { place(a, o); a.cancel(); }], ['alone', viewOnly]])(
    'holds a saved view %s', async (_what, during) => {
      const a = await app();
      await a.open(during(a));
      const held = heldSessionWork()!;
      expect(held.views).toHaveLength(1);
      const back = heldWorkFromSession(sessionModule.parseSession(heldWorkToJson(held)))!;
      expect(back.views).toEqual(held.views);
      expect(back.layers.map((l) => l.layerId)).toEqual(held.layers.map((l) => l.layerId));
      expect(back.measurements.map((m) => m.id)).toEqual(held.measurements.map((m) => m.id));
    });

  it('puts a view held alone back on its scan after a page reload', async () => {
    const a = await app();
    await a.open(viewOnly(a));
    const json = heldWorkToJson(heldSessionWork()!);
    reset();
    const b = await app();
    expect(await storedHeldWorkMatchesOpen(json, b.io)).toBe(false);
    await b.open(() => {});
    expect(await storedHeldWorkMatchesOpen(json, b.io)).toBe(true);
    expect(await restoreStoredHeldWork(json, b.io)).toEqual({ placed: 1, rest: null });
    expect(b.views().map((v) => add(v.pose.target, b.sceneOrigin()))).toEqual([P1]);
  });

  it('puts a view of a static layer back on that layer', async () => {
    const layer = { layerId: 'saved', sourceName: OTHER.name, sourceOrigin: OTHER.origin, sourceToProject: [0, 0, 0] as V3, upAxis: 'z' as const };
    const b = await app({ statics: [OTHER] });
    const live = b.io.liveLayers!()[0]!;
    const view = { name: 'V', camera: { position: [5, 6, 7], target: [1, 2, 3] } } as unknown as Doc['views'][number];
    const json = heldWorkToJson({ upAxis: 'z', projectOrigin: OTHER.origin, layers: [{ ...layer, sourceFingerprint: live.fingerprint }], measurements: [], annotations: [], views: [{ layerId: 'saved', view }] });
    expect(await storedHeldWorkMatchesOpen(json, b.io)).toBe(true);
    expect(await restoreStoredHeldWork(json, b.io)).toEqual({ placed: 1, rest: null });
    expect(b.views().map((v) => v.pose.target)).toEqual([[1, 2, 3]]);
  });
});

describe('views added to the saved-view list', () => {
  const view = (name: string): Doc['views'][number] => ({ name, camera: { position: [0, 0, 1], target: [0, 0, 0] } }) as unknown as Doc['views'][number];
  const names = (list: string[], more: string[]): string[] => withSavedViews(list.map((name) => ({ name, pose: view(name).camera })), more.map(view)).map((v) => v.name);

  it('take the first free number of their name', () => {
    expect(names(['A', 'A (3)'], ['A', 'B', 'A', 'A (2)', 'A (2)', 'A', 'B']))
      .toEqual(['A', 'A (3)', 'A (2)', 'B', 'A (4)', 'A (2) (2)', 'A (2) (3)', 'A (5)', 'B (2)']);
  });

  it('read each listed name once, however many share a name', () => {
    let reads = 0;
    const listed = { pose: view('A').camera, get name() { reads++; return 'A'; } };
    const out = withSavedViews([listed], Array.from({ length: 200 }, () => view('A')));
    expect(reads).toBe(1);
    expect(new Set(out.map((v) => v.name)).size).toBe(201);
    expect(out.at(-1)!.name).toBe('A (201)');
  });
});

describe('a session saved beside a static layer after the build ended', () => {
  const staticWork = (a: App): void => {
    a.work.measure.getMeasurements().push({ id: 'old', kind: 'distance', name: 'D', closed: false, points: [[1, 2, 3], [4, 5, 6]] } as unknown as Measurement);
    a.work.annotate.getAnnotations().push({ id: 'oldNote', title: 'N', note: '', type: 'note', createdAt: 1, updatedAt: 1, layerId: OTHER.name, localPosition: { x: 1, y: 2, z: 3 } } as unknown as Annotation);
  };
  const saved = async (end: (a: App) => Error | void): Promise<Doc> => {
    const a = await app({ statics: [OTHER] });
    staticWork(a);
    await a.open((o) => { place(a, o); return end(a); });
    const doc = { ...a.save(), crs: { epsg: 2263, name: 'NAD83 / New York Long Island (ftUS)', kind: 'projected', linearUnit: 'us-survey-foot', linearUnitToMetres: 1200 / 3937, source: 'user-override', confidence: 'user-confirmed', userConfirmed: true } } as unknown as Doc;
    reset();
    return doc;
  };
  const ends: Array<[string, (a: App) => Error | void]> = [['Cancel', (a) => { a.cancel(); }], ['a failed build', () => new Error('bad chunk')]];

  it.each(ends)('after %s, puts only the streamed scan\'s work on it and keeps the rest for its own scan', async (_what, end) => {
    const doc = await saved(end);
    const b = await app();
    const override = vi.fn(() => null);
    const applied = vi.fn();
    Object.assign(b.io, { setCrsOverride: override, applyViewState: applied });
    await b.open(() => {});
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
    await settled();
    expect(b.work.measure.getMeasurements().map((m) => m.id)).toEqual(['m']);
    expect(b.work.annotate.getAnnotations().map((n) => n.id)).toEqual(['a']);
    expectPlaced(b, b.sceneOrigin(), '', false);
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['old']);
    expect(heldSessionWork()?.annotations.map((n) => n.id)).toEqual(['oldNote']);
    // The coordinate system and display of the file are those of the other scan.
    expect(override).not.toHaveBeenCalled();
    expect(applied).not.toHaveBeenCalled();
    // Only the scan that is not open is waited for, and nothing is promised that a save cannot do.
    const said = b.toasts.find((t) => t.includes('waiting for'))!;
    expect(said).toContain('(“other.las”)');
    expect(said).not.toContain('Saving the session keeps');
  });

  it('keeps the other scan\'s saved view for that scan, and leaves the views of the open scan alone', async () => {
    const a = await app({ statics: [OTHER] });
    staticWork(a);
    a.bookmarks.add({ pose: { position: [5, 6, 7], target: [1, 2, 3] } as StoredView['pose'] });
    await a.open((o) => {
      a.work.measure.getMeasurements().push({ id: 'm', kind: 'distance', name: 'D', closed: false, points: [sub(P1, o), sub(P2, o)], ...pickMarks(a, a.viewer.streamingCloud) } as Measurement);
      a.cancel();
    });
    const doc = a.save();
    reset();
    const b = await app();
    await b.open(() => {});
    b.bookmarks.add({ pose: { position: [9, 9, 9], target: [8, 8, 8] } as StoredView['pose'] });
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
    await settled();
    expect(b.work.measure.getMeasurements().map((m) => m.id)).toEqual(['m']);
    expect(b.views().map((v) => v.pose.target)).toEqual([[8, 8, 8]]);
    expect(b.toasts.some((t) => t.includes('3 items are waiting for their scans (“other.las”)'))).toBe(true);
    // The view goes back with the other work when its scan opens.
    await b.openStatic(OTHER);
    await settled();
    const at = b.views().map((v) => add(v.pose.target, b.sceneOrigin()));
    expect(at).toContainEqual(add([1, 2, 3], OTHER.origin));
    expect(heldSessionWork()).toBeNull();
  });

  it.each<[string, boolean]>([['saved during the build and imported on the finished scan', true], ['saved on the finished scan and imported on the preview', false]])(
    'applies the views of the open streamed scan when %s', async (_what, early) => {
      const a = await app({ statics: [OTHER] });
      let doc!: Doc;
      await a.open((o) => { place(a, o); doc = a.save(); });
      if (!early) doc = a.save();
      reset();
      const b = await app();
      const load = async (): Promise<void> => { expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true); };
      await b.open(async () => { if (!early) await load(); });
      if (early) await load();
      await settled();
      expect(viewsAt(b, b.sceneOrigin())).toEqual([[P1, P2]]);
      expect(heldSessionWork()).toBeNull();
      expect(b.toasts.join(' ')).not.toMatch(/were not applied|waiting for/);
    });

  it('puts a view held after Cancel and saved over another scan back on the streamed scan', async () => {
    const a = await app();
    await a.open((o) => { place(a, o); a.cancel(); });
    await a.openStatic(OTHER);
    staticWork(a);
    a.bookmarks.add({ pose: { position: [5, 6, 7], target: [1, 2, 3] } as StoredView['pose'] });
    const doc = a.save();
    reset();
    const b = await app();
    await b.open(() => {});
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
    await settled();
    expect(b.views().map((v) => add(v.pose.target, b.sceneOrigin()))).toEqual([P1]);
    expect(heldSessionWork()?.views?.map((v) => v.view.camera.target)).toEqual([[1, 2, 3]]);
  });

  it.each<[string, boolean]>([['imported on one of them', false], ['imported with no scan open, before one opens', true]])(
    'keeps the views of two streamed files, each for its own, %s', async (_what, first) => {
      const a = await app();
      await a.open((o) => { place(a, o); a.cancel(); });
      await a.open((o) => { place(a, o, '2'); a.cancel(); }, lasBytes(50_000), 'second.las');
      const doc = a.save();
      expect(doc.views).toHaveLength(2);
      reset();
      const b = await app();
      if (!first) await b.open(() => {});
      expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
      if (first) expect(b.toasts.at(-1)).toContain('2 measurements, 2 annotations and 2 saved views wait for “big.las” and “second.las”: open each to place them.');
      if (first) await b.open(() => {});
      await settled();
      expect(b.views().map((v) => add(v.pose.target, b.sceneOrigin()))).toEqual([P1]);
      const held = heldSessionWork()!;
      expect(held.measurements.map((m) => m.id)).toEqual(['m2']);
      expect(held.views?.map((v) => held.layers.find((l) => l.layerId === v.layerId)?.sourceName)).toEqual(['second.las']);
      expect(b.toasts.join(' ')).not.toContain('was cleared');
    });

  describe('a scan placed in X and Y only', () => {
    /** The work of the static layer and one view of it, in a frame 10 m below its file origin. */
    const planOnly = async (): Promise<Doc> => {
      const a = await app({ statics: [OTHER] });
      staticWork(a);
      a.bookmarks.add({ pose: { position: [5, 6, 7], target: [1, 2, 3] } as StoredView['pose'] });
      await a.open((o) => { a.work.measure.getMeasurements().push({ id: 'm', kind: 'distance', name: 'D', closed: false, points: [sub(P1, o), sub(P2, o)], ...pickMarks(a, a.viewer.streamingCloud) } as Measurement); a.cancel(); });
      const doc = a.save();
      const f = doc.projectFrame!;
      const P: V3 = [f.projectOrigin[0], f.projectOrigin[1], 0];
      reset();
      return {
        ...doc, origin: P,
        projectFrame: { projectOrigin: P, layers: f.layers.map((l) => (l.sourceName === NAME ? { ...l, sourceToProject: sub(l.sourceOrigin, P) } : l)) },
      } as Doc;
    };
    const expectBack = (b: App): void => {
      const at = add([1, 2, 3], OTHER.origin);
      expect(add(b.work.measure.getMeasurements().find((m) => m.id === 'old')!.points[0]!, b.sceneOrigin())).toEqual(at);
      expect(b.views().map((v) => add(v.pose.target, b.sceneOrigin()))).toEqual([at]);
      expect(heldSessionWork()?.views ?? []).toEqual([]);
    };

    it('gets its waiting view back at the height of its measurement', async () => {
      const b = await app();
      const doc = await planOnly();
      await b.open(() => {});
      expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
      await settled();
      await b.openStatic(OTHER);
      await settled();
      expectBack(b);
    });

    it('gets it back at that height from a session saved while it waited', async () => {
      const doc = await planOnly();
      const b = await app();
      await b.open(() => {});
      expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
      await settled();
      const work = heldSessionWork()!;
      reset();
      // Another static layer, so the held work has a frame to be written in.
      const c = await app({ statics: [{ id: 's3', name: 'third.las', origin: [399000, 5199000, 40] }] });
      holdSessionWork(work);
      const again = c.save();
      expect(again.views.map((v) => v.layerId)).toEqual([work.layers[0]!.layerId]);
      reset();
      const d = await app({ statics: [OTHER] });
      expect(await runImport(sessionFile(again), {}, d.io)).toBe(true);
      await settled();
      expectBack(d);
    });
  });

  it('keeps a view of a file that is open twice with the record it names', async () => {
    const a = await app({ statics: [OTHER, { ...OTHER, id: 's2' }] });
    const id = a.identity.stableIdFor('s1')!;
    staticWork(a);
    const doc = a.save();
    const view = { name: 'V', camera: { position: [5, 6, 7], target: [1, 2, 3] }, layerId: id } as unknown as Doc['views'][number];
    expect(await runImport(sessionFile({ ...doc, views: [view] }), {}, a.io)).toBe(true);
    const held = heldSessionWork()!;
    expect(held.views).toHaveLength(1);
    expect(held.layers.map((l) => l.layerId)).toContain(held.views![0]!.layerId);
    expect(a.toasts.at(-1)).toContain(' 1 item names a scan that more than one open scan matches, so it was not placed. Saving the session keeps it.');
    expect(a.toasts.at(-1)).not.toContain('waiting for');
  });

  it('after Cancel, reads back on the static layer where it was', async () => {
    const doc = await saved((a) => { a.cancel(); });
    expect(savedAt(doc, 'old')).toEqual([add([1, 2, 3], OTHER.origin), add([4, 5, 6], OTHER.origin)]);
    const b = await app({ statics: [OTHER] });
    expect(await runImport(sessionFile({ ...doc, crs: undefined } as Doc), {}, b.io)).toBe(true);
    expect(b.work.measure.getMeasurements().map((m) => [m.id, m.points])).toEqual([['old', [[1, 2, 3], [4, 5, 6]]]]);
    expect(savedAt(b.save(), 'old')).toEqual(savedAt(doc, 'old'));
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['m']);
  });

  it('leaves out a measurement with points on both scans, and says so', async () => {
    const a = await app({ statics: [OTHER] });
    await a.open((o) => {
      const ids = [a.work.measure.layerOf(a.clouds.get('s1'))!, a.work.measure.layerOf(a.viewer.streamingCloud)!];
      a.work.measure.getMeasurements().push({ id: 'both', kind: 'distance', name: 'D', closed: false, points: [[10, 20, 3], sub(P1, o)], pickLayers: ids } as unknown as Measurement);
    });
    const doc = a.save();
    expect(doc.measurements).toEqual([]);
    expect(a.toasts).toContain('withheld: 1 measurement left out of the session: it has points on “big.las” and on another open scan, and the two are not placed in one frame.');
  });
});

describe('the saved views, the camera and the clip box of a session', () => {
  const THIRD: StaticLayer = { id: 's3', name: 'third.las', origin: [401200, 5198500, 30] };
  const SAMPLE: V3 = [399990, 5199990, 50];
  type Scene = { readonly statics: StaticLayer[]; readonly as: 'preview' | 'finished' | 'sample' };
  const scenes: Array<[string, Scene]> = [
    ['the finished scan alone', { statics: [], as: 'finished' }],
    ['the preview alone', { statics: [], as: 'preview' }],
    ['the finished scan beside a layer', { statics: [OTHER], as: 'finished' }],
    ['the preview beside a layer', { statics: [OTHER], as: 'preview' }],
    ['the finished scan beside another layer', { statics: [THIRD], as: 'finished' }],
    ['the finished scan beside two layers', { statics: [THIRD, OTHER], as: 'finished' }],
    ['the sample alone', { statics: [], as: 'sample' }],
    ['the sample beside a layer', { statics: [OTHER], as: 'sample' }],
    ['the sample beside another layer', { statics: [THIRD], as: 'sample' }],
  ];
  /** Open `scene` and run `then` with the origin the streamed file is drawn from. */
  const inScene = async (scene: Scene, then: (a: App, o: V3) => Promise<void>, sampleOrigin?: V3): Promise<App> => {
    const a = await app({ statics: scene.statics, ...(sampleOrigin ? { sampleOrigin } : {}) });
    // The open reports what a build throws, so a failed check on the preview is kept and thrown after it.
    let failed: unknown = null;
    await a.open(async (o) => { if (scene.as === 'preview') await then(a, o).catch((e: unknown) => { failed = e; }); return scene.as === 'sample' ? quota() : undefined; });
    if (failed) throw failed;
    if (scene.as === 'finished') await then(a, a.viewer.streamingCloud!.renderOrigin);
    if (scene.as === 'sample') await then(a, a.sceneOrigin());
    return a;
  };
  const box = (o: V3): ViewStateBundle['clip'] => ({ box: { min: sub(P1, o), max: sub(P2, o) }, mode: 'keep-inside', enabled: true });
  const camera = (o: V3): StoredView['pose'] => ({ position: sub(P2, o), target: sub(P1, o) } as StoredView['pose']);
  /** Save with a view, the camera and the clip box on the streamed file, and work on it when `work`. */
  const savedOn = async (scene: Scene, work: boolean): Promise<Doc> => {
    let doc!: Doc;
    await inScene(scene, async (a, o) => {
      if (work) place(a, o); else a.bookmarks.add({ pose: camera(o) });
      a.views().at(-1)!.state = { clip: box(o) };
      a.live.state = { camera: camera(o), clip: box(o) };
      doc = a.save();
    });
    reset();
    return doc;
  };
  /** The file as v0.7.2 writes it: no record of the streamed scan, no origin of it, and no work that names it. */
  const asV072 = (doc: Doc): Doc => {
    const { streamOrigin: _o, ...scanSummary } = doc.scanSummary! as unknown as Record<string, unknown>;
    const layers = doc.projectFrame?.layers.filter((l) => !l.layerId.startsWith('preview-')) ?? [];
    const on = (x: { owner?: WorkOwnership }): boolean => !x.owner || layers.some((l) => l.layerId === x.owner!.layerId);
    return { ...doc, scanSummary, projectFrame: layers.length > 1 ? { ...doc.projectFrame, layers } : undefined, measurements: doc.measurements.filter(on), annotations: doc.annotations.filter(on) } as unknown as Doc;
  };
  /** The file as this version wrote it before it recorded the origin of the streamed scan. */
  const withoutOrigin = (doc: Doc): Doc => {
    const { streamOrigin: _o, ...scanSummary } = doc.scanSummary! as unknown as Record<string, unknown>;
    return { ...doc, scanSummary } as unknown as Doc;
  };
  const near = (got: readonly number[], want: V3): void => { got.forEach((c, k) => expect(c).toBeCloseTo(want[k]!, 6)); };
  const expectOnFile = async (doc: Doc, scene: Scene, sampleOrigin?: V3): Promise<void> => {
    await inScene(scene, async (b, o) => {
      expect(await runImport(sessionFile(doc), { skipScanConfirm: true }, b.io)).toBe(true);
      if (scene.as !== 'preview') await settled();
      const at = (p: readonly number[]): V3 => add(p, o);
      expect(b.views()).toHaveLength(1);
      const [view] = b.views();
      near(at(view!.pose.target), P1);
      near(at(view!.pose.position), P2);
      near(at(view!.state!.clip!.box.min), P1);
      near(at(b.live.applied!.camera!.target), P1);
      near(at(b.live.applied!.clip!.box.min), P1);
      near(at(b.live.applied!.clip!.box.max), P2);
      const placed = b.work.measure.getMeasurements();
      if (!doc.projectFrame) expect(placed).toHaveLength(doc.measurements.length);
      for (const m of placed) m.points.forEach((p, i) => near(at(p), [P1, P2][i]!));
      for (const n of b.work.annotate.getAnnotations()) near(at([n.localPosition.x, n.localPosition.y, n.localPosition.z]), P1);
      const again = b.save();
      for (const m of placed) savedAt(again, m.id).forEach((p, i) => near(p, [P1, P2][i]!));
    }, sampleOrigin);
  };

  describe.each(scenes)('saved on %s', (_from, from) => {
    it.each(scenes)('are at their survey position on %s', async (_to, to) => {
      const doc = await savedOn(from, true);
      await expectOnFile(doc, to, SAMPLE);
      reset();
      await expectOnFile(doc, to);
      reset();
      await expectOnFile(withoutOrigin(doc), to);
      reset();
      const only = await savedOn(from, false);
      await expectOnFile(only, to);
      reset();
      await expectOnFile(asV072(doc), to);
    });
  });

  /** A view of the static layer `s1` at survey position P1 + 10. */
  const AT: V3 = [P1[0] - 990, P1[1] - 1010, 20];
  const viewOnLayer = (a: App): void => { a.bookmarks.add({ pose: { position: sub(AT, OTHER.origin), target: sub(AT, OTHER.origin) } as StoredView['pose'] }); };
  const heldAt = (): Array<[string, V3]> => (heldSessionWork()?.views ?? []).map((v) => {
    const r = heldSessionWork()!.layers.find((l) => l.layerId === v.layerId)!;
    return [r.sourceName, add(v.view.camera.target, r.sourceOrigin)];
  });

  it('keeps a view of the static layer apart from the views of the scan streamed beside it', async () => {
    const a = await app({ statics: [OTHER] });
    viewOnLayer(a);
    await a.open((o) => { a.bookmarks.add({ pose: camera(o) }); });
    const doc = a.save();
    reset();
    const b = await app({ statics: [THIRD, OTHER] });
    await b.open(() => {});
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
    await settled();
    expect(viewsAt(b, THIRD.origin)[0]![0]).toEqual(AT);
    expect(viewsAt(b, b.viewer.streamingCloud!.renderOrigin)[1]).toEqual([P1, P2]);
    reset();
    // With the static layer closed, its view waits for it.
    const c = await app();
    await c.open(() => {});
    expect(await runImport(sessionFile(doc), {}, c.io)).toBe(true);
    await settled();
    expect(viewsAt(c, c.sceneOrigin())).toEqual([[P1, P2]]);
    expect(heldAt()).toEqual([[OTHER.name, AT]]);
  });

  it.each<[string, (a: App) => Error | void, StaticLayer | null]>([
    ['after Cancel', (a) => { a.cancel(); }, null], ['with a sample in its place', () => quota(), null], ['after another static layer opened', () => {}, THIRD],
  ])('of a scan streamed beside a layer go back on it when saved %s', async (_what, end, after) => {
    const a = await app({ statics: [OTHER] });
    viewOnLayer(a);
    await a.open((o) => { a.bookmarks.add({ pose: camera(o) }); return end(a); });
    if (after) await a.openStatic(after);
    expect(a.viewer.streamingCloud).toBeNull();
    const doc = a.save();
    reset();
    const b = await app({ statics: [THIRD, OTHER] });
    await b.open(() => {});
    expect(await runImport(sessionFile(doc), { skipScanConfirm: true }, b.io)).toBe(true);
    await settled();
    const o = b.viewer.streamingCloud!.renderOrigin;
    expect(b.views().map((v) => add(v.pose.target, v.name === 'View 1' ? THIRD.origin : o))).toEqual(end(b) ? expect.arrayContaining([P1]) : [AT, P1]);
    expect(heldSessionWork()).toBeNull();
  });

  it('of a streamed scan wait for it when only the static layer is open', async () => {
    const doc = await savedOn({ statics: [OTHER], as: 'finished' }, false);
    const b = await app({ statics: [OTHER] });
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
    expect(b.views()).toEqual([]);
    expect(heldAt()).toEqual([[NAME, P1]]);
    expect(b.toasts.at(-1)).toContain('1 saved view waits for “big.las”: open it to place it.');
    await b.open(() => {});
    await settled();
    expect(viewsAt(b, b.viewer.streamingCloud!.renderOrigin)).toEqual([[P1, P2]]);
  });

  it('of two scans streamed one after the other beside a layer each go on their own', async () => {
    const a = await app({ statics: [OTHER] });
    await a.open((o) => { a.bookmarks.add({ pose: camera(o) }); });
    await a.open(() => {}, SECOND, 'second.las');
    const at: V3 = [P1[0] + 5, P1[1], P1[2]];
    a.bookmarks.add({ pose: { position: P2, target: sub(at, a.viewer.streamingCloud!.renderOrigin) } as StoredView['pose'] });
    const doc = a.save();
    reset();
    const b = await app();
    await b.open(() => {}, SECOND, 'second.las');
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
    await settled();
    expect(b.views().map((v) => add(v.pose.target, b.sceneOrigin()))).toEqual([at]);
    expect(heldAt()).toEqual([[NAME, P1]]);
  });

  it('of a static scan of the same name and another point count are not taken for those of the streamed one', async () => {
    const saved = await savedOn({ statics: [OTHER], as: 'finished' }, true);
    const frame = saved.projectFrame!;
    const { streamOrigin: _o, contentFingerprint: _c, ...summary } = saved.scanSummary!;
    const origin: V3 = [399500, 5199500, 20];
    const key = fingerprintKey({ fileName: NAME, sourcePoints: 1234, width: 10, depth: 10, height: 2, origin });
    const doc = {
      ...saved, scanSummary: { ...summary, sourcePoints: 1234, width: 10, depth: 10, height: 2, boundsMin: origin },
      projectFrame: { ...frame, layers: [...frame.layers, { ...frame.layers[0]!, layerId: 'twin', sourceName: NAME, sourceFingerprint: key, contentFingerprint: undefined, sourceOrigin: origin, sourceToProject: sub(origin, frame.projectOrigin) }] },
    } as unknown as Doc;
    const b = await app();
    await b.open(() => {});
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
    await settled();
    expect(b.live.applied).toBeNull();
    expect(b.views()).toEqual([]);
    expect(b.work.measure.getMeasurements().map((m) => m.id)).toEqual(['m']);
    expect(heldAt().map(([name]) => name)).toEqual([NAME]);
  });

  it('still waiting for another streamed scan are counted when the rest goes on its own', async () => {
    const a = await app();
    await a.open((o) => { place(a, o); a.cancel(); });
    await a.open((o) => { a.bookmarks.add({ pose: camera(o) }); a.cancel(); }, SECOND, 'second.las');
    await a.open(() => {});
    await settled();
    expect(heldAt()).toEqual([['second.las', P1]]);
    expect(a.toasts.at(-1)).toMatch(/^Put back 1 measurement, 1 annotation and 1 saved view on .* 1 item is still waiting for another scan\.$/);
  });

  it('still waiting for a streamed scan are counted when the rest goes on its static layer', async () => {
    const a = await app();
    await a.open((o) => { a.bookmarks.add({ pose: camera(o) }); a.cancel(); });
    const { views } = heldSessionWork()!;
    await a.openStatic(OTHER);
    a.work.measure.getMeasurements().push({ id: 'old', kind: 'distance', name: 'D', closed: false, points: [[1, 2, 3], [4, 5, 6]] } as unknown as Measurement);
    const doc = a.save();
    reset();
    const b = await app();
    holdSessionWork({ ...heldWorkFromSession(doc)!, views });
    await b.openStatic(OTHER);
    await settled();
    expect(heldAt()).toEqual([[NAME, P1]]);
    expect(b.toasts.at(-1)).toMatch(/^Restored 1 measurement and 0 annotations .* 1 item is still waiting for another scan\.$/);
  });
});

describe('the tools open on the preview', () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  beforeAll(() => {
    for (const k of ['document', 'window', 'HTMLInputElement', 'HTMLAnchorElement', 'HTMLTextAreaElement', 'ResizeObserver']) kept[k] = g[k];
    installFakeDom({ ns: true, textarea: true, docListeners: true });
    Object.assign(g.document as object, { body: new FakeEl('body'), querySelector: () => null, contains: () => true, activeElement: null });
    g.window = { innerWidth: 1280, innerHeight: 800, requestIdleCallback: () => 1, addEventListener: () => {}, removeEventListener: () => {}, setTimeout, clearTimeout };
  });
  afterAll(() => { for (const [k, v] of Object.entries(kept)) g[k] = v; });

  async function withCard(opts: AppOptions = {}) {
    const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
    const { streamedAnnotationGeoref } = await import('../src/render/annotate/pickGeoref');
    const annotate = new AnnotationController();
    await annotate.ensureEditor();
    const a = await app({ ...opts, annotate });
    const card = annotate.editorElement as unknown as FakeEl;
    const one = (cls: string): FakeEl => card.querySelectorAll(cls)[0]! as unknown as FakeEl;
    return {
      a, annotate,
      shown: () => !card.classList.contains('olv-hidden'),
      save: () => { one('.olv-anno-editor-save').click(); },
      edit: () => { one('.olv-anno-chip-warning').click(); },
      /** Click the preview with the annotation tool. */
      click: (o: V3) => {
        const l = sub(P1, o);
        const local = { x: l[0], y: l[1], z: l[2] };
        annotate.beginDraft(local, 0, 0, undefined, streamedAnnotationGeoref(local, a.viewer.streamingCloud as never));
      },
      at: (o: V3) => annotate.getAnnotations().map((n) => add([n.localPosition.x, n.localPosition.y, n.localPosition.z], o)),
    };
  }

  it('a note open in the card goes to the sample', async () => {
    const t: Awaited<ReturnType<typeof withCard>> = await withCard({ sampleOrigin: [398750.5, 5201200.25, 12.75], duringSample: () => { if (t.shown()) t.save(); } });
    await t.a.open((o) => { t.click(o); t.edit(); return quota(); });
    expect(t.at(t.a.sceneOrigin())).toEqual([P1]);
    expect(t.annotate.getAnnotations()[0]!.type).toBe('warning');
    expect(t.annotate.getAnnotations()[0]!.owner?.layerId).toBe(t.a.identity.stableIdFor(t.a.active()!));
    expect(t.shown()).toBe(false);
  });

  it('a note open in the card is held and counted after Cancel', async () => {
    const t = await withCard();
    await t.a.open((o) => { t.click(o); t.edit(); t.a.cancel(); });
    expect(t.shown()).toBe(false);
    expect(t.a.toasts).toEqual([expect.stringMatching(/^1 annotation placed on the preview of “big\.las” is kept\./)]);
    expect(heldSessionWork()?.annotations).toHaveLength(1);
  });

  it('a card nothing was typed in is closed with nothing held', async () => {
    const t = await withCard();
    await t.a.open((o) => { t.click(o); t.a.cancel(); });
    expect(t.shown()).toBe(false);
    expect(t.a.toasts).toEqual([]);
    expect(heldSessionWork()).toBeNull();
  });

  it('a card open on a static layer beside the preview stays open', async () => {
    const t = await withCard({ statics: [OTHER] });
    await t.a.open(() => {
      t.annotate.beginDraft({ x: 1, y: 2, z: 3 }, 0, 0, undefined, { worldPosition: { x: 399001, y: 5199002, z: 13 }, layerId: 'other.las', pickedCloud: t.a.clouds.get('s1') });
      t.edit();
      t.a.cancel();
    });
    expect(t.shown()).toBe(true);
    t.save();
    expect(t.annotate.getAnnotations()).toHaveLength(1);
  });

  it('undo does not bring back a note deleted on the preview', async () => {
    const t = await withCard({ statics: [OTHER] });
    await t.a.open((o) => {
      t.click(o); t.edit(); t.save();
      t.annotate.remove(t.annotate.getAnnotations()[0]!.id);
      t.a.cancel();
    });
    expect(t.annotate.canUndo).toBe(false);
  });

  async function measuring(kind: 'volume' | 'area' | 'distance', statics: StaticLayer[]) {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
    measure.setContext({ worldUp: [0, 0, 1], origin: null });
    measure.setCrsKnown(true);
    measure.setUnitToMetres(1);
    const a = await app({ statics, measure });
    measure.setActive(true);
    measure.setKind(kind);
    return { a, measure };
  }
  const RING: V3[] = [P1, [P1[0] + 8, P1[1], P1[2]], [P1[0] + 8, P1[1] + 8, P1[2]], [P1[0], P1[1] + 8, P1[2]]];

  it('beside two static layers, a volume drawn on the preview is held with the rest', async () => {
    const { a, measure } = await measuring('volume', [OTHER, { id: 's2', name: 'third.las', origin: [399100, 5199100, 12] }]);
    await a.open((o) => { for (const p of RING) measure.addPoint(sub(p, o), a.viewer.streamingCloud); measure.finishCurrent(); a.cancel(); });
    expect(measure.getMeasurements()).toEqual([]);
    expect(heldSessionWork()?.measurements.map((m) => m.kind)).toEqual(['volume']);
    expect(a.toasts[0]).toMatch(/^1 measurement placed on the preview/);
  });

  it('beside two static layers, a volume drawn on the preview goes to the sample at its survey coordinates', async () => {
    const { a, measure } = await measuring('volume', [OTHER, { id: 's2', name: 'third.las', origin: [399100, 5199100, 12] }]);
    await a.open((o) => { for (const p of RING) measure.addPoint(sub(p, o), a.viewer.streamingCloud); measure.finishCurrent(); return quota(); });
    const m = measure.getMeasurements()[0]!;
    expect(m.owner?.layerId).toBe(a.identity.stableIdFor(a.active()!));
    expect(m.points.map((p) => add(p, OTHER.origin))).toEqual(RING);
  });

  it('a lasso volume made from the streamed points alone is the streamed scan\'s, on the preview and after it', async () => {
    const { a, measure } = await measuring('distance', [OTHER]);
    const lasso = (o: V3): unknown => measure.addLassoVolumeMeasurement({ polygon: RING.map((p) => sub(p, o)), volume: { cut: 1 } as never, residentOnly: true, stream: a.viewer.streamingCloud });
    await a.open((o) => { lasso(o); });
    lasso(a.viewer.streamingCloud!.renderOrigin);
    const doc = a.save();
    expect(doc.measurements).toHaveLength(2);
    for (const m of doc.measurements) expect(savedAt(doc, m.id)).toEqual(RING);
  });

  it('a shape still being drawn on the preview is finished and held', async () => {
    const { a, measure } = await measuring('area', []);
    await a.open((o) => { for (const p of RING) measure.addPoint(sub(p, o), a.viewer.streamingCloud); a.cancel(); });
    expect(measure.drafting).toBe(false);
    expect(heldSessionWork()?.measurements.map((m) => m.kind)).toEqual(['area']);
  });

  it('Undo does not bring back a measurement deleted on the preview once the preview has ended', async () => {
    const { a, measure } = await measuring('distance', []);
    let removed: ReturnType<typeof measure.removeMeasurement> = null;
    await a.open((o) => {
      measure.addPoint(sub(P1, o), a.viewer.streamingCloud); measure.addPoint(sub(P2, o), a.viewer.streamingCloud);
      removed = measure.removeMeasurement(measure.getMeasurements()[0]!.id);
      // A draft cleared with Esc is not brought back either.
      measure.addPoint(sub(P1, o), a.viewer.streamingCloud);
      expect(measure.dropDraft()).toBe(true);
      a.cancel();
    });
    expect(removed).not.toBeNull();
    expect(measure.restoreMeasurement(removed!)).toBe(false);
    measure.undoLastPoint();
    expect(measure.drafting).toBe(false);
    expect(measure.getMeasurements()).toEqual([]);
  });

  it('a lasso volume on the streamed points keeps its figure through a saved session', async () => {
    const { a, measure } = await measuring('distance', [OTHER]);
    const volume = { cut: 5, fill: 8, net: 3, referenceZ: 1, footprintArea: 64, pointsInPolygon: 640, densityNative: 10, confidence: 'medium' };
    await a.open((o) => { measure.addLassoVolumeMeasurement({ polygon: RING.map((p) => sub(p, o)), volume: volume as never, residentOnly: true, stream: a.viewer.streamingCloud }); });
    const doc = a.save();
    expect(doc.measurements[0]!.volume).toMatchObject({ cut: 5, fill: 8, net: 3 });
    for (const statics of [[OTHER], []]) {
      reset();
      const b = await measuring('distance', statics);
      await b.a.open(() => {});
      expect(await runImport(sessionFile(doc), {}, b.a.io)).toBe(true);
      await settled();
      const m = b.measure.getMeasurements()[0]!;
      expect(m.derivedWithheld).toBeUndefined();
      expect(m.volume).toMatchObject({ cut: 5, fill: 8, net: 3 });
    }
  });

  it('a lasso result on the streamed points reads as its saved row does, beside a layer held at a coarse step', async () => {
    const { float32SourceOf, positionStepsResolver, stepLayersOf } = await import('../src/app/measurementPositionSteps');
    const { a, measure } = await measuring('distance', [OTHER]);
    // The static layer's file stores 32-bit coordinates 0.5 m apart.
    Object.assign(a.clouds.get('s1')!, { metadata: { sourceFloat32: { step: [0.5, 0.5, 0.5], scale: [1, 1, 1], offset: [0, 0, 0] } } });
    measure.setPositionStepResolver((m) => positionStepsResolver(
      stepLayersOf({ clouds: () => a.viewer.clouds(), cloud: (id) => a.clouds.get(id) as never, projectOffset: () => null }, a.identity.stableIdFor),
      float32SourceOf(null, a.viewer.streamingCloud as never),
    )(m));
    const volume = { cut: 5, fill: 8, net: 3, referenceZ: 1, footprintArea: 64, pointsInPolygon: 640, densityNative: 10, confidence: 'medium' } as never;
    let onStatic: string | null = null, onStream: string | null = null, row = '';
    await a.open((o) => {
      const polygon = RING.map((p) => sub(p, o)), stream = a.viewer.streamingCloud;
      onStatic = measure.lassoUnresolved(polygon, volume);
      onStream = measure.lassoUnresolved(polygon, volume, stream);
      measure.addLassoVolumeMeasurement({ polygon, volume, residentOnly: true, stream });
      row = measure.getSummaries()[0]!.value;
    });
    // A result on the static layer's points is withheld at that layer's step.
    expect(onStatic).toMatch(/^not resolved: this file stores 32-bit coordinates/);
    expect(row).toMatch(/net 3\.0000 m³ fill/);
    expect(onStream).toBeNull();
  });

  it('a box drawn on the preview beside a static layer becomes the clip once the index completes', async () => {
    const { createClipFlowFromShell } = await import('../src/app/clipFlow');
    const a = await app({ statics: [OTHER] });
    let corners: V3[] = [];
    await a.open((o) => {
      corners = [sub(P1, o), sub(P2, o)];
      a.work.measure.getMeasurements().push({ id: 'box', kind: 'box', name: 'Box 1', closed: false, points: corners, ...pickMarks(a, a.viewer.streamingCloud) } as unknown as Measurement);
    });
    const adopted: unknown[] = [];
    const said: string[] = [];
    const viewer = Object.assign(a.viewer, { clipVerticalExtent: () => null, frameClip: () => true, measureElements: { hint: new FakeEl('div') }, measureMode: false });
    const flow = createClipFlowFromShell({
      clipPanel: { setOnDrawBox: () => {}, adoptBounds: (c: unknown) => { adopted.push(c); } }, overlay: new FakeEl('div'),
      viewer: () => viewer, ready: () => false, activeLayerId: () => a.identity.stableIdFor(a.active()!), openPage: () => {}, measurePanel: () => null,
      deleteMeasurement: () => false, toggleMeasure: () => {}, toast: (m: string) => { said.push(m); }, crs: { current: () => null, context: () => null },
    } as unknown as Parameters<typeof createClipFlowFromShell>[0]);
    expect(flow.isolate('box')).toBe(true);
    expect(adopted).toEqual([{ box: { min: corners[0], max: corners[1] }, mode: 'keep-inside', enabled: true }]);
    expect(said.join(' ')).toMatch(/^Clipping to the box/);
  });

  it('a distance between a static layer and the streamed scan states no figure, in one CRS too', async () => {
    const { bindMeasureUnitFrames } = await import('../src/app/measureLayerUnits');
    const { CrsService } = await import('../src/geo/CrsService');
    const { a, measure } = await measuring('distance', [OTHER]);
    const utm = { source: 'wkt', name: 'WGS 84 / UTM zone 32N', epsg: 32632, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false, verticalUnitToMetres: 1 };
    const s1 = Object.assign(a.clouds.get('s1')!, { metadata: { crs: utm } });
    const crs = new CrsService({ get: () => undefined, set: () => {}, clear: () => {} } as never);
    crs.resolveForScan({ name: OTHER.name, detected: utm as never, source: 'las-vlr' });
    const rows = (): string[] => measure.getSummaries().map((r) => r.value);
    await a.open((o) => {
      Object.assign(a.viewer.streamingCloud!, { crs: () => utm });
      bindMeasureUnitFrames(measure, {
        activeId: a.active, clouds: () => a.viewer.clouds(), cloud: (id) => a.clouds.get(id), stableIdFor: a.identity.stableIdFor, crs,
        streaming: () => a.viewer.streamingCloud as never,
      });
      measure.addPoint([10, 20, 3], s1); measure.addPoint(sub(P1, o), a.viewer.streamingCloud);
      // A distance on the streamed scan alone keeps its figure.
      measure.addPoint(sub(P1, o), a.viewer.streamingCloud); measure.addPoint(sub(P2, o), a.viewer.streamingCloud);
      expect(rows()[0]).toContain('Not available: the picked scans have no verified common horizontal coordinate system');
      expect(rows()[1]).toMatch(/^102\.\d+ m/);
    });
    Object.assign(a.viewer.streamingCloud!, { crs: () => utm });
    measure.refreshUnitFrames();
    expect(rows()[0]).toContain('Not available: the picked scans have no verified common horizontal coordinate system');
  });
});
