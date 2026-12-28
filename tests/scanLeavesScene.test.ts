/**
 * scanLeavesScene.test.ts: a scan leaves the scene, by the × of its row, by
 * Close scan, or because another file takes its place, and the work on it stays
 * its own. What these tests would catch:
 *
 *  - Work of a removed layer that is saved as work of the stream that stays, or
 *    of the file that opens next, that is drawn on that file at a wrong place,
 *    or that is dropped without a message.
 *  - A question that counts work of a loaded layer as work on the stream that
 *    is replaced, and a Replace that deletes it.
 *  - A Replace that keeps every other measurement it said it discards.
 *  - A shape being drawn that goes on with points of the next scan, and a lasso
 *    result that waits for Save and is saved as work of the next scan.
 *  - A saved view of a closed scan that puts the camera at its old numbers in
 *    the scene of another scan.
 *  - A clip box that cuts another scan than the one it was set on, or that is
 *    dropped without a message.
 *  - Work of a removed layer that an import replaces while a message says that
 *    all of the replaced work is kept.
 *  - A shape or a note card that is open on a scan that stays, and is lost when
 *    work of another scan is taken out or placed again.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { restoreStoredHeldWork } from '../src/app/heldWorkRestore';
import { RETIRED_SCAN_OWNER } from '../src/app/measurementOwnership';
import { heldSessionWork } from '../src/app/pendingSessionRestore';
import type { RecoveryEntry } from '../src/app/recovery/recoveryJournal';
import type { Measurement } from '../src/render/measure/types';
import { BYTES, NAME, OTHER, PHOTO, quota, REF, reset, SECOND, sessionFile, settled, useSessionScenes, type StaticLayer, type V3 } from './support/sessionScenes';
import { COPC, journalOf, spot, spotWithBox, streamedOpens, workScene, type On, type WorkScene, type WorkSceneOptions } from './support/workScene';

useSessionScenes();
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const THIRD: StaticLayer = { id: 's2', name: 'third.las', origin: [399100, 5199100, 12] };
const NEXT: StaticLayer = { id: 's9', name: 'next.las', origin: [400500, 5200500, 20] };
/** other.las opened again: another viewer id, the same file. */
const AGAIN: StaticLayer = { ...OTHER, id: 's1b' };
/** Places on other.las, on third.las, on the ground of big.las and second.las, and on next.las. */
const ON_OTHER: V3 = [399010, 5199020, 13];
const ON_THIRD: V3 = [399110, 5199120, 14];
const ON_BIG: V3 = [400110, 5200120, 60];
const ON_NEXT: V3 = [400600, 5200600, 30];
const CLEARED = 'The shape being drawn had points on a scan that is not open, so it was cleared. Draw it again.';
const LASSO_CLEARED = 'The lasso volume waiting for Save was measured on a scan that is not open, so it was cleared. Measure it again.';
const KEPT = 'The replaced work is kept for recovery in this browser.';
/** The sentence when a sample of the same file takes the place of the preview. */
const onPreview = (sentence: string): string => sentence.replace('a scan that is not open', 'the preview');
/** The sentence for the work on the only loaded layer, when that layer is removed. */
const held = (what: string, one = false): string =>
  `${what} on “other.las” ${one ? 'is' : 'are'} kept. Open the file again to put ${one ? 'it' : 'them'} back; you may be asked to confirm that it is the same file. Save session writes ${one ? 'it' : 'them'} to a file, except while a streamed scan is the only one open.`;
const step = ([x, y, z]: V3, dx: number, dy = 0): V3 => [x + dx, y + dy, z];

/** How a large LAS that opens beside or over the scene ends. */
type End = 'finish' | 'sample' | 'cancel' | 'fail';
const ending = (s: WorkScene, end: End): Error | undefined => {
  if (end === 'cancel') s.a.cancel();
  return end === 'sample' ? quota() : end === 'fail' ? new Error('decode') : undefined;
};
/** big.las is streamed beside `statics`, or alone. */
async function streamed(statics: StaticLayer[] = [], opts: WorkSceneOptions = {}): Promise<WorkScene> {
  const s = await workScene(statics, opts);
  await s.a.open(() => {}, BYTES, NAME);
  s.a.toasts.length = 0;
  return s;
}
/** The files that take the place of the stream and leave the loaded layers open. */
const REPLACE = {
  'a large LAS that is indexed': (s: WorkScene, during: () => void = () => {}) => s.a.open(() => { during(); }, SECOND, 'second.las'),
  'a large LAS that opens as a sample': (s: WorkScene, during: () => void = () => {}) => s.a.open(() => { during(); return quota(); }, SECOND, 'second.las'),
  'an ordinary file': async (s: WorkScene, during: () => void = () => {}) => {
    const load = s.a.deps.loadLocalSource;
    s.a.deps.loadLocalSource = async (...x: Parameters<typeof load>) => { const r = await load(...x); await settled(); return r; };
    s.a.deps.setLoading(true);
    // Work placed while the file is read, after the question: attachStaticCloud asks, so it is placed from the answer on.
    const { answer } = s;
    const choice = answer.choice;
    Object.defineProperty(answer, 'choice', { configurable: true, get: () => { queueMicrotask(during); return choice; } });
    await s.a.openStatic(NEXT);
    await settled();
    Object.defineProperty(answer, 'choice', { configurable: true, writable: true, value: choice });
    s.a.deps.loadLocalSource = load;
  },
} as const;
type Replace = keyof typeof REPLACE;
const REPLACES = Object.keys(REPLACE) as Replace[];
const fileOf = (way: Replace): string => (way === 'an ordinary file' ? NEXT.name : 'second.las');

/** Work of each kind on other.las. While it is the only scan open none of it names a scan. */
const placeOnOther = (s: WorkScene): void => { s.distance(OTHER.id, ON_OTHER); s.lasso(OTHER.id, ON_OTHER); s.note(OTHER.id, ON_OTHER); s.finding(OTHER.id, ON_OTHER); s.view(OTHER.id, ON_OTHER, 'North'); };
const ITEMS = ['Distance 1', 'Lasso volume 1', 'Crack', 'Low confidence'];
const ITEMS_AT_HOME = Object.fromEntries(ITEMS.map((k) => [k, spot('other.las', ON_OTHER)]));
const VIEW_AT_HOME = { North: spot('other.las', ON_OTHER) };
const ALL = '2 measurements, 2 annotations and 1 saved view';
/** other.las is opened again, and all of its work is in the scene at its place. */
const expectBack = async (s: WorkScene): Promise<void> => {
  s.said();
  await s.a.openStatic(AGAIN);
  await settled();
  expect(s.said()).toEqual([`Put back ${ALL} on “other.las”.`]);
  expect([s.saved(), s.savedViews(), s.views(), s.held()]).toEqual([ITEMS_AT_HOME, VIEW_AT_HOME, VIEW_AT_HOME, {}]);
};

describe('the only loaded layer is removed while a large LAS opens beside it', () => {
  for (const end of ['cancel', 'fail', 'sample', 'finish'] as const) {
    it(`its work is held when the open ends with ${end}, beside the next file too, and is placed again with its own file`, async () => {
      const s = await workScene([OTHER]);
      placeOnOther(s);
      expect(s.work()).toEqual(Object.fromEntries(ITEMS.map((k) => [k, 'no scan'])));
      const said: string[] = [];
      await s.a.open(() => { s.a.removeStatic(OTHER.id); said.push(...s.said()); return ending(s, end); }, BYTES, NAME);
      // A session of a streamed scan that is open alone leaves held work out.
      expect([s.saved(), s.savedViews()]).toEqual(end === 'finish' ? [{}, {}] : [ITEMS_AT_HOME, VIEW_AT_HOME]);
      expect([s.work(), s.views()]).toEqual([{}, {}]);
      expect(said).toEqual([held(ALL)]);
      await s.a.openStatic(NEXT);
      await settled();
      expect([s.work(), s.views()]).toEqual([{}, {}]);
      expect([s.saved(), s.savedViews()]).toEqual([ITEMS_AT_HOME, VIEW_AT_HOME]);
      expect(s.asked).toEqual([]);
      await expectBack(s);
    });
  }

  it('its work is placed again when its file is the next one opened', async () => {
    const s = await workScene([OTHER]);
    placeOnOther(s);
    await s.a.open(() => { s.a.removeStatic(OTHER.id); s.a.cancel(); }, BYTES, NAME);
    await expectBack(s);
    // Once: another copy of the file beside it takes none of it.
    await s.a.openStatic({ ...OTHER, id: 's1c' });
    await settled();
    expect([Object.keys(s.work()), Object.keys(s.views())]).toEqual([ITEMS, ['North']]);
  });

  it.each(['cancel', 'sample'] as const)('a file attached to its note is there again with the note, after %s and the next file', async (end) => {
    const s = await workScene([OTHER]);
    s.annotate.attachments.put(REF, PHOTO);
    s.annotate.update(s.note(OTHER.id, ON_OTHER), { attachments: [REF] });
    await s.a.open(() => { s.a.removeStatic(OTHER.id); return ending(s, end); }, BYTES, NAME);
    await s.a.openStatic(NEXT);
    await settled();
    await s.a.openStatic(AGAIN);
    await settled();
    expect(s.annotate.getAnnotations().map((n) => [n.title, n.attachments])).toEqual([['Crack', [REF]]]);
    expect(s.annotate.attachments.get(REF)).toBeDefined();
  });

  it('work that was deleted before does not come back, and neither does its attached file', async () => {
    const s = await workScene([OTHER]);
    s.annotate.attachments.put(REF, PHOTO);
    const note = s.note(OTHER.id, ON_OTHER);
    s.annotate.update(note, { attachments: [REF] });
    s.annotate.remove(note);
    const removed = s.measure.removeMeasurement(s.distance(OTHER.id, ON_OTHER))!;
    await s.a.open(() => { s.a.removeStatic(OTHER.id); s.a.cancel(); }, BYTES, NAME);
    expect([s.annotate.canUndo, s.measure.restoreMeasurement(removed)]).toEqual([false, false]);
    await s.a.openStatic(NEXT);
    await settled();
    expect(s.annotate.attachments.get(REF)).toBeUndefined();
    await s.a.openStatic(AGAIN);
    await settled();
    expect(s.work()).toEqual({});
  });

  it('a fresh project still starts with no notes and views of a scan that was replaced', async () => {
    const s = await streamed();
    s.note('stream', ON_BIG);
    s.a.saveView();
    await s.a.openStatic(NEXT);
    await settled();
    expect(s.work()).toEqual({});
    expect(s.a.views()).toEqual([]);
  });

  describe('in the recovery journal', () => {
    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 2 }); });

    it.each(['cancel', 'fail', 'sample', 'finish'] as const)('its work is stored for its own file alone when the open ends with %s', async (end) => {
      const disk = new Map<string, string>();
      const s = await workScene([OTHER]);
      const j = await journalOf(s, disk);
      placeOnOther(s);
      const ids = [...[...s.measure.getMeasurements(), ...s.annotate.getAnnotations()].map((x) => x.id), 'North'].sort();
      await j.edit();
      expect(j.stored()).toEqual({ 'other.las': ids });
      await s.a.open(async () => { s.a.removeStatic(OTHER.id); await j.edit(); return ending(s, end); }, BYTES, NAME);
      await j.edit();
      await s.a.openStatic(NEXT);
      await j.edit();
      const { 'other.las': own, ...others } = j.stored();
      for (const [file, stored] of Object.entries(others)) expect(stored.filter((id) => ids.includes(id)), file).toEqual([]);
      expect(own).toEqual(ids);
      j.end();
    }, 30_000);

    it('the stored copy is read back after a page reload and placed with its file', async () => {
      const disk = new Map<string, string>();
      const s = await workScene([OTHER, THIRD]);
      const j = await journalOf(s, disk);
      placeOnOther(s);
      s.view(OTHER.id, ON_OTHER, 'Boxed', [THIRD.id, ON_THIRD]);
      s.a.removeStatic(THIRD.id);
      await s.a.open(() => { s.a.removeStatic(OTHER.id); }, BYTES, NAME);
      await j.edit();
      j.end();
      reset();
      const next = await workScene([{ ...THIRD, id: 's2b' }, AGAIN]);
      const entries = JSON.parse(disk.get('olv:recovery:journal') ?? '[]') as RecoveryEntry[];
      const copy = entries.find((e) => e.json.includes('Low confidence') && e.fileName.includes('other.las'));
      expect((await restoreStoredHeldWork(copy?.json ?? '', next.a.io)).placed).toBe(6);
      expect(next.saved()).toEqual(ITEMS_AT_HOME);
      expect(next.savedViews()).toEqual({ ...VIEW_AT_HOME, Boxed: spotWithBox(spot('other.las', ON_OTHER), 'third.las', ON_THIRD) });
    }, 30_000);
  });
});

