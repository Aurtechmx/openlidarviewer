/**
 * reviewPackageViewOpens.test.ts: Open saved view goes to the view the import
 * made of the packaged one, wherever it is in the saved-view list, and says why
 * when that view is not in the list. A view with another projection or lens than
 * a listed one is a view of its own. Runs the app's own import and held-work code.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewPanelOptions } from '../src/ui/reviewPanel';
import type { SavedView, ViewStateBundle } from '../src/io/session';
import type { ColorMode } from '../src/render/colorModes';
import type { ClipBox } from '../src/render/clip/clipBox';
import type { StoredView } from '../src/app/appContext';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});
const panels = vi.hoisted(() => [] as Array<{ opts: ReviewPanelOptions; restores: string[] }>);
vi.mock('../src/ui/reviewPanel', () => ({
  createReviewPanel: (opts: ReviewPanelOptions) => {
    const rec = { opts, restores: [] as string[] };
    panels.push(rec);
    return { element: {}, setSource: () => {}, setRestore: (s: string) => rec.restores.push(s), dispose: () => {} };
  },
}));
vi.mock('../src/app/sidePanelRoom', () => ({ showSidePanel: () => {} }));

import { openReviewPackageFile, type ReviewShell } from '../src/app/reviewPackageWiring';
import { importSession as runImport } from '../src/app/sessionIo';
import { heldSessionWork, sameHeldView } from '../src/app/pendingSessionRestore';
import { withSavedViews } from '../src/io/sessionFrame';
import { heldWorkToJson } from '../src/app/heldWorkDoc';
import { assembleReviewPackage } from '../src/review/assemblePackage';
import { buildReviewPackage } from '../src/review/buildPackage';
import { app, settled, useSessionScenes, type App, type Doc, type StaticLayer, type V3 } from './support/sessionScenes';

useSessionScenes();
beforeEach(() => { panels.length = 0; });

const NORTH: StaticLayer = { id: 's1', name: 'north.las', origin: [400000, 5200000, 0], crs: 'other' };
const SOUTH: StaticLayer = { id: 's2', name: 'south.las', origin: [402500, 5203000, 30], crs: 'other' };
const eye = (x: number): { position: V3; target: V3 } => ({ position: [x, 0, 10], target: [x, 0, 0] });

/** A package with one finding for each of the views `names`, saved on the two scans in turn. */
async function packaged(names: readonly string[]): Promise<File> {
  const a = await app({ statics: [NORTH, SOUTH] });
  names.forEach((name, i) => {
    a.deps.scans.setActive(i % 2 === 0 ? 's2' : 's1');
    a.bookmarks.add({ pose: eye(i + 1), state: { colorMode: 'elevation' } });
    a.bookmarks.rename(i, name);
    a.work.annotate.getAnnotations().push({ id: `f${i}`, title: `F${i}`, type: 'issue', createdAt: 1, updatedAt: 1, localPosition: { x: 0, y: 0, z: 0 }, owner: { layerId: a.identity.stableIdFor('s1')!, frame: 'project' } } as never);
  });
  a.deps.scans.setActive('s1');
  return packageOf(a, a.save(), names);
}

/** The package of `doc`, a session of `a`, with one finding for each of its views `names`. */
async function packageOf(a: App, doc: Doc, names: readonly string[]): Promise<File> {
  const { input } = await assembleReviewPackage({
    title: 'Two scans', project: {}, createdAt: '2026-12-24T12:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    sessionJson: JSON.stringify(doc),
    findings: names.map((viewName, i) => ({ id: `f${i}`, choice: { kind: 'existing' as const, viewName, viewIndex: i } })),
    sources: [{ id: a.identity.stableIdFor('s1')!, name: NORTH.name, sha256: null, sha256Note: 'not computed', file: null }],
    includeScans: false, report: null, overview: null, attachmentBlob: () => undefined,
  });
  const { blob } = await buildReviewPackage(input);
  return new File([blob], 'two.olvreview');
}

/** Open the package beside the scans of `b` and restore its findings. */
async function restoredIn(b: App, file: File) {
  const toasts: string[] = [];
  const shell = {
    viewer: b.viewer, stableIdFor: b.identity.stableIdFor, applyView: b.restoreView, toast: (m: string) => toasts.push(m), setBusy: () => {},
    importSession: (f: File) => runImport(f, {}, b.io),
    savedViewFrom: (f: File, i: number) => b.bookmarks.importedFrom(f, i),
  } as unknown as ReviewShell;
  Object.assign(b.viewer.annotate, { select: () => {} });
  await openReviewPackageFile(file, shell);
  const p = panels.at(-1)!;
  p.opts.restoreFindings();
  await vi.waitFor(() => expect(p.restores.at(-1)).toBe('restored'));
  await settled();
  const open = (finding: string): number => {
    const m = p.opts.manifest;
    b.viewer.pose = { position: [-1, -1, -1], target: [-1, -1, -1] };
    p.opts.openSavedView(m.findings.find((f) => f.id === finding)!.viewId!, finding);
    return b.viewer.pose.position[0];
  };
  return { open, toasts, restore: p.opts.restoreFindings, panel: p };
}

