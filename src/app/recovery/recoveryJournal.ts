/**
 * recoveryJournal.ts — the storage and matching core of session recovery.
 *
 * The journal stores the same `.olvsession` JSON the Save session action
 * writes (never the point cloud), keyed by a fingerprint of the source it was
 * captured over. The fingerprint comes from the session's own `scanSummary`
 * (file name, source point count, extents, EPSG), so the journal adds no
 * second identity scheme: recovery offers a restore only when the reopened
 * source produces the same key AND `matchSessionToScan` calls it a strong
 * match, or when the two are one file read at another density
 * (`sameScanFile`), whose extents differ.
 *
 * Each page visit writes its own live entry for a source, under
 * {@link liveKeyOf}, so tabs on the same scan do not write over each other.
 * Work kept before a Replace is stored under {@link heldKey}. Entries read at
 * boot stay under the key they were stored with.
 *
 * Storage is IndexedDB, falling back to localStorage for entries up to
 * {@link LOCAL_STORAGE_MAX_BYTES}. A write refused for its size or the quota
 * is skipped; any other failure disables the journal. It never throws into
 * the app.
 */
import { settle } from '../settle';
import { canonicalJson } from '../../canonicalHash';
import { listedAs, recordBase, type SessionLayerRecord } from '../../io/sessionFrame';
import { sameScanFile } from '../../io/sourceFingerprint';
import type { InspectionSession, ScanMatch, SessionScanSummary } from '../../io/session';
import type { ViewDisplay } from '../../io/viewDisplay';

/** Largest session JSON the journal keeps. A larger session is skipped with a note. */
export const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
/** Largest entry the localStorage fallback accepts (its whole quota is often 5 MB). */
export const LOCAL_STORAGE_MAX_BYTES = 512 * 1024;
/** Entries kept, newest first; older ones are pruned on write. */
export const MAX_ENTRIES = 5;
/** Quiet period after the last interaction before a write. */
export const DEBOUNCE_MS = 1000;
/** Longest wait from the first interaction that asked for a write to that write, however steadily others follow. */
export const LONGEST_WAIT_MS = 5000;
/** Entries older than this are deleted on boot and never offered (7 days). */
export const MAX_ENTRY_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface RecoveryEntry {
  readonly v: 1;
  readonly key: string;
  readonly savedAt: number;
  readonly fileName: string;
  readonly summary: SessionScanSummary;
  readonly measurements: number;
  readonly annotations: number;
  readonly views: number;
  /** The serialised session, exactly as Save session writes it. */
  readonly json: string;
  /**
   * True for session work held for a scan that was not open (`buildHeldWorkEntry`).
   * Its `json` is a session document with no scan summary, so it is never
   * matched by fingerprint: the session code decides which open scan it names.
   */
  readonly heldWork?: true;
  /** Saved views left out because the entry would pass its size cap. */
  readonly viewsLeftOut?: number;
  /** The scans the work is on, when it is on another scan than the one of `summary`. */
  readonly workOn?: readonly string[];
  /** Name of the flight path shown over the scan, which the entry leaves out. */
  readonly flightPath?: string;
  /** Files attached to the annotations. The entry holds their names and not their bytes. */
  readonly attachedFiles?: number;
  /** The id of the last deletion of the whole journal that the page knew of when it stored the entry. */
  readonly after?: string;
}

/** The parts of an item or a saved view that name the layers it is on. */
interface StoredWork {
  readonly owner?: { readonly layerId?: unknown };
  readonly pickLayers?: unknown;
  readonly layerId?: unknown;
  readonly clipLayerId?: unknown;
  readonly attachments?: unknown;
}
interface StoredDoc {
  readonly measurements?: StoredWork[];
  readonly annotations?: StoredWork[];
  readonly views?: StoredWork[];
  readonly projectFrame?: { readonly layers?: Array<{ readonly layerId?: unknown; readonly sourceName?: unknown }> };
}

/** The names of the scans the work of a session is on. An item that names no scan of the frame is on `active`. */
function scansOfWork(doc: StoredDoc, active: string): string[] {
  const nameOf = new Map((doc.projectFrame?.layers ?? []).map((l) => [l?.layerId, l?.sourceName]));
  const named = [...(doc.measurements ?? []), ...(doc.annotations ?? []), ...(doc.views ?? [])].flatMap((x) => {
    const ids = [x?.owner?.layerId, ...(Array.isArray(x?.pickLayers) ? x.pickLayers as unknown[] : []), x?.layerId, x?.clipLayerId].filter((id) => typeof id === 'string' && id !== '');
    const names = ids.map((id) => nameOf.get(id)).filter((n): n is string => typeof n === 'string' && n !== '');
    return names.length > 0 ? names : [active];
  });
  return [...new Set(named)];
}

/** How many attached files the annotations of a document name, to spread into its entry. */
function attachedFilesOf(doc: StoredDoc): { attachedFiles?: number } {
  const attachedFiles = (doc.annotations ?? []).reduce((n, a) => n + (Array.isArray(a?.attachments) ? a.attachments.length : 0), 0);
  return attachedFiles > 0 ? { attachedFiles } : {};
}

