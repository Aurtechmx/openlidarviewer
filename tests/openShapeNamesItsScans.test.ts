/**
 * openShapeNamesItsScans.test.ts: a shape being drawn names the scans of the
 * points it has, so a point that is taken back or dragged away takes its scan
 * with it, and Undo opens a saved shape again with its points where their scans
 * are drawn.
 *
 * The scans, the coordinate systems, the layer placement and the Measure tool
 * are the app's own.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { handOverLayer } from '../src/app/layerWorkMove';
import { PointCloud } from '../src/model/PointCloud';
import { MeasureController } from '../src/render/measure/MeasureController';
import type { Measurement } from '../src/render/measure/types';
import type { Vec3 } from '../src/render/navMath';
import { installFakeDom, type FakeEl } from './support/measurePanelDom';
import { gridScan, scanScene, UTM33, type ScanScene } from './support/scanScene';
import { app, useSessionScenes, type StaticLayer } from './support/sessionScenes';

beforeAll(() => {
  installFakeDom({ ns: true, textarea: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

interface Inner {
  _draft: Measurement | null;
  _handlePointerDown(e: unknown): void;
  _handleDragMove(e: unknown): void;
  _applyDrag(): void;
  _endDrag(): void;
  _placeOnVertex(id: string, vi: number, x: number, y: number): void;
  _addPoint(p: Vec3, layer: unknown, clicked: boolean, snap: unknown): void;
}
const inner = (s: ScanScene): Inner => s.measure as unknown as Inner;
const draft = (s: ScanScene): Measurement | null => inner(s)._draft;
const hint = (s: ScanScene): string => (s.measure as unknown as { _hintEl: FakeEl })._hintEl.textContent;

const at = (i: number, j: number): number => i * 21 + j;
/** a.las declares its system. b.las, 100 m east and north and 5 m higher, declares none. */
const A: Vec3 = [500_000, 4_500_000, 100];
const B: Vec3 = [500_100, 4_500_100, 105];
const fileOf = (name: string): object => ({ sourceDigest: `fp-${name}`, declaredPointCount: 441 });
const scanA = () => Object.assign(gridScan('a.las', A, { ...UTM33, verticalEpsg: 5773 }), fileOf('a'));
const scanB = () => Object.assign(gridScan('b.las', B), fileOf('b'));

interface Pair { readonly s: ScanScene; readonly a: string; readonly b: string }
function pair(): Pair {
  const s = scanScene();
  const a = s.open(scanA());
  const b = s.open(scanB());
  s.toasts.length = 0;
  return { s, a, b };
}
/** b.las gets the system of a.las, so it is placed in the frame of a.las, 100 m east and north. */
function place(s: ScanScene, b: string): void {
  s.activate(b);
  s.setCrs(32633);
  expect(s.viewer.layerProjectOffset(b)).toEqual([100, 100, 0]);
}
const where = (s: ScanScene, id: string, points: readonly number[]): Vec3[] => points.map((i) => s.drawn(id, i));
const names = (s: ScanScene, ids: readonly string[]): string[] => ids.map((id) => s.layer(id));

/** Press on vertex `vi` of the open shape and move it onto return `i` of the scan `id`. The press is not released. */
function dragTo(s: ScanScene, vi: number, id: string, i: number): void {
  const rect = (): object => ({ left: 0, top: 0, width: 200, height: 100 });
  Object.assign(s.measure, { _lastCanvas: { clientWidth: 200, clientHeight: 100, getBoundingClientRect: rect } });
  (s.measure as unknown as { _draw: { element: { getBoundingClientRect: unknown } } })._draw.element.getBoundingClientRect = rect;
  s.measure.setPicker(() => ({ point: s.drawn(id, i), layer: s.viewer.getCloud(id) }));
  inner(s)._handlePointerDown({ target: { dataset: { mid: draft(s)!.id, vi: String(vi) } }, clientX: 50, clientY: 50, pointerId: 1, preventDefault: () => {} });
  inner(s)._handleDragMove({ clientX: 90, clientY: 50, pointerType: 'mouse' });
  inner(s)._applyDrag();
}

const APART = 'The shape being drawn had points on scans that moved apart, so it was cleared. Draw it again.';
const LEFT = '“b.las” is drawn at another place in the scene under its new coordinate system, and the work on it moved with it. 1 measurement names another scan too, so it did not move. Check it, or measure again.';

