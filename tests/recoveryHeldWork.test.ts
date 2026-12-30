/**
 * recoveryHeldWork.test.ts: session work held for a scan that is not open is
 * kept in the recovery journal across a page reload, offered through the
 * recovery notice, and never placed without the restore click.
 *
 * The store and the session side (match and restore) are fakes; the session
 * side itself is tested in `sessionLayerReconcile.test.ts`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import type { RecoveryEntry, RecoveryStore } from '../src/app/recovery/recoveryJournal';

const fake = vi.hoisted(() => ({ store: null as unknown }));

vi.mock('../src/app/recovery/recoveryJournal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/app/recovery/recoveryJournal')>();
  return { ...actual, openRecoveryStore: async () => fake.store };
});

import { startRecovery, type HeldWorkRecovery, type RecoveryHandle } from '../src/app/recovery/recoveryController';
import { buildEntry, buildHeldWorkEntry, createLocalStore, DEBOUNCE_MS, evict, heldWorkItemIds, LOCAL_STORAGE_MAX_BYTES, MAX_ENTRY_BYTES, entryMatchesSource, fingerprintKey } from '../src/app/recovery/recoveryJournal';
import { recoveryStatus, setRecoveryEnabled } from '../src/app/recovery/recoveryStatus';
import { clearPendingSessionRestore, heldSessionWork, holdSessionWork, watchHeldSessionWork } from '../src/app/pendingSessionRestore';
import { factsOfFingerprintKey, fingerprintKey as layerKey, legacyFingerprintKey } from '../src/model/layerFingerprintKey';

async function drain(): Promise<void> {
  for (let i = 0; i < 80; i++) await Promise.resolve();
}

/** A held-work document: `ids` measurements waiting for `names`. */
const heldDoc = (ids: string[], names = ['b.las']): string => JSON.stringify({
  app: 'OpenLiDARViewer', kind: 'measurement-session', version: 8, upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [],
  measurements: ids.map((id) => ({ id })), annotations: [],
  projectFrame: { projectOrigin: [0, 0, 0], layers: names.map((n, i) => ({ layerId: `l${i}`, sourceName: n })) },
});

const SITE = { fileName: 'site.las', sourcePoints: 1000, width: 10, depth: 10, height: 2, epsg: 32614 };
const liveSession = (n: number): string => JSON.stringify({ scanSummary: SITE, measurements: Array.from({ length: n }, (_, i) => ({ id: `s${i}` })) });

function fakeStore(initial: RecoveryEntry[] = []) {
  const entries = new Map(initial.map((e) => [e.key, e]));
  const store: RecoveryStore = {
    backend: 'indexeddb',
    async put(e, keep, _leaving, spare) {
      // The caps of the real stores: kept keys are never evicted.
      const kept = evict(e, [...entries.values()].sort((a, b) => b.savedAt - a.savedAt), keep, Infinity, spare);
      entries.clear();
      for (const k of kept) entries.set(k.key, k);
    },
    async remove(key) { entries.delete(key); },
    async clear() { entries.clear(); },
    async list() { return [...entries.values()].sort((a, b) => b.savedAt - a.savedAt); },
  };
  return { store, entries, held: (): RecoveryEntry[] => [...entries.values()].filter((e) => e.heldWork) };
}

class FakeElement {
  className = '';
  title = '';
  type = '';
  textContent = '';
  readonly style: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  readonly clicks: Array<() => void> = [];
  removed = false;
  readonly classList = { add: (): void => {}, remove: (): void => {} };
  get firstElementChild(): FakeElement | null { return this.children[0] ?? null; }
  focus(): void {}
  setAttribute(): void {}
  append(...els: FakeElement[]): void { this.children.push(...els); }
  addEventListener(_type: string, fn: () => void): void { this.clicks.push(fn); }
  remove(): void { this.removed = true; }
}

let storage: Map<string, string>;

beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('window', { addEventListener: () => {} });
  vi.stubGlobal('document', { addEventListener: () => {}, visibilityState: 'visible', createElement: () => new FakeElement() });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v); },
    removeItem: (k: string) => { storage.delete(k); },
  });
});

afterEach(() => {
  vi.useRealTimers();
  watchHeldSessionWork(null);
  clearPendingSessionRestore();
  vi.unstubAllGlobals();
});

