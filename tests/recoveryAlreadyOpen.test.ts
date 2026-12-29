/**
 * recoveryAlreadyOpen.test.ts: saved work the page already holds is not offered.
 *
 * A review package or a session file can bring back the same work the recovery
 * journal kept. The offer closes once the page holds everything in the copy.
 * A copy with anything the page lacks stays on offer and stays stored.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecoveryEntry, RecoveryStore } from '../src/app/recovery/recoveryJournal';

const fake = vi.hoisted(() => ({ store: null as unknown }));
vi.mock('../src/app/recovery/recoveryJournal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/app/recovery/recoveryJournal')>()),
  openRecoveryStore: async () => fake.store,
}));

import { startRecovery } from '../src/app/recovery/recoveryController';
import { buildEntry, pageHolds } from '../src/app/recovery/recoveryJournal';
import { parseSession, serializeSession, type InspectionSession } from '../src/io/session';

type Doc = Omit<InspectionSession, 'app' | 'kind' | 'version'>;
const SITE = { fileName: 'site.las', sourcePoints: 1000, width: 10, depth: 10, height: 2, epsg: 32614 };
const distance = (id: string, x = 1) => ({ id, kind: 'distance', name: id, points: [[0, 0, 0], [x, 0, 0]] }) as unknown as Doc['measurements'][number];
const note = (id: string, title = 'Pit edge') => ({ id, title, type: 'note', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 } }) as unknown as Doc['annotations'][number];
const camera = (x: number) => ({ position: [x, 0, 0], target: [0, 0, 0], mode: 'orbit' }) as unknown as NonNullable<Doc['camera']>;
const view = (name: string, x = 1) => ({ name, camera: camera(x) }) as unknown as Doc['views'][number];
const doc = (over: Partial<Doc> = {}): string =>
  serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [distance('m1')], annotations: [], scanSummary: SITE, ...over });
const holds = (page: string, saved: string): boolean => pageHolds(page, saved, parseSession);

describe('pageHolds: whether the page has everything in a saved copy', () => {
  it('holds the same work, whatever else the page has and wherever its camera is', () => {
    const saved = doc({ annotations: [note('a1')], camera: camera(1) });
    expect(holds(doc({ measurements: [distance('m1'), distance('m2')], annotations: [note('a1')], views: [view('V')], camera: camera(9) }), saved)).toBe(true);
  });

  it('does not compare the owner, whose layer id is minted per page', () => {
    const owned = { ...distance('m1'), owner: { frame: 'source-local', layerId: 'layer_1', inferred: true } } as unknown as Doc['measurements'][number];
    expect(holds(doc({ measurements: [owned] }), doc())).toBe(true);
  });

  it.each([
    ['a measurement the page lacks', { measurements: [distance('m1'), distance('m2')] }],
    ['a measurement with other points', { measurements: [distance('m1', 2)] }],
    ['an annotation the page lacks', { annotations: [note('a2')] }],
    ['an annotation with another title', { annotations: [note('a1', 'Pit floor')] }],
    ['a saved view the page lacks', { views: [view('W')] }],
    ['a saved view with another camera', { views: [view('V', 2)] }],
    ['another origin', { origin: [5, 0, 0] as [number, number, number] }],
    ['job details the page lacks', { job: { project: 'North pit' } }],
    ['hidden classes the page shows', { classFilter: [7] }],
  ] as ReadonlyArray<readonly [string, Partial<Doc>]>)('does not hold %s', (_what, over) => {
    const page = doc({ annotations: [note('a1')], views: [view('V')] });
    expect(holds(page, page)).toBe(true);
    expect(holds(page, doc(over))).toBe(false);
  });

  it('does not compare the record of the source, which a restore adds to an item', () => {
    const record = { basis: 'unconfirmed', fileName: 'site.las' };
    const [m, a] = [{ ...distance('m1'), sourceRecord: record }, { ...note('a1'), sourceRecord: record }] as unknown as [Doc['measurements'][number], Doc['annotations'][number]];
    expect(holds(doc({ measurements: [m], annotations: [a] }), doc({ annotations: [note('a1')] }))).toBe(true);
    expect(holds(doc({ annotations: [note('a1')] }), doc({ measurements: [m], annotations: [a] }))).toBe(true);
  });

  const trust = (grade: string) => ({ grade, caption: grade, reasons: [], presentable: true });
  const profile = (over: object) => ({ ...distance('m1'), kind: 'profile', profileCorridorWidth: 0.5, ...over }) as unknown as Doc['measurements'][number];
  const volume = (over: object) => ({ ...distance('m1'), kind: 'volume', points: [[0, 0, 0], [1, 0, 0], [1, 1, 0]], ...over }) as unknown as Doc['measurements'][number];
  const chart = (...heights: number[]) => heights.map((height, distance) => ({ distance, height }));
  it.each<[string, Doc['measurements'][number], Doc['measurements'][number]]>([
    ['the grade', distance('m1'), { ...distance('m1'), trust: trust('green') } as never],
    ['the chart of a profile', profile({ profileChart: chart(1, 2) }), profile({ profileChart: chart(1, 3, 4), profileChartResidentOnly: true, profileMethod: 'v2', profileCoverageNote: 'Truncated' })],
    ['a chart withheld on another up axis', profile({ derivedUpAxis: 'z', derivedWithheld: 'Profile chart withheld' }), profile({ derivedUpAxis: 'z', profileChart: chart(1, 2) })],
    ['cut and fill withheld on another up axis', volume({ derivedUpAxis: 'z', derivedWithheld: 'Cut and fill withheld' }), volume({ derivedUpAxis: 'z', volumeResidentOnly: true, volume: { fill: 4, cut: 1, net: 3, referenceZ: 2, footprintArea: 0.5, pointsInPolygon: 90, densityNative: 180, confidence: 'high' } })],
  ])('does not compare %s, which the app works out from the points again', (_what, one, other) => {
    expect(holds(doc({ measurements: [one] }), doc({ measurements: [other] }))).toBe(true);
    expect(holds(doc({ measurements: [other] }), doc({ measurements: [one] }))).toBe(true);
  });

  it('compares the corridor a user set for a profile', () => {
    expect(holds(doc({ measurements: [profile({})] }), doc({ measurements: [profile({ profileCorridorWidth: 2 })] }))).toBe(false);
  });

  it('does not compare the survey position of a note, which a restore adds to one without it', () => {
    const placed = { ...note('a1'), worldPosition: { x: 1, y: 2, z: 3 } } as unknown as Doc['annotations'][number];
    expect(holds(doc({ annotations: [placed] }), doc({ annotations: [note('a1')] }))).toBe(true);
  });

  it('does not compare the up frame of the active layer, which a streamed scan does not state', () => {
    expect(holds(doc(), doc({ upFrame: { axis: 'z', basis: 'specification' } }))).toBe(true);
  });

  it('holds an open line, which the app writes as closed: false and reads back without the flag', () => {
    const open = doc({ measurements: [{ ...distance('m1'), closed: false }] });
    expect(open).toMatch(/"closed": ?false/);
    expect(holds(open, open)).toBe(true);
    expect(holds(doc(), open)).toBe(true);
  });

  it('does not hold a copy that cannot be read', () => {
    expect(holds(doc(), '{"measurements":[]}')).toBe(false);
  });

  const edited = (change: (d: Record<string, unknown[]> & Record<string, unknown>) => void): string => {
    const d = JSON.parse(doc({ annotations: [note('a1')], views: [view('V')] }));
    change(d);
    return JSON.stringify(d);
  };
  it.each([
    ['a note without a position', edited((d) => { d.annotations!.push({ id: 'a2', title: 'Loose rock', type: 'note', createdAt: 1, updatedAt: 1 }); })],
    ['a measurement of an unknown kind', edited((d) => { d.measurements!.push({ id: 'm2', kind: 'spline', name: 'Crest', points: [[0, 0, 0], [1, 1, 1]] }); })],
    ['a view that cannot be read', edited((d) => { d.views!.push({ name: 'Broken' }); })],
    ['a malformed clip box', edited((d) => { (d as Record<string, unknown>).clip = { min: 'x' }; })],
    ['a field this version does not know', edited((d) => { (d as Record<string, unknown>).sketches = [{ id: 's1' }]; })],
    ['an unknown field inside a measurement', edited((d) => { (d.measurements![0] as Record<string, unknown>).surveyor = 'crew 2'; })],
  ])('does not hold a copy with %s', (_what, saved) => {
    const page = doc({ annotations: [note('a1')], views: [view('V')] });
    expect(holds(page, edited(() => {}))).toBe(true);
    expect(holds(page, saved)).toBe(false);
  });
});

/** While `wait` is set, a live entry is stored only after it settles. */
const slowPut: { wait: Promise<void> | null } = { wait: null };
function memoryStore(initial: RecoveryEntry[]) {
  const entries = new Map(initial.map((e) => [e.key, e]));
  const store: RecoveryStore = {
    backend: 'indexeddb',
    put: async (e) => { if (slowPut.wait && !e.key.includes('#')) await slowPut.wait; entries.set(e.key, e); },
    remove: async (k) => { entries.delete(k); },
    clear: async () => { entries.clear(); },
    list: async () => [...entries.values()].sort((a, b) => b.savedAt - a.savedAt),
  };
  return { store, entries };
}
const entry = (json: string, savedAt = Date.now() - 60_000): RecoveryEntry => {
  const built = buildEntry(json, savedAt);
  if (!('entry' in built)) throw new Error('fixture has no work');
  return built.entry;
};
const drain = async (): Promise<void> => { for (let i = 0; i < 60; i++) await Promise.resolve(); };

