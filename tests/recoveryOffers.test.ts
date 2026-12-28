/**
 * recoveryOffers.test.ts: which saved work the recovery notice offers in one
 * visit, in which order, and what stays stored after each restore. Every page
 * runs the app's own open, save, import, held-work and recovery code over one
 * browser's storage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import type { MeasureController } from '../src/render/measure/MeasureController';
import type { Measurement } from '../src/render/measure/types';
import { add, NAME, OTHER, REF, savedAt, sessionFile, settled, sub, useSessionScenes, type StaticLayer, type V3 } from './support/sessionScenes';
import { browser, COPC_NAME, drawnFrom, EPT_NAME, look, measure, note, openAddress, openLayer, RESTORE, visit, type Browser, type Visit, type VisitOptions } from './support/recoveryVisits';

useSessionScenes();
beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 2 }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const THIRD: StaticLayer = { id: 's3', name: 'third.las', origin: [401200, 5198500, 30] };
const FOURTH: StaticLayer = { id: 's4', name: 'fourth.las', origin: [402300, 5199500, 20] };
const KEPT = 'The replaced work is kept for recovery in this browser.';

/** A scan a page opens alone, and a place on it. */
interface Scan { readonly name: string; readonly at: V3; readonly open: (v: Visit) => Promise<void> }
const LOADED: Scan = { name: OTHER.name, at: [399010, 5199020, 14], open: (v) => openLayer(v) };
const LARGE: Scan = { name: NAME, at: [400110, 5200120, 60], open: async (v) => { await v.a.open(() => {}); await settled(); } };

/** A page with `scan` open. Replace is the answer to each question. */
async function pageOn(b: Browser, scan: Scan, opts: VisitOptions = {}): Promise<Visit> {
  const v = await visit(b, { hashes: true, answer: () => 'confirm', ...opts });
  await scan.open(v);
  return v;
}

/** One page for each of `ids`, with that measurement on `scan`, closed without a restore. */
async function visitsWith(b: Browser, scan: Scan, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    const p = await pageOn(b, scan);
    measure(p.a, id, scan.at);
    await p.edit();
    p.crash();
  }
}

const THIRD_ALONE: Scan = { name: THIRD.name, at: [401210, 5198520, 34], open: (v) => openLayer(v, THIRD) };
const FOURTH_ALONE: Scan = { name: FOURTH.name, at: [402310, 5199520, 24], open: (v) => openLayer(v, FOURTH) };

/**
 * A session file saved in another browser with the scans `open`, each
 * measurement of `on` on its scan, and with `view` a saved view of the first.
 */
async function sessionOver(open: StaticLayer[], on: ReadonlyArray<readonly [id: string, scan: StaticLayer]>, more: Partial<Measurement> = {}, view = false): Promise<File> {
  const p = await visit(browser(), { statics: open });
  for (const [id, scan] of on) measure(p.a, id, add(scan.origin, [10, 20, 4]), more, scan.id);
  if (view) {
    const target = sub(add(open[0]!.origin, [10, 20, 4]), p.a.sceneOrigin());
    p.a.viewer.pose = { target, position: add(target, [5, 0, 20]) };
    p.a.saveView();
  }
  const doc = p.a.save(true);
  p.crash();
  return sessionFile(doc);
}

/** A session file saved with two scans open and the measurement `id` on the first. */
const sessionOnTwo = (id: string, more: Partial<Measurement> = {}): Promise<File> => sessionOver([OTHER, THIRD], [[id, OTHER]], more);

/** Where the measurement `id` starts, in survey coordinates, drawn from the scan it names. */
function at(v: Visit, id: string): V3 {
  const [p] = savedAt(v.a.save(true), id);
  return p!.map((c) => Math.round(c * 1000) / 1000) as V3;
}

const idsAfter = async (v: Visit): Promise<string[][]> => (await v.restoreAll()).map((o) => o.ids);
const count = (list: readonly string[], text: string): number => list.filter((x) => x.includes(text)).length;

