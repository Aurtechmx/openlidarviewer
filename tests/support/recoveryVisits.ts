/**
 * recoveryVisits.ts: pages of the app with the recovery journal, one after
 * another in one browser, over the scenes of `sessionScenes.ts`. The journal is
 * bound to the open, save, import and held-work code as main.ts binds it.
 *
 * A test opens a page with {@link visit}, places work, ends the page with
 * `crash` and opens the next one on the same {@link browser}. Fake timers must
 * be on, with `shouldAdvanceTime`: an edit waits for the write that follows it.
 */
import { expect, vi } from 'vitest';
import { fakeIdb } from './fakeIdb';
import { FakeEl, installFakeDom } from './measurePanelDom';
import { add, app, OTHER, pickMarks, reset, settled, sub, type App, type AppOptions, type StaticLayer, type V3 } from './sessionScenes';
import { buildSyntheticCopc } from '../fixtures/copc/synthCopc';
import { sceneIsWhole } from '../../src/app/openScan';
import { handleRemoteEpt, openStreamingCopc } from '../../src/app/openStreaming';
import { openRemoteTileset } from '../../src/app/openTilesetLayer';
import { openScanSummaries, serializeForRecovery } from '../../src/app/sessionSnapshot';
import { startRecovery } from '../../src/app/recovery/recoveryController';
import { LONGEST_WAIT_MS, type RecoveryEntry } from '../../src/app/recovery/recoveryJournal';
import { heldWorkRecovery } from '../../src/app/heldWorkRecoveryDeps';
import { importSession } from '../../src/app/sessionIo';
import { heldSessionWork, pendingSessionWaits } from '../../src/app/pendingSessionRestore';
import { requestReplace, type ReplaceRequest } from '../../src/app/discardGuard';
import { sessionImportOrigins } from '../../src/app/projectFrame';
import { loadEpt } from '../../src/lazyChunks';
import { HttpRangeSource } from '../../src/io/range/HttpRangeSource';
import { loadLasFromFile } from '../../src/io/loadLas';
import { writeLas14 } from '../../src/convert/writeLas';
import * as sessionModule from '../../src/io/session';
import type { ConfirmChoice, ConfirmOptions } from '../../src/ui/Modal';
import type { StoredView } from '../../src/app/appContext';
import type { Annotation } from '../../src/render/annotate/types';
import type { Measurement } from '../../src/render/measure/types';

const JOURNAL = 'olv:recovery:journal';
export const RESTORE = 'Restore previous work';

/** A restore pressed on the notice: what the notice said, and the items on the page after it. */
export interface Offer { readonly notice: string; readonly ids: string[] }

/** Where the journal of a browser is. */
export type Store = 'localStorage' | 'IndexedDB';
/** What a browser keeps between two pages: its local storage, and its database when it has one, which the journal is in then. */
export interface Browser {
  readonly disk: Map<string, string>;
  /** The entries in the database, by key. Null: there is none. */
  readonly rows: Map<string, RecoveryEntry> | null;
  ended: AbortController | null;
  /** Called with the journal after each change to it. */
  onChange: ((entries: RecoveryEntry[]) => void) | null;
  /** The error each entry is refused with, or null while entries are stored. */
  refuse: Error | null;
  /** The requests to the database, in the order they were made. */
  readonly asked: string[];
}
export const browser = (store: Store = 'localStorage'): Browser => ({ disk: new Map(), rows: store === 'IndexedDB' ? new Map() : null, ended: null, onChange: null, refuse: null, asked: [] });
/** The entries in the journal, newest first. */
export const journal = (b: Browser): RecoveryEntry[] =>
  (b.rows ? [...b.rows.values()] : JSON.parse(b.disk.get(JOURNAL) ?? '[]') as RecoveryEntry[]).sort((x, y) => y.savedAt - x.savedAt);
/** Put entries in the journal as they are, as earlier visits left them. */
export function leave(b: Browser, entries: readonly RecoveryEntry[]): void {
  if (!b.rows) b.disk.set(JOURNAL, JSON.stringify([...journal(b), ...entries]));
  else for (const e of entries) b.rows.set(e.key, e);
}
/** The items in an entry: its file, `held` or `kept` beside a live one, and its work. */
export function contents(e: RecoveryEntry): string {
  const doc = JSON.parse(e.json) as { measurements?: { id: string }[]; annotations?: { id: string }[]; views?: { name: string }[] };
  const kind = e.heldWork ? ' (held)' : e.key.includes('#visit-') ? '' : ' (kept)';
  return `${e.fileName}${kind}: ${[...(doc.measurements ?? []), ...(doc.annotations ?? [])].map((x) => x.id).concat((doc.views ?? []).map((v) => v.name)).join(' ')}`;
}

