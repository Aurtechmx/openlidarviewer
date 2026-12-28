/**
 * recoveryPlaces.test.ts: the recovery journal has five places. Which copy of
 * the work of a page takes which place when earlier work holds the others, and
 * what the user is told when none is left, with the journal in either store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { holdSessionWork } from '../src/app/pendingSessionRestore';
import { buildEntry, MAX_ENTRY_BYTES, type RecoveryEntry } from '../src/app/recovery/recoveryJournal';
import { browser, contents, journal, leave, measure, openForm, RESTORE, survey, visit, type Browser, type Store, type Visit } from './support/recoveryVisits';
import { add, OTHER, quota, settled, useSessionScenes, type StaticLayer, type V3 } from './support/sessionScenes';

useSessionScenes();
beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 2 }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const YES = { hashes: true, answer: () => 'confirm' as const };
const THIRD: StaticLayer = { id: 's3', name: 'third.las', origin: [401200, 5198500, 30] };
const on = (s: StaticLayer, k = 1): V3 => add(s.origin, [10 + k, 20, 4]);
/** A place on survey.las, the large file that is streamed. */
const ON_SURVEY: V3 = [400030, 5200040, 59];
const later = (): void => { vi.setSystemTime(Date.now() + 61_000); };
const NOT_SAVED = 'Work on this page is not being saved for recovery: ';

/** Put the work of `n` earlier visits to other scans in the journal. It waits to be restored. */
function waiting(b: Browser, n: number): void {
  leave(b, Array.from({ length: n }, (_, k): RecoveryEntry => {
    const scanSummary = { fileName: `far-${k}.las`, sourcePoints: 10, width: 10 + k, depth: 10, height: 1 };
    const built = buildEntry(JSON.stringify({ scanSummary, measurements: [{ id: `far-${k}` }], annotations: [], views: [] }), Date.now() - (k + 1) * 60_000);
    if ('skip' in built) throw new Error(built.skip);
    return built.entry;
  }));
}
/** The entries that are not earlier work, newest first. */
const ours = (list: readonly RecoveryEntry[]): string[] => list.map(contents).filter((x) => !x.startsWith('far-'));
/** The items in entries, whatever entry they are in. */
const items = (list: readonly string[]): string[] => [...new Set(list.flatMap((x) => x.slice(x.indexOf(': ') + 2).split(' ')))].sort();
/** From here on, what the journal holds of this page after each change to it, and in `sizes` how many entries it has. */
function follow(b: Browser, sizes: number[] = []): string[][] {
  const seen: string[][] = [];
  b.onChange = (list) => { seen.push(ours(list)); sizes.push(list.length); };
  return seen;
}
const rename = (v: Visit, id: string, name: string): void => {
  v.a.work.measure.loadMeasurements(v.a.work.measure.getMeasurements().map((m) => (m.id === id ? { ...m, name } : m)));
};
/** The names of the item `id` in the journal. */
const namesOf = (b: Browser, id: string): string[] => journal(b).flatMap((e) => (JSON.parse(e.json) as { measurements: { id: string; name?: string }[] }).measurements).filter((m) => m.id === id).map((m) => m.name ?? '');
/** Hold measurements for a file that is not open, as an import leaves them: each an id, or an id and a name. */
const holdForAway = (...held: (string | readonly [id: string, name: string])[]): void => holdSessionWork({
  upAxis: 'z', projectOrigin: [500000, 5000000, 0], annotations: [],
  layers: [{ layerId: 'away', sourceFingerprint: 'away', sourceName: 'away.las', sourceOrigin: [500000, 5000000, 0], sourceToProject: [0, 0, 0], upAxis: 'z' }],
  measurements: held.map((x) => (typeof x === 'string' ? [x, x] as const : x)).map(([id, name]) =>
    ({ id, kind: 'distance', name, closed: false, points: [[1, 2, 3], [4, 6, 3]], owner: { layerId: 'away', frame: 'source-local' } })),
});