/** Start the controller over `store`. The session side answers from `side`. */
async function start(store: RecoveryStore, opts: { serialize?: () => string | null } = {}) {
  fake.store = store;
  const host = new FakeElement();
  const side = {
    report: null as ((json: string | null) => void) | null,
    matches: false as Awaited<ReturnType<HeldWorkRecovery['matchesOpen']>>,
    restored: [] as string[],
    outcome: { placed: 1, rest: null as string | null },
  };
  const handle: RecoveryHandle = startRecovery({
    lifetime: { signal: new AbortController().signal, register: () => () => {} } as never,
    serialize: async () => opts.serialize?.() ?? null,
    restore: async () => true,
    isLoading: () => false,
    host: host as unknown as HTMLElement,
    heldWork: {
      watch: (fn) => { side.report = fn; },
      matchesOpen: async () => side.matches,
      restore: async (json) => { side.restored.push(json); return side.outcome; },
    },
  });
  await drain();
  const notice = (): FakeElement | null => host.children.filter((el) => !el.removed).at(-1) ?? null;
  return {
    handle, side,
    text: (): string => notice()?.children[0]?.textContent ?? '',
    buttons: (): string[] => notice()?.children[1]?.children.map((b) => b.textContent) ?? [],
    async click(label: string): Promise<void> {
      const button = notice()?.children[1]?.children.find((b) => b.textContent === label);
      if (!button) throw new Error(`no "${label}" button on the notice`);
      for (const fn of button.clicks) fn();
      await drain();
    },
    async hold(json: string | null): Promise<void> { side.report!(json); await drain(); },
  };
}

/** Fake the journal's timers. The returned function lets the pending write run. */
function heldWrites(): () => Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  return async () => { vi.advanceTimersByTime(DEBOUNCE_MS); await drain(); };
}

const bootEntry = (ids: string[], savedAt = Date.now() - 60_000): RecoveryEntry => {
  const built = buildHeldWorkEntry(heldDoc(ids), savedAt);
  if (!('entry' in built)) throw new Error('fixture has no work');
  return built.entry;
};