export interface VisitOptions extends AppOptions {
  /** The answer to each question before work is replaced. With none, nothing asks. */
  answer?: (o: ConfirmOptions) => ConfirmChoice;
  /** The whole-file hash of a scan is computed when a save or a source check asks for it, and a restore knows the up axis of the active layer. Off: neither is available. */
  hashes?: boolean;
  /** Drive the real measurement and annotation controllers. */
  real?: boolean;
}

/** The real measurement and annotation controllers, as the viewer makes them. */
async function realControllers(): Promise<Pick<AppOptions, 'annotate' | 'measure'> & { ownerOf(): unknown }> {
  installFakeDom({ ns: true, textarea: true, docListeners: true });
  Object.assign((globalThis as unknown as { document: object }).document, { body: new FakeEl('body'), querySelector: () => null, contains: () => true, activeElement: null });
  const { AnnotationController } = await import('../../src/render/annotate/AnnotationController');
  const { MeasureController } = await import('../../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setContext({ worldUp: [0, 0, 1], origin: null });
  measure.setCrsKnown(true);
  measure.setUnitToMetres(1);
  const annotate = new AnnotationController();
  // A test asks which layer a pick names; the controllers keep that to themselves.
  let owner: (() => unknown) | null = null;
  for (const c of [annotate, measure] as unknown as Array<Record<'setLayerResolver' | 'setOwnerProvider', (f: never) => void>>) {
    let layerOf: ((x: unknown) => string | null) | null = null;
    const setLayers = c.setLayerResolver.bind(c);
    const setOwner = c.setOwnerProvider.bind(c);
    Object.assign(c, {
      setLayerResolver: (f: never) => { layerOf = f; setLayers(f); }, setOwnerProvider: (f: never) => { owner = f; setOwner(f); },
      layerOf: (x: unknown) => layerOf?.(x) ?? null,
    });
  }
  return { annotate, measure, ownerOf: () => owner?.() };
}

/** Open a page of the app on `b`, with the static layers of `opts` opened as files. */
export async function visit(b: Browser, opts: VisitOptions = {}) {
  const { disk } = b;
  b.ended?.abort();
  const ended = (b.ended = new AbortController());
  reset();
  const listeners = new Map<string, Array<() => void>>();
  const addEventListener = (type: string, fn: () => void): void => { listeners.set(type, [...(listeners.get(type) ?? []), fn]); };
  const fire = (type: string): void => { for (const fn of listeners.get(type) ?? []) fn(); };
  let visibilityState = 'visible';
  // The page can still write.
  let live = true;
  const { statics = [], answer, hashes, real, ...appOptions } = opts;
  const controllers = real ? await realControllers() : null;
  vi.stubGlobal('window', { requestIdleCallback: () => 1, addEventListener, removeEventListener: () => {}, innerWidth: 1280, innerHeight: 800, setTimeout, clearTimeout });
  vi.stubGlobal('document', {
    body: new FakeEl('body'), createElement: (tag: string) => new FakeEl(tag), createElementNS: (_n: string, tag: string) => new FakeEl(tag), querySelector: () => null,
    contains: () => true, activeElement: null, removeEventListener: () => {}, addEventListener, get visibilityState() { return visibilityState; },
  });
  const changed = (): void => { b.onChange?.(journal(b)); };
  /** Whether the text of a journal has an entry that the stored one has not. */
  const stores = (text: string): boolean => { const old = journal(b).map((e) => JSON.stringify(e)); return (JSON.parse(text) as RecoveryEntry[]).some((e) => !old.includes(JSON.stringify(e))); };
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (!live) return;
      if (k === JOURNAL && b.refuse && stores(v)) throw b.refuse;
      disk.set(k, v);
      if (k === JOURNAL) changed();
    },
    removeItem: (k: string) => { if (live && disk.delete(k) && k === JOURNAL) changed(); },
  });
  const { rows } = b;
  vi.stubGlobal('indexedDB', rows ? fakeIdb({ rows, asked: b.asked, get refuse() { return b.refuse; }, onChange: changed, live: () => live }) : undefined);
  const a = await app({ ...appOptions, ...(controllers ? { annotate: controllers.annotate, measure: controllers.measure } : {}) });
  if (controllers) Object.assign(a.work, { ownerOf: controllers.ownerOf });
  const { setLoading } = a.deps;
  let loading = false;
  const host = new FakeEl('div');
  /** What the user was told about work that is not kept, and the questions before work is replaced. */
  const told: string[] = [];
  const asked: string[] = [];
  const recovery = startRecovery({
    lifetime: { signal: ended.signal, register: () => () => {} } as never,
    isLoading: () => loading && !sceneIsWhole(),
    heldWork: heldWorkRecovery(a.io),
    restore: (json) => importSession(new File([json], 'recovery.olvsession'), { keepFlightPath: true }, a.io),
    openSources: () => Promise.resolve(openScanSummaries(a.viewer as never)),
    notKept: (message) => { told.push(message); },
    host: host as unknown as HTMLElement,
    serialize: async () => ((a.clouds.size > 0 || a.viewer.streamingCloud) && !pendingSessionWaits()
      ? serializeForRecovery(sessionModule, { ...a.saveDeps(true), captureViewState: a.capture, onWithheld: undefined })
      : null),
  });
  Object.assign(a.deps, { isLoading: () => loading, setLoading: (on: boolean) => { loading = on; setLoading(on); }, revealAnalysePanel: () => { recovery.onSourceLoaded(); } });
  Object.assign(a.streaming, { revealAnalysePanel: () => { recovery.onSourceLoaded(); } });
  Object.assign(a.io, { onRestored: () => { recovery.onWorkRestored(); } });
  const { removeStatic } = a;
  a.removeStatic = (id) => { removeStatic(id); recovery.onSourceRemoved(a.clouds.size > 0 || !!a.viewer.streamingCloud); };
  if (hashes) {
    const { sourceIdentity, activeUpFrame } = sessionImportOrigins({
      frame: () => null, activeId: () => a.active(), viewerIds: () => [...a.clouds.keys()], stableIdFor: a.identity.stableIdFor, cloud: (v) => a.clouds.get(v) as never,
      placement: () => null, fallback: () => [0, 0, 0], streaming: () => a.viewer.streamingCloud as never, crs: a.crsService,
      progress: () => ({ setProgress: () => {}, setCancelHandler: () => {}, setStageProgress: () => {}, show: () => {}, hide: () => {} }) as never,
    });
    Object.assign(a.io, { activeUpFrame, sourceIdentity: { ...sourceIdentity!, confirm: a.confirm } });
  }
  if (answer) {
    const guard = (r: ReplaceRequest) => requestReplace(r, {
      work: () => ({ measurements: a.work.measure.getMeasurements().length, annotations: a.work.annotate.getAnnotations().length, views: a.bookmarks.count(), classEdits: false, results: 0, draft: false }) as never,
      confirm: async (o) => { asked.push(o.message ?? ''); return answer(o); },
      snapshot: async (held) => (await recovery.snapshotNow(held)) === true,
      saveSession: async () => true,
      notify: (m) => { a.toasts.push(m); },
    });
    for (const d of [a.streaming, a.deps]) Object.assign(d, { replaceGuard: guard });
    Object.assign(a.io, { confirmReplace: guard });
  }
  await settled();
  for (const s of statics) await a.openStatic(s);
  if (statics.length > 0) a.deps.scans.setActive(statics[0]!.id);
  await settled();
  const buttons = (): FakeEl[] => host.querySelectorAll('button') as unknown as FakeEl[];
  const entries = (): RecoveryEntry[] => journal(b);
  const notice = (): string => (host.children.at(-1) as unknown as FakeEl | undefined)?.children[0]?.textContent ?? '';
  const edit = async (): Promise<void> => { fire('pointerup'); await vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS + 100); };
  const ids = (): string[] => [...a.work.measure.getMeasurements(), ...a.work.annotate.getAnnotations()].map((x) => x.id);
  const click = async (label: string): Promise<void> => {
    const b1 = buttons().find((q) => q.textContent === label);
    if (!b1) throw new Error(`no "${label}" on the notice: ${notice()}`);
    (b1 as unknown as { click(): void }).click();
    await settled();
    // A restore loads some modules on demand, which can take longer than that.
    await vi.dynamicImportSettled();
    await settled();
  };
  return {
    a, recovery, told, asked, entries, notice, edit, click,
    /** The choices on the notice. A phone line repeats the first one. */
    buttons: (): string[] => [...new Set(buttons().map((x) => x.textContent ?? ''))],
    /** Whether the notice offers saved work for the open scan. */
    offered: (): boolean => buttons().some((x) => x.textContent === RESTORE),
    /** The {@link contents} of each stored entry, newest first. */
    stored: (): string[] => entries().map(contents),
    ids,
    /** The items and views the page holds for a scan that is not open. */
    heldIds: (): string[] => { const h = heldSessionWork(); return h ? [...h.measurements, ...h.annotations].map((x) => x.id).concat((h.views ?? []).map((v) => v.view.name)) : []; },
    /** Press the restore on each offer, at most `most` times, with an edit after each. */
    async restoreAll(most = 8): Promise<Offer[]> {
      const seen: Offer[] = [];
      while (seen.length < most && buttons().some((x) => x.textContent === RESTORE)) {
        const said = notice();
        await click(RESTORE);
        await edit();
        seen.push({ notice: said, ids: ids() });
      }
      return seen;
    },
    /** An interaction, then the page goes to the background at once: the write runs without its wait. */
    async editAndHide(): Promise<void> {
      fire('pointerup');
      visibilityState = 'hidden';
      fire('visibilitychange');
      visibilityState = 'visible';
      for (let i = 0; i < 60; i++) await Promise.resolve();
    },
    /** The page ends here: nothing it does from this point is stored. */
    crash: (): void => { live = false; ended.abort(); },
  };
}
export type Visit = Awaited<ReturnType<typeof visit>>;

