/**
 * checkpointReview.test.ts: the order, filters and words of a comparison under
 * review, and the marker buffers and picks drawn from it.
 */
import { describe, it, expect } from 'vitest';
import { compareCheckpoints, type CheckpointComparison, type CheckpointGrid } from '../src/validation/checkpointTerrain';
import { checkpointResultsZip, summaryOf } from '../src/validation/checkpointExport';
import { MAX_CHECKPOINT_ROWS, type CheckpointRow } from '../src/validation/checkpointCsv';
import { checkpointFacts, fileOrder, filterRows, NO_FILTER, orderByDifference, placeRefusal, sideOf, signedDifference } from '../src/validation/checkpointReview';
import { buildCheckpointMarkers, MARKER_SHAPE, multiplyMatrices, pickCheckpoints, projectPoint, type CheckpointMarkerFrame } from '../src/render/checkpointMarkerGeometry';

/** 4 × 2 cells of 10 m at height 5 above the origin; the last cell has no height and the one before is interpolated. */
const GRID: CheckpointGrid = {
  z: new Float32Array([5, 5, 5, 5, 5, 5, 5, NaN]), coverage: new Uint8Array([2, 2, 2, 2, 2, 2, 1, 0]),
  cols: 4, rows: 2, cellSizeM: 10, originH1: -20, originH2: -10,
};
const O = { x: 500_020, y: 4_000_010, z: 95 };
const FRAME: CheckpointMarkerFrame = { worldOrigin: O, originH1: -20, originH2: -10, cellSizeM: 10 };

const row = (line: number, dx: number, dy: number, z: number, over: Partial<CheckpointRow> = {}): CheckpointRow =>
  ({ line, id: `P${line}`, x: 500_000 + dx, y: 4_000_000 + dy, z, usage: 'independent', usageText: 'independent', stratum: null, sigma: null, problem: null, ...over });

const ROWS = [
  row(2, 5, 5, 100.1), // terrain 0.1 below
  row(3, 15, 5, 99.7), // terrain 0.3 above
  row(4, 35, 15, 100), // no height
  row(5, 25, 15, 100, { usage: 'control', usageText: 'control' }), // equal, interpolated
  row(6, 90, 5, 100), // outside
  row(7, NaN, NaN, NaN, { problem: 'X is not a number' }),
  row(8, 5, 5, 100.3, { id: 'P2' }), // terrain 0.3 below, the ID of line 2 again
];
const compare = (rows: readonly CheckpointRow[] = ROWS, tol: number | null = 0.15): CheckpointComparison => compareCheckpoints(GRID, O, rows, tol, 'unknown');
const list = (a: ArrayLike<number>): number[] => Array.from(a);

describe('the cell of a checkpoint', () => {
  it('is counted from 0 with rows from the south, as Inspect terrain counts it', () => {
    const { samples } = compare();
    const facts = (i: number): string => checkpointFacts(samples[i]!, 0.15, 3, 'm', O.z).join(' ');
    expect(facts(1)).toContain('in column 1, row 0 from the south, a measured cell.');
    expect(facts(2)).toContain('Column 3, row 1 from the south: the cell has no height');
  });
});

