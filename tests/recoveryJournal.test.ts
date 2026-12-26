import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildEntry,
  createDebouncer,
  createLocalStore,
  DEBOUNCE_MS,
  entryMatchesSource,
  heldKey,
  fingerprintKey,
  liveKeyOf,
  LOCAL_STORAGE_MAX_BYTES,
  LONGEST_WAIT_MS,
  MAX_ENTRIES,
  MAX_ENTRY_AGE_MS,
  isStale,
  newestMatch,
  newVisit,
  pruneStale,
  migrateLocalFallback,
  openRecoveryStore,
  openIndexedDbStore,
  type RecoveryEntry,
} from '../src/app/recovery/recoveryJournal';
import { matchSessionToScan, serializeSession, type SessionScanSummary } from '../src/io/session';
import { RECOVERY_OFF_KEY, recoveryEnabled, recoveryStatus, setRecoveryEnabled, setRecoveryStatus } from '../src/app/recovery/recoveryStatus';

const summary: SessionScanSummary = { fileName: 'tiny.ply', sourcePoints: 10, width: 2, depth: 3, height: 1 };

function session(over: { scanSummary?: SessionScanSummary; measurements?: number } = {}): string {
  const n = over.measurements ?? 1;
  return serializeSession({
    upAxis: 'y',
    origin: [0, 0, 0],
    unitSystem: 'metric',
    views: [],
    measurements: Array.from({ length: n }, (_, i) => ({
      id: `m${i}`,
      kind: 'distance',
      points: [[0, 0, 0], [1, 0, 0]],
    })) as never,
    annotations: [],
    scanSummary: 'scanSummary' in over ? over.scanSummary : summary,
  });
}