describe('the work of the removed layer waits for its file', () => {
  const SECOND_LAS = (s: WorkScene, end: End): Promise<void> => s.a.open(() => ending(s, end), SECOND, 'second.las');
  /** What happens to the stream that stayed, and after it. */
  const THEN: Record<string, (s: WorkScene) => Promise<void>> = {
    'every scan is closed': async (s) => { s.a.closeScan(true); },
    'the next large LAS is cancelled': (s) => SECOND_LAS(s, 'cancel'),
    'the next large LAS fails': (s) => SECOND_LAS(s, 'fail'),
    'the next large LAS opens as a sample': (s) => SECOND_LAS(s, 'sample'),
    'the next large LAS is indexed': (s) => SECOND_LAS(s, 'finish'),
    'a COPC is opened': (s) => streamedOpens(s).copc(),
    'an EPT is opened': (s) => streamedOpens(s).ept(),
    'a tileset is opened': (s) => streamedOpens(s).tileset(),
  };

  it.each(Object.keys(THEN))('when %s', async (what) => {
    const s = await streamed([OTHER]);
    placeOnOther(s);
    s.a.removeStatic(OTHER.id);
    await THEN[what]!(s);
    expect(s.a.errors).toEqual(what === 'the next large LAS fails' ? [expect.stringContaining('could not be built')] : []);
    expect([s.work(), s.views(), s.asked]).toEqual([{}, {}, []]);
    expect(s.held()).toEqual({ ...ITEMS_AT_HOME, ...VIEW_AT_HOME });
    if (s.a.viewer.streamingCloud) expect([s.saved(), s.savedViews()]).toEqual([{}, {}]);
    await expectBack(s);
  });

  it('the work on a sample of a large file is placed on that file once it is streamed', async () => {
    const s = await workScene();
    await s.a.open(() => quota(), BYTES, NAME);
    const [sample] = s.a.viewer.clouds();
    s.distance(sample!, ON_BIG);
    s.note(sample!, ON_BIG);
    s.view(sample!, ON_BIG, 'North');
    await s.a.open(() => { s.a.removeStatic(sample!); }, SECOND, 'second.las');
    expect([s.work(), s.saved(), s.views()]).toEqual([{}, {}, {}]);
    s.said();
    await s.a.open(() => {}, BYTES, NAME);
    expect(s.said().join(' ')).toContain('Put back 1 measurement, 1 annotation and 1 saved view on the streamed scan “big.las”.');
    expect([s.saved(), s.savedViews()]).toEqual([{ 'Distance 1': spot(NAME, ON_BIG), Crack: spot(NAME, ON_BIG) }, { North: spot(NAME, ON_BIG) }]);
  });

  const imported = async (s: WorkScene, doc: ReturnType<WorkScene['a']['save']>): Promise<string> => {
    s.said();
    await s.a.deps.importSession(sessionFile(doc));
    await settled();
    return s.said().join(' ');
  };

  it.each<[string, () => Promise<WorkScene>, On, V3, (s: WorkScene) => Promise<void>]>([
    ['the stream that stays', () => streamed(), 'stream', ON_BIG, async () => {}],
    ['the file that opens next', () => workScene([NEXT]), NEXT.id, ON_NEXT, async (s) => { await s.a.openStatic(NEXT); await settled(); }],
  ])('when a session of %s is imported, and the question does not name it', async (_what, page, on, at, then) => {
    const from = await page();
    from.note(on, at, 'Edge');
    const doc = from.a.save(true);
    reset();
    const s = await streamed([OTHER]);
    placeOnOther(s);
    s.a.removeStatic(OTHER.id);
    await then(s);
    const said = await imported(s, doc);
    expect([s.asked, said.includes('Session restored: 1 item'), said.includes('left out')]).toEqual([[], true, false]);
    expect([Object.keys(s.work()), s.held()]).toEqual([['Edge'], { ...ITEMS_AT_HOME, ...VIEW_AT_HOME }]);
    await s.a.openStatic(AGAIN);
    await settled();
    expect(s.said().join(' ')).toContain(`Put back ${ALL} on “other.las”.`);
    expect([s.saved(), s.savedViews(), s.held()]).toEqual([expect.objectContaining(ITEMS_AT_HOME), VIEW_AT_HOME, {}]);
  });

  it('when a session saved before the removal is imported, each item once, with the work placed since', async () => {
    const s = await streamed([THIRD, OTHER]);
    const later = step(ON_OTHER, 5);
    s.distance(OTHER.id, ON_OTHER);
    s.view(OTHER.id, ON_OTHER, 'North');
    const doc = s.a.save(true);
    s.note(OTHER.id, later);
    s.view(OTHER.id, later, 'South');
    s.a.removeStatic(THIRD.id);
    s.a.removeStatic(OTHER.id);
    expect(await imported(s, doc)).not.toContain('left out');
    const all = [{ 'Distance 1': spot('other.las', ON_OTHER), Crack: spot('other.las', later) }, { North: spot('other.las', ON_OTHER), South: spot('other.las', later) }] as const;
    expect([s.asked, s.work(), s.held()]).toEqual([[], {}, { ...all[0], ...all[1] }]);
    await s.a.openStatic(AGAIN);
    await settled();
    expect([s.saved(), s.savedViews(), s.held()]).toEqual([...all, {}]);
  });

  /** Sessions with a measurement and a view on other.las. The scene that follows has both, a note placed since, and one view more. */
  const SAVED: Record<string, () => Promise<[WorkScene, ReturnType<WorkScene['a']['save']>]>> = {
    'beside the stream': async () => {
      const s = await streamed([OTHER]);
      s.distance(OTHER.id, ON_OTHER);
      s.view(OTHER.id, ON_OTHER, 'North', ['stream', ON_BIG]);
      return [s, s.a.save(true)];
    },
    'before the stream opened': async () => {
      const s = await workScene([OTHER]);
      s.distance(OTHER.id, ON_OTHER);
      s.view(OTHER.id, ON_OTHER, 'North');
      const doc = s.a.save(true);
      await s.a.open(() => {}, BYTES, NAME);
      return [s, doc];
    },
    'on another page': async () => {
      const [, doc] = await SAVED['beside the stream']!();
      reset();
      const s = await streamed([OTHER]);
      await imported(s, doc);
      return [s, doc];
    },
  };

  it.each(Object.keys(SAVED).flatMap((when) => [[when, 'alone'], [when, 'after another file']] as const))('when a session saved %s is imported with nothing open, each item once, and its file opens %s', async (when, then) => {
    const [s, doc] = await SAVED[when]!();
    const later = step(ON_OTHER, 5), box = when === 'before the stream opened' ? [] : [ON_BIG];
    const [items, views] = [{ 'Distance 1': spot('other.las', ON_OTHER), Crack: spot('other.las', later) }, { North: spot('other.las', ON_OTHER), South: spot('other.las', later) }];
    const seen = (v: Record<string, string>): Record<string, string> => ({ ...v, North: v.North!.split(', box on ')[0]! });
    s.note(OTHER.id, later);
    s.view(OTHER.id, later, 'South');
    s.a.removeStatic(OTHER.id);
    expect(s.held()).toEqual({ ...items, ...views, ...(box[0] ? { North: spotWithBox(views.North, NAME, box[0]) } : {}) });
    s.a.closeScan(true);
    expect(await imported(s, doc)).not.toContain('left out');
    expect([Object.keys(s.work()), Object.keys(s.views()), s.held()]).toEqual([['Distance 1'], ['North'], { Crack: items.Crack, South: views.South }]);
    if (then === 'after another file') {
      await s.a.openStatic(NEXT);
      await settled();
      expect([s.saved(), s.views()]).toEqual([{ Crack: items.Crack }, {}]);
    }
    await s.a.openStatic(AGAIN);
    await settled();
    await s.a.open(() => {}, BYTES, NAME);
    expect([s.saved(), seen(s.savedViews()), Object.keys(s.views()).sort(), s.held()]).toEqual([items, views, ['North', 'South'], {}]);
  });

  it('but not when an earlier import left it, and the question and the notice name that work', async () => {
    const from = await workScene([OTHER, THIRD]);
    from.note(OTHER.id, ON_OTHER, 'Imported');
    const doc = from.a.save(true);
    const third = await workScene([THIRD]);
    third.note(THIRD.id, ON_THIRD, 'Edge');
    const next = third.a.save(true);
    reset();
    const s = await streamed([OTHER]);
    s.note(OTHER.id, ON_OTHER);
    s.a.removeStatic(OTHER.id);
    await s.a.openStatic(THIRD);
    await settled();
    await imported(s, doc);
    expect(s.held()).toEqual({ Imported: spot('other.las', ON_OTHER), Crack: spot('other.las', ON_OTHER) });
    const said = await imported(s, next);
    expect(s.asked).toEqual([expect.stringMatching(/1 annotation waiting for “other\.las”/)]);
    expect(said).toContain('1 item of an earlier session, waiting for “other.las”, was left out: this session replaced it.');
    expect(s.held()).toEqual({ Crack: spot('other.las', ON_OTHER) });
  });
});

