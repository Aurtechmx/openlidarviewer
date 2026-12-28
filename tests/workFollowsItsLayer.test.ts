/**
 * workFollowsItsLayer.test.ts: work stays at its survey position when the
 * scan it is on is drawn from another origin, and a session goes on its own
 * scan whichever scan is active or streamed beside it.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import type { StoredView } from '../src/app/appContext';
import { datasetIdentity } from '../src/geo/CrsService';
import { importSession as runImport } from '../src/app/sessionIo';
import { heldSessionWork } from '../src/app/pendingSessionRestore';
import type { Measurement } from '../src/render/measure/types';
import type { Annotation } from '../src/render/annotate/types';
import {
  add, app, BYTES, NAME, pickMarks, SECOND, sessionFile, settled, sub, useSessionScenes,
  type App, type Doc, type LayerCrs, type StaticLayer, type V3,
} from './support/sessionScenes';

useSessionScenes();

const B: StaticLayer = { id: 'b', name: 'b.las', origin: [401200, 5198500, 30], crs: 'flat' };
const C: StaticLayer = { id: 'c', name: 'c.las', origin: [402500, 5203000, 30], crs: 'none' };
const D: StaticLayer = { id: 'd', name: 'd.las', origin: [399000, 5199000, 10], crs: 'flat' };
/** Positions on c.las. */
const M: V3 = [402600, 5203100, 32];
const V: V3 = [402610, 5203110, 33];
const EYE: V3 = [402620, 5203120, 43];
/** Positions on b.las. */
const MB: V3 = [401300, 5198600, 32];
const VB: V3 = [401310, 5198610, 33];
const EYEB: V3 = [401320, 5198620, 43];

function drawnFrom(a: App, name: string): V3 {
  const s = a.viewer.streamingCloud as unknown as { name: string; renderOrigin: V3 } | null;
  if (s?.name === name) return s.renderOrigin;
  const id = a.viewer.clouds().find((c) => a.clouds.get(c)!.name === name)!;
  return [...a.io.layerOrigin!(a.identity.stableIdFor(id)!)!];
}
const cloudOf = (a: App, name: string): unknown => a.viewer.clouds().map((c) => a.clouds.get(c)!).find((c) => c.name === name) ?? a.viewer.streamingCloud;
function measure(a: App, name: string, at: V3, id = 'm'): void {
  const o = drawnFrom(a, name);
  a.work.measure.getMeasurements().push({ id, kind: 'distance', name: 'D', closed: false, points: [sub(at, o), sub(add(at, [5, 0, 0]), o)], ...pickMarks(a, cloudOf(a, name)) } as Measurement);
}
function note(a: App, name: string, at: V3, owned = true): void {
  const l = sub(at, drawnFrom(a, name));
  const id = owned ? a.work.annotate.layerOf(cloudOf(a, name)) : null;
  a.work.annotate.getAnnotations().push({
    id: 'n', title: 'N', note: '', type: 'note', createdAt: 1, updatedAt: 1, layerId: name, localPosition: { x: l[0], y: l[1], z: l[2] },
    worldPosition: { x: at[0], y: at[1], z: at[2] }, ...(id ? { owner: { layerId: id, frame: 'project' } } : {}),
  } as unknown as Annotation);
}
function view(a: App, name: string, target: V3, eye: V3): void {
  const o = drawnFrom(a, name);
  a.bookmarks.add({ pose: { target: sub(target, o), position: sub(eye, o) } as StoredView['pose'], state: { clip: { box: { min: sub(target, o), max: sub(eye, o) }, mode: 'keep-inside', enabled: true } } });
}
const near = (got: readonly number[], want: readonly number[]): void => { got.forEach((c, k) => expect(c, `${got.join()} is ${want.join()}`).toBeCloseTo(want[k]!, 6)); };
function expectMeasured(a: App, name: string, at: V3, id = 'm'): void {
  const m = a.work.measure.getMeasurements().find((x) => x.id === id);
  expect(m, `${id} is in the scene`).toBeDefined();
  near(add(m!.points[0]!, drawnFrom(a, name)), at);
}
function expectView(a: App, name: string, target: V3, eye: V3): void {
  expect(a.views()).toHaveLength(1);
  const [v] = a.views();
  const o = drawnFrom(a, name);
  near(add(v!.pose.target, o), target);
  near(add(v!.pose.position, o), eye);
  near(add(v!.state!.clip!.box.min, o), target);
}
const load = async (a: App, doc: Doc): Promise<boolean> => { const ok = await runImport(sessionFile(doc), {}, a.io); await settled(); return ok; };

