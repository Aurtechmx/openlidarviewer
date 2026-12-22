/**
 * previewWorkKept.test.ts: work placed on the preview of a large LAS stays
 * through every way the preview comes down.
 *
 * `openScan` runs with the real out-of-core executor over the fake OPFS. The
 * index build is the hook: each test places work while the preview is up, then
 * lets the build finish, run out of storage, fail or be cancelled.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import type { HeavyLasBridgeEnv } from '../src/app/heavyLasTypes';
import { fakeStreaming, lasBytes, makeDeps, makeEnv } from './support/heavyLasFakes';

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
import { restoreHeldWorkOntoStream } from '../src/app/heldWorkRestore';
import { heldSessionWork, holdSessionWork, clearPendingSessionRestore, markPendingSessionRestore, replaceWaitingSessions } from '../src/app/pendingSessionRestore';
import { projectFrameInputFrom, sessionImportOrigins } from '../src/app/projectFrame';
import { annotationsOwnedByActive, measurementsOwnedByActive, ownershipViewOf } from '../src/app/measurementOwnership';
import { serializeActiveSession } from '../src/app/sessionSnapshot';
import * as sessionModule from '../src/io/session';
import { AttachmentStore, type AttachmentRef } from '../src/model/annotationAttachments';
import type { PointCloud } from '../src/model/PointCloud';
import type { Annotation } from '../src/render/annotate/types';
import type { Measurement } from '../src/render/measure/types';
import type { PreviewCloudSource } from '../src/io/heavy/OlvTileSource';
import type { LoadResult } from '../src/io/loadFile';

type V3 = [number, number, number];
const N = 60_000;
const BYTES = lasBytes(N);
const NAME = 'big.las';
/** Where the work is placed, in survey coordinates. */
const P1: V3 = [400012.125, 5200034.5, 57.25];
const P2: V3 = [400090.0625, 5200101.75, 58.5];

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
  const annotate = {
    attachments,
    heldAttachments: null as (() => readonly AttachmentRef[]) | null,
    getAnnotations: () => annotations,
    loadAnnotations: (list: Annotation[]) => { annotations = list; },
    reset: () => { attachments.retainOnly(annotate.heldAttachments?.() ?? []); annotations = []; },
    resetHistory: () => {},
    remove: (id: string) => { annotations = annotations.filter((a) => a.id !== id); },
    claimUnowned: (id: string) => claim(annotations, id, false),
    setLayerResolver: vi.fn(), setLayerPresence: () => {}, setOwnerProvider: () => {},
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
    setLayerResolver: (f: typeof layerOf) => { layerOf = f; }, setOwnerProvider: () => {},
    layerOf: (c: unknown) => layerOf?.(c) ?? null,
  };
  return { measure, annotate };
}

interface AppOptions {
  /** The replacement sample's own origin; the preview's when absent. */
  sampleOrigin?: V3;
  /** Static layers open first: viewer id and origin. */
  statics?: Array<{ id: string; name: string; origin: V3 }>;
  /** Why the sample load fails, when it does. */
  loadError?: Error;
}