/** The origin the lone open scan is drawn from. */
export const drawnFrom = (a: App): V3 => {
  const o = a.viewer.streamingCloud?.renderOrigin ?? a.io.layerOrigin!(a.identity.stableIdFor(a.viewer.clouds()[0]!)!)!;
  return [o[0], o[1], o[2]];
};

/** A distance of 5 units from `at`, in survey coordinates, picked on the scan `id` or on the lone open one. */
export function measure(a: App, id: string, at: V3, more: Partial<Measurement> = {}, layer?: string): void {
  const scan = layer ? a.clouds.get(layer)! : a.viewer.streamingCloud ?? a.clouds.get(a.viewer.clouds()[0]!)!;
  const o: readonly number[] = layer ? a.io.layerOrigin!(a.identity.stableIdFor(layer)!)! : drawnFrom(a);
  const m = { id, kind: 'distance', name: id, closed: false, points: [sub(at, o), add(sub(at, o), [3, 4, 0])], ...pickMarks(a, scan), ...more } as Measurement;
  const list = a.work.measure.getMeasurements();
  a.work.measure.loadMeasurements([...list, m]);
}

/** A note at `at`, in survey coordinates, on the lone open scan. */
export function note(a: App, id: string, at: V3, more: Partial<Annotation> = {}): void {
  const [x, y, z] = sub(at, drawnFrom(a));
  a.work.annotate.loadAnnotations([...a.work.annotate.getAnnotations(), {
    id, title: id, type: 'note', createdAt: 1, updatedAt: 1, localPosition: { x, y, z }, worldPosition: { x: at[0], y: at[1], z: at[2] }, ...more,
  } as unknown as Annotation]);
}