export interface RecoveryStore {
  readonly backend: 'indexeddb' | 'localstorage';
  /**
   * Store an entry and evict past the caps. Entries whose keys are in `keep`
   * are never evicted. When they take every place the put rejects with
   * `held-full`, and when they leave too little space, with a size refusal
   * ({@link isSizeRefusal}); either changes nothing. With `leaving` the entry
   * is sent at once: its place is worked out from the entries this page last
   * saw, and it drops only what `spare` names. With no place left that way, the
   * store is read first. With `expected`, it is stored only while the store
   * still holds that copy: another tab may have stored newer work under the key.
   */
  put(entry: RecoveryEntry, keep?: readonly string[], leaving?: boolean, spare?: readonly string[], expected?: RecoveryEntry): Promise<void>;
  /** Delete an entry. With `savedAt` or `expectedJson`, only that version: another tab may have stored newer work under the key. */
  remove(key: string, savedAt?: number, expectedJson?: string): Promise<void>;
  /** Delete every entry. Another page that has the store open drops what it was about to write ({@link onCleared}). */
  clear(): Promise<void>;
  /** All entries, newest first. */
  list(): Promise<RecoveryEntry[]>;
  /**
   * Call `fn` when a put, a list or {@link checkCleared} finds that another page
   * deleted the journal. A put that finds it stores nothing and rejects.
   */
  onCleared?(fn: () => void): void;
  /** Look whether another page deleted the journal. */
  checkCleared?(): Promise<void>;
  /** When the whole journal was last deleted, as far as this page knows. */
  clearedAt?(): number;
}

/**
 * The entries to keep after storing `entry` over `rest` (newest first): the new
 * entry and every kept key first, then the newest others while the count and
 * byte caps allow. With `spare`, only those keys may be dropped: any other entry
 * may be the only copy another tab has. Throws `held-full`, with the keys of
 * the kept entries, or a size refusal when the new one does not fit beside
 * them.
 */
export function evict(entry: RecoveryEntry, rest: readonly RecoveryEntry[], keep: readonly string[] = [], maxBytes = Infinity, spare?: readonly string[]): RecoveryEntry[] {
  const others = rest.filter((e) => e.key !== entry.key);
  const held = others.filter((e) => keep.includes(e.key) || spare?.includes(e.key) === false);
  if (held.length >= MAX_ENTRIES) throw Object.assign(new Error('held-full'), { kept: held.map((e) => e.key) });
  const kept = [entry, ...held];
  let total = kept.reduce((n, e) => n + e.json.length, 0);
  if (total > maxBytes) throw new Error('too-large-for-localstorage');
  for (const e of others) {
    if (kept.length >= MAX_ENTRIES) break;
    if (held.includes(e) || total + e.json.length > maxBytes) continue;
    kept.push(e);
    total += e.json.length;
  }
  return kept.sort(newestFirst);
}

const fmt = (n: number | undefined): string => (Number.isFinite(n) ? (n as number).toPrecision(9) : '');

/**
 * The source fingerprint key, or null when the summary is too thin to
 * identify a source (no name or no finite extents).
 */
export function fingerprintKey(s: Partial<SessionScanSummary> | undefined): string | null {
  if (!s || typeof s.fileName !== 'string' || s.fileName === '') return null;
  if (![s.width, s.depth, s.height].every((x) => Number.isFinite(x))) return null;
  return [s.fileName.toLowerCase(), s.sourcePoints ?? '', fmt(s.width), fmt(s.depth), fmt(s.height), s.epsg ?? ''].join('|');
}

/**
 * Whether two summaries name one source: the same {@link fingerprintKey}, or
 * one file read at another density. A summary with no key names none.
 */
export function sameSource(a: SessionScanSummary, b: SessionScanSummary): boolean {
  const key = fingerprintKey(a);
  return key !== null && (key === fingerprintKey(b) || sameScanFile(a, b));
}

/** A new id for a page visit. `getRandomValues` also works on a page served over plain HTTP. */
export const newVisit = (): string => Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(36)).join('-');

/** The store key of the live entry the page visit `visit` writes for the source of `e`. */
export const liveKeyOf = (e: Pick<RecoveryEntry, 'key'>, visit: string): string => `${e.key}#visit-${visit}`;

/**
 * The store key for work held for restore, apart from the live entries
 * ({@link liveKeyOf}), so writes for the open source never replace it.
 */
export const heldKey = (e: RecoveryEntry): string => `${fingerprintKey(e.summary) ?? e.key}#${e.savedAt}`;

/** Whether a failed put was the browser's storage quota or an entry too large for the store: skip it, keep journaling. */
export const isSizeRefusal = (err: unknown): boolean => {
  const { name, message } = (err ?? {}) as { name?: unknown; message?: unknown };
  return message === 'too-large-for-localstorage' || name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
};

export type BuildResult =
  | { readonly entry: RecoveryEntry }
  | { readonly skip: 'no-source' | 'no-work' | 'too-large' | 'unreadable' };