describe('a session of the active layer, with a scan streamed beside it', () => {
  it.each<[string, LayerCrs]>([['with one CRS', 'shared'], ['with no CRS', 'none']])('goes on that layer, %s', async (_what, crs) => {
    const layer = { ...B, crs };
    const a = await app({ statics: [layer] });
    measure(a, B.name, MB);
    view(a, B.name, VB, EYEB);
    const o = drawnFrom(a, B.name);
    a.live.state = { camera: { target: sub(MB, o), position: sub(EYEB, o) } as never };
    const doc = a.save();
    a.closeScan();
    const b = await app({ statics: [layer] });
    await b.open(() => {});
    expect(await load(b, doc), b.toasts.join(' | ')).toBe(true);
    expectMeasured(b, B.name, MB);
    expectView(b, B.name, VB, EYEB);
    near(add(b.live.applied!.camera!.target, drawnFrom(b, B.name)), MB);
    expect(b.save().views).toHaveLength(1);
  });

  it('goes on its layer when another layer is the active one', async () => {
    const a = await app({ statics: [B] });
    measure(a, B.name, MB);
    view(a, B.name, VB, EYEB);
    const doc = a.save();
    a.closeScan();
    const b = await app({ statics: [C, B] });
    expect(await load(b, doc), b.toasts.join(' | ')).toBe(true);
    expectMeasured(b, B.name, MB);
    expectView(b, B.name, VB, EYEB);
  });
});

describe('a session refused beside another file of its name', () => {
  it('says the open file is a different one, and applies when its own opens', async () => {
    const a = await app({ statics: [B] });
    measure(a, B.name, MB);
    const doc = a.save();
    a.closeScan();
    const b = await app({ statics: [{ ...C, name: B.name }] });
    expect(await load(b, doc)).toBe(false);
    expect(b.toasts.at(-1)).toContain('The open “b.las” is a different file. The session will be applied when its own “b.las” opens.');
    await b.openStatic({ ...B, id: 'b2' });
    await settled();
    expect(b.work.measure.getMeasurements()).toHaveLength(1);
    const o = b.io.layerOrigin!(b.identity.stableIdFor('b2')!)!;
    near(add(b.work.measure.getMeasurements()[0]!.points[0]!, o), MB);
  });
});

describe('a session that waits for its scan, imported again on the preview of another', () => {
  const S: V3 = [400800, 5201000, 87];
  const saved = async (): Promise<Doc> => {
    const a = await app();
    await a.open(() => {}, SECOND, 'second.las');
    measure(a, 'second.las', S);
    view(a, 'second.las', S, add(S, [10, 10, 10]));
    const doc = a.save();
    a.closeScan();
    return doc;
  };

  it('leaves no work on the other scan, and goes on its own when that opens', async () => {
    const doc = await saved();
    const b = await app();
    expect(await load(b, doc)).toBe(true);
    await b.open(async () => { expect(await runImport(sessionFile(doc), {}, b.io)).toBe(false); }, BYTES, NAME);
    expect(b.toasts.join(' ')).toContain('It will be applied when “second.las” opens.');
    expect(b.work.measure.getMeasurements()).toEqual([]);
    expect(b.views()).toEqual([]);
    b.closeScan();
    await b.open(() => {}, SECOND, 'second.las');
    await settled();
    expectMeasured(b, 'second.las', S);
    expectView(b, 'second.las', S, add(S, [10, 10, 10]));
  });

  it('keeps the work placed on the preview meanwhile', async () => {
    const doc = await saved();
    const b = await app();
    await load(b, doc);
    const P: V3 = [400050, 5200060, 57];
    await b.open(async () => { measure(b, NAME, P, 'p'); await runImport(sessionFile(doc), {}, b.io); }, BYTES, NAME);
    expect(b.work.measure.getMeasurements().map((m) => m.id)).toEqual(['p']);
    expectMeasured(b, NAME, P, 'p');
  });

  it('is named when a different session takes its place', async () => {
    const doc = await saved();
    const a = await app({ statics: [C] });
    measure(a, C.name, M);
    const other = a.save();
    a.closeScan();
    const b = await app();
    await load(b, doc);
    await b.open(async () => { expect(await runImport(new File([JSON.stringify(other)], 'other.olvsession'), {}, b.io)).toBe(false); }, BYTES, NAME);
    expect(b.work.measure.getMeasurements()).toEqual([]);
    expect(b.toasts.join(' ')).toContain('“s.olvsession”, imported earlier and still waiting for its scan, was replaced. Import it again to restore it.');
  });
});