/** A saved view that looks at `at`, in survey coordinates, on the lone open scan. */
export function look(a: App, at: V3): void {
  const target = sub(at, drawnFrom(a));
  a.bookmarks.add({ pose: { target, position: add(target, [5, 0, 20]) } as StoredView['pose'] });
}

/** Where each measurement, note and saved view on the lone open scan is, in survey coordinates. */
export function placedAt(a: App): Record<string, V3> {
  const o = drawnFrom(a);
  return Object.fromEntries([
    ...a.work.measure.getMeasurements().map((m) => [m.id, add(m.points[0]!, o)] as const),
    ...a.work.annotate.getAnnotations().map((n) => [n.id, add([n.localPosition.x, n.localPosition.y, n.localPosition.z], o)] as const),
    ...a.views().map((v) => [v.name, add(v.pose.target, o)] as const),
  ]);
}

/** Open a static layer beside what is open, as a file dropped on the page. */
export const openLayer = async (v: Visit, s: StaticLayer = OTHER): Promise<void> => { await v.a.openStatic(s); await settled(); };

// --- Streams opened by address ------------------------------------------------

export const EPT_NAME = 'site (EPT)';
export const COPC_NAME = 'site.copc.laz';
const HOST = 'https://host.example';
const TILESET = JSON.stringify({
  asset: { version: '1.0' }, geometricError: 100,
  root: { boundingVolume: { box: [500100, 5200100, 60, 100, 0, 0, 0, 100, 0, 0, 0, 10] }, geometricError: 50, refine: 'ADD', content: { uri: 'r.pnts' } },
});
const EPT = JSON.stringify({
  version: '1.0.0', dataType: 'binary', hierarchyType: 'json', points: 100, span: 128, bounds: [500000, 5200000, 0, 500200, 5200200, 200], boundsConforming: [500000, 5200000, 50, 500200, 5200180, 90],
  schema: ['X', 'Y', 'Z'].map((name) => ({ name, type: 'signed', size: 4, scale: 0.01, offset: 0 })), srs: { authority: 'EPSG', horizontal: '32613', wkt: '' },
});
const copc = buildSyntheticCopc({
  center: [500100, 5200100, 100], halfsize: 512, headerMin: [500000, 5200000, 50], headerMax: [500200, 5200180, 90], offset: [500000, 5200000, 0],
  nodes: [{ key: [0, 0, 0, 0], pointCount: 5000 }, { key: [1, 0, 0, 0], pointCount: 7000 }],
}).buffer;
const json = (body: string): Response => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });

