/**
 * savedCameraAndClip.test.ts: a session keeps the survey place of its camera
 * and its clip box, whichever scan each is on. The file names that scan, or
 * holds the numbers in the frame of the streamed scan its summary names.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { importSession } from '../src/app/sessionIo';
import { recordBase } from '../src/io/sessionFrame';
import { add, BYTES, NAME, OTHER, quota, reset, sessionFile, settled, useSessionScenes, type Doc, type LayerCrs, type StaticLayer, type V3 } from './support/sessionScenes';
import { spot, spotWithBox, workScene, type WorkScene } from './support/workScene';

useSessionScenes();
afterEach(() => { vi.unstubAllGlobals(); });

const THIRD: StaticLayer = { id: 's2', name: 'third.las', origin: [401200, 5198500, 30] };
/** The origin of the points of big.las read as a sample, which is not that of the streamed file. */
const SAMPLE_AT: V3 = [399800, 5199700, 40];
const ON_BIG: V3 = [400110, 5200120, 60];
const ON_THIRD: V3 = [401230, 5198540, 33];
const ON_OTHER: V3 = [399010, 5199020, 13];

/** The scans of a page, in the order they are opened: big.las as a sample when storage is full, or streamed. */
type Page = 'stream' | 'third' | 'other' | 'third + stream' | 'other + stream' | 'third + sample' | 'sample + stream' | 'third + sample + stream' | 'third + other' | 'other + third' | 'third + other + stream' | 'other + third + stream';
/** `crs`: what other.las declares, when it is not the coordinate system of third.las. */
async function page(scans: Page, crs?: LayerCrs): Promise<WorkScene> {
  reset();
  const loaded = { third: THIRD, other: { ...OTHER, crs } };
  const s = await workScene(scans.split(' + ').flatMap((x) => loaded[x as 'third'] ?? []), { sampleOrigin: SAMPLE_AT });
  if (scans.includes('sample')) await s.a.open(() => quota(), BYTES, NAME);
  if (scans.includes('stream')) await s.a.open(() => {}, BYTES, NAME);
  s.a.toasts.length = 0;
  return s;
}
const sampleOf = (s: WorkScene): string => s.a.viewer.clouds().find((id) => s.a.clouds.get(id)!.name === NAME)!;

/** The scan the camera is on, and the survey position it looks at. */
const camera = (s: WorkScene): string => {
  const r = s.a.layerService.sceneScans().camera;
  return r ? spot(r.sourceName, add(s.a.viewer.getCameraPose().target, recordBase(r))) : 'no open scan';
};

/**
 * What `look` says of each page of `pages` after `doc` was imported there. A
 * file with no layer records names its scan by the summary alone, which a
 * sample does not match, so a page asks before it applies the file to one.
 */
async function readBack<P extends Page>(doc: Doc, pages: readonly P[], look: (s: WorkScene) => unknown, crs?: LayerCrs): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const scans of pages) {
    const s = await page(scans, crs);
    if (await s.a.deps.importSession(sessionFile(doc)) === false) {
      expect([doc.projectFrame, s.said().join(' ')]).toEqual([undefined, expect.stringContaining("couldn't be fully verified")]);
      expect(await importSession(sessionFile(doc), { skipScanConfirm: true }, s.a.io)).toBe(true);
    }
    await settled();
    out[scans] = look(s);
  }
  return out;
}
/** The sentences on the camera or the clip box that were said since the last call. */
const aboutThem = (s: WorkScene): string[] => s.said().filter((m) => /camera|clip box/.test(m));
const everywhere = (pages: readonly Page[], what: unknown): Record<string, unknown> => Object.fromEntries(pages.map((p) => [p, what]));

