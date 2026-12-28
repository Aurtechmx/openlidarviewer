/**
 * recoveryTileset.test.ts: work on a 3D Tiles tileset and the recovery journal.
 * A tileset states no number of points, so nothing tells it from another one
 * when it opens again: its work is not kept for recovery, and the page says so.
 * Every page runs the app's own open, save, import and recovery code over one
 * browser's storage.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConfirmOptions } from '../src/ui/Modal';
import { recoveryStatus } from '../src/app/recovery/recoveryStatus';
import { importSession } from '../src/app/sessionIo';
import { heldSessionWork, pendingSessionWaits } from '../src/app/pendingSessionRestore';
import { OTHER, sessionFile, settled, useSessionScenes, type StaticLayer, type V3 } from './support/sessionScenes';
import { browser, COPC_NAME, look, measure, note, openAddress, openLayer, placedAt, visit, type Browser, type Visit } from './support/recoveryVisits';

useSessionScenes();
beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 2 }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const THIRD: StaticLayer = { id: 's3', name: 'third.las', origin: [401200, 5198500, 30] };
const ON_TILES: V3 = [500110, 5200120, 60];
const ON_OTHER: V3 = [399010, 5199020, 14];
const NOT_KEPT = 'Work on this page is not being saved for recovery: this scan cannot be recognised when it opens again. Save the session to keep the work.';

async function pageOnTiles(b: Browser, answer: (o: ConfirmOptions) => 'confirm' | 'cancel' = () => 'confirm'): Promise<Visit> {
  const v = await visit(b, { answer });
  await openAddress(v, 'tiles');
  return v;
}

/** A session file saved in another browser with other.las and third.las open and the measurement `id` on other.las. */
async function onOther(id: string): Promise<File> {
  const p = await visit(browser(), { statics: [OTHER, THIRD] });
  measure(p.a, id, ON_OTHER, {}, OTHER.id);
  const file = sessionFile(p.a.save(true));
  p.crash();
  return file;
}
/** Import `file` with third.las open alone, so its work waits for other.las. */
async function holdFor(v: Visit, file: File): Promise<void> {
  await openLayer(v, THIRD);
  await v.a.deps.importSession(file);
  await settled();
}

describe('work on a tileset', () => {
  it.each([
    ['a measurement', (v: Visit) => measure(v.a, 'm', ON_TILES)], ['a note', (v: Visit) => note(v.a, 'n', ON_TILES)], ['a saved view', (v: Visit) => look(v.a, ON_TILES)],
  ])('%s is not stored, and the page says so once', async (_what, place) => {
    const v = await pageOnTiles(browser());
    await v.edit();
    expect(v.told).toEqual([]);
    place(v);
    await v.edit();
    expect(v.told).toEqual([NOT_KEPT]);
    expect(recoveryStatus()).toBe('on:localstorage:skipped-no-source');
    measure(v.a, 'm2', ON_TILES);
    await v.edit();
    expect([v.told, v.stored(), v.notice()]).toEqual([[NOT_KEPT], [], '']);
  });

  it('is told of on the way out too, and work on a scan opened after it is stored', async () => {
    const v = await pageOnTiles(browser());
    measure(v.a, 'm', ON_TILES);
    await v.editAndHide();
    expect([v.told, v.stored()]).toEqual([[NOT_KEPT], []]);
    await openAddress(v, 'copc', '"v1"');
    expect(v.ids()).toEqual([]);
    measure(v.a, 'c', ON_TILES);
    await v.edit();
    expect([v.told, v.stored(), recoveryStatus()]).toEqual([[NOT_KEPT], [`${COPC_NAME}: c`], 'on:localstorage']);
  });

  it('is saved by Save session, and is back in its place when that file is imported on the tileset', async () => {
    const p = await pageOnTiles(browser());
    measure(p.a, 'm', ON_TILES);
    note(p.a, 'n', ON_TILES);
    look(p.a, ON_TILES);
    const file = sessionFile(p.a.save(true));
    p.crash();
    const q = await pageOnTiles(browser());
    expect(await importSession(file, { skipScanConfirm: true }, q.a.io)).toBe(true);
    expect(placedAt(q.a)).toEqual({ m: ON_TILES, n: ON_TILES, 'View 1': ON_TILES });
  });

  it.each([['alone', false], ['beside work that waits for another scan', true]])('%s, is not said to be kept for recovery when an import replaces it', async (_what, waits) => {
    const p = await pageOnTiles(browser());
    measure(p.a, 'later', ON_TILES);
    const later = sessionFile(p.a.save(true));
    p.crash();
    const waiting = await onOther('k');
    const asked: string[] = [];
    const q = await visit(browser(), { answer: (o) => { asked.push(o.message ?? ''); return 'confirm'; } });
    if (waits) await holdFor(q, waiting);
    await openAddress(q, 'tiles');
    measure(q.a, 'm', ON_TILES);
    await q.edit();
    expect(await importSession(later, { skipScanConfirm: true }, q.a.io)).toBe(true);
    expect(asked).toEqual([expect.stringContaining(`replaces 1 measurement in the viewer${waits ? `, and 1 measurement waiting for “${OTHER.name}”` : ''}.`)]);
    expect([q.ids(), q.stored()]).toEqual([['later'], waits ? [`${OTHER.name} (held): k`] : []]);
    expect(q.a.toasts.filter((t) => t.includes('kept for recovery'))).toEqual([]);
  });
});

describe('nothing is said about work that is not on the tileset', () => {
  it('on a page with no scan', async () => {
    const v = await visit(browser(), { answer: () => 'confirm' });
    await v.edit();
    expect([v.told, v.stored()]).toEqual([[], []]);
  });

  it('while work waits for another scan: it has a copy of its own', async () => {
    const file = await onOther('k');
    const v = await visit(browser(), { answer: () => 'confirm' });
    await holdFor(v, file);
    await openAddress(v, 'tiles');
    await v.edit();
    expect(heldSessionWork()?.measurements.map((m) => m.id)).toEqual(['k']);
    expect([v.told, v.stored()]).toEqual([[], [`${OTHER.name} (held): k`]]);
    // With work on the tileset beside it, that work is told of.
    measure(v.a, 'm', ON_TILES);
    await v.edit();
    expect([v.told, v.stored()]).toEqual([[NOT_KEPT], [`${OTHER.name} (held): k`]]);
  });

  it('while a session waits for its scan', async () => {
    const p = await visit(browser(), { statics: [OTHER] });
    measure(p.a, 'k', ON_OTHER);
    const file = sessionFile(p.a.save(true));
    p.crash();
    const v = await visit(browser(), { answer: () => 'confirm' });
    await v.a.deps.importSession(file);
    await settled();
    expect(pendingSessionWaits()).toBe(true);
    await v.edit();
    expect(v.told).toEqual([]);
  });
});
