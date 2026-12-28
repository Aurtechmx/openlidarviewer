/**
 * recoveryOtherForm.test.ts: a large LAS opens as a sample while the browser
 * has no room for its index, and in full once it has. Work saved for recovery
 * on one form is offered on the other, at its place.
 *
 * The two forms state other extents: a sample leaves out most of the points at
 * the edge of the scan. The bytes are written and decoded by the app's own code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { openScanSummaries } from '../src/app/sessionSnapshot';
import { add, expectPlaced, fileBytes, OTHER, P1, P2, place, savedAt, sessionFile, settled, sub, useSessionScenes, viewsAt, type StaticLayer, type V3 } from './support/sessionScenes';
import { browser, drawnFrom, look, measure, note, openAs, openForm, openLayer, placedAt, RESTORE, survey, SURVEY as FILE, visit, type Browser, type Form, type Visit } from './support/recoveryVisits';

useSessionScenes();
beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 2 }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const [PLAIN, SPIKED] = [survey(), survey(true)];

/** The height of the open scan, as a session records it. */
const heightOf = (v: Visit): number => openScanSummaries(v.a.viewer as never)[0]!.height;

const EACH = (['a sample', 'a full scan'] as const).flatMap((first) => (['a sample', 'a full scan'] as const).flatMap((second) => [['', PLAIN], [' with one far point', SPIKED]].map(([what, bytes]) => [first, second, what, bytes] as [Form, Form, string, ArrayBuffer])));

describe('work saved for recovery on a file that opens in its other form', () => {
  it.each(EACH)('from %s to %s of a file%s: offered once, put back at its place, stored once', async (first, second, _what, bytes) => {
    const b = browser();
    const p = await openAs(b, first, bytes);
    place(p.a, drawnFrom(p.a));
    await p.edit();
    expect(p.stored()).toEqual([`${FILE}: m a View 1`]);
    p.crash();

    const q = await openAs(b, second, bytes);
    expect(q.notice()).toContain(`This file matches your unsaved work: 1 measurement, 1 annotation, 1 saved view on ${FILE}`);
    await q.click(RESTORE);
    expectPlaced(q.a, drawnFrom(q.a), '', false);
    expect(viewsAt(q.a, drawnFrom(q.a))).toEqual([[P1, P2]]);
    expect([q.asked, q.a.errors]).toEqual([[], []]);
    expect(savedAt(q.a.save(true), 'm')).toEqual([P1, P2]);
    await q.edit();
    expect(q.stored()).toEqual([`${FILE}: m a View 1`]);
    expect(q.offered()).toBe(false);
    q.crash();

    const r = await openAs(b, first, bytes);
    expect(await r.restoreAll()).toHaveLength(1);
    expectPlaced(r.a, drawnFrom(r.a), '', false);
    expect(r.stored()).toEqual([`${FILE}: m a View 1`]);
  });

  it('work of three visits in turn on the two forms is offered newest first, each once, and the last one stays', async () => {
    const b = browser();
    for (const [i, form] of (['a sample', 'a full scan', 'a sample'] as const).entries()) {
      const p = await openAs(b, form, PLAIN);
      measure(p.a, `m${i + 1}`, [400010 + i, 5200020, 57]);
      await p.edit();
      p.crash();
    }
    const q = await openAs(b, 'a full scan', PLAIN);
    expect((await q.restoreAll()).map((o) => o.ids)).toEqual([['m3'], ['m2'], ['m1']]);
    expect(placedAt(q.a)).toEqual({ m1: [400010, 5200020, 57] });
  });

  it('a file under the name with other points is still another file', async () => {
    const b = browser();
    const p = await openAs(b, 'a sample', PLAIN);
    place(p.a, drawnFrom(p.a));
    await p.edit();
    p.crash();
    const q = await openAs(b, 'a full scan', survey(false, 777));
    expect(q.notice()).toContain(`The open file differs from ${FILE}, so the unsaved work (1 measurement, 1 annotation, 1 saved view on ${FILE}`);
    expect(q.offered()).toBe(false);
  });
});