class MemStorage {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

function entry(key: string, savedAt: number, json = '{}'): RecoveryEntry {
  return { v: 1, key, savedAt, fileName: key, summary, measurements: 1, annotations: 0, views: 0, json };
}

describe('fingerprintKey', () => {
  it('is stable for the same source and ignores file-name case', () => {
    expect(fingerprintKey(summary)).toBe(fingerprintKey({ ...summary, fileName: 'TINY.PLY' }));
  });
  it('changes with point count, extents or EPSG', () => {
    const k = fingerprintKey(summary);
    expect(fingerprintKey({ ...summary, sourcePoints: 11 })).not.toBe(k);
    expect(fingerprintKey({ ...summary, width: 2.001 })).not.toBe(k);
    expect(fingerprintKey({ ...summary, epsg: 32611 })).not.toBe(k);
  });
  it('gives each page visit a live key of its own, apart from the key of held work', () => {
    const built = buildEntry(session(), 1000);
    if (!('entry' in built)) throw new Error('expected an entry');
    const [a, b] = [newVisit(), newVisit()];
    const keys = [built.entry.key, heldKey(built.entry), liveKeyOf(built.entry, a), liveKeyOf(built.entry, b)];
    expect(new Set(keys).size).toBe(4);
    expect(liveKeyOf(built.entry, a)).toBe(liveKeyOf(built.entry, a));
  });
  it('refuses a summary with no name or no finite extents', () => {
    expect(fingerprintKey(undefined)).toBeNull();
    expect(fingerprintKey({ ...summary, fileName: '' })).toBeNull();
    expect(fingerprintKey({ ...summary, height: Number.NaN })).toBeNull();
  });
});

describe('entryMatchesSource', () => {
  const built = buildEntry(session(), 1000);
  if (!('entry' in built)) throw new Error('expected an entry');
  const e = built.entry;
  it('matches the same source', () => {
    expect(entryMatchesSource(e, { ...summary }, matchSessionToScan)).toBe(true);
  });
  it('refuses a different file', () => {
    expect(entryMatchesSource(e, { fileName: 'other.ply', sourcePoints: 900, width: 10, depth: 10, height: 3 }, matchSessionToScan)).toBe(false);
  });
  it('refuses the same name with different content', () => {
    expect(entryMatchesSource(e, { ...summary, width: 2.5 }, matchSessionToScan)).toBe(false);
    expect(entryMatchesSource(e, { ...summary, sourcePoints: 12 }, matchSessionToScan)).toBe(false);
  });
  it('refuses when nothing is loaded', () => {
    expect(entryMatchesSource(e, undefined, matchSessionToScan)).toBe(false);
  });
  it('matches an entry held under its own key by the source it was saved over', () => {
    expect(entryMatchesSource({ ...e, key: heldKey(e) }, { ...summary }, matchSessionToScan)).toBe(true);
    expect(heldKey(e)).not.toBe(e.key);
  });
  it('refuses when the key agrees but the scan match is not strong', () => {
    const partial = () => ({ verdict: 'partial' as const, reasons: [] });
    expect(entryMatchesSource(e, { ...summary }, partial)).toBe(false);
  });
});

describe('buildEntry', () => {
  it('keeps the Save session JSON verbatim with counts and the key', () => {
    const json = session({ measurements: 2 });
    const r = buildEntry(json, 42);
    expect('entry' in r && r.entry).toMatchObject({ json, savedAt: 42, measurements: 2, fileName: 'tiny.ply', key: fingerprintKey(summary) });
  });
  it('names the scans the work is on, when it is on another scan than the one it is matched by', () => {
    const layers = [{ layerId: 'A', sourceName: 'one.ply' }, { layerId: 'B', sourceName: 'tiny.ply' }];
    const doc = (over: Record<string, unknown>) => buildEntry(JSON.stringify({ scanSummary: summary, projectFrame: { layers }, ...over }), 0);
    const on = (layerId: string) => ({ owner: { layerId } });
    expect(doc({ measurements: [on('A')] })).toMatchObject({ entry: { fileName: 'tiny.ply', key: fingerprintKey(summary), workOn: ['one.ply'] } });
    expect(doc({ measurements: [on('B')], annotations: [on('A')] })).toMatchObject({ entry: { workOn: ['tiny.ply', 'one.ply'] } });
    expect(doc({ measurements: [{ ...on('B'), pickLayers: ['B', 'A'] }] })).toMatchObject({ entry: { workOn: ['tiny.ply', 'one.ply'] } });
    expect(doc({ views: [{ layerId: 'A' }] })).toMatchObject({ entry: { workOn: ['one.ply'] } });
    for (const over of [{ measurements: [on('B')] }, { measurements: [{}] }, { measurements: [on('gone')] }]) {
      const r = doc(over);
      expect('entry' in r && r.entry).not.toHaveProperty('workOn');
    }
  });
  it('counts the attached files, whose bytes it does not hold', () => {
    const r = buildEntry(JSON.stringify({ scanSummary: summary, annotations: [{ attachments: [{}, {}] }, {}] }), 0);
    expect(r).toMatchObject({ entry: { attachedFiles: 2 } });
    const none = buildEntry(session(), 0);
    expect('entry' in none && none.entry).not.toHaveProperty('attachedFiles');
  });
  it('skips a session over the size cap', () => {
    expect(buildEntry(session(), 0, 100)).toEqual({ skip: 'too-large' });
  });
  it('counts UTF-8 bytes, not characters, against the cap', () => {
    const json = session();
    const padded = json.replace('"tiny.ply"', `"${'é'.repeat(200)}"`);
    expect(buildEntry(padded, 0, padded.length + 50)).toEqual({ skip: 'too-large' });
  });
  it('skips a session with no source or no work', () => {
    expect(buildEntry(session({ scanSummary: undefined }), 0)).toEqual({ skip: 'no-source' });
    expect(buildEntry(session({ measurements: 0 }), 0)).toEqual({ skip: 'no-work' });
    expect(buildEntry('not json', 0)).toEqual({ skip: 'unreadable' });
  });
});

describe('createDebouncer', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('runs once, after the quiet period following the last schedule', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const d = createDebouncer(run, 3000, 60_000);
    d.schedule();
    vi.advanceTimersByTime(2000);
    d.schedule();
    vi.advanceTimersByTime(2999);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });
  it('runs at the latest `longest` after the first schedule, however steadily others follow', () => {
    vi.useFakeTimers();
    const runs: number[] = [];
    const t0 = Date.now();
    const d = createDebouncer(() => runs.push(Date.now() - t0), DEBOUNCE_MS, LONGEST_WAIT_MS);
    // One interaction every 0.4 s for 20 s: no quiet second in between.
    for (let i = 0; i < 50; i++) {
      d.schedule();
      vi.advanceTimersByTime(400);
    }
    expect(runs.length).toBeGreaterThanOrEqual(3);
    expect(runs[0]).toBe(LONGEST_WAIT_MS);
    for (const [i, at] of runs.entries()) expect(at - (runs[i - 1] ?? 0)).toBeLessThanOrEqual(LONGEST_WAIT_MS + 400);
    // The last interactions are written after the quiet period.
    vi.advanceTimersByTime(DEBOUNCE_MS);
    expect(d.pending).toBe(false);
    expect(runs.at(-1)).toBeGreaterThan(49 * 400);
  });
  it('counts the longest wait afresh after a flush or a cancel', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const d = createDebouncer(run, 1000, 5000);
    d.schedule();
    vi.advanceTimersByTime(900);
    d.flush();
    d.schedule();
    vi.advanceTimersByTime(999);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(2);
    d.schedule();
    d.cancel();
    vi.advanceTimersByTime(20_000);
    d.schedule();
    vi.advanceTimersByTime(999);
    expect(run).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(3);
  });
  it('flush runs a pending write now and does nothing when idle', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const d = createDebouncer(run, 3000, 60_000);
    d.flush();
    expect(run).not.toHaveBeenCalled();
    d.schedule();
    d.flush();
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(run).toHaveBeenCalledTimes(1);
    d.schedule();
    d.cancel();
    vi.advanceTimersByTime(5000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(d.pending).toBe(false);
  });
});