describe('saved work of several visits on one scan', () => {
  it.each([['a loaded LAS', LOADED], ['a large LAS', LARGE]] as const)('on %s each copy is offered once, newest first, and the replaced work waits for the next visit', async (_kind, scan) => {
    const b = browser();
    await visitsWith(b, scan, ['m1', 'm2', 'm3']);
    const q = await pageOn(b, scan);
    expect(await idsAfter(q)).toEqual([['m3'], ['m2'], ['m1']]);
    expect(count(q.a.toasts, KEPT)).toBe(2);
    expect(q.stored()).toEqual([`${scan.name}: m1`, `${scan.name} (kept): m2`, `${scan.name} (kept): m3`]);
    q.crash();
    const r = await pageOn(b, scan);
    expect(await idsAfter(r)).toEqual([['m1'], ['m2'], ['m3']]);
  });

  it.each([['beside another scan', true], ['alone, and beside another scan at the next visit', false]] as const)('work that a Replace stored again, on a scan open %s, is offered once', async (_what, beside) => {
    const b = browser();
    const p = await visit(b, { hashes: true, answer: () => 'confirm', statics: beside ? [OTHER, THIRD] : [THIRD] });
    measure(p.a, 'm', THIRD_ALONE.at, {}, THIRD.id);
    await p.edit();
    await openAddress(p, 'copc');
    // The page goes away before a write follows the open.
    expect(p.stored()).toEqual(expect.arrayContaining([expect.stringContaining('(kept): m'), expect.stringMatching(/las: m$/)]));
    p.crash();
    const q = await pageOn(b, LOADED);
    await openLayer(q, THIRD);
    expect([await idsAfter(q), q.asked]).toEqual([[['m']], []]);
    expect(q.stored()).toEqual([`${THIRD.name}: m`]);
  });

  it('Cancel at the question about the open work keeps the page as it is and the offer on screen', async () => {
    const b = browser();
    await visitsWith(b, LOADED, ['m1', 'm2']);
    let answer: 'confirm' | 'cancel' = 'cancel';
    const q = await pageOn(b, LOADED, { answer: () => answer });
    await q.click(RESTORE);
    await q.edit();
    const offer = q.notice();
    await q.click(RESTORE);
    expect([q.ids(), q.notice(), q.asked]).toEqual([['m2'], offer, [expect.stringContaining('replaces 1 measurement in the viewer')]]);
    expect(q.stored()).toEqual([`${OTHER.name}: m2`, `${OTHER.name}: m1`]);
    answer = 'confirm';
    expect(await idsAfter(q)).toEqual([['m1']]);
    expect(q.stored()).toEqual([`${OTHER.name}: m1`, `${OTHER.name} (kept): m2`]);
  });

  it('work a restore replaced is offered in the same visit once another scan opens', async () => {
    const b = browser();
    await visitsWith(b, LOADED, ['m1', 'm2']);
    const q = await pageOn(b, LOADED);
    expect(await idsAfter(q)).toEqual([['m2'], ['m1']]);
    await openLayer(q, THIRD);
    expect(q.notice()).toContain(`This file matches your unsaved work: 1 measurement on ${OTHER.name}`);
    await q.click(RESTORE);
    expect(q.ids()).toEqual(['m2']);
  });

  it('Discard this work deletes one copy and offers the next one; Clear all saved work deletes those set aside too', async () => {
    const b = browser();
    await visitsWith(b, LOADED, ['m1', 'm2', 'm3']);
    const q = await pageOn(b, LOADED);
    await q.click(RESTORE);
    await q.edit();
    await q.click('Discard this work');
    expect(q.stored()).toEqual([`${OTHER.name}: m3`, `${OTHER.name}: m1`]);
    await q.click(RESTORE);
    await q.edit();
    expect([q.ids(), q.offered(), q.stored()]).toEqual([['m1'], false, [`${OTHER.name}: m1`, `${OTHER.name} (kept): m3`]]);
    await openLayer(q, THIRD);
    await q.click('Clear all saved work');
    expect(q.stored()).toEqual([]);
  });

  it('work on the preview of a large LAS that a restore replaces is offered once that file is open', async () => {
    const b = browser();
    await visitsWith(b, LOADED, ['m1']);
    const q = await pageOn(b, LOADED);
    const during: unknown[] = [];
    await q.a.open(async () => {
      measure(q.a, 'm2', LARGE.at);
      await q.edit();
      await q.click(RESTORE);
      during.push(q.ids(), q.offered(), count(q.a.toasts, KEPT));
      await q.edit();
      during.push(q.offered());
    });
    await settled();
    expect(during).toEqual([['m1'], false, 1, false]);
    expect(q.notice()).toContain(`This scan matches session work kept for it: 1 measurement on ${NAME}`);
    await q.click(RESTORE);
    expect([q.ids(), q.heldIds()]).toEqual([['m1', 'm2'], []]);
  });

  it('session work that waits for another scan and that a restore replaces is offered once that scan opens', async () => {
    const file = await sessionOnTwo('k');
    const b = browser();
    await visitsWith(b, LARGE, ['m1']);
    const q = await pageOn(b, THIRD_ALONE);
    await q.a.deps.importSession(file);
    await settled();
    q.a.removeStatic(THIRD.id);
    await LARGE.open(q);
    measure(q.a, 'm2', LARGE.at);
    await q.edit();
    expect([q.ids(), q.heldIds(), q.stored()]).toEqual([['m2'], ['k'], [`${NAME}: m2`, `${OTHER.name} (held): k`, `${NAME}: m1`]]);
    await q.click(RESTORE);
    await q.edit();
    expect(q.asked).toEqual([expect.stringContaining(`replaces 1 measurement in the viewer, and 1 measurement waiting for “${OTHER.name}”`)]);
    expect([q.ids(), q.heldIds(), count(q.a.toasts, KEPT), q.offered()]).toEqual([['m1'], [], 1, false]);
    expect(q.stored()).toEqual([`${NAME}: m1`, `${NAME} (kept): m2`, `${OTHER.name} (held): k`]);
    await openLayer(q);
    expect(q.notice()).toContain(`This scan matches session work kept for it: 1 measurement on ${OTHER.name}`);
    await q.click(RESTORE);
    expect(q.ids()).toContain('k');
  });

  it('so are saved views alone that wait for another scan while a large LAS is open alone', async () => {
    const file = await sessionOver([OTHER, THIRD], [], {}, true);
    const b = browser();
    await visitsWith(b, LARGE, ['m1']);
    const q = await pageOn(b, THIRD_ALONE);
    await q.a.deps.importSession(file);
    await settled();
    q.a.removeStatic(THIRD.id);
    await LARGE.open(q);
    await q.click(RESTORE);
    await q.edit();
    expect([q.asked, q.heldIds(), count(q.a.toasts, KEPT)]).toEqual([[expect.stringContaining(`replaces 1 saved view waiting for “${OTHER.name}”`)], [], 1]);
    expect(q.stored()).toEqual([`${NAME}: m1`, `${OTHER.name} (held): View 1`]);
    await openLayer(q);
    await q.click(RESTORE);
    expect(q.a.views().map((v) => v.name)).toEqual(['View 1']);
  });
});