describe('work on a scan beside an active mesh of a Y-up format', () => {
  const MESH: StaticLayer = { id: 's2', name: 'mesh.obj', origin: [0, 0, 0], crs: 'none' };

  /** A page with the mesh open. */
  async function onMesh(b: Browser): Promise<Visit> {
    const p = await visit(b, { hashes: true, answer: () => 'confirm' });
    const { loadLocalSource } = p.a.deps;
    Object.assign(p.a.deps, { loadLocalSource: async (...x: Parameters<typeof loadLocalSource>) => { const r = await loadLocalSource(...x); return { ...r, cloud: Object.assign(r.cloud, { sourceFormat: 'obj' }) }; } });
    await openLayer(p, MESH);
    return p;
  }

  /** The mesh active, the file streamed beside it, and a measurement and a saved view on the file. */
  async function besideMesh(b: Browser): Promise<Visit> {
    const p = await onMesh(b);
    await openForm(p, 'a full scan', PLAIN);
    p.a.deps.scans.setActive(MESH.id);
    measure(p.a, 'm', P1);
    look(p.a, P1);
    await p.edit();
    return p;
  }

  it.each(['a full scan', 'a sample'] as const)('goes back to its place when the file opens alone as %s', async (second) => {
    const b = browser();
    (await besideMesh(b)).crash();
    const q = await openAs(b, second, PLAIN);
    expect((await q.restoreAll()).map((o) => o.ids)).toEqual([['m']]);
    expect(placedAt(q.a)).toEqual({ m: P1, 'View 1': P1 });
    expect(q.a.toasts.filter((t) => /conflicts|heights are/.test(t))).toEqual([]);
    // The heights in the source question, and the one the item keeps of its original source.
    expect((q.a.confirm.mock.calls as unknown as [{ upAxis: string }][]).map(([r]) => r.upAxis)).toEqual(['z']);
    expect(q.a.work.measure.getMeasurements()[0]!.sourceRecord?.elevation).toBe(P1[2]);
    expect(q.stored()).toEqual([`${FILE}: m View 1`]);
  });

  it.each(['a full scan', 'a sample'] as const)('goes back from a session file when the file opens alone as %s', async (second) => {
    const p = await besideMesh(browser());
    const doc = p.a.save(true);
    p.crash();
    const q = await openAs(browser(), second, PLAIN);
    await q.a.deps.importSession(sessionFile(doc));
    await settled();
    expect(placedAt(q.a)).toEqual({ m: P1, 'View 1': P1 });
    expect(q.a.toasts.filter((t) => /conflicts|heights are/.test(t))).toEqual([]);
  });

  it.each(['a full scan', 'a sample'] as const)('placed on a sample and held on the mesh alone, goes back when the file opens as %s', async (second) => {
    const b = browser();
    const p = await onMesh(b);
    await openForm(p, 'a sample', PLAIN);
    p.a.deps.scans.setActive(MESH.id);
    const [mesh, sample] = p.a.viewer.clouds();
    measure(p.a, 'k', [10, 20, 5], {}, mesh);
    measure(p.a, 'm', P1, {}, sample);
    await p.edit();
    p.crash();

    const q = await onMesh(b);
    await q.restoreAll();
    expect([q.ids(), q.heldIds()]).toEqual([['k'], ['m']]);
    await q.edit();
    q.crash();

    const r = await openAs(b, second, PLAIN);
    expect((await r.restoreAll()).map((o) => o.ids)).toEqual([['m']]);
    expect(placedAt(r.a)).toEqual({ m: P1 });
  });
});

describe('a layer read again at a higher density', () => {
  /** A visit with a measurement placed at the standard density and one after the layer was read again. */
  async function twoDensities(b: Browser): Promise<Visit> {
    const p = await visit(b, { statics: [OTHER], hashes: true, answer: () => 'confirm' });
    measure(p.a, 'm1', [399010, 5199010, 12]);
    await p.edit();
    await p.a.reload(OTHER.id);
    await settled();
    measure(p.a, 'm2', [399020, 5199010, 12]);
    await p.edit();
    return p;
  }

  it('its live entry is stored once', async () => {
    const p = await twoDensities(browser());
    expect(p.stored()).toEqual([`${OTHER.name}: m1 m2`]);
  });

  it('the next visit offers all of its work when the file opens at the standard density', async () => {
    const b = browser();
    (await twoDensities(b)).crash();
    const q = await visit(b, { statics: [OTHER], hashes: true, answer: () => 'confirm' });
    expect(await q.restoreAll()).toEqual([{ notice: expect.stringContaining(`This file matches your unsaved work: 2 measurements on ${OTHER.name}`), ids: ['m1', 'm2'] }]);
    expect(placedAt(q.a)).toEqual({ m1: [399010, 5199010, 12], m2: [399020, 5199010, 12] });
    expect(q.stored()).toEqual([`${OTHER.name}: m1 m2`]);
  });

  it('an entry written at the first density goes when its work is deleted after the second read', async () => {
    const p = await twoDensities(browser());
    p.a.work.measure.loadMeasurements([]);
    await p.edit();
    expect(p.stored()).toEqual([]);
  });
});

