import { readFileSync } from 'node:fs';
/**
 * recoveryControllerWrites.test.ts: when a recovery snapshot may reach the
 * journal, and when the restore offer goes away.
 *
 * A write serializes the session first, and serializing waits on two or three
 * lazy imports. The user can Clear, close the scan, open another one or turn
 * recovery off inside that wait. A snapshot taken before any of those no
 * longer describes work the user wants kept, so it must not be stored once it
 * resolves. Writes run one at a time, so a slow snapshot taken earlier cannot
 * land on top of a later one. Clears go out at once and never wait on a write.
 *
 * The store, the serializer and the restore are fakes driven by deferred
 * promises, so every interleaving here is chosen by the test rather than by a
 * timer. `drain` lets queued promise callbacks run and never waits on the
 * clock.
 */

import { markSourceDigestFailed } from '../src/io/sourceFiles';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import type { RecoveryEntry, RecoveryStore } from '../src/app/recovery/recoveryJournal';

const fake = vi.hoisted(() => ({ store: null as unknown, refused: null as unknown }));

vi.mock('../src/app/recovery/recoveryJournal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/app/recovery/recoveryJournal')>();
  return { ...actual, openRecoveryStore: async (_env: unknown, refused?: (why: unknown) => void) => { if (fake.refused) refused?.(fake.refused); return fake.store; } };
});

import { clearRecoveryJournal, keepLoaded, startRecovery, type RecoveryHandle } from '../src/app/recovery/recoveryController';
import { buildEntry, DEBOUNCE_MS, evict, fingerprintKey, LONGEST_WAIT_MS, MAX_ENTRIES, MAX_ENTRY_BYTES } from '../src/app/recovery/recoveryJournal';
import { recoveryStatus, setRecoveryEnabled } from '../src/app/recovery/recoveryStatus';

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** Run every promise callback already queued, and those they queue in turn. */
async function drain(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

const SITE = { fileName: 'site.las', sourcePoints: 1000, width: 10, depth: 10, height: 2, epsg: 32614 };
const OTHER = { fileName: 'other.las', sourcePoints: 500, width: 4, depth: 4, height: 1, epsg: 32614 };
const SITE_KEY = fingerprintKey(SITE)!;

/** A Save session JSON over `summary` carrying `measurements` measurements. */
function session(measurements: number, summary = SITE): string {
  return JSON.stringify({
    scanSummary: summary,
    measurements: Array.from({ length: measurements }, (_, i) => ({ id: `m${i}` })),
  });
}

function entryFor(json: string): RecoveryEntry {
  const built = buildEntry(json, Date.now());
  if (!('entry' in built)) throw new Error('fixture has no work');
  return built.entry;
}

/**
 * A store that logs every call when it is made and can hold a put or a list
 * open until the test releases it. Like IndexedDB, it applies the changes in
 * the order the calls were made, so a held put also holds every change after it.
 */
function fakeStore(initial: RecoveryEntry[] = []) {
  const entries = new Map(initial.map((e) => [e.key, e]));
  const log: string[] = [];
  let heldPut: Deferred<void> | null = null;
  let heldList: Deferred<void> | null = null;
  let tail: Promise<void> = Promise.resolve();
  const inOrder = (apply: () => Promise<void> | void): Promise<void> => (tail = tail.then(apply));
  const store: RecoveryStore = {
    backend: 'indexeddb',
    put(e) {
      log.push(`put ${e.fileName} ${e.measurements}`);
      const held = heldPut;
      return inOrder(async () => {
        if (held) await held.promise;
        entries.set(e.key, e);
      });
    },
    remove(key, savedAt) {
      log.push(`remove ${key.split('|')[0]}`);
      return inOrder(() => { if (savedAt === undefined || entries.get(key)?.savedAt === savedAt) entries.delete(key); });
    },
    clear() {
      log.push('clear');
      return inOrder(() => { entries.clear(); });
    },
    async list() {
      // Newest first, as the real stores return them.
      const read = [...entries.values()].sort((a, b) => b.savedAt - a.savedAt);
      if (heldList) await heldList.promise;
      return read;
    },
  };
  return {
    store,
    entries,
    log,
    /** The live entry of `fileName`: the one a page visit wrote under a key of its own. */
    live: (fileName: string): RecoveryEntry | undefined => [...entries.values()].find((e) => e.fileName === fileName && e.key.includes('#visit-')),
    holdPuts(): Deferred<void> {
      heldPut = deferred<void>();
      return heldPut;
    },
    holdLists(): Deferred<void> {
      heldList = deferred<void>();
      return heldList;
    },
  };
}

/** The smallest element the notice builder needs, keeping its text and buttons readable. */
class FakeElement {
  className = '';
  title = '';
  type = '';
  textContent = '';
  readonly style: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  readonly clicks: Array<() => void> = [];
  removed = false;
  readonly attrs = new Map<string, string>();
  readonly classList = {
    add: (c: string): void => { this.className += ` ${c}`; },
    remove: (c: string): void => { this.className = this.className.split(' ').filter((x) => x !== c).join(' '); },
  };
  get firstElementChild(): FakeElement | null { return this.children[0] ?? null; }
  focus(): void {}
  setAttribute(name: string, value: string): void { this.attrs.set(name, value); }
  append(...els: FakeElement[]): void { this.children.push(...els); }
  addEventListener(_type: string, fn: () => void): void { this.clicks.push(fn); }
  remove(): void { this.removed = true; }
}

type Listener = (e?: { repeat: boolean }) => void;
let windowListeners: Map<string, Listener[]>;
let documentListeners: Map<string, Listener[]>;
let visibility: 'visible' | 'hidden';
let storage: Map<string, string>;

beforeEach(() => {
  windowListeners = new Map();
  documentListeners = new Map();
  visibility = 'visible';
  storage = new Map();
  const add = (into: Map<string, Listener[]>) => (type: string, fn: Listener) => {
    into.set(type, [...(into.get(type) ?? []), fn]);
  };
  vi.stubGlobal('window', { addEventListener: add(windowListeners) });
  vi.stubGlobal('document', {
    addEventListener: add(documentListeners),
    get visibilityState() { return visibility; },
    createElement: () => new FakeElement(),
  });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v); },
    removeItem: (k: string) => { storage.delete(k); },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  fake.refused = null;
});

/** Start the controller over `store` with a serializer and a restore the test drives. */
async function start(store: RecoveryStore | null | Promise<RecoveryStore>, more: Partial<Parameters<typeof startRecovery>[0]> = {}) {
  fake.store = store;
  const lifetime = new AbortController();
  const host = new FakeElement();
  const snapshots: Array<Deferred<string | null>> = [];
  const restores: Array<Deferred<boolean>> = [];
  const messages: string[] = [];
  let loading = false;
  const handle: RecoveryHandle = startRecovery({
    lifetime: { signal: lifetime.signal, register: () => () => {} } as never,
    serialize: () => {
      const d = deferred<string | null>();
      snapshots.push(d);
      return d.promise;
    },
    restore: () => {
      const d = deferred<boolean>();
      restores.push(d);
      return d.promise;
    },
    isLoading: () => loading,
    host: host as unknown as HTMLElement,
    notKept: (message) => { messages.push(message); },
    ...more,
  });
  await drain(); // the store opens and any saved entry is offered
  const notice = (): FakeElement | null => host.children.filter((el) => !el.removed).at(-1) ?? null;
  return {
    handle,
    snapshots,
    restores,
    messages,
    lifetime,
    setLoading: (v: boolean) => { loading = v; },
    /** An interaction: the write starts after the quiet period. */
    edit(): void {
      for (const fn of windowListeners.get('pointerup') ?? []) fn();
    },
    /** A key, pointer or field event on the page. */
    key(type: 'keydown' | 'keyup' | 'pointerdown' | 'input' | 'change', repeat = false): void {
      for (const fn of windowListeners.get(type) ?? []) fn({ repeat });
    },
    /** An interaction followed by the tab going to the background: the write starts now. */
    async editAndHide(): Promise<void> {
      for (const fn of windowListeners.get('pointerup') ?? []) fn();
      visibility = 'hidden';
      for (const fn of documentListeners.get('visibilitychange') ?? []) fn();
      visibility = 'visible';
      await drain();
    },
    noticeText: (): string => notice()?.children[0]?.textContent ?? '',
    notice,
    /** The phone form: its line and its buttons, or null when the notice has none. */
    compact: (): { text: string; buttons: FakeElement[] } | null => {
      const c = notice()?.children.find((el) => el.className === 'olv-recovery-compact');
      return c ? { text: c.children[0]!.textContent, buttons: c.children.slice(1) } : null;
    },
    buttons: (): string[] => notice()?.children[1]?.children.map((b) => b.textContent) ?? [],
    async click(label: string): Promise<void> {
      const button = notice()?.children[1]?.children.find((b) => b.textContent === label);
      if (!button) throw new Error(`no "${label}" button on the notice`);
      for (const fn of button.clicks) fn();
      await drain();
    },
  };
}