describe('the only loaded layer is removed beside a streamed scan', () => {
  it('its work is held, with one sentence, and is in no session of the stream', async () => {
    const s = await streamed([OTHER]);
    s.distance(OTHER.id, ON_OTHER);
    s.lasso(OTHER.id, ON_OTHER);
    s.finding(OTHER.id, ON_OTHER);
    s.view(OTHER.id, ON_OTHER, 'North');
    s.distance('stream', ON_BIG);
    s.view('stream', ON_BIG, 'South');
    expect(s.work()).toEqual({ 'Distance 1': 'other.las', 'Lasso volume 1': 'no scan', 'Distance 2': NAME, 'Low confidence': 'no scan' });
    s.a.removeStatic(OTHER.id);
    const said = s.said();
    expect([s.saved(), s.savedViews()]).toEqual([{ 'Distance 2': spot(NAME, ON_BIG) }, { South: spot(NAME, ON_BIG) }]);
    // On the stream alone work names no scan.
    expect([s.work(), s.views()]).toEqual([{ 'Distance 2': 'no scan' }, { South: spot(NAME, ON_BIG) }]);
    expect(said).toEqual([held('2 measurements, 1 annotation and 1 saved view')]);
    expect(s.said()).toContain('withheld: 4 items waiting for their scans left out of the session: no open scan has a proven identity to record them against. Open “other.las”, then save the session again.');
  });

  it('a session saved beside the preview of the file the work waits for does not ask to open that file', async () => {
    const s = await workScene();
    await s.a.open(() => { s.distance('stream', ON_BIG); s.a.cancel(); }, BYTES, NAME);
    s.said();
    const said: string[] = [];
    await s.a.open(() => { s.a.save(true); said.push(...s.said()); }, BYTES, NAME);
    expect(said).toEqual(['withheld: 1 item waiting for its scan left out of the session: no open scan has a proven identity to record it against.']);
  });

  it('one item is named as one', async () => {
    const s = await streamed([OTHER]);
    s.lasso(OTHER.id, ON_OTHER);
    s.a.removeStatic(OTHER.id);
    expect(s.said()).toEqual([held('1 measurement', true)]);
    await s.a.openStatic(AGAIN);
    await settled();
    expect(s.said()).toEqual(['Put back 1 measurement on “other.las”.']);
  });

  it('with no work on it nothing is said', async () => {
    const s = await streamed([OTHER]);
    s.distance('stream', ON_BIG);
    s.a.removeStatic(OTHER.id);
    expect([s.said(), s.held()]).toEqual([[], {}]);
  });

  it('an undo brings no deleted work of the removed layer back, and brings back that of the stream', async () => {
    const s = await streamed([OTHER]);
    const onLayer = s.measure.removeMeasurement(s.lasso(OTHER.id, ON_OTHER))!;
    const onStream = s.measure.removeMeasurement(s.distance('stream', ON_BIG))!;
    s.annotate.remove(s.finding(OTHER.id, ON_OTHER));
    s.a.removeStatic(OTHER.id);
    s.annotate.undo();
    expect([s.measure.restoreMeasurement(onLayer), s.measure.restoreMeasurement(onStream)]).toEqual([false, true]);
    expect([s.work(), s.saved(), s.held()]).toEqual([{ 'Distance 1': NAME }, { 'Distance 1': spot(NAME, ON_BIG) }, {}]);
  });

  it('a deleted note of the stream still comes back when no note was on the layer', async () => {
    const s = await streamed([OTHER]);
    s.distance(OTHER.id, ON_OTHER);
    s.annotate.remove(s.note('stream', ON_BIG));
    s.a.removeStatic(OTHER.id);
    s.annotate.undo();
    expect(s.saved()).toEqual({ Crack: spot(NAME, ON_BIG) });
  });

  it('work that names the stream too stays listed', async () => {
    const s = await streamed([OTHER]);
    s.begin(OTHER.id, [ON_OTHER], 'distance');
    s.click('stream', ON_BIG);
    s.distance(OTHER.id, ON_OTHER);
    s.a.removeStatic(OTHER.id);
    expect(s.work()).toEqual({ 'Distance 1': 'other.las + big.las' });
    expect(s.held()).toEqual({ 'Distance 2': spot('other.las', ON_OTHER) });
  });

  it('an open card on the layer is saved with its other work', async () => {
    const s = await streamed([OTHER]);
    s.card(OTHER.id, ON_OTHER);
    s.a.removeStatic(OTHER.id);
    expect([s.cardOpen(), s.work(), Object.values(s.held())]).toEqual([false, {}, [spot('other.las', ON_OTHER)]]);
    expect(s.said()).toEqual([held('1 annotation', true)]);
  });

  it('an open card on the stream stays open', async () => {
    const s = await streamed([OTHER]);
    s.note(OTHER.id, ON_OTHER);
    s.card('stream', ON_BIG);
    s.a.removeStatic(OTHER.id);
    expect(s.cardOpen()).toBe(true);
    s.saveCard();
    expect(Object.values(s.saved())).toEqual([spot(NAME, ON_BIG)]);
    expect(s.held()).toEqual({ Crack: spot('other.las', ON_OTHER) });
  });

  it('the open card of a layer that was the only scan is saved when a preview stays', async () => {
    const s = await workScene([OTHER]);
    s.card(OTHER.id, ON_OTHER);
    await s.a.open(() => { s.a.removeStatic(OTHER.id); }, BYTES, NAME);
    expect([s.cardOpen(), s.work(), Object.values(s.held())]).toEqual([false, {}, [spot('other.las', ON_OTHER)]]);
  });

  it('what is held and what is cleared is told in one message', async () => {
    const s = await streamed([OTHER]);
    s.distance(OTHER.id, ON_OTHER);
    s.begin(OTHER.id, [ON_OTHER]);
    s.lassoResult([OTHER.id], ON_OTHER);
    s.a.removeStatic(OTHER.id);
    expect(s.said()).toEqual([`${held('1 measurement', true)} ${CLEARED} ${LASSO_CLEARED}`]);
  });

  it('a saved view keeps its clip box, on the layer and on another one', async () => {
    const s = await streamed([OTHER, THIRD]);
    s.view(OTHER.id, ON_OTHER, 'Own box', [OTHER.id, ON_OTHER]);
    s.view(OTHER.id, ON_OTHER, 'Other box', [THIRD.id, ON_THIRD]);
    s.a.removeStatic(THIRD.id);
    s.a.removeStatic(OTHER.id);
    const seen = spot('other.las', ON_OTHER);
    const boxes = { 'Own box': spotWithBox(seen, 'other.las', ON_OTHER), 'Other box': spotWithBox(seen, 'third.las', ON_THIRD) };
    expect([s.views(), s.held()]).toEqual([{}, boxes]);
    expect(s.said()).toEqual([held('2 saved views')]);
    await s.a.openStatic(AGAIN);
    await settled();
    expect([s.views(), s.held()]).toEqual([{ 'Own box': boxes['Own box'] }, { 'Other box': boxes['Other box'] }]);
    await s.a.openStatic({ ...THIRD, id: 's2b' });
    await settled();
    expect([s.savedViews(), s.held()]).toEqual([boxes, {}]);
  });

  for (const crs of ['shared', 'none'] as const) {
    it(`work of a layer removed before it is held too (${crs === 'shared' ? 'one frame' : 'each layer in its own frame'})`, async () => {
      const [first, second] = [{ ...OTHER, crs }, { ...THIRD, crs }];
      const s = await streamed([first, second]);
      s.distance(OTHER.id, ON_OTHER);
      s.note(OTHER.id, ON_OTHER);
      s.view(OTHER.id, ON_OTHER, 'North');
      s.distance(THIRD.id, ON_THIRD);
      s.view(THIRD.id, ON_THIRD, 'East');
      s.begin(OTHER.id, [ON_OTHER], 'distance');
      s.click(THIRD.id, ON_THIRD);
      s.a.removeStatic(OTHER.id);
      expect(s.held()).toEqual({});
      s.said();
      s.a.removeStatic(THIRD.id);
      const at = { 'Distance 1': spot('other.las', ON_OTHER), Crack: spot('other.las', ON_OTHER), 'Distance 2': spot('third.las', ON_THIRD) };
      const seen = { North: spot('other.las', ON_OTHER), East: spot('third.las', ON_THIRD) };
      expect([s.work(), s.views()]).toEqual([{}, {}]);
      // The two layers are drawn from one origin only in one frame, and a distance from one to the other has its place only there.
      const { 'Distance 3': across, ...rest } = s.held();
      expect(rest).toEqual({ ...at, ...seen });
      if (crs === 'shared') expect(across).toBe(spot('other.las + third.las', ON_OTHER));
      expect(s.said()).toEqual([
        '3 measurements, 1 annotation and 2 saved views on “other.las” and “third.las” are kept. Open each file again to put its work back; you may be asked to confirm that it is the same file. Save session writes them to a file, except while a streamed scan is the only one open.',
      ]);
      await s.a.openStatic({ ...second, id: 's2b' });
      await settled();
      expect([s.saved(), s.savedViews()]).toMatchObject([{ 'Distance 2': at['Distance 2'] }, seen]);
      expect(Object.keys(s.held()).sort()).toEqual(['Crack', 'Distance 1', 'Distance 3', 'North']);
      await s.a.openStatic({ ...first, id: 's1b' });
      await settled();
      expect(s.held()).toEqual({});
      expect([s.saved(), s.savedViews()]).toMatchObject([at, seen]);
      if (crs === 'shared') expect(s.saved()['Distance 3']).toMatch(/ 399010 5199020 13$/);
    });
  }

  it('work of a layer with no identity is work of a scan that is not open', async () => {
    const s = await streamed([OTHER]);
    s.lasso(OTHER.id, ON_OTHER);
    s.finding(OTHER.id, ON_OTHER);
    const { stableIdFor, recordFor } = s.a.identity;
    Object.assign(s.a.identity, { stableIdFor: (id: string) => (id === OTHER.id ? null : stableIdFor(id)), recordFor: (id: string) => (id === OTHER.id ? null : recordFor(id)) });
    s.a.removeStatic(OTHER.id);
    expect(s.saved()).toEqual({});
    expect([...s.measure.getMeasurements(), ...s.annotate.getAnnotations()].map((x) => x.owner?.layerId)).toEqual([RETIRED_SCAN_OWNER, RETIRED_SCAN_OWNER]);
    expect(s.held()).toEqual({});
  });

  it('a layer read again at a higher density keeps its work, its shape and its undo steps', async () => {
    const s = await streamed([OTHER]);
    s.lasso(OTHER.id, ON_OTHER);
    s.finding(OTHER.id, ON_OTHER);
    s.begin(OTHER.id, [ON_OTHER, [ON_OTHER[0] + 5, ON_OTHER[1], ON_OTHER[2]]]);
    const copy = await s.a.reload(OTHER.id);
    expect(s.said()).toEqual([]);
    expect(s.saved()).toEqual({ 'Lasso volume 1': spot('other.las', ON_OTHER), 'Low confidence': spot('other.las', ON_OTHER) });
    expect(s.measure.draftPointCount).toBe(2);
    s.click(copy, [ON_OTHER[0] + 5, ON_OTHER[1] + 5, ON_OTHER[2]]);
    s.measure.finishCurrent();
    expect(s.saved()['Polyline 1']).toBe(spot('other.las', ON_OTHER));
  });

  it('main.ts holds the work of a layer before it takes the layer out of the viewer', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    const body = main.slice(main.indexOf('function removeCloud('));
    const at = body.indexOf('layerLeaves(viewer, id,');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(body.indexOf('viewer.removeCloud(id)'));
  });
});

describe('a file replaces the stream beside a loaded layer', () => {
  /** Work on other.las beside the stream: only the distance names its scan. */
  const place = (s: WorkScene): void => { s.distance(OTHER.id, ON_OTHER); s.lasso(OTHER.id, ON_OTHER); s.finding(OTHER.id, ON_OTHER); };
  const OWN = { 'Distance 1': 'other.las', 'Lasso volume 1': 'other.las', 'Low confidence': 'other.las' };
  const AT_HOME = Object.fromEntries(Object.keys(OWN).map((k) => [k, spot('other.las', ON_OTHER)]));

  it.each(REPLACES)('by %s: nothing is on the stream, so nothing is asked, and the work of the layer stays its own', async (way) => {
    const s = await streamed([OTHER]);
    place(s);
    await REPLACE[way](s);
    expect(s.asked).toEqual([]);
    expect(s.work()).toEqual(OWN);
    expect(s.saved()).toEqual(AT_HOME);
  });

  it.each(REPLACES)('by %s: the question counts the work on the stream alone, and Replace removes that alone', async (way) => {
    const s = await streamed([OTHER]);
    place(s);
    s.distance('stream', ON_BIG);
    s.note('stream', ON_BIG);
    await REPLACE[way](s);
    expect(s.asked).toEqual([expect.stringMatching(new RegExp(`^Opening ${fileOf(way).replace('.', '\\.')} replaces the open scan and discards 1 measurement, 1 annotation\\.\n`))]);
    expect(s.work()).toEqual(OWN);
    expect(s.saved()).toEqual(AT_HOME);
  });

  it.each(REPLACES)('by %s: work on the stream that names it is kept as work of a closed scan when nothing was asked', async (way) => {
    const s = await streamed([OTHER]);
    // With no question to answer, as in a page with no guard, the work on the stream stays in the list.
    for (const d of [s.a.streaming, s.a.deps]) Object.assign(d, { replaceGuard: undefined });
    place(s);
    s.distance('stream', ON_BIG);
    await REPLACE[way](s);
    expect(s.work()).toEqual({ ...OWN, 'Distance 2': way === 'an ordinary file' ? NAME : expect.stringMatching(/^(big\.las|a replaced scan)$/) });
    expect(s.saved()).toEqual(AT_HOME);
  });

  it.each(REPLACES)('by %s: with two loaded layers, work that names no scan stays as it is', async (way) => {
    const s = await streamed([OTHER, THIRD]);
    s.measure.loadMeasurements([{ id: 'old', kind: 'distance', name: 'Old', closed: false, points: [[1, 2, 3], [4, 5, 6]] } as unknown as Measurement]);
    s.distance('stream', ON_BIG);
    await REPLACE[way](s);
    expect(s.asked).toEqual([expect.stringContaining('discards 1 measurement.')]);
    expect(s.work()).toEqual({ Old: 'no scan' });
  });

  for (const n of [2, 3, 4]) {
    it.each(REPLACES)(`by %s: Replace removes each of ${n} distances on the stream`, async (way) => {
      const s = await streamed([OTHER]);
      for (let i = 0; i < n; i++) { s.distance('stream', [ON_BIG[0] + 10 * i, ON_BIG[1], ON_BIG[2]]); s.note('stream', ON_BIG, `Note ${i}`); }
      await REPLACE[way](s);
      expect(s.asked).toEqual([expect.stringContaining(`discards ${n} measurements, ${n} annotations.`)]);
      expect(s.work()).toEqual({});
    });
  }
});

