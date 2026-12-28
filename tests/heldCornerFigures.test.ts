/**
 * heldCornerFigures.test.ts: the figures of a volume and a profile when
 * something else happens while one of their corners is held.
 *
 * The outline and its cut and fill, or its chart, always belong together: they
 * are those of the corners it has, or those from before the drag. A shape that
 * is cleared on another scan leaves the corner with the pointer. A corner goes
 * back to where it was when its own scan is drawn from another origin, and when
 * its measurement is deleted. A profile that had no chart because its ends were
 * on two scans gets one when both are on one. A corner that is let go where no
 * point is, or put back with Esc, has changed nothing.
 *
 * The scans, the coordinate systems, the samplers and the Measure tool are the
 * app's own (`support/ownScanScene.ts`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { computeOrigin, recenter } from '../src/io/coordinateBridge';
import { PointCloud } from '../src/model/PointCloud';
import type { Measurement } from '../src/render/measure/types';
import type { Vec3 } from '../src/render/navMath';
import { AT, COLORADO_FEET, UTM33, gridScan, installOwnScanDom, ownScanScene, pileAt, PILE_LINE, PILE_RING, pileScan, type OwnScanScene } from './support/ownScanScene';

beforeAll(installOwnScanDom);

const B: Vec3 = [500_060, 4_500_040, 100];
const none = (): void => {};
const KINDS = ['volume', 'profile'] as const;
type Kind = (typeof KINDS)[number];

interface Hand {
  _drag: object | null;
  _handlePointerDown(e: unknown): void;
  _handleDragMove(e: unknown): void;
  _applyDrag(): void;
  _endDrag(e: unknown): void;
}
const hand = (s: OwnScanScene): Hand => s.measure as unknown as Hand;

/** Press corner `vi` of `m` and move it onto return `i` of scan `id`, or for a null `i` to where no point is. The button stays down. */
function hold(s: OwnScanScene, m: Measurement, vi: number, id: string, i: number | null): void {
  const rect = (): object => ({ left: 0, top: 0, width: 200, height: 100 });
  Object.assign(s.measure, { _lastCanvas: { clientWidth: 200, clientHeight: 100, getBoundingClientRect: rect } });
  Object.assign((s.measure as unknown as { _draw: { element: object } })._draw.element, { getBoundingClientRect: rect });
  hand(s)._handlePointerDown({ target: { dataset: { mid: m.id, vi: String(vi) } }, clientX: 50, clientY: 50, preventDefault: none });
  moveTo(s, id, i);
}
function moveTo(s: OwnScanScene, id: string, i: number | null): void {
  s.measure.setPicker(() => (i === null ? null : { point: s.drawn(id, i), layer: s.viewer.getCloud(id) }) as never);
  hand(s)._handleDragMove({ clientX: 90, clientY: 50, pointerType: 'mouse' });
  hand(s)._applyDrag();
}
const release = (s: OwnScanScene): void => hand(s)._endDrag({ clientX: 90, clientY: 50, pointerType: 'mouse' });

const outline = (kind: Kind): number[] => [...(kind === 'volume' ? PILE_RING : PILE_LINE)];
/** The return corner 2 is moved to. */
const ELSEWHERE = pileAt(12, 6);
const byId = (s: OwnScanScene, id: string): Measurement => s.measure.getMeasurements().find((m) => m.id === id)!;

/** What is stated for a measurement: its headline, its cut and fill, its base level, its chart and the reasons for none. */
function figures(s: OwnScanScene, id: string) {
  const { value, volumeBaseLevel, profileChart, profileChartWithheld } = s.measure.getSummaries().find((x) => x.id === id)!;
  const { volume, derivedWithheld } = byId(s, id);
  return { value, volumeBaseLevel, profileChart, profileChartWithheld, volume, derivedWithheld };
}
/** The figures of `picks` of scan `id`, drawn now and taken out again. */
function drawnNow(s: OwnScanScene, id: string, kind: Kind, picks: readonly number[]) {
  const m = s.draw(id, kind, picks);
  const out = figures(s, m.id);
  s.measure.removeMeasurement(m.id);
  return out;
}
/** The figures of the same scan and outline after the same drag, with nothing else happening. */
function undisturbed(kind: Kind) {
  const s = ownScanScene();
  const a = s.open(pileScan('a.las', [...AT.utm33], UTM33));
  s.open(gridScan('b.las', B, UTM33));
  s.activate(a);
  const m = s.draw(a, kind, outline(kind));
  s.drag(m, 1, s.drawn(a, ELSEWHERE), a);
  return figures(s, m.id);
}
const hasFigures = (kind: Kind, f: ReturnType<typeof figures>): void => {
  expect(kind === 'volume' ? f.volume : f.profileChart).toBeTruthy();
};