const WAYS = ['after a pause', 'as the page is hidden'] as const;
const written = async (v: Visit, how: (typeof WAYS)[number]): Promise<void> => { await (how === 'after a pause' ? v.edit() : v.editAndHide()); await settled(); };

describe.each(['localStorage', 'IndexedDB'] as const)('the last loaded layer beside a streamed scan is removed, with the journal in %s', (store: Store) => {
  /** `m` measured on other.las, with a large LAS streamed beside it, and stored. Earlier work takes `n` places. */
  async function besideStream(n: number, more: (v: Visit) => void = () => {}, statics = [OTHER]) {
    const b = browser(store);
    waiting(b, n);
    const v = await visit(b, { ...YES, statics });
    measure(v.a, 'm', on(OTHER), {}, OTHER.id);
    more(v);
    await openForm(v, 'a full scan', survey(true));
    return { b, v };
  }

  it.each(WAYS)('its work takes the place of the entry of the page when no other is left, written %s', async (how) => {
    const { b, v } = await besideStream(4);
    await v.edit();
    expect(ours(journal(b))).toEqual(['survey.las: m']);
    const seen = follow(b);
    v.a.removeStatic(OTHER.id);
    await written(v, how);
    expect(ours(journal(b))).toEqual(['other.las (held): m']);
    expect(seen.filter((at) => !items(at).includes('m'))).toEqual([]);
    expect([journal(b).length, v.told]).toEqual([5, []]);
    v.crash();
    later();
    const next = await visit(b, { ...YES, statics: [OTHER] });
    await next.click(RESTORE);
    expect(next.ids()).toEqual(['m']);
  });

  it('so does the work of two loaded layers', async () => {
    const { b, v } = await besideStream(4, (p) => measure(p.a, 'k', on(THIRD), {}, THIRD.id), [OTHER, THIRD]);
    await v.edit();
    expect(ours(journal(b))).toEqual(['survey.las: m k']);
    const seen = follow(b);
    v.a.removeStatic(THIRD.id);
    v.a.removeStatic(OTHER.id);
    await written(v, 'after a pause');
    expect(items(ours(journal(b)))).toEqual(['k', 'm']);
    expect(seen.filter((at) => items(at).join() !== 'k,m')).toEqual([]);
    expect([journal(b).length, v.told]).toEqual([5, []]);
  });

  it.each(WAYS)('so does an item that was renamed just before, written %s', async (how) => {
    const { b, v } = await besideStream(4);
    await v.edit();
    rename(v, 'm', 'west wall');
    const sizes: number[] = [];
    const seen = follow(b, sizes);
    v.a.removeStatic(OTHER.id);
    await written(v, how);
    expect(ours(journal(b))).toEqual(['other.las (held): m']);
    expect(namesOf(b, 'm')).toEqual(['west wall']);
    expect(seen.filter((at) => !items(at).includes('m'))).toEqual([]);
    // One step of the store: at no moment are there six.
    expect(sizes.filter((n) => n !== 5)).toEqual([]);
    expect(v.told).toEqual([]);
  });

  it('with three other places taken both are stored, and then the entry of the page goes', async () => {
    const { b, v } = await besideStream(3);
    await v.edit();
    const seen = follow(b);
    v.a.removeStatic(OTHER.id);
    await written(v, 'after a pause');
    expect(seen).toEqual([['other.las (held): m', 'survey.las: m'], ['other.las (held): m']]);
    expect(v.told).toEqual([]);
  });

  it.each(WAYS)('the user is told when the streamed scan has work too, written %s', async (how) => {
    const { b, v } = await besideStream(4);
    measure(v.a, 's', ON_SURVEY);
    await v.edit();
    expect(ours(journal(b))).toEqual(['survey.las: m s']);
    const seen = follow(b);
    v.a.removeStatic(OTHER.id);
    await written(v, how);
    // Save session leaves this work out until its file is open.
    expect(v.told).toEqual([`${NOT_SAVED}all 5 places are in use. Open other.las, then save the session to keep the work, or run Clear recovery data.`]);
    expect(ours(journal(b))).toEqual(['survey.las: s']);
    expect(seen).toEqual([['survey.las: s']]);
    // The place is free once that work is deleted.
    v.a.work.measure.loadMeasurements([]);
    await written(v, how);
    expect(ours(journal(b))).toEqual(['other.las (held): m']);
    expect(v.told).toHaveLength(1);
  });

  it.each([
    ['as the entry of the page has it', null, []],
    ['in another state', 'west wall', [`${NOT_SAVED}the storage of this browser is full. Open other.las, then save the session to keep the work.`]],
  ])('the entry of the page stays while the storage refuses the copy of that work, %s', async (_state, name, told) => {
    const { b, v } = await besideStream(4);
    await v.edit();
    if (name) rename(v, 'm', name);
    b.refuse = quota();
    v.a.removeStatic(OTHER.id);
    await written(v, 'after a pause');
    expect(ours(journal(b))).toEqual(['survey.las: m']);
    expect(v.told).toEqual(told);
    b.refuse = null;
    const seen = follow(b);
    await v.edit();
    expect(ours(journal(b))).toEqual(['other.las (held): m']);
    expect(namesOf(b, 'm')).toEqual([name ?? 'm']);
    expect(seen.filter((at) => !items(at).includes('m'))).toEqual([]);
  });

  it('closing every scan stores that work when only the entry of the page has all of it', async () => {
    const { b, v } = await besideStream(0);
    holdForAway('x');
    await v.edit();
    expect(ours(journal(b))).toEqual(['survey.las: m x', 'away.las (held): x']);
    b.refuse = quota();
    v.a.removeStatic(OTHER.id);
    await v.edit();
    expect(ours(journal(b))).toEqual(['survey.las: m x', 'away.las (held): x']);
    b.refuse = null;
    v.recovery.clear();
    await settled();
    expect(ours(journal(b))).toEqual(['away.las and other.las (held): x m']);
  });

  it('the user is told when the entry that had that work gave its place up before', async () => {
    const b = browser(store);
    waiting(b, 4);
    const v = await visit(b, { ...YES, statics: [OTHER, THIRD] });
    measure(v.a, 'm', on(OTHER), {}, OTHER.id);
    await v.edit();
    v.a.removeStatic(OTHER.id);
    measure(v.a, 'k', on(THIRD), {}, THIRD.id);
    await v.edit();
    expect(ours(journal(b))).toEqual(['third.las: k']);
    v.a.work.measure.loadMeasurements(v.a.work.measure.getMeasurements().filter((x) => x.id !== 'k'));
    await v.edit();
    await openForm(v, 'a full scan', survey(true));
    measure(v.a, 's', ON_SURVEY);
    await v.edit();
    expect([ours(journal(b)), v.told]).toEqual([['survey.las: s'], []]);
    v.a.removeStatic(THIRD.id);
    await v.edit();
    expect([v.heldIds(), ours(journal(b))]).toEqual([['m'], ['survey.las: s']]);
    expect(v.told).toEqual([`${NOT_SAVED}all 5 places are in use. Open other.las, then save the session to keep the work, or run Clear recovery data.`]);
  });

  it('work of a layer removed before it stays stored until it is held too', async () => {
    const b = browser(store);
    waiting(b, 3);
    const v = await visit(b, { ...YES, statics: [THIRD, OTHER] });
    measure(v.a, 'k', on(THIRD), {}, THIRD.id);
    measure(v.a, 'm', on(OTHER), {}, OTHER.id);
    await v.edit();
    const seen = follow(b);
    v.a.removeStatic(THIRD.id);
    await v.edit();
    expect(ours(journal(b))).toEqual(['other.las: m', 'third.las: k m']);
    await openForm(v, 'a full scan', survey(true));
    await v.edit();
    v.a.removeStatic(OTHER.id);
    await written(v, 'after a pause');
    expect(seen.filter((at) => items(at).join() !== 'k,m')).toEqual([]);
    expect(ours(journal(b))).toEqual(['third.las and other.las (held): k m']);
    expect(v.told).toEqual([]);
  });
});