describe('a shape being drawn when its scan is replaced', () => {
  const LINE: V3[] = [ON_BIG, [ON_BIG[0] + 20, ON_BIG[1] + 20, ON_BIG[2] + 1]];
  /** Every file that takes the place of the stream, with a place on it to click. */
  const all = (s: WorkScene): Record<string, () => Promise<[On, V3]>> => {
    const on = (name: string): On => (s.a.viewer.streamingCloud ? 'stream' : s.a.viewer.clouds().find((id) => s.a.clouds.get(id)!.name === name)!);
    const whole = streamedOpens(s);
    return {
      ...Object.fromEntries(REPLACES.map((way) => [way, async (): Promise<[On, V3]> => { await REPLACE[way](s); return [on(fileOf(way)), way === 'an ordinary file' ? ON_NEXT : ON_BIG]; }])),
      'a COPC': async () => { await whole.copc(); return [on(COPC), ON_BIG]; },
      'an EPT': async () => { await whole.ept(); return ['stream', [500010, 5200010, 60]]; },
      'a tileset': async () => { await whole.tileset(); return ['stream', [500010, 5200010, 60]]; },
    };
  };

  for (const n of [0, 1, 2]) for (const way of [...REPLACES, 'a COPC', 'an EPT', 'a tileset']) {
    it(`${n} loaded, by ${way}: the shape is cleared with a sentence, and the next click starts a new one`, async () => {
      const s = await streamed([OTHER, THIRD].slice(0, n));
      s.begin('stream', LINE);
      const [on, at] = await all(s)[way]!();
      expect(s.a.errors).toEqual([]);
      expect(s.measure.drafting).toBe(false);
      expect(s.said().join(' ').split(CLEARED)).toHaveLength(2);
      expect(s.work()).toEqual({});
      s.measure.undoLastPoint();
      expect(s.measure.drafting).toBe(false);
      s.click(on, at);
      expect(s.measure.draftPointCount).toBe(1);
      s.click(on, [at[0] + 5, at[1], at[2]]);
      s.measure.finishCurrent();
      expect(Object.values(s.saved())).toEqual([spot(way === 'a tileset' ? 'the open scan' : s.nameOf(on), at)]);
    });
  }

  it.each(REPLACES)('beside a loaded layer, by %s: a shape on the layer goes on', async (way) => {
    const s = await streamed([OTHER]);
    s.begin(OTHER.id, [ON_OTHER, [ON_OTHER[0] + 5, ON_OTHER[1], ON_OTHER[2]]]);
    await REPLACE[way](s);
    expect(s.said().join(' ')).not.toContain(CLEARED);
    s.click(OTHER.id, [ON_OTHER[0] + 5, ON_OTHER[1] + 5, ON_OTHER[2]]);
    s.measure.finishCurrent();
    expect(s.find('Polyline 1')!.points).toHaveLength(3);
    expect(s.saved()).toEqual({ 'Polyline 1': spot('other.las', ON_OTHER) });
  });

  it.each(REPLACES)('beside a loaded layer, by %s: a shape with points on the layer and on the stream is cleared', async (way) => {
    const s = await streamed([OTHER]);
    s.begin(OTHER.id, [ON_OTHER]);
    s.click('stream', ON_BIG);
    await REPLACE[way](s);
    expect(s.measure.drafting).toBe(false);
    expect(s.said().join(' ')).toContain(CLEARED);
  });

  it.each(REPLACES)('beside a loaded layer, by %s: Undo opens no shape again that was cleared or saved on the stream', async (way) => {
    for (const how of ['cleared', 'saved'] as const) {
      const s = await streamed([OTHER]);
      s.begin('stream', LINE);
      if (how === 'cleared') expect(s.measure.dropDraft()).toBe(true);
      else s.measure.finishCurrent();
      // The saved one is not in the list, so the question asks about nothing.
      await REPLACE[way](s);
      s.said();
      s.measure.undoLastPoint();
      expect(s.measure.drafting, how).toBe(false);
    }
  });

  it('a file that is cancelled or fails leaves the shape as it is', async () => {
    for (const end of ['cancel', 'fail'] as const) {
      const s = await streamed([OTHER]);
      s.begin('stream', LINE);
      await s.a.open(() => ending(s, end), SECOND, 'second.las');
      expect(s.said().join(' ')).not.toContain(CLEARED);
      s.click('stream', [ON_BIG[0], ON_BIG[1] + 20, ON_BIG[2]]);
      s.measure.finishCurrent();
      expect(s.find('Polyline 1')!.points).toHaveLength(3);
      expect(s.saved()).toEqual({ 'Polyline 1': spot(NAME, ON_BIG) });
    }
  });

  it('a question answered with Cancel leaves the shape as it is', async () => {
    const s = await streamed([OTHER], { choice: 'cancel' });
    s.distance('stream', ON_BIG);
    s.begin('stream', LINE);
    for (const way of REPLACES) await REPLACE[way](s);
    expect(s.asked).toHaveLength(3);
    expect(s.measure.draftPointCount).toBe(2);
  });
});

describe('a shape being drawn when its layer is removed', () => {
  const LINE: V3[] = [ON_OTHER, [ON_OTHER[0] + 5, ON_OTHER[1], ON_OTHER[2]]];

  it.each([['beside another layer', [OTHER, THIRD], false], ['beside another layer and a streamed scan', [OTHER, THIRD], true]] as const)('%s: enough points make it work of its layer', async (_where, statics, stream) => {
    const s = stream ? await streamed([...statics]) : await workScene([...statics]);
    s.begin(OTHER.id, LINE);
    s.a.removeStatic(OTHER.id);
    expect(s.measure.drafting).toBe(false);
    expect(s.work()).toEqual({ 'Polyline 1': 'other.las' });
    expect(s.said()).toEqual([]);
    expect(s.saved()).toEqual({});
    // Undo opens no shape again whose scan is not open.
    s.said();
    s.measure.undoLastPoint();
    expect(s.measure.drafting).toBe(false);
    if (stream) return;
    await s.a.openStatic(AGAIN);
    await settled();
    expect(s.saved()).toEqual({ 'Polyline 1': spot('other.las', ON_OTHER) });
  });

  it.each(['a streamed scan', 'a preview'])('beside %s alone: enough points make it work that is held for the layer', async (stays) => {
    const s = stays === 'a preview' ? await workScene([OTHER]) : await streamed([OTHER]);
    s.begin(OTHER.id, LINE);
    const said: string[] = [];
    const remove = (): void => { s.a.removeStatic(OTHER.id); said.push(...s.said()); };
    if (stays === 'a preview') await s.a.open(remove, BYTES, NAME); else remove();
    expect([s.measure.drafting, s.saved(), s.work()]).toEqual([false, {}, {}]);
    expect(said).toEqual([held('1 measurement', true)]);
    s.measure.undoLastPoint();
    expect(s.measure.drafting).toBe(false);
    await s.a.openStatic(AGAIN);
    await settled();
    expect(s.saved()).toEqual({ 'Polyline 1': spot('other.las', ON_OTHER) });
    expect(s.find('Polyline 1')!.points).toHaveLength(2);
  });

  it('too few points clear it with a sentence', async () => {
    const s = await streamed([OTHER]);
    s.begin(OTHER.id, [ON_OTHER]);
    s.a.removeStatic(OTHER.id);
    expect(s.measure.drafting).toBe(false);
    expect(s.work()).toEqual({});
    expect(s.said()).toEqual([CLEARED]);
  });

  it('a shape with points on the layer and on the stream is cleared with a sentence', async () => {
    const s = await streamed([OTHER]);
    s.begin(OTHER.id, LINE);
    s.click('stream', ON_BIG);
    s.a.removeStatic(OTHER.id);
    expect(s.measure.drafting).toBe(false);
    expect(s.work()).toEqual({});
    expect(s.said()).toEqual([CLEARED]);
  });

  it.each([['stream', ON_BIG], [THIRD.id, ON_THIRD]] as const)('a shape on another scan (%s) goes on', async (on, at) => {
    const s = await streamed([OTHER, THIRD]);
    s.begin(on, [at, [at[0] + 5, at[1], at[2]]]);
    s.a.removeStatic(OTHER.id);
    expect(s.said()).toEqual([]);
    s.click(on, [at[0] + 5, at[1] + 5, at[2]]);
    s.measure.finishCurrent();
    expect(s.saved()).toEqual({ 'Polyline 1': spot(on === 'stream' ? NAME : THIRD.name, at) });
  });

  it('a saved shape reopened by Undo is held as work of its layer', async () => {
    const s = await streamed([OTHER]);
    s.begin(OTHER.id, [...LINE, [ON_OTHER[0] + 5, ON_OTHER[1] + 5, ON_OTHER[2]]]);
    s.measure.finishCurrent();
    s.measure.undoLastPoint();
    s.measure.undoLastPoint();
    expect(s.measure.draftPointCount).toBe(2);
    s.a.removeStatic(OTHER.id);
    expect([s.work(), s.held()]).toEqual([{}, { 'Polyline 1': spot('other.las', ON_OTHER) }]);
    expect(heldSessionWork()!.measurements[0]!.points).toHaveLength(2);
  });
});

describe('the loaded layer is removed while the next file replaces the stream', () => {
  it.each(['finish', 'sample'] as const)('its work is held and the work on the stream goes when the open ends with %s', async (end) => {
    const s = await streamed([OTHER]);
    placeOnOther(s);
    s.distance('stream', ON_BIG);
    await s.a.open(() => { s.a.removeStatic(OTHER.id); return ending(s, end); }, SECOND, 'second.las');
    expect(s.asked).toEqual([expect.stringContaining('discards 1 measurement.')]);
    expect([s.saved(), s.savedViews()]).toEqual(end === 'finish' ? [{}, {}] : [ITEMS_AT_HOME, VIEW_AT_HOME]);
    expect([s.work(), s.views()]).toEqual([{}, {}]);
    await expectBack(s);
  });

  it.each(REPLACES)('by %s: the views of the stream wait for its file, and a note placed on it since the question stays', async (way) => {
    const s = await streamed([OTHER]);
    placeOnOther(s);
    s.distance('stream', ON_BIG);
    s.view('stream', ON_BIG, 'South');
    await REPLACE[way](s, () => { s.note('stream', ON_BIG, 'Kerb'); s.a.removeStatic(OTHER.id); });
    expect([s.views(), s.a.listed.views]).toEqual([{}, []]);
    expect(s.work()).toEqual({ Kerb: expect.stringMatching(/^(big\.las|a replaced scan)$/) });
    expect(s.held()).toEqual({ ...ITEMS_AT_HOME, ...VIEW_AT_HOME, South: spot(NAME, ON_BIG) });
    expect(s.said().at(-1)).toContain(`1 annotation placed while ${fileOf(way)} was opening was taken on the replaced scan. It is kept, but left out of sessions and exports of ${fileOf(way)}. Delete it if not needed. `
      + '1 saved view on “big.las” is kept. Open the file again to put it back;');
    await s.a.open(() => {}, BYTES, NAME);
    expect([s.views(), s.held()]).toEqual([{ South: spot(NAME, ON_BIG) }, { ...ITEMS_AT_HOME, ...VIEW_AT_HOME }]);
  });

  it.each(REPLACES)('by %s: a note card filled in on the stream since the question stays open', async (way) => {
    const s = await streamed([OTHER]);
    s.distance('stream', ON_BIG);
    await REPLACE[way](s, () => { s.card('stream', ON_BIG); s.a.removeStatic(OTHER.id); });
    expect([s.cardOpen(), s.annotate.hasUnsavedEdit]).toEqual([true, true]);
    // Its scan is not open, so Save adds no note to the scan that is.
    s.saveCard();
    expect(s.work()).toEqual({});
  });

  it.each(REPLACES)('by %s: work placed before the question goes, and none of it is work of the removed layer', async (way) => {
    const s = await streamed([OTHER]);
    s.note('stream', ON_BIG, 'Kerb');
    s.distance('stream', ON_BIG);
    await REPLACE[way](s, () => { s.a.removeStatic(OTHER.id); });
    expect([s.work(), s.held(), s.views()]).toEqual([{}, {}, {}]);
  });
});