describe('local storage fallback', () => {
  it('stores newest first, replaces by key and prunes to the entry cap', async () => {
    const store = createLocalStore(new MemStorage());
    for (let i = 0; i < MAX_ENTRIES + 2; i++) await store.put(entry(`k${i}`, i));
    await store.put(entry('k6', 100));
    const list = await store.list();
    expect(list.map((e) => e.key)).toEqual(['k6', 'k5', 'k4', 'k3', 'k2']);
    await store.remove('k6');
    expect((await store.list())[0].key).toBe('k5');
    await store.clear();
    expect(await store.list()).toEqual([]);
  });
  it('refuses an entry larger than the localStorage cap', async () => {
    const store = createLocalStore(new MemStorage());
    await expect(store.put(entry('big', 1, 'x'.repeat(LOCAL_STORAGE_MAX_BYTES + 1)))).rejects.toThrow();
  });
  it('turns a storage write failure into a rejection, not a synchronous throw', async () => {
    const s = new MemStorage();
    s.setItem = () => { throw new Error('QuotaExceededError'); };
    const store = createLocalStore(s);
    let pending: Promise<void> | undefined;
    expect(() => { pending = store.put(entry('k', 1)); }).not.toThrow();
    await expect(pending).rejects.toThrow('QuotaExceededError');
    expect(() => { pending = store.remove('k'); }).not.toThrow();
    await expect(pending).resolves.toBeUndefined();
  });
  it('reads a corrupt value as empty', async () => {
    const s = new MemStorage();
    s.setItem('olv:recovery:journal', '{broken');
    expect(await createLocalStore(s).list()).toEqual([]);
  });
});

describe('openRecoveryStore', () => {
  it('falls back to localStorage when IndexedDB throws', async () => {
    const idb = { open: () => { throw new Error('SecurityError'); } } as unknown as IDBFactory;
    const store = await openRecoveryStore({ indexedDB: idb, localStorage: new MemStorage() });
    expect(store?.backend).toBe('localstorage');
  });
  it('returns null when no storage works, without throwing', async () => {
    const broken = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => {} };
    expect(await openRecoveryStore({ indexedDB: undefined, localStorage: broken })).toBeNull();
    expect(await openRecoveryStore({})).toBeNull();
  });
});

describe('recovery preference and status', () => {
  it('defaults on, can be turned off, and reports it', () => {
    const s = new MemStorage();
    vi.stubGlobal('localStorage', s);
    expect(recoveryEnabled()).toBe(true);
    setRecoveryStatus('on:indexeddb');
    expect(recoveryStatus()).toBe('on:indexeddb');
    setRecoveryEnabled(false);
    expect(s.getItem(RECOVERY_OFF_KEY)).toBe('1');
    expect(recoveryStatus()).toBe('off:user');
    setRecoveryEnabled(true);
    expect(recoveryEnabled()).toBe(true);
    vi.unstubAllGlobals();
  });
});

