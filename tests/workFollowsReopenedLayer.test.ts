/**
 * workFollowsReopenedLayer.test.ts: work stays at its survey position when the
 * layer it is on is removed and opened again, wherever the layer is drawn then.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { importSession as runImport } from '../src/app/sessionIo';
import { heldSessionWork, joinPreviewWork } from '../src/app/pendingSessionRestore';
import { createDrawnLayers } from '../src/app/drawnLayers';
import { recordBase, type HeldSessionWork, type HeldView, type SessionLayerRecord } from '../src/io/sessionFrame';
import type { StoredView } from '../src/app/appContext';
import type { Annotation } from '../src/render/annotate/types';
import type { Measurement } from '../src/render/measure/types';
import {
  add, app, fileBytes, NAME, pickMarks, quota, sessionFile, settled, sub, useSessionScenes,
  type App, type StaticLayer, type V3,
} from './support/sessionScenes';

useSessionScenes();

const A: StaticLayer = { id: 'a', name: 'a.las', origin: [399000, 5199000, 10], crs: 'flat' };
const B: StaticLayer = { id: 'b', name: 'b.las', origin: [401200, 5198500, 30], crs: 'none' };
/** Positions on b.las. */
const M: V3 = [401300, 5198600, 32];

const idOf = (a: App, name: string): string => a.viewer.clouds().find((c) => a.clouds.get(c)!.name === name)!;
function drawnFrom(a: App, name: string): V3 {
  const s = a.viewer.streamingCloud as unknown as { name: string; renderOrigin: V3 } | null;
  return s?.name === name ? s.renderOrigin : [...a.io.layerOrigin!(a.identity.stableIdFor(idOf(a, name))!)!];
}
/** A measurement, a note and a saved view on the layer `name`, at the survey position `at`. */
function work(a: App, name: string, at: V3 = M, id = ''): void {
  const cloud = a.clouds.get(idOf(a, name))!;
  const p = sub(at, drawnFrom(a, name));
  const owner = { layerId: a.work.annotate.layerOf(cloud)!, frame: 'project' as const };
  a.work.measure.getMeasurements().push({ id: `m${id}`, kind: 'distance', name: 'D', closed: false, points: [p, add(p, [1, 1, 0])], ...pickMarks(a, cloud) } as Measurement);
  a.work.annotate.getAnnotations().push({
    id: `n${id}`, title: 'N', note: '', type: 'note', createdAt: 1, updatedAt: 1, layerId: name, localPosition: { x: p[0], y: p[1], z: p[2] },
    worldPosition: { x: at[0], y: at[1], z: at[2] }, owner,
  } as unknown as Annotation);
  a.bookmarks.add({ pose: { target: p, position: add(p, [20, 20, 11]) } as StoredView['pose'], state: { clip: { box: { min: p, max: add(p, [9, 9, 3]) }, mode: 'keep-inside', enabled: true } } });
}
const near = (got: readonly number[], want: readonly number[]): void => { got.forEach((c, k) => expect(c, `${got.join()} is ${want.join()}`).toBeCloseTo(want[k]!, 6)); };
/** The work is on the open scan `name`, at `at`, in the scene and in a saved file. */
function expectWork(a: App, name: string, at: V3 = M, id = ''): void {
  const o = drawnFrom(a, name);
  near(add(a.work.measure.getMeasurements().find((m) => m.id === `m${id}`)!.points[0]!, o), at);
  const n = a.work.annotate.getAnnotations().find((x) => x.id === `n${id}`)!.localPosition;
  near(add([n.x, n.y, n.z], o), at);
  const v = a.views().at(-1)!;
  near(add(v.pose.target, o), at);
  near(add(v.state!.clip!.box.min, o), at);
  const doc = a.save();
  // A file of one layer in its own frame has no record: its work is local to the origin of the file.
  const base = (x: { owner?: { layerId?: string; frame: string } }): readonly number[] => {
    const record = doc.projectFrame?.layers.find((l) => l.layerId === x.owner?.layerId);
    if (doc.projectFrame) expect(record?.sourceName).toBe(name);
    return !record ? doc.origin : x.owner!.frame === 'source-local' ? record.sourceOrigin : recordBase(record);
  };
  const m = doc.measurements.find((x) => x.id === `m${id}`)!;
  const saved = doc.annotations.find((x) => x.id === `n${id}`)!;
  near(add(m.points[0]!, base(m)), at);
  near(add([saved.localPosition.x, saved.localPosition.y, saved.localPosition.z], base(saved)), at);
  expect(doc.views).toHaveLength(a.views().length);
}
/** The record of a layer of one file. */
const record = (layerId: string, contentFingerprint: string | null, sourceOrigin: V3): SessionLayerRecord =>
  ({ layerId, sourceFingerprint: 'f\0b.las\x0010', ...(contentFingerprint ? { contentFingerprint } : {}), sourceName: 'b.las', sourceOrigin, sourceToProject: [0, 0, 0], upAxis: 'z' });
