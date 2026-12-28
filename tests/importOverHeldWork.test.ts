/**
 * importOverHeldWork.test.ts: a session that holds another state of work that
 * waits for a scan that is not open, as a file saved before a note was
 * retitled. What these tests would catch:
 *
 *  - An import that replaces the newer state of a held note or measurement
 *    with the older one of its file, and asks and says nothing.
 *  - A question about work the file holds in the same state, whatever scans the
 *    file was saved with.
 *  - A declined question that still changes the held work, or a replaced state
 *    that is not in the recovery journal.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { BYTES, NAME, OTHER, reset, sessionFile, settled, useSessionScenes, type Doc, type StaticLayer, type V3 } from './support/sessionScenes';
import { browser, measure, note, openLayer, RESTORE, visit, type Browser, type Visit } from './support/recoveryVisits';
import { workScene, type WorkScene } from './support/workScene';
import type { RecoveryEntry } from '../src/app/recovery/recoveryJournal';

useSessionScenes();
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const THIRD: StaticLayer = { id: 's2', name: 'third.las', origin: [401200, 5198500, 30] };
const FOURTH: StaticLayer = { id: 's4', name: 'fourth.las', origin: [401900, 5198900, 35] };
/** other.las opened again: another viewer id, the same file. */
const AGAIN: StaticLayer = { ...OTHER, id: 's1b' };
const ON_OTHER: V3 = [399010.25, 5199020.5, 13.125], ON_THIRD: V3 = [401230, 5198540, 33];
const KEPT = 'The replaced work is kept for recovery in this browser.';
const UNCHANGED = 'Session not imported. Your current work is unchanged.';
const REPLACES = (what: string, more = 'This cannot be undone from the viewer.'): string => `Importing s.olvsession replaces ${what} waiting for “other.las”.\n${more}`;
const SAVE_FIRST = 'Save the current session first to keep it.';

const imported = async (s: WorkScene, doc: Doc): Promise<string[]> => {
  s.said();
  await s.a.deps.importSession(sessionFile(doc));
  await settled();
  return s.said();
};
const inScene = (s: WorkScene): string[] => [...s.measure.getMeasurements().map((m) => m.name), ...s.annotate.getAnnotations().map((a) => a.title)].sort();
const held = (s: WorkScene): string[] => Object.keys(s.held()).sort();
const opened = async (s: WorkScene, layer: StaticLayer = AGAIN): Promise<void> => { await s.a.openStatic(layer); await settled(); };

/** The scene the session is imported into, and the question it asks there. */
const HOW: Record<string, readonly [leave: (s: WorkScene) => Promise<void>, more?: string]> = {
  'beside the stream': [async () => {}],
  'with nothing open': [async (s) => { s.a.closeScan(true); }],
  'with another scan open that is in the file': [async (s) => { await opened(s, THIRD); }, SAVE_FIRST],
};
const WAYS = Object.keys(HOW);

/**
 * other.las beside big.las, or with third.las too, with a note and a distance.
 * The session is saved, `change` follows, and other.las is removed.
 */
async function start(change: (s: WorkScene, note: string, distance: string) => void, statics: StaticLayer[] = [OTHER]): Promise<{ s: WorkScene; doc: Doc }> {
  const s = await workScene(statics);
  await s.a.open(() => {}, BYTES, NAME);
  const [note, distance] = [s.note(OTHER.id, ON_OTHER, 'Old title'), s.distance(OTHER.id, ON_OTHER)];
  const doc = s.a.save(true);
  change(s, note, distance);
  for (const { id } of [...statics].reverse()) s.a.removeStatic(id);
  s.said();
  return { s, doc };
}
const retitled = (s: WorkScene, note: string): void => { s.annotate.update(note, { title: 'New title', note: 'Written after the save.' }); };