function app(opts: AppOptions = {}) {
  const base = makeDeps();
  const work = stores();
  const clouds = new Map<string, PointCloud>();
  let stream: { renderOrigin: V3; close?(): Promise<void> } | null = null;
  const anchor = opts.statics?.[0]?.origin ?? null;
  const cloudOf = (name: string, origin: V3): PointCloud => ({
    name, pointCount: 1000, declaredPointCount: N, sourceFormat: 'las', sourceOrigin: origin, origin,
    metadata: null, bounds: () => ({ min: [0.5, 0.5, 0], max: [290, 440, 4.8] }), attributes: {},
  } as unknown as PointCloud);
  const detach = (): void => { const s = stream; stream = null; void s?.close?.(); };
  const viewer = {
    ...base.viewer, ...work,
    get hasStreamingCloud() { return stream !== null; },
    get streamingCloud() { return stream; },
    attachStreamingCloud: async (s: unknown) => { detach(); stream = s as typeof stream; },
    detachStreamingCloud: detach,
    clouds: () => [...clouds.keys()],
    getCloud: (id: string) => clouds.get(id),
    addCloud: (c: PointCloud) => { const id = `cloud_${clouds.size}`; clouds.set(id, c); return id; },
    layerProjectOffset: (id: string) => (anchor && clouds.size > 1 ? sub(clouds.get(id)!.sourceOrigin, anchor) : null),
    setCoverageGrid: () => {}, setColorMode: () => {}, elevationExtent: () => null, intensityExtent: () => null, reconfigureForClouds: () => {},
  };
  const identity = createLayerIdentityService();
  let activeId: string | null = null;
  for (const s of opts.statics ?? []) {
    clouds.set(s.id, cloudOf(s.name, s.origin));
    identity.bindOnLoad(s.id, { fileName: s.name, sourcePoints: 5, width: 1, depth: 2, height: 3, origin: s.origin }, s.name, []);
    activeId ??= s.id;
  }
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
    restoreLayerGroups: () => {}, refreshMeasurePanel: () => {}, refreshAnnotationPanel: () => {}, applyViewState: () => {},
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
      sampled++;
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
  const open = async (during: (o: V3) => Error | void | Promise<Error | void>, bytes = BYTES): Promise<void> => {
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
    await openScan(new File([bytes], NAME), deps);
    // Restores that the open does not wait for.
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
  };
  const save = (): ReturnType<typeof sessionModule.parseSession> => sessionModule.parseSession(serializeActiveSession(sessionModule, {
    getViewer: () => viewer as never, activeCloud: () => (activeId ? clouds.get(activeId)! : null), analysedResult: () => null, verticalUnitToMetres: () => null,
    captureViewState: () => ({}), savedViews: views, origin: sceneOrigin, crs: () => null, layerGroups: () => [],
    ownershipView: () => ownershipViewOf(viewer, identity.stableIdFor, activeId), heldWork: heldSessionWork, appVersion: 'test',
    onWithheld: (m) => { toasts.push(`withheld: ${m}`); },
    projectFrame: (force) => projectFrameInputFrom({ frame: frame(), layerIds: [...clouds.keys()], cloud: (id) => clouds.get(id), record: identity.recordFor, placement }, force),
  }));
  return {
    open, save, viewer, work, clouds, bookmarks, views, toasts, errors, listed, identity, confirm, io, deps,
    cancel: () => cancel?.(), active: () => activeId, sampled: () => sampled, sceneOrigin, closeScan: () => {
      // What Close scan does once its question is answered.
      detach(); clouds.clear(); activeId = null; work.measure.clear(); work.annotate.reset(); bookmarks.clear(); clearPendingSessionRestore();
    },
  };
}
type App = ReturnType<typeof app>;

const PHOTO = new Blob(['photo']);
const REF: AttachmentRef = { name: 'photo.png', mediaType: 'image/png', bytes: PHOTO.size, sha256: 'a'.repeat(64) } as AttachmentRef;

/** One measurement, one note linked to it with an attached file, and one saved view, placed on the preview. */
function place(a: App, o: V3, id = ''): void {
  a.work.measure.getMeasurements().push({ id: `m${id}`, kind: 'distance', name: 'Distance 1', closed: false, points: [sub(P1, o), sub(P2, o)] } as Measurement);
  a.work.annotate.attachments.put(REF, PHOTO);
  const l = sub(P1, o);
  a.work.annotate.getAnnotations().push({
    id: `a${id}`, title: 'Crack', note: '', type: 'note', createdAt: 1, updatedAt: 1, linkedMeasurementId: `m${id}`, attachments: [REF], layerId: NAME,
    localPosition: { x: l[0], y: l[1], z: l[2] }, worldPosition: { x: P1[0], y: P1[1], z: P1[2] },
  } as unknown as Annotation);
  a.bookmarks.add({ pose: { position: sub(P2, o), target: l } as StoredView['pose'] });
}

/** The work is in the scene, at its survey coordinates in the scene frame `o`. */
function expectPlaced(a: App, o: V3, id = ''): void {
  const m = a.work.measure.getMeasurements().find((x) => x.id === `m${id}`)!;
  const n = a.work.annotate.getAnnotations().find((x) => x.id === `a${id}`)!;
  expect(m.points.map((p) => add(p, o))).toEqual([P1, P2]);
  expect(add([n.localPosition.x, n.localPosition.y, n.localPosition.z], o)).toEqual(P1);
  expect(n.worldPosition).toEqual({ x: P1[0], y: P1[1], z: P1[2] });
  expect(n.linkedMeasurementId).toBe(m.id);
  expect(n.attachments).toEqual([REF]);
  expect(a.work.annotate.attachments.get(REF)).toBeDefined();
}
const KEPT = '1 measurement, 1 annotation and 1 saved view placed on the preview of “big.las” are kept. They go back on the scan when this file opens, and Save session writes them to a file.';

