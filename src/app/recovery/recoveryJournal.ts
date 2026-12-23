/**
 * recoveryJournal.ts — the storage and matching core of session recovery.
 *
 * The journal stores the same `.olvsession` JSON the Save session action
 * writes (never the point cloud), keyed by a fingerprint of the source it was
 * captured over. The fingerprint comes from the session's own `scanSummary`
 * (file name, source point count, extents, EPSG), so the journal adds no
 * second identity scheme: recovery offers a restore only when the reopened
 * source produces the same key AND `matchSessionToScan` calls it a strong
 * match.
 *
 * Each source has one live entry under its fingerprint key. Work held for a
 * restore (read at boot, or kept before a Replace) is stored under
 * {@link heldKey}, so the live entry keeps being written beside it.
 *
 * Storage is IndexedDB, falling back to localStorage for entries up to
 * {@link LOCAL_STORAGE_MAX_BYTES}. A write refused for its size or the quota
 * is skipped; any other failure disables the journal. It never throws into
 * the app.
 */
import { settle } from '../settle';
import { canonicalJson } from '../../canonicalHash';
import type { InspectionSession, ScanMatch, SessionScanSummary } from '../../io/session';

/** Largest session JSON the journal keeps. A larger session is skipped with a note. */
export const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
/** Largest entry the localStorage fallback accepts (its whole quota is often 5 MB). */
export const LOCAL_STORAGE_MAX_BYTES = 512 * 1024;
/** Entries kept, newest first; older ones are pruned on write. */
export const MAX_ENTRIES = 5;
/** Quiet period after the last interaction before a write. */
export const DEBOUNCE_MS = 3000;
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
}

export interface RecoveryStore {
  readonly backend: 'indexeddb' | 'localstorage';
  /**
   * Store an entry and evict past the caps. Entries whose keys are in `keep`
   * are never evicted; when they and the new entry do not fit, the put
   * rejects with `held-full` and changes nothing.
   */
  put(entry: RecoveryEntry, keep?: readonly string[]): Promise<void>;
  remove(key: string): Promise<void>;
  clear(): Promise<void>;
  /** All entries, newest first. */
  list(): Promise<RecoveryEntry[]>;
}

/**
 * The entries to keep after storing `entry` over `rest` (newest first): the new
 * entry and every kept key first, then the newest others while the count and
 * byte caps allow. Throws `held-full` when the kept entries alone do not fit.
 */
export function evict(entry: RecoveryEntry, rest: readonly RecoveryEntry[], keep: readonly string[] = [], maxBytes = Infinity): RecoveryEntry[] {
  const others = rest.filter((e) => e.key !== entry.key);
  const held = others.filter((e) => keep.includes(e.key));
  const kept = [entry, ...held];
  let total = kept.reduce((n, e) => n + e.json.length, 0);
  if (kept.length > MAX_ENTRIES || total > maxBytes) throw new Error('held-full');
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
 * The store key for work held for restore, apart from the source's live entry
 * (keyed by {@link fingerprintKey}) so writes for the open source never replace it.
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
  let doc: { scanSummary?: SessionScanSummary; measurements?: unknown[]; annotations?: unknown[]; views?: unknown[] };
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
  return {
    entry: { v: 1, key, savedAt: now, fileName: doc.scanSummary.fileName, summary: doc.scanSummary, measurements, annotations, views, json },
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
  let doc: { measurements?: unknown[]; annotations?: unknown[]; views?: unknown[]; projectFrame?: { layers?: Array<{ sourceName?: unknown }> } };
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
  return { entry: { v: 1, key, savedAt: now, fileName, summary, measurements, annotations, views, json, heldWork: true } };
}

/**
 * Whether a journal entry may be restored onto the source that is open now.
 * Both the key and the full scan match must agree; anything short of a strong
 * match is a refusal.
 */
export function entryMatchesSource(
  entry: RecoveryEntry,
  loaded: SessionScanSummary | undefined,
  match: (summary: SessionScanSummary, loaded: SessionScanSummary) => ScanMatch,
): boolean {
  if (entry.heldWork) return false;
  const key = fingerprintKey(loaded);
  if (!loaded || key === null || key !== fingerprintKey(entry.summary)) return false;
  return match(entry.summary, loaded).verdict === 'strong';
}

/** Fields that say who wrote the file, over which scan, and where the live camera was: none of them is saved work. */
const NOT_WORK: ReadonlySet<string> = new Set(['app', 'kind', 'version', 'software', 'scanSummary', 'camera', 'layerId', 'layerName']);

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
 * ids are minted per page, so an item's owner is not compared, and a session
 * that records a project frame (several scans) never counts as held. A session
 * that cannot be read is not held either, nor is one with a part that cannot.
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
  const item = ({ owner: _owner, pickLayers: _picks, ...rest }: Record<string, unknown>): string => canonicalJson(rest);
  const lists = ['measurements', 'annotations', 'views'] as const;
  for (const list of lists) {
    const here = new Set((open[list] as unknown as Record<string, unknown>[]).map(item));
    if (!(copy[list] as unknown as Record<string, unknown>[]).every((x) => here.has(item(x)))) return false;
  }
  const field = (s: InspectionSession, k: string): string => canonicalJson((s as unknown as Record<string, unknown>)[k] ?? null);
  return Object.keys(copy).every((k) => NOT_WORK.has(k) || (lists as readonly string[]).includes(k) || field(copy, k) === field(open, k));
}

interface DebounceTimers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (h: unknown) => void;
}

