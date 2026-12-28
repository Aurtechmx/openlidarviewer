/**
 * savedViewLayerColours.test.ts: a saved view brings back the colour mode of
 * each layer it was made with, matched on the layer's source, and clears a
 * filter or clip it was saved without. Runs the app's own save, import,
 * held-work and recovery code.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { heldWorkFromSession, heldWorkToJson } from '../src/app/heldWorkDoc';
import { restoreStoredHeldWork } from '../src/app/heldWorkRestore';
import { heldSessionColours, heldSessionWork, holdSessionColours } from '../src/app/pendingSessionRestore';
import { importSession as runImport } from '../src/app/sessionIo';
import type { SavedView } from '../src/io/session';
import type { HeldSessionWork, HeldView, SessionLayerRecord } from '../src/io/sessionFrame';
import type { StreamingSource } from '../src/render/streaming/StreamingSource';
import { app, NAME, reset, sessionFile, settled, useSessionScenes, type App, type Doc, type StaticLayer } from './support/sessionScenes';

useSessionScenes();

const ORTHO: StaticLayer = { id: 's1', name: 'ortho.las', origin: [400000, 5200000, 0] };
const CLASSED: StaticLayer = { id: 's2', name: 'classed.las', origin: [400000, 5200000, 0] };
const THIRD: StaticLayer = { id: 's3', name: 'third.las', origin: [400000, 5200000, 0] };
const BOX = { box: { min: [0, 0, 0] as [number, number, number], max: [9, 9, 3] as [number, number, number] }, mode: 'keep-inside' as const, enabled: true };

/** The layers with every channel, so each colour mode can be drawn. */
function giveChannels(a: App): App {
  for (const c of a.clouds.values()) Object.assign(c, { colors: new Uint8Array(3), classification: new Uint8Array(1), intensity: new Uint16Array(1) });
  return a;
}
const page = async (...statics: StaticLayer[]): Promise<App> => giveChannels(await app({ statics }));
const modes = (a: App): Record<string, string | undefined> => Object.fromEntries([...a.clouds].map(([id, c]) => [c.name, a.viewer.colorModeOf(id)]));

/** One view with the photo layer in RGB and the classified one by class. */
async function savedPage(): Promise<App> {
  const a = await page(ORTHO, CLASSED);
  a.viewer.setColorMode('s1', 'rgb');
  a.viewer.setColorMode('s2', 'classification');
  a.saveView();
  return a;
}
/** Save with the display on screen as the file's global state. */
function saved(a: App): Doc {
  a.live.state = a.capture();
  return a.save();
}
const imported = async (a: App, doc: Doc): Promise<App> => {
  expect(await runImport(sessionFile(doc), {}, a.io)).toBe(true);
  await settled();
  return a;
};