describe('a session whose coordinate system changes where a layer is drawn', () => {
  it('leaves its work at its survey position, then and after the next scan opens', async () => {
    const a = await app({ statics: [B, C] });
    a.deps.scans.setActive(C.id);
    a.pickCrs(32633);
    measure(a, C.name, M);
    view(a, C.name, V, EYE);
    const o = drawnFrom(a, C.name);
    a.live.state = { camera: { target: sub(M, o), position: sub(EYE, o) } as never, clip: { box: { min: sub(M, o), max: sub(EYE, o) }, mode: 'keep-inside', enabled: true } };
    const doc = a.save();
    a.closeScan();
    const b = await app({ statics: [B, C] });
    b.deps.scans.setActive(C.id);
    expect(await load(b, doc)).toBe(true);
    const at = drawnFrom(b, C.name);
    expectMeasured(b, C.name, M);
    expectView(b, C.name, V, EYE);
    near(add(b.live.applied!.camera!.target, at), M);
    near(add(b.live.applied!.clip!.box.min, at), M);
    await b.openStatic(D);
    await settled();
    expect(drawnFrom(b, C.name)).toEqual(at);
    expectMeasured(b, C.name, M);
    expectView(b, C.name, V, EYE);
  });
});

describe('a coordinate system picked for a layer that has work', () => {
  const scene = async (): Promise<App> => {
    const a = await app({ statics: [B, C] });
    a.deps.scans.setActive(C.id);
    measure(a, C.name, M);
    measure(a, B.name, MB, 'mb');
    note(a, C.name, V);
    view(a, C.name, V, EYE);
    return a;
  };

  it.each<[string, (a: App) => void]>([
    ['picked', (a) => a.pickCrs(32633)],
    ['picked, then set back', (a) => { a.pickCrs(32633); a.pickCrs(null, 'detected'); }],
  ])('leaves the work where it is on the ground: %s', async (_what, pick) => {
    const a = await scene();
    pick(a);
    const at = (x: App): void => {
      expectMeasured(x, C.name, M);
      expectMeasured(x, B.name, MB, 'mb');
      expectView(x, C.name, V, EYE);
      const n = x.work.annotate.getAnnotations()[0]!.localPosition;
      near(add([n.x, n.y, n.z], drawnFrom(x, C.name)), V);
    };
    at(a);
    const doc = a.save();
    a.closeScan();
    const b = await app({ statics: [B, C] });
    expect(await load(b, doc)).toBe(true);
    expect(heldSessionWork()).toBeNull();
    at(b);
  });

  it('moves the camera and the clip box with the active layer', async () => {
    const a = await scene();
    const o = drawnFrom(a, C.name);
    a.viewer.pose = { target: sub(M, o), position: sub(EYE, o) };
    a.viewer.setClip({ box: { min: sub(M, o), max: sub(EYE, o) }, mode: 'keep-inside', enabled: true });
    a.pickCrs(32633);
    const at = drawnFrom(a, C.name);
    expect(at).not.toEqual(o);
    near(add(a.viewer.pose.target, at), M);
    near(add(a.viewer.getClip()!.box.min, at), M);
  });

  it.each<[string, (a: App) => Promise<void> | void]>([
    ['opened beside it', () => {}],
    ['made active again', (a) => { a.deps.scans.setActive(D.id); a.deps.scans.setActive(C.id); }],
  ])('leaves the camera and the clip box on the scan they were set on, with that layer %s', async (_what, then) => {
    const a = await app({ statics: [D] });
    const at: V3 = [399050, 5199060, 40];
    const p = sub(at, drawnFrom(a, D.name));
    a.viewer.pose = { target: p, position: add(p, [5, 5, 5]) };
    a.viewer.setClip({ box: { min: p, max: add(p, [9, 9, 3]) }, mode: 'keep-inside', enabled: true });
    await a.openStatic(C);
    await then(a);
    a.pickCrs(32633);
    expect(drawnFrom(a, C.name)).not.toEqual(C.origin);
    near(add(a.viewer.getClip()!.box.min, drawnFrom(a, D.name)), at);
    near(add(a.viewer.pose.target, drawnFrom(a, D.name)), at);
    expect(a.toasts).toEqual([]);
  });

  it('counts a measurement that names two scans, which is left as it was', async () => {
    const a = await scene();
    const ids = [B.id, C.id].map((id) => a.identity.stableIdFor(id)!);
    a.work.measure.getMeasurements().push({ id: 'x', kind: 'distance', name: 'D', closed: false, points: [[1, 2, 3], [4, 5, 6]], pickLayers: ids, owner: { layerId: ids[0]!, frame: 'project' } } as Measurement);
    a.pickCrs(32633);
    expect(a.work.measure.getMeasurements().find((m) => m.id === 'x')!.points[0]).toEqual([1, 2, 3]);
    expect(a.toasts.at(-1)).toBe('“c.las” is drawn at another place in the scene under its new coordinate system, and the work on it moved with it. 1 measurement names another scan too, so it did not move. Check it, or measure again.');
  });
});