describe('age limit', () => {
  const DAY = 24 * 60 * 60 * 1000;

  it('is seven days', () => {
    expect(MAX_ENTRY_AGE_MS).toBe(7 * DAY);
  });

  it('deletes entries older than seven days and returns only fresh ones (fake clock)', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-09-01T00:00:00Z'));
      const store = createLocalStore(new MemStorage());
      const t0 = Date.now();
      await store.put(entry('old', t0));
      vi.setSystemTime(t0 + 6 * DAY);
      await store.put(entry('recent', Date.now()));
      vi.setSystemTime(t0 + 7 * DAY);
      // Exactly at the limit is still kept.
      expect((await pruneStale(store, Date.now())).map((e) => e.key)).toEqual(['recent', 'old']);
      vi.setSystemTime(t0 + 7 * DAY + 1);
      expect((await pruneStale(store, Date.now())).map((e) => e.key)).toEqual(['recent']);
      expect((await store.list()).map((e) => e.key)).toEqual(['recent']);
      vi.setSystemTime(t0 + 14 * DAY);
      expect(await pruneStale(store, Date.now())).toEqual([]);
      expect(await store.list()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never returns a stale entry even when deletion fails', async () => {
    const now = 100 * DAY;
    const stale = entry('stale', now - 8 * DAY);
    const fresh = entry('fresh', now - DAY);
    const store = {
      backend: 'localstorage' as const,
      put: async () => {},
      clear: async () => {},
      list: async () => [fresh, stale],
      remove: async () => { throw new Error('nope'); },
    };
    expect(await pruneStale(store, now)).toEqual([fresh]);
    expect(isStale(stale, now)).toBe(true);
    expect(isStale(entry('future', now + DAY), now)).toBe(false);
  });
});

describe('newestMatch', () => {
  const other: SessionScanSummary = { fileName: 'other.ply', sourcePoints: 900, width: 10, depth: 10, height: 3 };
  const at = (sum: SessionScanSummary, savedAt: number, n = 1): RecoveryEntry => {
    const b = buildEntry(session({ scanSummary: sum, measurements: n }), savedAt);
    if (!('entry' in b)) throw new Error('expected an entry');
    return b.entry;
  };
  const now = 10 * MAX_ENTRY_AGE_MS;

  it('finds the entry for the open source behind a newer one for another source', () => {
    const a = at(summary, now - 2);
    const b = at(other, now - 1);
    expect(newestMatch([b, a], [{ ...summary }], now, matchSessionToScan)).toBe(a);
    expect(newestMatch([b, a], [{ ...other }], now, matchSessionToScan)).toBe(b);
    expect(newestMatch([b, a], [undefined, { ...summary }], now, matchSessionToScan)).toBe(a);
  });

  it('returns null when nothing matches, the match is weak, or the entry expired', () => {
    const a = at(summary, now - 2);
    expect(newestMatch([at(other, now)], [{ ...summary }], now, matchSessionToScan)).toBeNull();
    expect(newestMatch([a], [undefined], now, matchSessionToScan)).toBeNull();
    expect(newestMatch([a], [{ ...summary, fileName: 'TINY.ply', sourcePoints: 11 }], now, matchSessionToScan)).toBeNull();
    expect(newestMatch([a], [{ ...summary }], now - 2 + MAX_ENTRY_AGE_MS + 1, matchSessionToScan)).toBeNull();
    const partial = () => ({ verdict: 'partial' as const, reasons: [] });
    expect(newestMatch([a], [{ ...summary }], now, partial)).toBeNull();
  });
});

/**
 * A minimal IndexedDB: one object store keyed by `key`. As in a browser,
 * transactions run one at a time in the order they were opened, and one ends
 * when a task passes in which it has nothing left to do. `refuse` is the error
 * its commit fails with, if any; `asked` lists the requests and explicit commits.
 */
function fakeIdb(opts: { refuse?: Error | null; asked?: string[] } = {}): IDBFactory {
  let rows = new Map<string, RecoveryEntry>();
  let turn: Promise<void> = Promise.resolve();
  const request = <T>(after: Promise<unknown>, run: () => T, then?: () => void) => {
    const r = { result: undefined as T | undefined, error: null, onsuccess: null as null | (() => void), onerror: null, onupgradeneeded: null };
    void after.then(() => { r.result = run(); r.onsuccess?.(); then?.(); });
    return r;
  };
  const transaction = () => {
    const mine = turn;
    let end!: () => void;
    turn = new Promise((resolve) => { end = resolve; });
    let left = 0;
    let ended = false;
    let before: Map<string, RecoveryEntry> | null = null;
    const t = { error: null as Error | null, oncomplete: null as null | (() => void), onabort: null as null | (() => void), commit: () => { opts.asked?.push('commit'); }, objectStore: () => objectStore };
    const finish = (): void => {
      if (left > 0 || ended) return;
      ended = true;
      if (opts.refuse && before) {
        rows = before;
        t.error = opts.refuse;
        t.onabort?.();
      } else t.oncomplete?.();
      end();
    };
    const ask = <T>(name: string, run: () => T) => {
      if (ended) throw new Error('TransactionInactiveError');
      left += 1;
      opts.asked?.push(name);
      return request(mine, () => { before ??= new Map(rows); return run(); }, () => { left -= 1; setTimeout(finish, 0); });
    };
    const objectStore = {
      getAll: () => ask('getAll', () => [...rows.values()]),
      get: (k: string) => ask('get', () => rows.get(k)),
      put: (e: RecoveryEntry) => ask('put', () => { rows.set(e.key, e); }),
      delete: (k: string) => ask('delete', () => { rows.delete(k); }),
      clear: () => ask('clear', () => { rows.clear(); }),
    };
    void mine.then(() => setTimeout(finish, 0));
    return t;
  };
  const db = { objectStoreNames: { contains: () => true }, transaction };
  return { open: () => request(Promise.resolve(), () => db) } as unknown as IDBFactory;
}

