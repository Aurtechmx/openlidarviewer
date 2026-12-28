/**
 * heldCornerScans.test.ts: a corner of a shape is held while something else
 * happens to its scans. Each point stays on the scan it was picked on: when Undo
 * opens the shape again, when a second scan opens, when a scan is drawn from
 * another origin, and when the corner is let go on another scan.
 *
 * The scans, the coordinate systems, the layer placement and the Measure tool
 * are the app's own. "Esc" is what the drag's own Escape listener calls.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { handOverLayer } from '../src/app/layerWorkMove';
import { ownerIdsOf } from '../src/app/measurementOwnership';
import type { CrsOverride } from '../src/geo/CrsOverrideStore';
import type { Measurement } from '../src/render/measure/types';
import type { Vec3 } from '../src/render/navMath';
import { installFakeDom } from './support/measurePanelDom';
import { gridScan, scanScene, UTM33, type ScanScene } from './support/scanScene';

beforeAll(() => {
  installFakeDom({ ns: true, textarea: true });
  (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
});

interface Inner {
  _draft: Measurement | null;
  _draw: { element: { getBoundingClientRect: unknown } };
  _handlePointerDown(e: unknown): void;
  _handleDragMove(e: unknown): void;
  _applyDrag(): void;
  _endDrag(e?: unknown): void;
}
const inner = (s: ScanScene): Inner => s.measure as unknown as Inner;
const draft = (s: ScanScene): Measurement | null => inner(s)._draft;
const saved = (s: ScanScene): Measurement => s.measure.getMeasurements()[0]!;

const at = (i: number, j: number): number => i * 21 + j;
/** a.las declares its system. b.las, 100 m east, 200 m north and 5 m higher, declares none. */
const A: Vec3 = [500_000, 4_500_000, 100];
const B: Vec3 = [500_100, 4_500_200, 105];
const fileOf = (name: string): object => ({ sourceDigest: `fp-${name}`, declaredPointCount: 441 });
const scanA = () => Object.assign(gridScan('a.las', A, { ...UTM33, verticalEpsg: 5773 }), fileOf('a'));
const scanB = () => Object.assign(gridScan('b.las', B), fileOf('b'));

/** A scene where a system is stored for the file of b.las, so it is placed in the frame of a.las once its checksum is known. */
function scene(): ScanScene {
  const s = scanScene(new Map([[`sha256:${'d'.repeat(64)}`, { epsg: 32633, kind: 'projected', updatedAt: 1 } as CrsOverride]]));
  const rect = (): object => ({ left: 0, top: 0, width: 200, height: 100 });
  Object.assign(s.measure, { _lastCanvas: { clientWidth: 200, clientHeight: 100, getBoundingClientRect: rect } });
  inner(s)._draw.element.getBoundingClientRect = rect;
  return s;
}
function pair(): { readonly s: ScanScene; readonly a: string; readonly b: string } {
  const s = scene();
  const a = s.open(scanA());
  const b = s.open(scanB());
  s.toasts.length = 0;
  return { s, a, b };
}
/** b.las takes its stored system, whichever scan is active, and is drawn 100 m east and 200 m north. */
function place(s: ScanScene, b: string): void {
  s.checksum(b, 'd');
  expect(s.viewer.layerProjectOffset(b)).toEqual([100, 200, 0]);
}
const where = (s: ScanScene, id: string, points: readonly number[]): Vec3[] => points.map((i) => s.drawn(id, i));
const names = (s: ScanScene, ids: readonly string[]): string[] => ids.map((id) => s.layer(id));

/** Move the pointer that holds a corner onto return `i` of the scan `on`. */
function moveTo(s: ScanScene, on: string, i: number): void {
  s.measure.setPicker(() => ({ point: s.drawn(on, i), layer: s.viewer.getCloud(on) }));
  inner(s)._handleDragMove({ clientX: 90, clientY: 50, pointerType: 'mouse' });
  inner(s)._applyDrag();
}
/** Press corner `vi` of `shape` and move it onto return `i` of the scan `on`. The button stays down. */
function hold(s: ScanScene, shape: Measurement, vi: number, on: string, i: number): void {
  inner(s)._handlePointerDown({ target: { dataset: { mid: shape.id, vi: String(vi) } }, clientX: 50, clientY: 50, pointerId: 1, preventDefault: () => {} });
  moveTo(s, on, i);
}
/** Let the button go where the pointer is. */
const release = (s: ScanScene): void => inner(s)._endDrag({ clientX: 91, clientY: 50, pointerType: 'mouse' });
const esc = (s: ScanScene): boolean => s.measure.cancelDrag();

