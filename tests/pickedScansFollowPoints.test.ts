/**
 * The scans a measurement names are the scans its points are on.
 *
 * A point is placed on b.las by mistake and taken back, or a vertex is dragged
 * over b.las, or from it, onto a.las. The points left are all on a.las, so the
 * measurement names a.las alone and reads as one drawn there: with its heights
 * where the two scans share no height frame, with a figure where they are in
 * two map grids, and in the report on a.las where they share one frame.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
import type { CrsInfo } from '../src/io/crs';
import type { Measurement, MeasurementKind } from '../src/render/measure/types';
import { at, gridTile, installPage, openMixedScene, UTM31, UTM33, UTM33_NO_DATUM } from './support/mixedScene';

const A = 'layer-a.las', B = 'layer-b.las';
const HEIGHTS = 'Not available: the points are on scans whose heights are not in one frame. Measure on one scan.';
const FRAMES = 'Not available: the picked scans have no verified common horizontal coordinate system.';

beforeAll(installPage);

/** a.las and b.las, 30 m apart on one map grid and 150 m apart in height, with no vertical datum named. */
function tiles(crsA: CrsInfo = UTM33_NO_DATUM, crsB: CrsInfo = UTM33_NO_DATUM) {
  const s = openMixedScene();
  const a = s.open(gridTile('a.las', [500_000, 4_500_000, 100], crsA));
  const b = s.open(gridTile('b.las', [500_030, 4_500_000, 250], crsB));
  const open = (): Measurement | null => (s.measure as unknown as { _draft: Measurement | null })._draft;
  const last = (): Measurement => s.measure.getMeasurements().at(-1)!;
  /** What a measurement of `kind` on these returns of a.las reads. */
  const alone = (kind: MeasurementKind, picks: readonly number[]): string => {
    const value = s.value(s.draw(kind, picks.map((i) => [a, i] as const))!.id);
    s.measure.removeMeasurement(last().id);
    return value;
  };
  return { s, a, b, open, last, alone };
}

const P = [at(0, 0), at(20, 3), at(18, 15), at(1, 15)];

describe('a point on another scan that Undo takes back', () => {
  it.each<[MeasurementKind, number]>([['polyline', 4], ['area', 4], ['volume', 4], ['angle', 3]])('in an open %s', (kind, count) => {
    const { s, a, b, open, last, alone } = tiles();
    const picks = P.slice(0, count), figure = alone(kind, picks);
    s.draw(kind, [[a, picks[0]!], [b, at(5, 5)]], false);
    expect(open()!.pickLayers).toEqual([A, B]);
    s.measure.undoLastPoint();
    expect(open()!.pickLayers).toEqual([A]);
    for (const i of picks.slice(1)) s.click(a, i);
    s.measure.finishCurrent();
    expect(last().points).toHaveLength(count);
    expect(last().pickLayers).toEqual([A]);
    expect(s.value(last().id)).toBe(figure);
  });

  it.each<MeasurementKind>(['distance', 'height', 'slope', 'profile', 'box'])('in a %s that the click saved', (kind) => {
    const { s, a, b, open, last, alone } = tiles();
    const figure = alone(kind, P.slice(0, 2));
    s.draw(kind, [[a, P[0]!], [b, P[1]!]]);
    expect(last().pickLayers).toEqual([A, B]);
    expect(s.value(last().id)).not.toBe(figure);
    s.measure.undoLastPoint();
    expect(open()!.pickLayers).toEqual([A]);
    s.click(a, P[1]!);
    expect(last().pickLayers).toEqual([A]);
    expect(s.value(last().id)).toBe(figure);
  });

  it('in a line that Finish saved: opened again with its points, then without the last', () => {
    const { s, a, b, open, last } = tiles();
    s.draw('polyline', [[a, P[0]!], [a, P[1]!], [b, P[2]!]]);
    s.measure.undoLastPoint();
    expect([open()!.points.length, open()!.pickLayers]).toEqual([3, [A, B]]);
    s.measure.undoLastPoint();
    expect([open()!.points.length, open()!.pickLayers]).toEqual([2, [A]]);
    s.measure.finishCurrent();
    expect(last().pickLayers).toEqual([A]);
  });

  it('keeps the scan of a point that stays', () => {
    const { s, a, b, open } = tiles();
    s.draw('polyline', [[b, P[0]!], [a, P[1]!], [b, P[2]!]], false);
    s.measure.undoLastPoint();
    expect(open()!.pickLayers).toEqual([B, A]);
    s.measure.undoLastPoint();
    expect(open()!.pickLayers).toEqual([B]);
  });

  it('where the scans are in two map grids', () => {
    const { s, a, b, last } = tiles(UTM33, UTM31);
    s.draw('height', [[a, P[0]!], [b, P[1]!]]);
    expect(s.value(last().id)).toBe(FRAMES);
    s.measure.undoLastPoint();
    s.click(a, P[1]!);
    expect(s.value(last().id)).toBe('2.0000 m');
  });

  it('where the scans share one frame: the report on a.las lists the work', async () => {
    const { s, a, b, last } = tiles(UTM33, UTM33);
    s.draw('height', [[a, P[0]!], [b, P[1]!]]);
    s.measure.undoLastPoint();
    s.click(a, P[1]!);
    expect(s.value(last().id)).toBe('2.0000 m');
    s.activate(a);
    const r = await s.report();
    expect([r.measurements.map((m) => m.name), r.measurementsWithheld]).toEqual([['Height 1'], null]);
  });
});

