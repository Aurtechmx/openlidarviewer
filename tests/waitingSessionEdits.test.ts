/**
 * A session opened with no scan open shows its work and waits for its scan.
 * What these tests would catch:
 *
 *  - An edit made to that work while it waits (a moved, renamed or measured
 *    again item, a deleted one, a changed note, a new one) lost when the scan
 *    opens as a loaded scan, because the session is applied again from its file.
 *  - An edit read in the wrong frame when the scan is drawn from another origin.
 *  - An edit lost when another scan opens first, or behind Apply anyway.
 *  - A large LAS or LAZ opening as a stream over an edited session with no question.
 *  - An edit lost on an item with no id in the file, or when Apply anyway is
 *    pressed after the scan was closed.
 *  - An edit made while the index of a large LAS or LAZ is built, cleared with no question.
 *  - Another session taking the place of an edited one with no question.
 *  - A large file open ended with no answer, because a question about an import was open.
 *  - The work lost because the session file cannot be read when the scan opens.
 *  - The attached files of a session lost past a scan that is not its own.
 *  - A question, or a changed item, for a user who edited nothing.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { dropPendingSessionForStream, pendingSessionEdits, pendingSessionWaits, heldSessionWork, offerSessionAwaitingScan, sessionSaveRefusal } from '../src/app/pendingSessionRestore';
import { requestReplace, type ReplaceRequest } from '../src/app/discardGuard';
import { openScan } from '../src/app/openScan';
import { guardReplacedWork, settleReplacedWork } from '../src/app/openStreaming';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { importSession as runImport } from '../src/app/sessionIo';
import type { DiscardableWork } from '../src/app/closeScanGuard';
import type { ConfirmChoice, ConfirmOptions } from '../src/ui/Modal';
import type { Measurement } from '../src/render/measure/types';
import type { Annotation } from '../src/render/annotate/types';
import { installFakeDom } from './support/measurePanelDom';
import { makeEnv } from './support/heavyLasFakes';
import { fakeOpfs } from './support/fakeOpfs';
import { add, app, BYTES, heavy, NAME, PHOTO, place, REF, sessionFile, settled, useSessionScenes, type App, type Doc, type StaticLayer, type V3 } from './support/sessionScenes';

useSessionScenes();

const SITE: StaticLayer = { id: 's1', name: 'site.las', origin: [400000, 5200000, 0] };
const FAR: StaticLayer = { id: 's2', name: 'far.las', origin: [399000, 5199000, 10] };
const PLACED: V3[] = [[1, 2, 3], [4, 5, 6]];
const MOVED: V3[] = [[1, 2, 3], [7, 8, 9]];

/** A session on `site.las` with three measurements, two notes and two views, with another layer open beside it or not. */
async function saved(beside = false): Promise<Doc> {
  const a = await app({ statics: beside ? [FAR, SITE] : [SITE] });
  a.deps.scans.setActive('s1');
  const owner = { layerId: a.identity.stableIdFor('s1')!, frame: 'project' as const };
  for (const id of ['m1', 'm2', 'm3']) a.work.measure.getMeasurements().push({ id, kind: 'distance', name: id, closed: false, points: PLACED.map((p) => [...p]), owner } as unknown as Measurement);
  for (const id of ['a1', 'a2']) a.work.annotate.getAnnotations().push({ id, title: id, note: '', type: 'note', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 }, owner } as unknown as Annotation);
  for (const x of [11, 12]) a.bookmarks.add({ pose: { position: [x, 0, 0], target: [0, 0, 0] } });
  const doc = a.save();
  a.closeScan();
  return doc;
}

/** The session waits on an empty viewer. */
async function waiting(doc: Doc): Promise<{ b: App; file: File }> {
  const b = await app();
  const file = sessionFile(doc);
  expect(await runImport(file, {}, b.io)).toBe(true);
  expect(pendingSessionWaits()).toBe(true);
  b.toasts.length = 0;
  return { b, file };
}
/** A session its scan matches in part only, so the app offers Apply anyway. */
async function unverified(): Promise<Doc> {
  const doc = await saved();
  (doc.scanSummary as { sourcePoints: number }).sourcePoints = 7;
  delete (doc as { projectFrame?: unknown }).projectFrame;
  for (const x of [...doc.measurements, ...doc.annotations]) { delete (x as Measurement).owner; delete (x as Measurement).pickLayers; }
  return doc;
}
/** The actions of the messages from here on. */
function actionsOf(b: App): Array<{ onClick: () => void }> {
  const actions: Array<{ onClick: () => void }> = [];
  Object.assign(b.io, { showToast: (t: string, action?: { onClick: () => void }) => { b.toasts.push(t); if (action) actions.push(action); } });
  return actions;
}
const ms = (b: App): Measurement[] => b.work.measure.getMeasurements();
const as = (b: App): Annotation[] => b.work.annotate.getAnnotations();
const m = (b: App, id: string): Measurement | undefined => ms(b).find((x) => x.id === id);
const note = (b: App, id: string, over: Partial<Annotation>): void => b.work.annotate.loadAnnotations(as(b).map((a) => (a.id === id ? { ...a, ...over } : a)));
const at = (b: App, x: Measurement): V3[] => x.points.map((p) => add(p, b.sceneOrigin()));
/** Survey coordinates of work placed in the frame of the scene it was saved from. */
const survey = (points: readonly V3[], from: StaticLayer = SITE): V3[] => points.map((p) => add(p, from.origin));
const shown = (b: App) => ({
  measurements: ms(b).map((x) => [x.id, x.name, at(b, x)]),
  annotations: as(b).map((x) => [x.id, x.title, x.note ?? '', add([x.localPosition.x, x.localPosition.y, x.localPosition.z], b.sceneOrigin())]),
  views: b.views().map((v) => [v.name, add(v.pose.position, b.sceneOrigin())]),
});
const work = (b: App): DiscardableWork => ({ measurements: ms(b).length, annotations: as(b).length, views: b.views().length, classEdits: false, results: 0 });