describe('work on a scan, and a second scan opened beside it', () => {
  /** A page with `m`, `n` and a view on other.las, stored while that is the only scan. */
  async function onOne(b: Browser): Promise<Visit> {
    const p = await pageOn(b, LOADED);
    measure(p.a, 'm', LOADED.at);
    note(p.a, 'n', LOADED.at);
    look(p.a, LOADED.at);
    await p.edit();
    return p;
  }

  it.each([['a loaded LAS', THIRD_ALONE], ['a large LAS', LARGE]] as const)('is stored once with its saved view after %s opens, and what is deleted then is not offered at the next visit', async (_kind, second) => {
    const b = browser();
    const p = await onOne(b);
    await second.open(p);
    await p.edit();
    expect(p.stored()).toEqual([`${second.name}: m n View 1`]);
    p.a.work.measure.loadMeasurements([]);
    await p.edit();
    expect(p.stored()).toEqual([`${second.name}: n View 1`]);
    p.crash();
    const q = await pageOn(b, LOADED);
    expect(q.offered()).toBe(false);
    await second.open(q);
    expect([await idsAfter(q), q.a.views().length, q.asked]).toEqual([[['n']], 1, []]);
  });

  it('is stored once when a view that waited for the second scan gets a number in the list', async () => {
    const file = await sessionOver([THIRD, OTHER], [], {}, true);
    const p = await pageOn(browser(), LOADED);
    await p.a.deps.importSession(file);
    await settled();
    measure(p.a, 'm', LOADED.at);
    look(p.a, LOADED.at);
    await p.edit();
    expect(p.stored()).toEqual([`${OTHER.name}: m View 1 View 1`, `${THIRD.name} (held): View 1`]);
    await openLayer(p, THIRD);
    await p.edit();
    expect(p.stored()).toEqual([`${THIRD.name}: m View 1 View 1 (2)`]);
  });

  it.each([['is stored once', false], ['stays stored under both when some of it is on that scan', true]] as const)('%s after the second scan is removed again', async (_what, onIt) => {
    const p = await onOne(browser());
    await openLayer(p, THIRD);
    if (onIt) measure(p.a, 'k', THIRD_ALONE.at, {}, THIRD.id);
    await p.edit();
    p.a.removeStatic(THIRD.id);
    await p.edit();
    expect(p.stored()).toEqual([`${OTHER.name}: m n View 1`, ...(onIt ? [`${THIRD.name}: m k n View 1`] : [])]);
  });
});