describe('Open saved view of a restored package', () => {
  it('opens the view of the finding while an earlier view waits for its scan, and says why for that one', async () => {
    const file = await packaged(['A', 'B', 'C', 'D']);
    const b = await app({ statics: [NORTH] });
    const r = await restoredIn(b, file);
    expect(b.views().map((v) => v.name)).toEqual(['B', 'D']);
    expect(r.open('f1')).toBe(2);
    expect(r.open('f3')).toBe(4);
    expect(r.toasts).toEqual([]);
    expect(r.open('f0')).toBe(-1);
    expect(r.toasts).toEqual(['The saved view “A” was not opened. It waits for “south.las”, which is not open or matches more than one open scan.']);
  });

  it('opens the view of a scan open twice on its first copy', async () => {
    const file = await packaged(['A', 'B']);
    const b = await app({ statics: [NORTH, SOUTH, { ...SOUTH, id: 's3' }] });
    const r = await restoredIn(b, file);
    expect(r.open('f0')).toBeGreaterThanOrEqual(0);
    expect(r.toasts).toEqual([]);
    expect(b.views().find((v) => v.name === 'A')!.scan!.layerId).toBe(b.identity.stableIdFor('s2'));
  });

  it('does not say that a scan two open scans match is not open', async () => {
    const file = await packaged(['A', 'B']);
    const b = await app({ statics: [NORTH, SOUTH, { ...SOUTH, id: 's3' }] });
    for (const c of b.clouds.values()) c.sourceDigest = null;
    const r = await restoredIn(b, file);
    expect(r.open('f1')).toBe(2);
    expect(r.open('f0')).toBe(-1);
    expect(r.toasts).toEqual(['The saved view “A” was not opened. It waits for “south.las”, which is not open or matches more than one open scan.']);
  });

  it('opens the waiting view once its scan is open', async () => {
    const file = await packaged(['A', 'B']);
    const b = await app({ statics: [NORTH] });
    const r = await restoredIn(b, file);
    await b.openStatic(SOUTH);
    await settled();
    if (heldSessionWork()) await b.deps.restoreHeldWork!('s2');
    expect(b.views().map((v) => v.name)).toEqual(['B', 'A']);
    expect(r.open('f0')).toBe(1);
    expect(r.open('f1')).toBe(2);
  });

  it('follows a view that was renamed or moved in the list, and says when it was deleted', async () => {
    const file = await packaged(['A', 'A']);
    const b = await app({ statics: [NORTH, SOUTH] });
    const r = await restoredIn(b, file);
    b.bookmarks.rename(1, 'Renamed');
    expect(r.open('f1')).toBe(2);
    b.bookmarks.remove(0);
    expect(r.open('f1')).toBe(2);
    expect(r.open('f0')).toBe(-1);
    expect(r.toasts).toEqual(['The saved view “A” was not opened. It is not in the list of saved views.']);
  });

  it('opens nothing after the scans are closed', async () => {
    const file = await packaged(['A']);
    const b = await app({ statics: [NORTH, SOUTH] });
    const r = await restoredIn(b, file);
    expect(r.open('f0')).toBe(1);
    b.closeScan();
    b.bookmarks.add({ pose: eye(77) });
    expect(r.open('f0')).toBe(-1);
    expect(r.toasts).toHaveLength(1);
  });

  it('finds a view held for a large file after a session with the same view is imported', async () => {
    const a = await app({ statics: [NORTH, SOUTH] });
    a.deps.scans.setActive('s2');
    a.bookmarks.add({ pose: eye(1), state: { colorMode: 'elevation' } });
    const { name } = a.views()[0]!;
    a.work.annotate.getAnnotations().push({ id: 'f0', title: 'F', type: 'issue', createdAt: 1, updatedAt: 1, localPosition: { x: 0, y: 0, z: 0 }, owner: { layerId: a.identity.stableIdFor('s1')!, frame: 'project' } } as never);
    // The south scan is a large file streamed from disk, which is not open.
    const doc = JSON.parse(JSON.stringify(a.save()).replaceAll(a.identity.stableIdFor('s2')!, 'preview-1')) as Doc;
    const file = await packageOf(a, doc, [name]);
    const b = await app({ statics: [NORTH] });
    const r = await restoredIn(b, file);
    const said = `The saved view “${name}” was not opened. It waits for “south.las”, which is not open or matches more than one open scan.`;
    r.open('f0');
    expect(r.toasts).toEqual([said]);
    await runImport(new File([JSON.stringify(doc)], 'again.olvsession'), {}, b.io);
    await settled();
    expect(heldSessionWork()!.views).toHaveLength(1);
    r.open('f0');
    expect(r.toasts).toEqual([said, said]);
  });

  it('keeps the file out of the saved session and of the recovery copy', async () => {
    const file = await packaged(['A', 'B']);
    const b = await app({ statics: [NORTH] });
    await restoredIn(b, file);
    expect(JSON.stringify(b.save())).not.toContain('importedFrom');
    expect(heldWorkToJson(heldSessionWork()!)).not.toContain('importedFrom');
  });
});