describe('a listed view of a scan that is not open', () => {
  /** second.las at another place: 2,000 m east and 1,000 m north of big.las. */
  const FAR = SECOND.slice();
  const header = new DataView(FAR);
  for (const at of [155, 179, 187]) header.setFloat64(at, header.getFloat64(at, true) + 2000, true);
  for (const at of [163, 195, 203]) header.setFloat64(at, header.getFloat64(at, true) + 1000, true);
  const NOT_OPEN = (view: string, file: string): string => `The saved view “${view}” was made on “${file}”, which is not open. Open that file to go to the view.`;
  const [OWN, OWN_TOO] = [{ ...OTHER, crs: 'none' as const }, { ...THIRD, crs: 'none' as const }];

  it.each([['a large LAS', true], ['a large LAS, for a view of the camera alone', false], ['an ordinary file', true]] as const)('of a stream replaced by %s moves nothing, and goes to its place once its file is open again', async (by, full) => {
    const s = await streamed([OTHER]);
    s.view('stream', ON_BIG, 'South');
    s.view(OTHER.id, ON_OTHER, 'North');
    if (!full) delete (s.a.bookmarks.get(0) as { state?: unknown }).state;
    await (by === 'an ordinary file' ? s.a.openStatic(NEXT) : s.a.open(() => {}, FAR, 'second.las'));
    await settled();
    s.said();
    s.goTo('North');
    s.goTo('South');
    expect([s.looksAt(OTHER.id), s.said()]).toEqual([ON_OTHER, [NOT_OPEN('South', NAME)]]);
    await s.a.open(() => {}, BYTES, NAME);
    s.said();
    s.goTo('South');
    expect([s.looksAt('stream'), s.said()]).toEqual([ON_BIG, []]);
  });

  it('of one of two layers in one frame still goes to its place', async () => {
    const s = await workScene([{ ...OTHER, crs: 'shared' }, { ...THIRD, crs: 'shared' }]);
    s.view(OTHER.id, ON_OTHER, 'North');
    s.view(THIRD.id, ON_THIRD, 'East');
    s.a.removeStatic(THIRD.id);
    s.said();
    s.goTo('East');
    expect([s.looksAt(OTHER.id).slice(0, 2), s.said()]).toEqual([ON_THIRD.slice(0, 2), []]);
  });

  it('of one of two layers that are each in their own frame moves nothing', async () => {
    const s = await workScene([OWN, OWN_TOO]);
    s.view(OTHER.id, ON_OTHER, 'North');
    s.view(THIRD.id, ON_THIRD, 'East');
    s.a.removeStatic(OTHER.id);
    s.goTo('East');
    s.said();
    s.goTo('North');
    expect([s.looksAt(THIRD.id), s.said()]).toEqual([ON_THIRD, [NOT_OPEN('North', 'other.las')]]);
  });

  /** A session of third.las and other.las is opened with no scan open. Its own camera and clip box are on third.las, those of its view North on other.las. */
  const sessionFirst = async (): Promise<WorkScene> => {
    const first = await workScene([THIRD, OTHER]);
    first.view(OTHER.id, ON_OTHER, 'North', [OTHER.id, ON_OTHER]);
    first.view(THIRD.id, ON_THIRD, 'East');
    first.clip(THIRD.id, ON_THIRD);
    const doc = first.a.save(true);
    reset();
    const s = await workScene();
    await s.a.deps.importSession(sessionFile(doc));
    await settled();
    s.said();
    return s;
  };

  it('is used while no scan is open, and the camera and the clip box are at its place when its file opens', async () => {
    const s = await sessionFirst();
    s.goTo('North');
    expect(s.said()).toEqual([]);
    await s.a.openStatic(AGAIN);
    await settled();
    expect([s.looksAt(AGAIN.id), s.clipBox()]).toEqual([ON_OTHER, spot('other.las', ON_OTHER)]);
  });

  it('is used while no scan is open, and its clip box does not cut another scan that opens first', async () => {
    const s = await sessionFirst();
    s.goTo('North');
    await s.a.openStatic(NEXT);
    await settled();
    expect(s.clipBox()).toBeNull();
    // The view waits with its session, and is listed again with its box once its file is open.
    await s.a.openStatic(AGAIN);
    await settled();
    s.goTo('North');
    expect([s.looksAt(AGAIN.id), s.clipBox()]).toEqual([ON_OTHER, spot('other.las', ON_OTHER)]);
  });

  it('is not used when only its clip box is on that scan', async () => {
    const s = await workScene([OWN, OWN_TOO]);
    s.view(OTHER.id, ON_OTHER, 'Other box', [THIRD.id, ON_THIRD]);
    s.goTo('Other box');
    expect(s.a.viewer.getClip()).not.toBeNull();
    s.a.viewer.setClip(null);
    s.a.removeStatic(THIRD.id);
    s.said();
    s.goTo('Other box');
    expect([s.a.viewer.getClip(), s.said()]).toEqual([null, [NOT_OPEN('Other box', 'third.las')]]);
  });
});

describe('the clip box of a scan that leaves while others stay', () => {
  const BOX_KEPT = (file: string): string => `The clip box on “${file}” is kept. It comes back when the file opens again, unless another box is set.`;
  const [BIG_BOX, OTHER_BOX] = [spot(NAME, ON_BIG), spot('other.las', ON_OTHER)];
  const LARGE = REPLACE['a large LAS that is indexed'];
  /** big.las is opened again, and the box is on it at its place. */
  const expectBoxBack = async (s: WorkScene, box = BIG_BOX): Promise<void> => {
    await s.a.open(() => {}, BYTES, NAME);
    expect([s.clipBox(), s.savedClip(), s.heldClip()]).toEqual([box, box, null]);
  };

  for (const [beside, statics] of [['one loaded layer', [OTHER]], ['two loaded layers', [OTHER, THIRD]]] as const) {
    it.each(REPLACES)(`on the stream is kept for its file when the stream is replaced beside ${beside} by %s`, async (way) => {
      const s = await streamed([...statics]);
      s.clip('stream', ON_BIG);
      await REPLACE[way](s);
      const said = s.said().join(' ');
      expect([s.clipBox(), s.savedClip()]).toEqual([null, BIG_BOX]);
      expect(said.slice(-BOX_KEPT(NAME).length)).toBe(BOX_KEPT(NAME));
      await expectBoxBack(s);
    });

    it.each(['cancel', 'fail'] as const)(`on the preview is kept for its file when the open beside ${beside} ends with %s`, async (end) => {
      const s = await workScene([...statics]);
      await s.a.open(() => { s.clip('stream', ON_BIG); return ending(s, end); }, BYTES, NAME);
      const said = s.said();
      expect([s.clipBox(), s.savedClip(), said]).toEqual([null, BIG_BOX, [BOX_KEPT(NAME)]]);
      await expectBoxBack(s);
    });
  }

  it('on the preview is kept for its file when the sample that takes its place cannot be read', async () => {
    const s = await workScene([OTHER], { loadError: new Error('read') });
    await s.a.open(() => { s.distance('stream', ON_BIG); s.clip('stream', ON_BIG); return quota(); }, BYTES, NAME);
    const said = s.said();
    expect([s.clipBox(), s.savedClip(), said.length]).toEqual([null, BIG_BOX, 1]);
    expect(said[0]).toMatch(/^1 measurement placed on the preview of “big\.las” is kept\. .+ is the only one open\. The clip box on “big\.las” is kept\./);
    await expectBoxBack(s);
  });

  it('on the only loaded layer is kept for its file when the layer is removed beside a stream', async () => {
    const s = await streamed([OTHER]);
    s.clip(OTHER.id, ON_OTHER);
    s.a.removeStatic(OTHER.id);
    expect([s.clipBox(), s.heldClip(), s.said()]).toEqual([null, OTHER_BOX, [BOX_KEPT('other.las')]]);
    // A session of a streamed scan that is open alone has no record to write it with.
    expect([s.savedClip(), s.said()]).toEqual([null, ['withheld: The clip box of “other.las” left out of the session: the file has no record of its scan to write it with.']]);
    await s.a.openStatic(NEXT);
    await settled();
    expect([s.clipBox(), s.savedClip()]).toEqual([null, OTHER_BOX]);
    await s.a.openStatic(AGAIN);
    await settled();
    expect([s.clipBox(), s.savedClip(), s.heldClip()]).toEqual([OTHER_BOX, OTHER_BOX, null]);
  });

  it('on the only loaded layer is named in one message with the other work when the layer is removed beside a preview', async () => {
    const s = await workScene([OTHER]);
    s.distance(OTHER.id, ON_OTHER);
    s.clip(OTHER.id, ON_OTHER);
    const said: string[] = [];
    await s.a.open(() => { s.a.removeStatic(OTHER.id); said.push(...s.said()); }, BYTES, NAME);
    expect([s.clipBox(), said]).toEqual([null, [`${held('1 measurement', true)} ${BOX_KEPT('other.las')}`]]);
    await s.a.openStatic(AGAIN);
    await settled();
    expect([s.clipBox(), s.savedClip(), s.heldClip()]).toEqual([OTHER_BOX, OTHER_BOX, null]);
  });

  it('that is turned off is kept, and comes back turned off', async () => {
    const s = await streamed([OTHER]);
    s.clip('stream', ON_BIG);
    s.clipOff();
    await LARGE(s);
    expect([s.clipBox(), s.savedClip(), s.said()]).toEqual([null, `${BIG_BOX}, off`, [BOX_KEPT(NAME)]]);
    await expectBoxBack(s, `${BIG_BOX}, off`);
  });

  it('does not take the place of another box, and a session names it as left out', async () => {
    const s = await streamed([OTHER]);
    s.clip('stream', ON_BIG);
    await LARGE(s);
    s.clip(OTHER.id, ON_OTHER);
    s.said();
    expect([s.savedClip(), s.said()]).toEqual([OTHER_BOX, ['withheld: The clip box of “big.las” left out of the session: a session holds one clip box, and the open scan has its own.']]);
    await s.a.open(() => {}, BYTES, NAME);
    expect([s.clipBox(), s.heldClip()]).toEqual([OTHER_BOX, BIG_BOX]);
  });

  it('of a second scan that leaves takes the place of the kept one, and the message names both', async () => {
    const s = await streamed([OTHER]);
    s.clip('stream', ON_BIG);
    await LARGE(s);
    s.clip(OTHER.id, ON_OTHER);
    s.said();
    s.a.removeStatic(OTHER.id);
    expect([s.clipBox(), s.heldClip(), s.said()]).toEqual([null, OTHER_BOX, [BOX_KEPT('other.las').replace('is kept.', 'is kept in place of the one on “big.las”.')]]);
  });

  it('of a file that has a kept one takes its place, and the message says so', async () => {
    const s = await streamed([OTHER]);
    s.clip('stream', ON_BIG);
    await LARGE(s);
    s.clip(OTHER.id, ON_OTHER);
    await s.a.open(() => {}, BYTES, NAME);
    s.clip('stream', step(ON_BIG, 7));
    s.said();
    await LARGE(s);
    expect([s.clipBox(), s.heldClip(), s.said()]).toEqual([null, spot(NAME, step(ON_BIG, 7)), [BOX_KEPT(NAME).replace('is kept.', 'is kept in place of an earlier one.')]]);
  });

  it('is kept when a session with no clip box is imported', async () => {
    const doc = (await workScene([OTHER])).a.save(true);
    const s = await streamed([OTHER]);
    s.clip('stream', ON_BIG);
    await LARGE(s);
    await s.a.deps.importSession(sessionFile(doc));
    await settled();
    expect(s.heldClip()).toBe(BIG_BOX);
    await expectBoxBack(s);
  });

  it('on a layer with no identity is cleared, and a sentence says so', async () => {
    const s = await workScene();
    const { recordFor } = s.a.identity;
    Object.assign(s.a.identity, { recordFor: (id: string) => (id === OTHER.id ? null : recordFor(id)) });
    await s.a.openStatic(OTHER);
    s.clip(OTHER.id, ON_OTHER);
    await s.a.open(() => {}, BYTES, NAME);
    s.said();
    s.a.removeStatic(OTHER.id);
    expect([s.clipBox(), s.heldClip(), s.said()]).toEqual([null, null, ['The clip box was on a scan that is not open, so it was cleared. Draw it again.']]);
  });

  it('is kept through Close scan and through a COPC, and comes back when the file opens as a sample', async () => {
    const s = await streamed([OTHER]);
    s.clip('stream', ON_BIG);
    await LARGE(s);
    s.a.closeScan(true);
    await streamedOpens(s).copc();
    expect([s.clipBox(), s.heldClip()]).toEqual([null, BIG_BOX]);
    s.a.closeScan(true);
    await s.a.open(() => quota(), BYTES, NAME);
    expect([s.clipBox(), s.savedClip(), s.heldClip()]).toEqual([BIG_BOX, BIG_BOX, null]);
  });

  it.each<[string, On, V3, (s: WorkScene) => Promise<void> | void]>([
    ['the stream beside its layer is replaced', OTHER.id, ON_OTHER, (s) => LARGE(s)],
    ['the loaded layer beside its stream is removed', 'stream', ON_BIG, (s) => { s.a.removeStatic(OTHER.id); }],
  ])('stays in the scene while its scan does: %s', async (_what, on, at, leave) => {
    const s = await streamed([OTHER]);
    s.clip(on, at);
    await leave(s);
    const box = spot(s.nameOf(on), at);
    expect([s.clipBox(), s.savedClip(), s.heldClip(), s.said()]).toEqual([box, box, null, []]);
  });

  it.each(['cancel', 'finish', 'sample'] as const)('stays in the scene when it is on the scan that goes on after the preview: %s', async (end) => {
    const s = await workScene([OTHER]);
    const on: On = end === 'cancel' ? OTHER.id : 'stream', at = end === 'cancel' ? ON_OTHER : ON_BIG;
    await s.a.open(() => { s.clip(on, at); return ending(s, end); }, BYTES, NAME);
    const box = end === 'cancel' ? OTHER_BOX : BIG_BOX;
    expect([s.clipBox(), s.savedClip(), s.heldClip()]).toEqual([box, box, null]);
    expect(s.said().join(' ')).not.toContain('clip box');
  });

  it('that was only fitted as a scan opened is not kept, and nothing is said', async () => {
    const s = await streamed([OTHER]);
    s.a.removeStatic(OTHER.id);
    expect([s.clipBox(), s.heldClip(), s.said()]).toEqual([null, null, []]);
  });

  it('goes with a preview that was the whole scene, so the next scan is not drawn through it, and is kept for its file', async () => {
    const s = await workScene([], { loadError: new Error('read') });
    await s.a.open(() => { s.clip('stream', ON_BIG); return quota(); }, BYTES, NAME);
    expect(s.said()).toEqual([BOX_KEPT(NAME)]);
    await s.a.openStatic(NEXT);
    await settled();
    expect([s.clipBox(), s.savedClip()]).toEqual([null, BIG_BOX]);
    await expectBoxBack(s);
  });
});