describe('the colour mode of each layer', () => {
  it('comes back on the layer it was on', async () => {
    const a = await savedPage();
    a.viewer.setColorMode('s1', 'elevation');
    a.viewer.setColorMode('s2', 'intensity');
    a.restoreView(0);
    expect(modes(a)).toEqual({ 'ortho.las': 'rgb', 'classed.las': 'classification' });
    expect(a.toasts).toEqual([]);
  });

  it('comes back from a session file with the layers opened in the other order', async () => {
    const doc = saved(await savedPage());
    const b = await imported(await page({ ...CLASSED, id: 's1' }, { ...ORTHO, id: 's2' }), doc);
    expect(modes(b)).toEqual({ 'classed.las': 'classification', 'ortho.las': 'rgb' });
    for (const id of ['s1', 's2']) b.viewer.setColorMode(id, 'elevation');
    b.restoreView(0);
    expect(modes(b)).toEqual({ 'classed.las': 'classification', 'ortho.las': 'rgb' });
  });

  it('comes back on a layer opened after the import', async () => {
    const doc = saved(await savedPage());
    const b = await imported(await page(ORTHO), doc);
    await b.openStatic(CLASSED);
    giveChannels(b).viewer.setColorMode('s1', 'elevation');
    b.toasts.length = 0;
    b.restoreView(0);
    await settled();
    expect(modes(b)).toEqual({ 'ortho.las': 'rgb', 'classed.las': 'classification' });
    expect(b.toasts).toEqual([]);
  });

  it('is left alone on a layer the view was not made with', async () => {
    const a = await savedPage();
    await a.openStatic(THIRD);
    giveChannels(a).viewer.setColorMode('s3', 'intensity');
    a.restoreView(0);
    expect(modes(a)['third.las']).toBe('intensity');
  });

  it('is named when its layer is not open, and the open layers keep theirs', async () => {
    const doc = saved(await savedPage());
    const b = await imported(await page(ORTHO, THIRD), doc);
    expect(b.toasts.at(-1)).toContain('The colour mode of “classed.las” is applied when that scan opens.');
    expect(b.toasts.at(-1)).not.toContain('The colour mode of “classed.las” was not restored');
    b.viewer.setColorMode('s1', 'elevation');
    b.viewer.setColorMode('s3', 'intensity');
    b.toasts.length = 0;
    b.restoreView(0);
    await settled();
    expect(modes(b)).toEqual({ 'ortho.las': 'rgb', 'third.las': 'intensity' });
    expect(b.toasts).toEqual(['The colour mode of “classed.las” was not restored: no single open scan matches it.']);
  });

  it('goes on the first of two open copies of one file', async () => {
    const page1 = await savedPage();
    const mode = page1.viewer.colorModeOf('s2');
    const doc = saved(page1);
    const b = await page(ORTHO, CLASSED, { ...CLASSED, id: 's3' });
    for (const id of ['s1', 's2', 's3']) b.viewer.setColorMode(id, 'elevation');
    await imported(b, doc);
    expect(mode).not.toBe('elevation');
    expect(['s1', 's2', 's3'].map((id) => b.viewer.colorModeOf(id))).toEqual(['rgb', mode, 'elevation']);
  });

  it('goes on the active copy of two open copies of one file, from a session file and from its view', async () => {
    const page1 = await savedPage();
    const mode = page1.viewer.colorModeOf('s2');
    const doc = saved(page1);
    reset();
    const b = await page(ORTHO, CLASSED);
    // The second copy is active once it is open.
    await b.openStatic({ ...CLASSED, id: 's3' });
    giveChannels(b);
    const ids = ['s1', 's2', 's3'];
    const elevation = (): void => { for (const id of ids) b.viewer.setColorMode(id, 'elevation'); };
    elevation();
    await imported(b, doc);
    expect(b.active()).toBe('s3');
    expect(ids.map((id) => b.viewer.colorModeOf(id))).toEqual(['rgb', 'elevation', mode]);
    // A view read from the file stays on the copy it was matched to, whichever is active.
    for (const active of ['s3', 's2', 's1']) {
      b.deps.scans.setActive(active);
      elevation();
      b.restoreView(0);
      await settled();
      expect(ids.map((id) => b.viewer.colorModeOf(id)), active).toEqual(['rgb', 'elevation', mode]);
    }
    expect(b.toasts.join(' ')).not.toContain('was not restored');
  });

  it.each([['active copy', 's3', ['elevation', 'classification']], ['copy opened first, with neither active,', 's1', ['classification', 'elevation']]] as const)(
    'goes on the %s of two opened after the import, when its view is opened', async (_which, active, expected) => {
      const doc = saved(await savedPage());
      reset();
      const b = await imported(await page(ORTHO), doc);
      await b.openStatic(CLASSED);
      await b.openStatic({ ...CLASSED, id: 's3' });
      b.deps.scans.setActive(active);
      for (const id of giveChannels(b).clouds.keys()) b.viewer.setColorMode(id, 'elevation');
      b.toasts.length = 0;
      b.restoreView(0);
      await settled();
      expect(['s2', 's3'].map((id) => b.viewer.colorModeOf(id))).toEqual(expected);
      expect([b.viewer.colorModeOf('s1'), b.toasts]).toEqual(['rgb', []]);
    });

  it('is not guessed when two open scans match one layer and nothing shows they are one file', async () => {
    const doc = saved(await savedPage());
    const b = await page(ORTHO, CLASSED, { ...CLASSED, id: 's3' });
    for (const c of b.clouds.values()) c.sourceDigest = null;
    for (const id of ['s1', 's2', 's3']) b.viewer.setColorMode(id, 'intensity');
    await imported(b, doc);
    expect(['s1', 's2', 's3'].map((id) => b.viewer.colorModeOf(id))).toEqual(['rgb', 'intensity', 'intensity']);
    expect(b.toasts.at(-1)).toContain('The colour mode of “classed.las” was not restored');
    expect(b.toasts.at(-1)).not.toContain('is applied when');
  });

  it('is not promised for a file that was open twice', async () => {
    const a = await page(ORTHO, CLASSED, { ...CLASSED, id: 's3' });
    a.viewer.setColorMode('s2', 'classification');
    a.viewer.setColorMode('s3', 'intensity');
    const doc = saved(a);
    reset();
    const b = await imported(await page(ORTHO), doc);
    expect(b.toasts.at(-1)).toContain('The colour mode of “classed.las” was not restored');
    expect(b.toasts.at(-1)).not.toContain('is applied when');
    await b.openStatic(CLASSED);
    const opened = modes(b)['classed.las'];
    await settled();
    expect(modes(b)['classed.las']).toBe(opened);
  });

  it('is the one mode of the view on every layer when the file records no layers', async () => {
    const doc = saved(await savedPage());
    delete doc.display;
    for (const v of doc.views) delete v.display;
    doc.colorMode = 'intensity';
    doc.views[0]!.colorMode = 'elevation';
    const b = await imported(await page(ORTHO, CLASSED), doc);
    expect(Object.values(modes(b))).toEqual(['intensity', 'intensity']);
    b.restoreView(0);
    expect(Object.values(modes(b))).toEqual(['elevation', 'elevation']);
  });

  it('follows the latest restore when an earlier one is still matching its layers', async () => {
    const doc = saved(await savedPage());
    const b = await imported(await page(ORTHO), doc);
    await b.openStatic(CLASSED);
    giveChannels(b).viewer.setColorMode('s2', 'elevation');
    b.saveView();
    b.restoreView(0);
    b.restoreView(1);
    await settled();
    expect(modes(b)['classed.las']).toBe('elevation');
  });

  it('is left as the user sets it while the layers are being matched', async () => {
    const doc = saved(await savedPage());
    const b = await imported(await page(ORTHO), doc);
    await b.openStatic(CLASSED);
    giveChannels(b).viewer.setColorMode('s2', 'elevation');
    b.toasts.length = 0;
    b.restoreView(0);
    b.viewer.setColorMode('s2', 'intensity');
    await settled();
    expect(modes(b)).toEqual({ 'ortho.las': 'rgb', 'classed.las': 'intensity' });
    expect(b.toasts).toEqual([]);
  });

  it('is not named as missing when the scene is closed while the layers are being matched', async () => {
    const doc = saved(await savedPage());
    const b = await imported(await page(ORTHO), doc);
    b.toasts.length = 0;
    b.restoreView(0);
    b.closeScan();
    await settled();
    expect(b.toasts).toEqual([]);
  });

  it('comes back on one changed file the user confirmed as the scan of the session', async () => {
    const a = await page(ORTHO);
    a.viewer.setColorMode('s1', 'intensity');
    a.saveView();
    const doc = saved(a);
    doc.scanSummary!.sourcePoints = 999;
    const old = JSON.parse(JSON.stringify(doc)) as Doc;
    const other = (s: { sourceFingerprint: string; contentFingerprint?: string }): void => { s.sourceFingerprint = `${s.sourceFingerprint}x`; delete s.contentFingerprint; };
    for (const d of [old.display!, old.views[0]!.display!]) for (const l of d.layers!) other(l.source as never);
    const b = await page(ORTHO);
    expect(await runImport(sessionFile(old), { skipScanConfirm: true }, b.io)).toBe(true);
    expect(b.viewer.colorModeOf('s1')).toBe('intensity');
    b.viewer.setColorMode('s1', 'elevation');
    b.restoreView(0);
    expect(b.viewer.colorModeOf('s1')).toBe('intensity');
  });
});

