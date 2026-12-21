/**
 * flowScanPick.test.ts: picking a Flow Pulse cell on the live scan.
 *
 * `sceneToFlowCell` must put a scan point in the cell the DTM binned that
 * ground into (`rasterizeDtm`, through `gridCellIndex`), and that must be the
 * cell the overlay draws there, Z-up and Y-up, with and without a layer
 * placement. A point off the grid keeps its out-of-range address, so the
 * click guard still refuses it. The pick controller follows the reference
 * plane's click rules.
 */
import { describe, expect, it } from 'vitest';

import {
  buildFlowCatchmentBuffers,
  buildFlowPathBuffers,
  flowOverlayFrame,
  sceneToFlowCell,
  type FlowOverlayFrame,
} from '../src/render/flowOverlayGeometry';
import {
  createFlowScanPick,
  SCAN_PICK_MISS,
  SCAN_PICK_STOPPED,
  SCAN_PICK_TOOL_BUSY,
  type FlowScanPickCanvas,
} from '../src/app/fieldSimulation/flowScanPick';
import { catchmentClick, traceClick } from '../src/simulation/flowPulse/flowClickGuard';
import { rasterizeDtm } from '../src/terrain/ground/rasterizeDtm';
import { FLOW_PULSE_DEFAULTS, runFlowPulse, type FlowPulseResult } from '../src/simulation/flowPulse/flowPulseRunner';
import type { FlowGrid } from '../src/simulation/flowPulse/flowTypes';
import {
  FLOW_PROJECTED_SCALE as projected,
  FLOW_TEST_IDENTITY as identity,
  flowDtmOf as dtmOf,
} from './helpers/flowFixtures';

/** A cols x rows grid shaped like a routed one, enough for the buffer builders. */
function gridOf(cols: number, rows: number): FlowGrid {
  const n = cols * rows;
  const z = new Float32Array(n);
  for (let i = 0; i < n; i++) z[i] = 10 + i * 0.25;
  return { cols, rows, z, valid: new Uint8Array(n).fill(1) } as unknown as FlowGrid;
}

/** Where the overlay draws cell i's centre, read back from its own path buffer. */
function drawnCentre(grid: FlowGrid, frame: FlowOverlayFrame, i: number): { x: number; y: number; z: number } {
  const b = buildFlowPathBuffers(grid, Int32Array.from([i, i]), frame);
  return { x: b.verts[0], y: b.verts[1], z: b.verts[2] };
}

/** Every drawn corner of cell i's quad, pulled half a percent of a cell towards its centre. */
function drawnCornersInside(grid: FlowGrid, frame: FlowOverlayFrame, i: number): { x: number; y: number; z: number }[] {
  const mask = new Uint8Array(grid.cols * grid.rows);
  mask[i] = 1;
  const v = buildFlowCatchmentBuffers(grid, mask, frame).verts;
  const c = drawnCentre(grid, frame, i);
  const out: { x: number; y: number; z: number }[] = [];
  for (let k = 0; k < v.length; k += 3) {
    out.push({ x: v[k] + (c.x - v[k]) * 0.01, y: v[k + 1] + (c.y - v[k + 1]) * 0.01, z: v[k + 2] + (c.z - v[k + 2]) * 0.01 });
  }
  return out;
}

