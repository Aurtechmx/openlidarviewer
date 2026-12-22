/**
 * savedViewScan.test.ts: a saved view, the camera and the clip box keep the
 * scan they were made on through save, import and held work, with a large LAS
 * streamed beside static layers.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import type { StoredView } from '../src/app/appContext';
import { importSession as runImport } from '../src/app/sessionIo';
import { restoreStoredHeldWork } from '../src/app/heldWorkRestore';
import { heldWorkToJson } from '../src/app/heldWorkDoc';
import { heldSessionWork } from '../src/app/pendingSessionRestore';
import type { Measurement } from '../src/render/measure/types';
import {
  add, app, NAME, OTHER, P1, P2, pickMarks, place, quota, reset, sessionFile, settled, sub, useSessionScenes,
  type App, type Doc, type StaticLayer, type V3,
} from './support/sessionScenes';

useSessionScenes();

const THIRD: StaticLayer = { id: 's3', name: 'third.las', origin: [401200, 5198500, 30] };
const FAR: StaticLayer = { id: 's4', name: 'far.las', origin: [402500, 5203000, 30] };
/** Where the view of the static layer looks, in survey coordinates. */
const T: V3 = [401300, 5198600, 40];
const T_EYE: V3 = [401310, 5198610, 60];

/** The origin the open scan named `name` is drawn from. */
function drawnFrom(a: App, name: string): V3 {
  const s = a.viewer.streamingCloud as unknown as { name: string; renderOrigin: V3 } | null;
  if (s?.name === name) return s.renderOrigin;
  const id = a.viewer.clouds().find((c) => a.clouds.get(c)!.name === name)!;
  return [...a.io.layerOrigin!(a.identity.stableIdFor(id)!)!];
}
const lookAt = (o: V3, target: V3, eye: V3): StoredView['pose'] => ({ position: sub(eye, o), target: sub(target, o) } as StoredView['pose']);
const boxAt = (o: V3): NonNullable<StoredView['state']>['clip'] => ({ box: { min: sub(P1, o), max: sub(P2, o) }, mode: 'keep-inside', enabled: true });
/** Save a view of the scan `name` that looks at `target`, with a clip box. */
function saveView(a: App, name: string, target: V3, eye: V3): void {
  const o = drawnFrom(a, name);
  a.bookmarks.add({ pose: lookAt(o, target, eye), state: { clip: { box: { min: sub(target, o), max: sub(eye, o) }, mode: 'keep-inside', enabled: true } } });
}
const near = (got: readonly number[], want: V3): void => { got.forEach((c, k) => expect(c).toBeCloseTo(want[k]!, 6)); };
/** The listed view number `i` is at its survey position on the scan `name`. */
function expectView(a: App, i: number, name: string, target: V3, eye: V3): void {
  const v = a.views()[i]!;
  const o = drawnFrom(a, name);
  near(add(v.pose.target, o), target);
  near(add(v.pose.position, o), eye);
  near(add(v.state!.clip!.box.min, o), target);
  near(add(v.state!.clip!.box.max, o), eye);
}
/** The camera and the clip box of the last import are at their survey position on the scan `name`. */
function expectCamera(a: App, name: string): void {
  const o = drawnFrom(a, name);
  near(add(a.live.applied!.camera!.target, o), P1);
  near(add(a.live.applied!.clip!.box.min, o), P1);
  near(add(a.live.applied!.clip!.box.max, o), P2);
}
const setCamera = (a: App): void => {
  const o = drawnFrom(a, NAME);
  a.live.state = { camera: lookAt(o, P1, P2), clip: boxAt(o) };
};
const load = async (a: App, doc: Doc): Promise<void> => {
  expect(await runImport(sessionFile(doc), {}, a.io)).toBe(true);
  await settled();
};