describe('a shape whose point on another scan was taken back', () => {
  it.each(['a', 'b'] as const)('goes on with its two points on %s.las when b.las is placed', (on) => {
    const scene = pair();
    const { s, a, b } = scene;
    s.tool('area');
    s.click(scene[on], [0, at(20, 0)]);
    s.click(on === 'a' ? b : a, [at(20, 20)]);
    expect(draft(s)!.pickLayers).toEqual(names(s, on === 'a' ? [a, b] : [b, a]));
    s.measure.undoLastPoint();
    expect(draft(s)!.pickLayers).toEqual(names(s, [scene[on]]));
    place(s, b);
    expect(s.toasts).toEqual([]);
    expect(draft(s)?.points).toEqual(where(s, scene[on], [0, at(20, 0)]));
  });

  it('moves with b.las once it is saved, when all its points are there', () => {
    const { s, a, b } = pair();
    s.tool('polyline');
    s.click(b, [0, at(20, 0)]);
    s.click(a, [at(20, 20)]);
    s.measure.undoLastPoint();
    s.measure.finishCurrent();
    place(s, b);
    expect(s.toasts).toEqual([]);
    expect(s.measure.getMeasurements()).toMatchObject([{ points: where(s, b, [0, at(20, 0)]), pickLayers: names(s, [b]) }]);
  });

  it('still names a scan one of its points was picked on twice', () => {
    const { s, a, b } = pair();
    s.tool('area');
    s.click(b, [0]);
    s.click(a, [at(20, 0)]);
    s.click(b, [at(20, 20)]);
    s.measure.undoLastPoint();
    expect(draft(s)!.pickLayers).toEqual(names(s, [b, a]));
    place(s, b);
    expect(draft(s)).toBeNull();
    expect(s.toasts).toEqual([APART]);
  });
});

describe('a shape with two points in one place', () => {
  // The two scans are drawn from their own origins, so a return of one lies on the same return of the other.
  it('names the scan of the points it keeps when a line cannot be saved', () => {
    const { s, a, b } = pair();
    s.tool('polyline');
    s.click(a, [0]);
    s.click(b, [at(10, 0)]);
    dragTo(s, 0, a, at(10, 0));
    inner(s)._endDrag();
    s.measure.finishCurrent();
    expect(s.measure.getMeasurements()).toEqual([]);
    expect(draft(s)).toMatchObject({ points: where(s, a, [at(10, 0)]), pickLayers: names(s, [a]) });
  });

  it('names the scan of the points it keeps when an angle cannot be saved', () => {
    const { s, a, b } = pair();
    s.tool('angle');
    s.click(a, [0, at(10, 0)]);
    dragTo(s, 0, a, at(10, 0));
    inner(s)._endDrag();
    s.click(b, [at(10, 10)]);
    expect(s.measure.getMeasurements()).toEqual([]);
    expect(draft(s)).toMatchObject({ points: where(s, a, [at(10, 0), at(10, 0)]), pickLayers: names(s, [a]) });
  });
});

describe('a shape whose point on another scan was dragged off it', () => {
  it('goes on with its three points on a.las when b.las is placed', () => {
    const { s, a, b } = pair();
    s.tool('area');
    s.click(a, [0, at(20, 0)]);
    s.click(b, [at(20, 20)]);
    dragTo(s, 2, a, at(9, 9));
    inner(s)._endDrag();
    expect(draft(s)).toMatchObject({ points: where(s, a, [0, at(20, 0), at(9, 9)]), pickLayers: names(s, [a]) });
    place(s, b);
    expect(s.toasts).toEqual([]);
    expect(draft(s)?.points).toEqual(where(s, a, [0, at(20, 0), at(9, 9)]));
  });

  it('names its scans as before when the drag is cancelled', () => {
    const { s, a, b } = pair();
    s.tool('area');
    s.click(a, [0, at(20, 0)]);
    s.click(b, [at(20, 20)]);
    dragTo(s, 0, b, at(3, 3));
    expect(draft(s)!.pickLayers).toEqual(names(s, [b, a]));
    s.measure.cancelDrag();
    expect(draft(s)).toMatchObject({ points: [...where(s, a, [0, at(20, 0)]), s.drawn(b, at(20, 20))], pickLayers: names(s, [a, b]) });
    // The scan of each point is back too: with the last one taken back, no point is on b.las.
    s.measure.undoLastPoint();
    expect(draft(s)!.pickLayers).toEqual(names(s, [a]));
  });
});