describe('a view at the place of a listed one, under the same name', () => {
  const scan = { layerId: 'n', sourceFingerprint: 'n', sourceName: NORTH.name, sourceOrigin: NORTH.origin, sourceToProject: [0, 0, 0] as V3, upAxis: 'z' as const };
  const listed = { ...eye(1), mode: 'orbit' as const };
  const added = (camera: SavedView['camera']) => withSavedViews([{ name: 'A', pose: listed, scan }], [{ name: 'A', camera, scan }]);
  const held = (camera: SavedView['camera']) => ({ layerId: 'n', view: { name: 'A', camera } });

  it('is kept beside it when its projection, lens or navigation mode differs', () => {
    for (const other of [{ projection: 'orthographic' as const }, { fov: 30 }, { mode: 'walk' as const }]) {
      expect(added({ ...listed, ...other }).map((v) => v.name)).toEqual(['A', 'A (2)']);
      expect(sameHeldView(held(listed), held({ ...listed, ...other }))).toBe(false);
    }
  });

  it('is one view when they agree, also when one of them states the perspective projection', () => {
    for (const same of [listed, { ...listed, projection: 'perspective' as const }]) {
      expect(added(same)).toHaveLength(1);
      expect(sameHeldView(held(listed), held(same))).toBe(true);
    }
  });

  it('is kept beside an old parallel view when it states the perspective projection with the lens of about 2 degrees', () => {
    const [old, stated] = [{ ...listed, fov: 2 }, { ...listed, fov: 2, projection: 'perspective' as const }];
    expect(withSavedViews([{ name: 'A', pose: old, scan }], [{ name: 'A', camera: stated, scan }]).map((v) => v.name)).toEqual(['A', 'A (2)']);
    expect(sameHeldView(held(old), held(stated))).toBe(false);
    expect(sameHeldView(held(old), held(old))).toBe(true);
  });

  it('is found by its own place in the file when it is kept, and by that of the listed one when it is not', () => {
    const file = new File([], 'a.olvsession');
    const from = (index: number) => ({ importedFrom: [{ file, index }] });
    const list: StoredView[] = [{ name: 'A', pose: listed, scan }];
    const out: StoredView[] = withSavedViews(list, [
      { name: 'A', camera: { ...listed, projection: 'orthographic' }, scan, ...from(0) },
      { name: 'A', camera: listed, scan, ...from(1) },
    ]);
    expect(out.map((v) => [(v.pose as SavedView['camera']).projection, v.importedFrom?.[0]!.index])).toEqual([[undefined, 1], ['orthographic', 0]]);
  });
});