/** a.las beside b.las, which has a picked coordinate system and work. */
async function picked(): Promise<App> {
  const a = await app({ statics: [A, B] });
  a.deps.scans.setActive('b');
  a.pickCrs(32633);
  expect(drawnFrom(a, B.name)).not.toEqual(B.origin);
  work(a, B.name);
  return a;
}

/** The work named `id` is where it was in the scene, whatever is open. */
const rest = (a: App, id = ''): unknown => [a.work.measure.getMeasurements().find((m) => m.id === `m${id}`)!.points, a.work.annotate.getAnnotations().find((n) => n.id === `n${id}`)!.localPosition];

describe('a layer with a picked coordinate system, removed and opened again', () => {
  it('keeps its work in place when its checksum is known after it opens', async () => {
    const a = await picked();
    await a.checksum('b');
    const placed = drawnFrom(a, B.name);
    a.removeStatic('b');
    await a.openStatic({ ...B, id: 'b2' });
    expect(drawnFrom(a, B.name)).toEqual(B.origin);
    expectWork(a, B.name);
    await a.checksum('b2');
    expect(drawnFrom(a, B.name)).toEqual(placed);
    expectWork(a, B.name);
    expect(a.toasts).toEqual([]);
  });

  it('keeps its work in place when the checksum settles after it was removed', async () => {
    const a = await picked();
    const file = a.clouds.get('b')!;
    a.removeStatic('b');
    await a.checksum(file);
    await a.openStatic({ ...B, id: 'b2' });
    expectWork(a, B.name);
    await a.checksum('b2');
    expectWork(a, B.name);
  });

  it('keeps its work in place when the pick is not stored and does not return', async () => {
    const a = await picked();
    a.removeStatic('b');
    await a.openStatic({ ...B, id: 'b2' });
    await a.checksum('b2');
    expect(drawnFrom(a, B.name)).toEqual(B.origin);
    expectWork(a, B.name);
  });

  it('keeps its work in place when it is removed and opened twice', async () => {
    const a = await picked();
    await a.checksum('b');
    for (const id of ['b2', 'b3']) {
      a.removeStatic(id === 'b2' ? 'b' : 'b2');
      await a.openStatic({ ...B, id });
      if (id === 'b3') await a.checksum(id);
      expectWork(a, B.name);
    }
  });

  it('says so when a measurement names another scan too', async () => {
    const a = await picked();
    const ids = ['a', 'b'].map((id) => a.identity.stableIdFor(id)!);
    a.work.measure.getMeasurements().push({ id: 'x', kind: 'distance', name: 'D', closed: false, points: [[1, 2, 3], [4, 5, 6]], pickLayers: ids, owner: { layerId: ids[0]!, frame: 'project' } } as Measurement);
    a.removeStatic('b');
    await a.openStatic({ ...B, id: 'b2' });
    expect(a.work.measure.getMeasurements().find((m) => m.id === 'x')!.points[0]).toEqual([1, 2, 3]);
    expect(a.toasts).toEqual(['“b.las” is drawn at another place in the scene than before it was removed, and the work on it moved with it. 1 measurement names another scan too, so it did not move. Check it, or measure again.']);
  });
});

/** The clip box and the camera are at `at` on the open scan `name`, in the scene and in the box of a saved file. */
function expectBox(a: App, name: string, at: V3): void {
  const o = drawnFrom(a, name);
  near(add(a.viewer.getClip()!.box.min, o), at);
  near(add(a.viewer.pose.target, o), at);
}
/** Put the clip box and the camera on the open scan `name`, at `at`. */
function setBox(a: App, name: string, at: V3): void {
  const p = sub(at, drawnFrom(a, name));
  a.viewer.pose = { target: p, position: add(p, [5, 5, 5]) };
  a.viewer.setClip({ box: { min: p, max: add(p, [9, 9, 3]) }, mode: 'keep-inside', enabled: true });
}