/** The replace question of the app, for scans and for sessions, answered with `choice`. */
function asks(b: App, choice: ConfirmChoice) {
  const asked: ConfirmOptions[] = [];
  const answer = { choice };
  const replaceGuard = (r: ReplaceRequest) => requestReplace(r, { work: () => work(b), confirm: async (o) => { asked.push(o); return answer.choice; } });
  Object.assign(b.streaming, { replaceGuard });
  return { asked, answer, replaceGuard };
}

/** Every kind of edit: an item moved, one renamed, one deleted, one added; a note changed, one deleted; a view renamed, one deleted. */
function edit(b: App): void {
  m(b, 'm1')!.points = MOVED.map((p) => [...p] as V3);
  m(b, 'm2')!.name = 'Crest';
  b.work.measure.removeMeasurement('m3');
  ms(b).push({ id: 'new', kind: 'distance', name: 'new', closed: false, points: MOVED.map((p) => [...p]), ...(m(b, 'm1')!.owner ? { owner: m(b, 'm1')!.owner } : {}) } as unknown as Measurement);
  note(b, 'a1', { note: 'Wet' });
  b.work.annotate.remove('a2');
  b.bookmarks.rename(0, 'Toe');
  b.bookmarks.remove(1);
}
const editedFrom = (from: StaticLayer) => ({
  measurements: [['m1', 'm1', survey(MOVED, from)], ['m2', 'Crest', survey(PLACED, from)], ['new', 'new', survey(MOVED, from)]],
  annotations: [['a1', 'a1', 'Wet', survey(PLACED, from)[0]]],
  views: [['Toe', add([11, 0, 0], from.origin)]],
});
const EDITED = editedFrom(SITE);

