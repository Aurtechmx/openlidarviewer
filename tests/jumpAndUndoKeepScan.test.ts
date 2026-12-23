/**
 * jumpAndUndoKeepScan.test.ts: going to a note or a result puts the camera on
 * the scan of that item, and an undo brings work back at its survey position on
 * its own scan, whichever scan is active, opened or drawn elsewhere meanwhile.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/app/openLocalHeavyLas', async (importActual) => {
  const { withFakeStorage } = await import('./support/sessionScenes');
  return withFakeStorage(await importActual<typeof import('../src/app/openLocalHeavyLas')>());
});

import { handOverLayerWork, RETIRED_SCAN_OWNER } from '../src/app/measurementOwnership';
import { mountResultsShelf } from '../src/app/results/resultsShelfMount';
import type { AnnotationController } from '../src/render/annotate/AnnotationController';
import type { MeasureController, RemovedMeasurement } from '../src/render/measure/MeasureController';
import type { Measurement } from '../src/render/measure/types';
import { Viewer } from '../src/render/Viewer';
import { _resetUndoRouter, noteEdit, pickUndo, withSuppressed } from '../src/ui/undoRouter';
import { installLiveFakeDom } from './helpers/liveFakeDom';
import { installFakeDom } from './support/measurePanelDom';
import { add, app, sub, useSessionScenes, type App, type StaticLayer, type V3 } from './support/sessionScenes';

useSessionScenes();
beforeAll(() => { (globalThis as unknown as { window: Record<string, unknown> }).window.addEventListener = () => {}; });

const A: StaticLayer = { id: 'a', name: 'a.las', origin: [399000, 5199000, 10], crs: 'flat' };
const B: StaticLayer = { id: 'b', name: 'b.las', origin: [401200, 5198500, 30], crs: 'none' };
/** A place on a.las, and one on b.las. */
const ON_A: V3 = [399050, 5199060, 12];
const ON_B: V3 = [401300, 5198600, 32];

const base = (a: App, id: string): V3 => [...a.io.layerOrigin!(a.identity.stableIdFor(id)!)!];
const stable = (a: App, id: string): string => a.identity.stableIdFor(id)!;
const near = (got: readonly number[], want: readonly number[]): void => { got.forEach((c, k) => expect(c, `${got.join()} is ${want.join()}`).toBeCloseTo(want[k]!, 6)); };

interface Tools { readonly a: App; readonly annotate: AnnotationController; readonly measure: MeasureController }

/** The app over the real annotation and measurement controllers. */
async function real(statics: StaticLayer[]): Promise<Tools> {
  installFakeDom({ ns: true, textarea: true });
  (globalThis as unknown as { document: Record<string, unknown> }).document.body = { classList: { add: () => {}, remove: () => {} } };
  const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const annotate = new AnnotationController();
  annotate.setEditSuppressor(withSuppressed);
  annotate.setOnChange(() => noteEdit('annotation'));
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setContext({ worldUp: [0, 0, 1], origin: null });
  measure.setCrsKnown(true);
  measure.setUnitToMetres(1);
  const a = await app({ statics, annotate, measure });
  measure.setActive(true);
  measure.setKind('distance');
  return { a, annotate, measure };
}
/** A note at `at`, picked on the layer `id`. Returns its id. */
function note({ a, annotate }: Tools, id: string, at: V3): string {
  const l = sub(at, base(a, id));
  const cloud = a.clouds.get(id)!;
  const owner = a.clouds.size > 1 ? { layerId: stable(a, id), frame: 'project' as const } : undefined;
  return annotate.add({ title: 'N', type: 'note', localPosition: { x: l[0], y: l[1], z: l[2] }, worldPosition: { x: at[0], y: at[1], z: at[2] }, layerId: cloud.name }, owner).id;
}
/** A distance from `at`, picked on the layer `id`. Returns its id. */
function distance({ a, measure }: Tools, id: string, at: V3): string {
  const p = sub(at, base(a, id));
  measure.addPoint(p, a.clouds.get(id));
  measure.addPoint(add(p, [5, 0, 0]), a.clouds.get(id));
  return measure.getMeasurements().at(-1)!.id;
}
const noteAt = ({ a, annotate }: Tools, n: string, id: string): V3 => { const p = annotate.get(n)!.localPosition; return add([p.x, p.y, p.z], base(a, id)); };
const distanceAt = ({ a, measure }: Tools, m: string, id: string): V3 => add(measure.getMeasurements().find((x) => x.id === m)!.points[0]!, base(a, id));

