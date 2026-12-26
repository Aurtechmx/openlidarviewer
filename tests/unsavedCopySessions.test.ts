/**
 * A session made on an editable copy that was not saved, and the clip box of a
 * layer that is not open. The copy is recorded with its layer too, so it is
 * known beside another active layer. A session imported with no scan open is
 * kept while the scan its copy was made from opens as a stream, and goes on the
 * copy when that is made again.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { markMemoryCopySaved, rememberMemoryCopy, unsavedCopiesOf, unsavedCopyNotes } from '../src/app/memoryCopies';
import { guardReplacedWork, activateCommittedStreamingCloud, type OpenStreamingDeps } from '../src/app/openStreaming';
import { heldSessionClip, heldSessionWork, holdSessionClip, holdSessionWork, offerSessionAwaitingScan, pendingSessionWaits } from '../src/app/pendingSessionRestore';
import { requestReplace, type ReplaceRequest } from '../src/app/discardGuard';
import type { ConfirmOptions } from '../src/ui/Modal';
import type { DiscardableWork } from '../src/app/closeScanGuard';
import { importSession as runImport } from '../src/app/sessionIo';
import { heldWorkToJson } from '../src/app/heldWorkDoc';
import { restoreStoredHeldWork } from '../src/app/heldWorkRestore';
import { cloudFileOf, markSourceDigestSettled } from '../src/io/sourceFiles';
import { parseSessionProjectFrame } from '../src/io/sessionFrame';
import type { ClipBox } from '../src/render/clip/clipBox';
import type { Measurement } from '../src/render/measure/types';
import { app, fileBytes, sessionFile, settled, useSessionScenes, type App, type Doc, type StaticLayer } from './support/sessionScenes';

useSessionScenes();

const COPY: StaticLayer = { id: 's1', name: 'survey-clip.las', origin: [400000, 5200000, 0] };
const OTHER: StaticLayer = { id: 's2', name: 'other.las', origin: [400000, 5200000, 0] };
const PARENT = 'survey.copc.laz';
const BOUNDS = [-8, -8, -1000, 8, 8, 1000];
const HOW = `survey-clip.las was a copy of a clip of ${PARENT} held only in memory. If it was not saved, make the copy again from ${PARENT} with the same clip box: X -8 to 8, Y -8 to 8, Z -1000 to 1000 in the Advanced fields of the Clip box page.`;

/** The layer `id` is a copy that was not saved. */
function asCopy(a: App, id: string, fingerprint?: string): File {
  const file = cloudFileOf(a.clouds.get(id)!)!;
  rememberMemoryCopy(file, PARENT, [], { min: BOUNDS.slice(0, 3), max: BOUNDS.slice(3) }, fingerprint);
  return file;
}
const distance = (id: string): Measurement => ({ id, kind: 'distance', name: id, closed: false, points: [[1, 2, 3], [4, 5, 6]] }) as unknown as Measurement;
const record = (doc: Doc, name: string) => doc.projectFrame!.layers.find((l) => l.sourceName === name)!;

/** A session on the copy with one distance; `beside` has another layer open and active. */
async function onCopy(beside = false, copy = COPY, fingerprint?: string): Promise<Doc> {
  const a = await app({ statics: beside ? [OTHER, copy] : [copy] });
  asCopy(a, 's1', fingerprint);
  a.deps.scans.setActive('s1');
  a.work.measure.getMeasurements().push({ ...distance('m1'), owner: { layerId: a.identity.stableIdFor('s1')!, frame: 'project' } } as Measurement);
  if (beside) a.deps.scans.setActive('s2');
  return a.save();
}