describe('the messages of a replace that come together', () => {
  it.each(REPLACES)('beside a loaded layer, by %s: the work placed since the question and a cleared shape are named in one message', async (way) => {
    const s = await streamed([OTHER]);
    s.distance('stream', ON_BIG);
    await REPLACE[way](s, () => { s.distance('stream', ON_BIG); s.begin('stream', [ON_BIG]); });
    const file = fileOf(way);
    const [kept, message = '', ...more] = s.said();
    expect([kept, more]).toEqual([KEPT, []]);
    const own = `1 measurement placed while ${file} was opening was taken on the replaced scan. It is kept, but left out of sessions and exports of ${file}. Delete it if not needed. ${CLEARED}`;
    if (way === 'a large LAS that opens as a sample') expect(message).toMatch(/^Opened an even sample of .+ points in second\.las\./);
    expect(message.slice(-own.length)).toBe(own);
    if (way !== 'a large LAS that opens as a sample') expect(message).toBe(own);
    expect(s.work()).toEqual({ 'Distance 2': expect.stringMatching(/^(big\.las|a replaced scan)$/) });
    expect(heldSessionWork()).toBeNull();
  });
});

describe('a shape being drawn on the preview of a large LAS', () => {
  const LINE: V3[] = [ON_BIG, step(ON_BIG, 20, 20)];
  const HELD = /^1 measurement placed on the preview of “big\.las” is kept\./;
  const SAMPLE = 'Opened an even sample of ';

  for (const n of [0, 1, 2]) {
    const statics = [OTHER, THIRD].slice(0, n);
    for (const end of ['cancel', 'fail'] as const) {
      it(`${n} loaded, ${end}: enough points make it work that waits for the file`, async () => {
        const s = await workScene(statics);
        await s.a.open(() => { s.begin('stream', LINE); return ending(s, end); }, BYTES, NAME);
        expect(s.measure.drafting).toBe(false);
        expect(s.work()).toEqual({});
        expect(heldSessionWork()?.measurements.map((m) => [m.name, m.points.length])).toEqual([['Polyline 1', 2]]);
        expect(s.said()).toEqual([expect.stringMatching(HELD)]);
        await s.a.open(() => {}, BYTES, NAME);
        expect(s.saved()).toEqual({ 'Polyline 1': spot(NAME, ON_BIG) });
      });

      it(`${n} loaded, ${end}: too few points clear it with a sentence`, async () => {
        const s = await workScene(statics);
        await s.a.open(() => { s.begin('stream', [ON_BIG]); return ending(s, end); }, BYTES, NAME);
        expect(s.measure.drafting).toBe(false);
        expect(heldSessionWork()).toBeNull();
        expect(s.said()).toEqual([CLEARED]);
      });
    }

    it(`${n} loaded, sample: enough points make it work of the sample`, async () => {
      const s = await workScene(statics);
      await s.a.open(() => { s.begin('stream', LINE); return quota(); }, BYTES, NAME);
      expect(s.measure.drafting).toBe(false);
      expect(s.saved()).toEqual({ 'Polyline 1': spot(NAME, ON_BIG) });
      expect(s.said()).toEqual([expect.not.stringContaining('was cleared')]);
    });

    it(`${n} loaded, sample: too few points clear it with a sentence`, async () => {
      const s = await workScene(statics);
      await s.a.open(() => { s.begin('stream', [ON_BIG]); return quota(); }, BYTES, NAME);
      expect(s.measure.drafting).toBe(false);
      const [message, ...more] = s.said();
      expect(more).toEqual([]);
      expect(message!.startsWith(SAMPLE)).toBe(true);
      expect(message!.endsWith(` ${onPreview(CLEARED)}`)).toBe(true);
    });

    it(`${n} loaded, finish: it goes on on the finished scan`, async () => {
      const s = await workScene(statics);
      await s.a.open(() => { s.begin('stream', LINE); }, BYTES, NAME);
      expect(s.said().join(' ')).not.toContain('was cleared');
      s.click('stream', step(ON_BIG, 0, 20));
      s.measure.finishCurrent();
      expect(s.find('Polyline 1')!.points).toHaveLength(3);
      expect(s.saved()).toEqual({ 'Polyline 1': spot(NAME, ON_BIG) });
    });
  }

  it.each(['cancel', 'fail', 'sample'] as const)('a shape on a loaded layer goes on when the work on the preview leaves with %s', async (end) => {
    const s = await workScene([OTHER]);
    await s.a.open(() => { s.distance('stream', ON_BIG); s.begin(OTHER.id, [ON_OTHER, step(ON_OTHER, 5)]); return ending(s, end); }, BYTES, NAME);
    expect(s.measure.draftPointCount).toBe(2);
    s.click(OTHER.id, step(ON_OTHER, 5, 5));
    s.measure.finishCurrent();
    expect(s.find('Polyline 1')!.points).toHaveLength(3);
    expect(s.saved()).toMatchObject({ 'Polyline 1': spot('other.las', ON_OTHER) });
  });

  it.each(['cancel', 'fail', 'sample'] as const)('a shape with points on a loaded layer and on the preview is cleared on %s', async (end) => {
    for (const before of [true, false]) {
      const s = await workScene([OTHER]);
      // Begun on the only scan open, the shape names no scan until the preview is up.
      if (before) s.begin(OTHER.id, [ON_OTHER, step(ON_OTHER, 5)]);
      await s.a.open(() => { if (!before) s.begin(OTHER.id, [ON_OTHER, step(ON_OTHER, 5)]); s.click('stream', ON_BIG); return ending(s, end); }, BYTES, NAME);
      expect(s.measure.drafting).toBe(false);
      expect(s.work()).toEqual({});
      expect(heldSessionWork()).toBeNull();
      expect(s.said().join(' ')).toContain(end === 'sample' ? onPreview(CLEARED) : CLEARED);
    }
  });

  it('a shape begun on the only loaded layer names both scans once it has a point on the stream', async () => {
    const s = await workScene([OTHER]);
    s.begin(OTHER.id, [ON_OTHER, step(ON_OTHER, 5)]);
    await s.a.open(() => { s.click('stream', ON_BIG); }, BYTES, NAME);
    s.measure.finishCurrent();
    expect(s.work()).toEqual({ 'Polyline 1': 'other.las + big.las' });
  });

  it.each(['cancel', 'fail', 'sample'] as const)('beside a loaded layer, Undo opens no shape again that was cleared on the preview, on %s', async (end) => {
    const s = await workScene([OTHER]);
    await s.a.open(() => { s.begin('stream', LINE); expect(s.measure.dropDraft()).toBe(true); return ending(s, end); }, BYTES, NAME);
    s.measure.undoLastPoint();
    expect(s.measure.drafting).toBe(false);
  });

  it.each(['cancel', 'fail', 'sample', 'finish'] as const)('beside a loaded layer, Undo brings back a measurement deleted on the layer, and one deleted on the preview only while its scan stays, on %s', async (end) => {
    const s = await workScene([OTHER]);
    const remove = (on: On, at: V3) => s.measure.removeMeasurement(s.distance(on, at))!;
    const onLayer = remove(OTHER.id, ON_OTHER);
    let onPreview = onLayer;
    await s.a.open(() => { onPreview = remove('stream', ON_BIG); return ending(s, end); }, BYTES, NAME);
    expect([s.measure.restoreMeasurement(onPreview), s.measure.restoreMeasurement(onLayer)]).toEqual([end === 'finish', true]);
    expect(s.saved()).toEqual({ ...(end === 'finish' ? { 'Distance 2': spot(NAME, ON_BIG) } : {}), 'Distance 1': spot('other.las', ON_OTHER) });
  });
});