const LEFT = '“b.las” is drawn at another place in the scene under its new coordinate system, and the work on it moved with it. 1 measurement names another scan too, so it did not move. Check it, or measure again.';

describe('Undo opens a saved shape again while one of its corners is held', () => {
  it('keeps a distance on its scan after Esc, when the active scan is placed', () => {
    const { s, a, b } = pair();
    s.tool('distance');
    s.click(a, [0, at(1, 4)]);
    hold(s, saved(s), 1, a, at(2, 18));
    s.measure.undoLastPoint();
    esc(s);
    // As without a held corner: the last point is taken back.
    expect(draft(s)).toMatchObject({ points: where(s, a, [0]), pickLayers: names(s, [a]) });
    place(s, b);
    expect(draft(s)?.points).toEqual(where(s, a, [0]));
    expect(s.toasts).toEqual([]);
    s.click(a, [at(1, 4)]);
    expect(saved(s)).toMatchObject({ points: where(s, a, [0, at(1, 4)]), pickLayers: names(s, [a]) });
  });

  it('puts the corner of an area back on its scan with Esc', () => {
    const { s, a, b } = pair();
    s.tool('area');
    s.click(a, [0, at(20, 0), at(20, 20)]);
    s.measure.finishCurrent();
    hold(s, saved(s), 1, b, at(5, 5));
    s.measure.undoLastPoint();
    moveTo(s, b, at(6, 6));
    expect(draft(s)).toMatchObject({ points: [s.drawn(a, 0), s.drawn(b, at(6, 6)), s.drawn(a, at(20, 20))], pickLayers: names(s, [a, b]) });
    esc(s);
    expect(draft(s)).toMatchObject({ points: where(s, a, [0, at(20, 0), at(20, 20)]), pickLayers: names(s, [a]) });
    place(s, b);
    expect(draft(s)?.points).toEqual(where(s, a, [0, at(20, 0), at(20, 20)]));
    expect(s.toasts).toEqual([]);
  });

  it('goes on with the held corner of an area on the one open scan', () => {
    const s = scene();
    const a = s.open(scanA());
    s.tool('area');
    s.click(a, [0, at(20, 0), at(20, 20)]);
    s.measure.finishCurrent();
    hold(s, saved(s), 1, a, at(9, 0));
    s.measure.undoLastPoint();
    moveTo(s, a, at(12, 0));
    release(s);
    expect(draft(s)?.points).toEqual(where(s, a, [0, at(12, 0), at(20, 20)]));
    expect(draft(s)?.pickLayers).toBeUndefined();
  });

  it('saves a distance of two points after Esc and one more click', () => {
    const s = scene();
    const a = s.open(scanA());
    s.tool('distance');
    s.click(a, [0, at(1, 4)]);
    hold(s, saved(s), 1, a, at(2, 18));
    s.measure.undoLastPoint();
    esc(s);
    s.click(a, [at(3, 3)]);
    expect(saved(s).points).toEqual(where(s, a, [0, at(3, 3)]));
  });
});

describe('a second scan opens while a corner is held', () => {
  it('keeps the shape being drawn on the first scan after Esc', () => {
    const s = scene();
    const a = s.open(scanA());
    s.tool('polyline');
    s.click(a, [0, at(1, 4)]);
    hold(s, draft(s)!, 1, a, at(2, 18));
    const b = s.open(scanB());
    expect(s.measure.dragging).toBe(true);
    esc(s);
    const first = s.layer(a), points = where(s, a, [0, at(1, 4)]);
    expect(ownerIdsOf(draft(s)!)).toEqual([first]);
    // The first scan is removed, the second is the only one open, and a third one opens beside it.
    s.remove(a);
    s.open(gridScan('c.las', [500_300, 4_500_300, 105], UTM33));
    expect(ownerIdsOf(draft(s)!)).toEqual([first]);
    expect(draft(s)!.points).toEqual(points);
    s.click(b, [at(5, 5)]);
    expect(ownerIdsOf(draft(s)!)).toContain(s.layer(b));
  });

  it('keeps a saved distance on the first scan when the move of its corner is undone', () => {
    const s = scene();
    const a = s.open(scanA());
    s.tool('distance');
    s.click(a, [0, at(1, 4)]);
    hold(s, saved(s), 1, a, at(2, 18));
    const b = s.open(scanB());
    release(s);
    expect(saved(s).points).toEqual(where(s, a, [0, at(2, 18)]));
    s.measure.undoLastPoint();
    expect(saved(s)).toMatchObject({ points: where(s, a, [0, at(1, 4)]), pickLayers: names(s, [a]), owner: { layerId: s.layer(a) } });
    s.toasts.length = 0;
    place(s, b);
    expect(saved(s).points).toEqual(where(s, a, [0, at(1, 4)]));
    expect(s.toasts).toEqual([]);
  });
});