describe.each(WAYS)('a session with an older state of held work, imported %s', (how) => {
  const [leave, more] = HOW[how]!;
  /** With third.las open, the file is one of both, so that it is applied there. */
  const statics = more ? [OTHER, THIRD] : [OTHER];

  it('asks before it replaces that work, and says that it is kept for recovery', async () => {
    const { s, doc } = await start(retitled, statics);
    await leave(s);
    expect(held(s)).toEqual(['Distance 1', 'New title']);
    const said = await imported(s, doc);
    expect(s.asked).toEqual([REPLACES('1 annotation', more)]);
    expect(said).toContain(KEPT);
    expect([...inScene(s), ...held(s)].sort()).toEqual(['Distance 1', 'Old title']);
    // The later step asks nothing more, and the session is on its scan.
    await opened(s);
    expect([inScene(s), held(s), s.asked.length]).toEqual([['Distance 1', 'Old title'], [], 1]);
  });

  it('changes nothing when that is declined', async () => {
    const { s, doc } = await start(retitled, statics);
    await leave(s);
    const before = s.held();
    s.answer.choice = 'cancel';
    expect(await imported(s, doc)).toEqual([UNCHANGED]);
    expect([s.asked, inScene(s), s.held()]).toEqual([[REPLACES('1 annotation', more)], [], before]);
    await opened(s);
    expect([inScene(s), held(s), s.asked.length]).toEqual([['Distance 1', 'New title'], [], 1]);
    expect(s.annotate.getAnnotations()[0]!.note).toBe('Written after the save.');
  });

  it('counts a measurement that was renamed, and each item in another state', async () => {
    const { s, doc } = await start((x, n, d) => { retitled(x, n); x.measure.renameMeasurement(d, 'North wall'); }, statics);
    await leave(s);
    await imported(s, doc);
    expect(s.asked).toEqual([REPLACES('1 measurement, 1 annotation', more)]);
    expect([...inScene(s), ...held(s)].sort()).toEqual(['Distance 1', 'Old title']);
  });

  it('asks nothing when the file holds the work in the same state', async () => {
    const { s, doc } = await start(() => {}, statics);
    await leave(s);
    const said = await imported(s, doc);
    expect([s.asked, said.includes(KEPT)]).toEqual([[], false]);
    await opened(s);
    expect([inScene(s), held(s), s.asked]).toEqual([['Distance 1', 'Old title'], [], []]);
  });

  it('asks nothing for work that is not in the file, which stays held', async () => {
    const { s, doc } = await start((x) => { x.note(OTHER.id, ON_OTHER, 'Made later'); }, statics);
    await leave(s);
    await imported(s, doc);
    expect([s.asked, held(s).includes('Made later')]).toEqual([[], true]);
    await opened(s);
    expect([inScene(s), held(s)]).toEqual([['Distance 1', 'Made later', 'Old title'], []]);
  });
});

describe('a session with an older state of held work, imported beside a scan that is not in the file', () => {
  const refused = async (): Promise<WorkScene> => {
    const { s, doc } = await start(retitled);
    await opened(s, THIRD);
    const [said] = await imported(s, doc);
    expect(said).toContain('so it was not applied. It will be applied when “big.las” opens.');
    expect([s.asked, held(s)]).toEqual([[], ['Distance 1', 'New title']]);
    return s;
  };

  it('asks when its scan opens, and replaces the work then', async () => {
    const s = await refused();
    await opened(s);
    expect(s.asked).toEqual([REPLACES('1 annotation', SAVE_FIRST)]);
    expect(s.said()).toContain(KEPT);
    expect([inScene(s), held(s)]).toEqual([['Distance 1', 'Old title'], []]);
  });

  it('puts the held work on its scan when that is declined', async () => {
    const s = await refused();
    s.answer.choice = 'cancel';
    await opened(s);
    expect(s.asked).toEqual([REPLACES('1 annotation', SAVE_FIRST)]);
    expect(s.said()).toEqual([UNCHANGED, 'Put back 1 measurement and 1 annotation on “other.las”.']);
    expect([inScene(s), held(s)]).toEqual([['Distance 1', 'New title'], []]);
  });
});

describe('the states are compared in survey coordinates', () => {
  /** A session of other.las with `more` open, saved in another page after `change`, and the held work of the same items. */
  async function across(more: StaticLayer[], stream: boolean, change: (s: WorkScene, note: string, distance: string) => void = () => {}): Promise<WorkScene> {
    const { s: first, doc: made } = await start(() => {});
    first.a.closeScan(true);
    reset();
    const other = await workScene([...more, OTHER]);
    if (stream) await other.a.open(() => {}, BYTES, NAME);
    await imported(other, made);
    if (inScene(other).length === 0) throw new Error(`not applied: ${other.asked.join(' ')}`);
    change(other, other.annotate.getAnnotations()[0]!.id, other.measure.getMeasurements()[0]!.id);
    const doc = other.a.save(true);
    reset();
    const s = await workScene([OTHER]);
    await s.a.open(() => {}, BYTES, NAME);
    await imported(s, made);
    s.a.removeStatic(OTHER.id);
    expect(held(s)).toEqual(['Distance 1', 'Old title']);
    s.a.closeScan(true);
    s.asked.length = 0;
    await imported(s, doc);
    return s;
  }

  it.each([['with third.las first, streamed beside', [THIRD], true], ['with third.las and fourth.las', [THIRD, FOURTH], false]] as const)('a file saved %s has the same state, and nothing is asked', async (_what, more, stream) => {
    const s = await across([...more], stream);
    expect(s.asked).toEqual([]);
  });

  it('a measurement that was drawn again under its id is another state', async () => {
    const s = await across([THIRD], true, (x, _note, d) => {
      const m = x.measure.getMeasurements().find((y) => y.id === d)!;
      x.measure.loadMeasurements([{ ...m, points: [m.points[0]!, [m.points[1]![0], m.points[1]![1] + 0.01, m.points[1]![2]]] }]);
    });
    expect(s.asked).toEqual([REPLACES('1 measurement')]);
  });
});