/** Serve the tileset, the EPT and the COPC. `etag` is the version the server states, or none. */
const serve = (etag: string | null) => async (input: unknown, init?: RequestInit): Promise<Response> => {
  const path = new URL(String(input)).pathname;
  if (path.endsWith('tileset.json')) return json(TILESET);
  if (path.endsWith('ept.json')) return json(EPT);
  if (path.endsWith('0-0-0-0.json')) return json('{"0-0-0-0":100}');
  if (!path.endsWith('.copc.laz')) return new Response(new ArrayBuffer(0), { status: 404 });
  const tag: Record<string, string> = etag ? { ETag: etag } : {};
  if (init?.method === 'HEAD') return new Response(null, { status: 200, headers: { 'Content-Length': String(copc.byteLength), 'Accept-Ranges': 'bytes', ...tag } });
  const [from, to] = new Headers(init?.headers).get('Range')!.replace('bytes=', '').split('-').map(Number) as [number, number];
  return new Response(copc.slice(from, to + 1), { status: 206, headers: { 'Content-Range': `bytes ${from}-${Math.min(to, copc.byteLength - 1)}/${copc.byteLength}`, ...tag } });
};

/** Give `o` a function that does nothing for each of `names` it lacks. */
const fill = (o: Record<string, unknown>, names: readonly string[]): void => { for (const n of names) if (typeof o[n] !== 'function') o[n] = () => {}; };
const PARTS: Readonly<Record<string, readonly string[]>> = {
  streamingPanel: ['setColorModes', 'setQuality', 'setSourceUrl', 'setPhase', 'setSummary', 'show', 'hide'], classLegendPanel: ['setClasses', 'hide', 'show'],
  exportPanel: ['setImageExportEnabled', 'setImageExportAvailability', 'setStreamingMode'], inspectorCards: ['refreshProvenanceFromStreaming', 'refreshDatasetIntelligenceFromStreamingCloud'],
  crsCoordinator: ['refreshCrsForStreamingCloud'], inspector: ['setReport', 'setStreamingMode', 'setDetail', 'setStreamingDetail'],
};