describe('held session work is copied to the recovery journal', () => {
  it('is stored when work is held, replaced in place when it changes, and removed when none is left', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.hold(heldDoc(['m1', 'm2']));
    expect(s.held()).toHaveLength(1);
    expect(s.held()[0]).toMatchObject({ measurements: 2, annotations: 0, fileName: 'b.las', heldWork: true });
    const key = s.held()[0]!.key;

    await app.hold(heldDoc(['m2']));
    expect(s.held().map((e) => [e.key, e.measurements])).toEqual([[key, 1]]);

    await app.hold(null);
    expect(s.entries.size).toBe(0);
  });

  it('stores nothing while recovery is turned off', async () => {
    setRecoveryEnabled(false);
    const s = fakeStore();
    const app = await start(s.store);
    await app.hold(heldDoc(['m1']));
    expect(s.entries.size).toBe(0);
    expect(recoveryStatus()).toBe('off:user');
    setRecoveryEnabled(true);
  });

  it('skips a copy over the size cap and says so in the status', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.hold(heldDoc(['m1']));
    expect(s.held()).toHaveLength(1);
    await app.hold(heldDoc(['x'.repeat(MAX_ENTRY_BYTES + 1)]));
    // An out-of-date copy is not left behind either.
    expect(s.entries.size).toBe(0);
    expect(recoveryStatus()).toBe('on:indexeddb:skipped-too-large');
  });

  it('says in the status that no place is left for it, until it is stored', async () => {
    const write = heldWrites();
    const far = [0, 1, 2, 3].map((k) => {
      const built = buildEntry(JSON.stringify({ scanSummary: { ...SITE, fileName: `far-${k}.las` }, measurements: [{ id: `far-${k}` }] }), Date.now() - 60_000);
      if (!('entry' in built)) throw new Error('fixture has no work');
      return built.entry;
    });
    let items = 1;
    const s = fakeStore(far);
    const app = await start(s.store, { serialize: () => liveSession(items) });
    app.handle.onSourceLoaded();
    await write();
    expect([s.entries.size, recoveryStatus()]).toEqual([5, 'on:indexeddb']);
    await app.hold(heldDoc(['m1']));
    expect([s.held(), recoveryStatus()]).toEqual([[], 'on:indexeddb:skipped-full']);
    items = 0;
    await write();
    expect([s.held().length, s.entries.size, recoveryStatus()]).toEqual([1, 5, 'on:indexeddb']);
  });

  /** Held work of `a.las`, with a view of `b.las` whose name is `size` characters long. */
  const withView = (size: number): string => JSON.stringify({
    ...JSON.parse(heldDoc([])), measurements: [{ id: 'm1', owner: { layerId: 'l0', frame: 'source-local' } }],
    views: [{ name: 'v'.repeat(size), layerId: 'l1', camera: { position: [1, 2, 3], target: [4, 5, 6] } }],
    projectFrame: { projectOrigin: [0, 0, 0], layers: [{ layerId: 'l0', sourceName: 'a.las' }, { layerId: 'l1', sourceName: 'b.las' }] },
  });

  it.each([['indexeddb', MAX_ENTRY_BYTES], ['localstorage', LOCAL_STORAGE_MAX_BYTES]] as const)('leaves the held views out of a copy over the size cap of %s, and keeps the measurements', async (backend, cap) => {
    const s = fakeStore();
    const app = await start({ ...s.store, backend });
    await app.hold(withView(10));
    expect(s.held().map((e) => [e.measurements, e.views, e.fileName])).toEqual([[1, 1, 'a.las and b.las']]);
    await app.hold(withView(cap + 1));
    expect(s.held().map((e) => [e.measurements, e.views, e.fileName])).toEqual([[1, 0, 'a.las']]);
    expect(heldWorkItemIds(s.held()[0]!.json)).toEqual(['m1']);
    expect(recoveryStatus()).toBe(`on:${backend}`);
    // The next visit says that the copy lacks the view, also after part of it is placed.
    const write = heldWrites();
    const next = await start({ ...s.store, backend }, { serialize: () => liveSession(1) });
    expect(next.text()).toContain('without 1 saved view too large to keep');
    next.side.matches = true;
    next.side.outcome = { placed: 1, rest: heldDoc(['m2']) };
    next.handle.onSourceLoaded();
    await drain();
    await next.click('Restore previous work');
    await write();
    expect(s.held().map((e) => [heldWorkItemIds(e.json), e.viewsLeftOut])).toEqual([[['m2'], 1]]);
  });

  it('leaves out the scan that only the clip box of a view left out names', async () => {
    const s = fakeStore();
    const app = await start({ ...s.store, backend: 'indexeddb' });
    const doc = JSON.parse(withView(MAX_ENTRY_BYTES + 1));
    doc.views[0].clipLayerId = 'l2';
    doc.projectFrame.layers.push({ layerId: 'l2', sourceName: 'c.las' });
    await app.hold(JSON.stringify(doc));
    expect(s.held().map((e) => [e.views, e.fileName])).toEqual([[0, 'a.las']]);
  });

  it('is kept beside the live entry of the open scan, and a live write never evicts it', async () => {
    const s = fakeStore();
    const app = await start(s.store, { serialize: () => liveSession(1) });
    await app.hold(heldDoc(['m1']));
    app.handle.onSourceLoaded();
    await drain();
    expect(await app.handle.snapshotNow()).toBe(true);
    expect(s.held()).toHaveLength(1);
    expect(s.entries.size).toBe(2);
  });

  it('the page reports its held work to one watcher, now and on every change', () => {
    const seen: Array<number | null> = [];
    const work = (n: number) => ({ upAxis: 'z' as const, projectOrigin: [0, 0, 0] as const, layers: [], measurements: Array.from({ length: n }, (_, i) => ({ id: `m${i}` })) as never, annotations: [] });
    holdSessionWork(work(2));
    watchHeldSessionWork((w) => seen.push(w ? w.measurements.length : null));
    holdSessionWork(work(1));
    holdSessionWork(work(0));
    holdSessionWork(work(3));
    clearPendingSessionRestore();
    expect(seen).toEqual([2, 1, null, 3, null]);
    expect(heldSessionWork()).toBeNull();
  });
});

