/**
 * What the recovery journal holds when the page ends in the middle of a
 * restore, and when a session with a later state of a waiting item is imported
 * visit after visit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { MAX_ENTRIES } from '../src/app/recovery/recoveryJournal';
import { browser, measure, openForm, openLayer, RESTORE, survey, visit, type Browser, type Visit } from './support/recoveryVisits';
import { add, OTHER, sessionFile, settled, useSessionScenes, type StaticLayer, type V3 } from './support/sessionScenes';

useSessionScenes();
beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 2 }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const YES = { hashes: true, answer: () => 'confirm' as const };
const THIRD: StaticLayer = { id: 's3', name: 'third.las', origin: [401200, 5198500, 30] };
const FOURTH: StaticLayer = { id: 's4', name: 'fourth.las', origin: [402300, 5199500, 20] };
const later = (): void => { vi.setSystemTime(Date.now() + 61_000); };
const onOther = (k: number): V3 => add(OTHER.origin, [10 + k, 20, 4]);
const onThird = (k: number): V3 => add(THIRD.origin, [10 + k, 20, 4]);

/** The items a journal holds, whatever entry they are in. */
const itemsIn = (v: Visit): string[] => [...new Set(v.stored().flatMap((x) => x.slice(x.indexOf(': ') + 2).split(' ')))].sort();

/** One visit with work on other.las, ended with the work stored. */
async function earlier(b: Browser, id: string, k: number): Promise<void> {
  const p = await visit(b, { ...YES, statics: [OTHER] });
  measure(p.a, id, onOther(k));
  await p.edit();
  p.crash();
  later();
}

interface Scene { readonly what: string; readonly items: readonly string[]; readonly make: (b: Browser) => Promise<Visit> }
const SCENES: readonly Scene[] = [
  { what: 'saved work over work on the page', items: ['m1', 'm2'], make: async (b) => {
    await earlier(b, 'm1', 1);
    const v = await visit(b, { ...YES, statics: [OTHER] });
    measure(v.a, 'm2', onOther(2));
    await v.edit();
    return v;
  } },
  { what: 'work saved on a sample over work on the full scan', items: ['m1', 'm2'], make: async (b) => {
    const bytes = survey(true);
    const p = await visit(b, YES);
    await openForm(p, 'a sample', bytes);
    measure(p.a, 'm1', [400030, 5200040, 59]);
    await p.edit();
    p.crash();
    later();
    const v = await visit(b, YES);
    await openForm(v, 'a full scan', bytes);
    measure(v.a, 'm2', [400035, 5200045, 59]);
    await v.edit();
    return v;
  } },
  { what: 'an older saved copy after a newer one', items: ['m1', 'm2', 'm3', 'new'], make: async (b) => {
    for (const k of [1, 2, 3]) await earlier(b, `m${k}`, k);
    const v = await visit(b, { ...YES, statics: [OTHER] });
    measure(v.a, 'new', onOther(9));
    await v.edit();
    await v.click(RESTORE);
    await v.edit();
    return v;
  } },
  { what: 'session work kept for two scans, one of them open', items: ['k', 'm', 'n'], make: async (b) => {
    const w = await visit(browser(), { ...YES, statics: [OTHER, THIRD, FOURTH] });
    measure(w.a, 'm', onOther(1), {}, OTHER.id);
    measure(w.a, 'k', onThird(1), {}, THIRD.id);
    const file = sessionFile(w.a.save(true));
    w.crash();
    const p = await visit(b, { ...YES, statics: [FOURTH] });
    await p.a.deps.importSession(file);
    await settled();
    await p.edit();
    p.crash();
    later();
    const v = await visit(b, { ...YES, statics: [OTHER] });
    measure(v.a, 'n', onOther(5));
    await v.edit();
    return v;
  } },
  { what: 'session work kept for one scan, with nothing else on the page', items: ['m'], make: async (b) => {
    const w = await visit(browser(), { ...YES, statics: [OTHER, FOURTH] });
    measure(w.a, 'm', onOther(1), {}, OTHER.id);
    const file = sessionFile(w.a.save(true));
    w.crash();
    const p = await visit(b, { ...YES, statics: [FOURTH] });
    await p.a.deps.importSession(file);
    await settled();
    await p.edit();
    p.crash();
    later();
    return visit(b, { ...YES, statics: [OTHER] });
  } },
];

describe('the page ends while saved work is put back', () => {
  /** Press the restore, with the page ended after `most` more storage operations. */
  async function restore(s: Scene, most: number): Promise<{ ops: number; v: Visit }> {
    const b = browser();
    const v = await s.make(b);
    expect(v.offered(), v.notice()).toBe(true);
    let ops = 0;
    const counted = (): boolean => ++ops <= most;
    const [set, remove] = [b.disk.set.bind(b.disk), b.disk.delete.bind(b.disk)];
    b.disk.set = (k, x) => (counted() ? set(k, x) : b.disk);
    b.disk.delete = (k) => counted() && remove(k);
    await v.click(RESTORE);
    await v.edit();
    return { ops, v };
  }

  it.each(SCENES)('$what: the journal holds every item after each storage operation', async (s) => {
    const whole = await restore(s, Infinity);
    expect(itemsIn(whole.v)).toEqual(s.items);
    expect(whole.ops).toBeGreaterThan(0);
    for (let n = 0; n < whole.ops; n++) expect(itemsIn((await restore(s, n)).v), `${n} of ${whole.ops} operations`).toEqual(s.items);
  }, 60_000);

  it.each(SCENES)('$what: the journal holds every item with no interaction after the restore', async (s) => {
    const v = await s.make(browser());
    await v.click(RESTORE);
    await settled();
    expect(itemsIn(v)).toEqual(s.items);
  });

  it('keeps one copy of each item once the page is stored', async () => {
    const { v } = await restore(SCENES[3]!, Infinity);
    expect(v.stored()).toEqual(['other.las: n m k', 'third.las (held): k']);
  });
});

