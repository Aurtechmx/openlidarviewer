/**
 * sceneScanRecords.test.ts: the camera and the clip box keep the scan each was
 * set on, in the scene, in a saved view and in a session file.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { importSession as runImport } from '../src/app/sessionIo';
import { parseSession, serializeSession } from '../src/io/session';
import type { Measurement } from '../src/render/measure/types';
import { add, app, pickStore, sessionFile, settled, sub, useSessionScenes, type App, type StaticLayer, type V3 } from './support/sessionScenes';

useSessionScenes();

const A: StaticLayer = { id: 'a', name: 'a.las', origin: [399000, 5199000, 10], crs: 'flat' };
const B: StaticLayer = { id: 'b', name: 'b.las', origin: [401200, 5198500, 30], crs: 'none' };
/** A place on a.las, and one on b.las. */
const ON_A: V3 = [399050, 5199060, 12];
const ON_B: V3 = [401300, 5198600, 32];

const base = (a: App, id: string): V3 => [...a.io.layerOrigin!(a.identity.stableIdFor(id)!)!];
const near = (got: readonly number[], want: readonly number[]): void => { got.forEach((c, k) => expect(c, `${got.join()} is ${want.join()}`).toBeCloseTo(want[k]!, 6)); };
/** Where the camera looks and where the clip box starts, on the layer `id`. */
const cameraAt = (a: App, id: string): V3 => add(a.viewer.pose.target, base(a, id));
const clipAt = (a: App, id: string): V3 => add(a.viewer.getClip()!.box.min, base(a, id));
const look = (a: App, id: string, at: V3): void => { const p = sub(at, base(a, id)); a.viewer.applyCameraPose({ target: p, position: add(p, [20, 20, 11]) }); };
const clipTo = (a: App, id: string, at: V3): void => { const p = sub(at, base(a, id)); a.viewer.setClip({ box: { min: p, max: add(p, [9, 9, 3]) }, mode: 'keep-inside', enabled: true }); };
const measure = (a: App, m: Partial<Measurement> & { id: string; points: V3[] }): void => {
  a.work.measure.getMeasurements().push({ kind: 'distance', name: 'D', closed: false, ...m } as Measurement);
};
const stable = (a: App, id: string): string => a.identity.stableIdFor(id)!;

/** a.las with the camera and the clip box on it, then b.las, which is active. */
async function aThenB(picks = pickStore()): Promise<App> {
  const a = await app({ statics: [A], picks });
  look(a, 'a', ON_A);
  clipTo(a, 'a', ON_A);
  await a.openStatic(B);
  a.deps.scans.setActive('b');
  a.toasts.length = 0;
  return a;
}

describe('a clip box made from a box measurement', () => {
  /** A box with its corners on the layers `on`, measured while b.las is active. */
  const box = (a: App, on: string[]): void => {
    const p = sub(ON_A, base(a, 'a'));
    measure(a, { id: 'box', kind: 'box', points: [p, add(p, [9, 9, 3])], owner: { layerId: stable(a, 'b'), frame: 'project' }, pickLayers: on.map((id) => stable(a, id)) });
  };

  it('stays on the layer its corners were picked on when the active layer gets a coordinate system', async () => {
    const a = await app({ statics: [A, B] });
    a.deps.scans.setActive('b');
    box(a, ['a']);
    expect(a.useBox('box')).toBe(true);
    a.pickCrs(32633);
    near(clipAt(a, 'a'), ON_A);
    near(cameraAt(a, 'a'), ON_A);
  });

  it('moves with the layer its corners were picked on', async () => {
    const a = await app({ statics: [B, A] });
    a.deps.scans.setActive('a');
    const p = sub(ON_B, base(a, 'b'));
    measure(a, { id: 'box', kind: 'box', points: [p, add(p, [9, 9, 3])], owner: { layerId: stable(a, 'a'), frame: 'project' }, pickLayers: [stable(a, 'b')] });
    expect(a.useBox('box')).toBe(true);
    a.deps.scans.setActive('b');
    a.pickCrs(32633);
    near(clipAt(a, 'b'), ON_B);
  });

  it('with corners on two layers does not move with one of them, and a message says so', async () => {
    const a = await app({ statics: [A, B] });
    a.deps.scans.setActive('b');
    box(a, ['b', 'a']);
    expect(a.useBox('box')).toBe(true);
    a.toasts.length = 0;
    a.pickCrs(32633);
    near(clipAt(a, 'a'), ON_A);
    expect(a.toasts.join(' ')).toContain('clip box');
  });
});