describe('held session work found after a page reload', () => {
  it('is announced with the scan it waits for and can be discarded from the notice', async () => {
    const s = fakeStore([bootEntry(['m1', 'm2'])]);
    const app = await start(s.store);
    expect(app.text()).toMatch(/^Session work is waiting for its scan: 2 measurements on b\.las, saved .*\. Open b\.las to restore it\.$/);
    expect(app.buttons()).toEqual(['Discard this work', 'Clear all saved work', 'Turn off recovery']);
    expect(app.side.restored).toEqual([]);

    await app.click('Discard this work');
    expect(s.entries.size).toBe(0);
    expect(app.text()).toBe('');
  });

  it('is offered when a scan it names opens; the restore click places it, and the copy goes once the page is stored', async () => {
    const write = heldWrites();
    const entry = bootEntry(['m1']);
    const s = fakeStore([entry]);
    const app = await start(s.store, { serialize: () => liveSession(1) });
    app.side.matches = true;
    app.handle.onSourceLoaded();
    await drain();
    expect(app.text()).toMatch(/^This scan matches session work kept for it: 1 measurement on b\.las/);
    expect(app.buttons()).toEqual(['Restore previous work', 'Discard this work', 'Clear all saved work']);
    // Opening the scan placed nothing.
    expect(app.side.restored).toEqual([]);

    await app.click('Restore previous work');
    expect(app.side.restored).toEqual([entry.json]);
    expect(s.held()).toEqual([entry]);
    expect(app.text()).toBe('');
    await write();
    expect([s.entries.size, s.held(), app.text()]).toEqual([1, [], '']);
  });

  it('removes the copy after a restore that ends when no write is waiting', async () => {
    const write = heldWrites();
    const s = fakeStore([bootEntry(['m1'])]);
    const app = await start(s.store, { serialize: () => liveSession(1) });
    app.side.matches = true;
    app.handle.onSourceLoaded();
    await drain();
    await write();
    expect(s.held()).toHaveLength(1);
    await app.click('Restore previous work');
    await write();
    expect(s.held()).toEqual([]);
  });

  it('says the open scan is another one and keeps the copy', async () => {
    const s = fakeStore([bootEntry(['m1'])]);
    const app = await start(s.store);
    app.handle.onSourceLoaded();
    await drain();
    expect(app.text()).toMatch(/^Session work was not placed: 1 measurement on b\.las, saved .*\. It needs b\.las open\.$/);
    expect(app.buttons()).toEqual(['Keep for later', 'Discard this work', 'Clear all saved work']);
    await app.click('Keep for later');
    expect(s.held()).toHaveLength(1);
  });

  it('a restore that placed nothing keeps the copy and offers it again', async () => {
    const s = fakeStore([bootEntry(['m1'])]);
    const app = await start(s.store);
    app.side.matches = true;
    app.side.outcome = { placed: 0, rest: null };
    app.handle.onSourceLoaded();
    await drain();
    await app.click('Restore previous work');
    expect(s.held()).toHaveLength(1);
    expect(app.buttons()).toContain('Restore previous work');
  });

  /** A restore that places m1 of a copy with m1 and m2, before the page is stored. */
  async function placedInPart() {
    const write = heldWrites();
    const entry = bootEntry(['m1', 'm2']);
    const s = fakeStore([entry]);
    const app = await start(s.store, { serialize: () => liveSession(1) });
    app.side.matches = true;
    app.side.outcome = { placed: 1, rest: heldDoc(['m2'], ['c.las']) };
    app.handle.onSourceLoaded();
    await drain();
    await app.click('Restore previous work');
    expect(s.held()).toEqual([entry]);
    return { write, entry, s, app };
  }

  it('keeps what still waits for another scan in the same copy once the page is stored', async () => {
    const { write, entry, s } = await placedInPart();
    await write();
    expect(s.held().map((e) => [e.key, e.measurements, e.fileName, e.savedAt])).toEqual([[entry.key, 1, 'c.las', entry.savedAt]]);
  });

  it('keeps the copy whole until the page is stored when this page holds the rest, and removes it then', async () => {
    const { write, entry, s, app } = await placedInPart();
    await app.hold(heldDoc(['m2'], ['c.las']));
    expect(s.held().map((e) => heldWorkItemIds(e.json))).toEqual(expect.arrayContaining([['m1', 'm2'], ['m2']]));
    await write();
    expect(s.held().map((e) => [e.key === entry.key, heldWorkItemIds(e.json)])).toEqual([[false, ['m2']]]);
  });

  it('removes the copy once the page is stored when the rest was placed as well', async () => {
    const { write, s, app } = await placedInPart();
    app.side.outcome = { placed: 1, rest: null };
    await app.click('Restore previous work');
    expect(s.held().map((e) => heldWorkItemIds(e.json))).toEqual([['m1', 'm2']]);
    await write();
    expect([s.entries.size, s.held()]).toEqual([1, []]);
  });

  it('leaves the rest in the copy when every scan closes before the page is stored', async () => {
    const { entry, s, app } = await placedInPart();
    app.handle.clear();
    await drain();
    expect(s.held().map((e) => [e.key, heldWorkItemIds(e.json)])).toEqual([[entry.key, ['m2']]]);
  });

  it('stores nothing of the copy again after all saved work is cleared', async () => {
    const { write, s, app } = await placedInPart();
    await app.click('Clear all saved work');
    await write();
    expect(s.held()).toEqual([]);
  });

  it('a copy this page now holds in full is one copy, not two', async () => {
    const s = fakeStore([bootEntry(['m1', 'm2'])]);
    const app = await start(s.store);
    // The session was imported again in this page and holds the same items.
    await app.hold(heldDoc(['m1', 'm2', 'm3']));
    expect(s.held().map((e) => e.measurements)).toEqual([3]);
    expect(app.text()).toBe('');
  });

  it('a copy with a saved view this page does not hold is kept', async () => {
    const view = { name: 'V', layerId: 'l0', camera: { position: [1, 2, 3], target: [0, 0, 0] } };
    const withView = (views: unknown[]): string => JSON.stringify({ ...JSON.parse(heldDoc(['m1'])), views });
    const built = buildHeldWorkEntry(withView([view]), Date.now() - 60_000);
    if (!('entry' in built)) throw new Error('fixture has no work');
    const s = fakeStore([built.entry]);
    const app = await start(s.store);
    await app.hold(heldDoc(['m1']));
    expect(s.held()).toHaveLength(2);
    // The view held to within a micrometre is the same view.
    await app.hold(withView([{ ...view, camera: { position: [1.0000001, 2, 3], target: [0, 0, 0] } }]));
    expect(s.held()).toHaveLength(1);
    expect(s.held()[0]!.views).toBe(1);
  });

  it('a copy that holds saved views alone is stored and announced with their count', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.hold(JSON.stringify({ ...JSON.parse(heldDoc([])), views: [{ name: 'V', layerId: 'l0', camera: { position: [1, 2, 3], target: [0, 0, 0] } }] }));
    expect(s.held().map((e) => [e.measurements, e.annotations, e.views, e.fileName])).toEqual([[0, 0, 1, 'b.las']]);
    const next = await start(s.store);
    expect(next.text()).toMatch(/^Session work is waiting for its scan: 1 saved view on b\.las, /);
  });

  /** A copy of held work, and a session of the open scan, with `items` as measurements. */
  type Item = { id: string; name: string };
  const heldOf = (items: Item[], savedAt = Date.now() - 60_000): RecoveryEntry => {
    const built = buildHeldWorkEntry(JSON.stringify({ ...JSON.parse(heldDoc([])), measurements: items }), savedAt);
    if (!('entry' in built)) throw new Error('fixture has no work');
    return built.entry;
  };
  const sessionOf = (items: Item[]): string => JSON.stringify({ scanSummary: SITE, origin: [0, 0, 0], measurements: items });
  const WALL = { id: 'm1', name: 'wall' };
  const RENAMED = { id: 'm1', name: 'west wall' };

  it('a copy this page holds in another state is kept', async () => {
    const s = fakeStore([heldOf([WALL])]);
    const app = await start(s.store);
    await app.hold(heldOf([RENAMED]).json);
    expect(s.held()).toHaveLength(2);
    await app.hold(heldOf([WALL]).json);
    expect(s.held()).toHaveLength(1);
  });

  it.each([
    ['as the copy has it', WALL, 0], ['in another state', RENAMED, 1], ['but left out of its session', { id: 'm2', name: 'm2' }, 1],
  ] as const)('work that is all on the page %s is not offered or said to wait, and goes only when the session holds it', async (_what, item, left) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const s = fakeStore([heldOf([WALL])]);
      const app = await start(s.store, { serialize: () => sessionOf([item]) });
      app.side.matches = 'on-page';
      app.handle.onSourceLoaded();
      await drain();
      expect([app.text(), s.held().length]).toEqual(['', 1]);
      vi.advanceTimersByTime(DEBOUNCE_MS);
      await drain();
      expect([s.entries.size - s.held().length, s.held().length, app.text()]).toEqual([1, left, '']);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([['all of the work on the page', 'on-page'], ['only work for a scan that is not open', false]] as const)('a restore that finds %s closes the offer', async (_what, matches) => {
    const s = fakeStore([heldOf([WALL])]);
    const app = await start(s.store);
    app.side.matches = true;
    app.side.outcome = { placed: 0, rest: null };
    app.handle.onSourceLoaded();
    await drain();
    app.side.matches = matches;
    await app.click('Restore previous work');
    expect([app.text(), app.side.restored.length, s.held().length]).toEqual(['', 1, 1]);
  });

  it('an offer closes once an import leaves nothing to place, and the message on work for another scan stays', async () => {
    const s = fakeStore([heldOf([WALL])]);
    const app = await start(s.store, { serialize: () => sessionOf([RENAMED]) });
    const imported = async (): Promise<void> => { app.handle.onWorkRestored(); await drain(); };
    app.side.matches = true;
    app.handle.onSourceLoaded();
    await drain();
    await imported();
    expect(app.text()).toContain('This scan matches session work kept for it');
    app.side.matches = false;
    await imported();
    expect([app.text(), s.held().length]).toEqual(['', 1]);
    app.handle.onSourceLoaded();
    await drain();
    await imported();
    expect(app.text()).toContain('Session work was not placed: 1 measurement on b.las');
  });

  it('a copy with an item the page holds in another state is kept whole after a partial restore', async () => {
    const copy = heldOf([WALL, { id: 'k', name: 'k' }]);
    const s = fakeStore([copy]);
    let page = [RENAMED];
    const app = await start(s.store, { serialize: () => sessionOf(page) });
    app.side.matches = true;
    app.handle.onSourceLoaded();
    await drain();
    page = [RENAMED, { id: 'k', name: 'k' }];
    app.side.matches = 'on-page';
    await app.click('Restore previous work');
    expect([s.held(), app.text()]).toEqual([[copy], '']);
  });

  it.each([
    ['newer than the saved work of the scan and holds another state of it', RENAMED, 30_000, 'This scan matches session work kept for it'],
    ['newer and holds the same state', WALL, 30_000, 'This file matches your unsaved work'],
    ['older and holds another state', RENAMED, 90_000, 'This file matches your unsaved work'],
  ] as const)('a copy that is %s is offered in that order', async (_what, item, age, first) => {
    const live = buildEntry(sessionOf([WALL]), Date.now() - 60_000);
    if (!('entry' in live)) throw new Error('fixture has no work');
    const app = await start(fakeStore([live.entry, heldOf([item], Date.now() - age)]).store, { serialize: () => sessionOf([]) });
    app.side.matches = true;
    app.handle.onSourceLoaded();
    await drain();
    expect(app.text()).toContain(first);
  });

  it('a copy older than the age limit is deleted on boot and never offered', async () => {
    const s = fakeStore([bootEntry(['m1'], Date.now() - 8 * 24 * 60 * 60 * 1000)]);
    const app = await start(s.store);
    expect(s.entries.size).toBe(0);
    expect(app.text()).toBe('');
  });
});