describe('several open scans, a flight path and held work', () => {
  const facts = (json: string) => (JSON.parse(json) as { scanSummary: RecoveryEntry['summary'] }).scanSummary;
  const onBoth = (): RecoveryEntry => entryFor(JSON.stringify({
    ...JSON.parse(session(2, OTHER)) as object,
    measurements: [{ id: 'a', owner: { layerId: 'A' } }, { id: 'b', owner: { layerId: 'B' } }],
    projectFrame: { layers: [{ layerId: 'A', sourceName: 'site.las' }, { layerId: 'B', sourceName: 'other.las' }] },
  }));

  it('asks only for the scan that is still to be opened', async () => {
    const app = await start(fakeStore([onBoth()]).store, { openSources: async () => [facts(session(0))] });
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0));
    await drain();
    expect(app.noticeText()).toMatch(/^Unsaved work is waiting: 2 measurements on site\.las and other\.las, saved .*\. Open other\.las as well to restore it\.$/);
  });

  it('keeps the offer when another scan opens beside the matched one', async () => {
    const app = await start(fakeStore([onBoth()]).store, { openSources: async () => [facts(session(0, OTHER)), facts(session(0))] });
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0));
    await drain();
    expect(app.buttons()).toContain('Restore previous work');
  });

  it('names the flight path a copy leaves out', async () => {
    const s = fakeStore();
    const app = await start(s.store, { flightPathName: () => 'trajectory.csv' });
    await app.editAndHide();
    app.snapshots[0].resolve(session(1));
    await drain();
    expect(s.live('site.las')?.flightPath).toBe('trajectory.csv');
    const later = await start(fakeStore([...s.entries.values()]).store);
    expect(later.noticeText()).toContain(', without the flight path trajectory.csv. Open site.las again');
  });

  it('closing removes the copy of every layer that was active in this visit, and none of an earlier one', async () => {
    const s = fakeStore([entryFor(session(5, { ...OTHER, fileName: 'earlier.las' }))]);
    const app = await start(s.store);
    for (const [i, scan] of [undefined, OTHER].entries()) {
      // The first scan has an item the second lacks, so both copies stay.
      await app.editAndHide();
      app.snapshots.at(-1)!.resolve(scan ? session(2 - i, scan) : session(2 - i));
      await drain();
    }
    expect([...s.entries.values()].map((e) => e.fileName).sort()).toEqual(['earlier.las', 'other.las', 'site.las']);
    app.handle.clear();
    await drain();
    expect([...s.entries.values()].map((e) => e.fileName)).toEqual(['earlier.las']);
  });

  it('stores the work again once the hash of the source file is known', async () => {
    const app = await start(fakeStore().store);
    markSourceDigestFailed(new File([], 'a'));
    vi.useFakeTimers();
    try {
      await app.editAndHide();
      app.snapshots[0].resolve(session(1));
      await drain();
      expect(app.snapshots).toHaveLength(1);
      markSourceDigestFailed(new File([], 'site.las'));
      await vi.advanceTimersByTimeAsync(1100);
      expect(app.snapshots).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });

  it('keeps held work through its own copy when no scan is open', async () => {
    const doc = JSON.stringify({ measurements: [{ id: 'h1' }], annotations: [], views: [], projectFrame: { layers: [{ layerId: 'B', sourceName: 'b.las' }] } });
    const s = fakeStore();
    let tell: (json: string | null) => void = () => {};
    const app = await start(s.store, { serialize: async () => null, heldWork: { watch: (fn) => { tell = fn; fn(doc); }, matchesOpen: async () => false, restore: async () => ({ placed: 0, rest: null }) } });
    expect(await app.handle.snapshotNow(true)).toBe(true);
    tell(null);
    await drain();
    expect([...s.entries.values()].map((e) => e.fileName)).toEqual(['b.las']);
    expect(await app.handle.snapshotNow()).toBe(false);
  });

  it('stores work that waits for a closed scan once, and beside work of the open scan in both copies', async () => {
    const waits = JSON.stringify({ measurements: [{ id: 'm0' }], annotations: [], views: [], projectFrame: { layers: [{ layerId: 'B', sourceName: 'b.las' }] } });
    const s = fakeStore();
    let tell: (json: string | null) => void = () => {};
    const app = await start(s.store, { heldWork: { watch: (fn) => { tell = fn; }, matchesOpen: async () => false, restore: async () => ({ placed: 0, rest: null }) } });
    const store = async (n: number): Promise<string[]> => {
      await app.editAndHide();
      app.snapshots.at(-1)!.resolve(session(n));
      await drain();
      return [...s.entries.values()].map((e) => `${e.fileName} ${e.measurements}`).sort();
    };
    tell(waits);
    await drain();
    expect(await store(1)).toEqual(['b.las 1']);
    expect(await store(2)).toEqual(['b.las 1', 'site.las 2']);
    // The work of the open scan is deleted: its own copy goes, the waiting work stays.
    expect(await store(1)).toEqual(['b.las 1']);
  });

  it('stores waiting work the session lists before its own copy is stored', async () => {
    const waits = JSON.stringify({ measurements: [{ id: 'm0' }], annotations: [], views: [], projectFrame: { layers: [{ layerId: 'B', sourceName: 'b.las' }] } });
    const s = fakeStore();
    let tell: (json: string | null) => void = () => {};
    vi.useFakeTimers();
    try {
      const app = await start(s.store, { heldWork: { watch: (fn) => { tell = fn; }, matchesOpen: async () => false, restore: async () => ({ placed: 0, rest: null }) } });
      app.edit();
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
      expect(app.snapshots).toHaveLength(1);
      // The import holds the work while the session is being taken.
      tell(waits);
      app.snapshots[0]!.resolve(session(1));
      await drain();
      expect([...s.entries.values()].map((e) => `${e.fileName} ${e.measurements}`)).toEqual(['b.las 1']);
    } finally { vi.useRealTimers(); }
  });
});

describe('a recovery snapshot that went out of date while it was being taken is never stored', () => {
  it('closing the scan while the session serializes', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.editAndHide();
    expect(app.snapshots).toHaveLength(1);

    app.handle.clear();
    app.snapshots[0].resolve(session(1));
    await drain();

    expect(s.log).toEqual([]);
    expect(s.entries.size).toBe(0);
  });

  it('another source finishing its load while the session serializes', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.editAndHide();

    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(1));
    await drain();

    expect(s.log).toEqual([]);
  });

  it('a load that is still running when the snapshot resolves', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.editAndHide();

    app.setLoading(true);
    app.snapshots[0].resolve(session(1));
    await drain();

    expect(s.log).toEqual([]);
  });

  it('Turn off recovery while the session serializes', async () => {
    // An entry for another file puts the boot notice, and its Turn off button, on screen.
    const s = fakeStore([entryFor(session(2, OTHER))]);
    const app = await start(s.store);
    expect(app.buttons()).toContain('Turn off recovery');
    await app.editAndHide();

    await app.click('Turn off recovery');
    app.snapshots[0].resolve(session(1));
    await drain();

    expect(s.log).toEqual(['clear']);
    expect(s.entries.size).toBe(0);
  });

  it('recovery turned off from the Help action while the session serializes', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.editAndHide();

    setRecoveryEnabled(false);
    app.snapshots[0].resolve(session(1));
    await drain();

    expect(s.log).toEqual([]);
  });

  it('the app shutting down while the session serializes', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.editAndHide();

    app.lifetime.abort();
    app.snapshots[0].resolve(session(1));
    await drain();

    expect(s.log).toEqual([]);
  });

  it('stores a snapshot nothing invalidated', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.editAndHide();

    app.snapshots[0].resolve(session(1));
    await drain();

    expect(s.log).toEqual(['put site.las 1']);
  });
});

describe('clears go out at once, and writes run in the order they were asked for', () => {
  it('closing the scan while a snapshot is still being taken stores nothing and keeps saved work for other files', async () => {
    const other = entryFor(session(2, OTHER));
    const s = fakeStore([other]);
    const app = await start(s.store);
    await app.editAndHide();
    expect(app.snapshots).toHaveLength(1);

    app.handle.clear();
    app.snapshots[0].resolve(session(1));
    await drain();
    expect(s.log).toEqual([]);
    expect([...s.entries.values()]).toEqual([other]);
  });

  it('Turn off deletes the journal while a snapshot is still being taken', async () => {
    const s = fakeStore([entryFor(session(2, OTHER))]);
    const app = await start(s.store);
    await app.editAndHide();

    await app.click('Turn off recovery');
    expect(s.log).toEqual(['clear']);
    expect(s.entries.size).toBe(0);
  });

  it('closing the scan while a put is in flight removes that entry at once, applied after the put', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    const put = s.holdPuts();
    await app.editAndHide();
    app.snapshots[0].resolve(session(1));
    await drain();
    expect(s.log).toEqual(['put site.las 1']);

    app.handle.clear();
    await drain();
    expect(s.log).toEqual(['put site.las 1', 'remove site.las']);

    put.resolve();
    await drain();
    expect(s.entries.size).toBe(0);
  });

  it('a second write waits for the first, so the later snapshot is the one kept', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.editAndHide();
    await app.editAndHide();
    // The second snapshot waits until the first one is stored.
    expect(app.snapshots).toHaveLength(1);

    app.snapshots[0].resolve(session(1));
    await drain();
    expect(app.snapshots).toHaveLength(2);
    app.snapshots[1].resolve(session(2));
    await drain();

    expect(s.log).toEqual(['put site.las 1', 'put site.las 2']);
    expect(s.live('site.las')?.measurements).toBe(2);
  });
});

describe('the restore offer stays until the saved work is back on screen', () => {
  /** Boot with saved work for site.las, reopen site.las, and reach the Restore offer. */
  async function offered() {
    const saved = entryFor(session(2));
    const s = fakeStore([saved]);
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0));
    await drain();
    expect(app.buttons()).toContain('Restore previous work');
    return { s, app, saved };
  }

  it('a restore that rejects puts the offer back and keeps the saved entry', async () => {
    const { s, app, saved } = await offered();

    await app.click('Restore previous work');
    app.restores[0].reject(new Error('session chunk failed to load'));
    await drain();

    expect(app.noticeText()).toContain('This file matches your unsaved work');
    expect(app.buttons()).toContain('Restore previous work');
    // The reopened scan still holds no work. That write would delete the entry
    // of an open source; the pending offer protects it.
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(0));
    await drain();
    expect(s.log).toEqual([]);
    expect(s.entries.get(SITE_KEY)).toBe(saved);
  });

  it('a restore the import refused, which resolves with nothing applied, puts the offer back', async () => {
    const { s, app } = await offered();

    await app.click('Restore previous work');
    app.restores[0].resolve(false);
    await drain();

    expect(app.buttons()).toContain('Restore previous work');
    expect(s.entries.has(SITE_KEY)).toBe(true);
  });

  it('keeps writes off the saved entry while the restore runs', async () => {
    const { s, app } = await offered();

    await app.click('Restore previous work');
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(0));
    await drain();

    expect(s.log).toEqual([]);
  });

  it('a restore that brings the work back releases the entry to later writes', async () => {
    const { s, app } = await offered();

    await app.click('Restore previous work');
    app.restores[0].resolve(true);
    await drain();
    expect(app.buttons()).toEqual([]);

    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(3));
    await drain();
    // The live entry holds the restored work, so its earlier copy goes.
    expect(s.log).toEqual(['put site.las 3', 'remove site.las']);
    expect([...s.entries.values()].map((e) => e.measurements)).toEqual([3]);
  });

  it('a refused restore keeps the entry when the file already holds work of its own', async () => {
    const { s, app, saved } = await offered();

    await app.click('Restore previous work');
    app.restores[0].resolve(false);
    await drain();
    // The user measured once before clicking Restore. That session has work and
    // the same source key, which is not the saved work coming back.
    app.snapshots.at(-1)!.resolve(session(1));
    await drain();
    expect(app.buttons()).toContain('Restore previous work');

    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(1));
    await drain();
    // The saved work is kept unchanged under its own key; the new work is journaled beside it.
    expect(s.entries.get(SITE_KEY)).toBe(saved);
    expect(s.live('site.las')?.measurements).toBe(1);
    expect(app.buttons()).toContain('Restore previous work');
  });

  it('a file that finishes opening during a restore does not offer it again', async () => {
    const { app } = await offered();

    await app.click('Restore previous work');
    app.handle.onSourceLoaded();
    app.snapshots.at(-1)!.resolve(session(0));
    await drain();
    expect(app.buttons()).toEqual([]);

    app.restores[0].resolve(true);
    await drain();
    expect(app.buttons()).toEqual([]);
    expect(app.restores).toHaveLength(1);
  });

  it('never overwrites an entry that is waiting to be restored', async () => {
    const { s, app, saved } = await offered();

    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(5));
    await drain();

    // The live write goes under the key of this visit, so the saved entry is not touched.
    expect(s.log).toEqual(['put site.las 5']);
    expect(s.entries.get(SITE_KEY)).toBe(saved);
    expect(s.live('site.las')?.measurements).toBe(5);
  });
});