describe('a saved view made while another layer is active', () => {
  it('keeps its camera and its clip box on the layer each was set on', async () => {
    const a = await aThenB();
    a.saveView();
    a.pickCrs(32633);
    near(cameraAt(a, 'a'), ON_A);
    a.restoreView(0);
    near(cameraAt(a, 'a'), ON_A);
    near(clipAt(a, 'a'), ON_A);
  });

  it('moves its camera with one layer and leaves its clip box on another', async () => {
    const a = await aThenB();
    look(a, 'b', ON_B);
    a.saveView();
    a.pickCrs(32633);
    look(a, 'b', add(ON_B, [50, 0, 0]));
    clipTo(a, 'b', ON_B);
    a.restoreView(0);
    near(cameraAt(a, 'b'), ON_B);
    near(clipAt(a, 'a'), ON_A);
    // The restored camera and clip box follow their own layers from here.
    a.pickCrs(null, 'detected');
    near(cameraAt(a, 'b'), ON_B);
    near(clipAt(a, 'a'), ON_A);
  });

  it('goes back on its layer when its numbers are those on screen on another layer', async () => {
    const a = await aThenB();
    a.saveView();
    const view = a.views()[0]!;
    // The same scene numbers, set on b.las.
    look(a, 'b', ON_B);
    clipTo(a, 'b', ON_B);
    a.refreshFrames();
    a.viewer.applyCameraPose(view.pose);
    a.viewer.setClip(view.state!.clip!);
    a.refreshFrames();
    a.restoreView(0);
    a.pickCrs(32633);
    near(cameraAt(a, 'a'), ON_A);
    near(clipAt(a, 'a'), ON_A);
  });

  it.each([['a', 'b'], ['b', 'a']])('goes through a session with its camera on %s and its clip box on %s', async (cam, box) => {
    const picks = pickStore();
    const place = { a: ON_A, b: ON_B } as Record<string, V3>;
    const a = await app({ statics: [A, B], picks });
    a.deps.scans.setActive(cam);
    look(a, cam, place[cam]!);
    a.refreshFrames();
    a.deps.scans.setActive(box);
    clipTo(a, box, place[box]!);
    a.saveView();
    const doc = a.save(true);
    a.deps.scans.setActive('b');
    a.pickCrs(32633);
    await a.checksum('b');
    const next = await app({ statics: [A, B], picks });
    next.deps.scans.setActive('a');
    await next.checksum('b');
    expect(await runImport(sessionFile(doc), {}, next.io)).toBe(true);
    await settled();
    next.restoreView(0);
    near(cameraAt(next, cam), place[cam]!);
    near(clipAt(next, box), place[box]!);
  });
});

describe('a session with the camera and the clip box on a layer that is not active', () => {
  /** Saved with b.las active; its coordinate system is picked after the save and stored. */
  async function saved(): Promise<{ doc: ReturnType<App['save']>; picks: ReturnType<typeof pickStore> }> {
    const picks = pickStore();
    const a = await aThenB(picks);
    const doc = a.save(true);
    a.pickCrs(32633);
    await a.checksum('b');
    return { doc, picks };
  }

  it('puts both back on that layer', async () => {
    const { doc, picks } = await saved();
    const a = await app({ statics: [A, B], picks });
    await a.checksum('a');
    await a.checksum('b');
    a.deps.scans.setActive('b');
    expect(await runImport(sessionFile(doc), {}, a.io)).toBe(true);
    near(cameraAt(a, 'a'), ON_A);
    near(clipAt(a, 'a'), ON_A);
  });

  it('leaves both out and names their layer when it is not open', async () => {
    const { doc, picks } = await saved();
    const a = await app({ statics: [B], picks });
    expect(await runImport(sessionFile(doc), {}, a.io)).toBe(true);
    expect(a.live.applied?.camera).toBeUndefined();
    expect(a.live.applied?.clip).toBeUndefined();
    expect(a.toasts.join(' ')).toContain('Its camera and clip box are those of “a.las”, so they were not applied.');
  });
});

