/**
 * clipBoxWhileSessionWaits.test.ts: a clip box the user set, while a session
 * that was imported with no scan open waits for its scan. When another scan
 * opens, the work of that session leaves the scene and the box of the user
 * stays. What these tests would catch:
 *
 *  - A clip box held for a removed layer that is put back when its file opens,
 *    and is then cleared with the session that waits for another scan.
 *  - A clip box drawn on the preview of a large file that is cleared when the
 *    file is indexed or opens as a sample, or that is lost without a message
 *    when the open ends before that.
 *  - A clip box of a saved view of that session that stays, and cuts a scan it
 *    was not made on.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { rememberMemoryCopy } from '../src/app/memoryCopies';
import { cloudFileOf } from '../src/io/sourceFiles';
import { BYTES, NAME, OTHER, quota, reset, sessionFile, settled, useSessionScenes, type Doc, type StaticLayer, type V3 } from './support/sessionScenes';
import { spot, streamedOpens, workScene, type WorkScene } from './support/workScene';

useSessionScenes();
afterEach(() => { vi.unstubAllGlobals(); });

const THIRD: StaticLayer = { id: 's2', name: 'third.las', origin: [401200, 5198500, 30] };
/** other.las and third.las opened again: another viewer id, the same file. */
const AGAIN: StaticLayer = { ...OTHER, id: 's1b' }, THIRD_AGAIN: StaticLayer = { ...THIRD, id: 's2b' };
const ON_OTHER: V3 = [399010, 5199020, 13], ON_THIRD: V3 = [401230, 5198540, 33], ON_BIG: V3 = [400110, 5200120, 60];
const [OTHER_BOX, THIRD_BOX, BIG_BOX] = [spot('other.las', ON_OTHER), spot('third.las', ON_THIRD), spot(NAME, ON_BIG)];
const BOX_KEPT = (file: string): string => `The clip box on “${file}” is kept. It comes back when the file opens again, unless another box is set.`;
const LEFT = 'The imported session was not applied to this streamed scan, so its work was cleared. Import it again to check it against this scan.';
const WAITS = 'This session was captured over a different scan (the source content fingerprint differs), so it was not applied. It will be applied when “third.las” opens.';

/** The app as main.ts wires it, with what an open reads of the scene when it takes a session out. */
async function scene(statics: StaticLayer[] = []): Promise<WorkScene> {
  const s = await workScene(statics);
  Object.assign(s.a.deps, { captureViewState: s.a.capture, applyViewState: (...x: Parameters<NonNullable<typeof s.a.io.applyViewState>>) => { s.a.io.applyViewState!(...x); }, showClipPanel: () => { s.a.deps.revealAnalysePanel(''); } });
  return s;
}

const SESSIONS = ['with no clip box', 'with a clip box of its own'] as const;
type Session = (typeof SESSIONS)[number];
/** A session of third.las with a distance and a saved view, as another page saved it. */
async function sessionOf(session: Session, set: (s: WorkScene) => void = () => {}): Promise<Doc> {
  reset();
  const s = await scene([THIRD]);
  s.distance(THIRD.id, ON_THIRD);
  s.view(THIRD.id, ON_THIRD, 'North', [THIRD.id, ON_THIRD]);
  if (session === 'with a clip box of its own') s.clip(THIRD.id, ON_THIRD);
  set(s);
  const doc = s.a.save(true);
  reset();
  return doc;
}
const imported = async (s: WorkScene, doc: Doc): Promise<void> => {
  await s.a.deps.importSession(sessionFile(doc));
  await settled();
  s.said();
};
/** The clip box in the scene, in a session saved here, and the one that is held. */
const boxes = (s: WorkScene): (string | null)[] => [s.clipBox(), s.savedClip(), s.heldClip()];
/** big.las opens; `during` runs while its preview is up. It is indexed, or opens as a sample. */
const opened = async (s: WorkScene, as: 'indexed' | 'a sample', during: () => void = () => {}): Promise<void> => {
  await s.a.open(() => { during(); return as === 'a sample' ? quota() : undefined; }, BYTES, NAME);
  await settled();
};

