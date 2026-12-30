import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildEntry,
  createDebouncer,
  createLocalStore,
  DEBOUNCE_MS,
  entryMatchesSource,
  heldKey,
  fingerprintKey,
  hasAllWorkOf,
  holdsOtherState,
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
  type RecoveryStore,
} from '../src/app/recovery/recoveryJournal';
import { matchSessionToScan, serializeSession, type SessionScanSummary } from '../src/io/session';
import { RECOVERY_OFF_KEY, recoveryEnabled, recoveryStatus, setRecoveryEnabled, setRecoveryStatus } from '../src/app/recovery/recoveryStatus';
import { fakeIdb } from './support/fakeIdb';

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

  /** One file read as a sample: the points it holds span less than those of the whole file. */
  const sample: SessionScanSummary = { ...summary, epsg: 32613, contentFingerprint: `olvsrc1-file:${'a'.repeat(64)}` };
  const whole: SessionScanSummary = { ...sample, width: 9, depth: 8, height: 4 };
  const over = (s: SessionScanSummary): RecoveryEntry => ({ ...e, key: fingerprintKey(s)!, summary: s });
  it('matches one file read as a sample and as a whole, whatever its extents and name case', () => {
    expect(fingerprintKey(sample)).not.toBe(fingerprintKey(whole));
    expect(matchSessionToScan(sample, whole).verdict).toBe('conflict');
    expect(entryMatchesSource(over(sample), whole, matchSessionToScan)).toBe(true);
    expect(entryMatchesSource(over(whole), { ...sample, fileName: 'TINY.PLY' }, matchSessionToScan)).toBe(true);
    // One hash of the whole file is no evidence against it.
    expect(entryMatchesSource(over({ ...sample, sha256: 'b'.repeat(64) }), whole, matchSessionToScan)).toBe(true);
  });
  it.each<[string, Partial<SessionScanSummary>]>([
    ['another sampled content', { contentFingerprint: `olvsrc1-file:${'b'.repeat(64)}` }],
    ['no sampled content', { contentFingerprint: undefined }],
    ['another name', { fileName: 'copy.ply' }],
    ['another number of points in the file', { sourcePoints: 11 }],
    ['no number of points in the file', { sourcePoints: undefined }],
    ['another EPSG code', { epsg: 32614 }],
    ['no EPSG code', { epsg: undefined }],
    ['another SHA-256 of the whole file', { sha256: 'c'.repeat(64) }],
  ])('refuses other extents with %s', (_what, other) => {
    const known = { ...sample, sha256: 'b'.repeat(64) };
    expect(entryMatchesSource(over(known), { ...known, width: 9 }, matchSessionToScan)).toBe(true);
    expect(entryMatchesSource(over(known), { ...known, width: 9, ...other }, matchSessionToScan)).toBe(false);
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

describe('two stored documents that hold the same work', () => {
  /** other.las in the frame of this document: its file starts at 399000, 5199000, 10. */
  const other = (layerId: string, sourceToProject: number[]): object => ({ layerId, sourceName: 'other.las', sourceOrigin: [399000, 5199000, 10], sourceToProject });
  const camera = (x: number, y: number, z: number) => ({ position: [x + 5, y, z + 20], target: [x, y, z] });
  const item = { id: 'm', name: 'wall', owner: { layerId: 'l1', frame: 'source-local' }, points: [[10, 20, 4], [13, 24, 4]] };
  const note = { id: 'n', title: 'Pit', owner: { layerId: 'l1', frame: 'source-local' }, localPosition: { x: 10, y: 20, z: 4 } };
  /** Work held for other.las: each place is local to that file. */
  const waiting = (over: object = {}): string => JSON.stringify({
    origin: [399000, 5199000, 10], projectFrame: { projectOrigin: [399000, 5199000, 10], layers: [other('l1', [0, 0, 0])] },
    measurements: [item], annotations: [note], views: [{ name: 'V', layerId: 'l1', camera: camera(10, 20, 4) }], ...over,
  });
  /** The same work in the session of a page with third.las open too: the view and the work in the project frame are stated from the origin of third.las. */
  const session2 = (over: object = {}): string => JSON.stringify({
    scanSummary: { fileName: 'third.las' }, origin: [401200, 5198500, 30],
    projectFrame: { projectOrigin: [401200, 5198500, 30], layers: [{ layerId: 'x3', sourceName: 'third.las', sourceOrigin: [401200, 5198500, 30], sourceToProject: [0, 0, 0] }, other('x1', [-2200, 500, -20])] },
    measurements: [{ ...item, owner: { layerId: 'x1', frame: 'project' }, points: [[-2190, 520, -16], [-2187, 524, -16]], trust: { grade: 'green' } }],
    annotations: [{ ...note, owner: { layerId: 'x1', frame: 'source-local' } }], views: [{ name: 'V', layerId: 'x1', camera: camera(-2190, 520, -16) }], ...over,
  });
  /** The same work in the session of a page with that file streamed beside third.las. A view of the stream names no layer. */
  const streamed = session2({ scanSummary: { fileName: 'other.las', streamOrigin: [399000, 5199000, 10] }, views: [{ name: 'V', camera: camera(10, 20, 4) }] });

  it('each has all the work of the other in the same state, whatever frame it states the places in', () => {
    for (const [a, b] of [[waiting(), session2()], [waiting(), streamed], [session2(), streamed]] as const) {
      expect([hasAllWorkOf(a, b), hasAllWorkOf(b, a), holdsOtherState(a, b), holdsOtherState(b, a)]).toEqual([true, true, false, false]);
    }
  });

  it.each<[string, object]>([
    ['a measurement', { measurements: [item, { ...item, id: 'k' }] }], ['a note', { annotations: [note, { ...note, id: 'n2' }] }],
    ['a saved view', { views: [{ name: 'V', layerId: 'l1', camera: camera(10, 20, 4) }, { name: 'W', layerId: 'l1', camera: camera(10, 20, 4) }] }],
    ['a view of that name with another camera', { views: [{ name: 'V', layerId: 'l1', camera: camera(10, 21, 4) }] }],
  ])('one that lacks %s does not have all the work of the other', (_what, more) => {
    expect([hasAllWorkOf(session2(), waiting(more)), hasAllWorkOf(waiting(more), waiting(more))]).toEqual([false, true]);
  });

  it.each([['V (2)', true], ['V (12)', true], ['V 2', false], ['V (b)', false]])('a view listed as "%s" is the view V, with a number the list added: %s', (name, same) => {
    const listed = waiting({ views: [{ name, layerId: 'l1', camera: camera(10, 20, 4) }] });
    expect([hasAllWorkOf(listed, session2()), hasAllWorkOf(session2(), listed)]).toEqual([same, false]);
  });

  it.each<[string, object]>([
    ['a name', { measurements: [{ ...item, name: 'west wall' }] }], ['a point', { measurements: [{ ...item, points: [[10, 20, 4], [13, 24, 4.001]] }] }],
    ['a point more', { measurements: [{ ...item, points: [...item.points, [1, 2, 3]] }] }], ['the text of a note', { annotations: [{ ...note, note: 'cracked' }] }],
    ['the place of a note', { annotations: [{ ...note, localPosition: { x: 10, y: 20, z: 5 } }] }],
  ])('one with another state of an item differs by %s', (_what, over) => {
    expect([holdsOtherState(waiting(over), session2()), holdsOtherState(session2(), waiting(over)), hasAllWorkOf(waiting(over), session2())]).toEqual([true, true, true]);
  });

  it('a document that cannot be read has no work and counts as another state', () => {
    expect([hasAllWorkOf('{', waiting()), hasAllWorkOf(waiting(), '{'), holdsOtherState('{', waiting())]).toEqual([false, false, true]);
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

describe('All saved work deleted in one of two tabs', () => {
  const pages: ReadonlyArray<readonly [string, () => Promise<readonly [RecoveryStore, RecoveryStore]>]> = [
    ['IndexedDB', async () => { const idb = fakeIdb(); return [await openIndexedDbStore(idb), await openIndexedDbStore(idb)]; }],
    ['localStorage', async () => { const s = new MemStorage(); return [createLocalStore(s), createLocalStore(s)]; }],
  ];

  it.each(pages)('%s: a put of the other tab stores nothing, says why once, and the next one is stored', async (_name, open) => {
    const [a, b] = await open();
    await a.list();
    await b.list();
    const told = vi.fn();
    a.onCleared!(told);
    await a.put(entry('old', 1));
    await b.clear();
    await expect(a.put(entry('old', 2))).rejects.toMatchObject({ name: 'ClearedElsewhere' });
    expect(told).toHaveBeenCalledTimes(1);
    expect(await b.list()).toEqual([]);
    await a.put(entry('new', 3));
    expect((await b.list()).map((e) => e.key)).toEqual(['new']);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it.each(pages)('%s: the tab that deleted goes on writing, and is not told of its own deletion', async (_name, open) => {
    const [a] = await open();
    await a.list();
    const told = vi.fn();
    a.onCleared!(told);
    const before = a.put(entry('before', 1));
    const clear = a.clear();
    const after = a.put(entry('after', 2));
    await Promise.all([before, clear, after]);
    await a.checkCleared!();
    expect((await a.list()).map((e) => e.key)).toEqual(['after']);
    expect(told).not.toHaveBeenCalled();
  });

  it('an entry sent by a page that was going away is not read, and leaves the store', async () => {
    const idb = fakeIdb();
    const [a, b] = [await openIndexedDbStore(idb), await openIndexedDbStore(idb)];
    await a.clear();
    await b.list();
    await a.clear();
    await b.put(entry('late', Date.now() + 1000), [], true);
    expect(await a.list()).toEqual([]);
    await a.put(entry('new', 5));
    expect((await (await openIndexedDbStore(idb)).list()).map((e) => e.key)).toEqual(['new']);
  });

  it('checkCleared finds the deletion without a write', async () => {
    const idb = fakeIdb();
    const [a, b] = [await openIndexedDbStore(idb), await openIndexedDbStore(idb)];
    await a.list();
    const told = vi.fn();
    a.onCleared!(told);
    await a.checkCleared!();
    expect(told).not.toHaveBeenCalled();
    await b.clear();
    await a.checkCleared!();
    await a.checkCleared!();
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('entries of v0.7.2, which name no deletion, go by their time', async () => {
    const idb = fakeIdb();
    const [old, now] = [await openIndexedDbStore(idb), await openIndexedDbStore(idb)];
    await now.clear();
    await old.put(entry('earlier', 1), [], true);
    await old.put(entry('later', Date.now() + 1000), [], true);
    expect((await now.list()).map((e) => e.key)).toEqual(['later']);
  });

  it('a localStorage copy left by a deletion is not moved into the database', async () => {
    const idb = fakeIdb();
    const storage = new MemStorage();
    const store = await openIndexedDbStore(idb);
    await store.clear();
    storage.setItem('olv:recovery:journal', JSON.stringify([entry('left', 1), entry('kept', Date.now() + 1000)]));
    const next = (await openRecoveryStore({ indexedDB: idb, localStorage: storage }))!;
    expect((await next.list()).map((e) => e.key)).toEqual(['kept']);
    expect(storage.getItem('olv:recovery:journal')).toBeNull();
  });
});

describe('IndexedDB store with several tabs', () => {
  const keysOf = async (store: { list(): Promise<RecoveryEntry[]> }): Promise<string[]> => (await store.list()).map((e) => e.key).sort();

  it('two tabs that store at the same moment both keep their entry while there is room', async () => {
    const idb = fakeIdb();
    const [a, b] = [await openIndexedDbStore(idb), await openIndexedDbStore(idb)];
    for (const [i, k] of ['k0', 'k1', 'k2'].entries()) await a.put(entry(k, i));
    await Promise.all([a.put(entry('a', 10)), b.put(entry('b', 11))]);
    expect(await keysOf(a)).toEqual(['a', 'b', 'k0', 'k1', 'k2']);
  });

  it('writes a partial restore only over the version it read, including equal timestamps', async () => {
    const idb = fakeIdb();
    const [a, b] = [await openIndexedDbStore(idb), await openIndexedDbStore(idb)];
    const initial = entry('k', 1, '{"n":2}');
    const changed = entry('k', 1, '{"n":3}');
    const rest = entry('k', 1, '{"n":1}');
    await a.put(initial);
    await b.put(changed);
    await a.put(rest, [], false, [], initial);
    expect(await b.list()).toEqual([changed]);
    await a.remove('k', initial.savedAt, initial.json);
    expect(await b.list()).toEqual([changed]);
    await a.put(rest, [], false, [], changed);
    expect(await b.list()).toMatchObject([rest]);
    await b.clear();
    await a.put(rest, [], false, [], rest);
    expect(await b.list()).toEqual([]);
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

  it('drops what a leaving page may drop in the step that stores its entry, without reading first', async () => {
    const asked: string[] = [];
    const store = await openIndexedDbStore(fakeIdb({ asked }));
    for (let i = 0; i < MAX_ENTRIES; i++) await store.put(entry(`k${i}`, i));
    // Stored last, it is still the oldest that may go.
    await store.put(entry('k1', 1));
    asked.length = 0;
    await store.put(entry('last', 50), ['k0', 'k2', 'k3'], true, ['k1', 'k4', 'last']);
    expect(asked).toEqual(['put', 'delete', 'commit']);
    expect(await keysOf(store)).toEqual(['k0', 'k2', 'k3', 'k4', 'last']);
  });

  it('counts the entries that are there when a page leaves, not the keys it is asked to keep', async () => {
    const store = await openIndexedDbStore(fakeIdb());
    const keep = ['k0', 'k1', 'k2', 'k3', 'k4'];
    for (const [i, k] of keep.entries()) await store.put(entry(k, i));
    await expect(store.put(entry('last', 50), keep, true)).rejects.toMatchObject({ message: 'held-full', kept: ['k4', 'k3', 'k2', 'k1', 'k0'] });
    await store.remove('k1');
    await store.put(entry('last', 50), keep, true);
    expect(await keysOf(store)).toEqual(['k0', 'k2', 'k3', 'k4', 'last']);
    await store.clear();
    for (const [i, k] of [...keep, 'k5'].entries()) await store.put(entry(k, i));
    // k0 gave its place up to k5.
    await store.put(entry('k5', 50), ['k0', 'k1', 'k2', 'k3', 'k4'], true);
    expect(await keysOf(store)).toEqual(['k1', 'k2', 'k3', 'k4', 'k5']);
  });

  it('reads the entries when a leaving page last saw every place taken: another tab can have freed one', async () => {
    const asked: string[] = [];
    const idb = fakeIdb({ asked });
    const [page, tab] = [await openIndexedDbStore(idb), await openIndexedDbStore(idb)];
    const keep = ['k0', 'k1', 'k2', 'k3', 'k4'];
    for (const [i, k] of keep.entries()) await page.put(entry(k, i));
    await tab.remove('k1');
    asked.length = 0;
    await page.put(entry('last', 50), keep, true);
    expect(asked).toEqual(['getAll', 'put']);
    expect(await keysOf(page)).toEqual(['k0', 'k2', 'k3', 'k4', 'last']);
  });

  it('counts an entry a page that is going away has just sent, before it is stored', async () => {
    const store = await openIndexedDbStore(fakeIdb());
    const keep = ['k0', 'k1', 'k2', 'k3'];
    for (const [i, k] of keep.entries()) await store.put(entry(k, i));
    const first = store.put(entry('first', 50), keep, true);
    const second = store.put(entry('second', 51), [...keep, 'first'], true);
    await first;
    await expect(second).rejects.toThrow('held-full');
    expect(await keysOf(store)).toEqual(['first', ...keep]);
  });

  it('goes on counting what a refused entry was to replace', async () => {
    const opts: { refuse: Error | null } = { refuse: null };
    const store = await openIndexedDbStore(fakeIdb(opts));
    const keep = ['k0', 'k1', 'k2', 'k3'];
    for (const [i, k] of [...keep, 'own'].entries()) await store.put(entry(k, i));
    opts.refuse = Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
    await expect(store.put(entry('last', 50), keep, true, ['own'])).rejects.toThrow('quota');
    opts.refuse = null;
    // Nothing reads the entries in between.
    await store.put(entry('last', 50), keep, true, ['own']);
    expect(await keysOf(store)).toEqual([...keep, 'last']);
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
    // Three places are free: the size is what refuses it.
    await expect(store.put(entry('big', 4, 'x'.repeat(Math.floor(LOCAL_STORAGE_MAX_BYTES * 0.3))), ['held', 'new'])).rejects.toThrow('too-large-for-localstorage');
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

describe('a deletion another tab has not met yet', () => {
  it.each([false, true])('is not undone by what a tab stores as it closes, with an earlier deletion: %s', async (earlier) => {
    const idb = fakeIdb();
    const [a, b] = [await openIndexedDbStore(idb), await openIndexedDbStore(idb)];
    if (earlier) await a.clear();
    await a.list();
    await b.list();
    await a.clear();
    await b.put(entry('late', Date.now() + 1000), [], true).catch(() => {});
    expect(await (await openIndexedDbStore(idb)).list()).toEqual([]);
  });

  it('is reported as failed in localStorage when it cannot be recorded for the other tabs', async () => {
    const disk = new MemStorage();
    const store = createLocalStore(disk);
    await store.put(entry('old', 1));
    const setItem = disk.setItem.bind(disk);
    disk.setItem = (k, v) => { if (k === 'olv:recovery:cleared') throw new Error('quota'); setItem(k, v); };
    await expect(store.clear()).rejects.toThrow('clear-not-marked');
    expect(await store.list()).toEqual([]);
  });
});

it('the move to IndexedDB keeps what another tab stores in localStorage meanwhile', async () => {
  const disk = new MemStorage();
  const other = createLocalStore(disk);
  await other.put(entry('first', 1));
  const target = await openIndexedDbStore(fakeIdb());
  const put = target.put.bind(target);
  target.put = async (...args) => { await put(...args); await other.put(entry('second', 2)); };
  expect(await migrateLocalFallback(target, disk)).toBe(1);
  expect((await other.list()).map((e) => e.key)).toContain('second');
  target.put = put;
  await migrateLocalFallback(target, disk);
  expect((await target.list()).map((e) => e.key).sort()).toEqual(['first', 'second']);
  expect(await other.list()).toEqual([]);
});

it('says why an IndexedDB that is there was not used', async () => {
  const why = new Error('blocked');
  const refused = vi.fn();
  const store = await openRecoveryStore({ indexedDB: { open: () => { throw why; } } as unknown as IDBFactory, localStorage: new MemStorage() }, refused);
  expect([store?.backend, refused.mock.calls]).toEqual(['localstorage', [[why]]]);
});

it('recovery turned off stays off on the page when the setting cannot be stored', () => {
  const s = new MemStorage();
  vi.stubGlobal('localStorage', s);
  const setItem = s.setItem.bind(s);
  s.setItem = () => { throw new Error('quota'); };
  expect(setRecoveryEnabled(false)).toBe(false);
  expect([recoveryEnabled(), recoveryStatus()]).toEqual([false, 'off:user']);
  s.setItem = setItem;
  expect(setRecoveryEnabled(false)).toBe(true);
  expect(s.getItem(RECOVERY_OFF_KEY)).toBe('1');
  setRecoveryEnabled(true);
  expect(recoveryEnabled()).toBe(true);
  vi.unstubAllGlobals();
});