describe('the clip box and the camera when a layer with a picked coordinate system is removed and opened again', () => {
  /** A position on a.las. */
  const Q: V3 = [399050, 5199060, 40];
  /** a.las beside b.las, whose picked coordinate system is stored under its checksum. */
  const stored = async (): Promise<App> => {
    const a = await picked();
    await a.checksum('b');
    return a;
  };

  it.each<[string, boolean]>([['set after it was removed', false], ['set while it was open, with the other scan active', true]])('stay on the other scan they were set on, %s', async (_what, before) => {
    const a = await stored();
    if (before) { a.deps.scans.setActive('a'); setBox(a, A.name, Q); a.deps.scans.setActive('b'); }
    a.removeStatic('b');
    if (!before) setBox(a, A.name, Q);
    await a.openStatic({ ...B, id: 'b2' });
    expect(drawnFrom(a, B.name)).toEqual(B.origin);
    expectBox(a, A.name, Q);
    await a.checksum('b2');
    expect(drawnFrom(a, B.name)).not.toEqual(B.origin);
    expectBox(a, A.name, Q);
    expect(a.toasts).toEqual([]);
  });

  it('stay on that layer when they were set on it', async () => {
    const a = await stored();
    setBox(a, B.name, M);
    a.removeStatic('b');
    await a.openStatic({ ...B, id: 'b2' });
    expect(drawnFrom(a, B.name)).toEqual(B.origin);
    expectBox(a, B.name, M);
    await a.checksum('b2');
    expect(drawnFrom(a, B.name)).not.toEqual(B.origin);
    expectBox(a, B.name, M);
  });

  it('stay on that layer when it opens again at another density', async () => {
    const a = await stored();
    setBox(a, B.name, M);
    a.removeStatic('b');
    await a.openStatic({ ...B, id: 'b2', dense: true } as StaticLayer);
    expectBox(a, B.name, M);
    await a.checksum('b2');
    expectBox(a, B.name, M);
  });

  it('do not go on another file with its name', async () => {
    const a = await stored();
    setBox(a, B.name, M);
    a.removeStatic('b');
    const { box } = a.viewer.getClip()!;
    await a.openStatic({ ...B, id: 'c', origin: [402500, 5203000, 30] });
    await a.checksum('c');
    expect(a.viewer.getClip()!.box).toEqual(box);
    a.removeStatic('c');
    await a.openStatic({ ...B, id: 'b2' });
    await a.checksum('b2');
    expectBox(a, B.name, M);
  });
});

describe('another file with the name of a removed layer', () => {
  it.each<[string, StaticLayer]>([
    ['at another origin', { ...B, id: 'c', origin: [402500, 5203000, 30] }],
    ['of other content at the same place', { ...B, id: 'c', origin: [401200.5, 5198500, 30], bytes: fileBytes({ name: 'c', origin: B.origin }) }],
  ])('does not take its work, %s', async (_what, other) => {
    const a = await picked();
    await a.checksum('b');
    a.removeStatic('b');
    const before = rest(a);
    await a.openStatic(other);
    await a.checksum('c');
    expect(rest(a)).toEqual(before);
    a.removeStatic('c');
    await a.openStatic({ ...B, id: 'b2' });
    await a.checksum('b2');
    expectWork(a, B.name);
  });
});

describe('every scan closed', () => {
  it('places a session imported next by its own frame', async () => {
    const a = await picked();
    await a.checksum('b');
    const doc = a.save();
    a.closeScan();
    await runImport(sessionFile(doc), {}, a.io);
    await settled();
    await a.openStatic({ ...B, id: 'b2' });
    await settled();
    expect(heldSessionWork()).toBeNull();
    expectWork(a, B.name);
  });

  it('forgets where the layers were drawn', () => {
    const layers = createDrawnLayers();
    const at = (id: string, origin: V3) => ({ id, origin, record: record('layer_b', 'fp', origin) });
    layers.follow([at('b', [1, 2, 3])], null, false);
    layers.follow([], null, true);
    expect(layers.follow([at('b2', [4, 5, 6])], null, false)).toEqual([]);
  });

  it('keeps them while a scan is streamed', () => {
    const layers = createDrawnLayers();
    const at = (id: string, origin: V3) => ({ id, origin, record: record('layer_b', 'fp', origin) });
    layers.follow([at('b', [1, 2, 3])], record('preview-1', 'other', [0, 0, 0]), false);
    layers.follow([], record('preview-1', 'other', [0, 0, 0]), false);
    expect(layers.follow([at('b2', [4, 5, 6])], null, false).map((m) => [m.id, m.from, m.to, m.reopened?.was])).toEqual([['b2', [1, 2, 3], [4, 5, 6], 'layer_b']]);
  });
});

describe('a layer read by a frame pass before it has a record', () => {
  it('is met with its record, and takes the work its file left', () => {
    const layers = createDrawnLayers();
    layers.follow([{ id: 'b', origin: [1, 2, 3], record: record('layer_b', 'fp', [1, 2, 3]) }], null, false);
    layers.follow([], record('preview-1', 'other', [0, 0, 0]), false);
    expect(layers.follow([{ id: 'b2', origin: [4, 5, 6], record: null }], null, false)).toEqual([]);
    expect(layers.follow([{ id: 'b2', origin: [4, 5, 6], record: record('layer_b', 'fp', [4, 5, 6]) }], null, false).map((m) => [m.id, m.from, m.to])).toEqual([['b2', [1, 2, 3], [4, 5, 6]]]);
  });
});