describe('a packaged view and a listed copy that each state a part of it', () => {
  const BOX: ClipBox = { box: { min: [0, 0, 0], max: [9, 9, 3] }, mode: 'keep-inside', enabled: true };
  const colour = (a: App, mode: ColorMode): void => { for (const id of a.clouds.keys()) a.viewer.setColorMode(id, mode); };
  /** Save a view of the south scan that states its clip box or its layer colours, not both. */
  function savePart(a: App, part: 'clip' | 'colours'): StoredView {
    for (const c of a.clouds.values()) Object.assign(c, { colors: new Uint8Array(3), classification: new Uint8Array(1), intensity: new Uint16Array(1) });
    a.deps.scans.setActive('s2');
    colour(a, 'intensity');
    a.layerService.placeScene(() => { a.viewer.applyCameraPose(eye(1)); a.viewer.setClip(part === 'clip' ? BOX : null); }, ['s2']);
    a.saveView();
    const view = a.views().at(-1)!;
    if (part === 'clip') delete view.state!.display;
    // A box whose scan is not recorded is left out of the view, and is not stated as clear.
    else view.state!.display = { ...view.state!.display!, cleared: view.state!.display!.cleared.filter((c) => c !== 'clip') };
    return view;
  }

  it.each([['clip', 'colours'], ['colours', 'clip']] as const)('opens with both when the package has the %s and the list the %s', async (packagedPart, listedPart) => {
    const a = await app({ statics: [NORTH, SOUTH] });
    const { name } = savePart(a, packagedPart);
    a.work.annotate.getAnnotations().push({ id: 'f0', title: 'F', type: 'issue', createdAt: 1, updatedAt: 1, localPosition: { x: 0, y: 0, z: 0 }, owner: { layerId: a.identity.stableIdFor('s1')!, frame: 'project' } } as never);
    const file = await packageOf(a, a.save(), [name]);
    // The packaged view waits while two open scans match its scan, and joins the copy saved meanwhile.
    const b = await app({ statics: [NORTH, SOUTH, { ...SOUTH, id: 's3' }] });
    for (const c of b.clouds.values()) c.sourceDigest = null;
    const r = await restoredIn(b, file);
    expect(b.views()).toEqual([]);
    b.removeStatic('s3');
    expect(savePart(b, listedPart).name).toBe(name);
    await b.deps.restoreHeldWork!('s2');
    expect(b.views().map((v) => v.name)).toEqual([name]);
    b.viewer.setClip(null);
    colour(b, 'elevation');
    b.toasts.length = 0;
    expect(r.open('f0')).toBe(1);
    await settled();
    expect([...r.toasts, ...b.toasts]).toEqual([]);
    expect(b.viewer.getClip()).toEqual(BOX);
    expect([...b.clouds.keys()].map((id) => b.viewer.colorModeOf(id))).toEqual(['intensity', 'intensity']);
    expect(b.views()[0]!.state!.display!.layers).toHaveLength(2);
  });

  const scan = { layerId: 'n', sourceFingerprint: 'n', sourceName: NORTH.name, sourceOrigin: NORTH.origin, sourceToProject: [0, 0, 0] as V3, upAxis: 'z' as const };
  const pose = { ...eye(1), mode: 'orbit' as const, fov: 50 };
  const colours: ViewStateBundle = { colorMode: 'elevation', display: { revision: 1, cleared: ['classes'], layers: [{ source: scan, colorMode: 'elevation' }] } };
  const clipped: ViewStateBundle = { colorMode: 'elevation', clip: BOX };
  const file = new File([], 'a.olvsession');
  const from = (index: number) => ({ importedFrom: [{ file, index }] });
  const places = (v: StoredView | undefined) => v?.importedFrom?.map((o) => o.index);

  it('stands for the packaged view in the copy that holds everything, and leaves the other copy as it was', () => {
    const list: StoredView[] = [{ name: 'A', pose, state: clipped, scan }, { name: 'A (2)', pose, state: { ...colours, clip: BOX }, scan }];
    const before = structuredClone(list);
    const out: StoredView[] = withSavedViews(list, [{ name: 'A', camera: pose, ...colours, scan, ...from(0) }]);
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(list[0]);
    expect(out[1]!.state).toEqual(list[1]!.state);
    expect(out.map(places)).toEqual([undefined, [0]]);
    expect(list).toEqual(before);
  });

  it('is one view for two packaged copies, with the parts and the places of both', () => {
    const list: StoredView[] = [{ name: 'A', pose, state: { colorMode: 'elevation' }, scan, ...from(7) }];
    const before = { ...list[0]!, state: { ...list[0]!.state } };
    const out: StoredView[] = withSavedViews(list, [
      { name: 'A', camera: pose, ...clipped, scan, ...from(0) },
      { name: 'A', camera: pose, ...colours, scan, ...from(1) },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.state).toMatchObject({ clip: BOX, display: colours.display });
    expect(places(out[0])).toEqual([7, 0, 1]);
    expect(list).toEqual([before]);
  });

  it.each([['projection', { projection: 'orthographic' as const }], ['lens', { fov: 30 }]])('stays apart from a listed view with another %s, and adds nothing to it', (_what, other) => {
    const list: StoredView[] = [{ name: 'A', pose, state: colours, scan }];
    const out: StoredView[] = withSavedViews(list, [{ name: 'A', camera: { ...pose, ...other }, ...clipped, scan, ...from(0) }]);
    expect(out.map((v) => v.name)).toEqual(['A', 'A (2)']);
    expect(out[0]).toBe(list[0]);
    expect(out[1]!.state!.clip).toEqual(BOX);
    expect(out.map(places)).toEqual([undefined, [0]]);
  });
});