describe('the record of an unsaved copy', () => {
  it('is on its layer when another layer is active', async () => {
    const doc = await onCopy(true);
    expect(doc.scanSummary).toMatchObject({ fileName: 'other.las' });
    expect(doc.scanSummary).not.toHaveProperty('unsavedCopyOf');
    expect(record(doc, 'survey-clip.las')).toMatchObject({ unsavedCopyOf: PARENT, unsavedCopyBox: BOUNDS });
    expect(record(doc, 'other.las')).not.toHaveProperty('unsavedCopyOf');
    expect(unsavedCopyNotes(doc)).toBe(` ${HOW}`);
  });

  it('is not written for a copy that was saved', async () => {
    const a = await app({ statics: [OTHER, COPY] });
    markMemoryCopySaved(asCopy(a, 's1'));
    expect(JSON.stringify(a.save())).not.toContain('unsavedCopy');
  });

  it('is read by the rules of the summary, and a file without it opens as before', async () => {
    const frame = (await onCopy(true)).projectFrame!;
    const read = (over: object) => parseSessionProjectFrame({ ...frame, layers: [{ ...frame.layers[0]!, unsavedCopyOf: PARENT, unsavedCopyBox: BOUNDS, ...over }] }).layers[0]!;
    expect(read({})).toMatchObject({ unsavedCopyOf: PARENT, unsavedCopyBox: BOUNDS });
    expect(read({ unsavedCopyBox: [1, 2] })).not.toHaveProperty('unsavedCopyBox');
    const unsavedCopyFingerprint = `olvsrc1-copc:${'a'.repeat(64)}`;
    expect(read({ unsavedCopyFingerprint })).toMatchObject({ unsavedCopyFingerprint });
    expect(read({ unsavedCopyFingerprint: 'x' })).not.toHaveProperty('unsavedCopyFingerprint');
    for (const bad of [7, '', 'x'.repeat(501)]) {
      expect(read({ unsavedCopyOf: bad })).not.toHaveProperty('unsavedCopyOf');
      expect(read({ unsavedCopyOf: bad })).not.toHaveProperty('unsavedCopyBox');
    }
    expect(read({ unsavedCopyOf: undefined, unsavedCopyBox: undefined })).toEqual(frame.layers.map(({ unsavedCopyOf: _of, unsavedCopyBox: _box, ...l }) => l)[0]);
  });

  it('is named once for a copy that is the active layer and a layer of the frame', async () => {
    const a = await app({ statics: [COPY, OTHER] });
    asCopy(a, 's1');
    const doc = a.save();
    expect(doc.scanSummary!.unsavedCopyOf).toBe(PARENT);
    expect(record(doc, 'survey-clip.las').unsavedCopyOf).toBe(PARENT);
    expect(unsavedCopiesOf(doc)).toHaveLength(1);
    expect(unsavedCopiesOf({})).toEqual([]);
  });
});

describe('the notice for a session of an unsaved copy', () => {
  it('says how to make the copy again when it was beside the active layer, with no scan open and with the other one open', async () => {
    const doc = await onCopy(true);
    const empty = await app();
    expect(await runImport(sessionFile(doc), {}, empty.io)).toBe(true);
    expect(empty.toasts.at(-1)).toContain(HOW);
    empty.closeScan();
    const b = await app({ statics: [OTHER] });
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
    expect(b.toasts.at(-1)).toContain('1 item is waiting for its scan (“survey-clip.las”)');
    expect(b.toasts.at(-1)).toContain(HOW);
  });

  it('says it when the session is refused on another scan, and not for a scan opened from a file', async () => {
    const doc = await onCopy();
    const far: StaticLayer = { id: 's9', name: 'far.las', origin: [100000, 100000, 0] };
    const b = await app({ statics: [far] });
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(false);
    expect(b.toasts.at(-1)).toContain('It will be applied when “survey-clip.las” opens.');
    expect(b.toasts.at(-1)).toContain(HOW);
    const plain = JSON.parse(JSON.stringify(doc).replaceAll('unsavedCopyOf', 'noCopyOf')) as Doc;
    expect(await runImport(sessionFile(plain), {}, b.io)).toBe(false);
    expect(b.toasts.at(-1)).toContain('It will be applied when “survey-clip.las” opens.');
    expect(b.toasts.at(-1)).not.toContain('memory');
  });

  /** A COPC scan with the extents and the count of the copy: its content fingerprint is of another kind, so it cannot tell the two apart. */
  const wholeScan = async (): Promise<App> => {
    const b = await app({ statics: [{ ...COPY, id: 's9', name: 'survey.las' }] });
    Object.assign(b.clouds.get('s9')!, { sourceDigest: `olvsrc1-copc:${'a'.repeat(64)}` });
    return b;
  };

  it('keeps the session for the copy when the open scan has the same extents, as with a clip box around the whole scan', async () => {
    const doc = await onCopy();
    const b = await wholeScan();
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(false);
    expect(b.toasts.at(-1)).toContain('couldn\'t be fully verified');
    expect(b.toasts.at(-1)).toContain(HOW);
    expect(b.work.measure.getMeasurements()).toEqual([]);
    await b.openStatic(COPY);
    await settled();
    expect(b.work.measure.getMeasurements().map((m) => m.points)).toEqual([[[1, 2, 3], [4, 5, 6]]]);
  });

  it('does not keep a session of a scan opened from a file after that question', async () => {
    const plain = JSON.parse(JSON.stringify(await onCopy()).replaceAll('unsavedCopyOf', 'noCopyOf')) as Doc;
    const b = await wholeScan();
    expect(await runImport(sessionFile(plain), {}, b.io)).toBe(false);
    expect(b.toasts.at(-1)).toContain('couldn\'t be fully verified');
    expect(offerSessionAwaitingScan()).toBeNull();
  });
});