describe('IndexedDB store with several tabs', () => {
  const keysOf = async (store: { list(): Promise<RecoveryEntry[]> }): Promise<string[]> => (await store.list()).map((e) => e.key).sort();

  it('two tabs that store at the same moment both keep their entry while there is room', async () => {
    const idb = fakeIdb();
    const [a, b] = [await openIndexedDbStore(idb), await openIndexedDbStore(idb)];
    for (const [i, k] of ['k0', 'k1', 'k2'].entries()) await a.put(entry(k, i));
    await Promise.all([a.put(entry('a', 10)), b.put(entry('b', 11))]);
    expect(await keysOf(a)).toEqual(['a', 'b', 'k0', 'k1', 'k2']);
  });

  it('stores nothing and says why when the browser refuses the commit', async () => {
    const opts = { refuse: null as Error | null };
    const store = await openIndexedDbStore(fakeIdb(opts));
    await store.put(entry('k', 1, '{"n":1}'));
    opts.refuse = Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    await expect(store.put(entry('k', 2, '{"n":2}'))).rejects.toMatchObject({ name: 'QuotaExceededError' });
    opts.refuse = null;
    expect((await store.list()).map((e) => e.json)).toEqual(['{"n":1}']);
  });

  it('sends the entry of a page that is going away without reading first, and the next put evicts', async () => {
    const asked: string[] = [];
    const store = await openIndexedDbStore(fakeIdb({ asked }));
    for (let i = 0; i < MAX_ENTRIES; i++) await store.put(entry(`k${i}`, i));
    asked.length = 0;
    await store.put(entry('last', 50), ['k0'], true);
    expect(asked).toEqual(['put', 'commit']);
    expect(await keysOf(store)).toContain('last');
    await store.put(entry('last', 51), ['k0']);
    // The count is back within the cap, and the entry that waits to be restored is still there.
    expect(await keysOf(store)).toEqual(['k0', 'k2', 'k3', 'k4', 'last']);
    await expect(store.put(entry('one-more', 60), ['k0', 'k2', 'k3', 'k4', 'last'], true)).rejects.toThrow('held-full');
  });
});

describe('a removal can name the version it means', () => {
  it.each([
    ['IndexedDB', async () => openIndexedDbStore(fakeIdb())],
    ['localStorage', async () => createLocalStore(new MemStorage())],
  ])('%s: newer work under the same key stays', async (_name, open) => {
    const store = await open();
    await store.put(entry('k', 1));
    await store.put(entry('k', 2));
    await store.remove('k', 1);
    expect((await store.list()).map((e) => e.savedAt)).toEqual([2]);
    await store.remove('k', 2);
    expect(await store.list()).toEqual([]);
    await store.put(entry('k', 3));
    await store.remove('k');
    expect(await store.list()).toEqual([]);
    await store.remove('gone', 1);
  });
});