describe('going to an item of a scan that is not active', () => {
  const cameraAt = (a: App, id: string): V3 => add(a.viewer.pose.target, base(a, id));
  /** The camera is on `at` of the layer `id` after b.las is drawn elsewhere, and in the view saved before that. */
  const expectStays = (a: App, id: string, at: V3): void => {
    a.saveView();
    const was = base(a, 'b');
    a.pickCrs(32633);
    expect(base(a, 'b')).not.toEqual(was);
    near(cameraAt(a, id), at);
    near(add(a.views()[0]!.pose.target, base(a, id)), at);
  };
  const scene = async (): Promise<Tools> => { const t = await real([A, B]); t.a.deps.scans.setActive('b'); return t; };

  it('keeps the camera on the note, on the scan of the note', async () => {
    const t = await scene();
    t.a.goToNote(note(t, 'a', ON_A));
    expectStays(t.a, 'a', ON_A);
  });

  it('restores the camera saved in a note on the scan of the note', async () => {
    const t = await scene();
    const n = note(t, 'a', ON_A);
    const p = sub(ON_A, base(t.a, 'a'));
    t.annotate.get(n)!.cameraState = { target: p, position: add(p, [20, 20, 11]) } as never;
    t.a.goToNote(n);
    expectStays(t.a, 'a', ON_A);
  });

  it('moves the camera with a note on the scan that is drawn elsewhere', async () => {
    const t = await scene();
    const n = note(t, 'b', ON_B);
    t.a.deps.scans.setActive('a');
    t.a.goToNote(n);
    t.a.deps.scans.setActive('b');
    expectStays(t.a, 'b', ON_B);
  });

  /** Move the camera by hand: orbit about the target, or carry the target with it as a wheel zoom to the cursor does. */
  const orbit = (a: App): void => { a.viewer.pose = { ...a.viewer.pose, position: add(a.viewer.pose.position, [3, -2, 1]) }; };
  const zoom = (a: App): void => { a.viewer.pose = { target: add(a.viewer.pose.target, [1, 2, 0]), position: add(a.viewer.pose.position, [3, -2, 1]) }; };

  it('keeps the camera on the scan of the note while it is moved by hand', async () => {
    const t = await scene();
    t.a.goToNote(note(t, 'a', ON_A));
    orbit(t.a);
    t.a.layerService.followScene();
    zoom(t.a);
    expectStays(t.a, 'a', add(ON_A, [1, 2, 0]));
  });

  it('keeps the camera of a restored view on the scan of the view while it is moved by hand', async () => {
    const t = await real([A, B]);
    t.a.goToNote(note(t, 'a', ON_A));
    t.a.saveView();
    t.a.deps.scans.setActive('b');
    t.a.restoreView(0);
    orbit(t.a);
    expect(t.a.layerService.sceneScans().camera?.layerId).toBe(stable(t.a, 'a'));
    t.a.pickCrs(32633);
    near(cameraAt(t.a, 'a'), ON_A);
  });

  it('puts the camera on the layer made active when it is moved by hand after that', async () => {
    const t = await scene();
    t.a.goToNote(note(t, 'a', ON_A));
    t.a.deps.scans.setActive('a');
    t.a.deps.scans.setActive('b');
    expect(t.a.layerService.sceneScans().camera?.layerId).toBe(stable(t.a, 'a'));
    orbit(t.a);
    expect(t.a.layerService.sceneScans().camera?.layerId).toBe(stable(t.a, 'b'));
  });

  it('puts the camera on the active layer after the scans are framed', async () => {
    const t = await scene();
    t.a.goToNote(note(t, 'a', ON_A));
    zoom(t.a);
    t.a.viewer.frameAll();
    expect(t.a.layerService.sceneScans().camera?.layerId).toBe(stable(t.a, 'b'));
    orbit(t.a);
    expect(t.a.layerService.sceneScans().camera?.layerId).toBe(stable(t.a, 'b'));
  });

  it('keeps the camera on the scan of the note when the active layer is closed', async () => {
    const t = await real([A, B, { id: 'c', name: 'c.las', origin: [403000, 5197000, 5], crs: 'none' }]);
    t.a.deps.scans.setActive('b');
    t.a.goToNote(note(t, 'c', [403010, 5197020, 6]));
    t.a.removeStatic('b');
    expect(t.a.active()).toBe('a');
    orbit(t.a);
    expect(t.a.layerService.sceneScans().camera?.layerId).toBe(stable(t.a, 'c'));
  });

  it('puts the camera on the active layer when it is moved after the scan of the note closed', async () => {
    const t = await scene();
    t.a.goToNote(note(t, 'a', ON_A));
    t.a.removeStatic('a');
    orbit(t.a);
    expect(t.a.layerService.sceneScans().camera?.layerId).toBe(stable(t.a, 'b'));
  });

  it('leaves the camera on the active scan for a note that names none', async () => {
    const t = await scene();
    const n = note(t, 'b', ON_B);
    delete t.annotate.get(n)!.owner;
    t.a.goToNote(n);
    expect(t.a.layerService.sceneScans().camera?.layerId).toBe(stable(t.a, 'b'));
  });

  /** Press Focus on a row of the Results shelf. */
  const focus = (t: Tools, id: string, terrainOf?: string): void => {
    installLiveFakeDom();
    const shelf = mountResultsShelf(
      {
        viewer: t.a.viewer as never, identity: t.a.identity, scans: { activeExportTargetId: () => t.a.active(), onActiveChange: () => () => {} },
        terrainRunner: { getContourLayers: () => (terrainOf ? { layerFor: (s: string) => (s === terrainOf ? { name: 'Contours', visible: true, sourceScanIds: [s], bounds: [...sub(ON_A, base(t.a, 'a')), ...sub(ON_A, base(t.a, 'a'))] } : undefined) } : null), subscribeDerivedLayers: () => () => {} },
        placeCamera: t.a.layerService.placeCamera,
      } as never,
      () => null, null, () => {},
    );
    expect(shelf.focusResult(id)).toBe(true);
    shelf.dispose();
  };

  /** The three ways to focus a picked point, through the viewer's own handlers. */
  const FOCUS = ['double-click', 'F key', 'Focus here'] as const;
  /** Focus the point `at` that the pick finds on `scan`: a static layer, the streamed scan, or a cloud that is not open. */
  const focusPoint = (a: App, scan: unknown, at: V3, way: (typeof FOCUS)[number] = 'double-click'): void => {
    const [x, y, z] = at;
    const point = { x, y, z };
    const onStream = scan === a.viewer.streamingCloud;
    const v = Object.assign(Object.create(Viewer.prototype) as object, {
      _toolMode: 'none', _toolPaused: false, _canvas: { clientWidth: 100, clientHeight: 100 },
      _streaming: a.viewer.streamingCloud ? { cloud: a.viewer.streamingCloud } : null,
      _pickDetailed: () => (onStream ? null : { cloud: scan, index: 0, point }),
      _pickStreamingDetailed: () => (onStream ? { point } : null),
      _nav: { focusOn: () => { const { pose } = a.viewer; a.viewer.cameraPlaced++; a.viewer.pose = { target: at, position: add(at, sub(pose.position, pose.target)) }; } },
      onFocusPick: a.layerService.focusPick,
    }) as unknown as { _handleDoubleClick(e: unknown): void; _focusCenter(): void; focusOnScreen(x: number, y: number): boolean };
    if (way === 'double-click') v._handleDoubleClick({ offsetX: 50, offsetY: 50 });
    else if (way === 'F key') v._focusCenter();
    else expect(v.focusOnScreen(0, 0)).toBe(true);
    near(a.viewer.pose.target, at);
  };
  /** A place on a.las 3 m from ON_A. */
  const NEAR_A = add(ON_A, [3, 0, 0]);

  it.each(FOCUS)('keeps the camera on a point of the same scan focused after a note (%s)', async (way) => {
    const t = await scene();
    t.a.goToNote(note(t, 'a', ON_A));
    focusPoint(t.a, t.a.clouds.get('a'), sub(NEAR_A, base(t.a, 'a')), way);
    expectStays(t.a, 'a', NEAR_A);
  });

  it.each(FOCUS)('puts the camera on the scan of a focused point (%s)', async (way) => {
    const t = await scene();
    focusPoint(t.a, t.a.clouds.get('a'), sub(NEAR_A, base(t.a, 'a')), way);
    orbit(t.a);
    expect(t.a.layerService.sceneScans().camera?.layerId).toBe(stable(t.a, 'a'));
    expectStays(t.a, 'a', NEAR_A);
  });

  it('moves the camera with a focused point of the scan that is drawn elsewhere', async () => {
    const t = await scene();
    t.a.goToNote(note(t, 'a', ON_A));
    focusPoint(t.a, t.a.clouds.get('b'), sub(ON_B, base(t.a, 'b')));
    expectStays(t.a, 'b', ON_B);
  });

  it('puts the camera on the static or the streamed scan a focused point is on', async () => {
    const t = await real([A]);
    await t.a.open(() => {});
    const stream = t.a.viewer.streamingCloud!;
    const on = (): string | undefined => t.a.layerService.sceneScans().camera?.layerId;
    focusPoint(t.a, stream, [6, 6, 6]);
    const streamed = on();
    expect(streamed).toBeDefined();
    expect(streamed).not.toBe(stable(t.a, 'a'));
    focusPoint(t.a, t.a.clouds.get('a'), sub(ON_A, base(t.a, 'a')));
    expect(on()).toBe(stable(t.a, 'a'));
    focusPoint(t.a, stream, [5, 5, 5]);
    expect(on()).toBe(streamed);
  });

  it('puts the camera on the active layer for a focused point of no open scan', async () => {
    const t = await scene();
    t.a.goToNote(note(t, 'a', ON_A));
    focusPoint(t.a, {}, [1, 2, 3]);
    expect(t.a.layerService.sceneScans().camera?.layerId).toBe(stable(t.a, 'b'));
  });

  it('keeps the camera on a measurement gone to from the Results shelf', async () => {
    const t = await scene();
    const m = distance(t, 'a', ON_A);
    focus(t, `measurement:${m}`);
    expectStays(t.a, 'a', add(ON_A, [2.5, 0, 0]));
  });

  it('keeps the camera on contours gone to from the Results shelf', async () => {
    const t = await scene();
    focus(t, 'contours:a', 'a');
    expectStays(t.a, 'a', ON_A);
  });

  it('leaves the camera where a measurement on two scans stays', async () => {
    const t = await scene();
    const m = distance(t, 'a', ON_A);
    const x = t.measure.getMeasurements().find((y) => y.id === m) as Measurement;
    x.pickLayers = [stable(t.a, 'b'), stable(t.a, 'a')];
    focus(t, `measurement:${m}`);
    t.a.pickCrs(32633);
    near(cameraAt(t.a, 'a'), add(ON_A, [2.5, 0, 0]));
    near(distanceAt(t, m, 'a'), ON_A);
  });
});