describe('session work kept for a scan, and the same work in the copy of that scan', () => {
  /** The items in the session the page saves. */
  const saved = (v: Visit): string[] => { const d = v.a.save(true); return [...d.measurements, ...d.annotations].map((x) => x.id); };
  const WAITS = 'still waiting for another scan';

  /** `m`, and a view with `view`, placed while big.las indexed, other.las open beside it with `beside`, and the page closed as soon as that ended. */
  async function closedAfterTheIndex(b: Browser, beside: boolean, view: boolean): Promise<void> {
    const p = await visit(b, { hashes: true, answer: () => 'confirm' });
    if (beside) await openLayer(p);
    await p.a.open(async () => {
      measure(p.a, 'm', LARGE.at);
      if (view) look(p.a, LARGE.at);
      await p.edit();
    });
    await settled();
    await p.editAndHide();
    expect(p.stored().filter((x) => x.includes(': m'))).toHaveLength(2);
    p.crash();
  }

  it.each([
    ['other.las open beside it, with a view', true, true], ['other.las open beside it', true, false], ['no other scan, with a view', false, true], ['no other scan', false, false],
  ])('work placed while a large LAS indexed, %s, is put back once and none of it stays held', async (_what, beside, view) => {
    const b = browser();
    await closedAfterTheIndex(b, beside, view);
    for (let i = 0; i < 2; i++) {
      const q = await visit(b, { hashes: true, answer: () => 'confirm' });
      if (beside) await openLayer(q);
      await LARGE.open(q);
      expect(await idsAfter(q)).toEqual([['m']]);
      expect([q.heldIds(), saved(q), q.a.views().length, count(q.a.toasts, WAITS)]).toEqual([[], ['m'], view ? 1 : 0, 0]);
      expect([at(q, 'm'), q.stored()]).toEqual([LARGE.at, [`${NAME}: m${view ? ' View 1' : ''}`]]);
      q.crash();
    }
  });

  /**
   * Leave two copies of work on other.las in the browser: `m`, `n` and a view as
   * stored with other.las open alone, and newer work kept for other.las. The
   * second is the same work after `more`, from a session file of other.las and
   * third.las that was imported with third.las open alone.
   */
  async function twoCopies(b: Browser, more: (p: Visit) => void = () => {}): Promise<void> {
    const place = async (v: Visit): Promise<void> => {
      measure(v.a, 'm', LOADED.at);
      note(v.a, 'n', LOADED.at);
      look(v.a, LOADED.at);
      await v.edit();
    };
    const p = await pageOn(b, LOADED);
    await place(p);
    p.crash();
    const q = await pageOn(browser(), LOADED);
    await place(q);
    await openLayer(q, THIRD);
    more(q);
    const file = sessionFile(q.a.save(true));
    q.crash();
    const r = await holding(b, THIRD_ALONE, file);
    expect(r.heldIds()).toEqual(expect.arrayContaining(['m', 'n', 'View 1']));
    r.crash();
  }

  it('work that all waits for another scan is stored once, its saved view too', async () => {
    const b = browser();
    await twoCopies(b);
    expect((await visit(b)).stored()).toEqual([`${OTHER.name} (held): m n View 1`, `${OTHER.name}: m n View 1`]);
  });

  it('work on a scan that waited for it is put back once, whatever the copy of that scan holds', async () => {
    const b = browser();
    await twoCopies(b);
    for (let i = 0; i < 2; i++) {
      const q = await pageOn(b, LOADED);
      expect(await idsAfter(q)).toEqual([['m', 'n']]);
      expect([q.heldIds(), saved(q), q.a.views().length, count(q.a.toasts, WAITS)]).toEqual([[], ['m', 'n'], 1, 0]);
      expect([at(q, 'm'), at(q, 'n')]).toEqual([LOADED.at, LOADED.at]);
      q.crash();
    }
  });

  /** The name and both ends of `m`, and the text of the note `n`, on other.las open alone. */
  const stateOf = (v: Visit): unknown => {
    const doc = v.a.save(true);
    return [doc.measurements.find((m) => m.id === 'm')!.name, ...savedAt(doc, 'm').map((p) => p.map((c) => Math.round(c * 1000) / 1000)), doc.annotations.find((n) => n.id === 'n')!.note ?? ''];
  };
  const [x, y, z] = LOADED.at;
  const FIRST = ['m', [x, y, z], [x + 3, y + 4, z], ''];
  const LATER = ['west wall', [x, y, z], [x + 4, y + 6, z + 0.5], 'cracked'];
  /** Rename `m`, move its second point and write in the note. */
  function change(v: Visit): void {
    const { measure: ms, annotate } = v.a.work;
    ms.loadMeasurements(ms.getMeasurements().map((m) => ({ ...m, name: 'west wall', points: [m.points[0]!, add(m.points[1]!, [1, 2, 0.5])] })));
    annotate.loadAnnotations(annotate.getAnnotations().map((n) => ({ ...n, note: 'cracked', updatedAt: 2 })));
  }

  it('work changed after its scan was last saved alone comes back in its later state first, never beside the earlier one', async () => {
    const b = browser();
    await twoCopies(b, change);
    const q = await pageOn(b, LOADED);
    await q.click(RESTORE);
    await q.edit();
    expect([stateOf(q), q.ids(), q.heldIds(), q.asked]).toEqual([LATER, ['m', 'n'], [], []]);
    // The earlier copy is offered too, and takes the place of the later work only when the question is answered.
    expect(await idsAfter(q)).toEqual([['m', 'n']]);
    expect([stateOf(q), saved(q), q.heldIds(), q.asked]).toEqual([FIRST, ['m', 'n'], [], [expect.stringContaining('replaces 1 measurement')]]);
    q.crash();
    const r = await pageOn(b, LOADED);
    const seen: unknown[] = [];
    while (r.offered() && seen.length < 4) { await r.click(RESTORE); await r.edit(); seen.push(stateOf(r)); }
    expect(seen).toEqual([FIRST, LATER]);
  });

  /** Delete items, and every saved view with `views`. */
  function remove(v: Visit, ids: readonly string[], views = false): void {
    const { measure: ms, annotate } = v.a.work;
    ms.loadMeasurements(ms.getMeasurements().filter((m) => !ids.includes(m.id)));
    annotate.loadAnnotations(annotate.getAnnotations().filter((n) => !ids.includes(n.id)));
    if (views) v.a.bookmarks.clear();
  }

  it.each([['one item', ['m'], false, ['n']], ['all of it', ['m', 'n'], true, []]] as const)('when the user deletes %s right after the restore, the other copy does not bring it back', async (_what, gone, views, left) => {
    const b = browser();
    await twoCopies(b);
    const q = await pageOn(b, LOADED);
    await q.click(RESTORE);
    remove(q, gone, views);
    await q.edit();
    expect([q.offered(), q.ids()]).toEqual([false, left]);
    await openLayer(q, THIRD);
    await q.restoreAll();
    expect(q.ids()).toEqual(left);
    q.crash();
    const r = await pageOn(b, LOADED);
    await r.restoreAll();
    expect(r.ids()).toEqual(left);
  });

  it('an offer of more work puts back each item it names that the page lacks, one deleted while it was on screen too', async () => {
    const b = browser();
    await twoCopies(b, (p) => measure(p.a, 'k', [399020, 5199030, 14], {}, OTHER.id));
    const q = await pageOn(b, LOADED);
    await q.click(RESTORE);
    await q.edit();
    expect(q.notice()).toContain('This scan matches session work kept for it: 2 measurements, 1 annotation, 1 saved view');
    remove(q, ['m']);
    await q.click(RESTORE);
    await q.edit();
    expect([q.ids().sort(), saved(q).sort(), q.heldIds(), q.a.views().length, q.offered()]).toEqual([['k', 'm', 'n'], ['k', 'm', 'n'], [], 1, false]);
    expect([at(q, 'k'), at(q, 'm')]).toEqual([[399020, 5199030, 14], LOADED.at]);
    expect(count(q.a.toasts, WAITS)).toBe(0);
  });

  it('a copy whose items are all on the page is offered for a saved view the page lacks, and adds that view alone', async () => {
    const b = browser();
    await twoCopies(b, (p) => {
      p.a.deps.scans.setActive(OTHER.id);
      look(p.a, [399030, 5199040, 14]);
      p.a.deps.scans.setActive(THIRD.id);
    });
    const q = await pageOn(b, LOADED);
    await q.click(RESTORE);
    await q.edit();
    expect(q.a.views().map((v) => v.name)).toEqual(['View 1']);
    expect(q.notice()).toContain('This scan matches session work kept for it: 1 measurement, 1 annotation, 2 saved views');
    expect(await idsAfter(q)).toEqual([['m', 'n']]);
    expect([q.a.views().map((v) => v.name), saved(q), q.heldIds()]).toEqual([['View 1', 'View 2'], ['m', 'n'], []]);
    expect(count(q.a.toasts, WAITS)).toBe(0);
    expect(q.stored()).toEqual([`${OTHER.name}: m n View 1 View 2`]);
  });

  /** A page on `scan` alone that imports `file`: the work on scans that are not open is held, and stored. */
  async function holding(b: Browser, scan: Scan, file: File, opts: VisitOptions = {}): Promise<Visit> {
    const p = await pageOn(b, scan, opts);
    await p.a.deps.importSession(file);
    await settled();
    await p.edit();
    return p;
  }

  it('what this page holds for a scan is on the page once after a stored copy puts it back', async () => {
    const two = [OTHER, THIRD];
    const [both, one] = [await sessionOver(two, [['m', OTHER], ['k', OTHER]], {}, true), await sessionOver(two, [['m', OTHER]], {}, true)];
    const b = browser();
    (await holding(b, THIRD_ALONE, both)).crash();
    const q = await holding(b, THIRD_ALONE, one, { hashes: false });
    expect(q.stored().filter((x) => x.includes('(held)'))).toEqual([`${OTHER.name} (held): m View 1`, `${OTHER.name} (held): m k View 1`]);
    // The source question about the work of this page is declined, so it stays held with its scan open.
    q.a.confirm.mockResolvedValueOnce(false);
    await openLayer(q);
    expect([q.ids(), q.heldIds()]).toEqual([[], ['m', 'View 1']]);
    await q.click(RESTORE);
    await q.edit();
    expect([q.ids(), q.heldIds(), q.offered(), q.stored()]).toEqual([['m', 'k'], [], false, [`${OTHER.name}: m k View 1`]]);
    expect([saved(q), q.a.save(true).views.map((v) => v.name)]).toEqual([['m', 'k'], ['View 1']]);
  });

  it('an item on a scan that was closed again stays held beside what a copy puts back, until that scan opens', async () => {
    const all = [OTHER, THIRD, FOURTH];
    const [both, one] = [await sessionOver(all, [['m', OTHER], ['x', THIRD]]), await sessionOver(all, [['m', OTHER]])];
    const b = browser();
    (await holding(b, FOURTH_ALONE, both)).crash();
    const q = await pageOn(b, FOURTH_ALONE);
    await openLayer(q);
    expect(q.offered()).toBe(true);
    await q.a.deps.importSession(one);
    await settled();
    // What is left in the copy waits for third.las, so there is nothing to restore here.
    expect([q.ids(), q.offered()]).toEqual([['m'], false]);
    q.a.removeStatic(OTHER.id);
    await openLayer(q, THIRD);
    await q.click(RESTORE);
    await q.edit();
    // A session leaves the item of a closed scan out, so the copy of it that waits is written.
    expect([q.ids(), q.heldIds(), saved(q).sort()]).toEqual([['m', 'x'], ['m'], ['m', 'x']]);
    expect(q.stored()).toContain(`${OTHER.name} (held): m`);
    await openLayer(q);
    expect([q.ids(), q.heldIds(), saved(q).sort()]).toEqual([['m', 'x'], [], ['m', 'x']]);
  });

  it.each([['the same state', {}, []], ['a later state', { name: 'west wall' }, [`${OTHER.name} (held): m`]]] as const)('an offer closes when a session file puts its items on the page in %s, and the copy goes only when the page holds what it holds', async (_what, more, left) => {
    const b = browser();
    const [first, second] = [await sessionOnTwo('m'), await sessionOnTwo('m', more)];
    const p = await pageOn(b, THIRD_ALONE);
    await p.a.deps.importSession(first);
    await p.edit();
    p.crash();
    const q = await pageOn(b, LOADED);
    expect(q.notice()).toContain('This scan matches session work kept for it: 1 measurement');
    await q.a.deps.importSession(second);
    await settled();
    expect([q.notice(), q.ids()]).toEqual(['', ['m']]);
    await q.edit();
    expect(q.stored()).toEqual([`${OTHER.name}: m`, ...left]);
    // A copy that stays is not said to wait for a scan that is open.
    await openLayer(q, THIRD);
    expect(q.notice()).toBe('');
  });
});