describe('a coordinate system the session carries for one of several scans', () => {
  it.each<[string, boolean]>([['beside a streamed scan', true], ['on a layer that is not active', false]])('goes on that scan alone, %s', async (_what, streamed) => {
    const a = await app({ statics: [C] });
    a.pickCrs(32633);
    measure(a, C.name, M);
    view(a, C.name, V, EYE);
    const doc = a.save();
    a.closeScan();
    const b = await app({ statics: streamed ? [C] : [B, C] });
    if (streamed) await b.open(() => {});
    // The other scan: the streamed one, or the active layer.
    const other = (): unknown => (streamed ? b.streamCrs : b.crsService).current();
    const before = other();
    expect(await load(b, doc), b.toasts.join(' | ')).toBe(true);
    expect(other()).toEqual(before);
    const c = b.viewer.clouds().map((id) => b.clouds.get(id)!).find((x) => x.name === C.name)!;
    expect(b.crsService.resolveFor({ name: c.name, detected: undefined, source: 'las-vlr', identity: datasetIdentity(c) }).epsg).toBe(32633);
    expectMeasured(b, C.name, M);
    expectView(b, C.name, V, EYE);
  });
});

describe('the camera and the clip box of a session, on a layer that is not active', () => {
  it.each<[string, string, string]>([['stay on it when the active layer is drawn elsewhere', C.name, C.id], ['move with it when it is drawn elsewhere', B.name, B.id]])('%s', async (_what, _name, picked) => {
    const none = { ...B, crs: 'none' as const };
    const a = await app({ statics: [none] });
    const doc = { ...a.save(), camera: { target: sub(MB, B.origin), position: sub(EYEB, B.origin) }, clip: { box: { min: sub(MB, B.origin), max: sub(EYEB, B.origin) }, mode: 'keep-inside', enabled: true } } as Doc;
    a.closeScan();
    const b = await app({ statics: [D, none, C] });
    b.deps.scans.setActive(C.id);
    expect(await load(b, doc), b.toasts.join(' | ')).toBe(true);
    const on = (): void => {
      near(add(b.viewer.getClip()!.box.min, drawnFrom(b, B.name)), MB);
      near(add(b.viewer.pose.target, drawnFrom(b, B.name)), MB);
    };
    on();
    b.deps.scans.setActive(picked);
    b.pickCrs(32633);
    on();
  });
});