describe('sceneToFlowCell inverts the overlay placement', () => {
  const cols = 5, rows = 4;
  const grid = gridOf(cols, rows);

  for (const axis of ['z', 'y'] as const) {
    it(`returns every cell from its drawn centre and corners, ${axis.toUpperCase()}-up`, () => {
      const frame = flowOverlayFrame(axis, 12.5, -7.25, 0.5);
      for (let i = 0; i < cols * rows; i++) {
        const want = { col: i % cols, row: Math.floor(i / cols) };
        expect(sceneToFlowCell(frame, drawnCentre(grid, frame, i), cols, rows)).toEqual(want);
        for (const p of drawnCornersInside(grid, frame, i)) expect(sceneToFlowCell(frame, p, cols, rows)).toEqual(want);
      }
    });
  }

  it('reads the Y-up northing from the negated scene Z, not from Y', () => {
    const frame = flowOverlayFrame('y', 0, 0, 1);
    // Cell (2, 3): centre x = 2.5, elevation in Y, north 3.5 drawn at z = -3.5.
    expect(sceneToFlowCell(frame, { x: 2.5, y: 999, z: -3.5 }, cols, rows)).toEqual({ col: 2, row: 3 });
    // The same scene point read as Z-up is off the grid (north -3.5 sits before row 0).
    const zUp = sceneToFlowCell(flowOverlayFrame('z', 0, 0, 1), { x: 2.5, y: -3.5, z: 999 }, cols, rows);
    expect(zUp).toEqual({ col: 2, row: -4 });
  });

  for (const axis of ['z', 'y'] as const) {
    it(`maps a placed layer's point to the same cell as the unplaced one, ${axis.toUpperCase()}-up`, () => {
      // The terrain gather folds a layer's placement into the points, so the DTM
      // origin carries the offset and so does the scene pick of the same point.
      const offset = [250.5, -125.25, 3.75] as const;
      const source = { originH1: 40, originH2: 80 };
      const unplaced = flowOverlayFrame(axis, source.originH1, source.originH2, 2);
      // Scene north for Y-up is -Z, so the horizontal offset on north comes from -offset[2].
      const dNorth = axis === 'y' ? -offset[2] : offset[1];
      const placed = flowOverlayFrame(axis, source.originH1 + offset[0], source.originH2 + dNorth, 2);
      for (let i = 0; i < cols * rows; i++) {
        const p = drawnCentre(grid, unplaced, i);
        const shifted = { x: p.x + offset[0], y: p.y + offset[1], z: p.z + offset[2] };
        expect(sceneToFlowCell(placed, shifted, cols, rows)).toEqual(sceneToFlowCell(unplaced, p, cols, rows));
        expect(sceneToFlowCell(placed, shifted, cols, rows)).toEqual({ col: i % cols, row: Math.floor(i / cols) });
      }
    });
  }

  it('puts a point on the far edge in the last cell and one on the near edge in the first', () => {
    const frame = flowOverlayFrame('z', 0, 0, 1);
    expect(sceneToFlowCell(frame, { x: cols, y: rows, z: 0 }, cols, rows)).toEqual({ col: cols - 1, row: rows - 1 });
    expect(sceneToFlowCell(frame, { x: 0, y: 0, z: 0 }, cols, rows)).toEqual({ col: 0, row: 0 });
    // Half a cell before the grid is off it, not on its first cell.
    expect(sceneToFlowCell(frame, { x: -0.5, y: -0.5, z: 0 }, cols, rows)).toEqual({ col: -1, row: -1 });
    expect(sceneToFlowCell(frame, { x: cols + 0.25, y: 1, z: 0 }, cols, rows)).toEqual({ col: cols, row: 1 });
  });

  it('keeps an off-grid address and does not move it onto the edge', () => {
    const frame = flowOverlayFrame('z', 0, 0, 1);
    expect(sceneToFlowCell(frame, { x: cols + 3, y: 1, z: 0 }, cols, rows)).toEqual({ col: cols + 3, row: 1 });
    expect(sceneToFlowCell(frame, { x: 1, y: -0.6, z: 0 }, cols, rows)).toEqual({ col: 1, row: -1 });
  });

  it('gives null for a non-finite point or an unusable cell size', () => {
    const frame = flowOverlayFrame('z', 0, 0, 1);
    expect(sceneToFlowCell(frame, { x: Number.NaN, y: 0, z: 0 }, cols, rows)).toBeNull();
    expect(sceneToFlowCell(frame, { x: 0, y: Infinity, z: 0 }, cols, rows)).toBeNull();
    expect(sceneToFlowCell(flowOverlayFrame('z', 0, 0, 0), { x: 0, y: 0, z: 0 }, cols, rows)).toBeNull();
  });
});

