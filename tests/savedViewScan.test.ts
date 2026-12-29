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
import { heldSessionWork, sessionSaveRefusal } from '../src/app/pendingSessionRestore';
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

  it('is held and left out, with its scan named, when a streamed scan is the only one open', async () => {
    const a = await app({ statics: [THIRD] });
    saveView(a, THIRD.name, T, T_EYE);
    await a.open(() => {});
    a.removeStatic(THIRD.id);
    expect(a.views()).toEqual([]);
    expect(a.save().views).toEqual([]);
    expect(a.toasts.at(-1)).toBe('withheld: 1 item waiting for its scan left out of the session: no open scan has a proven identity to record it against. Open “third.las”, then save the session again.');
    await a.openStatic({ ...THIRD, id: 'again' });
    await settled();
    expectView(a, 0, THIRD.name, T, T_EYE);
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

describe('a file that does not say where its streamed scan is, with a sample of it open', () => {
  it('asks for the full file, and then places the view and the camera on it', async () => {
    const a = await app({ statics: [THIRD] });
    await a.open(() => {});
    saveView(a, NAME, P1, P2);
    setCamera(a);
    const doc = a.save();
    reset();
    const { streamOrigin: _o, ...scanSummary } = doc.scanSummary as unknown as Record<string, unknown>;
    const old = { ...doc, scanSummary, projectFrame: { ...doc.projectFrame, layers: doc.projectFrame!.layers.filter((l) => !l.layerId.startsWith('preview-')) } } as unknown as Doc;
    const b = await app({ statics: [THIRD] });
    await b.open(() => quota());
    b.deps.scans.setActive(THIRD.id);
    await load(b, old);
    expect(b.views()).toEqual([]);
    expect(b.toasts.at(-1)).toContain(`1 saved view was not restored: the session does not record where “${NAME}” is. The open layer of that name does not show it. Open the full file, then import the session again.`);
    b.removeStatic(b.viewer.clouds().find((c) => b.clouds.get(c)!.name === NAME)!);
    await b.open(() => {});
    await load(b, old);
    expect(b.views()).toHaveLength(1);
    expectView(b, 0, NAME, P1, P2);
    expectCamera(b, NAME);
  });
});

describe('a file of two layers in one frame that does not say which layer a view was made on', () => {
  it('puts the view on the open layer when the layer its summary names is not open', async () => {
    const a = await app({ statics: [THIRD, OTHER] });
    saveView(a, THIRD.name, T, T_EYE);
    a.deps.scans.setActive(OTHER.id);
    const doc = a.save();
    reset();
    const b = await app({ statics: [THIRD] });
    await load(b, { ...doc, views: doc.views.map(({ layerId: _l, ...v }) => v) } as unknown as Doc);
    expect(heldSessionWork()).toBeNull();
    expectView(b, 0, THIRD.name, T, T_EYE);
  });
});

describe('a session imported with no scan open', () => {
  it('is not saved until its scan opens, and says so', async () => {
    const a = await app({ statics: [THIRD, OTHER] });
    saveView(a, THIRD.name, T, T_EYE);
    const doc = a.save();
    reset();
    const b = await app();
    await load(b, doc);
    const state = { hasScan: false, heldWork: false, savedViews: b.views().length };
    expect(sessionSaveRefusal(state)).toContain('The imported session is waiting for its scan. Open the scan, then save the session.');
    await b.openStatic(THIRD);
    await settled();
    expect(sessionSaveRefusal({ ...state, hasScan: true })).toBeNull();
    expectView(b, 0, THIRD.name, T, T_EYE);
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

/** A measurement picked on the scan `name`, from `p` to `T_EYE`, in survey coordinates. */
function measure(a: App, id: string, name: string, p: V3): void {
  const o = drawnFrom(a, name);
  const cloud = a.viewer.clouds().map((c) => a.clouds.get(c)!).find((c) => c.name === name) ?? a.viewer.streamingCloud;
  a.work.measure.getMeasurements().push({ id, kind: 'distance', name: 'D', closed: false, points: [sub(p, o), sub(T_EYE, o)], ...pickMarks(a, cloud) } as Measurement);
}
/** The measurement `id` is in the scene, at `p` on the scan `name`. */
function expectMeasured(a: App, id: string, name: string, p: V3): void {
  const m = a.work.measure.getMeasurements().find((x) => x.id === id);
  expect(m, `${id} is in the scene`).toBeDefined();
  near(add(m!.points[0]!, drawnFrom(a, name)), p);
}
const NO_CRS: StaticLayer = { ...THIRD, crs: 'none' };
const NO_CRS_2: StaticLayer = { ...OTHER, crs: 'none' };

describe('layers that share no coordinate system', () => {
  const pages: Array<[string, StaticLayer[]]> = [['the same order', [NO_CRS, NO_CRS_2]], ['the reverse order', [NO_CRS_2, NO_CRS]], ['a file with another CRS second', [NO_CRS, { ...FAR, crs: 'other' }]]];
  it.each(pages)('a view and a measurement of the layer that is not active go back on it, opened in %s', async (_what, statics) => {
    const a = await app({ statics: [NO_CRS, NO_CRS_2] });
    saveView(a, THIRD.name, T, T_EYE);
    a.deps.scans.setActive(OTHER.id);
    measure(a, 'm', THIRD.name, T);
    const doc = a.save();
    reset();
    const b = await app({ statics });
    await load(b, doc);
    expectView(b, 0, THIRD.name, T, T_EYE);
    expectMeasured(b, 'm', THIRD.name, T);
    expect(heldSessionWork()).toBeNull();
    expect(doc.projectFrame?.layers.map((l) => [l.sourceName, l.sourceToProject])).toEqual([[THIRD.name, [0, 0, 0]], [OTHER.name, [0, 0, 0]]]);
  });

  it('a view of a layer goes back on it beside a sample of a streamed file', async () => {
    const a = await app({ statics: [NO_CRS], sampleCrs: 'none' });
    saveView(a, THIRD.name, T, T_EYE);
    await a.open(() => quota());
    const doc = a.save();
    reset();
    const b = await app({ statics: [NO_CRS], sampleCrs: 'none' });
    await b.open(() => quota());
    await load(b, doc);
    expectView(b, 0, THIRD.name, T, T_EYE);
  });

  it('keep their views, and the streamed scan its measurement, with a scan streamed beside them', async () => {
    const a = await app({ statics: [NO_CRS, NO_CRS_2] });
    saveView(a, THIRD.name, T, T_EYE);
    a.deps.scans.setActive(OTHER.id);
    await a.open(() => {});
    measure(a, 'm', NAME, P1);
    const doc = a.save();
    expect(a.toasts.filter((t) => t.startsWith('withheld'))).toEqual([]);
    expect(doc.views).toHaveLength(1);
    a.closeScan();
    const b = await app({ statics: [NO_CRS, NO_CRS_2] });
    await b.open(() => {});
    await load(b, doc);
    expectView(b, 0, THIRD.name, T, T_EYE);
    expectMeasured(b, 'm', NAME, P1);
  });
});

describe('a layer read again at another density', () => {
  it.each<[string, boolean, boolean]>([
    ['the default density', false, false], ['the higher density', true, false],
    ['the default density beside a streamed scan', false, true], ['the higher density beside a streamed scan', true, true],
  ])('keeps its view and its measurement when the file is imported at %s', async (_what, dense, stream) => {
    const a = await app({ statics: stream ? [THIRD] : [OTHER, THIRD] });
    a.deps.scans.setActive(THIRD.id);
    saveView(a, THIRD.name, T, T_EYE);
    measure(a, 'm', THIRD.name, T);
    if (stream) await a.open(() => {});
    await a.reload(THIRD.id);
    const doc = a.save();
    expect(doc.projectFrame!.layers.filter((l) => l.sourceName === THIRD.name)).toHaveLength(1);
    a.closeScan();
    const b = await app({ statics: stream ? [] : [OTHER] });
    await b.openStatic({ ...THIRD, dense });
    if (stream) await b.open(() => {});
    await load(b, doc);
    expect(heldSessionWork()).toBeNull();
    expectView(b, 0, THIRD.name, T, T_EYE);
    expectMeasured(b, 'm', THIRD.name, T);
    expect(b.toasts.at(-1)).not.toContain('waiting for');
  });

  it('is not asked for when the open file of its name is another one', async () => {
    const a = await app({ statics: [OTHER, THIRD] });
    saveView(a, OTHER.name, T, T_EYE);
    const doc = a.save();
    reset();
    const b = await app({ statics: [THIRD, { ...OTHER, origin: [399500, 5199500, 10] }] });
    await load(b, doc);
    expect(b.views()).toEqual([]);
    expect(heldSessionWork()?.views).toHaveLength(1);
    expect(b.toasts.at(-1)).toContain('1 item was made on “other.las”, and the open file of that name does not match, so it was not placed. Saving the session keeps it.');
    expect(b.toasts.at(-1)).not.toContain('waiting for');
  });
});

describe('a measurement made on the one layer after a scan was streamed beside it', () => {
  const FLAT: StaticLayer = { id: 's5', name: 'flat.las', origin: [401900, 5197000, 90] };
  const F: V3 = [401950, 5197100, 95];
  const saved = async (crs: StaticLayer['crs']): Promise<Doc> => {
    const a = await app({ statics: [{ ...FLAT, crs }] });
    await a.open(() => {});
    measure(a, 'm', FLAT.name, F);
    const doc = a.save();
    reset();
    return doc;
  };
  /** The same file with the pick and no owner, as earlier builds write it. */
  const noOwner = (doc: Doc): Doc => ({ ...doc, measurements: doc.measurements.map(({ owner: _o, ...m }) => m) });

  it.each<[string, NonNullable<StaticLayer['crs']>, boolean]>([
    ['with no CRS', 'none', false], ['with a horizontal CRS', 'flat', false], ['with a compound CRS', 'shared', false],
    ['with no CRS, from a file that names its pick alone', 'none', true], ['with a horizontal CRS, from a file that names its pick alone', 'flat', true],
  ])('goes back on it beside a sample of the streamed file, %s', async (_what, crs, bare) => {
    const doc = await saved(crs);
    const b = await app({ statics: [{ ...FLAT, crs }], sampleCrs: crs });
    await b.open(() => quota());
    await load(b, bare ? noOwner(doc) : doc);
    expectMeasured(b, 'm', FLAT.name, F);
  });
});

describe('work on a streamed scan in a file that does not say so', () => {
  const Q: V3 = [400050, 5200060, 57];
  /** The file as v0.7.2 writes it: no owner on work made on the streamed scan beside one layer, and no record of that scan. */
  const oldFile = async (): Promise<Doc> => {
    const a = await app({ statics: [THIRD] });
    await a.open(() => {});
    measure(a, 'm', NAME, Q);
    place(a, drawnFrom(a, NAME), '2');
    const doc = a.save();
    reset();
    const { streamOrigin: _o, ...scanSummary } = doc.scanSummary as unknown as Record<string, unknown>;
    const bare = <T extends object>(x: T): T => { const { owner: _w, pickLayers: _p, ...rest } = x as T & { owner?: unknown; pickLayers?: unknown }; return rest as T; };
    return {
      ...doc, scanSummary, projectFrame: { ...doc.projectFrame, layers: doc.projectFrame!.layers.filter((l) => !l.layerId.startsWith('preview-')) },
      measurements: doc.measurements.filter((m) => m.id === 'm').map(bare), annotations: doc.annotations.map(bare), views: [],
    } as unknown as Doc;
  };
  const noted = (b: App): V3 => { const n = b.work.annotate.getAnnotations()[0]!; return [n.localPosition.x, n.localPosition.y, n.localPosition.z]; };

  it('is placed when the same scans are open', async () => {
    const doc = await oldFile();
    const b = await app({ statics: [THIRD] });
    await b.open(() => {});
    await load(b, doc);
    expectMeasured(b, 'm', NAME, Q);
    near(add(noted(b), drawnFrom(b, NAME)), P1);
  });

  it.each<[string, StaticLayer[]]>([['alone', []], ['beside layers opened in another order', [OTHER, THIRD]]])(
    'leaves the measurement out, with a notice, and places the note, with the streamed scan open %s', async (_what, statics) => {
      const doc = await oldFile();
      const b = await app({ statics });
      await b.open(() => {});
      await load(b, doc);
      expect(b.work.measure.getMeasurements()).toEqual([]);
      near(add(noted(b), drawnFrom(b, NAME)), P1);
      expect(b.toasts.at(-1)).toContain(`1 measurement was not restored: the session does not record whether it was made on “${NAME}” or on a layer beside it. Open the scans that were open when it was saved, in the same order, then import it again.`);
    });

  it('is left out, with a notice, when only the layer is open', async () => {
    const doc = await oldFile();
    const b = await app({ statics: [THIRD] });
    await load(b, doc);
    expect(b.work.measure.getMeasurements()).toEqual([]);
    expect(b.work.annotate.getAnnotations()).toEqual([]);
    expect(b.toasts.at(-1)).toContain(`1 annotation was not restored: the session does not record where “${NAME}” is.`);
    expect(b.toasts.at(-1)).toContain('1 measurement was not restored');
  });
});

describe('what an import leaves out', () => {
  it('names the scan whose camera, clip box, coordinate system and filters are not applied', async () => {
    const a = await app({ statics: [THIRD] });
    await a.open(() => {});
    setCamera(a);
    const doc = { ...a.save(), crs: { kind: 'projected', epsg: 32634, source: 'user-override', userConfirmed: true, confidence: 'high', name: 'X', linearUnit: 'metre', linearUnitToMetres: 1 }, classFilter: [2] } as unknown as Doc;
    reset();
    const b = await app({ statics: [THIRD] });
    const set = vi.fn(() => null);
    Object.assign(b.io, { setCrsOverride: set });
    await load(b, doc);
    expect(set).not.toHaveBeenCalled();
    expect(b.live.applied?.classFilter).toBeUndefined();
    expect(b.toasts.at(-1)).toContain(`Its camera, clip box, coordinate system and filters are those of “${NAME}”, so they were not applied.`);
  });

  it('leaves the camera alone when the layer it is of is not open', async () => {
    const a = await app({ statics: [THIRD, OTHER] });
    a.deps.scans.setActive(OTHER.id);
    a.live.state = { camera: lookAt(drawnFrom(a, OTHER.name), P1, P2) };
    const doc = a.save();
    reset();
    const b = await app({ statics: [THIRD] });
    await load(b, doc);
    expect(b.live.applied?.camera).toBeUndefined();
    expect(b.toasts.at(-1)).toContain('Its camera is that of “other.las”, so it was not applied.');
  });

  it('counts the work of an earlier import that was still waiting', async () => {
    const a = await app({ statics: [THIRD, OTHER] });
    measure(a, 'm', OTHER.name, T);
    const first = a.save();
    reset();
    const c = await app({ statics: [THIRD] });
    saveView(c, THIRD.name, T, T_EYE);
    const second = c.save();
    reset();
    const b = await app({ statics: [THIRD] });
    await load(b, first);
    expect(heldSessionWork()?.measurements).toHaveLength(1);
    await load(b, second);
    expect(heldSessionWork()).toBeNull();
    expect(b.toasts.at(-1)).toContain('1 item of an earlier session, waiting for “other.las”, was left out: this session replaced it.');
  });

  it('is no view of a preview that is held already', async () => {
    const a = await app();
    let doc!: Doc;
    await a.open(() => { saveView(a, NAME, P1, P2); doc = a.save(); a.cancel(); });
    expect(heldSessionWork()?.views).toHaveLength(1);
    await load(a, doc);
    expect(a.views().length + (heldSessionWork()?.views?.length ?? 0)).toBe(1);
  });
});

describe('work held for a scan that opens while a session waits', () => {
  it.each<[string, () => Error | void]>([['as a sample', () => quota()], ['in full', () => {}]])('is placed too when that session is applied on the scan, opened %s', async (_what, end) => {
    const a = await app({ statics: [THIRD] });
    await a.open(() => {});
    saveView(a, NAME, P1, P2);
    const doc = a.save();
    reset();
    const b = await app({ statics: [FAR] });
    // Held from a preview that was cancelled.
    await b.open(() => { saveView(b, NAME, T, T_EYE); b.cancel(); });
    expect(await runImport(sessionFile(doc), {}, b.io)).toBe(false);
    await b.open(() => end());
    await settled();
    expect(heldSessionWork()).toBeNull();
    expect(b.views()).toHaveLength(2);
    const at = b.views().map((v) => add(v.pose.target, drawnFrom(b, NAME)));
    for (const p of [P1, T]) expect(at.some((x) => x.every((c, k) => Math.abs(c - p[k]!) < 1e-6)), `${p.join()} among ${at.join(' ')}`).toBe(true);
  });
});