describe('a clear asked for before the journal is ready', () => {
  it('Clear recovery data is applied when the store opens, and nothing is offered', async () => {
    const s = fakeStore([entryFor(session(2))]);
    const opening = deferred<RecoveryStore>();
    const app = await start(opening.promise);

    const cleared = clearRecoveryJournal();
    opening.resolve(s.store);
    await drain();
    await cleared;

    expect(app.buttons()).toEqual([]);
    expect(s.log).toContain('clear');
    expect(s.log.every((l) => l === 'clear')).toBe(true);
    expect(s.entries.size).toBe(0);
  });

  it('closing the scan during the startup read keeps the saved work and still offers it', async () => {
    const s = fakeStore([entryFor(session(2))]);
    const list = s.holdLists();
    const app = await start(s.store);

    app.handle.clear();
    list.resolve();
    await drain();

    expect(app.buttons()).toContain('Discard this work');
    expect(s.log).toEqual([]);
    expect(s.entries.size).toBe(1);
  });

  it('the Clear button confirms the deletion', async () => {
    const s = fakeStore([entryFor(session(2))]);
    const app = await start(s.store);

    await app.click('Clear all saved work');

    expect(s.entries.size).toBe(0);
    expect(app.noticeText()).toBe('Recovery data in this browser was deleted.');
  });
});

describe('the localStorage fallback copy is deleted with the rest of the journal', () => {
  const FALLBACK_KEY = 'olv:recovery:journal';
  /** A fallback copy that did not migrate: the key stays in localStorage beside the IndexedDB entries. */
  const withFallback = (): RecoveryEntry => {
    const e = entryFor(session(3, OTHER));
    storage.set(FALLBACK_KEY, JSON.stringify([e]));
    return e;
  };

  it('Clear all saved work removes the IndexedDB entries and the fallback key', async () => {
    const s = fakeStore([entryFor(session(2, OTHER))]);
    withFallback();
    const app = await start(s.store);

    await app.click('Clear all saved work');

    expect(s.entries.size).toBe(0);
    expect(storage.has(FALLBACK_KEY)).toBe(false);
    expect(app.noticeText()).toBe('Recovery data in this browser was deleted.');
  });

  it('Turn off recovery removes the IndexedDB entries and the fallback key', async () => {
    const s = fakeStore([entryFor(session(2, OTHER))]);
    withFallback();
    const app = await start(s.store);

    await app.click('Turn off recovery');

    expect(s.entries.size).toBe(0);
    expect(storage.has(FALLBACK_KEY)).toBe(false);
  });

  it('Discard this work removes only its entry and leaves the fallback key', async () => {
    const s = fakeStore([entryFor(session(2, OTHER))]);
    const fallback = withFallback();
    const app = await start(s.store);

    await app.click('Discard this work');

    expect(s.entries.size).toBe(0);
    expect(storage.get(FALLBACK_KEY)).toBe(JSON.stringify([fallback]));
  });

  it('Clear all saved work with no fallback key behaves as before', async () => {
    const s = fakeStore([entryFor(session(2, OTHER))]);
    const app = await start(s.store);

    await app.click('Clear all saved work');

    expect(s.log).toContain('clear');
    expect(s.entries.size).toBe(0);
    expect(storage.has('olv:recovery:journal')).toBe(false);
    expect(app.noticeText()).toBe('Recovery data in this browser was deleted.');
  });
});

describe('Clear recovery data with no recovery session running', () => {
  const FALLBACK_KEY = 'olv:recovery:journal';
  /** A fresh module copy, so no earlier test's handle is active. */
  const freshClear = async (): Promise<() => Promise<void>> => {
    vi.resetModules();
    return (await import('../src/app/recovery/recoveryController')).clearRecoveryJournal;
  };

  it('removes the fallback key a failed migration left, and the stored entries', async () => {
    const s = fakeStore([entryFor(session(2, OTHER))]);
    fake.store = s.store;
    storage.set(FALLBACK_KEY, JSON.stringify([entryFor(session(3, OTHER))]));
    const clear = await freshClear();

    await clear();

    expect(s.entries.size).toBe(0);
    expect(storage.has(FALLBACK_KEY)).toBe(false);
  });

  it('rejects when the store cannot be cleared, and still removes the fallback key', async () => {
    const s = fakeStore([entryFor(session(2, OTHER))]);
    s.store.clear = () => Promise.reject(new Error('blocked'));
    fake.store = s.store;
    storage.set(FALLBACK_KEY, JSON.stringify([entryFor(session(3, OTHER))]));
    const clear = await freshClear();

    await expect(clear()).rejects.toThrow();

    expect(storage.has(FALLBACK_KEY)).toBe(false);
  });

  it('still clears the store when there is no fallback key', async () => {
    const s = fakeStore([entryFor(session(2, OTHER))]);
    fake.store = s.store;
    const clear = await freshClear();

    await clear();

    expect(s.log).toEqual(['clear']);
    expect(s.entries.size).toBe(0);
    expect(storage.has(FALLBACK_KEY)).toBe(false);
  });
});