describe('a waiting session whose scan opens as a loaded scan', () => {
  it.each([['of one scan', false], ['of two scans, with one open', true]])('keeps every edit made to the work of a session %s', async (_what, beside) => {
    const { b } = await waiting(await saved(beside));
    edit(b);
    await b.openStatic(SITE);
    await settled();
    expect(shown(b)).toEqual(editedFrom(beside ? FAR : SITE));
    expect(pendingSessionWaits()).toBe(false);
  });

  it.each([['of one scan', false], ['of two scans, with one open', true]])('applies a session %s as its file has it when nothing was edited, with no question', async (_what, beside) => {
    const { b } = await waiting(await saved(beside));
    const from = beside ? FAR : SITE;
    const guard = vi.fn(async () => 'none' as const);
    Object.assign(b.deps, { replaceGuard: guard });
    // A trust grade written again is no edit.
    m(b, 'm1')!.trust = undefined;
    await b.openStatic(SITE);
    await settled();
    expect(shown(b)).toEqual({
      measurements: ['m1', 'm2', 'm3'].map((id) => [id, id, survey(PLACED, from)]),
      annotations: ['a1', 'a2'].map((id) => [id, id, '', survey(PLACED, from)[0]]),
      views: [['View 1', add([11, 0, 0], from.origin)], ['View 2', add([12, 0, 0], from.origin)]],
    });
    expect(guard).not.toHaveBeenCalled();
    // The source question the app asks of any session whose file it cannot verify.
    expect(b.confirm).toHaveBeenCalledTimes(1);
    expect(b.toasts).toHaveLength(1);
  });

  it('reads an item measured again as it is on screen, and the rest of a renamed one from the file', async () => {
    const doc = await saved();
    const filed = [{ distance: 0, height: 1 }, { distance: 5, height: 2 }];
    for (const x of doc.measurements) Object.assign(x, { kind: 'profile', profileChart: filed });
    const b = await app();
    // The empty viewer has no scan to check a chart on, and can withhold it.
    Object.assign(b.work.measure, { recutDerived: () => { if (b.clouds.size === 0) for (const x of ms(b)) x.profileChart = undefined; return { recut: 0, withheld: 0 }; } });
    await runImport(sessionFile(doc), {}, b.io);
    expect(m(b, 'm2')!.profileChart).toBeUndefined();
    m(b, 'm2')!.name = 'Crest';
    m(b, 'm1')!.points = MOVED.map((p) => [...p] as V3);
    await b.openStatic(SITE);
    await settled();
    expect(m(b, 'm1')).toMatchObject({ points: MOVED });
    expect(m(b, 'm1')!.profileChart).toBeUndefined();
    expect(m(b, 'm2')).toMatchObject({ name: 'Crest', profileChart: filed });
  });

  it('finds an edited view by the file it was read from', async () => {
    const { b, file } = await waiting(await saved());
    b.bookmarks.remove(0);
    b.bookmarks.rename(0, 'Toe');
    await b.openStatic(SITE);
    await settled();
    expect(b.views().map((v) => v.name)).toEqual(['Toe']);
    expect(b.bookmarks.importedFrom(file, 1)).toBe(0);
    expect(b.bookmarks.importedFrom(file, 0)).toBe(-1);
  });

  it('keeps the bytes of a file attached to a note while it waited', async () => {
    const { b } = await waiting(await saved());
    b.work.annotate.attachments.put(REF, PHOTO);
    note(b, 'a1', { attachments: [REF] });
    await b.openStatic(SITE);
    await settled();
    expect(as(b).find((a) => a.id === 'a1')!.attachments).toEqual([REF]);
    expect(b.work.annotate.attachments.get(REF)).toBeDefined();
  });

  it('keeps those bytes past a scan that is not its own', async () => {
    const { b } = await waiting(await saved());
    b.work.annotate.attachments.put(REF, PHOTO);
    note(b, 'a1', { attachments: [REF] });
    await b.openStatic(FAR);
    await settled();
    expect(b.work.annotate.attachments.get(REF)).toBeUndefined();
    b.closeScan();
    await b.openStatic(SITE);
    await settled();
    expect(as(b).find((a) => a.id === 'a1')!.attachments).toEqual([REF]);
    expect(b.work.annotate.attachments.get(REF)).toBeDefined();
  });

  it('keeps the bytes of a note whose session was not edited, as a review package puts them', async () => {
    const doc = await saved();
    Object.assign(doc.annotations[0]!, { attachments: [REF] });
    const { b } = await waiting(doc);
    b.work.annotate.attachments.put(REF, PHOTO);
    await b.openStatic(SITE);
    await settled();
    expect(as(b)[0]!.attachments).toEqual([REF]);
    expect(b.work.annotate.attachments.get(REF)).toBeDefined();
  });

  it('saves a card left open, as when a preview ends', async () => {
    const { b } = await waiting(await saved());
    b.work.annotate.settleCard = () => { note(b, 'a1', { note: 'Typed' }); return false; };
    await b.openStatic(SITE);
    await settled();
    expect(as(b).find((a) => a.id === 'a1')!.note).toBe('Typed');
  });

  it('keeps the bytes of a file attached in a card left open', async () => {
    const { b } = await waiting(await saved());
    b.work.annotate.attachments.put(REF, PHOTO);
    b.work.annotate.settleCard = () => { note(b, 'a1', { attachments: [REF] }); return false; };
    await b.openStatic(FAR);
    await settled();
    b.closeScan();
    await b.openStatic(SITE);
    await settled();
    expect(as(b).find((a) => a.id === 'a1')!.attachments).toEqual([REF]);
    expect(b.work.annotate.attachments.get(REF)).toBeDefined();
  });

  it('reads the edits before the scan is in the scene', async () => {
    const { b } = await waiting(await saved());
    const addCloud = b.viewer.addCloud;
    // As the viewer cuts profiles again when points arrive.
    b.viewer.addCloud = (c) => { m(b, 'm1')!.points = [[0, 0, 0], [0, 0, 0]]; return addCloud(c); };
    await b.openStatic(SITE);
    await settled();
    expect(at(b, m(b, 'm1')!)).toEqual(survey(PLACED));
  });

  it('keeps the edits for its own scan when another scan opens first', async () => {
    const { b } = await waiting(await saved());
    edit(b);
    await b.openStatic(FAR);
    await settled();
    expect(shown(b)).toEqual({ measurements: [], annotations: [], views: [] });
    expect(b.toasts.at(-1)).toContain('It will be applied when “site.las” opens.');
    b.closeScan();
    await b.openStatic(SITE);
    await settled();
    expect(shown(b)).toEqual(EDITED);
  });

  it('keeps the edits when the source question is declined, and says so', async () => {
    const doc = await saved(true);
    const { b } = await waiting(doc);
    edit(b);
    b.confirm.mockResolvedValue(false);
    await b.openStatic(SITE);
    await settled();
    expect(b.toasts.at(-1)).toContain('Your edits are kept with it');
    b.closeScan();
    b.confirm.mockResolvedValue(true);
    await b.openStatic(SITE);
    await settled();
    expect(shown(b)).toEqual(editedFrom(FAR));
  });

  it('keeps the edits behind Apply anyway, and past it', async () => {
    const { b } = await waiting(await unverified());
    edit(b);
    const actions = actionsOf(b);
    await b.openStatic(SITE);
    await settled();
    expect(b.toasts.at(-1)).toContain('couldn\'t be fully verified');
    expect(b.toasts.at(-1)).toContain('Your edits are kept with it');
    expect(ms(b)).toEqual([]);
    actions.at(-1)!.onClick();
    await settled();
    expect(shown(b)).toEqual(EDITED);
    // Applied once: the next scan is not offered it.
    expect(offerSessionAwaitingScan()).toBeNull();
  });

  it('keeps the edits when Apply anyway is pressed after the scan was closed', async () => {
    const { b } = await waiting(await unverified());
    edit(b);
    const actions = actionsOf(b);
    await b.openStatic(SITE);
    await settled();
    b.closeScan();
    actions.at(-1)!.onClick();
    await settled();
    expect(b.toasts.at(-1)).toBe('Session not applied: no scan is open. The session waits for its scan. Your edits are kept with it.');
    expect(ms(b)).toEqual([]);
    await b.openStatic(SITE);
    await settled();
    actions.at(-1)!.onClick();
    await settled();
    expect(shown(b)).toEqual(EDITED);
  });

  it('keeps the edits when the session conflicts with the frame of the scan', async () => {
    const { b } = await waiting(await saved());
    edit(b);
    const load = b.io.loadSession;
    Object.assign(b.io, { loadSession: async () => ({ ...(await load()), detectSessionSpatialConflict: () => ({ conflicts: [{ field: 'axis', reason: 'another up axis' }] }) }) });
    await b.openStatic(SITE);
    await settled();
    expect(b.toasts.at(-1)).toContain('conflicts with this scan (another up axis)');
    expect(b.toasts.at(-1)).toContain('Your edits are kept with it');
    Object.assign(b.io, { loadSession: load });
    b.closeScan();
    await b.openStatic(SITE);
    await settled();
    expect(shown(b)).toEqual(EDITED);
  });

  it('keeps the edits when the scan is closed while the session is checked', async () => {
    const { b } = await waiting(await saved());
    edit(b);
    b.confirm.mockImplementationOnce(() => { b.closeScan(); return Promise.resolve(true); });
    await b.openStatic(SITE);
    await settled();
    expect(b.toasts.at(-1)).toContain('the active scan changed');
    expect(b.toasts.at(-1)).toContain('Your edits are kept with it');
    await b.openStatic(SITE);
    await settled();
    expect(shown(b)).toEqual(EDITED);
  });

  it('keeps the edits of an item that has no id in the file', async () => {
    const doc = await saved();
    delete (doc.measurements[1] as { id?: string }).id;
    delete (doc.annotations[1] as { id?: string }).id;
    const { b } = await waiting(doc);
    ms(b)[1]!.name = 'Crest';
    b.work.annotate.remove(as(b)[1]!.id);
    await b.openStatic(SITE);
    await settled();
    expect(ms(b).map((x) => x.name)).toEqual(['m1', 'Crest', 'm3']);
    expect(as(b).map((x) => x.id)).toEqual(['a1']);
  });

  it('says that the file is without the edits only when there are some', async () => {
    const { b } = await waiting(await saved());
    const refusal = (): string | null => sessionSaveRefusal({ hasScan: false, heldWork: false, savedViews: 0 });
    expect(refusal()).toMatch(/The file you imported keeps the work until then\.$/);
    m(b, 'm1')!.name = 'Crest';
    expect(refusal()).toMatch(/keeps the work until then, without edits made since\.$/);
  });

  it('reads the file as it is when the user imports it again', async () => {
    const { b, file } = await waiting(await saved());
    edit(b);
    await b.openStatic(SITE);
    await settled();
    expect(await runImport(file, {}, b.io)).toBe(true);
    expect(ms(b).map((x) => x.name)).toEqual(['m1', 'm2', 'm3']);
    expect(heldSessionWork()).toBeNull();
  });
});