describe('the layer a held corner came from is read again at another density', () => {
  it('names the kept record after Esc', () => {
    const { s, b } = pair();
    const kept = s.layer(b);
    const copy = s.open(Object.assign(gridScan('b.las', B, undefined, 2, 11), fileOf('b')));
    s.tool('area');
    s.click(copy, [0, 110]);
    hold(s, draft(s)!, 1, copy, 60);
    expect(handOverLayer({ viewer: s.viewer, identity: s.identity, views: s.savedViews, showToast: (m) => { s.toasts.push(m); } }, b, copy)).toBe(true);
    s.remove(b);
    esc(s);
    expect(draft(s)).toMatchObject({ points: where(s, copy, [0, 110]), pickLayers: [kept] });
    s.click(copy, [120]);
    s.measure.undoLastPoint();
    expect(draft(s)!.pickLayers).toEqual([kept]);
  });
});

describe('a scan is drawn from another origin while a corner is held', () => {
  it('puts the corner of the shape being drawn back first when it came from that scan', () => {
    const { s, a, b } = pair();
    s.tool('distance');
    s.click(b, [0]);
    hold(s, draft(s)!, 0, a, at(2, 18));
    place(s, b);
    expect(s.measure.dragging).toBe(false);
    esc(s);
    expect(draft(s)).toMatchObject({ points: where(s, b, [0]), pickLayers: names(s, [b]) });
    expect(s.toasts).toEqual([]);
    s.click(b, [at(20, 0)]);
    // 20 m east and 2 m up.
    expect(s.measure.getSummaries()[0]!.value.split(' · ')[0]).toBe('20.100 m');
  });

  it('puts it back when it is over that scan', () => {
    const { s, a, b } = pair();
    s.tool('area');
    s.click(a, [0, at(20, 0), at(20, 20)]);
    hold(s, draft(s)!, 1, b, at(5, 5));
    place(s, b);
    expect(s.measure.dragging).toBe(false);
    expect(draft(s)).toMatchObject({ points: where(s, a, [0, at(20, 0), at(20, 20)]), pickLayers: names(s, [a]) });
    expect(s.toasts).toEqual([]);
  });

  it('leaves it with the pointer when the shape is on a scan that stays', () => {
    const { s, a, b } = pair();
    s.tool('distance');
    s.click(b, [0, at(20, 0)]);
    s.tool('area');
    s.click(a, [0, at(20, 0), at(20, 20)]);
    hold(s, draft(s)!, 1, a, at(9, 0));
    place(s, b);
    expect(s.measure.dragging).toBe(true);
    moveTo(s, a, at(12, 0));
    release(s);
    expect(draft(s)?.points).toEqual(where(s, a, [0, at(12, 0), at(20, 20)]));
    expect(saved(s).points).toEqual(where(s, b, [0, at(20, 0)]));
    expect(s.toasts).toEqual([]);
  });

  it('moves a saved distance with its scan as if no corner were held', () => {
    const [held, free] = [true, false].map((with_) => {
      const { s, a, b } = pair();
      s.tool('distance');
      s.click(b, [at(5, 10), at(15, 10)]);
      if (with_) hold(s, saved(s), 1, a, at(2, 18));
      place(s, b);
      expect(s.measure.dragging).toBe(false);
      esc(s);
      release(s);
      expect(saved(s)).toMatchObject({ points: where(s, b, [at(5, 10), at(15, 10)]), pickLayers: names(s, [b]) });
      return { trust: saved(s).trust, value: s.measure.getSummaries()[0]!.value, said: s.toasts };
    });
    expect(held).toEqual(free);
    expect(held).toMatchObject({ trust: { grade: 'green' }, value: expect.stringMatching(/^10\.050 m/), said: [] });
  });

  it('puts the corner of a saved distance on the scan that stays back, and goes on where the pointer is', () => {
    const { s, a, b } = pair();
    s.tool('distance');
    s.click(a, [0, at(20, 0)]);
    hold(s, saved(s), 1, b, at(5, 5));
    place(s, b);
    expect(saved(s)).toMatchObject({ points: where(s, a, [0, at(20, 0)]), pickLayers: names(s, [a]) });
    expect(s.toasts).toEqual([]);
    release(s);
    expect(saved(s)).toMatchObject({ points: [s.drawn(a, 0), s.drawn(b, at(5, 5))], pickLayers: names(s, [a, b]) });
    s.measure.undoLastPoint();
    expect(saved(s)).toMatchObject({ points: where(s, a, [0, at(20, 0)]), pickLayers: names(s, [a]) });
  });

  it('puts the held corner of a saved distance back and moves the distance with the one open scan', () => {
    const { s, a, b } = pair();
    place(s, b);
    s.remove(a);
    s.tool('distance');
    s.click(b, [0, at(20, 0)]);
    hold(s, saved(s), 1, b, at(9, 9));
    const before = s.drawn(b, 0);
    s.setCrs(32631);
    expect(s.drawn(b, 0)).not.toEqual(before);
    expect(s.measure.dragging).toBe(false);
    expect(saved(s).points).toEqual(where(s, b, [0, at(20, 0)]));
    expect(saved(s)).not.toHaveProperty('pickLayers');
  });
});