/** Turn a serialised session into a journal entry, or say why it is not kept. */
export function buildEntry(json: string, now: number, maxBytes = MAX_ENTRY_BYTES): BuildResult {
  // UTF-8 size is between length and 3 x length; encode only when it could matter.
  if (json.length > maxBytes || (json.length * 3 > maxBytes && new TextEncoder().encode(json).length > maxBytes)) {
    return { skip: 'too-large' };
  }
  let doc: StoredDoc & { scanSummary?: SessionScanSummary };
  try {
    doc = JSON.parse(json);
  } catch {
    return { skip: 'unreadable' };
  }
  const key = fingerprintKey(doc.scanSummary);
  if (!key || !doc.scanSummary) return { skip: 'no-source' };
  const measurements = doc.measurements?.length ?? 0;
  const annotations = doc.annotations?.length ?? 0;
  const views = doc.views?.length ?? 0;
  if (measurements + annotations + views === 0) return { skip: 'no-work' };
  const { fileName } = doc.scanSummary;
  const workOn = scansOfWork(doc, fileName);
  return {
    entry: {
      v: 1, key, savedAt: now, fileName, summary: doc.scanSummary, measurements, annotations, views, json,
      ...(workOn.some((n) => n !== fileName) ? { workOn } : {}), ...attachedFilesOf(doc),
    },
  };
}

/**
 * The ids of the measurements and annotations a held-work document carries. A
 * saved view has no id, so its scan, name and camera to the millimetre stand for it.
 */
export function heldWorkItemIds(json: string): string[] {
  type View = { name?: unknown; layerId?: unknown; camera?: { position?: number[]; target?: number[] } };
  try {
    const doc = JSON.parse(json) as { measurements?: Array<{ id?: unknown }>; annotations?: Array<{ id?: unknown }>; views?: View[] };
    const views = (doc.views ?? []).map((v) =>
      JSON.stringify(['view', v?.layerId, v?.name, ...[...(v?.camera?.position ?? []), ...(v?.camera?.target ?? [])].map((c) => Math.round(c * 1000))]));
    return [...[...(doc.measurements ?? []), ...(doc.annotations ?? [])].map((x) => x?.id).filter((id): id is string => typeof id === 'string'), ...views];
  } catch {
    return [];
  }
}

/** The parts of a stored document that its coordinates are read from. A document of held work states no scan. */
interface FramedDoc<T> {
  readonly scanSummary?: { readonly streamOrigin?: readonly number[] };
  readonly origin?: readonly number[];
  readonly projectFrame?: { readonly projectOrigin: readonly number[]; readonly layers: readonly SessionLayerRecord[] };
  readonly measurements?: readonly T[];
  readonly annotations?: readonly T[];
  readonly views?: ReadonlyArray<{ readonly name: string; readonly layerId?: string; readonly camera: { readonly position: readonly number[]; readonly target: readonly number[] } }>;
}

/** Places closer than this on each axis are one place: moving between frames rounds the last digits. */
const ONE_PLACE = 1e-8;
const samePlace = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((c, i) => Math.abs(c - b[i]!) <= ONE_PLACE);

/** Where the coordinates of an item or a view on the layer `id` start, in survey coordinates: with `own`, at the origin of that layer's file. */
function baseIn(doc: FramedDoc<unknown>, id: string | undefined, own: boolean): readonly number[] {
  const on = doc.projectFrame?.layers.find((l) => l.layerId === id);
  return (!on ? doc.projectFrame?.projectOrigin ?? doc.origin : own ? on.sourceOrigin : recordBase(on)) ?? [0, 0, 0];
}

/**
 * Whether the stored document `json` has every measurement, annotation and
 * saved view of the document `of`. A view has no id, so its name, with or
 * without the number the list adds, and its camera in survey coordinates stand
 * for it. A document that cannot be read has nothing.
 */
export function hasAllWorkOf(json: string, of: string): boolean {
  const read = (text: string): { readonly ids: ReadonlySet<unknown>; readonly views: ReadonlyArray<{ readonly name: string; readonly at: readonly number[] }> } => {
    const doc = JSON.parse(text) as FramedDoc<{ readonly id?: unknown }>;
    const views = (doc.views ?? []).map(({ name, layerId, camera }) => {
      // A view of a streamed scan names no layer. Beside other scans the summary states the origin of the stream.
      const base = (layerId ? undefined : doc.scanSummary?.streamOrigin) ?? baseIn(doc, layerId, !doc.scanSummary);
      return { name, at: [camera.position, camera.target].flatMap((p) => p.map((c, k) => c + base[k]!)) };
    });
    return { ids: new Set([...(doc.measurements ?? []), ...(doc.annotations ?? [])].map((x) => x.id)), views };
  };
  try {
    const [all, some] = [read(json), read(of)];
    return [...some.ids].every((id) => all.ids.has(id))
      && some.views.every((v) => all.views.some((x) => listedAs(x.name, v.name) && samePlace(x.at, v.at)));
  } catch {
    return false;
  }
}