describe('a file whose lowest point is in one reading of it and not in the other', () => {
  /** The file read again: its origin is `dz` higher, and with `dense` its extents are larger. */
  const again = (dz: number, dense: boolean): StaticLayer & { dense?: boolean } => ({ ...OTHER, origin: [OTHER.origin[0], OTHER.origin[1], OTHER.origin[2] + dz], bytes: fileBytes(OTHER), dense });
  const READINGS = [[1, false], [-1, false], [1, true], [-1, true], [4, true]] as const;
  const [M, A, V]: V3[] = [[399010, 5199020, 14], [399015, 5199025, 13], [399012, 5199022, 12]];

  /** A page with the file open at its first reading, and a measurement, a note and a saved view on it. */
  async function firstReading(b: Browser): Promise<Visit> {
    const p = await visit(b, { answer: () => 'confirm', statics: [again(0, false)] });
    measure(p.a, 'm', M);
    note(p.a, 'a', A);
    look(p.a, V);
    await p.edit();
    return p;
  }

  it.each(READINGS)('work saved for recovery goes back to its place: origin %s m higher, larger extents %s', async (dz, dense) => {
    const b = browser();
    (await firstReading(b)).crash();
    const q = await visit(b, { answer: () => 'confirm', statics: [again(dz, dense)] });
    expect(await q.restoreAll()).toEqual([{ notice: expect.stringContaining('This file matches your unsaved work'), ids: ['m', 'a'] }]);
    expect(placedAt(q.a)).toEqual({ m: M, a: A, 'View 1': V });
    expect(q.a.errors).toEqual([]);
    expect(q.stored()).toEqual([`${OTHER.name}: m a View 1`]);
  });

  it.each(READINGS)('a session file goes back to its place: origin %s m higher, larger extents %s', async (dz, dense) => {
    const p = await firstReading(browser());
    const [lo, hi]: V3[] = [[399008, 5199018, 11], [399020, 5199030, 15]];
    const box = (v: Visit): V3[] => { const c = v.a.viewer.getClip()!; return [c.box.min, c.box.max].map((q) => add(q as V3, drawnFrom(v.a))); };
    p.a.viewer.setClip({ box: { min: sub(lo!, drawnFrom(p.a)), max: sub(hi!, drawnFrom(p.a)) }, mode: 'keep-inside', enabled: true });
    expect(box(p)).toEqual([lo, hi]);
    const file = sessionFile(p.a.save(true));
    p.crash();
    const q = await visit(browser(), { answer: () => 'confirm', statics: [again(dz, dense)] });
    await q.a.deps.importSession(file);
    await settled();
    expect(placedAt(q.a)).toEqual({ m: M, a: A, 'View 1': V });
    expect(box(q)).toEqual([lo, hi]);
    expect(q.a.errors).toEqual([]);
  });

  it('a file with other bytes under the name is still another file', async () => {
    const b = browser();
    (await firstReading(b)).crash();
    const other = { ...again(1, true), bytes: fileBytes({ ...OTHER, name: 'changed' }) };
    const q = await visit(b, { answer: () => 'confirm', statics: [other] });
    expect([q.offered(), q.notice()]).toEqual([false, expect.stringContaining('The open file differs from')]);
  });
});

describe('a session file saved on one form of a file', () => {
  it('the far point is in the full scan and not in the sample', async () => {
    const [sample, full] = [heightOf(await openAs(browser(), 'a sample', SPIKED)), heightOf(await openAs(browser(), 'a full scan', SPIKED))];
    expect([sample < 20, full > 55]).toEqual([true, true]);
  });

  it.each([['a sample', 'a full scan'], ['a full scan', 'a sample']] as [Form, Form][])('from %s opens on %s, whatever its extents', async (first, second) => {
    const p = await openAs(browser(), first, SPIKED);
    place(p.a, drawnFrom(p.a));
    const doc = p.a.save(true);
    p.crash();
    const q = await openAs(browser(), second, SPIKED);
    await q.a.deps.importSession(sessionFile(doc));
    await settled();
    expect([q.ids(), q.a.errors]).toEqual([['m', 'a'], []]);
    expectPlaced(q.a, drawnFrom(q.a), '', false);
    expect(viewsAt(q.a, drawnFrom(q.a))).toEqual([[P1, P2]]);
  });
});