describe('a waiting session over the real controllers', () => {
  /** The app over an annotation and a measure controller of its own. */
  async function real() {
    installFakeDom({ ns: true, textarea: true });
    (globalThis as unknown as { document: Record<string, unknown> }).document.body = { classList: { add: () => {}, remove: () => {} } };
    (globalThis as unknown as { window: Record<string, unknown> }).window.addEventListener = () => {};
    const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const annotate = new AnnotationController();
    const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
    measure.setContext({ worldUp: [0, 0, 1], origin: null });
    measure.setCrsKnown(true);
    measure.setUnitToMetres(1);
    const b = await app({ annotate, measure });
    return { b, annotate, measure };
  }

  it('counts nothing until an item is edited, and keeps the edits when the scan opens', async () => {
    const doc = await saved();
    const { b, annotate, measure } = await real();
    await runImport(sessionFile(doc), {}, b.io);
    // The unit of the page changes, which writes the trust grades again.
    measure.setUnitToMetres(0.3048);
    expect(pendingSessionEdits()).toEqual({ measurements: 0, annotations: 0, views: 0 });
    measure.renameMeasurement('m2', 'Crest');
    measure.removeMeasurement('m3');
    annotate.update('a1', { note: 'Wet' });
    annotate.remove('a2');
    expect(pendingSessionEdits()).toEqual({ measurements: 2, annotations: 2, views: 0 });
    await b.openStatic(SITE);
    await settled();
    expect(measure.getMeasurements().map((x) => x.name)).toEqual(['m1', 'Crest']);
    expect(annotate.getAnnotations().map((x) => [x.id, x.note])).toEqual([['a1', 'Wet']]);
  });

  it.each([['only the app wrote on it', false], ['an item was renamed', true]])('while the index of a large LAS is built, asks only when the work was edited (%s)', async (_what, edits) => {
    const doc = await saved();
    Object.assign(doc.measurements[0]!, { kind: 'profile', profileChart: [{ distance: 0, height: 1 }, { distance: 5, height: 2 }] });
    const { b, measure } = await real();
    await runImport(sessionFile(doc), {}, b.io);
    const { asked } = asks(b, 'cancel');
    await b.open(() => {
      // The preview: its unit, and its points under the profile.
      measure.setUnitToMetres(0.3048);
      measure.setProfileSampler(() => [{ distance: 0, height: 7 }, { distance: 5, height: 8 }]);
      measure.resampleProfilesInPlace();
      expect(measure.getMeasurements()[0]!.profileChart![0]!.height).toBe(7);
      if (edits) measure.renameMeasurement('m2', 'Crest');
    });
    expect(asked).toHaveLength(edits ? 1 : 0);
    expect(b.viewer.hasStreamingCloud).toBe(!edits);
    expect(measure.getMeasurements().map((x) => x.name)).toEqual(edits ? ['m1', 'Crest', 'm3'] : []);
    expect(pendingSessionWaits()).toBe(edits);
  });
});