describe('a file whose camera or clip box names a scan', () => {
  /** A session saved with the camera and the clip box on a.las and a saved view of both, parsed again after `edit`. */
  async function parsed(edit: (doc: Record<string, unknown>) => void): Promise<ReturnType<typeof parseSession>> {
    const a = await aThenB();
    a.saveView();
    const doc = JSON.parse(serializeSession(a.save(true))) as Record<string, unknown>;
    edit(doc);
    return parseSession(JSON.stringify(doc));
  }

  it('keeps the names that the file has a record for', async () => {
    const s = await parsed(() => {});
    const id = s.projectFrame!.layers.find((l) => l.sourceName === 'a.las')!.layerId;
    expect([s.cameraLayerId, s.clipLayerId]).toEqual([id, id]);
  });

  it('drops a camera and a clip box on a scan the file has no record of, and says so', async () => {
    const s = await parsed((doc) => {
      doc.cameraLayerId = doc.clipLayerId = 'none';
      (doc.views as Array<Record<string, unknown>>)[0]!.clipLayerId = 'none';
    });
    expect([s.camera, s.cameraLayerId, s.clip, s.clipLayerId]).toEqual([undefined, undefined, undefined, undefined]);
    expect(s.views).toHaveLength(1);
    expect(s.views[0]!.clip).toBeUndefined();
    const said = s.loadNotes!.join(' ');
    expect(said).toContain('The camera was not restored: the session does not record the scan it is on.');
    expect(said).toContain('The clip box was not restored: the session does not record the scan it is on.');
    expect(said).toMatch(/The clip box of the saved view “.+” was not restored/);
  });
});

describe('a saved view with its camera and its clip box on two layers', () => {
  /** Saved with the camera on b.las and the clip box on a.las. */
  async function saved(): Promise<ReturnType<App['save']>> {
    const a = await aThenB();
    look(a, 'b', ON_B);
    a.saveView();
    return a.save();
  }

  it.each([['a', 'b'], ['b', 'a']])('waits until both are open, with %s opened before %s', async (first, second) => {
    const doc = await saved();
    const layer = { a: A, b: B } as Record<string, StaticLayer>;
    const a = await app({ statics: [layer[first]!] });
    expect(await runImport(sessionFile(doc), {}, a.io)).toBe(true);
    await settled();
    expect(a.views()).toEqual([]);
    // It is kept in a session saved while it waits.
    expect(a.save().views).toHaveLength(1);
    await a.openStatic(layer[second]!);
    await settled();
    expect(a.views()).toHaveLength(1);
    a.restoreView(0);
    near(cameraAt(a, 'b'), ON_B);
    near(clipAt(a, 'a'), ON_A);
  });

  it('waits when only one of them opens after the import', async () => {
    const C: StaticLayer = { id: 'c', name: 'c.las', origin: [402500, 5203000, 30], crs: 'none' };
    const from = await aThenB();
    look(from, 'b', ON_B);
    from.saveView();
    await from.openStatic(C);
    from.deps.scans.setActive('c');
    const doc = from.save();
    const a = await app({ statics: [C] });
    expect(await runImport(sessionFile(doc), {}, a.io)).toBe(true);
    await settled();
    await a.openStatic(B);
    await settled();
    expect(a.views()).toEqual([]);
    await a.openStatic(A);
    await settled();
    a.restoreView(0);
    near(cameraAt(a, 'b'), ON_B);
    near(clipAt(a, 'a'), ON_A);
  });

  it('keeps the clip box where it is when it has corners on two layers and one moves', async () => {
    const a = await aThenB();
    const p = sub(ON_A, base(a, 'a'));
    measure(a, { id: 'box', kind: 'box', points: [p, add(p, [9, 9, 3])], owner: { layerId: stable(a, 'b'), frame: 'project' }, pickLayers: [stable(a, 'a'), stable(a, 'b')] });
    expect(a.useBox('box')).toBe(true);
    a.saveView();
    const before = a.views()[0]!.state!.clip!.box.min;
    a.toasts.length = 0;
    a.pickCrs(32633);
    near(a.views()[0]!.state!.clip!.box.min, before);
    // One message names all that did not move.
    const said = a.toasts.filter((t) => t.includes('did not move'));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('1 measurement and the clip box of 1 saved view name another scan too');
    expect(said[0]).toContain('The clip box has corners on it and on another scan');
  });
});