describe('reopening a source offers the newest saved work for that source', () => {
  const OTHER_KEY = fingerprintKey(OTHER)!;
  const at = (json: string, savedAt: number): RecoveryEntry => {
    const built = buildEntry(json, savedAt);
    if (!('entry' in built)) throw new Error('fixture has no work');
    return built.entry;
  };

  const both = { openSources: async () => [SITE, OTHER] };
  const files = (s: ReturnType<typeof fakeStore>): string[] => [...s.entries.values()].map((e) => e.fileName).sort();

  it('one copy stays once it holds the work of the scan that was active before', async () => {
    const s = fakeStore();
    const app = await start(s.store, both);
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(1));
    await drain();
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(3, OTHER));
    await drain();
    expect(files(s)).toEqual(['other.las']);
  });

  it('a copy with an item the new one lacks stays', async () => {
    const s = fakeStore();
    const app = await start(s.store, both);
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(3));
    await drain();
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(1, OTHER));
    await drain();
    expect(files(s)).toEqual(['other.las', 'site.las']);
  });

  it('work deleted while another scan is active is not offered again', async () => {
    const s = fakeStore();
    const app = await start(s.store, both);
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(1));
    await drain();
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(1, OTHER));
    await drain();
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(0, OTHER));
    await drain();
    expect(files(s)).toEqual([]);
  });

  it('closing drops the earlier copy of work restored beside another scan', async () => {
    const s = fakeStore([at(session(2), Date.now() - 2000)]);
    const app = await start(s.store, both);
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0, OTHER));
    await drain();
    await app.click('Restore previous work');
    app.restores[0].resolve(true);
    await drain();
    app.handle.clear();
    await drain();
    expect(files(s)).toEqual([]);
  });

  it('save A then B, reopen A: offers A and keeps B', async () => {
    const a = at(session(2), Date.now() - 2000);
    const b = at(session(4, OTHER), Date.now() - 1000);
    const s = fakeStore([b, a]);
    const app = await start(s.store);
    expect(app.noticeText()).toContain('other.las');

    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0));
    await drain();
    expect(app.noticeText()).toContain('This file matches your unsaved work: 2 measurements on site.las');

    await app.click('Restore previous work');
    app.restores[0].resolve(true);
    await drain();
    expect(s.entries.get(OTHER_KEY)).toBe(b);
  });

  it('work on another scan than the one opened last names its scan, and the order to open them', async () => {
    const doc = { ...JSON.parse(session(2, OTHER)) as { measurements: object[] }, projectFrame: { layers: [{ layerId: 'A', sourceName: 'site.las' }, { layerId: 'B', sourceName: 'other.las' }] } };
    doc.measurements = doc.measurements.map((m) => ({ ...m, owner: { layerId: 'A' } }));
    const s = fakeStore([at(JSON.stringify({ ...doc, annotations: [{ attachments: [{}] }] }), Date.now())]);
    const app = await start(s.store);
    expect(app.noticeText()).toContain('2 measurements, 1 annotation on site.las and other.las, saved ');
    expect(app.noticeText()).toContain(', without 1 attached file. Open site.las, then other.las again (the same files or URLs) to restore it.');

    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0));
    await drain();
    expect(app.noticeText()).toContain('Open site.las, then other.las to restore it.');

    app.handle.onSourceLoaded();
    app.snapshots[1].resolve(session(0, OTHER));
    await drain();
    expect(app.buttons()).toContain('Restore previous work');
  });

  it('says how to make a scan again that was a copy held only in memory, also when it was not opened last', async () => {
    const layers = [{ layerId: 'A', sourceName: 'clip.las', unsavedCopyOf: 'survey.las' }, { layerId: 'B', sourceName: 'other.las' }, { layerId: 'C', sourceName: 'spare.las', unsavedCopyOf: 'far.las' }];
    const doc = { ...JSON.parse(session(1, OTHER)) as object, measurements: [{ id: 'm', owner: { layerId: 'A' } }], projectFrame: { layers } };
    const app = await start(fakeStore([at(JSON.stringify(doc), Date.now())]).store);
    expect(app.noticeText()).toContain('Open clip.las, then other.las again (the same files or URLs) to restore it. clip.las was a copy of a clip of survey.las held only in memory.');
    expect(app.noticeText()).not.toContain('spare.las');
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0));
    await drain();
    expect(app.noticeText()).toContain('Open clip.las, then other.las to restore it. clip.las was a copy');
  });

  it('keeps the notice short when the work is on many scans', async () => {
    const layers = Array.from({ length: 30 }, (_, i) => ({ layerId: `L${i}`, sourceName: `county-survey-tile-${i}.las` }));
    const doc = { ...JSON.parse(session(1, OTHER)) as object, measurements: layers.map((l) => ({ id: l.layerId, owner: { layerId: l.layerId } })), projectFrame: { layers } };
    const app = await start(fakeStore([at(JSON.stringify(doc), Date.now())]).store);
    expect(app.noticeText()).toContain('Open those scans, then other.las again (the same files or URLs) to restore it.');
    expect(app.noticeText().length).toBeLessThan(500);
  });

  it('a source with no saved work says the file differs', async () => {
    const s = fakeStore([at(session(4, OTHER), Date.now())]);
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0));
    await drain();
    expect(app.noticeText()).toContain('The open file differs from other.las');
    expect(app.buttons()).not.toContain('Restore previous work');
  });

  it('an entry that expired after boot is not offered', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(1_000_000_000_000);
      const a = at(session(2), Date.now());
      const s = fakeStore([a]);
      const app = await start(s.store);
      vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60 * 1000);
      app.handle.onSourceLoaded();
      app.snapshots[0].resolve(session(0));
      await drain();
      expect(app.buttons()).not.toContain('Restore previous work');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a source that loads before the journal is ready is matched once it opens', async () => {
    const a = at(session(2), Date.now() - 2000);
    const s = fakeStore([at(session(4, OTHER), Date.now()), a]);
    const opening = deferred<RecoveryStore>();
    const app = await start(opening.promise);
    app.handle.onSourceLoaded();
    opening.resolve(s.store);
    await drain();
    app.snapshots.at(-1)!.resolve(session(0));
    await drain();
    expect(app.noticeText()).toContain('2 measurements on site.las');
    expect(app.buttons()).toContain('Restore previous work');
  });

  it('opening B while A is still being matched shows the match for B', async () => {
    const a = at(session(2), Date.now() - 2000);
    const b = at(session(4, OTHER), Date.now() - 1000);
    const s = fakeStore([b, a]);
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.handle.onSourceLoaded();
    app.snapshots[1].resolve(session(0, OTHER));
    await drain();
    app.snapshots[0].resolve(session(0));
    await drain();
    expect(app.noticeText()).toContain('This file matches your unsaved work: 4 measurements on other.las');
  });

  describe('the phone form', () => {
    it('a matching file keeps a direct Restore beside Review', async () => {
      const s = fakeStore([at(session(2), Date.now() - 2000)]);
      const app = await start(s.store);
      app.handle.onSourceLoaded();
      app.snapshots[0].resolve(session(0));
      await drain();
      expect(app.notice()!.className).toContain('has-compact');
      const c = app.compact()!;
      expect(c.text).toBe('Unsaved work for site.las');
      expect(c.buttons.map((b) => b.textContent)).toEqual(['Restore previous work', 'Review']);
      for (const fn of c.buttons[0]!.clicks) fn();
      await drain();
      expect(app.restores).toHaveLength(1);
    });

    it('another file shows its name and Review, which opens every choice', async () => {
      const s = fakeStore([at(session(4, OTHER), Date.now())]);
      const app = await start(s.store);
      app.handle.onSourceLoaded();
      app.snapshots[0].resolve(session(0));
      await drain();
      const c = app.compact()!;
      expect(c.text).toBe('Unsaved work on other.las');
      expect(c.buttons.map((b) => b.textContent)).toEqual(['Review']);
      const review = c.buttons[0]!;
      expect(review.attrs.get('aria-expanded')).toBe('false');
      for (const fn of review.clicks) fn();
      expect(app.notice()!.className).toContain('is-expanded');
      expect(review.attrs.get('aria-expanded')).toBe('true');
      // The full notice keeps its text and every action.
      expect(app.noticeText()).toContain('The open file differs from other.las');
      expect(app.buttons()).toEqual(['Keep for later', 'Discard this work', 'Clear all saved work']);
    });

    it('the boot notice has the phone form; the deleted confirmation does not', async () => {
      const s = fakeStore([at(session(4, OTHER), Date.now())]);
      const app = await start(s.store);
      expect(app.compact()!.text).toBe('Unsaved work on other.las');
      await app.click('Clear all saved work');
      expect(app.noticeText()).toBe('Recovery data in this browser was deleted.');
      expect(app.compact()).toBeNull();
    });

    it('the stylesheet hides the full notice on a phone until Review', () => {
      const css = readFileSync('src/styles/99y3-workspace-polish.css', 'utf8');
      expect(css).toContain('.olv-recovery-notice.has-compact:not(.is-expanded) > .olv-recovery-full { display: none; }');
      expect(css).toMatch(/\n\.olv-recovery-compact \{ display: none; \}/);
    });
  });

  describe('which choice is bright', () => {
    const looks = (app: { notice(): FakeElement | null }): Record<string, string> =>
      Object.fromEntries((app.notice()?.children[1]?.children ?? []).map((b) => [b.textContent, b.className]));

    it('Restore is the one bright button; the two deletes are amber text', async () => {
      const s = fakeStore([at(session(2), Date.now() - 2000)]);
      const app = await start(s.store);
      app.handle.onSourceLoaded();
      app.snapshots[0].resolve(session(0));
      await drain();
      const l = looks(app);
      expect(l['Restore previous work']).toBe('olv-toast-cancel olv-lt-go is-plain');
      expect(l['Discard this work']).toBe('olv-toast-cancel olv-lt-quiet is-risk');
      expect(l['Clear all saved work']).toBe('olv-toast-cancel olv-lt-quiet is-risk');
      // The phone form's own Restore is bright too; Review is plain quiet text.
      expect(app.compact()!.buttons.map((b) => b.className)).toEqual(['olv-toast-cancel olv-lt-go is-plain', 'olv-toast-cancel olv-lt-quiet']);
    });

    it('Keep for later is the bright button of the notice about another file', async () => {
      const s = fakeStore([at(session(4, OTHER), Date.now() - 1000)]);
      const app = await start(s.store);
      app.handle.onSourceLoaded();
      app.snapshots[0].resolve(session(0));
      await drain();
      const l = looks(app);
      expect(l['Keep for later']).toBe('olv-toast-cancel olv-lt-go is-plain');
      expect(l['Discard this work']).toContain('is-risk');
    });

    it('the boot notice offers only amber choices, none bright', async () => {
      const s = fakeStore([at(session(4, OTHER), Date.now())]);
      const app = await start(s.store);
      const all = Object.values(looks(app));
      expect(all).toHaveLength(3);
      expect(all.every((c) => c === 'olv-toast-cancel olv-lt-quiet is-risk')).toBe(true);
    });
  });

  it('Keep for later closes the notice about another file and deletes nothing', async () => {
    const b = at(session(4, OTHER), Date.now() - 1000);
    const s = fakeStore([b]);
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0));
    await drain();
    expect(app.noticeText()).toContain('was not restored');
    await app.click('Keep for later');
    expect(app.buttons()).toEqual([]);
    expect(s.log).toEqual([]);
    expect(s.entries.get(OTHER_KEY)).toBe(b);
  });

  it('an open annotation form hides the recovery notice so its Save stays reachable', () => {
    const css = readFileSync('src/styles/72-panel-rails.css', 'utf8');
    expect(css).toContain('body:has(.olv-anno-editor:not(.olv-hidden)) .olv-toast.olv-recovery-notice { display: none; }');
  });

  it('the notice ends left of the review drawer, and sits above it where the drawer is a bottom sheet', () => {
    const rails = readFileSync(new URL('../src/styles/72-panel-rails.css', import.meta.url), 'utf8');
    const drawer = readFileSync(new URL('../src/styles/70-measurement-panels.css', import.meta.url), 'utf8');
    const controller = readFileSync(new URL('../src/app/recovery/recoveryController.ts', import.meta.url), 'utf8');
    expect(drawer).toMatch(/\.olv-review-panel \{[^}]*width: min\(var\(--olv-review-panel-width\),/);
    expect(rails).toMatch(/body:has\(\.olv-review-panel\) \.olv-toast\.olv-recovery-notice \{\s*--olv-notice-end: calc\(100vw - var\(--olv-review-panel-width\)/);
    expect(drawer).toMatch(/@media \(max-width: 767px\) \{\s*\.olv-review-panel \{ top: auto;/);
    expect(controller).toMatch(/NOTICE_CLEAR_OF = \[[^\]]*'\.olv-review-panel'/);
  });

  it('a failed restore keeps the entry and Discard removes that entry and keeps B', async () => {
    const a = at(session(2), Date.now() - 2000);
    const b = at(session(4, OTHER), Date.now() - 1000);
    const s = fakeStore([b, a]);
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0));
    await drain();
    await app.click('Restore previous work');
    app.restores[0].resolve(false);
    await drain();
    expect(s.entries.get(SITE_KEY)).toBe(a);
    await app.click('Discard this work');
    expect(s.log).toEqual(['remove site.las']);
    expect(s.entries.get(OTHER_KEY)).toBe(b);
  });

  it('writes on A never replace or delete the saved entry for A while B is the newest', async () => {
    const a = at(session(2), Date.now() - 2000);
    const s = fakeStore([at(session(4, OTHER), Date.now()), a]);
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0));
    await drain();
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(0));
    await drain();
    expect(s.log).toEqual([]);
    expect(s.entries.get(SITE_KEY)).toBe(a);
  });
});