/** A held-work document without its views and the scans only they name, with their count, or null when it has no views or nothing else. */
function withoutViews(json: string): { json: string; views: number } | null {
  type Item = { owner?: { layerId?: string }; pickLayers?: string[] };
  try {
    const doc = JSON.parse(json) as { views?: Array<{ layerId?: string; clipLayerId?: string }>; measurements?: Item[]; annotations?: Item[]; projectFrame?: { layers: Array<{ layerId: string }> } };
    const items = [...(doc.measurements ?? []), ...(doc.annotations ?? [])];
    if (!doc.views?.length || items.length === 0) return null;
    const named = new Set(items.flatMap((x) => [x.owner?.layerId, ...(x.pickLayers ?? [])]));
    const viewed = new Set(doc.views.flatMap((v) => [v?.layerId, v?.clipLayerId]));
    const frame = doc.projectFrame;
    return {
      views: doc.views.length,
      json: JSON.stringify({ ...doc, views: [], ...(frame ? { projectFrame: { ...frame, layers: frame.layers.filter((l) => named.has(l.layerId) || !viewed.has(l.layerId)) } } : {}) }),
    };
  } catch {
    return null;
  }
}

/**
 * Turn a held-work document (`app/heldWorkDoc.ts`) into a journal entry under
 * `key`, or say why it is not kept. The same size cap as a live entry applies,
 * and a document over it is kept without its views when that makes it fit;
 * the entry states how many were left out.
 * The entry is named after every scan the work names: all of them must be
 * open for it to be placed.
 */
export function buildHeldWorkEntry(json: string, now: number, key = `held-work#${now}`, maxBytes = MAX_ENTRY_BYTES): BuildResult {
  if (json.length > maxBytes || (json.length * 3 > maxBytes && new TextEncoder().encode(json).length > maxBytes)) {
    const items = withoutViews(json);
    if (items === null) return { skip: 'too-large' };
    const built = buildHeldWorkEntry(items.json, now, key, maxBytes);
    return 'entry' in built ? { entry: { ...built.entry, viewsLeftOut: items.views } } : built;
  }
  let doc: StoredDoc;
  try {
    doc = JSON.parse(json);
  } catch {
    return { skip: 'unreadable' };
  }
  const measurements = doc.measurements?.length ?? 0;
  const annotations = doc.annotations?.length ?? 0;
  const views = doc.views?.length ?? 0;
  if (measurements + annotations + views === 0) return { skip: 'no-work' };
  const names = [...new Set((doc.projectFrame?.layers ?? []).map((l) => l?.sourceName).filter((n): n is string => typeof n === 'string' && n !== ''))];
  const fileName = (names.join(' and ') || 'a scan that is not open').slice(0, 200);
  // The summary holds a name only, so `fingerprintKey` reads it as no source.
  const summary = { fileName } as SessionScanSummary;
  return { entry: { v: 1, key, savedAt: now, fileName, summary, measurements, annotations, views, json, heldWork: true, ...attachedFilesOf(doc) } };
}

/**
 * Whether a journal entry may be restored onto the source that is open now.
 * Both the key and the full scan match must agree; anything short of a strong
 * match is a refusal. One file read at another density is the exception: the
 * match compares extents and the lowest point, which a sample moves.
 */
export function entryMatchesSource(
  entry: RecoveryEntry,
  loaded: SessionScanSummary | undefined,
  match: (summary: SessionScanSummary, loaded: SessionScanSummary) => ScanMatch,
): boolean {
  if (entry.heldWork || !loaded || !sameSource(entry.summary, loaded)) return false;
  return sameScanFile(entry.summary, loaded) || match(entry.summary, loaded).verdict === 'strong';
}

/** Fields that are not saved work: who wrote the file, over which scan and up axis, and where the live camera was. */
const NOT_WORK: ReadonlySet<string> = new Set(['app', 'kind', 'version', 'software', 'scanSummary', 'upFrame', 'camera', 'layerId', 'layerName']);

/**
 * Fields of an item that the app writes on its own: the record of its source
 * and its survey position, which a restore adds, and the grade and the figures
 * read from the points under it. The corridor width and percentile of a
 * profile are settings, and are not among them.
 */
const REWRITTEN: ReadonlySet<string> = new Set([
  'sourceRecord', 'worldPosition', 'trust', 'profileProvenance', 'profileChart', 'profileChartResidentOnly', 'profileWithheld', 'profileMethod',
  'profileCoverageNote', 'profileFileRead', 'volume', 'volumeResidentOnly', 'derivedUpAxis', 'derivedWithheld',
]);
const asMade = (item: object): Record<string, unknown> => Object.fromEntries(Object.entries(item).filter(([k]) => !REWRITTEN.has(k)));

/**
 * Whether reading kept a stored value. An item or field the parser skipped, as
 * one written by a newer version, is absent from what it returned. `closed: false`
 * on an open line is read as no flag, which means the same.
 */
function wasRead(stored: unknown, read: unknown): boolean {
  if (stored === null || stored === undefined) return true;
  if (Array.isArray(stored)) return stored.length === 0 || (Array.isArray(read) && read.length === stored.length && stored.every((x, i) => wasRead(x, read[i])));
  if (typeof stored !== 'object') return stored === read;
  const keys = Object.entries(stored);
  return keys.length === 0 || (typeof read === 'object' && read !== null && keys.every(([k, x]) => (k === 'closed' && x === false) || wasRead(x, (read as Record<string, unknown>)[k])));
}