/** A file with map coordinates and no system, which is read with Y up until a system is set: ground that rises to the north-east. */
function plyScan(name: string, min: Vec3): PointCloud {
  const file: Vec3[] = [];
  for (let i = 0; i < 41; i++) for (let j = 0; j < 41; j++) file.push([min[0] + i * 0.5 + 0.25, min[1] + j * 0.5 + 0.25, min[2] + 0.25 + 3 * Math.sin(i / 7) + 0.1 * j]);
  const origin = computeOrigin([0, 1, 2].map((k) => Math.min(...file.map((p) => p[k]!))));
  return new PointCloud({ positions: recenter(Float64Array.from(file.flat()), origin), origin, sourceFormat: 'ply', name });
}

describe.each(KINDS)('a corner of a %s is held while the shape being drawn on another scan is cleared', (kind) => {
  it('stays with the pointer, and letting go works the figures out for the new corner', () => {
    const s = ownScanScene();
    const a = s.open(pileScan('a.las', [...AT.utm33], UTM33)), b = s.open(gridScan('b.las', B, UTM33));
    s.activate(a);
    const m = s.draw(a, kind, outline(kind)), first = figures(s, m.id);
    hasFigures(kind, first);
    s.measure.setKind('polyline');
    s.measure.addPoint(s.drawn(b, 5), s.viewer.getCloud(b));
    s.measure.addPoint(s.drawn(b, 9), s.viewer.getCloud(b));
    hold(s, m, 1, a, ELSEWHERE);
    expect(s.measure.forgetShapes((ids) => ids.includes(s.stableIdFor(b)))).toBe(true);
    expect(s.measure.dragging).toBe(true);
    release(s);
    expect(byId(s, m.id).points[1]).toEqual(s.drawn(a, ELSEWHERE));
    const now = figures(s, m.id);
    expect(now).toEqual(undisturbed(kind));
    expect(now).not.toEqual(first);
    // Cut and fill are those of the same corners drawn anew. A profile keeps the corridor it had.
    if (kind === 'volume') expect(now).toEqual(drawnNow(s, a, kind, outline(kind).map((i, k) => (k === 1 ? ELSEWHERE : i))));
  });

  it('is taken back by Undo after that, with the first figures', () => {
    const s = ownScanScene();
    const a = s.open(pileScan('a.las', [...AT.utm33], UTM33)), b = s.open(gridScan('b.las', B, UTM33));
    s.activate(a);
    const m = s.draw(a, kind, outline(kind)), first = figures(s, m.id), at = m.points.map((p) => [...p]);
    s.measure.setKind('polyline');
    s.measure.addPoint(s.drawn(b, 5), s.viewer.getCloud(b));
    hold(s, m, 1, a, ELSEWHERE);
    s.measure.forgetShapes((ids) => ids.includes(s.stableIdFor(b)));
    release(s);
    s.measure.undoLastPoint();
    expect(byId(s, m.id).points).toEqual(at);
    expect(figures(s, m.id)).toEqual(first);
  });
});

/** b, for which a system was set by hand once, is open again, and its checksum is not ready: it is drawn in a frame of its own. */
function waitingForItsPlace(s: OwnScanScene, scan: () => PointCloud): string {
  const once = s.open(scan());
  s.override({ epsg: 32633, kind: 'projected' });
  s.remove(once);
  return s.open(scan(), { settled: false });
}