describe('a waiting session when a streamed scan opens', () => {
  it('names the work, edits included, before a COPC, EPT or 3D Tiles scan opens', async () => {
    const { b } = await waiting(await saved());
    edit(b);
    const { asked, replaceGuard } = asks(b, 'cancel');
    await expect(guardReplacedWork({ getViewer: () => b.viewer as never, replaceGuard }, 'site.copc.laz')).rejects.toThrow();
    expect(asked[0]!.message).toContain('3 measurements, 1 annotation, 1 saved view');
  });

  it('asks before a large LAS replaces edited work, and Cancel keeps the work and the session', async () => {
    const { b } = await waiting(await saved());
    m(b, 'm1')!.name = 'Crest';
    const { asked } = asks(b, 'cancel');
    const during = vi.fn();
    await b.open(during);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.message).toBe(`Opening ${NAME} discards the edits made to the session that waits for its scan: 1 measurement.\nThis cannot be undone from the viewer.`);
    expect(asked[0]).not.toHaveProperty('alternateLabel');
    expect(during).not.toHaveBeenCalled();
    expect(pendingSessionWaits()).toBe(true);
    expect(m(b, 'm1')!.name).toBe('Crest');
  });

  it('opens it after Replace, and asks nothing when nothing was edited', async () => {
    for (const edited of [true, false]) {
      const { b } = await waiting(await saved());
      if (edited) m(b, 'm1')!.name = 'Crest';
      const { asked } = asks(b, 'confirm');
      await b.open(() => {});
      expect(asked).toHaveLength(edited ? 1 : 0);
      expect(b.viewer.hasStreamingCloud).toBe(true);
      expect(b.toasts.join(' ')).toContain('so its work was cleared');
      expect(ms(b)).toEqual([]);
      b.closeScan();
    }
  });

  it('asks again when the work is edited while the index is built, and Cancel keeps the work and the session', async () => {
    const { b } = await waiting(await saved());
    const { asked } = asks(b, 'cancel');
    await b.open(() => { m(b, 'm1')!.name = 'Crest'; b.work.annotate.remove('a2'); });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.message).toContain('discards the edits made to the session that waits for its scan: 1 measurement, 1 annotation.');
    expect(asked[0]).not.toHaveProperty('alternateLabel');
    expect(b.viewer.hasStreamingCloud).toBe(false);
    expect(pendingSessionWaits()).toBe(true);
    expect(ms(b).map((x) => x.name)).toEqual(['Crest', 'm2', 'm3']);
    await b.openStatic(SITE);
    await settled();
    expect(ms(b).map((x) => x.name)).toEqual(['Crest', 'm2', 'm3']);
    expect(as(b).map((x) => x.id)).toEqual(['a1']);
  });

  it('asks a second time only for edits made since the first answer', async () => {
    for (const again of [true, false]) {
      const { b } = await waiting(await saved());
      m(b, 'm1')!.name = 'Crest';
      const { asked } = asks(b, 'confirm');
      await b.open(() => { if (again) m(b, 'm1')!.name = 'Ridge'; });
      expect(asked).toHaveLength(again ? 2 : 1);
      expect(b.viewer.hasStreamingCloud).toBe(true);
      expect(b.toasts.join(' ')).not.toContain('were lost');
      b.closeScan();
    }
  });

  it('counts neither the work placed on the preview nor a profile sampled over it as an edit', async () => {
    const doc = await saved();
    Object.assign(doc.measurements[0]!, { kind: 'profile', profileChart: [{ distance: 0, height: 1 }] });
    const { b } = await waiting(doc);
    const { asked } = asks(b, 'cancel');
    await b.open((o) => {
      place(b, o, 'p');
      Object.assign(m(b, 'm1')!, { profileChart: [{ distance: 0, height: 9 }], profileChartResidentOnly: true, profileCorridorWidth: 0.5, profileGroundPercentile: 25 });
    });
    expect(asked).toEqual([]);
    expect(b.viewer.hasStreamingCloud).toBe(true);
    expect(ms(b).map((x) => x.id)).toEqual(['mp']);
    expect(b.toasts).toContain('The imported session was not applied to this streamed scan, so its work was cleared. Import it again to check it against this scan.');
  });

  it('names the edits made after the last answer in the message', async () => {
    const { b } = await waiting(await saved());
    asks(b, 'confirm');
    const attach = b.viewer.attachStreamingCloud;
    let attached = 0;
    b.viewer.attachStreamingCloud = (s) => { if (++attached === 2) m(b, 'm1')!.name = 'Crest'; return attach(s); };
    await b.open(() => {});
    expect(attached).toBe(2);
    expect(b.toasts.join(' ')).toContain('Import it again to check it against this scan. Edits made to 1 measurement while the scan opened were lost.');
  });

  it('asks again before a stored index is reopened, and Cancel builds no other', async () => {
    const env = makeEnv(new ArrayBufferRangeSource(BYTES), fakeOpfs({ syncAccess: true, fileMove: true }));
    const builds = vi.spyOn(env, 'runIndex');
    const big = new File([BYTES], NAME);
    const openBig = async (b: App): Promise<void> => { heavy.env = env; await openScan(big, b.deps); await settled(); };
    const first = await app();
    await openBig(first);
    first.closeScan();
    await settled();
    expect(builds).toHaveBeenCalledTimes(1);
    const { b } = await waiting(await saved());
    m(b, 'm1')!.name = 'Crest';
    const { asked, answer } = asks(b, 'confirm');
    const range = env.openRange!;
    env.openRange = (f) => { if (asked.length === 1) { m(b, 'm1')!.name = 'Ridge'; answer.choice = 'cancel'; } return range(f); };
    await openBig(b);
    expect(asked).toHaveLength(2);
    expect(builds).toHaveBeenCalledTimes(1);
    expect(b.viewer.hasStreamingCloud).toBe(false);
    expect(pendingSessionWaits()).toBe(true);
    expect(ms(b).map((x) => x.name)).toEqual(['Ridge', 'm2', 'm3']);
  });

  it('names late edits too when a COPC, EPT or 3D Tiles scan opens', async () => {
    const { b } = await waiting(await saved());
    m(b, 'm1')!.name = 'Crest';
    const { replaceGuard } = asks(b, 'confirm');
    const decision = await guardReplacedWork({ getViewer: () => b.viewer as never, replaceGuard }, 'site.copc.laz');
    note(b, 'a1', { note: 'Wet' });
    settleReplacedWork(b.streaming, decision);
    dropPendingSessionForStream((t) => { b.toasts.push(t); }, () => {}, 'site.copc.laz');
    expect(b.toasts.at(-1)).toMatch(/Edits made to 1 annotation while the scan opened were lost\.$/);
  });

  it('leaves the edits a question counted out of that message', async () => {
    const { b } = await waiting(await saved());
    m(b, 'm1')!.name = 'Crest';
    const { asked } = asks(b, 'confirm');
    const attach = b.viewer.attachStreamingCloud;
    let attached = 0;
    b.viewer.attachStreamingCloud = (s) => { if (++attached === 2) m(b, 'm2')!.name = 'Toe'; return attach(s); };
    await b.open(() => {});
    expect(asked).toHaveLength(1);
    expect(b.toasts.join(' ')).toContain('Edits made to 1 measurement while the scan opened were lost.');
  });

  it('asks no second time when an edit was only undone since the first answer', async () => {
    const { b } = await waiting(await saved());
    m(b, 'm1')!.name = 'Crest';
    m(b, 'm2')!.name = 'Toe';
    const { asked } = asks(b, 'confirm');
    await b.open(() => { m(b, 'm1')!.name = 'm1'; });
    expect(asked).toHaveLength(1);
    expect(b.viewer.hasStreamingCloud).toBe(true);
    expect(b.toasts.join(' ')).not.toContain('were lost');
  });

  it.each([['cancel', ['Replace the waiting session?', 'Discard the edits to the waiting session?']], ['confirm', ['Replace the waiting session?']]] as const)('waits for the answer about an import before it asks, and the open goes on (%s)', async (choice, titles) => {
    const a = await app({ statics: [FAR] });
    const theirs = new File([JSON.stringify(a.save())], 'other.olvsession');
    a.closeScan();
    const { b } = await waiting(await saved());
    const asked: string[] = [];
    let answer = (_c: ConfirmChoice): void => {};
    const replaceGuard = (r: ReplaceRequest) => requestReplace(r, { work: () => work(b), confirm: (o) => { asked.push(o.title!); return new Promise((done) => { answer = done; }); } });
    Object.assign(b.streaming, { replaceGuard });
    Object.assign(b.io, { confirmReplace: replaceGuard });
    let importing: Promise<boolean> | undefined;
    const opening = b.open(async () => {
      m(b, 'm1')!.name = 'Crest';
      importing = runImport(theirs, {}, b.io);
      await settled();
    });
    await settled();
    await settled();
    expect(asked).toEqual(['Replace the waiting session?']);
    answer(choice);
    expect(await importing).toBe(false);
    await settled();
    expect(asked).toEqual(titles);
    answer('confirm');
    await opening;
    expect(b.viewer.hasStreamingCloud).toBe(true);
    expect(ms(b)).toEqual([]);
  });
});