describe('a later state of an item that waits for its scan, imported in each visit', () => {
  /** A session file with a distance `m` on other.las, in the state `name`. */
  async function fileWith(name: string): Promise<File> {
    const w = await visit(browser(), { ...YES, statics: [OTHER, THIRD] });
    measure(w.a, 'm', onOther(0), { name }, OTHER.id);
    const file = sessionFile(w.a.save(true));
    w.crash();
    return file;
  }
  const states = (v: Visit): string[] => v.entries().map((e) => {
    const doc = JSON.parse(e.json) as { measurements?: { id: string; name: string }[] };
    return (doc.measurements ?? []).map((m) => (m.id === 'm' ? m.name : m.id)).sort().join(' ') + (e.heldWork ? ' held' : '');
  });

  it('is stored in every visit, and takes the place of the oldest copy once all places are taken', async () => {
    const b = browser();
    for (let i = 1; i <= MAX_ENTRIES + 2; i++) {
      const file = await fileWith(`state ${i}`);
      const v = await visit(b, { ...YES, statics: [THIRD] });
      await v.a.deps.importSession(file);
      await settled();
      await v.edit();
      expect(v.told, `visit ${i}`).toEqual([]);
      const first = Math.max(1, i - MAX_ENTRIES + 1);
      expect(states(v), `visit ${i}`).toEqual(Array.from({ length: i - first + 1 }, (_, k) => `state ${i - k} held`));
      v.crash();
      later();
    }
    const v = await visit(b, { ...YES, statics: [OTHER, THIRD] });
    await v.click(RESTORE);
    expect(v.a.work.measure.getMeasurements().map((m) => m.name)).toEqual([`state ${MAX_ENTRIES + 2}`]);
  });

  it('is stored after every import of one visit too, each replaced state while there is room', async () => {
    const files: File[] = [];
    for (let i = 1; i <= MAX_ENTRIES + 2; i++) files.push(await fileWith(`state ${i}`));
    const v = await visit(browser(), { ...YES, statics: [THIRD] });
    for (const [k, file] of files.entries()) {
      await v.a.deps.importSession(file);
      await settled();
      await v.edit();
      later();
      expect(v.told, `import ${k + 1}`).toEqual([]);
      expect(states(v)[0], `import ${k + 1}`).toBe(`state ${k + 1} held`);
      expect(states(v).length, `import ${k + 1}`).toBeLessThanOrEqual(MAX_ENTRIES);
    }
  });

  it('leaves room for the work on the open scan', async () => {
    const b = browser();
    for (let i = 1; i < MAX_ENTRIES; i++) {
      const file = await fileWith(`state ${i}`);
      const v = await visit(b, { ...YES, statics: [THIRD] });
      await v.a.deps.importSession(file);
      await settled();
      measure(v.a, `k${i}`, onThird(i));
      await v.edit();
      expect(v.told, `visit ${i}`).toEqual([]);
      // The session of the page has its own work and the waiting item.
      expect(states(v), `visit ${i}`).toContain(`k${i} state ${i}`);
      expect(states(v), `visit ${i}`).toContain(`state ${i} held`);
      v.crash();
      later();
    }
  });

  it('keeps a copy with an item that the imported file lacks', async () => {
    const b = browser();
    const w = await visit(browser(), { ...YES, statics: [OTHER, THIRD] });
    measure(w.a, 'm', onOther(0), { name: 'state 0' }, OTHER.id);
    measure(w.a, 'other', onOther(3), {}, OTHER.id);
    const both = sessionFile(w.a.save(true));
    w.crash();
    const first = await visit(b, { ...YES, statics: [THIRD] });
    await first.a.deps.importSession(both);
    await settled();
    await first.edit();
    first.crash();
    later();
    for (let i = 1; i <= MAX_ENTRIES + 1; i++) {
      const file = await fileWith(`state ${i}`);
      const v = await visit(b, { ...YES, statics: [THIRD] });
      await v.a.deps.importSession(file);
      await settled();
      await v.edit();
      expect(v.told, `visit ${i}`).toEqual([]);
      expect(states(v), `visit ${i}`).toContain('other state 0 held');
      expect(states(v)[0], `visit ${i}`).toBe(`state ${i} held`);
      v.crash();
      later();
    }
    const v = await visit(b, { ...YES, statics: [THIRD] });
    await openLayer(v, OTHER);
    expect((await v.restoreAll()).at(-1)!.ids).toEqual(expect.arrayContaining(['m', 'other']));
  });
});