/**
 * Whether the page's session (`page`) already holds everything in a saved copy
 * (`saved`) of the same source: each measurement, annotation and saved view
 * unchanged, and every other field the copy sets, the live camera aside. Layer
 * ids are minted per page, so an item's owner is not compared, nor is what the
 * app writes on an item itself ({@link REWRITTEN}). A session that records a
 * project frame (several scans) never counts as held, nor does one that cannot
 * be read, in whole or in part.
 */
export function pageHolds(page: string, saved: string, parse: (json: string) => InspectionSession): boolean {
  let open: InspectionSession;
  let copy: InspectionSession;
  try {
    open = parse(page);
    copy = parse(saved);
    const stored = Object.entries(JSON.parse(saved) as Record<string, unknown>);
    if (!stored.every(([k, x]) => NOT_WORK.has(k) || wasRead(x, (copy as unknown as Record<string, unknown>)[k]))) return false;
  } catch {
    return false;
  }
  if (open.projectFrame || copy.projectFrame || copy.loadNotes) return false;
  // The layers of a display record are compared by file: their ids are of a page.
  const display = (d: unknown): unknown => {
    const v = d as ViewDisplay | undefined;
    return v?.layers ? { ...v, layers: v.layers.map(({ source: s, colorMode }) => [s.contentFingerprint ?? s.sourceFingerprint, colorMode]) } : v ?? null;
  };
  const item = ({ owner: _owner, pickLayers: _picks, display: d, ...rest }: Record<string, unknown>): string => canonicalJson({ ...asMade(rest), display: display(d) });
  const lists = ['measurements', 'annotations', 'views'] as const;
  for (const list of lists) {
    const here = new Set((open[list] as unknown as Record<string, unknown>[]).map(item));
    if (!(copy[list] as unknown as Record<string, unknown>[]).every((x) => here.has(item(x)))) return false;
  }
  const field = (s: InspectionSession, k: string): string => {
    const v = (s as unknown as Record<string, unknown>)[k] ?? null;
    return canonicalJson(k === 'display' ? display(v ?? undefined) : v);
  };
  return Object.keys(copy).every((k) => NOT_WORK.has(k) || (lists as readonly string[]).includes(k) || field(copy, k) === field(open, k));
}

/**
 * The ids of the items two stored documents hold in two states: a measurement
 * or an annotation with the same id that was renamed, moved or edited in
 * between. They are compared in survey coordinates, leaving out what
 * {@link pageHolds} leaves out. Throws when a document cannot be read.
 */
export function itemsInOtherState(a: string, b: string): unknown[] {
  type Item = { id?: unknown; owner?: { layerId?: string; frame?: string }; points?: number[][]; localPosition?: { x: number; y: number; z: number } };
  const itemsOf = (json: string): Map<unknown, { readonly text: string; readonly at: readonly number[] }> => {
    const doc = JSON.parse(json) as FramedDoc<Item>;
    return new Map([...(doc.measurements ?? []), ...(doc.annotations ?? [])].map((x) => {
      const { id, owner, points = [], localPosition: p, pickLayers: _picks, cameraState: _camera, ...rest } = x as Item & Record<string, unknown>;
      const base = baseIn(doc, owner?.layerId, owner?.frame !== 'project');
      // The same open line may be written with or without its flag, and an absent note means an empty one.
      const text = canonicalJson(Object.fromEntries(Object.entries(asMade(rest)).filter(([, v]) => v !== false && v !== '' && v !== null)));
      return [id, { text, at: [...points, ...(p ? [[p.x, p.y, p.z]] : [])].flatMap((q) => q.map((c, k) => c + base[k]!)) }];
    }));
  };
  const was = itemsOf(b);
  return [...itemsOf(a)].filter(([id, x]) => {
    const y = was.get(id);
    return !!y && (x.text !== y.text || !samePlace(x.at, y.at));
  }).map(([id]) => id);
}

/** Whether two stored documents hold one item in two states. A document that cannot be read counts as another state. */
export function holdsOtherState(a: string, b: string): boolean {
  try {
    return itemsInOtherState(a, b).length > 0;
  } catch {
    return true;
  }
}

interface DebounceTimers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (h: unknown) => void;
  now: () => number;
}

const REAL_TIMERS: DebounceTimers = {
  set: (fn, t) => setTimeout(fn, t),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  now: () => performance.now(),
};

/**
 * Runs `run` once `ms` have passed with no further `schedule`, and at the
 * latest `longest` after the first one, so steady calls do not put it off for
 * good. One pending one-shot timeout at most, with injectable timers.
 */