describe('a streamed scan beside a layer', () => {
  it('keeps its own colour mode, and the layer its own', async () => {
    const a = await app({ statics: [ORTHO] });
    giveChannels(a);
    await a.open(() => {});
    const stream = a.viewer.streamingCloud as unknown as { availableColorModes(): string[] };
    stream.availableColorModes = () => ['rgb', 'classification', 'elevation'];
    a.viewer.setColorMode('s1', 'intensity');
    a.viewer.setStreamingColorMode('classification');
    a.saveView();
    expect(a.views()[0]!.state!.display!.layers!.map((l) => [l.source.sourceName, l.colorMode])).toEqual([['ortho.las', 'intensity'], [NAME, 'classification']]);
    a.viewer.setColorMode('s1', 'rgb');
    a.viewer.setStreamingColorMode('elevation');
    a.restoreView(0);
    expect([a.viewer.colorModeOf('s1'), a.shown.stream]).toEqual(['intensity', 'classification']);
  });
});

describe('a view saved with no filter and no clip', () => {
  const setLater = (a: App): void => {
    a.shown.hidden = [0];
    a.shown.elevation = [1, 2];
    a.shown.intensity = [3, 4];
    a.viewer.setClip(BOX);
  };
  const onScreen = (a: App) => [a.shown.hidden, a.shown.elevation, a.shown.intensity, a.viewer.getClip()];

  it('clears a later filter and clip', async () => {
    const a = await savedPage();
    setLater(a);
    a.restoreView(0);
    expect(onScreen(a)).toEqual([[], null, null, null]);
  });

  it('clears them after a session file too, and class 0 hidden stays class 0', async () => {
    const a = await savedPage();
    a.shown.hidden = [0];
    a.saveView();
    a.shown.hidden = [];
    const doc = saved(a);
    expect(doc.views[0]!.classFilter).toBeUndefined();
    expect(doc.views[1]!.classFilter).toEqual([0]);
    const b = await page(ORTHO, CLASSED);
    setLater(b);
    await imported(b, doc);
    expect(onScreen(b)).toEqual([[], null, null, null]);
    setLater(b);
    b.restoreView(1);
    expect(onScreen(b)).toEqual([[0], null, null, null]);
    b.restoreView(0);
    expect(onScreen(b)[0]).toEqual([]);
  });

  it('turns a later clip off when its own was switched off', async () => {
    const a = await savedPage();
    a.viewer.setClip({ ...BOX, enabled: false });
    a.saveView();
    a.viewer.setClip(BOX);
    a.restoreView(1);
    expect(a.viewer.getClip()?.enabled ?? false).toBe(false);
  });

  it('leaves them when the file does not state what was clear', async () => {
    const doc = saved(await savedPage());
    delete doc.display;
    for (const v of doc.views) delete v.display;
    const b = await page(ORTHO, CLASSED);
    setLater(b);
    await imported(b, doc);
    b.restoreView(0);
    expect(onScreen(b)).toEqual([[0], [1, 2], [3, 4], BOX]);
  });

  it('leaves a later clip when the scan of its own clip is not recorded', async () => {
    const a = await savedPage();
    a.viewer.setClip(BOX);
    a.saveView();
    const doc = saved(a);
    doc.views[1]!.clipLayerId = 'layer_gone';
    const b = await imported(await page(ORTHO, CLASSED), JSON.parse(JSON.stringify(doc)) as Doc);
    const later = { ...BOX, mode: 'keep-outside' as const };
    b.viewer.setClip(later);
    b.restoreView(1);
    expect(b.viewer.getClip()).toEqual(later);
  });

  it('leaves the filters and the clip on screen while the scan of the session is not open', async () => {
    const a = await page(ORTHO, { ...THIRD, origin: [400900, 5200000, 0] });
    const doc = saved(a);
    expect(doc.display!.cleared).toContain('clip');
    const c = await page({ ...THIRD, origin: [400900, 5200000, 0] });
    setLater(c);
    await imported(c, doc);
    expect(onScreen(c)).toEqual([[0], [1, 2], [3, 4], BOX]);
  });
});