describe.each(SESSIONS)('a clip box held for its file, while a session %s waits for another scan', (session) => {
  it('is put back when its file opens as a loaded layer', async () => {
    const doc = await sessionOf(session);
    const s = await scene([OTHER]);
    await opened(s, 'indexed');
    s.clip(OTHER.id, ON_OTHER);
    s.a.removeStatic(OTHER.id);
    expect(s.said()).toEqual([BOX_KEPT('other.las')]);
    s.a.closeScan(true);
    await imported(s, doc);
    expect([s.clipBox(), s.heldClip()]).toEqual([null, OTHER_BOX]);
    await s.a.openStatic(AGAIN);
    await settled();
    expect([...boxes(s), s.said()]).toEqual([OTHER_BOX, OTHER_BOX, null, [WAITS]]);
    // The session is applied when its own scan opens, and brings its own clip box.
    await s.a.openStatic(THIRD_AGAIN);
    await settled();
    expect(s.saved()).toEqual({ 'Distance 1': spot('third.las', ON_THIRD) });
    if (session === 'with a clip box of its own') expect(boxes(s)).toEqual([THIRD_BOX, THIRD_BOX, null]);
  });

  it.each(['indexed', 'a sample'] as const)('is put back when its large file opens again: %s', async (as) => {
    const doc = await sessionOf(session);
    const s = await scene([OTHER]);
    await s.a.open(() => { s.clip('stream', ON_BIG); s.a.cancel(); }, BYTES, NAME);
    expect(s.said()).toEqual([BOX_KEPT(NAME)]);
    s.a.closeScan(true);
    await imported(s, doc);
    await opened(s, as);
    expect(boxes(s)).toEqual([BIG_BOX, BIG_BOX, null]);
  });
});

describe.each([null, ...SESSIONS])('a clip box on the preview of a large file, session that waits: %s', (session) => {
  const start = async (): Promise<WorkScene> => {
    const doc = session && await sessionOf(session);
    const s = await scene();
    if (doc) await imported(s, doc);
    return s;
  };

  it.each(['indexed', 'a sample'] as const)('stays when the file opens: %s', async (as) => {
    const s = await start();
    await opened(s, as, () => { s.clip('stream', ON_BIG); });
    expect(boxes(s)).toEqual([BIG_BOX, BIG_BOX, null]);
    if (as === 'indexed') expect(s.said()).toEqual(session ? [LEFT] : []);
  });

  it('stays turned off when the user turned it off', async () => {
    const s = await start();
    await opened(s, 'indexed', () => { s.clip('stream', ON_BIG); s.clipOff(); });
    expect(boxes(s)).toEqual([`${BIG_BOX}, off`, `${BIG_BOX}, off`, null]);
  });

  for (const end of ['cancel', 'fail'] as const) {
    it.each(['indexed', 'a sample'] as const)(`is kept for its file when the open ends with ${end}, and is back when the file opens again: %s`, async (as) => {
      const s = await start();
      await s.a.open(() => { s.clip('stream', ON_BIG); if (end === 'cancel') s.a.cancel(); return end === 'fail' ? new Error('decode') : undefined; }, BYTES, NAME);
      expect([s.clipBox(), s.heldClip(), s.said()]).toEqual([null, BIG_BOX, [BOX_KEPT(NAME)]]);
      await opened(s, as);
      expect(boxes(s)).toEqual([BIG_BOX, BIG_BOX, null]);
    });
  }

  it('is kept for its file when the open ends, also when the session is imported after that', async () => {
    const doc = await sessionOf(session ?? 'with no clip box');
    const s = await scene();
    await s.a.open(() => { s.clip('stream', ON_BIG); s.a.cancel(); }, BYTES, NAME);
    expect([s.clipBox(), s.heldClip(), s.said()]).toEqual([null, BIG_BOX, [BOX_KEPT(NAME)]]);
    if (session) await imported(s, doc);
    await opened(s, 'indexed');
    expect(boxes(s)).toEqual([BIG_BOX, BIG_BOX, null]);
  });
});