describe('a click that a snap moves', () => {
  /** Snapping in `mode`, from 30 units above return `i` of the scan `id`. */
  function snapping(s: ScanScene, mode: 'point' | 'geometry', id: string, i: number): void {
    s.lookAt(s.drawn(id, i), 30);
    Object.assign(s.measure, { _lastCamera: (s.viewer as unknown as { _camera: unknown })._camera, _lastCanvas: { clientWidth: 1000, clientHeight: 1000 } });
    s.measure.setSnapMode(mode);
  }
  /** Click on return `i` of the scan `id`, a Withheld one when `withheld`. */
  function press(s: ScanScene, id: string, i: number, withheld = false): void {
    const pick = { point: s.drawn(id, i), layer: s.viewer.getCloud(id)!, ...(withheld ? { withheld: true } : {}) };
    s.measure.setPicker((_x, _y, how) => (how?.skipWithheld ? null : pick));
    s.measure.clickAt(500, 500);
  }

  it.each([['point', 1], ['point', 2], ['geometry', 1], ['geometry', 2]] as const)('to a return of another scan names that scan, with Snap: %s and %i points', (mode, count) => {
    // Two returns of b.las are Withheld. A return of a.las is drawn 6 cm beside each.
    const withheld = [at(2, 3), at(4, 6)].slice(0, count);
    const s = scanScene();
    const a = s.open(gridScan('a.las', [A[0] + 0.0625, A[1], A[2]], { ...UTM33, verticalEpsg: 5773 }));
    const { positions, origin } = gridScan('b.las', B);
    const b = s.open(new PointCloud({ positions, origin, sourceFormat: 'las', name: 'b.las', classificationFlags: Uint8Array.from({ length: 441 }, (_, i) => (withheld.includes(i) ? 4 : 0)) }));
    s.toasts.length = 0;
    s.tool('distance');
    snapping(s, mode, b, withheld[0]!);
    for (const i of withheld) press(s, b, i, true);
    const shape = (): Measurement => draft(s) ?? s.measure.getMeasurements()[0]!;
    expect(shape()).toMatchObject({ points: where(s, a, withheld), pickLayers: names(s, [a]) });
    place(s, b);
    expect(shape().points).toEqual(where(s, a, withheld));
    expect(s.toasts).toEqual([]);
  });

  it.each(['a', 'b'] as const)('nowhere names %s.las when it was clicked, though the other scan has a return there too', (on) => {
    const scene = pair();
    const { s, a, b } = scene;
    expect(s.drawn(a, at(5, 5))).toEqual(s.drawn(b, at(5, 5)));
    s.tool('distance');
    snapping(s, 'point', scene[on], at(5, 5));
    press(s, scene[on], at(5, 5));
    expect(draft(s)).toMatchObject({ points: where(s, scene[on], [at(5, 5)]), pickLayers: names(s, [scene[on]]) });
  });
});