describe('a session saved with a scan streamed beside a layer, holding one view of the layer', () => {
  const saved = async (when: 'preview' | 'finished', withView: boolean): Promise<Doc> => {
    const a = await app({ statics: [THIRD] });
    if (withView) saveView(a, THIRD.name, T, T_EYE);
    let doc!: Doc;
    const save = (): void => { setCamera(a); doc = a.save(); };
    await a.open(() => { if (when === 'preview') save(); });
    if (when === 'finished') save();
    reset();
    return doc;
  };

  it.each([['preview', undefined], ['finished', undefined], ['preview', [399990, 5199990, 50]], ['finished', [399990, 5199990, 50]]] as Array<['preview' | 'finished', V3 | undefined]>)(
    'saved on the %s, puts the camera and the clip box on a sample of the streamed file with origin %s', async (when, sampleOrigin) => {
      const doc = await saved(when, true);
      const b = await app({ statics: [THIRD], ...(sampleOrigin ? { sampleOrigin } : {}) });
      await b.open(() => quota());
      await load(b, doc);
      expectCamera(b, NAME);
      expect(b.views()).toHaveLength(1);
      expectView(b, 0, THIRD.name, T, T_EYE);
      expect(b.toasts.at(-1)).toContain('Session restored: 1 item');
    });

  it.each<[string, boolean]>([['with the view', true], ['with no saved work', false]])(
    'names the streamed scan in the file %s', async (_what, withView) => {
      const doc = await saved('finished', withView);
      expect(doc.scanSummary?.streamOrigin).toBeDefined();
      expect(doc.projectFrame?.layers.map((l) => l.sourceName)).toEqual([THIRD.name, NAME]);
      const b = await app({ statics: [THIRD] });
      await b.open(() => quota());
      await load(b, doc);
      expectCamera(b, NAME);
    });

  it('leaves the camera and the clip box alone when only the layer is open, and names their scan', async () => {
    const doc = await saved('finished', true);
    const b = await app({ statics: [THIRD] });
    await load(b, doc);
    expectView(b, 0, THIRD.name, T, T_EYE);
    expect(b.live.applied?.camera).toBeUndefined();
    expect(b.live.applied?.clip).toBeUndefined();
    expect(b.toasts.at(-1)).toContain(`Its camera and clip box are those of “${NAME}”, so they were not applied.`);
  });
});

describe('a view made on a layer that is not the active one at save', () => {
  const saved = async (stream: boolean): Promise<Doc> => {
    const a = await app({ statics: [THIRD] });
    saveView(a, THIRD.name, T, T_EYE);
    await a.openStatic(OTHER);
    if (stream) await a.open(() => {});
    const doc = a.save();
    reset();
    return doc;
  };

  it.each<[string, boolean, StaticLayer[], boolean]>([
    ['beside another layer', true, [THIRD, FAR], false], ['beside the streamed scan', true, [THIRD], true], ['saved with no streamed scan', false, [THIRD, FAR], false],
  ])('goes on its own layer, %s', async (_what, stream, statics, open) => {
    const doc = await saved(stream);
    const b = await app({ statics });
    if (open) await b.open(() => {});
    await load(b, doc);
    expect(b.views()).toHaveLength(1);
    expectView(b, 0, THIRD.name, T, T_EYE);
    expect(heldSessionWork()?.views ?? []).toEqual([]);
    expect(b.toasts.join(' ')).toContain('Session restored: 1 item');
    expect(b.toasts.join(' ')).not.toContain('waiting for');
  });

  it('waits for its own layer when the active one is open', async () => {
    const doc = await saved(false);
    const b = await app({ statics: [OTHER] });
    await load(b, doc);
    expect(b.views()).toEqual([]);
    expect(b.toasts.at(-1)).toContain('1 item is waiting for its scan (“third.las”)');
    await b.openStatic(THIRD);
    await settled();
    expectView(b, 0, THIRD.name, T, T_EYE);
  });
});