describe('a write for another source never evicts saved work', () => {
  it('passes every entry waiting to be restored to the store, and a full journal skips the write', async () => {
    const keys: RecoveryEntry[] = [];
    for (let i = 0; i < 5; i++) {
      keys.push(entryFor(session(1, { ...SITE, fileName: `s${i}.las` })));
    }
    const s = fakeStore(keys);
    let passed: readonly string[] = [];
    s.store.put = ((orig) => (e: RecoveryEntry, keep?: readonly string[]) => {
      passed = keep ?? [];
      if ((keep ?? []).length >= 5) { s.log.push('skipped'); return Promise.reject(new Error('held-full')); }
      return orig(e, keep);
    })(s.store.put.bind(s.store));
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0, OTHER));
    await drain();
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(3, OTHER));
    await drain();
    expect([...passed].sort()).toEqual(keys.map((e) => e.key).sort());
    expect(s.log).toContain('skipped');
    expect(s.entries.size).toBe(5);
    // A full journal is not a storage failure: later writes still go out.
    await app.editAndHide();
    expect(app.snapshots.length).toBeGreaterThan(2);
  });
});

describe('snapshotNow, taken before work is replaced', () => {
  it('stores the current session as saved work that later writes leave alone', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    const stored = app.handle.snapshotNow();
    app.snapshots.at(-1)!.resolve(session(2));
    expect(await stored).toBe(true);
    expect([...s.entries.values()].map((e) => e.measurements)).toEqual([2]);
    expect(app.handle.hasPending()).toBe(true);
  });
  it('reports false and stores nothing for a session with no work', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    const stored = app.handle.snapshotNow();
    app.snapshots.at(-1)!.resolve(session(0));
    expect(await stored).toBe(false);
    expect(s.entries.size).toBe(0);
  });
});

describe('closing the scan removes only that scan\'s own recovery entry', () => {
  it('keeps the work a Replace kept for recovery', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    const stored = app.handle.snapshotNow();
    app.snapshots.at(-1)!.resolve(session(2));
    expect(await stored).toBe(true);

    app.handle.clear();
    await drain();

    expect(s.log).not.toContain('clear');
    expect([...s.entries.values()].map((e) => e.measurements)).toEqual([2]);
  });

  it('keeps saved work for other files that was offered at boot', async () => {
    const other = entryFor(session(4, OTHER));
    const s = fakeStore([other]);
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots.at(-1)!.resolve(session(0));
    await drain();
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(1));
    await drain();
    expect(s.live('site.las')?.measurements).toBe(1);

    app.handle.clear();
    await drain();

    expect(s.log).not.toContain('clear');
    expect(s.live('site.las')).toBeUndefined();
    expect([...s.entries.values()]).toEqual([other]);
    // Reopening that file still offers its saved work.
    app.handle.onSourceLoaded();
    app.snapshots.at(-1)!.resolve(session(0, OTHER));
    await drain();
    expect(app.noticeText()).toContain('This file matches your unsaved work: 4 measurements on other.las');
  });

  it('a later write still never evicts the saved work kept across the close', async () => {
    const other = entryFor(session(4, OTHER));
    const s = fakeStore([other]);
    let passed: readonly string[] = [];
    s.store.put = ((orig) => (e: RecoveryEntry, keep?: readonly string[]) => {
      passed = keep ?? [];
      return orig(e, keep);
    })(s.store.put.bind(s.store));
    const app = await start(s.store);
    app.handle.clear();
    app.handle.onSourceLoaded();
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(1));
    await drain();
    expect(passed).toEqual([other.key]);
  });
});

describe('work on a file whose earlier work is held is still journaled', () => {
  it('a reopened file with saved work waiting keeps journaling new work beside it', async () => {
    const saved = entryFor(session(2));
    const s = fakeStore([saved]);
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0));
    await drain();
    expect(app.buttons()).toContain('Restore previous work');

    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(5));
    await drain();

    const stored = [...s.entries.values()];
    // The saved work is unchanged, and the new work is stored as well.
    expect(stored.find((e) => e.json === saved.json)).toBeDefined();
    expect(stored.find((e) => e.measurements === 5)).toBeDefined();
    expect(stored).toHaveLength(2);
    // The offer on screen still restores the saved work.
    await app.click('Restore previous work');
    expect(app.restores).toHaveLength(1);
  });

  it('restoring the saved work releases its copy once the live entry stores it', async () => {
    const saved = entryFor(session(2));
    const s = fakeStore([saved]);
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0));
    await drain();
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(1));
    await drain();
    expect(s.entries.size).toBe(2);

    await app.click('Restore previous work');
    app.restores[0].resolve(true);
    await drain();
    expect(app.handle.hasPending()).toBe(false);
    // Until the restored work reaches the live entry, its earlier copy stays.
    expect(s.entries.size).toBe(2);

    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(2));
    await drain();
    expect([...s.entries.values()]).toEqual([s.live('site.las')]);
    expect(s.live('site.las')?.measurements).toBe(2);
  });

  /** A page with one saved copy of site.las restored. `reading` runs once the restore is asked for and not yet done. */
  async function restored(reading: (app: Awaited<ReturnType<typeof start>>) => Promise<void> = async () => {}) {
    const saved = entryFor(session(2));
    const s = fakeStore([saved]);
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(0));
    await drain();
    await app.click('Restore previous work');
    await reading(app);
    app.restores[0].resolve(true);
    await drain();
    return { saved, s, app };
  }

  it('a write that read the page before a restore leaves the restored copy stored', async () => {
    let read: { resolve(json: string): void } | undefined;
    const { saved, s, app } = await restored(async (page) => { await page.editAndHide(); read = page.snapshots.at(-1); });
    read!.resolve(session(1));
    await drain();
    expect([s.entries.get(saved.key), s.live('site.las')?.measurements]).toEqual([saved, 1]);
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(2));
    await drain();
    expect([...s.entries.values()]).toEqual([s.live('site.las')]);
  });

  it('restored work that is deleted from the page leaves no copy to offer again', async () => {
    const { s, app } = await restored();
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(0));
    await drain();
    expect(s.entries.size).toBe(0);
  });

  it('work after a Replace snapshot is journaled, and the snapshot is kept', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    const stored = app.handle.snapshotNow();
    app.snapshots.at(-1)!.resolve(session(2));
    expect(await stored).toBe(true);

    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(7));
    await drain();

    expect([...s.entries.values()].map((e) => e.measurements).sort()).toEqual([2, 7]);
    expect(s.live('site.las')?.measurements).toBe(7);
  });

  it('after a reload both are offered for the file, newest first', async () => {
    const s = fakeStore();
    const first = await start(s.store);
    first.handle.onSourceLoaded();
    const stored = first.handle.snapshotNow();
    first.snapshots.at(-1)!.resolve(session(2));
    await stored;
    await new Promise((r) => setTimeout(r, 2));
    await first.editAndHide();
    first.snapshots.at(-1)!.resolve(session(7));
    await drain();
    first.lifetime.abort();

    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots.at(-1)!.resolve(session(0));
    await drain();
    expect(app.noticeText()).toContain('7 measurements on site.las');
    await app.click('Discard this work');
    expect(app.noticeText()).toContain('2 measurements on site.las');
    expect(app.buttons()).toContain('Restore previous work');
  });
});

describe('a write the store refuses for its size skips that write and keeps recovery on', () => {
  it.each([
    ['too large for localStorage', () => new Error('too-large-for-localstorage'), 'skipped-too-large'],
    ['over the storage quota', () => Object.assign(new Error('quota'), { name: 'QuotaExceededError' }), 'skipped-quota'],
  ])('%s', async (_label, error, token) => {
    const s = fakeStore();
    let refuse = true;
    s.store.put = ((orig) => (e: RecoveryEntry, keep?: readonly string[]) =>
      refuse ? Promise.reject(error()) : orig(e, keep))(s.store.put.bind(s.store));
    const app = await start(s.store);
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(1));
    await drain();
    expect(recoveryStatus()).toBe(`on:indexeddb:${token}`);

    refuse = false;
    await app.editAndHide();
    expect(app.snapshots).toHaveLength(2);
    app.snapshots.at(-1)!.resolve(session(1));
    await drain();
    expect(s.live('site.las')?.measurements).toBe(1);
    expect(recoveryStatus()).toBe('on:indexeddb');
  });
});

describe('a snapshot that cannot be taken says so in the status and the console', () => {
  it('a write whose serialize fails stores nothing, reports it, and the next write clears it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = fakeStore();
    const app = await start(s.store);
    await app.editAndHide();
    app.snapshots.at(-1)!.reject(new TypeError('Failed to fetch dynamically imported module: https://h/x.js'));
    await drain();
    expect(s.log).toEqual([]);
    expect(recoveryStatus()).toBe('on:indexeddb:serialize-failed');
    expect(warn).toHaveBeenCalledWith('OpenLiDARViewer: recovery snapshot could not be taken.', expect.any(TypeError));

    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(1));
    await drain();
    expect(recoveryStatus()).toBe('on:indexeddb');
    warn.mockRestore();
  });

  it('snapshotNow reports false and the status says why', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = fakeStore();
    const app = await start(s.store);
    const stored = app.handle.snapshotNow();
    app.snapshots.at(-1)!.reject(new Error('lazy import failed'));
    expect(await stored).toBe(false);
    expect(recoveryStatus()).toBe('on:indexeddb:serialize-failed');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('matching saved work to a newly opened file reports a failed serialize, and the next load offers the work', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = fakeStore([entryFor(session(2))]);
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots.at(-1)!.reject(new Error('lazy import failed'));
    await drain();
    expect(recoveryStatus()).toBe('on:indexeddb:serialize-failed');
    expect(warn).toHaveBeenCalledWith('OpenLiDARViewer: recovery snapshot could not be taken.', expect.any(Error));
    // It does not claim the open file differs: it could not tell.
    expect(app.noticeText()).not.toMatch(/differs/);

    app.handle.onSourceLoaded();
    app.snapshots.at(-1)!.resolve(session(0));
    await drain();
    expect(app.buttons()).toContain('Restore previous work');
    warn.mockRestore();
  });
});