/** big.las as a loaded sample and streamed at once: two readings of one file, each drawn from its own origin. */
describe('the camera and the clip box on a sample of the streamed file', () => {
  const READ = ['stream', 'third + stream', 'third + sample', 'third + sample + stream'] as const;
  /** The camera goes to an item on the sample, and a clip box is drawn on it. */
  const WAYS: Record<string, (s: WorkScene, on: string) => void> = {
    'a saved view': (s, on) => { s.view(on, ON_BIG, 'North'); s.goTo('North'); },
    'a note': (s, on) => { s.a.goToNote(s.note(on, ON_BIG)); },
  };

  for (const from of ['third + sample + stream', 'sample + stream'] as const) for (const removed of [false, true]) {
    it.each(Object.keys(WAYS))(`${from}${removed ? ', the sample removed before the save' : ''}: are at their survey place after %s`, async (way) => {
      const s = await page(from);
      const on = sampleOf(s);
      WAYS[way]!(s, on);
      s.clip(on, ON_BIG);
      expect([camera(s), s.clipBox()]).toEqual([spot(NAME, ON_BIG), spot(NAME, ON_BIG)]);
      if (removed) s.a.removeStatic(on);
      s.said();
      const doc = s.a.save(true);
      expect(aboutThem(s)).toEqual([]);
      expect(await readBack(doc, READ, (t) => [camera(t), t.clipBox()])).toEqual(everywhere(READ, [spot(NAME, ON_BIG), spot(NAME, ON_BIG)]));
    });
  }

  it('keep the numbers of the stream when they are on the stream, also once its file is opened again', async () => {
    const s = await page('third + stream');
    s.view('stream', ON_BIG, 'North');
    s.goTo('North');
    s.clip('stream', ON_BIG);
    const first = s.a.save(true);
    await s.a.open(() => {}, BYTES, NAME);
    const again = s.a.save(true);
    for (const doc of [first, again]) {
      expect([doc.cameraLayerId, doc.clipLayerId]).toEqual([undefined, undefined]);
      expect(add(doc.camera!.target, doc.scanSummary!.streamOrigin!)).toEqual(ON_BIG);
      expect(add(doc.clip!.box.min, doc.scanSummary!.streamOrigin!)).toEqual(ON_BIG);
    }
  });

  it.each([
    ['its camera and its clip box on the sample', 'sample', 'sample'],
    ['its camera on the sample and its clip box on another layer', 'sample', 'third'],
    ['its camera on another layer and its clip box on the sample', 'third', 'sample'],
  ] as const)('a saved view with %s keeps both places', async (_what, cam, box) => {
    const s = await page('third + sample + stream');
    const on = { sample: sampleOf(s), third: THIRD.id }, at = { sample: ON_BIG, third: ON_THIRD }, file = { sample: NAME, third: THIRD.name };
    s.view(on[cam], at[cam], 'North', [on[box], at[box]]);
    const doc = s.a.save(true);
    const want = spotWithBox(spot(file[cam], at[cam]), file[box], at[box]);
    expect(s.savedViews(doc)).toEqual({ North: want });
    const pages = ['third + stream', 'third + sample', 'third + sample + stream'] as const;
    expect(await readBack(doc, pages, (t) => t.views())).toEqual(everywhere(pages, { North: want }));
  });
});