describe('Undo of a saved measurement after a scan it is on moved', () => {
  it('goes on from the return of a point that stays, on a measurement across two scans', () => {
    const { s, a, b } = pair();
    s.tool('distance');
    s.click(b, [0]);
    s.click(a, [at(20, 20)]);
    place(s, b);
    expect(s.toasts.splice(0)).toEqual([LEFT]);
    s.measure.undoLastPoint();
    expect(hint(s)).toMatch(/^Distance 1 reopened\. /);
    expect(draft(s)).toMatchObject({ points: where(s, b, [0]), pickLayers: names(s, [b]) });
    s.click(b, [at(20, 0)]);
    // 20 m east and 2 m up.
    expect(s.measure.getSummaries().map((m) => m.value.split(' · ')[0])).toEqual(['20.100 m']);
    expect(s.measure.getMeasurements()[0]!.points).toEqual(where(s, b, [0, at(20, 0)]));
    expect(s.toasts).toEqual([]);
  });

  it('puts each point of a finished shape on its return', () => {
    const { s, a, b } = pair();
    s.tool('polyline');
    s.click(b, [0]);
    s.click(a, [at(20, 20)]);
    s.click(b, [at(20, 0)]);
    s.measure.finishCurrent();
    place(s, b);
    const saved = s.measure.getMeasurements()[0]!.points.map((p) => [...p]);
    expect(saved[0]).toEqual([0.25, 0.25, 0.25]);
    s.measure.undoLastPoint();
    expect(draft(s)).toMatchObject({ points: [s.drawn(b, 0), s.drawn(a, at(20, 20)), s.drawn(b, at(20, 0))], pickLayers: names(s, [b, a]), closed: false });
  });

  it('goes on from the return when b.las opened after it was saved, and then moved', () => {
    const s = scanScene();
    const b = s.open(scanB());
    s.tool('distance');
    s.click(b, [0, at(20, 0)]);
    expect(s.measure.getMeasurements()[0]).not.toHaveProperty('pickLayers');
    s.open(scanA());
    place(s, b);
    s.measure.undoLastPoint();
    expect(draft(s)).toMatchObject({ points: where(s, b, [0]), pickLayers: names(s, [b]) });
  });

  it('has nothing to take back when a point that stays is on scans that moved apart', () => {
    const { s, a, b } = pair();
    s.tool('distance');
    s.click(b, [0]);
    s.click(a, [at(20, 20)]);
    const [first] = s.measure.getMeasurements();
    // A corner of a shape across both scans: it is on neither one alone.
    s.tool('polyline');
    inner(s)._placeOnVertex(first!.id, 0, 5, 5);
    s.click(b, [at(5, 5)]);
    s.measure.finishCurrent();
    place(s, b);
    const saved = s.measure.getMeasurements().length;
    s.measure.undoLastPoint();
    expect(draft(s)).toBeNull();
    expect(s.measure.getMeasurements()).toHaveLength(saved);
    expect(hint(s)).toMatch(/^Nothing to undo/);
  });
});

describe('a shape that goes on on the one scan left', () => {
  /** Two points on b.las, which is removed, then one on a.las. */
  function crossed(): Pair & { readonly removed: string } {
    const { s, a, b } = pair();
    s.tool('area');
    s.click(b, [0, at(20, 0)]);
    const removed = s.layer(b);
    s.remove(b);
    s.click(a, [at(20, 20)]);
    return { s, a, b, removed };
  }

  it('names both scans, and is cleared when the removed one opens again and is placed', () => {
    const { s, a, removed } = crossed();
    expect(draft(s)!.pickLayers).toEqual([removed, s.layer(a)]);
    const b = s.open(scanB());
    expect(s.layer(b)).toBe(removed);
    s.toasts.length = 0;
    place(s, b);
    expect(draft(s)).toBeNull();
    expect(s.measure.getMeasurements()).toEqual([]);
    expect(s.toasts).toEqual([APART]);
  });

  it('names both scans once it is saved, so it stays with a message when the removed one is placed', () => {
    const { s, a, removed } = crossed();
    s.measure.finishCurrent();
    const [saved] = s.measure.getMeasurements();
    expect(saved!.pickLayers).toEqual([removed, s.layer(a)]);
    const points = saved!.points.map((p) => [...p]);
    const b = s.open(scanB());
    s.toasts.length = 0;
    place(s, b);
    expect(s.measure.getMeasurements()[0]!.points).toEqual(points);
    expect(s.toasts).toEqual([LEFT]);
  });

  it('names no scan once its points on the removed one are taken back or dragged away', () => {
    const { s, a } = crossed();
    dragTo(s, 0, a, at(3, 3));
    inner(s)._endDrag();
    dragTo(s, 1, a, at(17, 3));
    inner(s)._endDrag();
    expect(draft(s)!.points).toEqual(where(s, a, [at(3, 3), at(17, 3), at(20, 20)]));
    expect(draft(s)).not.toHaveProperty('pickLayers');
  });

  it.each(['a click on a corner', 'a snap'])('names the scan of a measurement that names none, by %s', (how) => {
    const { s, a, b } = pair();
    s.tool('area');
    s.click(b, [0, at(20, 0)]);
    const open = draft(s)!;
    const removed = s.layer(b);
    s.remove(b);
    // A measurement of a scene with one scan names no scan.
    const corner = s.drawn(a, at(20, 20));
    s.measure.getMeasurements().push({ id: 'line', kind: 'distance', name: 'Line', closed: false, points: [corner, s.drawn(a, 0)] });
    if (how === 'a snap') inner(s)._addPoint(corner, s.viewer.getCloud(a), true, { kind: 'endpoint', position: corner, distance: 0 });
    else inner(s)._placeOnVertex('line', 0, 5, 5);
    expect(open.points[2]).toEqual(corner);
    expect(open.pickLayers).toEqual([removed, s.layer(a)]);
  });
});