describe('a view of a layer restored from held work while a scan is streamed beside it', () => {
  /** Held work of third.las: one view, from a session imported while it was not open. */
  const heldCopy = async (): Promise<string> => {
    const a = await app({ statics: [THIRD, OTHER] });
    saveView(a, THIRD.name, T, T_EYE);
    const doc = a.save();
    reset();
    const b = await app({ statics: [OTHER] });
    await load(b, doc);
    const json = heldWorkToJson(heldSessionWork()!);
    expect(heldSessionWork()!.views).toHaveLength(1);
    reset();
    return json;
  };

  it('is saved as a view of its layer', async () => {
    const json = await heldCopy();
    const a = await app({ statics: [THIRD] });
    await a.open(() => {});
    expect(await restoreStoredHeldWork(json, a.io)).toEqual({ placed: 1, rest: null });
    expectView(a, 0, THIRD.name, T, T_EYE);
    const doc = a.save();
    reset();
    const b = await app({ statics: [OTHER, THIRD] });
    await b.open(() => {});
    await load(b, doc);
    expect(b.views()).toHaveLength(1);
    expectView(b, 0, THIRD.name, T, T_EYE);
    expect(b.toasts.at(-1)).toContain('Session restored: 1 item');
  });
});

describe('the views made on a preview beside a layer', () => {
  it.each<[string, V3 | undefined]>([['the same origin', undefined], ['another origin', [399990, 5199990, 50]]])(
    'follow the scan to a sample with %s', async (_what, sampleOrigin) => {
      const a = await app({ statics: [THIRD], ...(sampleOrigin ? { sampleOrigin } : {}) });
      saveView(a, THIRD.name, T, T_EYE);
      await a.open(() => { saveView(a, NAME, P1, P2); return quota(); });
      expectView(a, 0, THIRD.name, T, T_EYE);
      expectView(a, 1, NAME, P1, P2);
    });

  it('are held after Cancel, and go back once when the file opens again', async () => {
    const a = await app({ statics: [THIRD] });
    saveView(a, THIRD.name, T, T_EYE);
    await a.open((o) => { place(a, o); a.cancel(); });
    expect(a.views()).toHaveLength(1);
    expectView(a, 0, THIRD.name, T, T_EYE);
    expect(a.toasts.at(-1)).toContain('1 measurement, 1 annotation and 1 saved view placed on the preview of “big.las” are kept.');
    await a.open(() => {});
    expect(a.views()).toHaveLength(2);
    near(add(a.views()[1]!.pose.target, drawnFrom(a, NAME)), P1);
    expect(heldSessionWork()).toBeNull();
  });
});

describe('a view of a layer that is closed', () => {
  it('is saved with the record of that layer, and goes on it when it is open again', async () => {
    const a = await app({ statics: [THIRD, OTHER] });
    saveView(a, THIRD.name, T, T_EYE);
    a.removeStatic(THIRD.id);
    const doc = a.save();
    expect(doc.projectFrame?.layers.map((l) => l.sourceName).sort()).toEqual([OTHER.name, THIRD.name]);
    await a.openStatic(THIRD);
    const again = a.save();
    expect(again.projectFrame?.layers).toHaveLength(2);
    reset();
    for (const d of [doc, again]) {
      const b = await app({ statics: [OTHER, THIRD] });
      await load(b, d);
      expectView(b, 0, THIRD.name, T, T_EYE);
      reset();
    }
  });

  it('is left out, with its scan named, when a streamed scan is the only one open', async () => {
    const a = await app({ statics: [THIRD] });
    saveView(a, THIRD.name, T, T_EYE);
    await a.open(() => {});
    a.removeStatic(THIRD.id);
    expect(a.save().views).toEqual([]);
    expect(a.toasts.at(-1)).toBe('withheld: 1 saved view left out of the session: made on “third.las”, which is not open. Open it, then save the session again.');
  });
});