/** The smallest element the notice builder needs. */
class FakeElement {
  className = '';
  textContent = '';
  readonly style = {};
  readonly classList = { add: (): void => {}, remove: (): void => {} };
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  setAttribute(): void {}
  addEventListener(): void {}
  append(...els: FakeElement[]): void { for (const e of els) { e.parent = this; this.children.push(e); } }
  remove(): void { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
}

describe('the restore offer when the page already holds the saved work', () => {
  let listeners: Map<string, Array<() => void>>;
  let hidden: boolean;
  beforeEach(() => {
    listeners = new Map();
    hidden = false;
    const on = (t: string, f: () => void): void => { listeners.set(t, [...(listeners.get(t) ?? []), f]); };
    vi.stubGlobal('window', { addEventListener: on });
    vi.stubGlobal('document', { addEventListener: on, get visibilityState() { return hidden ? 'hidden' : 'visible'; }, createElement: () => new FakeElement() });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  async function start(saved: RecoveryEntry[]) {
    const s = memoryStore(saved);
    fake.store = s.store;
    const host = new FakeElement();
    const page = { json: doc({ measurements: [] }) };
    const handle = startRecovery({
      lifetime: { signal: new AbortController().signal, register: () => () => {} } as never,
      serialize: async () => page.json, restore: async () => true, isLoading: () => false, host: host as unknown as HTMLElement,
    });
    await drain();
    const text = (): string => host.children.map((c) => c.children[0]?.textContent ?? '').join(' ');
    /** An interaction, then the tab goes to the background: the write runs. */
    const editAndHide = async (): Promise<void> => {
      for (const f of listeners.get('pointerup') ?? []) f();
      hidden = true;
      for (const f of listeners.get('visibilitychange') ?? []) f();
      hidden = false;
      await drain();
    };
    return { ...s, handle, page, text, editAndHide };
  }

  it('closes the offer once restored work covers it, and keeps the copy stored', async () => {
    const app = await start([entry(doc())]);
    app.handle.onSourceLoaded();
    await drain();
    expect(app.text()).toContain('This file matches your unsaved work');

    app.page.json = doc({ views: [view('Finding')] });
    app.handle.onWorkRestored();
    await drain();
    expect(app.text()).toBe('');
    expect(app.entries.size).toBe(1);
  });

  it('makes no offer when the page already holds the work', async () => {
    const app = await start([entry(doc())]);
    app.page.json = doc();
    app.handle.onSourceLoaded();
    await drain();
    expect(app.text()).toBe('');
    expect(app.entries.size).toBe(1);
  });

  it('keeps the offer and the copy when the copy holds work the page lacks', async () => {
    const app = await start([entry(doc({ measurements: [distance('m1'), distance('m2')] }))]);
    app.handle.onSourceLoaded();
    await drain();
    app.page.json = doc();
    app.handle.onWorkRestored();
    await app.editAndHide();
    expect(app.text()).toContain('This file matches your unsaved work: 2 measurements');
    expect([...app.entries.values()].map((e) => e.measurements).sort()).toEqual([1, 2]);
  });

  it('offers work restored while the file was being matched only when the page lacks it', async () => {
    const app = await start([entry(doc())]);
    app.handle.onSourceLoaded();
    app.page.json = doc();
    app.handle.onWorkRestored();
    await drain();
    expect(app.text()).toBe('');
  });

  it('drops a covered copy only after the live entry stores the same work', async () => {
    const app = await start([entry(doc())]);
    app.page.json = doc({ views: [view('Finding')] });
    app.handle.onSourceLoaded();
    await drain();
    await app.editAndHide();
    expect([...app.entries.values()].map((e) => [e.measurements, e.views])).toEqual([[1, 1]]);
  });

  it('keeps the work a Replace set aside, and offers it once the page lacks it', async () => {
    const app = await start([]);
    app.page.json = doc();
    app.handle.onSourceLoaded();
    expect(await app.handle.snapshotNow()).toBe(true);
    await app.editAndHide();
    expect(app.text()).toBe('');
    expect([...app.entries.keys()].some((k) => k.includes('#'))).toBe(true);

    app.page.json = doc({ measurements: [distance('m9')] });
    app.handle.onWorkRestored();
    await drain();
    expect(app.text()).toContain('This file matches your unsaved work: 1 measurement');
  });

  it('keeps the offer when a write that read the page before an import finishes after it', async () => {
    const app = await start([]);
    app.page.json = doc();
    app.handle.onSourceLoaded();
    expect(await app.handle.snapshotNow()).toBe(true);
    let store = (): void => {};
    slowPut.wait = new Promise((done) => { store = done; });
    await app.editAndHide();
    app.page.json = doc({ measurements: [distance('m9')] });
    app.handle.onWorkRestored();
    await drain();
    expect(app.text()).toContain('This file matches your unsaved work: 1 measurement');
    slowPut.wait = null;
    store();
    await drain();
    expect(app.text()).toContain('This file matches your unsaved work: 1 measurement');
  });
});