describe('a file with no content fingerprint', () => {
  it('is matched to a closed layer by its record id alone', () => {
    const layers = createDrawnLayers();
    layers.follow([{ id: 'b', origin: [1, 2, 3], record: record('layer_b', null, [1, 2, 3]) }], null, false);
    layers.follow([], record('preview-1', 'other', [0, 0, 0]), false);
    expect(layers.follow([{ id: 'c', origin: [4, 5, 6], record: record('layer_c', null, [4, 5, 6]) }], null, false)).toEqual([]);
  });
});

describe('a view held for a layer and for a preview of its file', () => {
  const held = (layerId: string, origin: V3, contentFingerprint = 'fp'): HeldSessionWork => ({
    projectOrigin: origin, upAxis: 'z', layers: [record(layerId, contentFingerprint, origin)], measurements: [], annotations: [],
    views: [{ layerId, view: { name: 'View 1', camera: { target: sub(M, origin), position: sub(add(M, [5, 5, 5]), origin) } } as HeldView['view'] }],
  });

  it('is held once, at whichever origin each was drawn from', () => {
    expect(joinPreviewWork(held('layer_b', [401200, 5198500, 30]), held('preview-1', [401210, 5198510, 35]))!.views).toHaveLength(1);
    expect(joinPreviewWork(held('layer_b', [401200, 5198500, 30]), held('preview-1', [401200, 5198500, 30]))!.views).toHaveLength(1);
  });

  it('is held twice when the files are not the same', () => {
    expect(joinPreviewWork(held('layer_b', [401200, 5198500, 30]), held('preview-1', [401200, 5198500, 30], 'other'))!.views).toHaveLength(2);
  });
});

describe('a shape being drawn on another scan when a removed layer opens again', () => {
  it.each<[string, boolean]>([['when that layer has no work', false], ['when the work on that layer moves', true]])('goes on %s', async (_what, worked) => {
    const a = await app({ statics: [A, B] });
    a.deps.scans.setActive('b');
    a.pickCrs(32633);
    if (worked) work(a, B.name);
    a.removeStatic('b');
    const finish = vi.fn();
    Object.assign(a.work.measure, { drafting: true, finishCurrent: finish });
    await a.openStatic({ ...B, id: 'b2' });
    expect(drawnFrom(a, B.name)).toEqual(B.origin);
    expect(finish).not.toHaveBeenCalled();
  });
});

describe('a file opened as an even sample beside another layer, removed, and opened in full', () => {
  const S: StaticLayer = { ...B, name: 's.las' };

  it.each<[string, boolean]>([['before its checksum is known', false], ['after its checksum is known', true]])('keeps its work in place as a layer, %s', async (_what, known) => {
    const a = await app({ statics: [A, S] });
    a.deps.scans.setActive('b');
    a.pickCrs(32633);
    work(a, S.name);
    if (known) await a.checksum('b');
    a.removeStatic('b');
    await a.openStatic({ ...S, id: 'b2', dense: true } as StaticLayer);
    expectWork(a, S.name);
    await a.checksum('b2');
    expectWork(a, S.name);
    expect(a.toasts).toEqual([]);
  });

  it('keeps its work in place as a streamed scan', async () => {
    const at: V3 = [400012.125, 5200034.5, 57.25];
    const a = await app({ statics: [A], sampleCrs: 'flat' });
    await a.open(() => quota());
    work(a, NAME, at);
    a.removeStatic(idOf(a, NAME));
    a.toasts.length = 0;
    await a.open(() => { expectWork(a, NAME, at); });
    expect(drawnFrom(a, NAME)).not.toEqual(A.origin);
    expectWork(a, NAME, at);
    expect(a.toasts).toEqual(['big.las is drawn from its own origin, so it is not lined up with a.las.']);
  });

  it('holds its work when the index is cancelled, and puts it back when the file opens', async () => {
    const at: V3 = [400012.125, 5200034.5, 57.25];
    const a = await app({ statics: [A], sampleCrs: 'flat' });
    await a.open(() => quota());
    work(a, NAME, at);
    a.removeStatic(idOf(a, NAME));
    await a.open(() => { a.cancel(); });
    expect(a.work.measure.getMeasurements()).toEqual([]);
    expect(a.toasts.at(-1)).toContain('1 measurement, 1 annotation and 1 saved view placed on the preview of “big.las” are kept.');
    await a.open(() => {});
    await settled();
    expectWork(a, NAME, at);
  });
});