export function createDebouncer(
  run: () => void,
  ms: number,
  longest: number,
  timers: DebounceTimers = REAL_TIMERS,
): { schedule(): void; flush(): void; cancel(): void; readonly pending: boolean } {
  let handle: unknown = null;
  let due = 0;
  const fire = (): void => {
    handle = null;
    run();
  };
  return {
    schedule() {
      const now = timers.now();
      if (handle === null) due = now + longest;
      else timers.clear(handle);
      handle = timers.set(fire, Math.max(0, Math.min(ms, due - now)));
    },
    flush() {
      if (handle === null) return;
      timers.clear(handle);
      fire();
    },
    cancel() {
      if (handle !== null) timers.clear(handle);
      handle = null;
    },
    get pending() {
      return handle !== null;
    },
  };
}

function isEntry(x: unknown): x is RecoveryEntry {
  const e = x as RecoveryEntry;
  return !!e && e.v === 1 && typeof e.key === 'string' && typeof e.json === 'string' && e.json.length <= MAX_ENTRY_BYTES && Number.isFinite(e.savedAt) && !!e.summary;
}

const newestFirst = (a: RecoveryEntry, b: RecoveryEntry): number => b.savedAt - a.savedAt;

/** Whether the store still holds the copy `expected`, unchanged. */
const stillStored = (rows: readonly RecoveryEntry[], expected: RecoveryEntry): boolean =>
  rows.some((e) => e.key === expected.key && e.savedAt === expected.savedAt && e.json === expected.json);

/** Rejection of a put that another page's deletion of the journal came before. */
const clearedElsewhere = (): Error => Object.assign(new Error('cleared-elsewhere'), { name: 'ClearedElsewhere' });

/** The localStorage key that holds the id of the last deletion. */
const LOCAL_CLEARED_KEY = 'olv:recovery:cleared';

/** The entries of the localStorage fallback, newest first. */
function readLocal(storage: Pick<Storage, 'getItem'>, key: string): RecoveryEntry[] {
  const raw = storage.getItem(key);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isEntry).sort(newestFirst).slice(0, MAX_ENTRIES) : [];
  } catch {
    return [];
  }
}

/** The localStorage fallback: one JSON array under one key. */
export function createLocalStore(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, key = 'olv:recovery:journal'): RecoveryStore {
  let known = storage.getItem(LOCAL_CLEARED_KEY);
  let tell: () => void = () => {};
  /** Whether another page deleted the journal since this one last looked. */
  const wasCleared = (): boolean => {
    const id = storage.getItem(LOCAL_CLEARED_KEY);
    if (id === known) return false;
    known = id;
    tell();
    return true;
  };
  const read = (): RecoveryEntry[] => readLocal(storage, key);
  const write = (list: RecoveryEntry[]): void => {
    if (list.length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(list));
  };
  return {
    backend: 'localstorage',
    put: (entry, keep, _leaving, spare, expected) => settle(() => {
      if (entry.json.length > LOCAL_STORAGE_MAX_BYTES) throw new Error('too-large-for-localstorage');
      const late = wasCleared();
      const before = read();
      if (expected && !stillStored(before, expected)) return;
      if (late) throw clearedElsewhere();
      write(evict(entry, before, keep, LOCAL_STORAGE_MAX_BYTES, spare));
    }),
    remove: (k, savedAt, expectedJson) => settle(() => write(read().filter((e) =>
      e.key !== k || (savedAt !== undefined && e.savedAt !== savedAt) || (expectedJson !== undefined && e.json !== expectedJson)))),
    clear: () => settle(() => {
      storage.removeItem(key);
      const marked = markLocalClear(storage);
      known = storage.getItem(LOCAL_CLEARED_KEY);
      // Unmarked, another tab stores its open work again.
      if (!marked) throw new Error('clear-not-marked');
    }),
    list: () => settle(() => { wasCleared(); return read(); }),
    onCleared: (fn) => { tell = fn; },
    checkCleared: () => settle(() => { wasCleared(); }),
  };
}

/** Record that the journal was deleted, for a page that writes to localStorage. False when it is refused, as in a full store. */
function markLocalClear(storage: Pick<Storage, 'setItem'>): boolean {
  try {
    storage.setItem(LOCAL_CLEARED_KEY, newVisit());
    return true;
  } catch {
    return false;
  }
}

/** Delete the localStorage fallback copy, wherever it was left. False when it is still there or cannot be read. Never throws. */
export function removeLocalFallback(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined,
  key = 'olv:recovery:journal',
): boolean {
  if (!storage) return true;
  let gone = false;
  try {
    storage.removeItem(key);
    gone = storage.getItem(key) === null;
  } catch {
    // Reported by the result.
  }
  // After the removal, which makes room for the mark in a full store.
  markLocalClear(storage);
  return gone;
}

/** Whether an entry is past {@link MAX_ENTRY_AGE_MS}. A future timestamp counts as fresh. */
export const isStale = (e: RecoveryEntry, now: number, maxAge = MAX_ENTRY_AGE_MS): boolean => now - e.savedAt > maxAge;

/** The newest fresh entry that may be restored onto the open source, or null. Entries are newest first. */
export const newestMatch = (
  entries: readonly RecoveryEntry[],
  loaded: readonly (SessionScanSummary | undefined)[],
  now: number,
  match: (summary: SessionScanSummary, loaded: SessionScanSummary) => ScanMatch,
): RecoveryEntry | null => entries.find((e) => !isStale(e, now) && loaded.some((l) => entryMatchesSource(e, l, match))) ?? null;