/** Open a COPC, an EPT or a tileset by its address. It replaces the whole scene. */
export async function openAddress(v: Visit, kind: 'copc' | 'ept' | 'tiles', etag: string | null = null): Promise<void> {
  const { a } = v;
  vi.stubGlobal('fetch', serve(etag));
  let decoder: unknown = null;
  const s = a.streaming as unknown as Record<string, Record<string, unknown>> & Record<string, unknown>;
  Object.assign(s, {
    dropZone: { setOpening: () => {}, setProgress: () => {}, setCancelHandler: () => {}, setError: (m: string) => { a.errors.push(m); } }, stage: { hideEmptyState: () => {} },
    loadEpt, prewarmForUrl: () => {}, isLoading: a.deps.isLoading, setLoading: a.deps.setLoading, closeStreaming: a.deps.closeStreaming,
    loadStreamingPointCloud: () => import('../../src/render/streaming/StreamingPointCloud'), loadStreamingColors: () => import('../../src/render/streaming/streamingColors'),
    loadCopcWorkerClient: async () => ({ CopcWorkerClient: class {} }), getCopcDecoder: () => decoder, setCopcDecoder: (d: unknown) => { decoder = d; },
    clearOpenStaticLayers: () => { for (const id of a.viewer.clouds()) a.removeStatic(id); }, retireSceneState: () => { a.viewer.setClip(null); }, isPhone: () => false, benchmark: false,
    getStreamingBenchmark: () => null, getStreamingQuality: () => 'balanced', runStreamingModules: () => [],
  });
  fill(s, ['prewarmExportStudio', 'hideReclassifyUi', 'syncInspectClassScope', 'startStreamingStatusPolling', 'revealStreamingChrome', 'refreshViewsUI', 'setLastStreamingReportCloud', 'setStreamingBenchmark', 'setCoarseStableFired']);
  for (const [k, names] of Object.entries(PARTS)) { s[k] ??= {}; fill(s[k] as Record<string, unknown>, names); }
  (s.classLegendPanel as Record<string, unknown>).getVisibility ??= () => ({ isFiltered: () => false });
  (s.inspector as Record<string, unknown>).element ??= { classList: { remove: () => {}, add: () => {} } };
  const viewer = a.viewer as unknown as Record<string, unknown>;
  fill(viewer, ['setMode']);
  viewer.availableImageExportModes ??= () => new Map();
  viewer.ready ??= Promise.resolve();
  if (kind === 'ept') await handleRemoteEpt(`${HOST}/site/ept.json`, undefined, a.streaming);
  else if (kind === 'tiles') await openRemoteTileset(`${HOST}/d/tileset.json`, undefined, a.streaming);
  else {
    const source = new HttpRangeSource(`${HOST}/a/${COPC_NAME}`);
    const { signal } = new AbortController();
    await source.probe(signal);
    await openStreamingCopc(source, COPC_NAME, signal, a.streaming);
  }
  await settled();
  await settled();
  if (a.errors.length > 0) throw new Error(`the open failed: ${a.errors.join(' ')}`);
}

// --- A large LAS in its two forms ----------------------------------------------

export const SURVEY = 'survey.las';
const POINTS = 60_000;
export type Form = 'a sample' | 'a full scan';

/**
 * A LAS of points at random places over a slope. With `outlier`, one point that
 * a sample leaves out lies 40 m above them. The header names no software, so the
 * file is the same whatever version of the app writes it.
 */
export function survey(outlier = false, seed = 12345): ArrayBuffer {
  let s = seed;
  const r = (): number => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const [x, y, z] = [new Float64Array(POINTS), new Float64Array(POINTS), new Float64Array(POINTS)];
  for (let i = 0; i < POINTS; i++) {
    x[i] = 400000 + r() * 300;
    y[i] = 5200000 + r() * 450;
    z[i] = 55 + (x[i]! - 400000) * 0.05 + r() * 3;
  }
  if (outlier) z[1004] = 115;
  return unsigned(writeLas14({ count: POINTS, x, y, z, intensity: new Uint16Array(POINTS), classification: new Uint8Array(POINTS).fill(2) }));
}

/** A LAS file without the header field that names the software that wrote it. */
export function unsigned(las: Uint8Array | ArrayBuffer): ArrayBuffer {
  const bytes = new Uint8Array(las).slice();
  bytes.fill(0, 58, 90);
  return bytes.buffer;
}

/** Open the file as `form`, beside the layers of the page: the storage has room for the index, or it has not and every seventh point is read. */
export async function openForm(v: Visit, form: Form, bytes: ArrayBuffer, name = SURVEY): Promise<void> {
  Object.assign(v.a.deps, { loadLocalSource: async (f: File) => ({ cloud: await loadLasFromFile(new File([bytes], f.name), f.name, 7), originalPointCount: POINTS, downsampled: true }) });
  const small = { readStorage: () => Promise.resolve({ available: true as const, quotaBytes: 1_000_000, usageBytes: 0 }) };
  await v.a.open(() => {}, bytes, name, form === 'a sample' ? small : {});
  await settled();
  expect(v.a.viewer.streamingCloud === null).toBe(form === 'a sample');
}

/** A page with the file open as `form`, alone. */
export async function openAs(b: Browser, form: Form, bytes: ArrayBuffer, name = SURVEY): Promise<Visit> {
  const v = await visit(b, { hashes: true, answer: () => 'confirm' });
  await openForm(v, form, bytes, name);
  return v;
}