describe('a clip box of a saved view of the session that waits', () => {
  /** The session is imported with no scan open, and its view is used: the box is in the frame of third.las. */
  const viewed = async (session: Session = 'with no clip box', set?: (s: WorkScene) => void): Promise<WorkScene> => {
    const doc = await sessionOf(session, set);
    const s = await scene();
    await imported(s, doc);
    s.goTo('North');
    expect(s.a.viewer.getClip()).not.toBeNull();
    return s;
  };

  it.each(['indexed', 'a sample', 'cancel'] as const)('leaves the scene with the session, or with the preview, and is not held: %s', async (as) => {
    const s = await viewed();
    await opened(s, as === 'cancel' ? 'indexed' : as, () => { if (as === 'cancel') s.a.cancel(); });
    expect([s.a.viewer.getClip(), s.heldClip()]).toEqual([null, null]);
    expect(s.said().join(' ')).not.toContain('clip box');
  });

  it.each(['indexed', 'a sample', 'cancel'] as const)('leaves the scene in the same way when the view is used on the preview: %s', async (as) => {
    const doc = await sessionOf('with no clip box');
    const s = await scene();
    await imported(s, doc);
    await opened(s, as === 'cancel' ? 'indexed' : as, () => { s.goTo('North'); expect(s.a.viewer.getClip()).not.toBeNull(); if (as === 'cancel') s.a.cancel(); });
    expect([s.a.viewer.getClip(), s.heldClip()]).toEqual([null, null]);
    expect(s.said().join(' ')).not.toContain('clip box');
  });

  it.each(['indexed', 'a sample', 'cancel'] as const)('stays with the file when the view is one saved on the preview: %s', async (as) => {
    const doc = await sessionOf('with no clip box'), at: V3 = [400110, 5200120, 60];
    const s = await scene();
    await imported(s, doc);
    await opened(s, as === 'cancel' ? 'indexed' : as, () => { s.view('stream', at, 'On the preview', ['stream', at]); s.goTo('On the preview'); if (as === 'cancel') s.a.cancel(); });
    expect([s.clipBox(), s.heldClip()]).toEqual(as === 'cancel' ? [null, 'big.las 400110 5200120 60'] : ['big.las 400110 5200120 60', null]);
  });

  it('leaves the scene when the view names a scan that is not open and is drawn from the origin of the preview', async () => {
    const near: StaticLayer = { id: 's5', name: 'near.las', origin: [400000, 5200000, 30] }, at: V3 = [400030, 5200040, 33];
    const p = await scene([near, OTHER]);
    p.view(near.id, at, 'North', [near.id, at]);
    p.distance(near.id, at);
    const doc = p.a.save(true);
    reset();
    const s = await scene();
    await imported(s, doc);
    await opened(s, 'a sample', () => { s.goTo('North'); expect(s.a.viewer.getClip()).not.toBeNull(); });
    expect([s.a.viewer.getClip(), s.heldClip()]).toEqual([null, null]);
  });

  it('leaves the scene when a COPC and when a loaded layer opens', async () => {
    const s = await viewed();
    await streamedOpens(s).copc();
    expect([s.a.viewer.getClip(), s.heldClip(), s.said()]).toEqual([null, null, [LEFT]]);
    const next = await viewed();
    await next.a.openStatic(AGAIN);
    await settled();
    expect([next.a.viewer.getClip(), next.heldClip(), next.said()]).toEqual([null, null, [WAITS]]);
  });

  it.each(['loaded', 'streamed'] as const)('leaves the scene also when a %s scan was open and closed before the import', async (first) => {
    const doc = await sessionOf('with no clip box');
    const s = await scene(first === 'loaded' ? [OTHER] : []);
    if (first === 'streamed') await opened(s, 'indexed');
    s.a.closeScan(true);
    await imported(s, doc);
    s.goTo('North');
    expect(s.a.viewer.getClip()).not.toBeNull();
    await opened(s, 'indexed');
    expect([s.a.viewer.getClip(), s.heldClip(), s.said()]).toEqual([null, null, [LEFT]]);
  });

  it('gives way to a box drawn on the preview, which stays', async () => {
    const s = await viewed();
    await opened(s, 'indexed', () => { s.clip('stream', ON_BIG); });
    expect(boxes(s)).toEqual([BIG_BOX, BIG_BOX, null]);
  });

  it('stays when the scan of the session opens', async () => {
    const s = await viewed();
    await s.a.openStatic(THIRD_AGAIN);
    await settled();
    expect(boxes(s)).toEqual([THIRD_BOX, THIRD_BOX, null]);
    // It is held like any other box when that scan is removed beside a stream.
    await opened(s, 'indexed');
    s.a.removeStatic(THIRD_AGAIN.id);
    expect([s.clipBox(), s.heldClip()]).toEqual([null, THIRD_BOX]);
  });
});

describe('a clip box on the preview of a large file stays when the session that waits leaves the scene for another reason', () => {
  it('the file is the one an unsaved copy in the session was made from', async () => {
    const doc = await sessionOf('with no clip box', (s) => { rememberMemoryCopy(cloudFileOf(s.a.clouds.get(THIRD.id)!)!, NAME, [], { min: [-8, -8, -8], max: [8, 8, 8] }); });
    const s = await scene();
    await imported(s, doc);
    await opened(s, 'indexed', () => { s.clip('stream', ON_BIG); });
    expect(s.said()[0]).toMatch(/^The imported session waits for its scan\./);
    expect(boxes(s)).toEqual([BIG_BOX, BIG_BOX, null]);
  });

  it('another session is imported meanwhile', async () => {
    const doc = await sessionOf('with no clip box');
    const other = (await workScene([OTHER])).a.save(true);
    reset();
    const s = await scene();
    await imported(s, doc);
    await s.a.open(async () => { s.clip('stream', ON_BIG); await imported(s, other); }, BYTES, NAME);
    expect(boxes(s)).toEqual([BIG_BOX, BIG_BOX, null]);
  });
});