it('work an earlier import left waiting counts too, in the state of that file', async () => {
  const from = await workScene([THIRD, OTHER]);
  const id = from.note(OTHER.id, ON_OTHER, 'Old title');
  const older = from.a.save(true);
  retitled(from, id);
  const newer = from.a.save(true);
  reset();
  const s = await workScene([THIRD]);
  await imported(s, newer);
  expect([held(s), s.asked]).toEqual([['New title'], []]);
  await imported(s, older);
  expect(s.asked).toEqual([REPLACES('1 annotation', SAVE_FIRST)]);
  expect(held(s)).toEqual(['Old title']);
  await imported(s, older);
  expect(s.asked).toHaveLength(1);
});

it('beside a session that waits with nothing open, one question names both', async () => {
  const third = await workScene([THIRD]);
  third.note(THIRD.id, ON_THIRD, 'Edge');
  const waits = third.a.save(true);
  reset();
  const { s, doc } = await start(retitled);
  s.a.closeScan(true);
  await imported(s, waits);
  expect([inScene(s), held(s), s.asked]).toEqual([['Edge'], ['Distance 1', 'New title'], []]);
  const said = await imported(s, doc);
  expect(s.asked).toEqual([expect.stringContaining('\nIt also replaces 1 annotation waiting for “other.las”.')]);
  expect(said).toContain(KEPT);
});

describe('the replaced state in the recovery journal', () => {
  const titles = (v: Visit): string[] => v.a.work.annotate.getAnnotations().map((x) => x.title);
  /** The titles in each stored copy. */
  const stored = (v: Visit): string[][] => v.entries().map((e: RecoveryEntry) => (JSON.parse(e.json) as Doc).annotations.map((x) => x.title));

  /** A page where a session with "Old title" was imported over the held note "New title", which was confirmed. */
  async function replaced(b: Browser, how: 'beside the stream' | 'with nothing open' | 'beside another loaded scan'): Promise<Visit> {
    const v = await visit(b, { hashes: true, answer: () => 'confirm' });
    await openLayer(v);
    note(v.a, 'X', ON_OTHER, { title: 'Old title' });
    await v.a.open(() => {});
    await settled();
    const doc = v.a.save(true);
    v.a.work.annotate.loadAnnotations(v.a.work.annotate.getAnnotations().map((x) => ({ ...x, title: 'New title' })));
    await v.edit();
    v.a.removeStatic(OTHER.id);
    if (how === 'with nothing open') v.a.closeScan(true);
    if (how === 'beside another loaded scan') await openLayer(v, THIRD);
    await v.edit();
    await v.a.deps.importSession(sessionFile(doc));
    await settled();
    await v.edit();
    return v;
  }

  it.each(['beside the stream', 'with nothing open', 'beside another loaded scan'] as const)('is stored when the session is imported %s, and is put back from there', async (how) => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 2 });
    const b = browser();
    const v = await replaced(b, how);
    await openLayer(v, AGAIN);
    await v.edit();
    expect([v.asked.length, v.a.toasts.includes(KEPT), titles(v)]).toEqual([1, true, ['Old title']]);
    expect(stored(v)).toContainEqual(['New title']);
    v.crash();
    // The next visit offers the later state first, then the one it replaced.
    const q = await visit(b, { hashes: true, answer: () => 'confirm' });
    await openLayer(q);
    await q.edit();
    await q.click('Discard this work');
    await q.edit();
    await q.click(RESTORE);
    await q.edit();
    expect([titles(q), stored(q)]).toEqual([['New title'], [['New title']]]);
  }, 30_000);

  it('keeps its place when all are taken, and newer work is said not to be kept', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 2 });
    const b = browser();
    // Work of three earlier visits waits for its files, which leaves two places.
    for (const k of [1, 2, 3]) {
      const w = await visit(b);
      await openLayer(w, { id: `f${k}`, name: `far${k}.las`, origin: [410000 + 5000 * k, 5210000, 20] });
      note(w.a, `F${k}`, [410010 + 5000 * k, 5210010, 25]);
      await w.edit();
      w.crash();
    }
    const v = await replaced(b, 'beside the stream');
    expect([stored(v), v.told]).toEqual([[['Old title'], ['New title'], ['F3'], ['F2'], ['F1']], []]);
    await openLayer(v, FOURTH);
    measure(v.a, 'M', [401910, 5198910, 36], {}, FOURTH.id);
    await v.edit();
    expect(stored(v)).toEqual([['Old title'], ['New title'], ['F3'], ['F2'], ['F1']]);
    expect(v.told).toEqual([expect.stringContaining('Work on this page is not being saved for recovery: all 5 places ')]);
  }, 30_000);
});