describe('another session imported while an edited one waits', () => {
  /** A session on `far.las`, or one that matches `site.las`. */
  async function other(site: StaticLayer): Promise<File> {
    const a = await app({ statics: [site] });
    ms(a).push({ id: 'other', kind: 'distance', name: 'other', closed: false, points: PLACED.map((p) => [...p]), owner: { layerId: a.identity.stableIdFor(site.id)!, frame: 'project' } } as unknown as Measurement);
    const doc = a.save();
    a.closeScan();
    return new File([JSON.stringify(doc)], 'other.olvsession');
  }
  /** An edited session refused on `far.las`, which is open. */
  async function refused(edits = true) {
    const doc = await saved();
    const theirs = await other(FAR);
    const elsewhere = await other({ ...SITE, id: 's3', name: 'third.las', origin: [500000, 5300000, 0] });
    const { b } = await waiting(doc);
    if (edits) edit(b);
    await b.openStatic(FAR);
    await settled();
    b.toasts.length = 0;
    const q = asks(b, 'cancel');
    Object.assign(b.io, { confirmReplace: q.replaceGuard });
    return { b, theirs, elsewhere, ...q };
  }

  it.each([['that applies', 'theirs'], ['refused on the open scan too', 'elsewhere']] as const)('asks before a session %s takes its place, and Cancel keeps the edits', async (_what, which) => {
    const r = await refused();
    const { b, asked, answer } = r;
    expect(await runImport(r[which], {}, b.io)).toBe(false);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.message).toBe('Importing other.olvsession replaces “s.olvsession”, which waits for its scan with your edits.\nThis cannot be undone from the viewer.');
    expect(asked[0]).not.toHaveProperty('alternateLabel');
    expect(b.toasts).toEqual(['Session not imported. Your current work is unchanged.']);
    expect(ms(b)).toEqual([]);
    answer.choice = 'confirm';
    b.closeScan();
    await b.openStatic(SITE);
    await settled();
    expect(shown(b)).toEqual(EDITED);
  });

  it.each([['that applies', 'theirs'], ['refused on the open scan too', 'elsewhere']] as const)('is replaced after Replace by a session %s, and the message says the edits are lost', async (_what, which) => {
    const r = await refused();
    r.answer.choice = 'confirm';
    expect(await runImport(r[which], {}, r.b.io)).toBe(which === 'theirs');
    expect(r.asked).toHaveLength(1);
    expect(r.b.toasts.at(-1)).toContain('“s.olvsession”, imported earlier and still waiting for its scan, was replaced, and the edits made to it are lost.');
  });

  it('changes nothing when a scan opened while the question was open', async () => {
    const { b, elsewhere } = await refused();
    let answer = (_c: ConfirmChoice): void => {};
    Object.assign(b.io, { confirmReplace: (r: ReplaceRequest) => requestReplace(r, { work: () => work(b), confirm: () => new Promise((done) => { answer = done; }) }) });
    const importing = runImport(elsewhere, {}, b.io);
    await settled();
    b.closeScan();
    await b.openStatic({ ...SITE, id: 's3', name: 'third.las', origin: [500000, 5300000, 0] });
    await settled();
    answer('confirm');
    expect(await importing).toBe(false);
    expect(b.toasts.at(-1)).toBe('Session not applied: the active scan changed while it was importing.');
    b.closeScan();
    await b.openStatic(SITE);
    await settled();
    expect(shown(b)).toEqual(EDITED);
  });

  it('waits on with its edits when the question about work on another scan is cancelled', async () => {
    const { b, asked, answer } = await refused();
    ms(b).push({ id: 'far', kind: 'distance', name: 'far', closed: false, points: PLACED.map((p) => [...p]), owner: { layerId: b.identity.stableIdFor(FAR.id)!, frame: 'project' } } as unknown as Measurement);
    await b.openStatic(SITE);
    await settled();
    expect(asked).toHaveLength(1);
    expect(b.toasts.at(-1)).toContain('Session not imported. Your current work is unchanged. The session waits for its scan. Your edits are kept with it.');
    expect(ms(b).map((x) => x.id)).toEqual(['far']);
    answer.choice = 'confirm';
    b.closeScan();
    await b.openStatic(SITE);
    await settled();
    expect(shown(b)).toEqual(EDITED);
  });

  it('asks nothing when the session that waits was not edited', async () => {
    const r = await refused(false);
    expect(await runImport(r.theirs, {}, r.b.io)).toBe(true);
    expect(r.asked).toEqual([]);
    expect(r.b.toasts.at(-1)).toContain('“s.olvsession”, imported earlier and still waiting for its scan, was replaced. Import it again to restore it.');
  });

  it.each([['cancel', EDITED], ['confirm', null]] as const)('asks while the edited one is checked against the scan that opened (%s)', async (choice, after) => {
    const doc = await saved();
    const mine = await other(SITE);
    const { b } = await waiting(doc);
    edit(b);
    const { asked } = asks(b, choice);
    Object.assign(b.io, { confirmReplace: (r: ReplaceRequest) => b.streaming.replaceGuard!(r) });
    // The checksum of the scan takes its time, and the user imports another session meanwhile.
    let go = (): void => {};
    const held = new Promise<void>((r) => { go = r; });
    const digest = b.io.sourceIdentity!.digest;
    let first = true;
    Object.assign(b.io.sourceIdentity!, { digest: async (id: string | null) => { if (first) { first = false; await held; } return digest(id); } });
    await b.openStatic(SITE);
    const importing = runImport(mine, {}, b.io);
    await settled();
    go();
    expect(await importing).toBe(choice === 'confirm');
    await settled();
    expect(asked[0]!.message).toContain('replaces “s.olvsession”, which waits for its scan with your edits.');
    if (after) expect(shown(b)).toEqual(after); else expect(ms(b).map((x) => x.id)).toEqual(['other']);
  });
});