describe('the colour mode a session gives a layer that is not open', () => {
  /** A page with `ORTHO` open and the session of {@link savedPage} imported. Layers opened from here on have every channel. */
  async function waiting(): Promise<App> {
    const doc = saved(await savedPage());
    reset();
    const b = await page(ORTHO);
    const add = b.viewer.addCloud;
    b.viewer.addCloud = (c) => add(Object.assign(c, { colors: new Uint8Array(3), classification: new Uint8Array(1), intensity: new Uint16Array(1) }));
    return imported(b, doc);
  }

  it('goes on it once, when it opens', async () => {
    const b = await waiting();
    expect(modes(b)).toEqual({ 'ortho.las': 'rgb' });
    b.viewer.setColorMode('s1', 'elevation');
    await b.openStatic(CLASSED);
    await settled();
    expect(modes(b)).toEqual({ 'ortho.las': 'elevation', 'classed.las': 'classification' });
    b.removeStatic('s2');
    await b.openStatic({ ...CLASSED, id: 's4' });
    await settled();
    expect(modes(b)['classed.las']).not.toBe('classification');
  });

  it('waits past the opening of another scan', async () => {
    const b = await waiting();
    await b.openStatic(THIRD);
    await settled();
    expect(modes(b)['third.las']).not.toBe('classification');
    await b.openStatic(CLASSED);
    await settled();
    expect(modes(b)['classed.las']).toBe('classification');
  });

  it('goes on each of two scans that open one right after the other', async () => {
    const a = await page(ORTHO, CLASSED, THIRD);
    a.viewer.setColorMode('s2', 'classification');
    a.viewer.setColorMode('s3', 'intensity');
    const doc = saved(a);
    const b = await waiting();
    await imported(b, doc);
    await b.openStatic(CLASSED);
    await b.openStatic(THIRD);
    await settled();
    expect(modes(b)).toMatchObject({ 'classed.las': 'classification', 'third.las': 'intensity' });
  });

  it('is written back unchanged by a save, and goes on the scan from the new file', async () => {
    const first = saved(await savedPage());
    const b = await waiting();
    const again = saved(b);
    const held = (d: Doc) => d.display!.layers!.find((l) => l.source.sourceName === 'classed.las');
    expect(again.display!.layers!.map((l) => [l.source.sourceName, l.colorMode])).toEqual([['ortho.las', 'rgb'], ['classed.las', 'classification']]);
    expect({ ...held(again)!.source, layerId: '' }).toEqual({ ...held(first)!.source, layerId: '' });
    reset();
    const c = await imported(await page(CLASSED, ORTHO), again);
    expect(modes(c)).toEqual({ 'classed.las': 'classification', 'ortho.las': 'rgb' });
  });

  it('is not written once its scan is open, which states its own', async () => {
    const b = await waiting();
    await b.openStatic(CLASSED);
    await settled();
    b.viewer.setColorMode('s2', 'intensity');
    const layers = saved(b).display!.layers!;
    expect(layers.map((l) => [l.source.sourceName, l.colorMode])).toEqual([['ortho.las', 'rgb'], ['classed.las', 'intensity']]);
  });

  it('is not written for a scan that opened and is still being matched', async () => {
    const b = await waiting();
    await b.openStatic(CLASSED);
    expect(saved(b).display!.layers!.filter((l) => l.source.sourceName === 'classed.las')).toHaveLength(1);
  });

  it('is left out of the file with the reason when an open layer has no source to record', async () => {
    const b = await waiting();
    b.live.state = { ...b.capture(), display: { revision: 1, cleared: ['clip'] } };
    b.toasts.length = 0;
    expect(b.save().display).toEqual({ revision: 1, cleared: ['clip'] });
    expect(b.toasts).toEqual(['withheld: The colour mode of “classed.las” left out of the session: an open layer has no proven identity to record it beside.']);
  });

  it('is left out of the file when an open layer has no source to record and nothing is clear', async () => {
    const b = await waiting();
    b.viewer.setColorMode('s1', 'intensity');
    const { display: _display, ...rest } = b.capture();
    b.live.state = rest;
    b.toasts.length = 0;
    const again = b.save();
    expect(again.display).toBeUndefined();
    expect(b.toasts).toHaveLength(1);
    expect(b.toasts[0]).toContain('The colour mode of “classed.las” left out of the session');
    reset();
    expect(modes(await imported(await page(ORTHO), again))).toEqual({ 'ortho.las': 'intensity' });
  });

  it('adds nothing to a file when no colour mode waits', async () => {
    const b = await page(ORTHO);
    expect(saved(b).display!.layers!.map((l) => l.source.sourceName)).toEqual(['ortho.las']);
  });

  it('is left out when the user has changed that layer’s colours', async () => {
    const b = await waiting();
    await b.openStatic(CLASSED);
    b.viewer.setColorMode('s2', 'intensity');
    await settled();
    expect(modes(b)['classed.las']).toBe('intensity');
  });

  it.each<[string, (b: App) => void | Promise<unknown>]>([
    ['a saved view was restored', async (b) => { b.saveView(); b.restoreView(b.views().length - 1); await settled(); }],
    ['another session was imported', async (b) => {
      // The other session is saved on a page where no colour waits.
      const held = heldSessionColours();
      holdSessionColours([]);
      const other = saved(await page(ORTHO));
      holdSessionColours(held);
      await imported(b, other);
    }],
    ['the scene was closed', async (b) => { b.closeScan(); await b.openStatic(ORTHO); }],
  ])('is left out when %s meanwhile', async (_what, meanwhile) => {
    const b = await waiting();
    await meanwhile(b);
    await b.openStatic(CLASSED);
    await settled();
    expect(modes(b)['classed.las']).not.toBe('classification');
  });

  it.each([['intensity', 'as it opened', null], ['classification', 'as the user set it', 'classification']] as const)('is %s on a large file that streams, %s', async (expected, _what, userMode) => {
    const a = await page(ORTHO);
    await a.open(() => {});
    a.viewer.setStreamingColorMode('intensity');
    const doc = saved(a);
    expect(doc.display!.layers!.map((l) => l.colorMode)).toEqual(['elevation', 'intensity']);
    reset();
    const b = await imported(await page(ORTHO), doc);
    const attach = b.viewer.attachStreamingCloud;
    b.viewer.attachStreamingCloud = (s) => { b.shown.stream = userMode ?? (s as StreamingSource).defaultColorMode(); return attach(s); };
    await b.open(() => {});
    await settled();
    expect(b.viewer.streamingCloud).not.toBeNull();
    expect(b.shown.stream).toBe(expected);
  });
});