it('every way to a note records the scan of the note', () => {
  const calls = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && readFileSync(`src/${f}`, 'utf8').includes('.jumpToAnnotation('))
    .map((f) => f.replaceAll('\\', '/'));
  expect(calls).toEqual(['app/LayerService.ts']);
});

it('the viewer hands every focused point to the layer service', () => {
  expect(readFileSync('src/main.ts', 'utf8')).toMatch(/viewer\.onFocusPick = \(scan, set\) => layerService\.focusPick\(scan, set\);/);
  const calls = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .flatMap((f) => (f.endsWith('.ts') ? readFileSync(`src/${f}`, 'utf8').match(/_nav\.focusOn\(/g) ?? [] : []));
  // One goes to a note, the other focuses a picked point.
  expect(calls).toHaveLength(2);
});

describe('work deleted before another scan is drawn elsewhere', () => {
  beforeEach(() => _resetUndoRouter());

  it('comes back on its own scan, with the work of the other scan where it is on the ground', async () => {
    const t = await real([A, B]);
    const [na, nb] = [note(t, 'a', ON_A), note(t, 'b', ON_B)];
    const [ma, mb] = [distance(t, 'a', ON_A), distance(t, 'b', ON_B)];
    t.a.deps.scans.setActive('b');
    t.annotate.remove(na);
    const removed = t.measure.removeMeasurement(ma)!;
    t.a.pickCrs(32633);
    expect(t.annotate.canUndo).toBe(true);
    t.annotate.undo();
    near(noteAt(t, na, 'a'), ON_A);
    near(noteAt(t, nb, 'b'), ON_B);
    expect(t.measure.restoreMeasurement(removed)).toBe(true);
    near(distanceAt(t, ma, 'a'), ON_A);
    near(distanceAt(t, mb, 'b'), ON_B);
    t.annotate.redo();
    expect(t.annotate.getAnnotations().map((n) => n.id)).toEqual([nb]);
    near(noteAt(t, nb, 'b'), ON_B);
  });

  it('brings a note deleted on the scan that moved back at its survey position, and no measurement of it', async () => {
    const t = await real([A, B]);
    const n = note(t, 'b', ON_B);
    const m = distance(t, 'b', ON_B);
    t.a.deps.scans.setActive('b');
    t.annotate.remove(n);
    const removed = t.measure.removeMeasurement(m)!;
    t.a.pickCrs(32633);
    t.annotate.undo();
    near(noteAt(t, n, 'b'), ON_B);
    expect(t.measure.restoreMeasurement(removed)).toBe(false);
    // Set back to where it was, the scan has still moved twice since the delete.
    t.a.pickCrs(null, 'detected');
    near(noteAt(t, n, 'b'), ON_B);
    expect(t.measure.restoreMeasurement(removed)).toBe(false);
  });

  it('keeps the draft cleared last for Undo when it is on the scan that stays, and drops it on the one that moved', async () => {
    for (const [id, at, back] of [['a', ON_A, true], ['b', ON_B, false]] as const) {
      const t = await real([A, B]);
      distance(t, 'b', ON_B);
      t.measure.addPoint(sub(at, base(t.a, id)), t.a.clouds.get(id));
      expect(t.measure.dropDraft()).toBe(true);
      t.a.deps.scans.setActive('b');
      t.a.pickCrs(32633);
      t.measure.undoLastPoint();
      expect(t.measure.drafting, id).toBe(back);
      if (!back) continue;
      t.measure.addPoint(add(sub(at, base(t.a, id)), [5, 0, 0]), t.a.clouds.get(id));
      near(distanceAt(t, t.measure.getMeasurements().at(-1)!.id, id), at);
    }
  });

  it('names the kept record when its scan is reloaded', async () => {
    const t = await real([A, B]);
    t.a.deps.scans.setActive('b');
    const n = note(t, 'b', ON_B);
    const m = distance(t, 'b', ON_B);
    t.annotate.remove(n);
    const removed = t.measure.removeMeasurement(m)!;
    const released = stable(t.a, 'b');
    expect(handOverLayerWork({ handOver: () => ({ kept: 'layer_kept', released }) }, t, 'x', 'b')).toBe(true);
    t.annotate.undo();
    expect(t.measure.restoreMeasurement(removed)).toBe(true);
    expect(t.annotate.get(n)!.owner?.layerId).toBe('layer_kept');
    expect(t.measure.getMeasurements()[0]).toMatchObject({ owner: { layerId: 'layer_kept' }, pickLayers: ['layer_kept'] });
  });

  it('leaves the next Undo on the edit made last', async () => {
    const t = await real([A, B]);
    note(t, 'b', ON_B);
    noteEdit('classification', 'b');
    t.a.deps.scans.setActive('b');
    t.a.pickCrs(32633);
    expect(t.annotate.canUndo).toBe(true);
    expect(pickUndo(true, true)).toBe('classification');
  });
});

describe('work deleted while its scan is the only one open', () => {
  it('comes back as the work of that scan after another opens', async () => {
    const t = await real([A]);
    const n = note(t, 'a', ON_A);
    const m = distance(t, 'a', ON_A);
    t.annotate.remove(n);
    const removed = t.measure.removeMeasurement(m)!;
    await t.a.openStatic(B);
    t.annotate.undo();
    expect(t.measure.restoreMeasurement(removed)).toBe(true);
    expect(t.annotate.get(n)!.owner?.layerId).toBe(stable(t.a, 'a'));
    expect(t.measure.getMeasurements()[0]).toMatchObject({ owner: { layerId: stable(t.a, 'a') }, pickLayers: [stable(t.a, 'a')] });
    t.a.removeStatic('a');
    const doc = t.a.save();
    expect(doc.annotations).toEqual([]);
    expect(doc.measurements).toEqual([]);
  });

  it('comes back by redo as the work of that scan', async () => {
    const t = await real([A]);
    const n = note(t, 'a', ON_A);
    t.annotate.undo();
    await t.a.openStatic(B);
    t.annotate.redo();
    expect(t.annotate.get(n)!.owner?.layerId).toBe(stable(t.a, 'a'));
  });

  it('comes back as the work of that scan after a large scan opens beside it', async () => {
    const t = await real([A]);
    const n = note(t, 'a', ON_A);
    const m = distance(t, 'a', ON_A);
    t.annotate.remove(n);
    const removed = t.measure.removeMeasurement(m)!;
    await t.a.open(() => {});
    t.annotate.undo();
    expect(t.measure.restoreMeasurement(removed)).toBe(true);
    expect(t.annotate.get(n)!.owner?.layerId).toBe(stable(t.a, 'a'));
    expect(t.measure.getMeasurements()[0]!.owner?.layerId).toBe(stable(t.a, 'a'));
  });

  it('keeps the draft cleared last as the work of that scan', async () => {
    const t = await real([A]);
    t.measure.addPoint(sub(ON_A, base(t.a, 'a')), t.a.clouds.get('a'));
    expect(t.measure.dropDraft()).toBe(true);
    await t.a.openStatic(B);
    t.measure.undoLastPoint();
    t.measure.addPoint(add(sub(ON_A, base(t.a, 'a')), [5, 0, 0]), t.a.clouds.get('a'));
    expect(t.measure.getMeasurements()[0]).toMatchObject({ owner: { layerId: stable(t.a, 'a') }, pickLayers: [stable(t.a, 'a')] });
  });
});

describe('work of a scan that another scan replaces', () => {
  const BIG_AT: V3 = [400050, 5200050, 57];
  /** A distance and a note picked on the stream, which is the only scan. */
  const onStream = (t: Tools): { m: string; at: V3 } => {
    const s = t.a.viewer.streamingCloud!;
    const p = sub(BIG_AT, s.renderOrigin);
    t.measure.addPoint(p, s);
    t.measure.addPoint(add(p, [5, 0, 0]), s);
    return { m: t.measure.getMeasurements().at(-1)!.id, at: p };
  };

  it('is not the work of a static scan when it was deleted on the streamed scan before', async () => {
    const t = await real([]);
    await t.a.open(() => {});
    const { m, at } = onStream(t);
    const removed = t.measure.removeMeasurement(m)!;
    await t.a.openStatic(A);
    expect(t.a.viewer.streamingCloud).toBeNull();
    expect(t.measure.restoreMeasurement(removed)).toBe(true);
    expect(t.measure.getMeasurements()[0]).toMatchObject({ points: [at, add(at, [5, 0, 0])], owner: { layerId: RETIRED_SCAN_OWNER } });
    expect(t.a.save().measurements).toEqual([]);
  });

  /** The Undo the panel offers when the list is cleared. */
  const offers = (t: Tools): RemovedMeasurement[][] => {
    const seen: RemovedMeasurement[][] = [];
    t.measure.onClearAll = (r) => { seen.push(r); };
    return seen;
  };

  it('is discarded with no Undo when Replace is answered for a static scan', async () => {
    const t = await real([]);
    await t.a.open(() => {});
    const seen = offers(t);
    const deleted = t.measure.removeMeasurement(onStream(t).m)!;
    onStream(t);
    (t.a.deps as { replaceGuard?: unknown }).replaceGuard = async () => 'replace';
    await t.a.openStatic(A);
    expect(t.measure.getMeasurements()).toEqual([]);
    expect(seen).toEqual([]);
    expect(t.measure.restoreMeasurement(deleted)).toBe(false);
  });

  it('is discarded with no Undo when the scan is closed', async () => {
    const t = await real([A]);
    const seen = offers(t);
    const deleted = t.measure.removeMeasurement(distance(t, 'a', ON_A))!;
    distance(t, 'a', ON_A);
    t.a.closeScan();
    expect(seen).toEqual([]);
    await t.a.openStatic(B);
    expect(t.measure.restoreMeasurement(deleted)).toBe(false);
    expect(t.measure.getMeasurements()).toEqual([]);
  });

  it('is cleared with an Undo by the Clear button alone', () => {
    const calls = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && /\b_?measure\.clear\(\)/.test(readFileSync(`src/${f}`, 'utf8')));
    expect(calls).toEqual([]);
    expect(readFileSync('src/render/Viewer.ts', 'utf8')).toMatch(/clearMeasurements\(\): void \{\s*this\._measure\.reset\(\);/);
  });
});