describe('a coordinate system picked while a session question is open', () => {
  it('leaves the work of the session at its survey position', async () => {
    const a = await app({ statics: [B, C] });
    measure(a, C.name, M);
    view(a, B.name, VB, EYEB);
    const doc = a.save();
    a.closeScan();
    const b = await app({ statics: [B, C] });
    b.deps.scans.setActive(C.id);
    let asked = 0;
    b.io.confirmReplace = async () => { if (asked++ === 0) b.pickCrs(32633); return 'replace'; };
    expect(await load(b, doc)).toBe(true);
    expectMeasured(b, C.name, M);
    expectView(b, B.name, VB, EYEB);
  });
});

describe('a layer read again after its coordinate system was picked', () => {
  it('keeps its work in place when the copy is drawn from another origin', async () => {
    const a = await app({ statics: [B, C] });
    a.deps.scans.setActive(C.id);
    a.pickCrs(32633);
    measure(a, C.name, M);
    view(a, C.name, V, EYE);
    const from = drawnFrom(a, C.name);
    a.viewer.setClip({ box: { min: sub(M, from), max: sub(EYE, from) }, mode: 'keep-inside', enabled: true });
    await a.reload(C.id);
    expect(drawnFrom(a, C.name)).not.toEqual(from);
    near(add(a.viewer.getClip()!.box.min, drawnFrom(a, C.name)), M);
    expectMeasured(a, C.name, M);
    expectView(a, C.name, V, EYE);
  });
});

describe('one file open twice when the session was saved', () => {
  it.each<[string, boolean]>([['at two densities', true], ['as two copies', false]])('puts the work of both on the one copy open, %s', async (_what, dense) => {
    const a = await app({ statics: [C] });
    measure(a, C.name, M);
    await a.openStatic({ ...C, id: 'c2', ...(dense ? { dense } : {}) } as StaticLayer);
    const o = a.io.layerOrigin!(a.identity.stableIdFor('c2')!)!;
    a.work.measure.getMeasurements().push({ id: 'm2', kind: 'distance', name: 'D', closed: false, points: [sub(V, o), sub(EYE, o)], ...pickMarks(a, a.clouds.get('c2')) } as Measurement);
    const doc = a.save();
    expect(doc.projectFrame!.layers).toHaveLength(2);
    a.closeScan();
    const b = await app({ statics: [C] });
    expect(await load(b, doc)).toBe(true);
    expect(heldSessionWork()).toBeNull();
    expectMeasured(b, C.name, M);
    expectMeasured(b, C.name, V, 'm2');
  });
});

describe('a view saved on two previews of one file', () => {
  it('is held once', async () => {
    const a = await app({ statics: [B] });
    await a.open(() => { view(a, NAME, [400050, 5200060, 57], [400060, 5200070, 67]); a.cancel(); });
    const doc = a.save();
    a.closeScan();
    const b = await app({ statics: [B] });
    await load(b, doc);
    expect(heldSessionWork()!.views).toHaveLength(1);
    await b.open(async () => { await runImport(sessionFile(doc), {}, b.io); b.cancel(); });
    await load(b, doc);
    expect(heldSessionWork()!.views).toHaveLength(1);
  });
});

describe('a session with a picked coordinate system, on its file read at a higher density', () => {
  it('is applied without a question about the scan', async () => {
    const a = await app({ statics: [B] });
    a.pickCrs(32634);
    measure(a, B.name, MB);
    view(a, B.name, VB, EYEB);
    const doc = a.save();
    a.closeScan();
    const b = await app();
    await b.openStatic({ ...B, dense: true } as StaticLayer);
    expect(await load(b, doc), b.toasts.join(' | ')).toBe(true);
    expect(b.crsService.current()?.epsg).toBe(32634);
    expectMeasured(b, B.name, MB);
    expectView(b, B.name, VB, EYEB);
  });
});