describe('opening the scan a waiting session’s copy was made from', () => {
  const streamDeps = (b: App): OpenStreamingDeps => new Proxy({
    showToast: (m: string) => { b.toasts.push(m); }, getViewer: () => b.viewer, bookmarks: b.bookmarks, refreshViewsUI: () => {}, restoreHeldWork: () => {},
    retireSceneState: () => b.viewer.setClip(null),
  } as Record<string, unknown>, { get: (t, k) => (k in t ? t[k as string] : new Proxy(vi.fn(), { get: () => vi.fn() })) }) as unknown as OpenStreamingDeps;
  const stream = (name: string, sourceDigest: string | null = null) => ({ kind: 'copc' as const, name, sourcePointCount: 1, sourceDigest, crs: () => null });
  const work = (b: App): DiscardableWork => ({ measurements: b.work.measure.getMeasurements().length, annotations: b.work.annotate.getAnnotations().length, views: b.views().length, classEdits: false, results: 0 });

  /** The session waits on an empty viewer. */
  async function waiting(over: (doc: Doc) => void = () => {}, fingerprint?: string): Promise<App> {
    const doc = await onCopy(false, COPY, fingerprint);
    over(doc);
    const b = await app();
    await runImport(sessionFile(doc), {}, b.io);
    expect(pendingSessionWaits()).toBe(true);
    expect(b.work.measure.getMeasurements()).toHaveLength(doc.measurements.length);
    b.toasts.length = 0;
    return b;
  }
  /** What the replace question would count for `name`. */
  async function atRisk(b: App, name: string, fingerprint?: string): Promise<DiscardableWork> {
    let asked: ReplaceRequest | null = null;
    await guardReplacedWork({ getViewer: () => b.viewer as never, replaceGuard: async (r) => { asked = r; return 'none'; } }, name, fingerprint);
    const w = work(b);
    return asked!.scope ? asked!.scope(w) : w;
  }

  it('counts none of the session’s work as lost, and any work placed beside it', async () => {
    const b = await waiting();
    expect(await atRisk(b, 'SURVEY.copc.laz')).toMatchObject({ measurements: 0, annotations: 0, views: 0 });
    expect(await atRisk(b, 'another.copc.laz')).toMatchObject({ measurements: 1 });
    b.work.measure.getMeasurements().push(distance('mine'));
    expect(await atRisk(b, PARENT)).toMatchObject({ measurements: 1 });
  });

  it('counts the restored work that was edited while it waited, and not the rest', async () => {
    const b = await waiting((doc) => {
      doc.measurements.push({ ...doc.measurements[0]!, id: 'm2', name: 'm2' });
      doc.annotations.push(...['a1', 'a2'].map((id) => ({ id, title: id, type: 'note' as const, createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 } })));
      doc.views.push(...['View 1', 'View 2'].map((name) => ({ name, camera: { position: [1, 2, 3] as [number, number, number], target: [0, 0, 0] as [number, number, number] } })));
    });
    expect(work(b)).toMatchObject({ measurements: 2, annotations: 2, views: 2 });
    expect(await atRisk(b, PARENT)).toMatchObject({ measurements: 0, annotations: 0, views: 0 });
    b.work.measure.getMeasurements().find((m) => m.id === 'm2')!.name = 'Crest';
    b.work.annotate.loadAnnotations(b.work.annotate.getAnnotations().map((a) => (a.id === 'a1' ? { ...a, note: 'Wet' } : { ...a })));
    b.bookmarks.rename(1, 'Toe');
    expect(await atRisk(b, PARENT)).toMatchObject({ measurements: 1, annotations: 1, views: 1 });
  });

  it('counts a deleted item as an edit, since the copy takes the session as saved', async () => {
    const b = await waiting((doc) => {
      doc.annotations.push({ id: 'a1', title: 'a1', type: 'note', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 } });
      doc.views.push(...['View 1', 'View 2'].map((name) => ({ name, camera: { position: [1, 2, 3] as [number, number, number], target: [0, 0, 0] as [number, number, number] } })));
    });
    expect(await atRisk(b, PARENT)).toMatchObject({ measurements: 0, annotations: 0, views: 0 });
    b.work.measure.removeMeasurement('m1');
    b.work.annotate.remove('a1');
    b.bookmarks.remove(0);
    expect(await atRisk(b, PARENT)).toMatchObject({ measurements: 1, annotations: 1, views: 1 });
  });

  it('does not count a trust grade written again as an edit', async () => {
    const b = await waiting((doc) => { doc.measurements[0]!.trust = { grade: 'green', caption: 'Supported', reasons: [], presentable: true }; });
    expect(b.work.measure.getMeasurements()[0]!.trust).toBeDefined();
    // What the measure controller does with no scan open when the coordinate system changes.
    b.work.measure.getMeasurements()[0]!.trust = undefined;
    expect(await atRisk(b, PARENT)).toMatchObject({ measurements: 0 });
  });

  it('offers no session save for a waiting session that is not one of a copy', async () => {
    const b = await waiting((doc) => { for (const s of [doc.scanSummary!, ...(doc.projectFrame?.layers ?? [])]) delete (s as { unsavedCopyOf?: string }).unsavedCopyOf; });
    const asked: ReplaceRequest[] = [];
    const ask = () => guardReplacedWork({ getViewer: () => b.viewer as never, replaceGuard: async (r) => { asked.push(r); return 'none'; } }, PARENT);
    await ask();
    expect(asked[0]).toMatchObject({ noSave: true });
    expect(asked[0]).not.toHaveProperty('scope');
    b.closeScan();
    await ask();
    expect(asked[1]).not.toHaveProperty('noSave');
  });

  it('offers no session save beside that count, which is refused while a session waits', async () => {
    const b = await waiting();
    b.work.measure.getMeasurements()[0]!.name = 'Crest';
    const asked: ConfirmOptions[] = [];
    const saveSession = vi.fn(async () => false);
    const ask = (name: string) => guardReplacedWork({
      getViewer: () => b.viewer as never,
      replaceGuard: (r) => requestReplace(r, { work: () => work(b), saveSession, confirm: async (o) => { asked.push(o); return 'confirm'; } }),
    }, name);
    expect((await ask(PARENT)).outcome).toBe('replace');
    expect(asked[0]!.message).toContain('discards the edits made to the session that waits for its scan: 1 measurement.');
    expect(asked[0]!.message).toContain('This cannot be undone from the viewer.');
    expect(asked[0]).not.toHaveProperty('alternateLabel');
  });

  it('knows that scan by its content fingerprint when the session has one', async () => {
    const [mine, other] = ['a', 'b'].map((c) => `olvsrc1-copc:${c.repeat(64)}`) as [string, string];
    const kept = async (name: string, digest: string | null, saved?: string): Promise<boolean> => {
      const b = await waiting(undefined, saved);
      const free = (await atRisk(b, name, digest ?? undefined)).measurements === 0;
      activateCommittedStreamingCloud(stream(name, digest), streamDeps(b));
      await settled();
      await b.openStatic(COPY);
      await settled();
      expect(b.work.measure.getMeasurements().length === 1).toBe(free);
      return free;
    };
    // Another scan under the same name, and the same scan under another name.
    expect(await kept(PARENT, other, mine)).toBe(false);
    expect(await kept('renamed.copc.laz', mine, mine)).toBe(true);
    // With no fingerprint on one side the name decides, as does one of another kind.
    expect(await kept(PARENT, other)).toBe(true);
    expect(await kept(PARENT, null, mine)).toBe(true);
    expect(await kept(PARENT, mine, mine)).toBe(true);
    expect(await kept('renamed.copc.laz', other, mine)).toBe(false);
  }, 30_000);

  it('takes the work off the scene, keeps the session and applies it to the copy made again', async () => {
    const b = await waiting();
    activateCommittedStreamingCloud(stream(PARENT), streamDeps(b));
    await settled();
    expect(b.work.measure.getMeasurements()).toEqual([]);
    expect(pendingSessionWaits()).toBe(false);
    expect(b.toasts).toEqual([`The imported session waits for its scan. ${HOW}`]);
    await b.openStatic(COPY);
    await settled();
    expect(b.work.measure.getMeasurements().map((m) => m.points)).toEqual([[[1, 2, 3], [4, 5, 6]]]);
    expect(offerSessionAwaitingScan()).toBeNull();
  });

  it('drops the session on any other stream, and says so', async () => {
    const b = await waiting();
    activateCommittedStreamingCloud(stream('another.copc.laz'), streamDeps(b));
    await settled();
    expect(b.work.measure.getMeasurements()).toEqual([]);
    expect(b.toasts).toEqual([expect.stringContaining('so its work was cleared')]);
    await b.openStatic(COPY);
    await settled();
    expect(b.work.measure.getMeasurements()).toEqual([]);
  });
});