describe('held-work journal entries', () => {
  it('are never matched to a source by fingerprint', () => {
    const e = bootEntry(['m1']);
    expect(fingerprintKey(e.summary)).toBeNull();
    expect(entryMatchesSource(e, SITE as never, () => ({ verdict: 'strong', reasons: [] }))).toBe(false);
    // A live entry still is.
    const live = buildEntry(liveSession(1), 1);
    expect('entry' in live && entryMatchesSource(live.entry, SITE as never, () => ({ verdict: 'strong', reasons: [] }))).toBe(true);
  });

  it('refuse an empty, unreadable or oversized document', () => {
    expect(buildHeldWorkEntry(heldDoc([]), 1)).toEqual({ skip: 'no-work' });
    expect(buildHeldWorkEntry('{', 1)).toEqual({ skip: 'unreadable' });
    expect(buildHeldWorkEntry(heldDoc(['m1']), 1, 'k', 10)).toEqual({ skip: 'too-large' });
    expect(heldWorkItemIds('{')).toEqual([]);
    expect(heldWorkItemIds(heldDoc(['a', 'b']))).toEqual(['a', 'b']);
  });

  it('name every scan the work names', () => {
    const built = buildHeldWorkEntry(heldDoc(['m1'], ['b.las', 'c.las', 'b.las']), 5);
    expect('entry' in built && built.entry.fileName).toBe('b.las and c.las');
    expect('entry' in built && built.entry.key).toBe('held-work#5');
  });
});