/**
 * Delete every entry older than the age limit and return the rest, newest
 * first. Deletion failures are ignored here; stale entries are still never
 * returned, so they are never offered.
 */
export async function pruneStale(store: RecoveryStore, now: number, maxAge = MAX_ENTRY_AGE_MS): Promise<RecoveryEntry[]> {
  const all = await store.list();
  const fresh: RecoveryEntry[] = [];
  for (const e of all) {
    if (isStale(e, now, maxAge)) await store.remove(e.key, e.savedAt).catch(() => {});
    else fresh.push(e);
  }
  return fresh;
}

const DB_NAME = 'olv-recovery';
const STORE = 'entries';

/**
 * The row that records the last deletion of the whole journal. It is written in
 * the transaction of the deletion and holds no work. An entry stored by a page
 * that did not know of that deletion is not read, and is deleted when met.
 */
interface Cleared { readonly key: typeof CLEARED_KEY; readonly id: string; readonly at: number }
const CLEARED_KEY = '#cleared';
const isCleared = (x: unknown): x is Cleared => (x as Cleared | undefined)?.key === CLEARED_KEY;
/** The `after` of an entry whose page read a store with no deletion in it, so any deletion came later. */
const NO_CLEAR = '';
/** Whether `e` was stored after the deletion `c`. A page of v0.7.2 writes no id, so its entries go by their time. */
const isAfter = (e: RecoveryEntry, c: Cleared | undefined): boolean => !c || (e.after !== undefined ? e.after === c.id : e.savedAt >= c.at);

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
}

/** The IndexedDB store. Rejects when IndexedDB is absent or refuses to open. */
export async function openIndexedDbStore(idb: IDBFactory): Promise<RecoveryStore> {
  const open = idb.open(DB_NAME, 1);
  open.onupgradeneeded = () => {
    if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE, { keyPath: 'key' });
  };
  const db = await req(open);
  // The entries as this page last read or changed them, newest first and without their text. A put that cannot wait for a read goes by them.
  let seen: readonly RecoveryEntry[] = [];
  const see = (rows: readonly RecoveryEntry[]): void => { seen = rows.map((e) => ({ ...e, json: '' })).sort(newestFirst); };
  // The last deletion this page knows of: null before the store was first read.
  let known: Cleared | undefined | null = null;
  let tell: () => void = () => {};
  /** Take note of the deletion `c` found in the store by a call made when `asked` was known. True when that call came before it. */
  const meet = (c: Cleared | undefined, asked: typeof known): boolean => {
    if (asked !== null && c?.id === asked?.id) return false;
    // A deletion by this page, or one met by another call, is known already.
    if (known !== asked) return asked !== null;
    known = c;
    if (asked === null) return false;
    see([]);
    tell();
    return true;
  };
  /** The entries, newest first, and whether another page deleted the journal since `asked`. */
  const all = async (s: IDBObjectStore, asked: typeof known, drop: boolean): Promise<{ rows: RecoveryEntry[]; late: boolean; left: boolean }> => {
    const found = (await req(s.getAll())) as unknown[];
    const cleared = found.find(isCleared);
    const late = meet(cleared, asked);
    const entries = found.filter(isEntry).sort(newestFirst);
    const rows = entries.filter((e) => isAfter(e, cleared));
    const before = entries.filter((e) => !rows.includes(e));
    if (drop) await Promise.all(before.map((e) => req(s.delete(e.key))));
    see(rows);
    return { rows, late, left: before.length > 0 && !drop };
  };
  /** One change to the store. It is one transaction, so no other tab can change the entries between its steps, and it is done once that has committed. */
  const change = async (steps: (s: IDBObjectStore, t: IDBTransaction) => Promise<unknown>): Promise<void> => {
    const t = db.transaction(STORE, 'readwrite');
    const committed = new Promise<void>((resolve, reject) => {
      t.oncomplete = () => resolve();
      t.onabort = () => reject(t.error ?? new Error('IndexedDB transaction aborted'));
    });
    // Reported below; without this a refused step would leave it unhandled.
    committed.catch(() => {});
    await steps(t.objectStore(STORE), t);
    await committed;
  };
  return {
    backend: 'indexeddb',
    put: async (given, keep = [], leaving = false, spare, expected) => {
      let gone: readonly RecoveryEntry[] = [];
      const asked = known;
      const { after: _after, ...own } = given;
      const entry: RecoveryEntry = asked === null ? own : { ...own, after: asked?.id ?? NO_CLEAR };
      await change(async (s, t) => {
        // Another tab can have freed a place since the entries were last seen.
        const atOnce = leaving && !expected && seen.filter((e) => e.key !== entry.key && keep.includes(e.key)).length < MAX_ENTRIES;
        const { rows: before, late } = atOnce ? { rows: seen, late: false } : await all(s, asked, true);
        if (expected && !stillStored(before, expected)) return;
        if (late) throw clearedElsewhere();
        const counted = atOnce ? before.filter((e) => keep.includes(e.key) || spare?.includes(e.key)) : before;
        const kept = evict(entry, counted, keep, Infinity, spare).map((e) => e.key);
        gone = counted.filter((e) => !kept.includes(e.key));
        // A page that is going away sends its next put before this one has committed, and that one counts this entry.
        see([entry, ...before.filter((e) => e.key !== entry.key && !gone.includes(e))]);
        const sent = [req(s.put(entry)), ...gone.map((old) => req(s.delete(old.key)))];
        if (atOnce) t.commit?.();
        return Promise.all(sent);
      }).catch((err: unknown) => {
        // Refused, it replaced nothing.
        see([...seen, ...gone]);
        throw err;
      });
    },
    remove: (key, savedAt, expectedJson) => change(async (s) => {
      if (savedAt !== undefined || expectedJson !== undefined) {
        const row = (await req(s.get(key))) as RecoveryEntry | undefined;
        if ((savedAt !== undefined && row?.savedAt !== savedAt) || (expectedJson !== undefined && row?.json !== expectedJson)) return undefined;
      }
      see(seen.filter((e) => e.key !== key));
      return req(s.delete(key));
    }),
    clear: async () => {
      const before = known;
      const mine: Cleared = { key: CLEARED_KEY, id: newVisit(), at: Date.now() };
      // Known from here on: the store applies what this page sends next after the deletion.
      known = mine;
      see([]);
      await change((s) => Promise.all([req(s.clear()), req(s.put(mine))])).catch((err: unknown) => {
        if (known === mine) known = before;
        throw err;
      });
    },
    list: async () => {
      const asked = known;
      let { rows, left } = await all(db.transaction(STORE, 'readonly').objectStore(STORE), asked, false);
      if (left) await change(async (s) => { ({ rows, left } = await all(s, known, true)); });
      return rows.slice(0, MAX_ENTRIES);
    },
    onCleared: (fn) => { tell = fn; },
    checkCleared: async () => {
      const asked = known;
      const row: unknown = await req(db.transaction(STORE, 'readonly').objectStore(STORE).get(CLEARED_KEY));
      meet(isCleared(row) ? row : undefined, asked);
    },
    clearedAt: () => known?.at ?? -Infinity,
  };
}