describe.each(KINDS)('a corner of a %s is held while its scan takes a stored system and is drawn at another place', (kind) => {
  it.each([
    ['a LAS', () => pileScan('b.las', B)],
    ['a PLY, whose up axis changes with it', () => plyScan('b.ply', B)],
  ] as const)('goes back to where it was, on %s', (_what, scan) => {
    const s = ownScanScene();
    s.open(gridScan('a.las', [...AT.utm33], UTM33));
    const b = waitingForItsPlace(s, scan);
    const m = s.draw(b, kind, outline(kind)), before = s.drawn(b, 0);
    hold(s, m, 1, b, ELSEWHERE);
    s.settle(b);
    expect(s.drawn(b, 0)).not.toEqual(before);
    expect(byId(s, m.id).points).toEqual(outline(kind).map((i) => s.drawn(b, i)));
    const now = figures(s, m.id);
    hasFigures(kind, now);
    expect(now).toEqual(drawnNow(s, b, kind, outline(kind)));
    // The drag is over: neither the pointer nor letting go changes it.
    expect(s.measure.dragging).toBe(false);
    moveTo(s, b, ELSEWHERE);
    release(s);
    expect(figures(s, m.id)).toEqual(now);
    expect(byId(s, m.id).points).toEqual(outline(kind).map((i) => s.drawn(b, i)));
  });
});

describe.each(KINDS)('a %s is deleted while one of its corners is held', (kind) => {
  it('comes back as it was before the drag', () => {
    for (const how of ['Delete', 'Clear'] as const) {
      const s = ownScanScene();
      const a = s.open(pileScan('a.las', [...AT.utm33], UTM33));
      const m = s.draw(a, kind, outline(kind)), first = figures(s, m.id), at = m.points.map((p) => [...p]);
      let removed: Parameters<typeof s.measure.restoreMeasurement>[0][] = [];
      s.measure.onClearAll = (all) => { removed = all; };
      hold(s, m, 1, a, ELSEWHERE);
      if (how === 'Clear') s.measure.clear();
      else removed = [s.measure.removeMeasurement(m.id)!];
      expect(s.measure.dragging, how).toBe(false);
      release(s);
      expect(removed.map((r) => s.measure.restoreMeasurement(r)), how).toEqual([true]);
      expect(byId(s, m.id).points, how).toEqual(at);
      expect(figures(s, m.id), how).toEqual(first);
    }
  });
});

describe.each(KINDS)('the figures of a %s are worked out again while one of its corners is held', (kind) => {
  /** a.ply is read with Y up until its system is set. Both files start at the same place, so nothing is drawn from another origin. */
  const axisChanges = () => {
    const s = ownScanScene();
    const a = s.open(plyScan('a.ply', [...AT.utm33]));
    s.open(gridScan('b.las', [...AT.utm33], UTM33));
    s.activate(a);
    const m = s.draw(a, kind, outline(kind)), at = m.points.map((p) => [...p]);
    expect(m.derivedUpAxis).toBe('y');
    hold(s, m, 1, a, ELSEWHERE);
    s.override({ epsg: 32633, kind: 'projected' });
    expect(m.derivedUpAxis).toBe('z');
    expect(s.measure.dragging).toBe(true);
    expect(byId(s, m.id).points[1]).toEqual(s.drawn(a, ELSEWHERE));
    return { s, a, m, at };
  };

  it('and Esc gives those of the old corners', () => {
    const { s, a, m, at } = axisChanges();
    s.measure.cancelDrag();
    expect(byId(s, m.id).points).toEqual(at);
    const now = figures(s, m.id);
    hasFigures(kind, now);
    expect(now).toEqual(drawnNow(s, a, kind, outline(kind)));
  });

  it('and Undo after letting go gives those of the old corners', () => {
    const { s, a, m, at } = axisChanges();
    release(s);
    expect(byId(s, m.id).points[1]).toEqual(s.drawn(a, ELSEWHERE));
    s.measure.undoLastPoint();
    expect(byId(s, m.id).points).toEqual(at);
    const now = figures(s, m.id);
    hasFigures(kind, now);
    expect(now).toEqual(drawnNow(s, a, kind, outline(kind)));
  });
});