describe('another session refused on the preview of a large LAS while one waits in the scene', () => {
  it.each([['edited', true], ['not edited', false]])('asks only when that one was edited (%s)', async (_what, edits) => {
    const a = await app({ statics: [FAR] });
    ms(a).push({ id: 'other', kind: 'distance', name: 'other', closed: false, points: PLACED.map((p) => [...p]) } as unknown as Measurement);
    const theirs = new File([JSON.stringify(a.save())], 'other.olvsession');
    a.closeScan();
    const { b } = await waiting(await saved());
    const { asked } = asks(b, 'cancel');
    Object.assign(b.io, { confirmReplace: (r: ReplaceRequest) => b.streaming.replaceGuard!(r) });
    let left: string[] = [];
    await b.open(async (o) => {
      place(b, o, 'p');
      if (edits) m(b, 'm1')!.name = 'Crest';
      expect(await runImport(theirs, {}, b.io)).toBe(false);
      left = ms(b).map((x) => x.name);
      b.cancel();
    });
    expect(asked.map((q) => q.title)).toEqual(edits ? ['Replace the waiting session?'] : []);
    expect(left).toEqual(edits ? ['Crest', 'm2', 'm3', 'Distance 1'] : ['Distance 1']);
    if (!edits) expect(b.toasts.join(' ')).toContain('“s.olvsession”, imported earlier and still waiting for its scan, was replaced. Import it again');
  });
});