describe('eviction keeps entries waiting to be restored', () => {
  const held = ['k0', 'k1', 'k2', 'k3', 'k4'];

  it('IndexedDB: a sixth source never evicts a held entry', async () => {
    const store = await openIndexedDbStore(fakeIdb());
    for (const [i, k] of held.entries()) await store.put(entry(k, i));
    await expect(store.put(entry('new', 100), held)).rejects.toThrow('held-full');
    expect((await store.list()).map((e) => e.key).sort()).toEqual(held);
    await store.put(entry('new', 100), held.slice(1));
    expect((await store.list()).map((e) => e.key).sort()).toEqual(['k1', 'k2', 'k3', 'k4', 'new']);
  });

  it('localStorage: the byte cap drops unheld entries first and never a held one', async () => {
    const store = createLocalStore(new MemStorage());
    const part = 'x'.repeat(Math.floor(LOCAL_STORAGE_MAX_BYTES * 0.4));
    await store.put(entry('held', 1, part));
    await store.put(entry('free', 2, part));
    await store.put(entry('new', 3, part), ['held']);
    expect((await store.list()).map((e) => e.key)).toEqual(['new', 'held']);
    await expect(store.put(entry('big', 4, 'x'.repeat(Math.floor(LOCAL_STORAGE_MAX_BYTES * 0.3))), ['held', 'new'])).rejects.toThrow('held-full');
    expect((await store.list()).map((e) => e.key)).toEqual(['new', 'held']);
  });
});

describe('migrateLocalFallback', () => {
  const KEY = 'olv:recovery:journal';

  it('moves fallback entries into IndexedDB and removes the key', async () => {
    const storage = new MemStorage();
    const fallback = createLocalStore(storage);
    await fallback.put(entry('a', 1));
    await fallback.put(entry('b', 2));
    const target = createLocalStore(new MemStorage());
    expect(await migrateLocalFallback(target, storage)).toBe(2);
    expect((await target.list()).map((e) => e.key)).toEqual(['b', 'a']);
    expect(storage.getItem(KEY)).toBeNull();
  });

  it('keeps the key when a put rejects', async () => {
    const storage = new MemStorage();
    const fallback = createLocalStore(storage);
    await fallback.put(entry('a', 1));
    await fallback.put(entry('b', 2));
    const inner = createLocalStore(new MemStorage());
    let n = 0;
    const target = { ...inner, put: async (e: RecoveryEntry) => { if (++n === 2) throw new Error('quota'); await inner.put(e); } };
    await expect(migrateLocalFallback(target, storage)).rejects.toThrow('quota');
    expect(storage.getItem(KEY)).not.toBeNull();
  });

  it('does nothing when the key is absent', async () => {
    const target = createLocalStore(new MemStorage());
    expect(await migrateLocalFallback(target, new MemStorage())).toBe(0);
    expect(await target.list()).toEqual([]);
  });

  it('never evicts an entry already in IndexedDB to make room', async () => {
    const storage = new MemStorage();
    const fallback = createLocalStore(storage);
    await fallback.put(entry('f1', 1));
    await fallback.put(entry('f2', 2));
    const target = await openIndexedDbStore(fakeIdb());
    const originals = ['k0', 'k1', 'k2', 'k3', 'k4'];
    for (const [i, k] of originals.entries()) await target.put(entry(k, 10 + i));
    await migrateLocalFallback(target, storage).catch(() => 0);
    expect((await target.list()).map((e) => e.key).sort()).toEqual(originals);
    expect(storage.getItem(KEY)).not.toBeNull();
  });

  it('keeps the newer IndexedDB copy when keys collide', async () => {
    const storage = new MemStorage();
    await createLocalStore(storage).put(entry('same', 1, '{"from":"fallback"}'));
    const target = createLocalStore(new MemStorage());
    await target.put(entry('same', 5, '{"from":"idb"}'));
    expect(await migrateLocalFallback(target, storage)).toBe(1);
    const [only] = await target.list();
    expect(only.savedAt).toBe(5);
    expect(only.json).toBe('{"from":"idb"}');
    expect(storage.getItem(KEY)).toBeNull();
  });

  it('replaces an older IndexedDB copy with the newer fallback copy', async () => {
    const storage = new MemStorage();
    await createLocalStore(storage).put(entry('same', 9, '{"from":"fallback"}'));
    const target = createLocalStore(new MemStorage());
    await target.put(entry('same', 5, '{"from":"idb"}'));
    expect(await migrateLocalFallback(target, storage)).toBe(1);
    expect((await target.list())[0].json).toBe('{"from":"fallback"}');
    expect(storage.getItem(KEY)).toBeNull();
  });

  it('openRecoveryStore moves the fallback entries into the IndexedDB store', async () => {
    const storage = new MemStorage();
    const fallback = createLocalStore(storage);
    await fallback.put(entry('a', 1));
    await fallback.put(entry('b', 2));
    const store = await openRecoveryStore({ indexedDB: fakeIdb(), localStorage: storage });
    expect(store?.backend).toBe('indexeddb');
    expect((await store!.list()).map((e) => e.key)).toEqual(['b', 'a']);
    expect(storage.getItem(KEY)).toBeNull();
  });
});