describe('each page visit keeps its own entry, so tabs on one scan do not write over each other', () => {
  /** Another tab on the same browser store, with `measurements` on the same scan. */
  async function tabWith(s: ReturnType<typeof fakeStore>, measurements: number) {
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(measurements));
    await drain();
    return app;
  }

  it('two tabs with different work both keep it, and the next visit offers both, newest first', async () => {
    const s = fakeStore();
    await tabWith(s, 1);
    await new Promise((r) => setTimeout(r, 2));
    await tabWith(s, 4);
    expect([...s.entries.values()].map((e) => e.measurements).sort()).toEqual([1, 4]);

    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots.at(-1)!.resolve(session(0));
    await drain();
    expect(app.noticeText()).toContain('4 measurements on site.las');
    await app.click('Discard this work');
    expect(app.noticeText()).toContain('1 measurement on site.las');
    expect([...s.entries.values()].map((e) => e.measurements)).toEqual([1]);
  });

  it('a second tab on the scan with no work of its own deletes nothing', async () => {
    const s = fakeStore();
    const second = await start(s.store);
    second.handle.onSourceLoaded();
    await tabWith(s, 3);

    await second.editAndHide();
    second.snapshots.at(-1)!.resolve(session(0));
    await drain();
    expect([...s.entries.values()].map((e) => e.measurements)).toEqual([3]);

    second.handle.clear();
    await drain();
    expect([...s.entries.values()].map((e) => e.measurements)).toEqual([3]);
  });

  it('closing the scan in one tab leaves the work of the other', async () => {
    const s = fakeStore();
    const first = await tabWith(s, 1);
    await tabWith(s, 2);
    first.handle.clear();
    await drain();
    expect([...s.entries.values()].map((e) => e.measurements)).toEqual([2]);
  });

  it('work cleared on the scan removes the entry this visit stored for it', async () => {
    const s = fakeStore();
    const app = await tabWith(s, 2);
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(0));
    await drain();
    expect(s.entries.size).toBe(0);
  });

  it.each([
    ['Discard this work', async (app: Awaited<ReturnType<typeof start>>) => { await app.click('Discard this work'); }],
    ['a restore that is then stored', async (app: Awaited<ReturnType<typeof start>>) => {
      await app.click('Restore previous work');
      app.restores[0].resolve(true);
      await drain();
      await app.editAndHide();
      app.snapshots.at(-1)!.resolve(session(1));
      await drain();
    }],
  ])('%s leaves newer work the other tab has stored since', async (_what, act) => {
    const s = fakeStore();
    const other = await tabWith(s, 1);
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    app.snapshots.at(-1)!.resolve(session(0));
    await drain();
    expect(app.noticeText()).toContain('1 measurement on site.las');

    await new Promise((r) => setTimeout(r, 2));
    await other.editAndHide();
    other.snapshots.at(-1)!.resolve(session(6));
    await drain();
    await act(app);
    expect([...s.entries.values()].map((e) => e.measurements)).toContain(6);
  });
});

describe('when a write starts', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); });
  afterEach(() => { vi.useRealTimers(); });
  const pass = async (ms: number): Promise<void> => { vi.advanceTimersByTime(ms); await drain(); };

  it('a second after the last interaction, and at the latest five seconds after the first while they go on', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    app.edit();
    await pass(DEBOUNCE_MS - 1);
    expect(app.snapshots).toHaveLength(0);
    await pass(1);
    expect(app.snapshots).toHaveLength(1);
    app.snapshots[0].resolve(session(1));
    await drain();
    expect(s.log).toEqual(['put site.las 1']);

    for (let t = 0; t < LONGEST_WAIT_MS; t += 500) { app.edit(); await pass(500); }
    expect(app.snapshots).toHaveLength(2);
  });

  it('after the file that was loading is open, for an interaction made during the load', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    app.setLoading(true);
    app.edit();
    await pass(DEBOUNCE_MS);
    expect(app.snapshots).toHaveLength(0);
    app.setLoading(false);
    await pass(DEBOUNCE_MS);
    app.snapshots[0].resolve(session(2));
    await drain();
    expect(s.log).toEqual(['put site.las 2']);
  });

  it('again, when a scan finished opening while the session was read', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    app.edit();
    await pass(DEBOUNCE_MS);
    app.handle.onSourceLoaded();
    app.snapshots[0].resolve(session(1));
    await drain();
    expect(s.log).toEqual([]);
    await pass(DEBOUNCE_MS);
    app.snapshots[1].resolve(session(1));
    await drain();
    expect(s.log).toEqual(['put site.las 1']);
  });

  it('once the store is open, for an interaction made before', async () => {
    const s = fakeStore();
    const opening = deferred<RecoveryStore>();
    const app = await start(opening.promise);
    app.edit();
    await pass(DEBOUNCE_MS);
    expect(app.snapshots).toHaveLength(0);
    opening.resolve(s.store);
    await drain();
    await pass(DEBOUNCE_MS);
    app.snapshots[0].resolve(session(3));
    await drain();
    expect(s.log).toEqual(['put site.las 3']);
  });

  it('as the page is hidden or goes away, and says so to the store', async () => {
    const s = fakeStore();
    const last: Array<boolean | undefined> = [];
    s.store.put = ((orig) => (e: RecoveryEntry, keep?: readonly string[], leaving?: boolean) => {
      last.push(leaving);
      return orig(e, keep, leaving);
    })(s.store.put.bind(s.store));
    const app = await start(s.store);
    app.edit();
    await pass(DEBOUNCE_MS);
    app.snapshots.at(-1)!.resolve(session(1));
    await drain();
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(2));
    await drain();
    app.edit();
    for (const fn of windowListeners.get('pagehide') ?? []) fn();
    await drain();
    app.snapshots.at(-1)!.resolve(session(3));
    await drain();
    expect(last).toEqual([false, true, true]);
    // Nothing is pending, so leaving again reads and stores nothing.
    for (const fn of windowListeners.get('pagehide') ?? []) fn();
    await drain();
    expect(app.snapshots).toHaveLength(3);
  });

  it('as the page is hidden, for a session that leaves held work out, without waiting for its copy', async () => {
    const waits = JSON.stringify({ measurements: [{ id: 'h1' }], annotations: [], views: [], projectFrame: { layers: [{ layerId: 'B', sourceName: 'b.las' }] } });
    const s = fakeStore();
    const put = s.store.put.bind(s.store);
    s.store.put = () => Promise.reject(new Error('held-full'));
    const app = await start(s.store, { heldWork: { watch: (fn) => { fn(waits); }, matchesOpen: async () => false, restore: async () => ({ placed: 0, rest: null }) } });
    s.store.put = put;
    const sent = s.holdPuts();
    await app.editAndHide();
    app.snapshots[0].resolve(session(1));
    await drain();
    expect(s.log).toEqual(['put b.las 1', 'put site.las 1']);
    sent.resolve();
    await drain();
    expect([...s.entries.values()].map((e) => e.fileName).sort()).toEqual(['b.las', 'site.las']);
    expect(app.messages).toEqual([]);
  });
});

describe('work that is not kept is reported to the user', () => {
  const refusing = (error: () => Error) => {
    const s = fakeStore();
    s.store.put = () => Promise.reject(error());
    return s;
  };
  const twoWrites = async (app: Awaited<ReturnType<typeof start>>): Promise<void> => {
    for (let i = 1; i <= 2; i++) {
      await app.editAndHide();
      app.snapshots.at(-1)?.resolve(session(i));
      await drain();
    }
  };

  it.each([
    ['full storage', () => Object.assign(new Error('quota'), { name: 'QuotaExceededError' }), 'the storage of this browser is full. Save the session to keep the work.'],
    ['work too large for the store', () => new Error('too-large-for-localstorage'), 'it is too large for the storage of this browser. Save the session to keep the work.'],
    ['every place taken by waiting work', () => new Error('held-full'), 'all 5 places hold earlier work that waits to be restored. Save the session to keep the work, or run Clear recovery data.'],
    ['a store that fails', () => new Error('disk'), 'the storage of this browser failed. Save the session to keep the work.'],
  ])('%s, once', async (_what, error, why) => {
    const app = await start(refusing(error).store);
    expect(app.messages).toEqual([]);
    await twoWrites(app);
    expect(app.messages).toEqual([`Work on this page is not being saved for recovery: ${why}`]);
  });

  it('blocked storage, once there is work on the page', async () => {
    const app = await start(null);
    expect(recoveryStatus()).toBe('off:storage-unavailable');
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(0));
    await drain();
    expect(app.messages).toEqual([]);
    await twoWrites(app);
    expect(app.messages).toEqual(['Work on this page is not being saved for recovery: this browser does not let the page store data. Save the session to keep the work.']);
    // Told: later interactions read nothing.
    const read = app.snapshots.length;
    await app.editAndHide();
    expect(app.snapshots).toHaveLength(read);
  });

  it('blocked storage that throws on access does not stop the app', async () => {
    const blocked = { configurable: true, get(): never { throw new DOMException('The operation is insecure.', 'SecurityError'); } };
    const names = ['indexedDB', 'localStorage'] as const;
    const kept = names.map((n) => Object.getOwnPropertyDescriptor(globalThis, n));
    for (const n of names) Object.defineProperty(globalThis, n, blocked);
    try {
      const app = await start(null);
      await twoWrites(app);
      expect(app.messages).toHaveLength(1);
      await expect(clearRecoveryJournal()).resolves.toBeUndefined();
    } finally {
      for (const [i, n] of names.entries()) {
        if (kept[i]) Object.defineProperty(globalThis, n, kept[i]!);
        else delete (globalThis as Record<string, unknown>)[n];
      }
    }
  });

  /** The session of a tileset, which has no scan summary: a tileset states no number of points. */
  const onTileset = (measurements: number): string => JSON.stringify({ measurements: Array.from({ length: measurements }, (_, i) => ({ id: `m${i}` })) });
  const writeOnTileset = async (app: Awaited<ReturnType<typeof start>>, measurements: number): Promise<void> => {
    await app.editAndHide();
    app.snapshots.at(-1)?.resolve(onTileset(measurements));
    await drain();
  };

  it('work on a scan that cannot be recognised when it opens again, once, while there is some', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await writeOnTileset(app, 0);
    expect([app.messages, recoveryStatus()]).toEqual([[], 'on:indexeddb']);
    await writeOnTileset(app, 1);
    await writeOnTileset(app, 2);
    expect(app.messages).toEqual(['Work on this page is not being saved for recovery: this scan cannot be recognised when it opens again. Save the session to keep the work.']);
    expect([s.log, recoveryStatus()]).toEqual([[], 'on:indexeddb:skipped-no-source']);
    // A Replace over it does not count as kept, and work on another scan is stored.
    const kept = app.handle.snapshotNow();
    app.snapshots.at(-1)!.resolve(onTileset(2));
    expect(await kept).toBe(false);
    await twoWrites(app);
    expect([app.messages.length, recoveryStatus(), s.live('site.las')?.measurements]).toEqual([1, 'on:indexeddb', 2]);
  });

  it('blocked storage is told for work on such a scan too', async () => {
    const app = await start(null);
    await writeOnTileset(app, 0);
    expect(app.messages).toEqual([]);
    await writeOnTileset(app, 1);
    await writeOnTileset(app, 2);
    expect(app.messages).toEqual(['Work on this page is not being saved for recovery: this browser does not let the page store data. Save the session to keep the work.']);
  });

  it('nothing is said after the user turned recovery off', async () => {
    setRecoveryEnabled(false);
    const app = await start(fakeStore().store);
    await twoWrites(app);
    expect(app.messages).toEqual([]);
    expect(app.snapshots).toHaveLength(0);
  });

  it('nothing is said while the work is stored', async () => {
    const app = await start(fakeStore().store);
    await twoWrites(app);
    expect(app.messages).toEqual([]);
  });
});