describe('the order of a checkpoint review', () => {
  it('puts the largest difference of either sign first and rows with none last, ties in file order', () => {
    const { samples } = compare();
    expect(samples.map((s) => s.difference === null ? null : Number(s.difference.toFixed(6)))).toEqual([-0.1, 0.3, null, 0, null, null, -0.3]);
    const tied = compare([row(2, 5, 5, 100.25), row(3, 5, 5, 99.75), row(4, 90, 5, 1), row(5, 5, 5, 99.75)]).samples;
    expect(list(orderByDifference(tied))).toEqual([0, 1, 3, 2]);
    expect(list(orderByDifference(samples)).slice(2)).toEqual([0, 3, 2, 4, 5]);
    expect(new Set(list(orderByDifference(samples)).slice(0, 2))).toEqual(new Set([1, 6]));
    expect(list(fileOrder(samples))).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('lists the rows of each filter, and of several together, in the order given', () => {
    const { samples } = compare();
    const order = fileOrder(samples);
    const of = (f: object): number[] => list(filterRows(order, samples, { ...NO_FILTER, ...f }));
    expect(of({})).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(of({ height: 'measured' })).toEqual([0, 1, 6]);
    expect(of({ height: 'interpolated' })).toEqual([3]);
    expect(of({ height: 'missing' })).toEqual([2]);
    expect(of({ height: 'outside' })).toEqual([4]);
    expect(of({ height: 'rejected' })).toEqual([5]);
    expect(of({ usage: 'control' })).toEqual([3]);
    expect(of({ tolerance: 'within' })).toEqual(samples.flatMap((s, i) => (s.withinTolerance === true ? [i] : [])));
    expect(of({ tolerance: 'past' })).toEqual(samples.flatMap((s, i) => (s.withinTolerance === false ? [i] : [])));
    expect(of({ tolerance: 'none' })).toEqual(samples.flatMap((s, i) => (s.withinTolerance === null ? [i] : [])));
    expect(of({ height: 'measured', tolerance: 'past' })).toEqual([1, 6]);
    const unread = compare([row(2, 5, 5, 100, { usage: null, usageText: 'gcp?' })]).samples;
    expect(list(filterRows(fileOrder(unread), unread, { ...NO_FILTER, usage: 'unread' }))).toEqual([0]);
  });

  it('changes no byte of the saved files', () => {
    const c = compare();
    const frame = { sourceId: 's', terrainId: 't', crs: 'EPSG:32613', unit: 'm' };
    const before = checkpointResultsZip(c, summaryOf(c, frame));
    const rows = filterRows(orderByDifference(c.samples), c.samples, { ...NO_FILTER, height: 'measured' });
    buildCheckpointMarkers(c.samples, rows, FRAME);
    expect(checkpointResultsZip(c, summaryOf(c, frame))).toEqual(before);
    expect(c.samples.map((s) => s.row.line)).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });
});

describe('the words of a checkpoint', () => {
  const { samples } = compare();
  it('states the sign, the unit and the side, and nothing where there is no height', () => {
    const say = (i: number): string => signedDifference(samples[i]!, 0.15, 3, 'm', O.z);
    expect(say(0)).toMatch(/^-0\.1\d* m below$/);
    expect(say(1)).toMatch(/^\+0\.3\d* m above$/);
    expect(say(3)).toMatch(/^0\.0+ m, same height$/);
    for (const i of [2, 4, 5]) expect(say(i)).toBe('');
  });
  it('gives a difference that rounds to zero the sign of its side', () => {
    const at = (z: number): string => signedDifference(compareCheckpoints(GRID, O, [row(2, 5, 5, z)], 0.15, 'unknown').samples[0]!, 0.15, 3, 'm', O.z);
    expect([at(100.0004), at(99.9996)]).toEqual(['-0.000 m below', '+0.000 m above']);
  });
  it('calls heights the same when only the rounding of the stored terrain height parts them', () => {
    // 1.1 and 1.3 are not held exactly in 32 bits: one is stored above, the other below.
    for (const [local, surveyed] of [[1.1, 251.1], [1.3, 251.3]] as const) {
      const cell: CheckpointGrid = { z: new Float32Array([local]), coverage: new Uint8Array([2]), cols: 1, rows: 1, cellSizeM: 10, originH1: 0, originH2: 0 };
      const origin = { x: 500_000, y: 4_000_000, z: 250 };
      const at = (z: number) => compareCheckpoints(cell, origin, [row(2, 5, 5, z)], 0.15, 'unknown').samples[0]!;
      const same = at(surveyed);
      expect(same.difference).not.toBe(0);
      expect(sideOf(same, origin.z)).toBe('level');
      expect(signedDifference(same, 0.15, 3, 'm', origin.z)).toBe('0.000 m, same height');
      const facts = checkpointFacts(same, 0.15, 3, 'm', origin.z).join(' ');
      expect(facts).toContain('Terrain minus survey: 0.000 m. The two heights are the same');
      expect(facts).not.toMatch(/above|below/);
      const frame = { worldOrigin: origin, originH1: 0, originH2: 0, cellSizeM: 10 };
      expect(buildCheckpointMarkers([same], [0], frame).styles[4 + 3]).toBe(MARKER_SHAPE.level);
      // A hundredth of a millimetre is a difference.
      expect([sideOf(at(surveyed - 1e-5), origin.z), sideOf(at(surveyed + 1e-5), origin.z)]).toEqual(['above', 'below']);
    }
  });
  it('shows a coordinate converted from feet without the digits the conversion adds', () => {
    const s = { ...samples[1]!, row: { ...samples[1]!.row, x: 340363.6520000112, y: 4612821.048999852, z: 2.9750000952 } };
    expect(checkpointFacts(s, 0.15, 3, 'm', O.z)[0]).toBe('X 340363.652, Y 4612821.049, surveyed height 2.975 m.');
  });
  it('gives the reason a checkpoint has no place on the terrain', () => {
    expect(samples.map((s) => placeRefusal(s) !== null)).toEqual([false, false, false, false, true, true, false]);
    expect(placeRefusal(samples[5]!)).toBe('The line was not read: X is not a number');
    expect(checkpointFacts(samples[2]!, 0.15, 3, 'm', O.z).join(' ')).toContain('the cell has no height, so there is no difference');
    expect(checkpointFacts(samples[2]!, 0.15, 3, 'm', O.z).join(' ')).not.toContain('Terrain minus survey');
    expect(checkpointFacts(samples[1]!, 0.15, 3, 'm', O.z).join(' ')).toContain('The terrain is above the survey. Past the tolerance of 0.15 m.');
  });
});

describe('checkpoint markers', () => {
  it('draws a survey marker, the terrain height, the cell and the segment where there is a height, a ring where there is none, and nothing outside', () => {
    const { samples } = compare();
    const b = buildCheckpointMarkers(samples, fileOrder(samples), FRAME);
    expect(b.checkpoints).toBe(5);
    expect(b.pickIds).toHaveLength(4 * 2 + 1);
    expect(list(b.pickIds)).toEqual([0, 1, 3, 6, 0, 1, 2, 3, 6]);
    const shape = (i: number): number => b.styles[i * 4 + 3]!;
    expect(list(b.pickIds).map((_, i) => shape(i))).toEqual([4, 4, 4, 4, MARKER_SHAPE.below, MARKER_SHAPE.above, MARKER_SHAPE.missing, MARKER_SHAPE.level, MARKER_SHAPE.below]);
    // Survey point of line 3: world (500015, 4000005, 99.7) less the origin.
    expect(list(b.points.slice(5 * 3, 5 * 3 + 2))).toEqual([-5, -5]);
    expect(b.points[5 * 3 + 2]).toBeCloseTo(4.7, 5);
    expect(list(b.points.slice(3, 6))).toEqual([-5, -5, 5]);
    // Its cell is column 1, row 0; the segment joins the two heights on its own X and Y.
    expect(list(b.lineVerts.slice(18, 30))).toEqual([-10, -10, 5, 0, -10, 5, 0, 0, 5, -10, 0, 5]);
    expect(list(b.lineVerts.slice(33, 36))).toEqual([-5, -5, 5]);
    expect(b.lineIndex).toHaveLength(4 * 10);
    expect(list(b.lineIndex.slice(8, 10))).toEqual([4, 5]);
  });

  it('outlines the cell the comparison returned for a point on an edge: the one above and to the right, and none past the outer edge', () => {
    const { samples } = compare([row(2, 10, 5, 100), row(3, 0, 0, 100), row(4, 20, 10, 100), row(5, 40, 5, 100)]);
    expect(samples.map((s) => [s.col, s.gridRow])).toEqual([[1, 0], [0, 0], [2, 1], [null, null]]);
    for (const i of [0, 1, 2]) {
      const s = samples[i]!;
      const b = buildCheckpointMarkers(samples, [i], FRAME);
      expect(list(b.lineVerts.slice(0, 2))).toEqual([-20 + s.col! * 10, -10 + s.gridRow! * 10]);
      expect(list(b.points.slice(3, 5))).toEqual([s.row.x - O.x, s.row.y - O.y]);
    }
    expect(buildCheckpointMarkers(samples, [3], FRAME).checkpoints).toBe(0);
  });

  it('draws only a ring over a masked cell', () => {
    const masked: CheckpointGrid = { ...GRID, coverage: new Uint8Array([2, 0, 2, 2, 2, 2, 1, 0]), z: new Float32Array([5, NaN, 5, 5, 5, 5, 5, NaN]) };
    const { samples } = compareCheckpoints(masked, O, [row(2, 15, 5, 100)], null, 'unknown');
    const b = buildCheckpointMarkers(samples, [0], FRAME);
    expect(samples[0]!.difference).toBeNull();
    expect([b.pickIds.length, b.styles[3], b.lineVerts.length]).toEqual([1, MARKER_SHAPE.missing, 0]);
  });

  it('draws only a ring over a cell outside the selected area, whose stored height is not used', () => {
    const area: CheckpointGrid = { ...GRID, selection: new Uint8Array([1, 0, 1, 1, 1, 1, 1, 1]) };
    expect(area.z[1]).toBe(5);
    const { samples } = compareCheckpoints(area, O, [row(2, 15, 5, 99.7), row(3, 5, 5, 99.7)], 0.15, 'unknown');
    expect(samples.map((s) => [s.status, s.terrainZ])).toEqual([['nodata', null], ['returned', 100]]);
    const b = buildCheckpointMarkers(samples, [0], FRAME);
    expect([b.pickIds.length, b.styles[3], b.lineVerts.length]).toEqual([1, MARKER_SHAPE.missing, 0]);
    expect(signedDifference(samples[0]!, 0.15, 3, 'm', O.z)).toBe('');
  });

  // A view straight down: x and y in [-50, 50] fill 1000 × 1000 pixels.
  const down = { matrix: [0.02, 0, 0, 0, 0, 0.02, 0, 0, 0, 0, -0.01, 0, 0, 0, 0, 1], width: 1000, height: 1000 };

  it('picks the row under the pointer, offers those at one place in file order, and finds none far from a marker', () => {
    const { samples } = compare();
    const b = buildCheckpointMarkers(samples, orderByDifference(samples), FRAME);
    expect(projectPoint(down, -5, -5, 0)).toEqual([450, 550]);
    expect(pickCheckpoints(b, down, 452, 551, 12)).toEqual([1]);
    expect(pickCheckpoints(b, down, 350, 550, 12)).toEqual([0, 6]);
    expect(pickCheckpoints(b, down, 400, 550, 12)).toEqual([]);
    expect(pickCheckpoints(b, down, 460, 540, Infinity)).toEqual([1]);
  });

  it('does not pick a marker behind the camera or off the canvas', () => {
    const b = { points: new Float32Array([0, 0, 5, 60, 0, 0]), pickIds: new Uint32Array([7, 8]) };
    const behind = { ...down, matrix: [0.02, 0, 0, 0, 0, 0.02, 0, 0, 0, 0, 1, -1, 0, 0, 0, 1] };
    expect(pickCheckpoints(b, behind, 500, 500, 50)).toEqual([]);
    expect(pickCheckpoints(b, down, 1000, 500, 200)).toEqual([]);
  });

  it('multiplies matrices in column-major order', () => {
    const move = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 3, 4, 1];
    const scale = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1];
    expect(list(multiplyMatrices(scale, move)).slice(12)).toEqual([4, 6, 8, 1]);
  });

  it('orders, filters, builds and picks the largest file a comparison accepts', () => {
    const rows = Array.from({ length: MAX_CHECKPOINT_ROWS }, (_, i) => row(i + 2, (i % 30) + 0.5, (i % 10) + 0.5, 100 + ((i * 7919) % 1000) / 1000));
    const { samples } = compare(rows, null);
    const t0 = performance.now();
    const order = orderByDifference(samples);
    const shown = filterRows(order, samples, { ...NO_FILTER, height: 'measured' });
    const t1 = performance.now();
    const b = buildCheckpointMarkers(samples, order, FRAME);
    const t2 = performance.now();
    pickCheckpoints(b, down, 460, 540, 12);
    const t3 = performance.now();
    const bytes = b.points.byteLength + b.styles.byteLength + b.pickIds.byteLength + b.lineVerts.byteLength + b.lineIndex.byteLength;
    if (process.env.OLV_CHECKPOINT_TIMES) console.log({ sortFilterMs: t1 - t0, buildMs: t2 - t1, pickMs: t3 - t2, bytes });
    expect(shown).toHaveLength(MAX_CHECKPOINT_ROWS);
    expect(b.checkpoints).toBe(MAX_CHECKPOINT_ROWS);
    expect(bytes).toBe(MAX_CHECKPOINT_ROWS * 176);
    for (let i = 1; i < order.length; i += 997) expect(Math.abs(samples[order[i]!]!.difference!)).toBeLessThanOrEqual(Math.abs(samples[order[i - 1]!]!.difference!));
  });
});