describe.each(['localStorage', 'IndexedDB'] as const)('work is held for a file that is not open, with the journal in %s', (store: Store) => {
  it('an entry of the page with an item in another state stays', async () => {
    const b = browser(store);
    waiting(b, 4);
    const v = await visit(b, { ...YES, statics: [OTHER] });
    measure(v.a, 'm', on(OTHER), {}, OTHER.id);
    await v.edit();
    const seen: string[][] = [];
    b.onChange = () => { seen.push(namesOf(b, 'm')); };
    holdForAway(['m', 'an earlier name']);
    await settled();
    await v.edit();
    expect(seen.filter((names) => !names.includes('m'))).toEqual([]);
    expect(namesOf(b, 'm')).toEqual(expect.arrayContaining(['m', 'an earlier name']));
    expect(v.told).toEqual([]);
  });

  it('an entry stored while another layer was active keeps its place while it has the only copy of an item', async () => {
    const b = browser(store);
    waiting(b, 3);
    const v = await visit(b, { ...YES, statics: [THIRD, OTHER] });
    measure(v.a, 'k', on(THIRD), {}, THIRD.id);
    measure(v.a, 'm', on(OTHER), {}, OTHER.id);
    await v.edit();
    v.a.removeStatic(THIRD.id);
    await v.edit();
    expect(ours(journal(b))).toEqual(['other.las: m', 'third.las: k m']);
    const seen = follow(b);
    holdForAway('x');
    await settled();
    await v.edit();
    // The session of the open layer has the held work too.
    expect(ours(journal(b))).toEqual(['other.las: m x', 'third.las: k m']);
    expect(seen.filter((at) => !items(at).includes('k') || !items(at).includes('m'))).toEqual([]);
    expect(v.told).toEqual([]);
  });

  it('the user is told that no place is left for it, also when the same work was stored and forgotten before', async () => {
    const b = browser(store);
    waiting(b, 4);
    const v = await visit(b, YES);
    holdForAway('x');
    await v.edit();
    expect(ours(journal(b))).toEqual(['away.las (held): x']);
    holdSessionWork(null);
    await openForm(v, 'a full scan', survey(true));
    measure(v.a, 's', ON_SURVEY);
    await v.edit();
    expect(ours(journal(b))).toEqual(['survey.las: s']);
    holdForAway('x');
    await v.edit();
    expect(ours(journal(b))).toEqual(['survey.las: s']);
    expect(v.told).toEqual([`${NOT_SAVED}all 5 places are in use. Open away.las, then save the session to keep the work, or run Clear recovery data.`]);
  });
});