describe('work on the preview of a file that is opening', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); });
  afterEach(() => { vi.useRealTimers(); });

  /** The work on the preview of big.las as a session document: the measurements `ids`. */
  const onBig = (...ids: string[]): string => JSON.stringify({
    measurements: ids.map((id) => ({ id })), annotations: [], views: [], projectFrame: { layers: [{ layerId: 'preview-1', sourceName: 'big.las' }] },
  });
  const NOT_SAVED = 'Work on this page is not being saved for recovery: ';

  /** A page with a preview up, over a store that refuses what the IndexedDB store refuses. `waiting` places hold work of earlier visits. */
  async function previewing(waiting = 0) {
    const s = fakeStore(Array.from({ length: waiting }, (_, i) => entryFor(session(1, { ...SITE, fileName: `s${i}.las` }))));
    const put = s.store.put.bind(s.store);
    const at = { refuse: null as Error | null, work: null as string | null | undefined, hold: (_json: string | null): void => {} };
    s.store.put = async (e, keep = [], leaving = false, spare) => {
      if (at.refuse) throw at.refuse;
      if (leaving) {
        if (keep.filter((k) => k !== e.key).length >= MAX_ENTRIES) throw new Error('held-full');
        return put(e);
      }
      const kept = evict(e, [...s.entries.values()], keep, Infinity, spare);
      await put(e);
      for (const k of s.entries.keys()) if (!kept.some((x) => x.key === k)) s.entries.delete(k);
    };
    const app = await start(s.store, {
      heldWork: { watch: (fn) => { at.hold = fn; }, preview: () => at.work, matchesOpen: async () => false, restore: async () => ({ placed: 0, rest: null }) },
    });
    /** Answer the session being read: `n` measurements on the open scan, or no session for a preview alone. */
    const answer = async (n: number | null): Promise<void> => {
      app.snapshots.at(-1)!.resolve(n === null ? null : session(n));
      await drain();
    };
    return {
      s, at, app,
      async write(n: number | null): Promise<void> { app.edit(); vi.advanceTimersByTime(DEBOUNCE_MS); await drain(); await answer(n); },
      async hide(n: number | null): Promise<void> { await app.editAndHide(); await answer(n); },
      stored: (): string[] => [...s.entries.values()].map((e) => `${e.fileName} ${e.measurements}`).filter((e) => !/^s\d/.test(e)).sort(),
    };
  }

  it('is stored beside the work of the open scan, and alone when no other scan is open', async () => {
    const beside = await previewing();
    beside.at.work = onBig('a');
    await beside.write(2);
    expect(beside.stored()).toEqual(['big.las 1', 'site.las 2']);
    const alone = await previewing();
    alone.at.work = onBig('a');
    await alone.write(null);
    alone.at.work = onBig('a', 'b');
    await alone.write(null);
    expect(alone.stored()).toEqual(['big.las 2']);
    expect([...beside.app.messages, ...alone.app.messages]).toEqual([]);
  });

  it('is not stored while the scene changes, and is after it', async () => {
    const p = await previewing();
    p.at.work = onBig('a');
    p.app.setLoading(true);
    await p.app.editAndHide();
    expect(p.app.snapshots).toHaveLength(0);
    expect(p.stored()).toEqual([]);
    p.app.setLoading(false);
    vi.advanceTimersByTime(DEBOUNCE_MS);
    await drain();
    p.app.snapshots[0]!.resolve(null);
    await drain();
    expect(p.stored()).toEqual(['big.las 1']);
  });

  it('is sent as the page is hidden, before the session is read', async () => {
    const p = await previewing();
    p.at.work = onBig('a');
    await p.app.editAndHide();
    expect(p.stored()).toEqual(['big.las 1']);
    p.app.snapshots.at(-1)!.resolve(session(1));
    await drain();
    expect(p.stored()).toEqual(['big.las 1', 'site.las 1']);
  });

  it('that no place is left for is reported, and the work of the open scan is stored', async () => {
    const p = await previewing(MAX_ENTRIES - 1);
    await p.write(1);
    p.at.work = onBig('a');
    await p.write(2);
    // Four hold earlier work and one the work of the open scan.
    expect(p.app.messages).toEqual([`${NOT_SAVED}all 5 places are in use. Save the session to keep the work, or run Clear recovery data.`]);
    await p.write(3);
    expect(p.stored()).toEqual(['site.las 3']);
    await p.hide(4);
    expect(p.stored()).toEqual(['site.las 4']);
    expect(p.app.messages).toHaveLength(1);
  });

  it('that is too large to store is reported, and the smaller copy before it stays', async () => {
    const p = await previewing();
    p.at.work = onBig('a');
    await p.write(1);
    p.at.work = onBig('x'.repeat(MAX_ENTRY_BYTES));
    await p.write(2);
    expect(p.app.messages).toEqual([`${NOT_SAVED}it is too large for the storage of this browser. Save the session to keep the work.`]);
    expect(p.stored()).toEqual(['big.las 1', 'site.las 2']);
  });

  it('beside it, refused work of a closed file is reported: Save session needs that file open while the preview is up', async () => {
    for (const [up, why] of [[true, 'Open other.las, then save the session to keep the work.'], [false, 'Save the session to keep the work.']] as const) {
      const p = await previewing();
      p.at.work = up ? null : undefined;
      p.at.refuse = Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
      p.at.hold(onBig('a').replace('big.las', 'other.las'));
      await drain();
      await p.write(null);
      expect(p.app.messages).toEqual([`${NOT_SAVED}the storage of this browser is full. ${why}`]);
    }
  });

  it('is reported with blocked storage, also when no other scan is open', async () => {
    let work: string | null = null;
    const app = await start(null, { heldWork: { watch: () => {}, preview: () => work, matchesOpen: async () => false, restore: async () => ({ placed: 0, rest: null }) } });
    const hide = async (): Promise<void> => { await app.editAndHide(); app.snapshots.at(-1)!.resolve(null); await drain(); };
    await hide();
    expect(app.messages).toEqual([]);
    work = onBig('a');
    await hide();
    expect(app.messages).toEqual([`${NOT_SAVED}this browser does not let the page store data. Save the session to keep the work.`]);
  });

  it('loses its copy when it is deleted, also as the page is hidden', async () => {
    for (const how of ['write', 'hide'] as const) {
      const p = await previewing();
      p.at.work = onBig('a');
      await p.write(null);
      expect(p.stored(), how).toEqual(['big.las 1']);
      p.at.work = null;
      await p[how](null);
      expect(p.stored(), how).toEqual([]);
    }
  });

  it('keeps its copy until the entry of the finished scan is stored', async () => {
    for (const reported of [true, false]) {
      const p = await previewing();
      p.at.work = onBig('m0');
      await p.write(null);
      p.at.work = undefined;
      if (reported) p.app.handle.onSourceLoaded();
      p.at.refuse = Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
      await p.write(1);
      expect(p.stored()).toEqual(['big.las 1']);
      p.at.refuse = null;
      const failing = vi.spyOn(console, 'warn').mockImplementation(() => {});
      p.app.edit();
      vi.advanceTimersByTime(DEBOUNCE_MS);
      await drain();
      p.app.snapshots.at(-1)!.reject(new Error('the module did not load'));
      await drain();
      expect(failing).toHaveBeenCalledTimes(1);
      failing.mockRestore();
      expect(p.stored()).toEqual(['big.las 1']);
      await p.write(1);
      expect(p.stored()).toEqual(['site.las 1']);
    }
  });

  it('loses its copy with nothing left on the page to store, and keeps it while an open scan gives no session', async () => {
    for (const open of [false, true]) {
      const p = await previewing();
      p.at.work = onBig('a');
      await p.write(null);
      p.at.work = undefined;
      // While an imported session waits for its own scan, no session is read of the one that is open.
      if (open) p.app.handle.onSourceLoaded();
      await p.write(null);
      expect(p.stored(), String(open)).toEqual(open ? ['big.las 1'] : []);
    }
  });

  it('gives its place to the entry of the finished scan when no other is left', async () => {
    const p = await previewing(MAX_ENTRIES - 1);
    p.at.work = onBig('m0');
    await p.write(null);
    expect(p.stored()).toEqual(['big.las 1']);
    p.at.work = undefined;
    p.app.handle.onSourceLoaded();
    await p.write(1);
    expect(p.stored()).toEqual(['site.las 1']);
    expect(p.app.messages).toEqual([]);
  });

  it('keeps its copy until the copy of held work holds it, when the build ends with no scan', async () => {
    const p = await previewing();
    p.at.work = onBig('a');
    await p.write(1);
    const [first] = [...p.s.entries.values()].filter((e) => e.heldWork);
    p.at.work = undefined;
    p.at.refuse = Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
    p.at.hold(onBig('a'));
    await drain();
    expect([...p.s.entries.values()].filter((e) => e.heldWork)).toEqual([first]);
    p.at.refuse = null;
    await p.write(2);
    expect(p.stored()).toEqual(['big.las 1', 'site.las 2']);
  });

  it('goes when every scan is closed, also while its copy is being sent', async () => {
    const p = await previewing();
    p.at.work = onBig('a');
    await p.write(null);
    expect(p.stored()).toEqual(['big.las 1']);
    p.at.work = onBig('a', 'b');
    const sending = p.s.holdPuts();
    await p.app.editAndHide();
    p.at.work = undefined;
    p.app.handle.clear();
    sending.resolve();
    await drain();
    expect(p.s.entries.size).toBe(0);
  });

  it('is kept before what is on the page is replaced, with the work of the open scan', async () => {
    const p = await previewing();
    p.at.work = onBig('a');
    const both = p.app.handle.snapshotNow();
    p.app.snapshots.at(-1)!.resolve(session(1));
    expect(await both).toBe(true);
    expect(p.stored()).toEqual(['big.las 1', 'site.las 1']);
    // Later writes leave the two alone.
    p.at.work = null;
    await p.write(0);
    expect(p.stored()).toEqual(['big.las 1', 'site.las 1']);

    const alone = await previewing();
    alone.at.work = onBig('a');
    const one = alone.app.handle.snapshotNow();
    alone.app.snapshots.at(-1)!.resolve(null);
    expect(await one).toBe(true);
    expect(alone.stored()).toEqual(['big.las 1']);
    alone.at.refuse = new Error('held-full');
    const refused = alone.app.handle.snapshotNow();
    alone.app.snapshots.at(-1)!.resolve(null);
    expect(await refused).toBe(false);
  });

  it('that no place is left for does not stop the work of the open scan from being kept at a replace', async () => {
    const p = await previewing(MAX_ENTRIES - 1);
    await p.write(1);
    p.at.work = onBig('a');
    const replaced = p.app.handle.snapshotNow();
    p.app.snapshots.at(-1)!.resolve(session(3));
    expect(await replaced).toBe(false);
    expect(p.stored()).toEqual(['site.las 3']);
    // Later writes leave it alone.
    await p.write(7);
    expect(p.stored()).toEqual(['site.las 3']);
  });
});