describe('a vertex moved between two scans', () => {
  it('over another scan and back names its own scan alone', () => {
    const { s, a, b, last } = tiles();
    const m = s.draw('height', [[a, P[0]!], [a, P[1]!]])!;
    s.drag(m.id, 1, [[a, at(20, 5)], [b, at(0, 5)], [a, at(20, 6)]]);
    expect(last().points[1]).toEqual(s.drawn(a, at(20, 6)));
    expect(last().pickLayers).toEqual([A]);
    expect(s.value(m.id)).toBe('2.0000 m');
  });

  it('onto another scan names both, and back in a second move names one', () => {
    const { s, a, b, last } = tiles();
    const m = s.draw('height', [[a, P[0]!], [a, P[1]!]])!;
    s.drag(m.id, 1, [[b, at(0, 5)]]);
    expect([last().pickLayers, s.value(m.id)]).toEqual([[A, B], HEIGHTS]);
    s.drag(m.id, 1, [[a, P[1]!]]);
    expect([last().pickLayers, s.value(m.id)]).toEqual([[A], '2.0000 m']);
    // The first point follows the second onto b.las: the height is one of b.las.
    s.drag(m.id, 0, [[b, P[0]!]]);
    s.drag(m.id, 1, [[b, P[1]!]]);
    expect([last().pickLayers, s.value(m.id)]).toEqual([[B], '2.0000 m']);
  });

  it('is taken back by Undo with the scans it had', () => {
    const { s, a, b, last } = tiles();
    const m = s.draw('height', [[a, P[0]!], [b, P[1]!]])!;
    s.drag(m.id, 1, [[a, P[1]!]]);
    expect(s.value(m.id)).toBe('2.0000 m');
    s.measure.undoLastPoint();
    expect([last().pickLayers, s.value(m.id)]).toEqual([[A, B], HEIGHTS]);
    s.drag(m.id, 0, [[b, P[0]!]]);
    expect([last().pickLayers, s.value(m.id)]).toEqual([[B], '2.0000 m']);
  });

  it('in an open shape, before it is saved', () => {
    const { s, a, b, open, last, alone } = tiles();
    const figure = alone('polyline', P.slice(0, 3));
    s.draw('polyline', [[a, P[0]!], [b, at(5, 5)], [a, P[2]!]], false);
    s.drag(open()!.id, 1, [[b, at(5, 6)], [a, P[1]!]]);
    expect(open()!.pickLayers).toEqual([A]);
    s.measure.finishCurrent();
    expect(s.value(last().id)).toBe(figure);
  });

  it('both ends of a line closed on its start move, and take their scan with them', () => {
    const { s, a, b, last } = tiles();
    const m = s.draw('polyline', [[b, at(0, 0)], [a, P[1]!], [a, P[2]!], [b, at(0, 0)]])!;
    expect(m.points[3]).toEqual(m.points[0]);
    s.drag(m.id, 3, [[a, at(0, 1)]]);
    expect(last().points[0]).toEqual(last().points[3]);
    expect(last().pickLayers).toEqual([A]);
  });

  it('a box corner moved off another scan', () => {
    const { s, a, b, last, alone } = tiles();
    const figure = alone('box', [at(0, 0), at(20, 3)]);
    // Clicked at its low corner on a.las and its high corner on b.las, which is handle 6.
    const m = s.draw('box', [[a, at(0, 0)], [b, at(20, 3)]])!;
    expect([m.pickLayers, s.value(m.id)]).toEqual([[A, B], HEIGHTS]);
    s.drag(m.id, 6, [[a, at(20, 3)]]);
    expect([last().pickLayers, s.value(m.id)]).toEqual([[A], figure]);
    // And over b.las and back.
    s.drag(m.id, 6, [[b, at(3, 3)], [a, at(20, 3)]]);
    expect([last().pickLayers, s.value(m.id)]).toEqual([[A], figure]);
  });

  it('a box whose fixed corner takes a coordinate from each scan names both', () => {
    const { s, a, b, last } = tiles();
    const m = s.draw('box', [[a, at(0, 0)], [b, at(20, 3)]])!;
    // Handle 1 is east and low: the corner across from it is west of a.las and high on b.las.
    s.drag(m.id, 1, [[a, at(20, 0)]]);
    expect([last().pickLayers, s.value(m.id)]).toEqual([[A, B], HEIGHTS]);
  });

  it('a measurement from a session names no scan for each point: it keeps both until every point is placed again', () => {
    const { s, a, b, last } = tiles();
    s.measure.loadMeasurements([{ id: 'h', name: 'Height 1', kind: 'height', points: [s.drawn(a, P[0]!), s.drawn(b, P[1]!)], pickLayers: [A, B] } as unknown as Measurement]);
    s.measure.setActive(true);
    s.drag('h', 1, [[a, P[1]!]]);
    expect([last().pickLayers, s.value('h')]).toEqual([[A, B], HEIGHTS]);
    s.drag('h', 0, [[a, P[0]!]]);
    expect([last().pickLayers, s.value('h')]).toEqual([[A], '2.0000 m']);
  });

  it('a scan renamed since a point was placed on it is kept', () => {
    const { s, a, b, last } = tiles();
    const m = s.draw('height', [[a, P[0]!], [b, P[1]!]])!;
    // As when a layer hands its identity to the same source opened again.
    m.pickLayers = ['layer-c.las', B];
    s.drag(m.id, 1, [[b, at(19, 3)]]);
    expect(last().pickLayers).toEqual(['layer-c.las', B]);
  });
});

describe('work on one scan alone', () => {
  it('names no scan, before and after an Undo and a vertex move', () => {
    const s = openMixedScene();
    const a = s.open(gridTile('a.las', [500_000, 4_500_000, 100], UTM33));
    const m = s.draw('height', [[a, P[0]!], [a, P[1]!]])!;
    s.drag(m.id, 1, [[a, at(19, 3)], [a, P[1]!]]);
    expect(m.pickLayers).toBeUndefined();
    s.measure.undoLastPoint();
    expect(m.pickLayers).toBeUndefined();
    s.draw('height', [[a, P[0]!], [a, P[1]!]]);
    s.measure.undoLastPoint();
    s.click(a, P[2]!);
    const h = s.measure.getMeasurements().at(-1)!;
    expect(h.pickLayers).toBeUndefined();
    expect(s.value(h.id)).toBe('1.8000 m');
  });
});