it('as the page is hidden, the session of the open layer is sent without a read first, also when an entry with other work has to give its place up', async () => {
  const b = browser('IndexedDB');
  waiting(b, 4);
  const v = await visit(b, { ...YES, statics: [THIRD, OTHER] });
  measure(v.a, 'k', on(THIRD), {}, THIRD.id);
  measure(v.a, 'm', on(OTHER), {}, OTHER.id);
  await v.edit();
  expect(ours(journal(b))).toEqual(['third.las: k m']);
  v.a.removeStatic(THIRD.id);
  b.asked.length = 0;
  await written(v, 'as the page is hidden');
  expect(b.asked).toEqual(['put', 'delete', 'commit']);
  expect([ours(journal(b)), journal(b).length]).toEqual([['other.las: m'], 5]);
});

describe.each(['localStorage', 'IndexedDB'] as const)('work of an earlier visit is held again, with the journal in %s', (store: Store) => {
  const WAITS = 'Session work is waiting for its scan: 1 measurement on away.las';
  /** A page that opens on `k`, held in an earlier visit for a file that is not open. Other earlier work takes `n` places. */
  async function next(n = 0) {
    const b = browser(store);
    waiting(b, n);
    const p = await visit(b, YES);
    holdForAway('k');
    await settled();
    p.crash();
    later();
    const v = await visit(b, YES);
    expect(v.notice()).toContain(WAITS);
    return { b, v };
  }

  it('its earlier copy goes once the copy of the page is stored', async () => {
    const { b, v } = await next();
    const seen = follow(b);
    holdForAway('k', 'n');
    await settled();
    expect(seen).toEqual([['away.las (held): k n', 'away.las (held): k'], ['away.las (held): k n']]);
    expect(v.notice()).toBe('');
  });

  it('the copy of the page takes the place of its earlier copy when no other is left', async () => {
    const { b, v } = await next(4);
    const seen = follow(b);
    holdForAway('k', 'n');
    await v.edit();
    expect(ours(journal(b))).toEqual(['away.las (held): k n']);
    expect(seen.filter((at) => !items(at).includes('k'))).toEqual([]);
    expect([journal(b).length, v.told]).toEqual([5, []]);
  });

  it.each([
    ['the storage is full', 'n', 'the storage of this browser is full'],
    ['it is too large', 'n'.repeat(MAX_ENTRY_BYTES), 'it is too large for the storage of this browser'],
  ])('its earlier copy stays and is offered again when the copy of the page is refused: %s', async (_what, name, why) => {
    const { b, v } = await next();
    b.refuse = quota();
    holdForAway('k');
    await v.edit();
    // The earlier copy has all of it.
    expect([v.stored(), v.told]).toEqual([['away.las (held): k'], []]);
    if (name !== 'n') b.refuse = null;
    holdForAway('k', ['n', name]);
    await v.edit();
    expect(v.stored()).toEqual(['away.las (held): k']);
    expect(v.notice()).toContain(WAITS);
    expect(v.told).toEqual([`${NOT_SAVED}${why}. Save the session to keep the work.`]);
    // With no scan open, Save session writes the work that waits for its file.
    expect(v.a.save().measurements.map((m) => m.id)).toEqual(['k', 'n']);
    v.crash();
    b.refuse = null;
    later();
    expect((await visit(b, YES)).notice()).toContain(WAITS);
  });
});