describe('keepLoaded', () => {
  it('loads once, and asks again after a failure', async () => {
    const load = vi.fn<() => Promise<{ n: number }>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ n: 1 });
    const get = keepLoaded(load);
    await expect(get()).rejects.toThrow('offline');
    const first = await get();
    expect(await get()).toBe(first);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('work saved before a clear stays deleted', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('a Replace snapshot that is still being read stores nothing', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    const saving = app.handle.snapshotNow();
    await clearRecoveryJournal();
    app.snapshots[0].resolve(session(2));
    const kept = await saving;
    expect([...s.entries.values()]).toEqual([]);
    expect(kept).toBe(false);
    expect(app.handle.hasPending()).toBe(false);
  });

  it('a Replace write that ends after the clear offers nothing', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    const put = s.holdPuts();
    const saving = app.handle.snapshotNow();
    app.snapshots[0].resolve(session(2));
    await drain();
    expect(s.log).toEqual(['put site.las 2']);
    const clearing = clearRecoveryJournal();
    put.resolve();
    await clearing;
    expect(await saving).toBe(false);
    expect(app.handle.hasPending()).toBe(false);
    expect(s.entries.size).toBe(0);
  });

  it('the pointerup of the click stores nothing, and the next interaction does', async () => {
    vi.useFakeTimers();
    const s = fakeStore([entryFor(session(1, OTHER))]);
    const app = await start(s.store, { serialize: async () => session(2) });
    app.handle.onSourceLoaded();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect(s.live('site.las')?.measurements).toBe(2);
    app.edit(); // the pointerup comes before the click
    await app.click('Clear all saved work');
    expect(s.entries.size).toBe(0);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect([...s.entries.values()]).toEqual([]);
    await app.editAndHide();
    expect(s.live('site.las')?.measurements).toBe(2);
  });

  it('a write that waits in the queue does not run', async () => {
    vi.useFakeTimers();
    const s = fakeStore();
    const app = await start(s.store);
    await app.editAndHide();
    await app.editAndHide();
    await clearRecoveryJournal();
    app.snapshots[0].resolve(session(2));
    await drain();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect(app.snapshots).toHaveLength(1);
  });

  it('a write under way asks for no further one', async () => {
    vi.useFakeTimers();
    const s = fakeStore();
    const app = await start(s.store);
    await app.editAndHide();
    await clearRecoveryJournal();
    app.snapshots[0].resolve(session(2));
    await drain();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect(app.snapshots).toHaveLength(1);
  });

  it.each(['notice', 'command'])('the release of the Enter key on the %s stores nothing, and the next key does', async (from) => {
    vi.useFakeTimers();
    const s = fakeStore([entryFor(session(1, OTHER))]);
    const app = await start(s.store, { serialize: async () => session(2) });
    app.handle.onSourceLoaded();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    app.key('keydown');
    if (from === 'notice') await app.click('Clear all saved work');
    else await clearRecoveryJournal();
    app.key('keydown', true); // the key is held down
    app.key('keyup');
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect([...s.entries.values()]).toEqual([]);
    app.key('keydown');
    app.key('keyup');
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect(s.live('site.las')?.measurements).toBe(2);
  });

  it.each(['keydown', 'pointerdown', 'input'] as const)('the change event of the field the command was typed in stores nothing, and one after a %s does', async (next) => {
    vi.useFakeTimers();
    const s = fakeStore();
    const app = await start(s.store, { serialize: async () => session(2) });
    app.handle.onSourceLoaded();
    app.key('keydown');
    await clearRecoveryJournal();
    app.key('change');
    app.key('keyup');
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect([...s.entries.values()]).toEqual([]);
    app.key(next);
    app.key('change');
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect(s.live('site.las')?.measurements).toBe(2);
  });

  it('leaving the page after the clear stores nothing', async () => {
    vi.useFakeTimers();
    const s = fakeStore();
    const app = await start(s.store, { serialize: async () => session(2) });
    app.edit();
    await clearRecoveryJournal();
    visibility = 'hidden';
    for (const fn of documentListeners.get('visibilitychange') ?? []) fn();
    for (const fn of windowListeners.get('pagehide') ?? []) fn();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 1);
    expect([...s.entries.values()]).toEqual([]);
  });
});

describe('A deletion that leaves something behind', () => {
  it('says so and offers to try again when the localStorage copy stays', async () => {
    const key = 'olv:recovery:journal';
    const s = fakeStore([entryFor(session(2, OTHER))]);
    storage.set(key, JSON.stringify([entryFor(session(3, OTHER))]));
    const app = await start(s.store);
    const removeItem = localStorage.removeItem;
    localStorage.removeItem = (k: string) => {
      if (k === key) throw new Error('refused');
      storage.delete(k);
    };
    await app.click('Clear all saved work');
    expect(s.entries.size).toBe(0);
    expect(app.noticeText()).toBe('Some recovery data could not be deleted.');
    localStorage.removeItem = removeItem;
    await app.click('Try again');
    expect(storage.has(key)).toBe(false);
    expect(app.noticeText()).toBe('Recovery data in this browser was deleted.');
  });

  it('rejects the Clear recovery data command', async () => {
    storage.set('olv:recovery:journal', '[]');
    await start(fakeStore().store);
    localStorage.removeItem = () => { throw new Error('refused'); };
    await expect(clearRecoveryJournal()).rejects.toThrow('recovery-clear-failed');
  });
});

describe('All saved work deleted in another tab', () => {
  it('drops the write that was waiting, and saves again after the next interaction', async () => {
    const s = fakeStore();
    let tell: () => void = () => {};
    const app = await start({ ...s.store, onCleared: (fn) => { tell = fn; } });
    await app.editAndHide();
    expect(app.snapshots).toHaveLength(1);
    tell();
    app.snapshots[0]!.resolve(session(2, OTHER));
    await drain();
    expect(s.log).toEqual([]);
    await app.editAndHide();
    app.snapshots[1]!.resolve(session(2, OTHER));
    await drain();
    expect(s.log).toEqual([`put ${OTHER.fileName} 2`]);
  });

  it('closes the offer and keeps recovery on when a put finds the deletion', async () => {
    const s = fakeStore([entryFor(session(2, OTHER))]);
    let tell: () => void = () => {};
    const app = await start({
      ...s.store,
      put: async () => { tell(); throw Object.assign(new Error('cleared-elsewhere'), { name: 'ClearedElsewhere' }); },
      onCleared: (fn) => { tell = fn; },
    });
    expect(app.noticeText()).toContain('Unsaved work found');
    await app.editAndHide();
    app.snapshots[0]!.resolve(session(1, OTHER));
    await drain();
    expect(app.noticeText()).toBe('');
    expect(app.messages).toEqual([]);
    expect(recoveryStatus()).toBe('on:indexeddb');
  });
});

describe('Restore previous work after another tab deleted all saved work', () => {
  it('restores nothing and says why', async () => {
    const s = fakeStore([entryFor(session(2))]);
    let tell: () => void = () => {};
    let gone = false;
    const app = await start({ ...s.store, onCleared: (fn) => { tell = fn; }, checkCleared: async () => { if (gone) tell(); } });
    app.handle.onSourceLoaded();
    app.snapshots[0]!.resolve(session(0));
    await drain();
    gone = true;
    await app.click('Restore previous work');
    expect(app.restores).toHaveLength(0);
    expect(app.noticeText()).toBe('This work was not restored: it was deleted in another tab.');
    // Later work is stored as before.
    await app.editAndHide();
    app.snapshots.at(-1)!.resolve(session(1));
    await drain();
    expect(s.live('site.las')?.measurements).toBe(1);
  });

  it('restores it when nothing was deleted', async () => {
    const app = await start({ ...fakeStore([entryFor(session(2))]).store, onCleared: () => {}, checkCleared: async () => {} });
    app.handle.onSourceLoaded();
    app.snapshots[0]!.resolve(session(0));
    await drain();
    await app.click('Restore previous work');
    expect(app.restores).toHaveLength(1);
  });
});

describe('a database that does not open', () => {
  it.each([['VersionError', true], ['InvalidStateError', false]])('%s: the deletion counts as failed: %s', async (name, fails) => {
    await start(null);
    fake.refused = Object.assign(new Error('refused'), { name });
    const done = clearRecoveryJournal();
    await (fails ? expect(done).rejects.toThrow('recovery-clear-failed') : expect(done).resolves.toBeUndefined());
  });
});

it('Turn off recovery says that a setting the browser refused holds for this page', async () => {
  const s = fakeStore([entryFor(session(2, OTHER))]);
  const app = await start(s.store);
  const setItem = localStorage.setItem;
  localStorage.setItem = () => { throw new Error('quota'); };
  await app.click('Turn off recovery');
  expect(s.entries.size).toBe(0);
  expect(recoveryStatus()).toBe('off:user');
  expect(app.noticeText()).toBe('Recovery is off on this page. This browser could not store the setting, so recovery starts again with the next page load.');
  localStorage.setItem = setItem;
  setRecoveryEnabled(true);
});