describe('the browser runs out of storage during the build', () => {
  it.each<[string, V3 | undefined]>([
    ['the same render origin', undefined],
    ['another render origin', [398750.5, 5201200.25, 12.75]],
  ])('keeps the work on the sample at its survey coordinates, with %s', async (_what, sampleOrigin) => {
    const a = app({ sampleOrigin });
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
    const a = app({ sampleOrigin: [398750.5, 5201200.25, 12.75] });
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
    const a = app({ statics: [{ id: 's1', name: 'other.las', origin: A }], sampleOrigin: [398750.5, 5201200.25, 12.75] });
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
    const a = app();
    await a.open(() => quota());
    expect(a.toasts).toHaveLength(1);
    expect(a.work.measure.getMeasurements()).toEqual([]);
    expect(a.views()).toEqual([]);
    expect(heldSessionWork()).toBeNull();
  });

  it.each<[string, Error]>([['fails', new Error('decode failed')], ['is cancelled', Object.assign(new Error('x'), { name: 'LoadCancelledError' })]])(
    'holds the work and says so when the sample load %s', async (_what, loadError) => {
      const { LoadCancelledError } = await import('../src/io/loadFile');
      const a = app({ loadError: loadError.name === 'LoadCancelledError' ? new LoadCancelledError() : loadError });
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
    const a = app();
    await a.open((o) => { place(a, o); return end(a); });
    expect(a.sampled()).toBe(0);
    expect(a.toasts).toEqual([KEPT]);
    expect(a.work.measure.getMeasurements()).toEqual([]);
    expect(a.work.annotate.getAnnotations()).toEqual([]);
    expect(a.views()).toEqual([]);
    expect(a.listed.views).toEqual([]);
  });

  it.each(ends)('%s with no work on the preview says nothing', async (_what, end) => {
    const a = app();
    await a.open(() => end(a));
    expect(a.toasts).toEqual([]);
    expect(heldSessionWork()).toBeNull();
  });

  it('Save session writes the held work with no scan open', async () => {
    const a = app();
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
    const a = app();
    await a.open((o) => { place(a, o); a.cancel(); });
    await a.open(() => quota());
    expect(a.confirm).toHaveBeenCalledTimes(1);
    expectPlaced(a, a.sceneOrigin());
    expect(a.views().map((v) => v.name)).toEqual(['View 1']);
    expect(heldSessionWork()).toBeNull();
  });

  it('places the held work when the index of the file completes', async () => {
    const a = app();
    await a.open((o) => { place(a, o); a.cancel(); });
    await a.open(() => {});
    expect(a.viewer.hasStreamingCloud).toBe(true);
    expect(a.confirm).toHaveBeenCalledTimes(1);
    expectPlaced(a, a.sceneOrigin());
    expect(a.views().map((v) => v.name)).toEqual(['View 1']);
    expect(heldSessionWork()).toBeNull();
  });

  it('keeps the held work, and its attached file, when another scan opens and closes', async () => {
    const a = app();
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
    const a = app();
    await a.open((o) => { place(a, o); a.cancel(); });
    expect(a.toasts).toEqual([KEPT]);
    const held = heldSessionWork()!;
    expect(held.projectOrigin).toEqual(earlier.projectOrigin);
    expect(held.layers[0]).toBe(earlier.layers[0]);
    expect(held.measurements[0]).toBe(earlier.measurements[0]);
    expect(held.measurements.map((m) => m.id)).toEqual(['e', 'm']);
    await a.open(() => quota());
    expectPlaced(a, a.sceneOrigin());
    expect(heldSessionWork()).toEqual(earlier);
  });

  it('keeps the held work when a session is imported afterwards', async () => {
    const a = app();
    await a.open((o) => { place(a, o); a.cancel(); });
    const other = a.save();
    const doc = JSON.stringify({ ...other, projectFrame: undefined, measurements: [], annotations: [], views: [] });
    expect(await runImport(new File([doc], 'x.olvsession'), {}, a.io)).toBe(true);
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['m']);
  });

  it('leaves the work of a static layer beside the preview in the scene, in the form a lone layer has', async () => {
    const a = app({ statics: [{ id: 's1', name: 'other.las', origin: [399000, 5199000, 10] }] });
    a.work.measure.getMeasurements().push({ id: 'old', kind: 'distance', name: 'D', closed: false, points: [[1, 2, 3]] } as unknown as Measurement);
    await a.open((o) => {
      place(a, o);
      a.work.measure.getMeasurements().push({ id: 'onStatic', kind: 'distance', name: 'D', closed: false, points: [[4, 5, 6]], pickLayers: [a.work.measure.layerOf(a.clouds.get('s1'))!] } as unknown as Measurement);
      a.cancel();
    });
    expect(a.work.measure.getMeasurements().map((m) => [m.id, m.owner, m.pickLayers])).toEqual([['old', undefined, undefined], ['onStatic', undefined, undefined]]);
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['m']);
    // A view beside a static layer stays in the list.
    expect(a.views()).toHaveLength(1);
    expect(a.toasts).toEqual(['1 measurement and 1 annotation placed on the preview of “big.las” are kept. They go back on the scan when this file opens, and Save session writes them to a file.']);
  });

  it('Close scan while the preview is up holds nothing', async () => {
    const a = app();
    await a.open((o) => { place(a, o); a.closeScan(); });
    expect(a.toasts).toEqual([]);
    expect(heldSessionWork()).toBeNull();
  });
});