describe('while a scan is opening', () => {
  it('keeps the scan of the camera and the clip box when no scan is open in between', async () => {
    const a = await app({ statics: [A] });
    look(a, 'a', ON_A);
    clipTo(a, 'a', ON_A);
    a.refreshFrames();
    const was = a.clouds.get('a')!;
    a.deps.setLoading(true);
    a.clouds.delete('a');
    a.refreshFrames();
    a.deps.setLoading(false);
    // The same file, drawn from another origin.
    a.clouds.set('a', { ...was, sourceOrigin: [399100, 5199100, 10] } as unknown as typeof was);
    a.refreshFrames();
    near(cameraAt(a, 'a'), ON_A);
    near(clipAt(a, 'a'), ON_A);
  });
});

describe('the import message', () => {
  const SENTENCE = 'measurements were realigned';
  /** One measurement on each layer, saved with b.las active. */
  async function both(work = true): Promise<ReturnType<App['save']>> {
    const a = await app({ statics: [A, B] });
    a.deps.scans.setActive('b');
    if (work) {
      for (const [id, at] of [['a', ON_A], ['b', ON_B]] as const) {
        const p = sub(at, base(a, id));
        measure(a, { id: `m${id}`, points: [p, add(p, [1, 1, 0])], owner: { layerId: stable(a, id), frame: 'project' }, pickLayers: [stable(a, id)] });
      }
    }
    return a.save();
  }

  it.each(['a', 'b'])('does not say measurements moved when none did, with %s active', async (active) => {
    const doc = await both();
    const a = await app({ statics: [A, B] });
    a.deps.scans.setActive(active);
    expect(await runImport(sessionFile(doc), {}, a.io)).toBe(true);
    expect(a.work.measure.getMeasurements().map((m) => m.points)).toEqual(doc.measurements.map((m) => m.points));
    expect(a.toasts.join(' ')).toContain('Session restored: 2 items');
    expect(a.toasts.join(' ')).not.toContain(SENTENCE);
  });

  it('does not say so for a session with no measurement', async () => {
    const doc = await both(false);
    const a = await app({ statics: [A, B] });
    expect(await runImport(sessionFile(doc), {}, a.io)).toBe(true);
    expect(a.toasts.join(' ')).toContain('Session restored: 0 items');
    expect(a.toasts.join(' ')).not.toContain(SENTENCE);
  });

  it('says so when a measurement moved to a layer drawn from another origin', async () => {
    const picks = pickStore();
    const doc = await both();
    const a = await app({ statics: [A, B], picks });
    a.deps.scans.setActive('b');
    a.pickCrs(32633);
    expect(await runImport(sessionFile(doc), {}, a.io)).toBe(true);
    near(add(a.work.measure.getMeasurements().find((m) => m.id === 'mb')!.points[0]!, base(a, 'b')), ON_B);
    expect(a.toasts.join(' ')).toContain(SENTENCE);
  });
});