it('says that an edited session is lost when it is refused after another took its place', async () => {
  const a = await app({ statics: [{ ...SITE, id: 's3', name: 'third.las', origin: [500000, 5300000, 0] }] });
  const theirs = new File([JSON.stringify(a.save())], 'other.olvsession');
  a.closeScan();
  const { b } = await waiting(await saved(true));
  edit(b);
  const { asked } = asks(b, 'confirm');
  Object.assign(b.io, { confirmReplace: (r: ReplaceRequest) => b.streaming.replaceGuard!(r) });
  let answer = (_ok: boolean): void => {};
  let importing: Promise<boolean> | undefined;
  const digest = b.io.sourceIdentity!.digest;
  Object.assign(b.io.sourceIdentity!, { digest: async (id: string | null) => { importing ??= runImport(theirs, {}, b.io); await importing; return digest(id); } });
  b.confirm.mockImplementation(() => new Promise<boolean>((r) => { answer = r; }));
  await b.openStatic(SITE);
  await settled();
  expect(await importing).toBe(false);
  expect(asked).toHaveLength(1);
  answer(false);
  await settled();
  expect(b.toasts.at(-1)).toContain('this one is not kept, and the edits made to it are lost.');
});

describe('a waiting session whose file cannot be read when its scan opens', () => {
  it.each([['edited', true], ['not edited', false]])('is applied from the text read at import (%s)', async (_what, edits) => {
    const { b, file } = await waiting(await saved());
    if (edits) edit(b);
    Object.assign(file, { text: () => Promise.reject(new Error('The file could not be read.')) });
    await b.openStatic(SITE);
    await settled();
    expect(b.errors).toEqual([]);
    expect(ms(b).map((x) => x.name)).toEqual(edits ? ['m1', 'Crest', 'new'] : ['m1', 'm2', 'm3']);
  });

  it('waits on with its edits when the import fails', async () => {
    const { b } = await waiting(await saved());
    edit(b);
    const load = b.io.loadSession;
    Object.assign(b.io, { loadSession: () => Promise.reject(new Error('A part of the app did not load')) });
    await b.openStatic(SITE);
    await settled();
    expect(b.errors).toEqual(['A part of the app did not load. The session waits for its scan. Your edits are kept with it.']);
    Object.assign(b.io, { loadSession: load });
    b.closeScan();
    await b.openStatic(SITE);
    await settled();
    expect(shown(b)).toEqual(EDITED);
  });
});

it('keeps the attached files of a review package session that was not edited past a scan that is not its own', async () => {
  const doc = await saved();
  Object.assign(doc.annotations[0]!, { attachments: [REF] });
  const { b } = await waiting(doc);
  b.work.annotate.attachments.put(REF, PHOTO);
  await b.openStatic(FAR);
  await settled();
  expect(b.work.annotate.attachments.get(REF)).toBeUndefined();
  b.closeScan();
  await b.openStatic(SITE);
  await settled();
  expect(as(b)[0]!.attachments).toEqual([REF]);
  expect(b.work.annotate.attachments.get(REF)).toBeDefined();
});