describe('sceneToFlowCell picks the cell the DTM binned the ground into', () => {
  // 3x3 cells of 2 units from (0, 0): the grid covers x and y from 0 to 6.
  const spec = { originH1: 0, originH2: 0, cols: 3, rows: 3, cellSizeM: 2 } as const;
  const frame = flowOverlayFrame('z', spec.originH1, spec.originH2, spec.cellSizeM);

  /** The cell `rasterizeDtm` put a single ground point in, or null when it rejected the point. */
  const dtmCellOf = (x: number, y: number): { col: number; row: number } | null => {
    const raster = rasterizeDtm([{ x, y, z: 50 }], Uint8Array.of(1), { grid: spec });
    const k = Array.from(raster.counts).findIndex((n) => n > 0);
    return k < 0 ? null : { col: k % spec.cols, row: Math.floor(k / spec.cols) };
  };
  const onGrid = (c: { col: number; row: number }): boolean =>
    c.col >= 0 && c.row >= 0 && c.col < spec.cols && c.row < spec.rows;

  it('agrees with the DTM at points either side of each cell centre', () => {
    // (1.8, 0.2) is in DTM cell (0, 0); (5.5, 5.5) in (2, 2); x = -0.8 is outside the grid.
    expect(dtmCellOf(1.8, 0.2)).toEqual({ col: 0, row: 0 });
    expect(sceneToFlowCell(frame, { x: 1.8, y: 0.2, z: 50 }, spec.cols, spec.rows)).toEqual({ col: 0, row: 0 });
    expect(dtmCellOf(5.5, 5.5)).toEqual({ col: 2, row: 2 });
    expect(sceneToFlowCell(frame, { x: 5.5, y: 5.5, z: 50 }, spec.cols, spec.rows)).toEqual({ col: 2, row: 2 });
    expect(dtmCellOf(-0.8, 1)).toBeNull();
    const off = sceneToFlowCell(frame, { x: -0.8, y: 1, z: 50 }, spec.cols, spec.rows);
    expect(off && onGrid(off)).toBe(false);
  });

  it('agrees with the DTM over a sweep across and past the grid', () => {
    let inside = 0, outside = 0;
    for (let x = -1.3; x <= 7.3; x += 0.1) {
      for (let y = -1.3; y <= 7.3; y += 0.35) {
        const dtm = dtmCellOf(x, y);
        const pick = sceneToFlowCell(frame, { x, y, z: 50 }, spec.cols, spec.rows);
        expect(pick).not.toBeNull();
        if (dtm) { inside++; expect(pick).toEqual(dtm); } else { outside++; expect(onGrid(pick!)).toBe(false); }
      }
    }
    expect(inside).toBeGreaterThan(100);
    expect(outside).toBeGreaterThan(100);
  });

  it('draws each cell, centre and corners, over the ground the DTM binned into that cell', () => {
    const grid = gridOf(spec.cols, spec.rows);
    for (let i = 0; i < spec.cols * spec.rows; i++) {
      const want = { col: i % spec.cols, row: Math.floor(i / spec.cols) };
      const c = drawnCentre(grid, frame, i);
      expect(dtmCellOf(c.x, c.y)).toEqual(want);
      for (const p of drawnCornersInside(grid, frame, i)) expect(dtmCellOf(p.x, p.y)).toEqual(want);
    }
  });
});

/**
 * The click guard's own fixture, 3x3 sloping east, NoData at (2, 1):
 *  9 8 7
 *  9 8 ·
 *  9 8 7
 */
function slope(): FlowPulseResult {
  const outcome = runFlowPulse(dtmOf([[9, 8, 7], [9, 8, null], [9, 8, 7]], { originH1: 100, originH2: 200, cellSizeM: 2 }), projected, { ...FLOW_PULSE_DEFAULTS }, identity);
  if (!outcome.ok) throw new Error('fixture must run');
  return outcome;
}

describe('a scan pick goes through the trace and catchment guards', () => {
  const result = slope();
  const frame = flowOverlayFrame('z', 100, 200, 2);
  const cellAt = (x: number, y: number) => {
    const cell = sceneToFlowCell(frame, { x, y, z: 0 }, result.grid.cols, result.grid.rows);
    if (!cell) throw new Error('finite point');
    return cell;
  };

  it('traces from the cell under a point on the grid', () => {
    const trace = traceClick(result, cellAt(100.4, 200.3), false);
    expect(trace.ok).toBe(true);
    if (trace.ok) expect(Array.from(trace.path)).toEqual([0, 1, 2]);
  });

  it('refuses a stale result', () => {
    const trace = traceClick(result, cellAt(100, 200), true);
    expect(trace.ok).toBe(false);
    if (!trace.ok) expect(trace.code).toBe('STALE_INPUT');
  });

  it('refuses a point off the grid rather than tracing from the edge cell', () => {
    // 3 cells of 2 units from x = 100 cover x up to 105; x = 112 is three cells past.
    const trace = traceClick(result, cellAt(112, 202), false);
    expect(trace.ok).toBe(false);
    if (!trace.ok) expect(trace.code).toBe('OUTSIDE_GRID');
    const catchment = catchmentClick(result, cellAt(102, 190), false);
    expect(catchment.ok).toBe(false);
    if (!catchment.ok) expect(catchment.code).toBe('OUTSIDE_GRID');
  });

  it('refuses the NoData cell', () => {
    const trace = traceClick(result, cellAt(104, 202), false);
    expect(trace.ok).toBe(false);
    if (!trace.ok) expect(trace.code).toBe('NO_VALID_CELL');
  });
});