describe('a profile between two scans whose heights are not in one frame', () => {
  it('gets its chart when the end on the other scan is moved onto the first, and loses it again with Undo', () => {
    const s = ownScanScene();
    const a = s.open(pileScan('a.las', [...AT.utm33], UTM33)), b = s.open(gridScan('b.las', [...AT.colorado], COLORADO_FEET));
    s.activate(a);
    s.measure.setActive(true);
    s.measure.setKind('profile');
    s.measure.addPoint(s.drawn(a, PILE_LINE[0]!), s.viewer.getCloud(a));
    s.measure.addPoint(s.drawn(b, 7), s.viewer.getCloud(b));
    const m = s.measure.getMeasurements().at(-1)!, across = figures(s, m.id);
    expect(across.profileChart).toBeUndefined();
    expect(m.points).toHaveLength(2);
    s.drag(m, 1, s.drawn(a, PILE_LINE[1]!), a);
    const on = figures(s, m.id);
    hasFigures('profile', on);
    s.measure.undoLastPoint();
    expect(figures(s, m.id)).toEqual(across);
    expect(on).toEqual(drawnNow(s, a, 'profile', PILE_LINE));
  });

  it('says why there is none when the moved end is still on the other scan', () => {
    const s = ownScanScene();
    const a = s.open(pileScan('a.las', [...AT.utm33], UTM33)), b = s.open(gridScan('b.las', [...AT.colorado], COLORADO_FEET));
    s.measure.setActive(true);
    s.measure.setKind('profile');
    s.measure.addPoint(s.drawn(a, PILE_LINE[0]!), s.viewer.getCloud(a));
    s.measure.addPoint(s.drawn(b, 7), s.viewer.getCloud(b));
    const m = s.measure.getMeasurements().at(-1)!, note = (): string | undefined => (s.measure as unknown as { _chartWithheld: Map<string, { text: string }> })._chartWithheld.get(m.id)?.text, why = note();
    expect(why).toBeTruthy();
    s.drag(m, 1, s.drawn(b, 90), b);
    expect(m.profileChart).toBeUndefined();
    expect(note()).toBe(why);
  });
});

describe.each([...KINDS, 'distance'] as const)('a corner of a %s that does not come to another place', (kind) => {
  /** A measurement on a.las beside b.las, a tile of the same frame, and what is stated for it. */
  function onTile() {
    const s = ownScanScene();
    const a = s.open(pileScan('a.las', [...AT.utm33], UTM33)), b = s.open(gridScan('b.las', B, UTM33));
    s.activate(a);
    const m = s.draw(a, kind, kind === 'distance' ? PILE_LINE : outline(kind));
    const stated = () => ({ ...figures(s, m.id), trust: byId(s, m.id).trust, points: byId(s, m.id).points.map((p) => [...p]) });
    const first = structuredClone(stated());
    if (kind !== 'distance') hasFigures(kind, first);
    expect(first.trust!.grade).toBe('green');
    return { s, a, b, m, stated, first };
  }
  /** Take a scan from the ones a figure or a grade can be read from. */
  const WAYS = [['open', none], ['hidden', (s: OwnScanScene, a: string) => s.show(a, false)], ['locked', (s: OwnScanScene, a: string) => s.lock(a, true)]] as const;

  it.each(WAYS)('has the figures and the grade it had when it is let go where no point is, with its scan %s', (_how, shut) => {
    const { s, a, m, stated, first } = onTile();
    shut(s, a);
    hold(s, m, 1, a, null);
    release(s);
    expect(stated()).toEqual(first);
  });

  it.each(WAYS)('has them after Esc, with its scan %s', (_how, shut) => {
    const { s, a, b, m, stated, first } = onTile();
    shut(s, a);
    hold(s, m, 1, b, 30);
    expect(byId(s, m.id).points[1]).toEqual(s.drawn(b, 30));
    expect(s.measure.cancelDrag()).toBe(true);
    expect(stated()).toEqual(first);
  });

  it('leaves the step before it to Undo', () => {
    const { s, a, m, stated, first } = onTile();
    hold(s, m, 1, a, ELSEWHERE);
    release(s);
    expect(stated()).not.toEqual(first);
    hold(s, m, 0, a, null);
    release(s);
    hold(s, m, 0, a, ELSEWHERE);
    s.measure.cancelDrag();
    s.measure.undoLastPoint();
    expect(stated()).toEqual(first);
  });

  it('has after Esc the grade of the coordinate system that was set while it was held', () => {
    const { s, a, b, m, stated } = onTile();
    hold(s, m, 1, b, 30);
    s.measure.setCrsKnown(false);
    s.measure.cancelDrag();
    const { trust } = stated();
    const again = s.draw(a, kind, kind === 'distance' ? PILE_LINE : outline(kind));
    expect(trust).toEqual(byId(s, again.id).trust);
  });
});