/** other.las is removed while third.las stays, so its camera and its clip box stay in the scene. */
describe('the camera and the clip box on a layer that is removed beside another one', () => {
  const NOT_APPLIED = 'Its camera and clip box are those of “other.las”, so they were not applied.';
  const BOX_LEFT_OUT = 'withheld: The clip box left out of the session: it is on a scan that is not open and has no proven identity. Draw it again, then save the session again.';
  /** The scene after the camera went to a saved view of other.las, a clip box was drawn on it, `last` was done, and it was removed. */
  async function removed(scans: Page, crs?: LayerCrs, last?: (s: WorkScene) => void): Promise<WorkScene> {
    const s = await page(scans, crs);
    s.view(OTHER.id, ON_OTHER, 'North');
    s.goTo('North');
    s.clip(OTHER.id, ON_OTHER);
    s.a.bookmarks.clear();
    last?.(s);
    s.a.removeStatic(OTHER.id);
    s.said();
    return s;
  }
  /** The same with an other.las that has no proven identity: the box is drawn while it is active, and the camera goes to a point picked on it, beside big.las when `streamed`. */
  async function removedUnknown(crs: LayerCrs | undefined, streamed: boolean): Promise<WorkScene> {
    const s = await page('third + other', crs);
    const { recordFor } = s.a.identity;
    Object.assign(s.a.identity, { recordFor: (id: string) => (id === OTHER.id ? null : recordFor(id)) });
    s.a.deps.scans.setActive(OTHER.id);
    s.a.refreshFrames();
    s.clip(OTHER.id, ON_OTHER);
    if (streamed) await s.a.open(() => {}, BYTES, NAME);
    const [x, y, z] = s.originOf(OTHER.id), target: V3 = [ON_OTHER[0] - x, ON_OTHER[1] - y, ON_OTHER[2] - z];
    s.a.layerService.focusPick(s.a.clouds.get(OTHER.id), () => { s.a.viewer.applyCameraPose({ target, position: add(target, [20, 30, 40]) }); });
    s.a.removeStatic(OTHER.id);
    s.said();
    return s;
  }
  const seen = (s: WorkScene): unknown => [camera(s), s.clipBox()];
  const at = (file: string): string[] => [spot(file, ON_OTHER), spot(file, ON_OTHER)];

  it.each(['third + other + stream', 'other + third + stream'] as const)('beside a stream (%s) are read at their place by a page with that layer or with one drawn from the same origin', async (scans) => {
    const s = await removed(scans);
    const doc = s.a.save(true);
    expect(aboutThem(s)).toEqual([]);
    const record = doc.projectFrame!.layers.find((l) => l.sourceName === 'other.las')!;
    expect([doc.cameraLayerId, doc.clipLayerId]).toEqual([record.layerId, record.layerId]);
    expect(await readBack(doc, ['third + stream', 'third', 'other', 'other + third + stream', 'third + other + stream'], seen))
      .toEqual({ 'third + stream': at('third.las'), third: at('third.las'), other: at('other.las'), 'other + third + stream': at('other.las'), 'third + other + stream': at('other.las') });
  });

  /** Move the camera on by hand and drag the top of the box up, with nothing read in between. */
  const byHand = (s: WorkScene): void => {
    const { pose } = s.a.viewer, c = s.a.viewer.getClip()!;
    s.a.viewer.pose = { target: add(pose.target, [1, 2, 0]), position: add(pose.position, [3, -2, 1]) };
    s.a.viewer.setClip({ ...c, box: { min: add(c.box.min, [0, 0, -2]), max: c.box.max } });
  };
  it.each([['third + other + stream', undefined], ['third + other + stream', 'other'], ['third + other', 'other']] as const)('are those of that layer when the camera is moved and the box resized by hand just before it is removed (%s, %s)', async (scans, crs) => {
    const doc = (await removed(scans, crs, byHand)).a.save(true);
    expect(await readBack(doc, ['third + other', 'other'], seen, crs)).toEqual(everywhere(['third + other', 'other'], [spot('other.las', add(ON_OTHER, [1, 2, 0])), spot('other.las', add(ON_OTHER, [0, 0, -2]))]));
  });

  it('the box is held for that layer when it is resized by hand just before the last loaded layer beside a stream is removed', async () => {
    const s = await removed('other + stream', undefined, byHand);
    expect([s.clipBox(), s.heldClip()]).toEqual([null, spot('other.las', add(ON_OTHER, [0, 0, -2]))]);
    expect(s.a.save(true).camera).toBeUndefined();
  });

  it('beside a stream are not applied on a page with the stream alone, which says so and keeps the clip box', async () => {
    const doc = (await removed('third + other + stream')).a.save(true);
    expect(await readBack(doc, ['stream'], (s) => [s.clipBox(), s.heldClip(), s.said().join(' ').includes(NOT_APPLIED), s.a.live.applied?.camera]))
      .toEqual({ stream: [null, spot('other.las', ON_OTHER), true, undefined] });
  });

  it.each(['other', 'none'] as const)('beside a stream, on a layer drawn from its own origin (%s), wait for that layer', async (crs) => {
    const doc = (await removed('third + other + stream', crs)).a.save(true);
    expect(await readBack(doc, ['third + stream', 'stream'], (s) => [s.clipBox(), s.heldClip(), s.said().join(' ').includes(NOT_APPLIED), s.a.live.applied?.camera], crs))
      .toEqual(everywhere(['third + stream', 'stream'], [null, spot('other.las', ON_OTHER), true, undefined]));
    expect(await readBack(doc, ['third + other + stream', 'other'], seen, crs)).toEqual(everywhere(['third + other + stream', 'other'], at('other.las')));
  });

  it.each([undefined, 'other'] as const)('beside a stream, on a layer with no proven identity (%s), are left out, and a sentence names the clip box', async (crs) => {
    const s = await removedUnknown(crs, true);
    const doc = s.a.save(true);
    expect([doc.camera, doc.cameraLayerId, doc.clip, doc.clipLayerId]).toEqual([undefined, undefined, undefined, undefined]);
    expect(aboutThem(s)).toEqual([BOX_LEFT_OUT]);
  });

  it.each(['third + other', 'other + third'] as const)('with no stream (%s) keep the numbers of the frame they share with the layer that stays', async (scans) => {
    const s = await removed(scans);
    const doc = s.a.save(true);
    expect([doc.cameraLayerId, doc.clipLayerId]).toEqual([undefined, undefined]);
    expect(await readBack(doc, ['third', 'other + third', 'third + other'], seen)).toEqual(everywhere(['third', 'other + third', 'third + other'], at('third.las')));
  });

  it.each(['flat', 'other', 'none'] as const)('with no stream, on a layer drawn from another origin (%s), are read at their place with that layer and wait for it otherwise', async (crs) => {
    const s = await removed('third + other', crs);
    const doc = s.a.save(true);
    expect(aboutThem(s)).toEqual([]);
    expect(await readBack(doc, ['third + other', 'other + third', 'other'], seen, crs)).toEqual(everywhere(['third + other', 'other + third', 'other'], at('other.las')));
    expect(await readBack(doc, ['third'], (t) => [t.clipBox(), t.heldClip(), t.said().join(' ').includes(NOT_APPLIED), t.a.live.applied?.camera], crs))
      .toEqual({ third: [null, spot('other.las', ON_OTHER), true, undefined] });
  });

  it('with no stream, on a layer with no proven identity, are left out when it was drawn from another origin, and a sentence names the clip box', async () => {
    const s = await removedUnknown('other', false);
    const doc = s.a.save(true);
    expect([doc.camera, doc.clip]).toEqual([undefined, undefined]);
    expect(aboutThem(s)).toEqual([BOX_LEFT_OUT]);
  });

  it('with no stream, on a layer with no proven identity, keep the numbers of the frame they share with the layer that stays', async () => {
    const s = await removedUnknown(undefined, false);
    const doc = s.a.save(true);
    expect(aboutThem(s)).toEqual([]);
    expect(await readBack(doc, ['third', 'other + third'], seen)).toEqual(everywhere(['third', 'other + third'], at('third.las')));
  });
});