describe('a session restored with its file open twice', () => {
  const FIRST: StaticLayer = { ...COPY, id: 'c1' };
  const SECOND: StaticLayer = { ...COPY, id: 'c2' };
  /** The viewer id of the layer each measurement is on. */
  const on = (b: App): string[] => b.work.measure.getMeasurements().map((m) => b.viewer.clouds().find((id) => b.identity.stableIdFor(id) === m.owner?.layerId) ?? '-');
  /** A session on the copy: beside another scan, or the file of one scan, which holds no project frame. */
  async function saved(beside: boolean): Promise<Doc> {
    const doc = await onCopy(beside);
    if (beside) return doc;
    const { projectFrame: _frame, layerId: _layer, ...one } = doc;
    return { ...one, measurements: one.measurements.map(({ owner: _owner, pickLayers: _picks, ...m }) => m as Measurement) } as Doc;
  }
  async function restored(doc: Doc, statics: StaticLayer[], active: string): Promise<App> {
    const b = await app({ statics });
    b.deps.scans.setActive(active);
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
    return b;
  }

  it.each([['with other scans', true], ['of one scan', false]])('puts the work of a session %s on the active copy', async (_, beside) => {
    const doc = await saved(beside);
    for (const active of ['c1', 'c2']) {
      const b = await restored(doc, beside ? [OTHER, FIRST, SECOND] : [FIRST, SECOND], active);
      expect(on(b)).toEqual([active]);
      expect(b.work.measure.getMeasurements()[0]!.points).toEqual([[1, 2, 3], [4, 5, 6]]);
      expect(heldSessionWork()).toBeNull();
      expect(b.toasts.join(' ')).not.toContain('more than one open scan');
      b.closeScan();
    }
  });

  it.each([['with other scans', true], ['of one scan', false]])('puts the work of a session %s on the copy opened first when neither is active', async (_, beside) => {
    const b = await restored(await saved(beside), [OTHER, FIRST, SECOND], 's2');
    expect(on(b)).toEqual(['c1']);
    expect(heldSessionWork()).toBeNull();
  });

  it('keeps the work of two copies apart', async () => {
    const a = await app({ statics: [FIRST, SECOND] });
    for (const id of ['c1', 'c2']) a.work.measure.getMeasurements().push({ ...distance(id), owner: { layerId: a.identity.stableIdFor(id)!, frame: 'project' } } as Measurement);
    const doc = a.save();
    expect(await runImport(sessionFile(doc), {}, a.io)).toBe(true);
    expect(a.work.measure.getMeasurements().map((m) => m.id)).toEqual(on(a));
    a.closeScan();
    const b = await restored(doc, [FIRST, SECOND], 'c1');
    expect(on(b)).toEqual(['c1', 'c2']);
  });

  it('puts work kept across a reload on the active copy', async () => {
    const doc = await onCopy(true);
    const a = await app({ statics: [OTHER] });
    expect(await runImport(sessionFile(doc), {}, a.io)).toBe(true);
    const stored = heldWorkToJson(heldSessionWork()!);
    a.closeScan();
    holdSessionWork(null);
    for (const active of ['c1', 'c2']) {
      const b = await app({ statics: [OTHER, FIRST, SECOND] });
      b.deps.scans.setActive(active);
      expect(await restoreStoredHeldWork(stored, b.io)).toMatchObject({ placed: 1, rest: null });
      expect(on(b)).toEqual([active]);
      b.closeScan();
    }
  });

  it('is not applied to the first of two scans whose whole-file digests differ', async () => {
    const b = await app({ statics: [OTHER, FIRST, SECOND] });
    markSourceDigestSettled(cloudFileOf(b.clouds.get('c1')!)!, 'a'.repeat(64));
    markSourceDigestSettled(cloudFileOf(b.clouds.get('c2')!)!, 'b'.repeat(64));
    expect(await runImport(sessionFile(await saved(false)), {}, b.io)).toBe(false);
    expect(on(b)).toEqual([]);
    expect(b.toasts.at(-1)).toContain('Make the copy it belongs to the active scan');
  });

  it('holds the work when the two scans are not the same file', async () => {
    const changed = fileBytes(COPY).slice();
    new Uint8Array(changed)[changed.byteLength - 1]! ^= 1;
    const doc = await onCopy(true);
    for (const l of doc.projectFrame!.layers) delete (l as { contentFingerprint?: string }).contentFingerprint;
    const b = await restored(doc, [OTHER, FIRST, { ...SECOND, bytes: changed }], 'c1');
    expect(on(b)).toEqual([]);
    expect(heldSessionWork()?.measurements).toHaveLength(1);
    expect(b.toasts.at(-1)).toContain('more than one open scan matches');
  });
});