describe('a file that does not say which scan a view was made on', () => {
  /** The file as v0.7.2 writes it with two layers and a streamed scan: records of the layers only, and no scan on a view. */
  const oldFile = async (): Promise<Doc> => {
    const a = await app({ statics: [THIRD, FAR] });
    await a.open(() => {});
    saveView(a, NAME, P1, P2);
    setCamera(a);
    const doc = a.save();
    reset();
    const { streamOrigin: _o, ...scanSummary } = doc.scanSummary as unknown as Record<string, unknown>;
    const layers = doc.projectFrame!.layers.filter((l) => !l.layerId.startsWith('preview-'));
    expect(layers.map((l) => l.sourceName)).toEqual([THIRD.name, FAR.name]);
    return { ...doc, scanSummary, projectFrame: { ...doc.projectFrame, layers }, views: doc.views.map(({ layerId: _l, ...v }) => v) } as unknown as Doc;
  };

  it('is read as views of the streamed scan its summary names', async () => {
    const doc = await oldFile();
    const b = await app({ statics: [THIRD, FAR] });
    await b.open(() => {});
    await load(b, doc);
    expect(b.views()).toHaveLength(1);
    expectView(b, 0, NAME, P1, P2);
    expectCamera(b, NAME);
  });

  it('leaves the views, the camera and the clip box out, with a notice, while that scan is not open', async () => {
    const doc = await oldFile();
    const b = await app({ statics: [THIRD, FAR] });
    await load(b, doc);
    expect(b.views()).toEqual([]);
    expect(b.live.applied?.camera).toBeUndefined();
    expect(b.live.applied?.clip).toBeUndefined();
    expect(b.toasts.at(-1)).toContain(`Its camera and clip box are those of “${NAME}”, so they were not applied.`);
    expect(b.toasts.at(-1)).toContain(`1 saved view was not restored: the session does not record where “${NAME}” is. Open it, then import the session again.`);
  });
});

describe('work of one scan', () => {
  it('held after Cancel goes on a sample of that scan when a waiting session of another scan is refused on it', async () => {
    const a = await app({ statics: [THIRD, FAR] });
    saveView(a, FAR.name, T, T_EYE);
    const doc = a.save();
    reset();
    const b = await app();
    await load(b, doc);
    await b.open(() => { saveView(b, NAME, P1, P2); b.cancel(); });
    expect(heldSessionWork()?.views).toHaveLength(1);
    await b.open(() => quota());
    await settled();
    expect(b.views()).toHaveLength(1);
    expectView(b, 0, NAME, P1, P2);
    expect(heldSessionWork()).toBeNull();
  });

  it('is listed once when its view is there already and the file is imported', async () => {
    const a = await app({ statics: [THIRD] });
    await a.open(() => { saveView(a, NAME, P1, P2); a.cancel(); });
    const doc = a.save();
    expect(doc.views).toHaveLength(1);
    a.closeScan();
    await a.open(() => {});
    await settled();
    expect(a.views()).toHaveLength(1);
    await load(a, doc);
    expect(a.views()).toHaveLength(1);
    expectView(a, 0, NAME, P1, P2);
  });

  it('includes a measurement picked on it while another layer was active', async () => {
    const a = await app({ statics: [THIRD, FAR] });
    a.deps.scans.setActive(FAR.id);
    const o = drawnFrom(a, THIRD.name);
    a.work.measure.getMeasurements().push({ id: 'm', kind: 'distance', name: 'D', closed: false, points: [sub(T, o), sub(T_EYE, o)], ...pickMarks(a, a.clouds.get(THIRD.id)) } as Measurement);
    const doc = a.save();
    reset();
    const b = await app({ statics: [THIRD] });
    await load(b, doc);
    const [m] = b.work.measure.getMeasurements();
    near(add(m!.points[0]!, drawnFrom(b, THIRD.name)), T);
    expect(heldSessionWork()).toBeNull();
  });
});