type Listener = (e: PointerEvent) => void;
function fakeCanvas(): FlowScanPickCanvas & { fire(type: 'pointerdown' | 'pointerup', x: number, y: number): void; count(): number } {
  const listeners = new Map<string, Set<Listener>>();
  return {
    clientWidth: 1000,
    clientHeight: 800,
    addEventListener: (t, l) => { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t)!.add(l); },
    removeEventListener: (t, l) => { listeners.get(t)?.delete(l); },
    fire(type, x, y) { for (const l of [...(listeners.get(type) ?? [])]) l({ button: 0, offsetX: x, offsetY: y } as PointerEvent); },
    count: () => (listeners.get('pointerdown')?.size ?? 0) + (listeners.get('pointerup')?.size ?? 0),
  };
}

function harness(hit: { x: number; y: number; z: number } | null = { x: 1, y: 2, z: 3 }) {
  const canvas = fakeCanvas();
  const ndc: [number, number][] = [];
  const viewer = { toolActive: false, pickPoint: (x: number, y: number) => { ndc.push([x, y]); return hit; } };
  const points: { x: number; y: number; z: number }[] = [];
  const misses: string[] = [];
  const stops: string[] = [];
  const pick = createFlowScanPick({ viewer, canvas }, {
    onPoint: (p) => points.push(p), onMiss: (m) => misses.push(m), onStop: (m) => stops.push(m),
  });
  const click = (x: number, y: number, toX = x, toY = y): void => { canvas.fire('pointerdown', x, y); canvas.fire('pointerup', toX, toY); };
  return { canvas, viewer, pick, points, misses, stops, ndc, click };
}

describe('the scan pick controller', () => {
  it('turns a click into the scene point under it, from canvas offsets to NDC', () => {
    const h = harness();
    expect(h.pick.begin()).toBeNull();
    h.click(250, 600);
    expect(h.ndc).toEqual([[-0.5, -0.5]]);
    expect(h.points).toEqual([{ x: 1, y: 2, z: 3 }]);
    expect(h.pick.active).toBe(true);
  });

  it('ignores an orbit drag and anything before it begins', () => {
    const h = harness();
    h.click(100, 100);
    expect(h.points).toHaveLength(0);
    h.pick.begin();
    h.click(100, 100, 140, 100);
    expect(h.points).toHaveLength(0);
  });

  it('reports a click that misses the points', () => {
    const h = harness(null);
    h.pick.begin();
    h.click(10, 10);
    expect(h.points).toHaveLength(0);
    expect(h.misses).toEqual([SCAN_PICK_MISS]);
  });

  it('does not start while another tool takes clicks', () => {
    const h = harness();
    h.viewer.toolActive = true;
    expect(h.pick.begin()).toBe(SCAN_PICK_TOOL_BUSY);
    expect(h.pick.active).toBe(false);
    expect(h.canvas.count()).toBe(0);
  });

  it('stops, without picking, when another tool turns on mid-pick', () => {
    const h = harness();
    h.pick.begin();
    h.viewer.toolActive = true;
    h.click(10, 10);
    expect(h.points).toHaveLength(0);
    expect(h.ndc).toHaveLength(0);
    expect(h.stops).toEqual([SCAN_PICK_STOPPED]);
    expect(h.pick.active).toBe(false);
    expect(h.canvas.count()).toBe(0);
  });

  it('cancel removes its listeners and is idempotent', () => {
    const h = harness();
    h.pick.begin();
    expect(h.canvas.count()).toBe(2);
    h.pick.cancel();
    h.pick.cancel();
    expect(h.canvas.count()).toBe(0);
    h.click(10, 10);
    expect(h.points).toHaveLength(0);
  });
});