describe('the clip box of a layer that is not open', () => {
  const box = (enabled: boolean): ClipBox => ({ box: { min: [1, 2, 3], max: [4, 5, 6] }, mode: 'keep-inside', enabled });
  const LOST = 'The clip box of “survey-clip.las” left out of the session: ';

  /** The copy in a frame of its own, so its box has no place on the other layer. */
  const APART: StaticLayer = { ...COPY, origin: [100000, 100000, 0], crs: 'other' };
  /** Two layers with the clip box on the first, imported with only the second open. */
  async function closed(clip: ClipBox, over: (doc: Doc) => void = () => {}): Promise<{ b: App; doc: Doc }> {
    const doc = await onCopy(true, APART);
    Object.assign(doc, { clip, clipLayerId: record(doc, 'survey-clip.las').layerId });
    over(doc);
    const b = await app({ statics: [OTHER] });
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(true);
    b.live.state = {};
    b.toasts.length = 0;
    return { b, doc };
  }

  it.each([[false], [true]])('is written back with its layer (on: %s)', async (enabled) => {
    const { b, doc } = await closed(box(enabled));
    expect(b.live.applied?.clip).toBeUndefined();
    b.live.state = { display: { revision: 1, cleared: ['classes', 'clip'] } };
    const again = b.save();
    expect(again.clip).toEqual(doc.clip);
    expect(record(again, 'survey-clip.las').layerId).toBe(again.clipLayerId);
    expect(again.display?.cleared).toEqual(['classes']);
    expect(b.toasts).toEqual([]);
    b.closeScan();
    const c = await app({ statics: [APART, OTHER] });
    expect(await runImport(sessionFile(again), {}, c.io)).toBe(true);
    expect(c.live.applied?.clip).toEqual(box(enabled));
  });

  it.each([['a loaded layer', ''], ['a streamed large file', 'preview-']])('stays off the open layer when the saved file is imported beside it again (%s)', async (_kind, prefix) => {
    const doc = (await app({ statics: [OTHER, APART] })).save();
    const on = record(doc, 'survey-clip.las');
    let b = await app({ statics: [OTHER] });
    holdSessionClip({ clip: box(true), on: { ...on, layerId: `${prefix}${on.layerId}` } });
    for (let i = 0; i < 2; i++) {
      const again = b.save();
      expect(again.clip).toEqual(box(true));
      b.closeScan();
      b = await app({ statics: [OTHER] });
      expect(await runImport(sessionFile(again), {}, b.io)).toBe(true);
      expect(b.live.applied?.clip).toBeUndefined();
      expect(b.toasts.at(-1)).toContain('Its clip box is that of “survey-clip.las”, so it was not applied.');
      b.live.state = {};
    }
    const last = b.save();
    b.closeScan();
    const c = await app({ statics: [OTHER, APART] });
    expect(await runImport(sessionFile(last), {}, c.io)).toBe(true);
    expect(c.live.applied?.clip).toEqual(box(true));
  });

  it('is left out with the reason when the open scan has a clip box of its own', async () => {
    const { b } = await closed(box(false));
    const own: ClipBox = { ...box(true), box: { min: [0, 0, 0], max: [9, 9, 9] } };
    b.live.state = { clip: own };
    expect(b.save().clip).toEqual(own);
    expect(b.toasts).toEqual([`withheld: ${LOST}a session holds one clip box, and the open scan has its own.`]);
  });

  it('is forgotten when the scene is closed, and by a later session', async () => {
    const plain = await onCopy(true);
    const { b } = await closed(box(false));
    expect(heldSessionClip()).not.toBeNull();
    const later = await app({ statics: [OTHER] });
    expect(await runImport(sessionFile(plain), {}, later.io)).toBe(true);
    expect(heldSessionClip()).toBeNull();
    const two = await closed(box(false));
    two.b.closeScan();
    expect(heldSessionClip()).toBeNull();
    expect(b.toasts).toEqual([]);
  });

  it('adds nothing to a file when no box waits', async () => {
    const { b } = await closed(box(false), (doc) => { delete doc.clip; delete doc.clipLayerId; });
    const again = b.save();
    expect(again.clip).toBeUndefined();
    expect(again).not.toHaveProperty('clipLayerId');
  });
});