describe('reading the facts back out of a layer fingerprint key', () => {
  const f = { fileName: 'a.las', sourcePoints: 30351, width: 40, depth: 30.5, height: 0, epsg: 32613, crs: 'UTM 13N' };
  it('returns what the key was built from, with or without position and digest', () => {
    expect(factsOfFingerprintKey(legacyFingerprintKey(f))).toEqual(f);
    expect(factsOfFingerprintKey(layerKey({ ...f, origin: [500_000, 4_000_000, 99], sha256: 'ab'.repeat(32) }))).toEqual(f);
  });
  it('leaves an empty fact absent and refuses any other string', () => {
    expect(factsOfFingerprintKey(legacyFingerprintKey({ fileName: 'a.las' }))).toEqual({ fileName: 'a.las' });
    expect(factsOfFingerprintKey('a.las')).toBeNull();
    expect(factsOfFingerprintKey('')).toBeNull();
  });
});

describe('a new copy of held work replaces the stored one', () => {
  const full = async (): Promise<never> => { throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' }); };

  it('keeps the previous visit’s copy on disk and pending when storing the larger copy fails', async () => {
    const old = bootEntry(['m1']);
    const s = fakeStore([old]);
    const app = await start({ ...s.store, put: full });
    await app.hold(heldDoc(['m1', 'm2']));
    expect(s.held()).toEqual([old]);
    expect(app.handle.hasPending()).toBe(true);
    expect(recoveryStatus()).toBe('on:indexeddb:skipped-quota');
  });

  it('says at Replace that the work is not kept when the store has only an earlier, smaller copy', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.hold(heldDoc(['m1']));
    const block = vi.spyOn(s.store, 'put').mockImplementation(full);
    await app.hold(heldDoc(['m1', 'm2']));
    expect(await app.handle.snapshotNow(true)).toBe(false);
    expect(s.held().map((e) => e.measurements)).toEqual([1]);
    block.mockRestore();
    await app.hold(heldDoc(['m1', 'm2']));
    expect(await app.handle.snapshotNow(true)).toBe(true);
    expect(s.held().map((e) => e.measurements)).toEqual([2]);
  });

  it('says at Replace that the work is not kept when an edit of the same items was refused', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.hold(heldDoc(['m1']));
    vi.spyOn(s.store, 'put').mockImplementation(full);
    await app.hold(JSON.stringify({ ...JSON.parse(heldDoc(['m1'])), measurements: [{ id: 'm1', name: 'changed' }] }));
    expect(await app.handle.snapshotNow(true)).toBe(false);
  });

  it('leaves the held work of another tab stored when both save in the same millisecond', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    const peer = await start(s.store);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      await app.hold(heldDoc(['m1']));
      await peer.hold(heldDoc(['m2']));
      expect(s.held().flatMap((e) => heldWorkItemIds(e.json)).sort()).toEqual(['m1', 'm2']);
    } finally { now.mockRestore(); }
  });

  it('takes the place of a copy whose work it has when all places are taken', async () => {
    // Reading the clock on each iteration can give two fixtures the same key.
    const base = Date.now() - 60_000;
    const s = fakeStore(Array.from({ length: 5 }, (_, i) => bootEntry(['m' + i], base - i)));
    const app = await start(s.store);
    await app.hold(heldDoc(['m0', 'extra']));
    expect(s.held().map((e) => e.measurements)).toEqual([2, 1, 1, 1, 1]);
  });

  it('leaves the earlier copy stored when the new one is over the size cap', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    const first = heldDoc(['m1']);
    await app.hold(first);
    const update = JSON.parse(heldDoc(['m1', 'm2']));
    update.measurements[1].note = 'x'.repeat(MAX_ENTRY_BYTES + 1);
    await app.hold(JSON.stringify(update));
    expect(s.held().map((e) => e.json)).toEqual([first]);
    expect(recoveryStatus()).toBe('on:indexeddb:skipped-too-large');
    expect(await app.handle.snapshotNow(true)).toBe(false);
  });

  it.each(['another scan’s work is held next', 'nothing is held next'])('sets the earlier copy aside at Replace after a refused write, so it stays stored when %s', async (next) => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.hold(heldDoc(['m1']));
    const block = vi.spyOn(s.store, 'put').mockImplementation(full);
    await app.hold(heldDoc(['m1', 'm2']));
    expect(await app.handle.snapshotNow(true)).toBe(false);
    block.mockRestore();
    await app.hold(next.startsWith('another') ? heldDoc(['n1']) : null);
    expect(s.held().flatMap((e) => heldWorkItemIds(e.json)).sort()).toEqual(next.startsWith('another') ? ['m1', 'n1'] : ['m1']);
    expect(app.handle.hasPending()).toBe(true);
  });

  it('stores a refused copy at Replace when there is room again', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    await app.hold(heldDoc(['m1']));
    vi.spyOn(s.store, 'put').mockImplementationOnce(full);
    await app.hold(heldDoc(['m1', 'm2']));
    expect(s.held().map((e) => e.measurements)).toEqual([1]);
    expect(await app.handle.snapshotNow(true)).toBe(true);
    expect(s.held().map((e) => e.measurements)).toEqual([2]);
  });

  it('stores the work on the open scan at Replace when the held work is over the size cap', async () => {
    const s = fakeStore();
    const app = await start(s.store, { serialize: () => liveSession(2) });
    app.handle.onSourceLoaded();
    await app.hold(heldDoc(['x'.repeat(MAX_ENTRY_BYTES + 1)]));
    expect(await app.handle.snapshotNow(true)).toBe(false);
    expect([...s.entries.values()].map((e) => [e.heldWork ?? false, e.measurements])).toEqual([[false, 2]]);
  });

  it('says at Replace that the work is not kept in full when its views were left out', async () => {
    const s = fakeStore();
    const app = await start(s.store);
    const doc = JSON.parse(heldDoc(['m1'])) as Record<string, unknown>;
    await app.hold(JSON.stringify({ ...doc, views: [{ name: 'v'.repeat(MAX_ENTRY_BYTES + 1), camera: { position: [1, 2, 3], target: [4, 5, 6] } }] }));
    expect(s.held().map((e) => [e.measurements, e.viewsLeftOut])).toEqual([[1, 1]]);
    expect(await app.handle.snapshotNow(true)).toBe(false);
    expect(s.held()).toHaveLength(1);
  });
});

