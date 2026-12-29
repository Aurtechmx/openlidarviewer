/**
 * recoveryEntriesV072.test.ts: work that version 0.7.2 stored for recovery is
 * matched, offered and put back at its place.
 *
 * `fixtures/recovery/journal-0.7.2.json` holds the journals of six browsers,
 * written by the open, save, import and journal code of that version for the
 * files this test opens. A key in them names no page visit, and a stored item
 * names no scan while one scan is open.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import type { RecoveryEntry } from '../src/app/recovery/recoveryJournal';
import { fileSourceFingerprint } from '../src/io/sourceFingerprint';
import { add, fileBytes, OTHER, savedAt, useSessionScenes, viewsAt, type StaticLayer, type V3 } from './support/sessionScenes';
import { browser, drawnFrom, openAs, openLayer, placedAt, RESTORE, survey, SURVEY, unsigned, visit, type Browser, type Form, type Visit } from './support/recoveryVisits';

useSessionScenes();
/** One day after the entries were stored. */
beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 2, now: new Date('2026-12-21T10:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const STORED = JSON.parse(readFileSync(new URL('./fixtures/recovery/journal-0.7.2.json', import.meta.url), 'utf8')) as Record<string, RecoveryEntry[]>;

/** A browser with the journal `what` in its storage. */
function storedBy072(what: string): Browser {
  const b = browser();
  b.disk.set('olv:recovery:journal', JSON.stringify(STORED[what]!));
  return b;
}

const FILE = survey();
const AT: V3 = [400012.125, 5200034.5, 57.25];
const layer = (id: string, name: string, origin: V3): StaticLayer => ({ id, name, origin, bytes: unsigned(fileBytes({ name, origin })) });
const [ONE, TWO] = [layer('s1', OTHER.name, OTHER.origin), layer('s3', 'third.las', [401200, 5198500, 30])];
const ON_OTHER = add(ONE.origin, [10, 20, 4]);
const ON_THIRD = add(TWO.origin, [10, 20, 4]);

/** Where the first point of each of `ids` is, in survey coordinates, read through the scan it names. */
const at = (v: Visit, ...ids: string[]): V3[] => ids.map((id) => savedAt(v.a.save(true), id)[0]!);

it('the entries name the content of the files that are opened here', async () => {
  for (const [what, bytes] of [['survey.las in full', FILE], ['survey.las as a sample', FILE], ['third.las, with work held for other.las', TWO.bytes!]] as const) {
    expect(STORED[what]![0]!.summary.contentFingerprint, what).toBe(await fileSourceFingerprint(new File([bytes], 'x.las')));
  }
});

describe.each(['survey.las in full', 'survey.las as a sample'])('three copies of work on %s', (what) => {
  it.each<Form>(['a full scan', 'a sample'])('are offered newest first on %s, each once, and put back at their places', async (form) => {
    const b = storedBy072(what);
    const q = await openAs(b, form, FILE);
    const placed: Record<string, V3>[] = [];
    while (q.offered() && placed.length < 6) {
      await q.click(RESTORE);
      placed.push(placedAt(q.a));
      await q.edit();
    }
    expect(placed).toEqual([{ m2: add(AT, [1, 0, 0]) }, { m3: add(AT, [2, 0, 0]) }, { m1: AT, n1: AT, 'View 1': AT }]);
    expect(viewsAt(q.a, drawnFrom(q.a))).toEqual([[AT, add(AT, [5, 0, 20])]]);
    expect(q.stored()).toEqual([`${SURVEY}: m1 n1 View 1`, `${SURVEY} (kept): m3`, `${SURVEY} (kept): m2`]);
    q.crash();
    expect((await (await openAs(b, form, FILE)).restoreAll()).map((o) => o.ids)).toEqual([['m1', 'n1'], ['m3'], ['m2']]);
  });

  it.each<Form>(['a full scan', 'a sample'])('and one stored twice is offered once on %s', async (form) => {
    const q = await openAs(storedBy072(`${what}, stored twice`), form, FILE);
    expect(q.stored()).toEqual([`${SURVEY} (kept): m1 n1 View 1`, `${SURVEY} (kept): m1 n1 View 1`]);
    expect((await q.restoreAll()).map((o) => o.ids)).toEqual([['m1', 'n1']]);
    expect([placedAt(q.a), q.stored()]).toEqual([{ m1: AT, n1: AT, 'View 1': AT }, [`${SURVEY}: m1 n1 View 1`]]);
  });
});

describe('a copy of work on two scans', () => {
  const BOTH = 'other.las and third.las';

  it('is put back with both open, each item on its scan', async () => {
    const q = await visit(storedBy072(BOTH), { statics: [TWO, ONE] });
    expect((await q.restoreAll()).map((o) => o.ids)).toEqual([['k1', 'm1', 'n1']]);
    expect(at(q, 'k1', 'm1', 'n1')).toEqual([ON_THIRD, ON_OTHER, ON_OTHER]);
    expect(q.stored()).toEqual([expect.stringMatching(/^(other|third)\.las: k1 m1 n1$/)]);
  });

  it('is put back on the one that is open, and the rest waits for the other', async () => {
    const q = await visit(storedBy072(BOTH), { statics: [ONE] });
    await q.click(RESTORE);
    expect([q.ids(), q.heldIds()]).toEqual([['m1', 'n1'], ['k1']]);
    await q.edit();
    await openLayer(q, TWO);
    expect([q.ids().sort(), q.heldIds()]).toEqual([['k1', 'm1', 'n1'], []]);
    expect(at(q, 'k1', 'm1', 'n1')).toEqual([ON_THIRD, ON_OTHER, ON_OTHER]);
  });

  it('kept for a scan that was not open is offered when that scan opens, and goes once it is back', async () => {
    const q = await visit(storedBy072('third.las, with work held for other.las'), { statics: [ONE] });
    expect(q.notice()).toContain(`This scan matches session work kept for it: 1 measurement, 1 annotation on ${ONE.name}`);
    await q.click(RESTORE);
    expect(at(q, 'm1', 'n1')).toEqual([ON_OTHER, ON_OTHER]);
    await q.edit();
    expect([q.offered(), q.stored()]).toEqual([false, [`${ONE.name}: m1 n1`, 'third.las (kept): k1 m1 n1']]);
    // The session of the page of third.las holds its own measurement and the two that waited.
    await openLayer(q, TWO);
    await q.restoreAll();
    expect(at(q, 'k1', 'm1', 'n1')).toEqual([ON_THIRD, ON_OTHER, ON_OTHER]);
  });
});