describe('a held view that an import places in the list', () => {
  it('is still found by the file it was first read from', async () => {
    const earlier = new File([], 'earlier.olvsession');
    const a = await app();
    await a.open(() => { a.viewer.pose = { position: [1, 2, 13], target: [1, 2, 3] }; a.saveView(); return new Error('stopped'); });
    const held = heldSessionWork()!;
    expect(held.views).toHaveLength(1);
    const view = held.views![0]!;
    const origin = held.layers[0]!.sourceOrigin;
    const { importedFrom: _from, ...plain } = view.view;
    const doc = { ...(await emptyDoc()), origin, projectFrame: { projectOrigin: origin, layers: [{ ...held.layers[0]!, layerId: 'layer_big', sourceToProject: [0, 0, 0] as const }] }, views: [{ ...plain, layerId: 'layer_big' }] } as unknown as Doc;
    const file = sessionFile(doc);
    const b = await app({ statics: [{ id: 's1', name: 'big.las', origin: [...origin] as [number, number, number] }] });
    Object.assign(b.clouds.get('s1')!, { sourceDigest: held.layers[0]!.contentFingerprint });
    await settled();
    holdSessionWork({ ...held, views: [{ ...view, view: { ...view.view, importedFrom: [{ file: earlier, index: 3 }] } }] });
    expect(await runImport(file, {}, b.io)).toBe(true);
    expect(heldSessionWork()).toBeNull();
    expect(b.views()).toHaveLength(1);
    expect(b.bookmarks.importedFrom(file, 0)).toBe(0);
    expect(b.bookmarks.importedFrom(earlier, 3)).toBe(0);
    expect(b.bookmarks.importedFrom(earlier, 4)).toBe(-1);
  });
});

async function emptyDoc(): Promise<Doc> {
  return (await app({ statics: [{ id: 'x', name: 'x.las', origin: [0, 0, 0] }] })).save();
}

describe('the session of a review package', () => {
  it('leaves out what waits for a scan that is not open and is not in the package: colour modes and the clip box', () => {
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    const json = main.slice(main.indexOf('sessionJson: async'));
    expect(json.slice(0, json.indexOf('} }; }'))).toContain('serializePackagedSession(m, sessionSnapshotDeps, leftOut)');
    const writer = readFileSync(new URL('../src/app/sessionSnapshot.ts', import.meta.url), 'utf8');
    expect(writer.slice(writer.indexOf('export function serializePackagedSession'))).toContain('heldColours: undefined, heldClip: undefined');
  });
});