const REAL_TIMERS: DebounceTimers = {
  set: (fn, t) => setTimeout(fn, t),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** A trailing-edge debounce with injectable timers. One pending one-shot timeout at most. */
export function createDebouncer(
  run: () => void,
  ms: number,
  timers: DebounceTimers = REAL_TIMERS,
): { schedule(): void; flush(): void; cancel(): void; readonly pending: boolean } {
  let handle: unknown = null;
  const fire = (): void => {
    handle = null;
    run();
  };
  return {
    schedule() {
      if (handle !== null) timers.clear(handle);
      handle = timers.set(fire, ms);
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

/** The localStorage fallback: one JSON array under one key. */
export function createLocalStore(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, key = 'olv:recovery:journal'): RecoveryStore {
  const read = (): RecoveryEntry[] => {
    const raw = storage.getItem(key);
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(isEntry).sort(newestFirst).slice(0, MAX_ENTRIES) : [];
    } catch {
      return [];
    }
  };
  const write = (list: RecoveryEntry[]): void => {
    if (list.length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(list));
  };
  return {
    backend: 'localstorage',
    put: (entry, keep) => settle(() => {
      if (entry.json.length > LOCAL_STORAGE_MAX_BYTES) throw new Error('too-large-for-localstorage');
      write(evict(entry, read(), keep, LOCAL_STORAGE_MAX_BYTES));
    }),
    remove: (k) => settle(() => write(read().filter((e) => e.key !== k))),
    clear: () => settle(() => storage.removeItem(key)),
    list: () => settle(read),
  };
}

/** Delete the localStorage fallback copy, wherever it was left. Never throws. */
export function removeLocalFallback(
  storage: Pick<Storage, 'removeItem'> | undefined,
  key = 'olv:recovery:journal',
): void {
  try {
    storage?.removeItem(key);
  } catch {
    // Nothing more can be done for a store that refuses the delete.
  }
}

/** Whether an entry is past {@link MAX_ENTRY_AGE_MS}. A future timestamp counts as fresh. */
export const isStale = (e: RecoveryEntry, now: number, maxAge = MAX_ENTRY_AGE_MS): boolean => now - e.savedAt > maxAge;

/** The newest fresh entry that may be restored onto the open source, or null. Entries are newest first. */
export const newestMatch = (
  entries: readonly RecoveryEntry[],
  loaded: SessionScanSummary | undefined,
  now: number,
  match: (summary: SessionScanSummary, loaded: SessionScanSummary) => ScanMatch,
): RecoveryEntry | null => entries.find((e) => !isStale(e, now) && entryMatchesSource(e, loaded, match)) ?? null;

/**
 * Delete every entry older than the age limit and return the rest, newest
 * first. Deletion failures are ignored here; stale entries are still never
 * returned, so they are never offered.
 */
export async function pruneStale(store: RecoveryStore, now: number, maxAge = MAX_ENTRY_AGE_MS): Promise<RecoveryEntry[]> {
  const all = await store.list();
  const fresh: RecoveryEntry[] = [];
  for (const e of all) {
    if (isStale(e, now, maxAge)) await store.remove(e.key).catch(() => {});
    else fresh.push(e);
  }
  return fresh;
}

const DB_NAME = 'olv-recovery';
const STORE = 'entries';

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
  const tx = <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> =>
    req(f(db.transaction(STORE, mode).objectStore(STORE)));
  const all = async (): Promise<RecoveryEntry[]> =>
    ((await tx('readonly', (s) => s.getAll())) as unknown[]).filter(isEntry).sort(newestFirst);
  const list = async (): Promise<RecoveryEntry[]> => (await all()).slice(0, MAX_ENTRIES);
  return {
    backend: 'indexeddb',
    async put(entry, keep) {
      const kept = evict(entry, await all(), keep).map((e) => e.key);
      await tx('readwrite', (s) => s.put(entry));
      const stale = (await all()).filter((e) => !kept.includes(e.key));
      await Promise.all(stale.map((old) => tx('readwrite', (s) => s.delete(old.key))));
    },
    async remove(key) {
      await tx('readwrite', (s) => s.delete(key));
    },
    async clear() {
      await tx('readwrite', (s) => s.clear());
    },
    list,
  };
}

/**
 * Copy the localStorage fallback entries into `target` without displacing
 * anything it already holds. An entry is skipped when `target` has the same key
 * with a savedAt at or after its own. The rest are put oldest first, with every
 * key already in `target` and every key moved so far kept, so no existing entry
 * is evicted; the first rejection (for example `held-full`) stops the move and
 * propagates. The fallback key is then removed only if every fallback entry is
 * present in `target`, as itself or as a newer copy of the same key. Returns the
 * number of fallback entries confirmed present after that check.
 */
export async function migrateLocalFallback(
  target: RecoveryStore,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  key = 'olv:recovery:journal',
): Promise<number> {
  const entries = (await createLocalStore(storage, key).list()).slice().reverse();
  const have = new Map((await target.list()).map((e) => [e.key, e.savedAt] as const));
  const keep = [...have.keys()];
  for (const e of entries) {
    const present = have.get(e.key);
    if (present !== undefined && present >= e.savedAt) continue;
    await target.put(e, keep);
    if (!keep.includes(e.key)) keep.push(e.key);
  }
  const after = new Map((await target.list()).map((e) => [e.key, e.savedAt] as const));
  const confirmed = entries.filter((e) => (after.get(e.key) ?? -Infinity) >= e.savedAt).length;
  if (confirmed === entries.length && storage.getItem(key) !== null) storage.removeItem(key);
  return confirmed;
}

/**
 * Open the best available store: IndexedDB, else localStorage, else null.
 * Each candidate is probed with a read so a store that opens but cannot be
 * used (some private modes) falls through instead of failing later.
 */
export async function openRecoveryStore(env: {
  indexedDB?: IDBFactory | undefined;
  localStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined;
}): Promise<RecoveryStore | null> {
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
    } catch {
      // Fall through to localStorage.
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