describe('the lasso result that waits for Save when its scan leaves', () => {
  it.each([['beside a streamed scan', [OTHER], true], ['beside another layer', [OTHER, THIRD], false], ['beside both', [OTHER, THIRD], true]] as const)('%s, the layer is removed: the result is cleared with a sentence', async (_where, statics, stream) => {
    const s = stream ? await streamed([...statics]) : await workScene([...statics]);
    s.lassoResult([OTHER.id], ON_OTHER);
    s.a.removeStatic(OTHER.id);
    s.saveLasso();
    expect(s.work()).toEqual({});
    expect(s.said()).toEqual([LASSO_CLEARED]);
  });

  it('a result on a layer read again at a higher density is cleared when that layer is removed', async () => {
    const s = await workScene([OTHER, THIRD]);
    s.lassoResult([OTHER.id], ON_OTHER);
    s.a.removeStatic(await s.a.reload(OTHER.id));
    s.saveLasso();
    expect(s.work()).toEqual({});
    expect(s.said().join(' ')).toContain(LASSO_CLEARED);
  });

  it('a result over a removed layer and another scan is cleared, and one over other scans alone is kept', async () => {
    for (const [on, kept] of [[[OTHER.id, 'stream'], false], [['stream'], true]] as const) {
      const s = await streamed([OTHER]);
      s.lassoResult([...on], ON_BIG);
      s.a.removeStatic(OTHER.id);
      s.saveLasso();
      expect(s.saved()).toEqual(kept ? { 'Lasso volume 1': spot(NAME, ON_BIG) } : {});
      expect(s.said()).toEqual(kept ? [] : [LASSO_CLEARED]);
    }
  });

  it.each(REPLACES)('beside a loaded layer, by %s: a result with points of the stream is cleared with a sentence', async (way) => {
    for (const on of [['stream'], [OTHER.id, 'stream']]) {
      const s = await streamed([OTHER]);
      s.lassoResult(on, ON_BIG);
      await REPLACE[way](s);
      s.saveLasso();
      expect(s.work()).toEqual({});
      expect(s.said().join(' ').split(LASSO_CLEARED)).toHaveLength(2);
    }
  });

  const WHOLE: Record<string, (s: WorkScene) => Promise<void>> = { ...REPLACE, 'a COPC': (s) => streamedOpens(s).copc(), 'an EPT': (s) => streamedOpens(s).ept(), 'a tileset': (s) => streamedOpens(s).tileset() };
  it.each([
    ...Object.keys(WHOLE).map((by) => [0, by, 'stream'] as const),
    ...[1, 2].flatMap((n) => ['a COPC', 'an EPT', 'a tileset'].flatMap((by) => [[n, by, 'stream'], [n, by, OTHER.id]] as const)),
  ])('%i loaded, the whole scene is replaced by %s: a result on %s is cleared with a sentence', async (n, by, on) => {
    const s = await streamed([OTHER, THIRD].slice(0, n));
    s.lassoResult([on], on === 'stream' ? ON_BIG : ON_OTHER);
    await WHOLE[by]!(s);
    s.saveLasso();
    expect([s.a.errors, s.work()]).toEqual([[], {}]);
    expect(s.said().join(' ').split(LASSO_CLEARED)).toHaveLength(2);
  });

  it.each([['a loaded layer', true], ['a streamed scan', false]] as const)('Close scan clears a result on %s with a sentence, and says nothing with no result', async (_what, loaded) => {
    for (const waits of [true, false]) {
      const s = loaded ? await workScene([OTHER]) : await streamed([]);
      if (waits) s.lassoResult([loaded ? OTHER.id : 'stream'], loaded ? ON_OTHER : ON_BIG);
      s.a.closeScan(true);
      expect(s.said()).toEqual(waits ? [LASSO_CLEARED] : []);
      await s.a.openStatic(NEXT);
      s.saveLasso();
      expect(s.work()).toEqual({});
    }
  });

  it('beside a loaded layer, a result on the layer alone is kept when the stream is replaced', async () => {
    const s = await streamed([OTHER]);
    s.lassoResult([OTHER.id], ON_OTHER);
    await REPLACE['a large LAS that is indexed'](s);
    expect(s.said()).toEqual([]);
    s.saveLasso();
    expect(s.saved()).toEqual({ 'Lasso volume 1': spot('other.las', ON_OTHER) });
  });

  for (const n of [0, 1, 2]) {
    it.each(['cancel', 'fail', 'sample'] as const)(`${n} loaded: a result on the preview is cleared with a sentence on %s`, async (end) => {
      const s = await workScene([OTHER, THIRD].slice(0, n));
      await s.a.open(() => { s.lassoResult(['stream'], ON_BIG); return ending(s, end); }, BYTES, NAME);
      s.saveLasso();
      expect(s.work()).toEqual({});
      expect(s.said().join(' ').split(end === 'sample' ? onPreview(LASSO_CLEARED) : LASSO_CLEARED)).toHaveLength(2);
    });

    it(`${n} loaded: a result on the preview is kept when the index is finished`, async () => {
      const s = await workScene([OTHER, THIRD].slice(0, n));
      await s.a.open(() => { s.lassoResult(['stream'], ON_BIG); }, BYTES, NAME);
      expect(s.said().join(' ')).not.toContain('was cleared');
      s.saveLasso();
      expect(s.saved()).toEqual({ 'Lasso volume 1': spot(NAME, ON_BIG) });
    });
  }
});

describe('a shape being drawn and a note card that are open on a scan that stays', () => {
  /** The scan that stays open, a place on it, and what leaves the scene or comes back beside it. */
  const STAYS: Record<string, () => Promise<[WorkScene, On, V3, () => Promise<unknown>]>> = {
    'when the work held for a loaded layer is placed again': async () => {
      const s = await streamed([OTHER]);
      placeOnOther(s);
      s.a.removeStatic(OTHER.id);
      await s.a.openStatic(NEXT);
      return [s, NEXT.id, ON_NEXT, () => s.a.openStatic(AGAIN)];
    },
    'when the work held for a streamed scan is placed again': async () => {
      const s = await workScene([OTHER]);
      await s.a.open(() => { s.distance('stream', ON_BIG); s.note('stream', ON_BIG); return ending(s, 'cancel'); }, BYTES, NAME);
      return [s, OTHER.id, ON_OTHER, () => s.a.open(() => {}, BYTES, NAME)];
    },
    ...Object.fromEntries((['cancel', 'fail', 'finish', 'sample'] as const).map((end) => [`when a preview with work on it ends with ${end}`, async (): Promise<[WorkScene, On, V3, () => Promise<unknown>]> => {
      const s = await workScene([OTHER]);
      return [s, OTHER.id, ON_OTHER, () => s.a.open(() => { s.distance('stream', ON_BIG); s.note('stream', ON_BIG); between.splice(0).forEach((f) => { f(); }); return ending(s, end); }, BYTES, NAME)];
    }])),
    'when the only other layer is removed beside a streamed scan': async () => {
      const s = await streamed([OTHER]);
      placeOnOther(s);
      return [s, 'stream', ON_BIG, async () => { s.a.removeStatic(OTHER.id); }];
    },
  };
  /** Done once the work on the preview is placed. */
  const between: (() => void)[] = [];
  /** Begins at once, or on the preview after the work on it is placed. */
  const begin = async (what: string, start: () => void, then: () => Promise<unknown>): Promise<void> => {
    if (what.startsWith('when a preview')) between.push(start); else start();
    await then();
    await settled();
  };

  it.each(Object.keys(STAYS))('%s: the shape goes on', async (what) => {
    const [s, on, at, then] = await STAYS[what]!();
    await begin(what, () => { s.begin(on, [at]); }, then);
    expect(s.said().join(' ')).not.toContain('cleared');
    expect(s.measure.draftPointCount).toBe(1);
    s.click(on, step(at, 5));
    s.measure.finishCurrent();
    expect(s.saved()['Polyline 1']).toBe(spot(s.nameOf(on), at));
    expect(s.find('Polyline 1')!.points).toHaveLength(2);
  });

  it.each(Object.keys(STAYS))('%s: the card stays open, or its note is saved on its scan', async (what) => {
    const [s, on, at, then] = await STAYS[what]!();
    await begin(what, () => { s.card(on, at); }, then);
    if (s.cardOpen()) s.saveCard();
    const notes = s.annotate.getAnnotations().filter((a) => a.type === 'warning');
    expect(notes.map(({ id }) => s.saved(undefined, 'id')[id])).toEqual([spot(s.nameOf(on), at)]);
  });
});

describe('the question before a stream is replaced beside a loaded layer', () => {
  it.each(REPLACES)('by %s: the class edits and the open card of the layer are not named, since both stay', async (way) => {
    for (const work of [true, false]) {
      const s = await streamed([OTHER]);
      s.edited.push('other.las');
      s.card(OTHER.id, ON_OTHER);
      if (work) s.distance('stream', ON_BIG);
      await REPLACE[way](s);
      expect(s.asked).toEqual(work ? [expect.stringContaining('discards 1 measurement.')] : []);
      expect(s.cardOpen()).toBe(true);
      s.saveCard();
      expect(s.saved()).toEqual({ [s.annotate.getAnnotations()[0]!.title]: spot('other.las', ON_OTHER) });
    }
  });

  it.each(REPLACES)('by %s: the open card of the stream is named, and its Save adds no note afterwards', async (way) => {
    const s = await streamed([OTHER]);
    s.card('stream', ON_BIG);
    await REPLACE[way](s);
    expect(s.asked).toEqual([expect.stringContaining('discards an unsaved annotation edit.')]);
    if (s.cardOpen()) s.saveCard();
    expect(s.work()).toEqual({});
  });
});