describe('Replace snapshots and partial restores across visits', () => {
  it('keeps both open sessions when two tabs replace work on the same scan at the same clock tick', async () => {
    const store = createLocalStore(localStorage);
    const a = await start(store, { serialize: () => liveSession(1) });
    const b = await start(store, { serialize: () => liveSession(2) });
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      expect(await a.handle.snapshotNow()).toBe(true);
      expect(await b.handle.snapshotNow()).toBe(true);
      expect((await store.list()).map((e) => e.measurements).sort()).toEqual([1, 2]);
    } finally { now.mockRestore(); }
  });

  it('keeps the separate held copy but reports incomplete recovery when serialization fails', async () => {
    const store = createLocalStore(localStorage);
    const app = await start(store, { serialize: () => { throw new Error('serialize failed'); } });
    await app.hold(heldDoc(['m1']));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await app.handle.snapshotNow(true)).toBe(false);
      await app.hold(null);
      expect((await store.list()).map((e) => e.json)).toEqual([heldDoc(['m1'])]);
    } finally { warn.mockRestore(); }
  });

  it('leaves a newer copy alone when the last part of an earlier restore is written', async () => {
    const write = heldWrites();
    const store = createLocalStore(localStorage);
    const first = bootEntry(['m1', 'm2']);
    await store.put(first);
    const app = await start(store, { serialize: () => liveSession(1) });
    app.side.matches = true;
    app.side.outcome = { placed: 1, rest: heldDoc(['m2'], ['c.las']) };
    app.handle.onSourceLoaded();
    await drain();
    await app.click('Restore previous work');
    const newer = { ...bootEntry(['m1', 'm2', 'm3'], Date.now()), key: first.key };
    await store.put(newer);
    await write();
    expect((await store.list()).find((e) => e.key === first.key)?.json).toBe(newer.json);
  });

  it('removes the first copy once every part is restored, also when storing the rest was refused', async () => {
    const write = heldWrites();
    const local = createLocalStore(localStorage);
    let refuse = false;
    const store: RecoveryStore = { ...local, put: (...a) => (refuse && a[4] ? Promise.reject(new Error('quota')) : local.put(...a)) };
    const first = bootEntry(['m1', 'm2']);
    await store.put(first);
    const app = await start(store, { serialize: () => liveSession(1) });
    app.side.matches = true;
    app.side.outcome = { placed: 1, rest: heldDoc(['m2'], ['c.las']) };
    app.handle.onSourceLoaded();
    await drain();
    await app.click('Restore previous work');
    refuse = true;
    await write();
    expect((await store.list()).find((e) => e.key === first.key)?.json).toBe(first.json);
    app.side.outcome = { placed: 1, rest: null };
    app.handle.onSourceLoaded();
    await drain();
    await app.click('Restore previous work');
    await write();
    expect((await store.list()).find((e) => e.key === first.key)).toBeUndefined();
  });

  it('keeps one copy when the stored one lacks its views and the work changed since', async () => {
    const local = createLocalStore(localStorage);
    let refuse = false;
    const store: RecoveryStore = { ...local, put: (...a) => (refuse ? Promise.reject(Object.assign(new Error('quota'), { name: 'QuotaExceededError' })) : local.put(...a)) };
    const withViews = (ids: string[]): string => JSON.stringify({ ...JSON.parse(heldDoc(ids)), views: [{ name: 'x'.repeat(LOCAL_STORAGE_MAX_BYTES) }] });
    const app = await start(store);
    await app.hold(withViews(['m1']));
    expect((await store.list()).map((e) => [e.measurements, e.viewsLeftOut])).toEqual([[1, 1]]);
    refuse = true;
    await app.hold(withViews(['m1', 'm2']));
    refuse = false;
    expect(await app.handle.snapshotNow(true)).toBe(false);
    expect((await store.list()).map((e) => [e.measurements, e.viewsLeftOut])).toEqual([[2, 1]]);
  });

  it('rechecks the held document when a different tab has stored only a remainder under its key', async () => {
    const store = createLocalStore(localStorage);
    const app = await start(store);
    await app.hold(heldDoc(['m1', 'm2']));
    const [original] = await store.list();
    await store.put({ ...bootEntry(['m2'], original!.savedAt), key: original!.key });
    expect(await app.handle.snapshotNow(true)).toBe(true);
    const rows = await store.list();
    expect(rows.find((e) => e.key === original!.key)?.json).toBe(heldDoc(['m2']));
    expect(rows.find((e) => e.key !== original!.key)?.json).toBe(heldDoc(['m1', 'm2']));
  });
});