/**
 * Copy the localStorage fallback entries into `target` without displacing
 * anything it already holds. An entry is skipped when `target` has the same key
 * with a savedAt at or after its own. The rest are put oldest first, with every
 * key already in `target` and every key moved so far kept, so no existing entry
 * is evicted; the first rejection (for example `held-full`) stops the move and
 * propagates. An entry older than the last deletion of the journal is not
 * moved. The fallback key is then removed only if every other entry it holds by
 * then, one that another tab wrote during the move included, is present in
 * `target`, as itself or as a newer copy of the same key. Returns the number of
 * fallback entries confirmed present after that check.
 */
export async function migrateLocalFallback(
  target: RecoveryStore,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  key = 'olv:recovery:journal',
): Promise<number> {
  const have = new Map((await target.list()).map((e) => [e.key, e.savedAt] as const));
  const clearedAt = target.clearedAt?.() ?? -Infinity;
  const inFallback = (): RecoveryEntry[] => readLocal(storage, key).filter((e) => e.savedAt >= clearedAt);
  const entries = inFallback().reverse();
  const keep = [...have.keys()];
  for (const e of entries) {
    const present = have.get(e.key);
    if (present !== undefined && present >= e.savedAt) continue;
    await target.put(e, keep);
    if (!keep.includes(e.key)) keep.push(e.key);
  }
  const after = new Map((await target.list()).map((e) => [e.key, e.savedAt] as const));
  const moved = (e: RecoveryEntry): boolean => (after.get(e.key) ?? -Infinity) >= e.savedAt;
  if (entries.every(moved) && inFallback().every(moved) && storage.getItem(key) !== null) storage.removeItem(key);
  return entries.filter(moved).length;
}

/**
 * Open the best available store: IndexedDB, else localStorage, else null.
 * Each candidate is probed with a read so a store that opens but cannot be
 * used (some private modes) falls through instead of failing later. `refused`
 * is told why an IndexedDB that is there could not be used.
 */
export async function openRecoveryStore(env: {
  indexedDB?: IDBFactory | undefined;
  localStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined;
}, refused?: (why: unknown) => void): Promise<RecoveryStore | null> {
  if (env.indexedDB) {
    try {
      const store = await openIndexedDbStore(env.indexedDB);
      await store.list();
      if (env.localStorage) {
        try {
          await migrateLocalFallback(store, env.localStorage);
        } catch {
          // The fallback copy stays where it is.
        }
      }
      return store;
    } catch (err) {
      // Fall through to localStorage.
      refused?.(err);
    }
  }
  if (env.localStorage) {
    try {
      const probe = 'olv:recovery:probe';
      env.localStorage.setItem(probe, '1');
      env.localStorage.removeItem(probe);
      return createLocalStore(env.localStorage);
    } catch {
      // No usable storage.
    }
  }
  return null;
}