describe('the work of a removed layer when the stream that stayed is replaced', () => {
  const OWN_FILE = 'the file of the removed layer';
  const WAYS = { ...REPLACE, [OWN_FILE]: async (s: WorkScene) => { await s.a.openStatic(AGAIN); await settled(); } };
  type Way = keyof typeof REPLACE | typeof OWN_FILE;
  const each = Object.keys(WAYS) as Way[];
  const LISTED = { 'Distance 1': 'other.las', Crack: 'other.las' };
  const AT_HOME = { 'Distance 1': spot('other.las', ON_OTHER), Crack: spot('other.las', ON_OTHER) };
  /** `n` layers are loaded beside big.las and work is placed on the first one and on the stream; then that layer is removed. Its work is held when it was the only one, and stays listed beside another. */
  const removed = async (n: number, opts: WorkSceneOptions = {}, onStream = true): Promise<WorkScene> => {
    const s = await streamed([OTHER, THIRD].slice(0, n), opts);
    s.distance(OTHER.id, ON_OTHER);
    s.note(OTHER.id, ON_OTHER);
    s.view(OTHER.id, ON_OTHER, 'North');
    if (onStream) { s.distance('stream', ON_BIG); s.note('stream', ON_BIG, 'Kerb'); }
    s.a.removeStatic(OTHER.id);
    expect(Object.keys(s.held())).toHaveLength(n === 1 ? 3 : 0);
    return s;
  };
  /** The removed layer's work after another file took the place of the stream: held or listed as before, and at home once its file is open. */
  const expectKept = async (s: WorkScene, n: number, way: Way): Promise<void> => {
    if (way !== OWN_FILE) {
      expect(s.work()).toEqual(n === 1 ? {} : LISTED);
      expect(Object.keys(s.views())).toEqual(n === 1 ? [] : ['North']);
      // A listed item of a scan that is not open has no frame to be saved in, and a stream alone leaves held work out.
      expect(s.saved()).toEqual(n === 1 && way !== 'a large LAS that is indexed' ? AT_HOME : {});
      await s.a.openStatic(AGAIN);
      await settled();
    }
    expect([s.saved(), s.savedViews(), s.held()]).toEqual([AT_HOME, VIEW_AT_HOME, {}]);
  };

  for (const n of [1, 2]) {
    it.each(each)(`${n} loaded, by %s: only the work on the stream is counted and removed`, async (way) => {
      const s = await removed(n);
      await WAYS[way](s);
      expect(s.asked).toEqual([expect.stringContaining('discards 1 measurement, 1 annotation.')]);
      await expectKept(s, n, way);
    });

    it.each(each)(`${n} loaded, by %s: nothing is asked when the stream has no work`, async (way) => {
      const s = await removed(n, {}, false);
      await WAYS[way](s);
      expect(s.asked).toEqual([]);
      await expectKept(s, n, way);
    });

    it.each(each)(`${n} loaded, by %s, after Save session first: the session holds the work on the stream, and the rest stays`, async (way) => {
      const s = await removed(n, { choice: 'alternate' });
      await WAYS[way](s);
      expect(s.saved(s.saves[0])).toEqual({ 'Distance 2': spot(NAME, ON_BIG), Kerb: spot(NAME, ON_BIG) });
      await expectKept(s, n, way);
    });
  }

  it('a view saved on the stream goes with it, and its count is in the question', async () => {
    const s = await removed(1);
    s.view('stream', ON_BIG, 'South');
    await s.a.openStatic(NEXT);
    await settled();
    expect(s.asked).toEqual([expect.stringContaining('discards 1 measurement, 1 annotation, 1 saved view.')]);
    expect([s.views(), s.savedViews()]).toEqual([{}, VIEW_AT_HOME]);
  });

  it('files attached to a note of the removed layer are not named in the question', async () => {
    const s = await removed(2);
    const seen: unknown[] = [];
    const guard = s.a.deps.replaceGuard!;
    s.annotate.attachments.put(REF, PHOTO);
    s.annotate.update(s.annotate.getAnnotations().find((a) => a.title === 'Crack')!.id, { attachments: [REF] });
    s.a.deps.replaceGuard = async (r) => { seen.push(r.scope!({ measurements: 2, annotations: 2, views: 1, classEdits: false, results: 0, attachedFiles: 1 })); return guard(r); };
    await s.a.openStatic(NEXT);
    await settled();
    expect(seen).toEqual([{ measurements: 1, annotations: 1, views: 0, classEdits: false, results: 0, attachedFiles: 0 }]);
  });

  it('Cancel keeps the stream and all of the work', async () => {
    const s = await removed(1, { choice: 'cancel' });
    const before = [s.work(), s.held()];
    await s.a.openStatic(AGAIN);
    await settled();
    expect(s.a.viewer.streamingCloud).not.toBeNull();
    expect([s.work(), s.held()]).toEqual(before);
  });

  it('work of an earlier stream that stayed after its replace goes with the next one', async () => {
    const s = await streamed([OTHER]);
    s.distance('stream', ON_BIG);
    await REPLACE['a large LAS that is indexed'](s, () => { s.distance('stream', ON_BIG); });
    expect(s.work()).toEqual({ 'Distance 2': NAME });
    s.asked.length = 0;
    await s.a.openStatic(NEXT);
    await settled();
    expect(s.work()).toEqual(s.asked.length > 0 ? {} : { 'Distance 2': NAME });
  });

  it('work of an earlier stream that stayed after its replace is held when the last layer is removed', async () => {
    const s = await streamed([OTHER]);
    s.distance('stream', ON_BIG);
    await REPLACE['a large LAS that is indexed'](s, () => { s.distance('stream', ON_BIG); });
    s.said();
    s.a.removeStatic(OTHER.id);
    expect([s.work(), s.saved(), s.held()]).toEqual([{}, {}, { 'Distance 2': spot(NAME, ON_BIG) }]);
    await s.a.open(() => {}, BYTES, NAME);
    expect(s.saved()).toEqual({ 'Distance 2': spot(NAME, ON_BIG) });
  });
});

describe('every way a scan leaves the scene', () => {
  /** A measurement, a note or a saved view, by its id or the name of the view. */
  interface Placed { readonly id: string; readonly kind: 'measurement' | 'annotation' | 'saved view'; readonly file: string; readonly at: V3 }
  const PLACE: Record<string, V3> = { [OTHER.id]: ON_OTHER, [THIRD.id]: ON_THIRD, stream: ON_BIG };
  const AFTER: StaticLayer = { id: 's8', name: 'after.las', origin: [400700, 5200700, 25] };
  let seen = 0;
  /**
   * A distance, a lasso volume, a note and a saved view on the scan, and the note the terrain inspection adds to the scan it ran on.
   * A lasso volume over loaded points and a terrain note are work of the active layer, and a stream is inspected only when it is open alone.
   */
  const place = (s: WorkScene, on: On): Placed[] => {
    const at = PLACE[on]!, file = s.nameOf(on), view = `Seen ${++seen}`;
    if (on !== 'stream') s.a.deps.scans.setActive(on);
    const measurements = [s.distance(on, at), s.lasso(on, at, on === 'stream')], annotations = [s.note(on, at)];
    if (on !== 'stream' || s.a.viewer.clouds().length === 0) annotations.push(s.finding(on, at));
    s.view(on, at, view);
    return [...measurements.map((id) => ({ id, kind: 'measurement' as const, file, at })), ...annotations.map((id) => ({ id, kind: 'annotation' as const, file, at })), { id: view, kind: 'saved view', file, at }];
  };
  /**
   * Each item that is in the scene or held names its own scan and is at its place, and a session holds it for no other.
   * Returns the items that are in neither.
   */
  const checkWork = (s: WorkScene, placed: readonly Placed[]): Placed[] => {
    s.learn();
    const named = new Map([...s.measure.getMeasurements(), ...s.annotate.getAnnotations()].map((x) => [x.id, s.named(x)]));
    const open = [...s.a.viewer.clouds(), ...(s.a.viewer.streamingCloud ? ['stream'] : [])].map((on) => s.nameOf(on));
    const waits = s.held('id'), views = s.views(), saved = { ...s.saved(undefined, 'id'), ...s.savedViews() };
    return placed.filter(({ id, file, at }) => {
      const x = named.get(id), v = views[id], h = waits[id];
      // Work that names no scan is read as work of the one that is open.
      if (x) expect(open.length === 1 && open[0] === file ? [file, 'no scan'] : [file]).toContain(x);
      for (const place of [v, h, saved[id]]) if (place !== undefined) expect(place).toBe(spot(file, at));
      return x === undefined && v === undefined && h === undefined;
    });
  };
  /** The same once another file is open. */
  const andBesideTheNext = async (s: WorkScene, placed: readonly Placed[]): Promise<void> => {
    await s.a.openStatic(AFTER);
    await settled();
    checkWork(s, placed);
  };

  for (const n of [0, 1, 2]) {
    const statics = [OTHER, THIRD].slice(0, n);
    for (const way of [...REPLACES, 'copc', 'ept', 'tileset'] as const) for (const choice of ['confirm', 'alternate'] as const) {
      it(`${n} loaded, the stream is replaced by ${way}, after ${choice === 'confirm' ? 'Replace' : 'Save session first'}`, async () => {
        const s = await streamed(statics, { choice });
        const placed = [...statics.map((l) => l.id), 'stream'].flatMap((on) => place(s, on));
        await (way in REPLACE ? REPLACE[way as Replace](s) : streamedOpens(s)[way as 'copc']());
        // The loaded layers stay beside a file that takes the place of the stream alone, and so do all saved views.
        const onStream = way in REPLACE && n > 0;
        const gone = onStream ? placed.filter((p) => p.file === NAME && p.kind !== 'saved view') : placed;
        expect(checkWork(s, placed)).toEqual(gone);
        const counted = (['measurement', 'annotation', 'saved view'] as const).flatMap((kind) => {
          const k = gone.filter((p) => p.kind === kind).length;
          return k > 0 ? [`${k} ${kind}${k === 1 ? '' : 's'}`] : [];
        });
        expect(s.asked).toEqual([expect.stringContaining(`discards ${counted.join(', ')}.`)]);
        if (choice === 'alternate') {
          const saved = { ...s.saved(s.saves[0], 'id'), ...s.savedViews(s.saves[0]) };
          expect(saved).toEqual(Object.fromEntries(placed.map((p) => [p.id, spot(p.file, p.at)])));
        }
        await andBesideTheNext(s, placed);
      });
    }

    for (const end of ['finish', 'sample', 'cancel', 'fail'] as const) {
      it(`${n} loaded, the preview ends with ${end}`, async () => {
        const s = await workScene(statics);
        const placed = statics.flatMap((l) => place(s, l.id));
        await s.a.open(() => { placed.push(...place(s, 'stream')); return ending(s, end); }, BYTES, NAME);
        expect(checkWork(s, placed)).toEqual([]);
        expect(s.asked).toEqual([]);
        await andBesideTheNext(s, placed);
      });
    }

    if (n > 0) {
      it.each(['a stream', 'a preview whose index is built', 'a preview that ends with Cancel', ...(n > 1 ? ['no stream'] : [])])(`${n} loaded beside %s, the first layer is removed`, async (beside) => {
        const s = beside === 'a stream' ? await streamed(statics) : await workScene(statics);
        const placed = statics.flatMap((l) => place(s, l.id));
        const remove = (): void => { s.a.removeStatic(OTHER.id); };
        if (beside === 'a stream') placed.push(...place(s, 'stream'));
        if (beside.startsWith('a preview')) {
          await s.a.open(() => {
            placed.push(...place(s, 'stream'));
            remove();
            // The terrain inspection runs on the preview once no layer is loaded.
            placed.push(...place(s, 'stream'));
            return ending(s, beside.endsWith('Cancel') ? 'cancel' : 'finish');
          }, BYTES, NAME);
        } else remove();
        expect(checkWork(s, placed)).toEqual([]);
        await andBesideTheNext(s, placed);
        // Its own file takes the work of the removed layer back, for the next session too.
        await s.a.openStatic(AGAIN);
        await settled();
        expect(checkWork(s, placed).filter((p) => p.file === OTHER.name)).toEqual([]);
        const saved = { ...s.saved(undefined, 'id'), ...s.savedViews() };
        for (const { id, file, at } of placed) if (file === OTHER.name) expect(saved[id]).toBe(spot(file, at));
      });

      it(`${n} loaded, every scan is closed after the first layer is removed beside a stream`, async () => {
        const s = await streamed(statics);
        const placed = [...statics.map((l) => l.id), 'stream'].flatMap((on) => place(s, on));
        s.a.removeStatic(OTHER.id);
        // Close scan asks about all work in the scene, and the held work stays.
        const inScene = checkWork(s, placed).concat(placed.filter((p) => s.held('id')[p.id] === undefined));
        s.a.closeScan(true);
        expect(checkWork(s, placed)).toEqual(inScene);
        expect(inScene.some((p) => p.file === OTHER.name)).toBe(n > 1);
        await andBesideTheNext(s, placed);
      });
    }
  }
});

describe('a session is imported after one of several loaded layers was removed', () => {
  it.each(['alone', 'beside a stream'])('%s: the question and the message name the work that no session holds', async (where) => {
    const layers = [OTHER, THIRD, NEXT];
    const s = where === 'alone' ? await workScene(layers) : await streamed(layers);
    s.note(OTHER.id, ON_OTHER, 'Removed 1');
    s.note(OTHER.id, step(ON_OTHER, 1), 'Removed 2');
    s.note(THIRD.id, ON_THIRD, 'Stays');
    const file = sessionFile(s.a.save(true));
    s.note(NEXT.id, ON_NEXT, 'Later');
    s.a.removeStatic(OTHER.id);
    s.a.toasts.length = 0;
    await s.a.deps.importSession(file, {});
    await settled();
    expect(s.asked).toEqual([expect.stringContaining('replaces 4 annotations in the viewer.')]);
    expect(s.asked[0]).toContain('2 items are on a scan that is not open. The session file does not hold them.');
    expect(s.said()).toContain('The replaced work is kept for recovery in this browser, without 2 items on a scan that is not open.');
  });

  it('with every scan open nothing is added to them', async () => {
    const s = await workScene([OTHER, THIRD]);
    s.note(OTHER.id, ON_OTHER, 'One');
    const file = sessionFile(s.a.save(true));
    s.note(THIRD.id, ON_THIRD, 'Two');
    await s.a.deps.importSession(file, {});
    await settled();
    expect(s.asked[0]).not.toContain('not open');
    expect(s.said()).toContain(KEPT);
  });
});