describe('the index completes over the preview', () => {
  it('beside a static layer, a preview that fails to attach leaves no pick resolver behind', async () => {
    const a = app({ statics: [{ id: 's1', name: 'other.las', origin: [399000, 5199000, 10] }] });
    const attach = a.viewer.attachStreamingCloud;
    let during: string | null = 'unset';
    let calls = 0;
    a.viewer.attachStreamingCloud = async (s: unknown) => {
      if (++calls === 1) {
        during = a.work.measure.layerOf(a.clouds.get('s1'));
        throw new Error('no preview');
      }
      await attach(s);
    };
    heavy.env = makeEnv(new ArrayBufferRangeSource(BYTES));
    await openScan(new File([BYTES], NAME), a.deps);
    expect(calls).toBe(2);
    expect(during).toBe(a.identity.stableIdFor('s1'));
    expect(a.work.measure.layerOf(a.clouds.get('s1'))).toBeNull();
  });

  it('leaves the work with the finished scan, and a saved session reopens it in place', async () => {
    const a = app();
    await a.open((o) => { place(a, o); });
    expect(a.toasts).toEqual([]);
    expectPlaced(a, a.sceneOrigin());
    expect(a.views()).toHaveLength(1);
    const view = ownershipViewOf(a.viewer, a.identity.stableIdFor, a.active());
    expect(measurementsOwnedByActive(a.work.measure.getMeasurements(), view).own).toHaveLength(1);
    expect(annotationsOwnedByActive(a.work.annotate.getAnnotations(), view).own).toHaveLength(1);
    const doc = a.save();
    expect(doc.scanSummary?.fileName).toBe(NAME);
    const b = app();
    await b.open(() => {});
    expect(await runImport(new File([JSON.stringify(doc)], 's.olvsession'), {}, b.io)).toBe(true);
    const m = b.work.measure.getMeasurements()[0]!;
    expect(m.points.map((p) => add(p, b.sceneOrigin()))).toEqual([P1, P2]);
    expect(b.work.annotate.getAnnotations()).toHaveLength(1);
  });

  it('beside a static layer, does not record the preview work as that layer\'s', async () => {
    const a = app({ statics: [{ id: 's1', name: 'other.las', origin: [399000, 5199000, 10] }] });
    a.work.measure.getMeasurements().push({ id: 'old', kind: 'distance', name: 'D', closed: false, points: [[1, 2, 3]] } as unknown as Measurement);
    await a.open((o) => { place(a, o); });
    const s1 = a.identity.stableIdFor('s1');
    const by = Object.fromEntries(a.work.measure.getMeasurements().map((m) => [m.id, m.owner?.layerId]));
    expect(by).toEqual({ old: s1, m: undefined });
    expect(a.work.annotate.getAnnotations()[0]!.owner).toBeUndefined();
  });

  it('keeps the preview work when a session imported with no scan open is dropped', async () => {
    const a = app();
    a.work.measure.getMeasurements().push({ id: 'fromSession', kind: 'distance', name: 'S', closed: false, points: [[1, 2, 3]] } as unknown as Measurement);
    markPendingSessionRestore(new File(['{}'], 'waiting.olvsession'));
    await a.open((o) => { place(a, o); });
    expect(a.work.measure.getMeasurements().map((m) => m.id)).toEqual(['m']);
    expectPlaced(a, a.sceneOrigin());
    expect(a.views().map((v) => v.name)).toEqual(['View 1']);
  });

  it('moves the work to a finished source with another origin', async () => {
    const { followPreviewWork } = await import('../src/app/previewWork');
    const a = app();
    const from: V3 = [400000, 5200000, 55];
    const to: V3 = [398750.5, 5201200.25, 12.75];
    const source = { name: NAME, renderOrigin: from } as unknown as PreviewCloudSource;
    const { deps } = makeDeps();
    const follow = followPreviewWork(source, { openId: 'x', declaredPointCount: N, contentFingerprint: null }, { ...deps, getViewer: () => a.viewer as never });
    place(a, from);
    follow.settle(to, () => {})();
    expectPlaced(a, to);
  });
});