describe('an older copy of work the page holds', () => {
  const byAddress = (name: string, kind: 'copc' | 'ept', etag: string | null = null): Scan => ({ name, at: [500110, 5200120, 60], open: (v) => openAddress(v, kind, etag) });
  const EACH: ReadonlyArray<readonly [string, Scan]> = [
    ['a loaded LAS', LOADED], ['a large LAS', LARGE], ['an EPT opened by address', byAddress(EPT_NAME, 'ept')],
    ['a COPC whose server states no version', byAddress(COPC_NAME, 'copc')], ['a COPC whose server states a weak version', byAddress(COPC_NAME, 'copc', 'W/"v1"')],
  ];

  /** One page: work on `scan` is stored as a Replace stores it, and more work follows. */
  async function olderAndNewer(b: Browser, scan: Scan, opts: VisitOptions = {}): Promise<void> {
    const p = await pageOn(b, scan, { hashes: false, ...opts });
    measure(p.a, 'm1', scan.at);
    // The copies name the attached file, and do not hold it.
    note(p.a, 'n', scan.at, { attachments: [REF] });
    look(p.a, scan.at);
    expect(await p.recovery.snapshotNow()).toBe(true);
    measure(p.a, 'm2', scan.at);
    await p.edit();
    expect(p.stored()).toEqual([`${scan.name}: m1 m2 n View 1`, `${scan.name} (kept): m1 n View 1`]);
    p.crash();
  }

  it.each(EACH)('on %s whose bytes are not confirmed is not offered after the newer one, and goes', async (_kind, scan) => {
    const b = browser();
    await olderAndNewer(b, scan);
    const q = await pageOn(b, scan, { hashes: false });
    expect(await idsAfter(q)).toEqual([['m1', 'm2', 'n']]);
    // The restored items say which source they were made on.
    expect(q.a.work.measure.getMeasurements().every((m) => m.sourceRecord !== undefined)).toBe(true);
    expect(q.stored()).toEqual([`${scan.name}: m1 m2 n View 1`]);
  });

  /** What the controller takes again from the points that are loaded: the chart of each profile, and the grade of each measurement. */
  function takeAgain(v: Visit, heights: readonly number[], support: V3): void {
    const ms = v.a.work.measure as unknown as MeasureController;
    ms.setProfileSampler(() => ({
      samples: heights.map((height, distance) => ({ distance, height, count: 3 })), residentOnly: heights.length < 4, corridorWidth: 0.25, groundPercentile: 25,
      withheld: { sourcePoints: heights.length * 3, withheldExcluded: 0, analysedPoints: heights.length * 3 }, method: 'olv.profile.test@v2', coverageNote: `Read ${heights.length} bins`,
    }));
    ms.setSnapLayers(() => [['scan', { cloud: { positions: new Float32Array(support) }, mesh: { visible: true } }]] as never, () => false);
    ms.resampleProfilesInPlace();
    ms.recutDerived();
  }

  it.each([['a loaded LAS', LOADED], ['a large LAS', LARGE]] as const)('on %s is not offered for a chart and grades the app took again from other loaded points', async (_kind, scan) => {
    const b = browser();
    const p = await pageOn(b, scan, { real: true });
    const start = sub(scan.at, drawnFrom(p.a));
    measure(p.a, 'm1', scan.at, { kind: 'profile', profileChart: [{ distance: 0, height: 1 }, { distance: 5, height: 2 }], profileCorridorWidth: 0.25, profileGroundPercentile: 25 });
    // A note with no survey position of its own gets it when it is restored.
    note(p.a, 'n', scan.at, { worldPosition: undefined });
    takeAgain(p, [1, 2, 3], [900, 900, 900]);
    expect(await p.recovery.snapshotNow()).toBe(true);
    takeAgain(p, [1, 2, 3, 4], start);
    await p.edit();
    const [newer, older] = p.entries().map((e) => (JSON.parse(e.json) as { measurements: Measurement[] }).measurements[0]!);
    expect([newer!.profileChart!.length, older!.profileChart!.length]).toEqual([4, 3]);
    expect(newer!.trust).not.toEqual(older!.trust);
    p.crash();
    const q = await pageOn(b, scan, { real: true });
    expect(await idsAfter(q)).toEqual([['m1', 'n']]);
    expect(q.stored()).toEqual([`${scan.name}: m1 n`]);
  });

  it('is offered when a name, a point or the text of a note differs', async () => {
    const changes: ReadonlyArray<(v: Visit) => void> = [
      (v) => v.a.work.measure.loadMeasurements(v.a.work.measure.getMeasurements().map((m) => ({ ...m, name: 'west wall' }))),
      (v) => v.a.work.measure.loadMeasurements(v.a.work.measure.getMeasurements().map((m) => ({ ...m, points: [m.points[0]!, add(m.points[1]!, [1, 2, 0.5])] }))),
      (v) => v.a.work.annotate.loadAnnotations(v.a.work.annotate.getAnnotations().map((n) => ({ ...n, note: 'cracked', updatedAt: 2 }))),
    ];
    for (const change of changes) {
      const b = browser();
      const p = await pageOn(b, LOADED);
      measure(p.a, 'm1', LOADED.at);
      note(p.a, 'n', LOADED.at);
      expect(await p.recovery.snapshotNow()).toBe(true);
      change(p);
      await p.edit();
      p.crash();
      const q = await pageOn(b, LOADED);
      expect(await idsAfter(q)).toEqual([['m1', 'n'], ['m1', 'n']]);
    }
  });
});