describe.each(['localStorage', 'IndexedDB'] as const)('what is said of the five places, with the journal in %s', (store: Store) => {
  const EARLIER = `${NOT_SAVED}all 5 places hold earlier work that waits to be restored. Save the session to keep the work, or run Clear recovery data.`;
  const IN_USE = `${NOT_SAVED}all 5 places are in use. Save the session to keep the work, or run Clear recovery data.`;

  it.each(WAYS)('five of earlier work, written %s', async (how) => {
    const b = browser(store);
    waiting(b, 5);
    const v = await visit(b, { ...YES, statics: [OTHER] });
    measure(v.a, 'm', on(OTHER), {}, OTHER.id);
    await written(v, how);
    expect([ours(journal(b)), journal(b).length, v.told]).toEqual([[], 5, [EARLIER]]);
  });

  it('four of earlier work and one of what is left of a copy that was restored in part', async () => {
    const b = browser(store);
    waiting(b, 4);
    const p = await visit(b, { ...YES, statics: [OTHER, THIRD] });
    measure(p.a, 'm', on(OTHER), {}, OTHER.id);
    measure(p.a, 'k', on(THIRD), {}, THIRD.id);
    await openForm(p, 'a full scan', survey(true));
    p.a.removeStatic(THIRD.id);
    p.a.removeStatic(OTHER.id);
    await p.edit();
    p.crash();
    later();
    const v = await visit(b, { ...YES, statics: [OTHER] });
    await v.click(RESTORE);
    await v.edit();
    expect([v.ids(), v.heldIds(), ours(journal(b))]).toEqual([['m'], ['k'], ['third.las (held): k']]);
    expect(v.told).toEqual([EARLIER]);
  });

  it.each(WAYS)('four of earlier work and one of work this page holds, written %s', async (how) => {
    const b = browser(store);
    waiting(b, 4);
    const v = await visit(b, YES);
    holdForAway('x');
    await v.a.openStatic(OTHER);
    await settled();
    await v.edit();
    expect([ours(journal(b)), v.told]).toEqual([['away.las (held): x'], []]);
    measure(v.a, 'm', on(OTHER), {}, OTHER.id);
    await written(v, how);
    expect([ours(journal(b)), v.told]).toEqual([['away.las (held): x'], [IN_USE]]);
  });

  it('four of earlier work and one of work this page holds, once the earlier work in it is gone', async () => {
    const b = browser(store);
    waiting(b, 4);
    const p = await visit(b, YES);
    holdForAway('k');
    await settled();
    p.crash();
    later();
    const v = await visit(b, { ...YES, statics: [OTHER] });
    holdForAway('k', 'x');
    await settled();
    holdForAway('x');
    await settled();
    measure(v.a, 'm', on(OTHER), {}, OTHER.id);
    await v.edit();
    expect([ours(journal(b)), v.told]).toEqual([['away.las (held): x'], [IN_USE]]);
  });

  it('four of earlier work and one of another tab', async () => {
    const b = browser(store);
    waiting(b, 4);
    const v = await visit(b, { ...YES, statics: [OTHER] });
    const tab = buildEntry(JSON.stringify({ scanSummary: { fileName: 'tab.las', sourcePoints: 10, width: 9, depth: 9, height: 1 }, measurements: [{ id: 't' }], annotations: [], views: [] }), Date.now());
    if ('skip' in tab) throw new Error(tab.skip);
    leave(b, [{ ...tab.entry, key: `${tab.entry.key}#visit-tab` }]);
    measure(v.a, 'm', on(OTHER), {}, OTHER.id);
    await v.edit();
    expect([ours(journal(b)), v.told]).toEqual([['tab.las: t'], [IN_USE]]);
  });

  it.each(WAYS)('nothing once all saved work was cleared in another tab, written %s', async (how) => {
    const b = browser(store);
    waiting(b, 5);
    const v = await visit(b, { ...YES, statics: [OTHER] });
    b.disk.clear();
    b.rows?.clear();
    measure(v.a, 'm', on(OTHER), {}, OTHER.id);
    await written(v, how);
    expect([ours(journal(b)), journal(b).length, v.told]).toEqual([['other.las: m'], 1, []]);
  });

  it.each(WAYS)('nothing while a place is free after older states of held work gave theirs up, written %s', async (how) => {
    const b = browser(store);
    for (const state of ['1', '2', '3', '4', '5']) {
      const p = await visit(b, YES);
      holdForAway(['k', state]);
      await settled();
      p.crash();
      later();
    }
    const v = await visit(b, { ...YES, statics: [OTHER] });
    holdForAway(['k', '6']);
    measure(v.a, 'n', on(OTHER), {}, OTHER.id);
    await v.edit();
    expect(journal(b).filter((e) => e.heldWork)).toHaveLength(4);
    holdSessionWork(null);
    await settled();
    expect(journal(b)).toHaveLength(4);
    rename(v, 'n', 'north wall');
    await written(v, how);
    expect([namesOf(b, 'n'), journal(b).length, v.told]).toEqual([['north wall'], 4, []]);
  });
});

it('work that does not fit in local storage beside earlier work is too large, with four places free', async () => {
  const b = browser('localStorage');
  const p = await visit(b, { ...YES, statics: [OTHER] });
  measure(p.a, 'm', on(OTHER), { name: 'm'.repeat(300_000) }, OTHER.id);
  await p.edit();
  p.crash();
  later();
  const v = await visit(b, { ...YES, statics: [THIRD] });
  measure(v.a, 'k', on(THIRD), { name: 'k'.repeat(300_000) }, THIRD.id);
  await v.edit();
  expect(v.stored()).toEqual(['other.las: m']);
  expect(v.told).toEqual([`${NOT_SAVED}it is too large for the storage of this browser. Save the session to keep the work.`]);
});