describe('a scene with one scan', () => {
  const shapes = (s: ScanScene): Record<string, unknown>[] => s.measure.getMeasurements().map((m) => ({ ...m, id: '' }));

  it('saves measurements that name no scan', () => {
    const s = scanScene();
    const a = s.open(scanA());
    s.tool('area');
    s.click(a, [0, at(20, 0), at(20, 20), at(5, 5)]);
    dragTo(s, 1, a, at(17, 0));
    inner(s)._endDrag();
    s.measure.undoLastPoint();
    s.measure.finishCurrent();
    const saved = { id: '', kind: 'area', name: 'Area 1', points: where(s, a, [0, at(17, 0), at(20, 20)]), closed: true, trust: expect.anything() };
    expect(shapes(s)).toStrictEqual([saved]);
    // Reopened and saved again it is the same record.
    s.measure.undoLastPoint();
    expect(draft(s)).not.toHaveProperty('pickLayers');
    s.measure.finishCurrent();
    expect(shapes(s)).toStrictEqual([saved]);
  });

  it('saves a measurement that names no scan again once the scan it is on is the only one open', () => {
    const s = scanScene();
    const a = s.open(scanA());
    const stream = s.stream([500_000, 4_500_000, 90], { ...UTM33, verticalEpsg: 5773 });
    s.tool('distance');
    s.measure.addPoint([1, 1, 1], stream);
    s.measure.addPoint([4, 5, 1], stream);
    expect(s.measure.getMeasurements()[0]!.pickLayers).toEqual(['stream']);
    s.remove(a);
    expect(s.measure.getMeasurements()[0]).not.toHaveProperty('pickLayers');
    s.measure.undoLastPoint();
    s.measure.addPoint([7, 9, 1], stream);
    expect(shapes(s)).toStrictEqual([{ id: '', kind: 'distance', name: 'Distance 1', points: [[1, 1, 1], [7, 9, 1]], closed: false, trust: undefined }]);
  });

  it('gives the shape being drawn and the one Undo opens to the first scan when a second one opens', () => {
    const s = scanScene();
    const a = s.open(scanA());
    s.tool('distance');
    s.click(a, [0, at(20, 0)]);
    const b = s.open(scanB());
    s.measure.undoLastPoint();
    expect(draft(s)).toMatchObject({ pickLayers: names(s, [a]), owner: { layerId: s.layer(a) } });
    s.click(b, [at(5, 5)]);
    expect(s.measure.getMeasurements()[0]!.pickLayers).toEqual(names(s, [a, b]));
  });

  it('gives a shape begun before its scan was replaced to the retired scan, and its later points to theirs', () => {
    const s = scanScene();
    const a = s.open(scanA());
    s.tool('area');
    s.click(a, [0, at(20, 0)]);
    s.measure.claimUnowned('retired-scan');
    expect(draft(s)).toMatchObject({ pickLayers: ['retired-scan'], owner: { layerId: 'retired-scan', frame: 'project' } });
    s.click(a, [at(20, 20)]);
    expect(draft(s)!.pickLayers).toEqual(['retired-scan', s.layer(a)]);
  });
});