describe('a layer is removed while a notice about saved work is on screen', () => {
  const YES = { hashes: true, answer: () => 'confirm' as const };
  const DELETE = ['Discard this work', 'Clear all saved work'];

  /** A page with `statics` open, after a visit that left `m` on other.las. */
  async function next(...statics: StaticLayer[]): Promise<Visit> {
    const b = browser();
    await visitsWith(b, LOADED, ['m']);
    return visit(b, { ...YES, statics });
  }

  it('an offer for its file says that the file is to be opened, and is made again once it is', async () => {
    const v = await next(THIRD, OTHER);
    expect(v.notice()).toMatch(/^This file matches your unsaved work: 1 measurement on other\.las, saved /);
    v.a.removeStatic(OTHER.id);
    await settled();
    expect(v.notice()).toMatch(/^The open file differs from other\.las, so the unsaved work \(1 measurement on other\.las, saved .+\) was not restored\. Open other\.las to restore it\.$/);
    expect(v.buttons()).toEqual(['Keep for later', ...DELETE, 'Review']);
    await openLayer(v, { ...OTHER, id: 'again' });
    await v.click(RESTORE);
    expect(v.ids()).toEqual(['m']);
  });

  it('so does an offer of session work kept for it', async () => {
    const file = await sessionOnTwo('m');
    const b = browser();
    const p = await visit(b, { ...YES, statics: [THIRD] });
    await p.a.deps.importSession(file);
    await settled();
    p.crash();
    const v = await visit(b, { ...YES, statics: [THIRD, OTHER] });
    expect(v.notice()).toMatch(/^This scan matches session work kept for it: 1 measurement on other\.las, saved /);
    v.a.removeStatic(OTHER.id);
    await settled();
    expect(v.notice()).toMatch(/^Session work was not placed: 1 measurement on other\.las, saved .+\. It needs other\.las open\.$/);
    expect(v.buttons()).toEqual(['Keep for later', ...DELETE, 'Review']);
  });

  it('with no scan left open the notice says which file to open again', async () => {
    const v = await next(OTHER);
    expect(v.offered()).toBe(true);
    v.a.removeStatic(OTHER.id);
    await settled();
    expect(v.notice()).toMatch(/^Unsaved work found: 1 measurement on other\.las, saved .+\. Open other\.las again \(the same file or URL\) to restore it\.$/);
    expect(v.buttons()).toEqual([...DELETE, 'Turn off recovery', 'Review']);
    await openLayer(v, { ...OTHER, id: 'again' });
    await v.click(RESTORE);
    expect(v.ids()).toEqual(['m']);
  });

  it('what is saved beside a discarded offer is not said to match a file while none is open', async () => {
    const b = browser();
    await visitsWith(b, LOADED, ['m1', 'm2']);
    const v = await visit(b, { ...YES, statics: [OTHER] });
    v.a.removeStatic(OTHER.id);
    await settled();
    await v.click('Discard this work');
    expect([v.offered(), v.stored()]).toEqual([false, ['other.las: m1']]);
    await openLayer(v, { ...OTHER, id: 'again' });
    await v.click(RESTORE);
    expect(v.ids()).toEqual(['m1']);
  });

  it('an offer for a scan that stays open stays', async () => {
    const v = await next(THIRD, OTHER);
    v.a.removeStatic(THIRD.id);
    await settled();
    expect(v.notice()).toMatch(/^This file matches your unsaved work: 1 measurement on other\.las, saved /);
    await v.click(RESTORE);
    expect(v.ids()).toEqual(['m']);
  });

  it('a notice that was closed stays closed', async () => {
    const v = await next(THIRD, FOURTH);
    expect(v.notice()).toMatch(/^The open file differs from other\.las, /);
    await v.click('Keep for later');
    v.a.removeStatic(FOURTH.id);
    await settled();
    expect([v.notice(), v.buttons(), v.stored()]).toEqual(['', [], ['other.las: m']]);
  });
});