describe('copies of a view', () => {
  it('two styles at one place under one name are both kept', async () => {
    const a = await savedPage();
    a.viewer.setColorMode('s2', 'elevation');
    a.saveView();
    const views = a.views();
    views[1]!.name = views[0]!.name;
    const placed = (v: (typeof views)[number]) => ({ name: v.name, camera: v.pose, ...v.state, scan: v.scan });
    const { withSavedViews } = await import('../src/io/sessionFrame');
    expect(withSavedViews([views[0]!], [placed(views[1]!)])).toHaveLength(2);
    // The same view again is one view.
    expect(withSavedViews([views[0]!], [placed(views[0]!)])).toHaveLength(1);
    const { sameHeldView } = await import('../src/app/pendingSessionRestore');
    const held = (v: (typeof views)[number]) => ({ layerId: 'l', view: { name: v.name, camera: v.pose, ...v.state } as SavedView });
    expect(sameHeldView(held(views[0]!), held(views[1]!))).toBe(false);
    expect(sameHeldView(held(views[0]!), held(views[0]!))).toBe(true);
  });

  describe('of which one records the layer colours', () => {
    type Copy = Omit<SavedView, 'name' | 'camera'>;
    const at = { position: [0, 0, 5], target: [0, 0, 0] } as unknown as SavedView['camera'];
    const record = (layerId: string, fp = 'fp-a') => ({ layerId, sourceName: 'a.las', sourceFingerprint: fp, contentFingerprint: fp, sourceOrigin: [0, 0, 0], sourceToProject: [0, 0, 0], upAxis: 'z' }) as unknown as SessionLayerRecord;
    const scan = record('l');
    const box = (max: number) => ({ mode: 'keep-inside', enabled: true, box: { min: [0, 0, 0], max: [max, max, max] } }) as unknown as NonNullable<SavedView['clip']>;
    const layers = (...modes: string[]): Copy => ({ colorMode: 'elevation', display: { revision: 1, cleared: ['classes'], layers: modes.map((colorMode, i) => ({ source: record(`l${i}`, `fp-${i}`), colorMode })) } }) as Copy;
    const plain: Copy = { colorMode: 'elevation' };
    const listed = (state: Copy, name = 'V') => ({ name, pose: at, state, scan });
    const placed = (state: Copy, name = 'V') => ({ name, camera: at, ...state, scan });
    const onLayer = (view: Copy, layerId = 'l', more: SessionLayerRecord[] = [], name = 'V'): HeldSessionWork =>
      ({ upAxis: 'z', projectOrigin: [0, 0, 0], layers: [record(layerId), ...more], measurements: [], annotations: [], views: [{ layerId, view: { name, camera: at, ...view } }] });

    it('the list keeps the colours, whichever copy came first, and the name it had', async () => {
      const { withSavedViews } = await import('../src/io/sessionFrame');
      const full = layers('elevation', 'elevation');
      for (const [first, second] of [[plain, full], [full, plain]] as const) {
        const out = withSavedViews([listed(first, 'V (2)')], [placed(second)]);
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ name: 'V (2)', pose: at, scan });
        expect(out[0]!.state!.display).toEqual(full.display);
      }
    });

    it('the list joins a clip box one copy has to the colours the other has', async () => {
      const { withSavedViews } = await import('../src/io/sessionFrame');
      const other = record('box', 'fp-box');
      const out = withSavedViews([listed(layers('elevation'))], [{ ...placed({ ...plain, clip: box(4) }), clipScans: [other] }]);
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ state: { clip: box(4), display: { layers: [{ colorMode: 'elevation' }] } }, clipScans: [other] });
    });

    it('both are kept when the one colour mode is not that of every layer, or a view differs', async () => {
      const { withSavedViews } = await import('../src/io/sessionFrame');
      expect(withSavedViews([listed(plain)], [placed(layers('elevation', 'rgb'))]).map((v) => v.name)).toEqual(['V', 'V (2)']);
      expect(withSavedViews([listed({ ...plain, clip: box(3) })], [placed({ ...layers('elevation'), clip: box(4) })])).toHaveLength(2);
      expect(withSavedViews([listed(plain)], [placed(layers('elevation'), 'W')]).map((v) => v.name)).toEqual(['V', 'W']);
    });

    it('held work keeps the colours, and the records its clip box needs', async () => {
      const { joinPreviewWork } = await import('../src/app/pendingSessionRestore');
      const full = layers('elevation', 'elevation');
      for (const [first, second] of [[plain, full], [full, plain]] as const) {
        const views = joinPreviewWork(onLayer(first), onLayer(second, 'preview-1'))!.views!;
        expect(views).toHaveLength(1);
        expect(views[0]).toMatchObject({ layerId: 'l', view: { name: 'V' } });
        expect(views[0]!.view.display).toEqual(full.display);
      }
      const other = record('box', 'fp-box');
      const joined = joinPreviewWork(onLayer(full), onLayer({ ...plain, clip: box(4), clipLayerId: 'box' }, 'preview-1', [other]))!;
      expect(joined.views).toHaveLength(1);
      expect(joined.views![0]!.view).toMatchObject({ clip: box(4), clipLayerId: 'box', display: full.display });
      expect(joined.layers.map((l) => l.layerId)).toContain('box');
      expect(joinPreviewWork(onLayer(plain), onLayer(layers('elevation', 'rgb'), 'preview-1'))!.views).toHaveLength(2);
    });

    it('held work stands for the files both copies were read from', async () => {
      const { joinPreviewWork } = await import('../src/app/pendingSessionRestore');
      const file = new File([], 'a.olvsession');
      const from = (index: number): Copy => ({ importedFrom: [{ file, index }] });
      const full = layers('elevation');
      const join = (first: Copy, second: Copy) => joinPreviewWork(onLayer(first), onLayer(second, 'preview-1'))!.views!;
      const places = (first: Copy, second: Copy) => join(first, second).map((v) => v.view.importedFrom?.map((o) => o.index));
      expect(places({ ...full, ...from(0) }, { ...plain, ...from(1) })).toEqual([[0, 1]]);
      expect(places({ ...plain, ...from(0) }, { ...full, ...from(1) })).toEqual([[0, 1]]);
      expect(places(plain, { ...plain, ...from(1) })).toEqual([[1]]);
      expect(places({ ...plain, ...from(0) }, plain)).toEqual([[0]]);
      expect(join(plain, plain)[0]!.view).not.toHaveProperty('importedFrom');
      // Another style is another view, with the place of its own copy.
      expect(places({ ...plain, ...from(0) }, { ...layers('elevation', 'rgb'), ...from(1) })).toEqual([[0], [1]]);
    });

    it('a held view stays held when the copy placed on the preview lacks its colours', async () => {
      const { heldSessionWork: now, holdImportedSessionWork, holdSessionWork } = await import('../src/app/pendingSessionRestore');
      const full = layers('elevation');
      const placedPlain: HeldView = onLayer(plain, 'preview-1').views![0]!;
      const placedFull: HeldView = onLayer(full, 'preview-1').views![0]!;
      holdSessionWork(onLayer(full, 'preview-1'));
      holdImportedSessionWork(null, new Set(), [placedPlain]);
      expect(now()!.views![0]!.view.display).toEqual(full.display);
      holdImportedSessionWork(null, new Set(), [placedFull]);
      expect(now()).toBeNull();
      holdSessionWork(onLayer(plain, 'preview-1'));
      holdImportedSessionWork(null, new Set(), [placedFull]);
      expect(now()).toBeNull();
    });
  });

  it('a recovery copy of held work keeps the layers and what was clear', async () => {
    const a = await savedPage();
    const doc = saved(a);
    const b = await imported(await page(THIRD), await (async () => {
      // A session of three layers, imported with only the third open: its views wait.
      const c = await page(ORTHO, CLASSED, THIRD);
      c.viewer.setColorMode('s2', 'classification');
      c.saveView();
      return saved(c);
    })());
    expect(doc.views[0]!.display!.cleared).toEqual(['classes', 'elevation', 'intensity', 'clip']);
    const held = heldSessionWork()!;
    expect(held.views).toHaveLength(1);
    const json = heldWorkToJson(held);
    const read = heldWorkFromSession((await b.io.loadSession()).parseSession(json))!;
    expect(read.views![0]!.view.display).toEqual(held.views![0]!.view.display);
    b.closeScan();
    const d = await page(ORTHO, CLASSED);
    d.shown.hidden = [2];
    expect((await restoreStoredHeldWork(json, d.io)).placed).toBe(1);
    d.restoreView(0);
    await settled();
    expect(modes(d)['classed.las']).toBe('classification');
    expect(d.shown.hidden).toEqual([]);
  });
});