describe('a shape begun on the copy of a layer that is read again at another density', () => {
  /** b.las, placed when `placed`, and its copy: 11 by 11 returns, drawn from the origin of its file. */
  function copied(placed: boolean): Pair & { readonly copy: string; readonly kept: string; readonly handOver: () => void } {
    const { s, a, b } = pair();
    if (placed) place(s, b);
    const kept = s.layer(b);
    const copy = s.open(Object.assign(gridScan('b.las', B, undefined, 2, 11), fileOf('b')));
    expect(s.viewer.layerProjectOffset(copy)).toBeNull();
    expect(s.layer(copy)).not.toBe(kept);
    s.toasts.length = 0;
    const handOver = (): void => {
      expect(handOverLayer({ viewer: s.viewer, identity: s.identity, views: s.savedViews, showToast: (m) => { s.toasts.push(m); } }, b, copy)).toBe(true);
      s.remove(b);
      expect(s.layer(copy)).toBe(kept);
    };
    return { s, a, b, copy, kept, handOver };
  }

  it.each([['another', true], ['the same', false]] as const)('goes on after the hand-over and names the kept record, with the copy drawn from %s origin', (_which, placed) => {
    const { s, copy, kept, handOver } = copied(placed);
    s.tool('area');
    s.click(copy, [0, 110]);
    handOver();
    expect(s.toasts).toEqual([]);
    expect(draft(s)).toMatchObject({ points: where(s, copy, [0, 110]), pickLayers: [kept] });
    s.click(copy, [120]);
    s.measure.undoLastPoint();
    expect(draft(s)!.pickLayers).toEqual([kept]);
    s.click(copy, [120]);
    s.measure.finishCurrent();
    expect(s.measure.getMeasurements()).toMatchObject([{ points: where(s, copy, [0, 110, 120]), pickLayers: [kept] }]);
    // Its scan is open: the figure is stated in the system of a.las when the copy gets it.
    place(s, copy);
    expect(s.toasts).toEqual([]);
    expect(s.measure.getMeasurements()[0]!.points).toEqual(where(s, copy, [0, 110, 120]));
    expect(s.measure.getSummaries()[0]!.value).toBe('201.00 m²');
  });

  it('goes on after the hand-over when it was cleared with Esc or saved, and Undo opens it again', () => {
    for (const how of ['Esc', 'save'] as const) {
      const { s, copy, kept, handOver } = copied(true);
      s.tool('area');
      s.click(copy, [0, 110, 120]);
      if (how === 'Esc') s.measure.dropDraft();
      else s.measure.finishCurrent();
      handOver();
      s.measure.undoLastPoint();
      expect(draft(s), how).toMatchObject({ points: where(s, copy, [0, 110, 120]), pickLayers: [kept] });
      s.measure.undoLastPoint();
      expect(draft(s)!.pickLayers, how).toEqual([kept]);
      place(s, copy);
      expect(draft(s)?.points, how).toEqual(where(s, copy, [0, 110]));
      expect(s.toasts, how).toEqual([]);
    }
  });

  it('moves with the layer when it was begun on the layer that is read again', () => {
    const { s, b, copy, kept, handOver } = copied(true);
    s.tool('area');
    s.click(b, [0, at(20, 0)]);
    handOver();
    expect(s.toasts).toEqual([]);
    expect(draft(s)).toMatchObject({ points: where(s, copy, [0, 110]), pickLayers: [kept] });
  });

  it('is cleared with a message when it has points on both and they are drawn apart', () => {
    const { s, b, copy, handOver } = copied(true);
    s.tool('area');
    s.click(b, [0]);
    s.click(copy, [110]);
    handOver();
    expect(draft(s)).toBeNull();
    expect(s.toasts).toEqual([APART]);
  });

  it('is cleared with the message on a measurement that stays, since a second message takes the place of the first', () => {
    const { s, a, b, copy, handOver } = copied(true);
    s.tool('distance');
    s.click(a, [0]);
    s.click(b, [0]);
    s.tool('area');
    s.click(b, [0]);
    s.click(copy, [110]);
    handOver();
    expect(draft(s)).toBeNull();
    expect(s.toasts).toEqual([`${APART} ${LEFT}`]);
  });
});

// Last in the file: its scenes set the page up again.
describe('two scans that openScan opened', () => {
  useSessionScenes();

  it('are known to the points of a shape: the one begun on the first is finished when that scan is removed, and the next is begun on the second', async () => {
    installFakeDom({ ns: true, textarea: true });
    (globalThis as unknown as { document: { body: object } }).document.body = { classList: { add: () => {}, remove: () => {} } };
    const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
    const statics: StaticLayer[] = [{ id: 's1', name: 'a.las', origin: [...A], crs: 'none' }, { id: 's2', name: 'b.las', origin: [...B], crs: 'none' }];
    const page = await app({ statics, measure });
    const [a, b] = statics.map((s) => page.identity.stableIdFor(s.id));
    measure.setActive(true);
    measure.setKind('polyline');
    for (const x of [10, 20]) measure.addPoint([x, 12, 1], page.clouds.get('s1'));
    page.removeStatic('s1');
    measure.addPoint([30, 12, 1], page.clouds.get('s2'));
    expect(measure.getMeasurements().map((m) => [m.points, m.pickLayers])).toEqual([[[[10, 12, 1], [20, 12, 1]], [a]]]);
    // With one scan open a shape names none, and its points keep the scan they are on.
    expect(measure.openShape).toMatchObject({ points: [[30, 12, 1]], pointScans: [{ ids: [b], named: false }] });
    expect(measure.openShape!.pickLayers).toBeUndefined();
  });
});