describe('a corner of a saved distance is let go on the one scan that is open', () => {
  it('names that scan too, so the distance stays with a message when the other opens again and is placed', () => {
    const { s, a, b } = pair();
    s.tool('distance');
    s.click(b, [0, at(1, 4)]);
    const removed = s.layer(b);
    s.remove(b);
    hold(s, saved(s), 1, a, at(2, 18));
    release(s);
    expect(saved(s).pickLayers).toEqual([removed, s.layer(a)]);
    const again = s.open(scanB());
    expect(s.layer(again)).toBe(removed);
    s.toasts.length = 0;
    place(s, again);
    expect(saved(s).points[1]).toEqual(s.drawn(a, at(2, 18)));
    expect(s.toasts).toEqual([LEFT]);
  });

  it('names its own scan again when the move is undone or cancelled', () => {
    for (const how of ['undone', 'cancelled'] as const) {
      const { s, a, b } = pair();
      s.tool('distance');
      s.click(b, [0, at(1, 4)]);
      const removed = s.layer(b), points = where(s, b, [0, at(1, 4)]);
      s.remove(b);
      hold(s, saved(s), 1, a, at(2, 18));
      if (how === 'undone') { release(s); s.measure.undoLastPoint(); } else esc(s);
      expect(saved(s), how).toMatchObject({ points, pickLayers: [removed] });
    }
  });

  it('names both scans of a distance that has an owner and no pick record', () => {
    for (const both of [true, false]) {
      const { s, a, b } = pair();
      const owner = { layerId: s.layer(b), frame: 'project' as const };
      s.measure.loadMeasurements([{ id: 'line', kind: 'distance', name: 'Line', closed: false, points: where(s, b, [0, at(1, 4)]), owner }]);
      s.tool('distance');
      if (!both) s.remove(b);
      hold(s, saved(s), 1, a, at(2, 18));
      release(s);
      expect(saved(s).pickLayers, `b.las open: ${both}`).toEqual([owner.layerId, s.layer(a)]);
    }
  });

  it('names no scan in a scene with one scan', () => {
    const s = scene();
    const a = s.open(scanA());
    s.tool('distance');
    s.click(a, [0, at(1, 4)]);
    hold(s, saved(s), 1, a, at(2, 18));
    release(s);
    expect(saved(s).points).toEqual(where(s, a, [0, at(2, 18)]));
    expect(saved(s)).not.toHaveProperty('pickLayers');
    expect(saved(s)).not.toHaveProperty('owner');
  });
});
