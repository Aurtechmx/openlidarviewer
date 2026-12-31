/**
 * planFromLines.ts: the floor-plan model of a rectilinear interior, built from
 * the straight walls and openings of planLines.ts.
 *
 * The plan is drawn in the building's own directions, so its walls run square
 * to the page. `turnedRad` says how far that is from the scan's axes.
 */

import { floorCandidates, planLines, surfaceNearZero, type AngledWall, type PlanLines, type PlanWall } from './planLines';
import { detectRooms, type RoomRegion } from './roomDetect';
import type { OccupancyGrid } from './occupancyGrid';
import type { Ring } from './vectorize';
import type { WallSlice } from './wallSlice';
import type { FloorPlanModel, FloorPlanNote } from './extractFloorPlan';

/** Share of the wall-height points the fitted walls must hold. */
const MIN_EXPLAINED = 0.6;
/** A higher surface that carries rooms of about the same area is their floor: the lower one is ground beneath it. */
const SAME_ROOMS = 0.9;
const MIN_WALLS = 4;
const MIN_WALL_LENGTH_M = 8;
const FLOOR_BAND_M = 0.15;
const ROOM_CELL_M = 0.025;
const MIN_ROOM_M2 = 1.5;
/** Share of a room's area that must hold floor returns. */
const MIN_ROOM_FLOOR = 0.4;
/** Steps of one wall that is out of square: at most this far apart across it, and less than a doorway along it. */
const JOG_M = 0.15;
const JOG_GAP_M = 0.5;
/** A side of a room lies on a wall face when it is this near. */
const AT_FACE_M = 0.1;
/** A room with a side stepping further than this across has no one width or depth. */
const OUT_OF_SQUARE_M = 0.1;
/** A room is a rectangle when it fills this much of its box. */
const RECTANGLE_FILL = 0.96;

interface WallStep {
  readonly axis: 0 | 1;
  readonly from: number;
  readonly to: number;
  readonly low: number;
  readonly high: number;
  readonly shiftM: number;
}

/** A wall slightly out of square is a stair of runs. Each step, as a strip that closes its gap for the rooms. */
function wallSteps(walls: readonly PlanWall[]): WallStep[] {
  return walls.flatMap((a) => walls.flatMap((b) => {
    if (a === b || a.axis !== b.axis || Math.abs(b.from - a.to) > JOG_GAP_M) return [];
    const across = Math.max(a.low, b.low) - Math.min(a.high, b.high);
    if (across <= 0 || across > JOG_M) return [];
    return [{
      axis: a.axis, from: Math.min(a.to, b.from) - ROOM_CELL_M, to: Math.max(a.to, b.from) + ROOM_CELL_M,
      low: Math.min(a.low, b.low), high: Math.max(a.high, b.high), shiftM: Math.abs(a.low - b.low),
    }];
  }));
}

/** Whether the steps along one side of this box add up to more than {@link OUT_OF_SQUARE_M}. */
function outOfSquare(steps: readonly WallStep[], [x0, x1, y0, y1]: readonly number[]): boolean {
  const near = 2 * JOG_M;
  const sides = [0, 0, 0, 0];
  for (const w of steps) {
    const [a0, a1, c0, c1] = w.axis === 0 ? [x0, x1, y0, y1] : [y0, y1, x0, x1];
    const mid = (w.low + w.high) / 2;
    if (w.to < a0 || w.from > a1 || mid < c0 - near || mid > c1 + near) continue;
    sides[2 * w.axis + (mid > (c0 + c1) / 2 ? 1 : 0)] += w.shiftM;
  }
  return sides.some((shift) => shift > OUT_OF_SQUARE_M);
}

const rectangle = (w: { axis: 0 | 1; from: number; to: number; low: number; high: number }): Ring =>
  w.axis === 0
    ? [[w.from, w.low], [w.to, w.low], [w.to, w.high], [w.from, w.high]]
    : [[w.low, w.from], [w.high, w.from], [w.high, w.to], [w.low, w.to]];

function wallGrid({ walls, angled }: PlanLines, bbox: readonly [number, number, number, number]): OccupancyGrid {
  const margin = 3 * ROOM_CELL_M;
  const originX = bbox[0] - margin;
  const originY = bbox[1] - margin;
  const cols = Math.ceil((bbox[2] - originX + margin) / ROOM_CELL_M);
  const rows = Math.ceil((bbox[3] - originY + margin) / ROOM_CELL_M);
  const mask = new Uint8Array(cols * rows);
  for (const w of [...walls, ...wallSteps(walls)]) {
    const [[x0, y0], , [x1, y1]] = rectangle(w);
    const c0 = Math.floor((x0 - originX) / ROOM_CELL_M);
    const c1 = Math.max(c0 + 1, Math.ceil((x1 - originX) / ROOM_CELL_M));
    const r0 = Math.floor((y0 - originY) / ROOM_CELL_M);
    const r1 = Math.max(r0 + 1, Math.ceil((y1 - originY) / ROOM_CELL_M));
    for (let r = r0; r < r1; r++) mask.fill(1, r * cols + c0, r * cols + c1);
  }
  // Along and across each angled strip in half cells, so no cell under it is missed.
  for (const { ring: [a, b, , d] } of angled) {
    const steps = (p: readonly [number, number]): number => Math.ceil((2 * Math.hypot(p[0] - a[0], p[1] - a[1])) / ROOM_CELL_M);
    const n = steps(b); const m = steps(d);
    for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
      const x = a[0] + ((b[0] - a[0]) * i) / n + ((d[0] - a[0]) * j) / m;
      const y = a[1] + ((b[1] - a[1]) * i) / n + ((d[1] - a[1]) * j) / m;
      const col = Math.floor((x - originX) / ROOM_CELL_M);
      const row = Math.floor((y - originY) / ROOM_CELL_M);
      if (col >= 0 && col < cols && row >= 0 && row < rows) mask[row * cols + col] = 1;
    }
  }
  return { mask, cols, rows, cellX: ROOM_CELL_M, cellY: ROOM_CELL_M, originX, originY, threshold: 1 };
}

const inside = (x: number, y: number, ring: Ring): boolean => {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
  }
  return odd;
};

/** Rooms with a scanned floor. A closed outline round an unscanned space is left out. */
function scannedRooms(lines: PlanLines, grid: OccupancyGrid, fx: Float64Array, fy: Float64Array): RoomRegion[] {
  const CELL = 0.2;
  const cells = new Map<string, readonly [number, number]>();
  for (let i = 0; i < fx.length; i++) {
    const c = Math.floor(fx[i] / CELL);
    const r = Math.floor(fy[i] / CELL);
    cells.set(`${c},${r}`, [(c + 0.5) * CELL, (r + 0.5) * CELL]);
  }
  const floor = [...cells.values()];
  const faces = (axis: 0 | 1): number[] => lines.walls.filter((w) => w.axis === axis).flatMap((w) => [w.low, w.high]);
  const across = [faces(1), faces(0)];
  /** The nearest wall face, or NaN when none is at the side: the room then gets no width and depth. */
  const toFace = (v: number, set: readonly number[]): number => {
    const face = set.reduce((best, f) => (Math.abs(f - v) < Math.abs(best - v) ? f : best), Infinity);
    return Math.abs(face - v) <= AT_FACE_M ? face : Number.NaN;
  };
  const steps = wallSteps(lines.walls);
  return detectRooms(grid, [], null, { minRoomAreaM2: MIN_ROOM_M2 }).rooms.flatMap((room) => {
    const seen = floor.filter(([x, y]) => inside(x, y, room.ring)).length * CELL * CELL;
    if (seen < MIN_ROOM_FLOOR * room.areaM2) return [];
    const xs = room.ring.map((p) => p[0]);
    const ys = room.ring.map((p) => p[1]);
    const box = [toFace(Math.min(...xs), across[0]), toFace(Math.max(...xs), across[0]), toFace(Math.min(...ys), across[1]), toFace(Math.max(...ys), across[1])];
    const w = box[1] - box[0];
    const d = box[3] - box[2];
    const square = room.areaM2 >= RECTANGLE_FILL * w * d && !outOfSquare(steps, box);
    return [square ? { ...room, areaM2: w * d, sizeM: [w, d] as const } : room];
  });
}

/**
 * Extent of the walls along one page axis, 0 across and 1 up. A wall scanned
 * from one side counts to its scanned face: the strip behind it is only drawn.
 */
function measuredSpan(walls: readonly PlanWall[], angled: readonly AngledWall[], axis: 0 | 1): number {
  const crossing = walls.filter((w) => w.axis !== axis);
  const drawn = crossing.filter((w) => !w.bothFaces);
  const scanned = (at: number): number => drawn.find((w) => at >= w.low - 1e-6 && at <= w.high + 1e-6)?.face ?? at;
  const ends = [
    ...crossing.flatMap((w) => (w.bothFaces ? [w.low, w.high] : [w.face])),
    ...walls.filter((w) => w.axis === axis).flatMap((w) => [scanned(w.from), scanned(w.to)]),
    ...angled.flatMap((w) => w.face.map((p) => p[axis])),
  ];
  return ends.reduce((a, b) => Math.max(a, b), -Infinity) - ends.reduce((a, b) => Math.min(a, b), Infinity);
}

interface Candidate {
  readonly lines: PlanLines;
  readonly floorM: number;
  readonly wallRings: readonly Ring[];
  readonly bbox: readonly [number, number, number, number];
  readonly fx: Float64Array;
  readonly fy: Float64Array;
  readonly found: readonly RoomRegion[];
  /** Share of the wall points held, times the scanned room area. */
  readonly score: number;
}

/** The plan of the storey whose floor lies `floorM` above the lowest surface. */
function candidateAt(slice: WallSlice, floorM: number): Candidate | null {
  const lines = planLines(slice.allXs, slice.allYs, slice.allHeights.map((h) => h - floorM));
  if (!lines || lines.explained < MIN_EXPLAINED || lines.walls.length + lines.angled.length < MIN_WALLS) return null;
  const angledM = lines.angled.reduce((sum, { face: [a, b] }) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
  if (lines.walls.reduce((sum, w) => sum + w.to - w.from, angledM) < MIN_WALL_LENGTH_M) return null;
  const wallRings = [...lines.walls.map(rectangle), ...lines.angled.map((w) => w.ring.map(([x, y]): [number, number] => [x, y]))];
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const ring of wallRings) for (const [x, y] of ring) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const bbox = [x0, y0, x1, y1] as const;
  const c = Math.cos(lines.thetaRad);
  const s = Math.sin(lines.thetaRad);
  const onFloor: number[] = [];
  slice.allHeights.forEach((h, i) => { if (Math.abs(h - floorM) <= FLOOR_BAND_M) onFloor.push(i); });
  const fx = Float64Array.from(onFloor, (i) => c * slice.allXs[i] + s * slice.allYs[i]);
  const fy = Float64Array.from(onFloor, (i) => -s * slice.allXs[i] + c * slice.allYs[i]);
  const found = scannedRooms(lines, wallGrid(lines, bbox), fx, fy);
  const roomsM2 = found.reduce((sum, room) => sum + room.areaM2, 0);
  return { lines, floorM, wallRings, bbox, fx, fy, found, score: lines.explained * (1 + roomsM2) };
}

/** The plan, or null when straight walls in two directions do not describe the scan. */
export function planFromLines(
  slice: WallSlice,
  floorArea: (xs: Float64Array, ys: Float64Array) => number | null,
  closing: { readonly suitability: string },
): FloorPlanModel | null {
  let best: Candidate | null = null;
  const ground = slice.floorBasis === 'histogram' ? 0 : surfaceNearZero(slice.allHeights);
  if (ground === null) return null;
  for (const at of floorCandidates(slice.allHeights).map((h) => h + ground)) {
    const tried = candidateAt(slice, at);
    if (tried && (!best || (tried.found.length > 0 && tried.score > SAME_ROOMS * best.score))) best = tried;
  }
  if (!best) return null;
  const { lines, floorM, wallRings, bbox, fx, fy, found } = best;
  const both = lines.walls.filter((w) => w.bothFaces).map((w) => w.high - w.low).sort((a, b) => a - b);
  const runs = lines.walls.length + lines.angled.length;
  const oneFace = [...lines.walls, ...lines.angled].filter((w) => !w.bothFaces).length;
  const doors = lines.openings.filter((o) => o.kind === 'door').length;
  const windows = lines.openings.length - doors;

  const reasons: string[] = [];
  const notes: FloorPlanNote[] = [];
  const say = (text: string, note: FloorPlanNote): void => { reasons.push(text); notes.push(note); };
  const residualMm = Math.max(1, Math.round(lines.residualM * 1000));
  say(
    `Walls fitted as straight lines to the points ${lines.bandLowM.toFixed(1)}–${lines.bandHighM.toFixed(1)} m above the floor, over most furniture. Half of the wall points lie within ${residualMm} mm of their line.`,
    { code: 'line-walls', low: lines.bandLowM, high: lines.bandHighM, residualMm },
  );
  if (floorM > ground) {
    say(
      `The floor of this plan lies ${(floorM - ground).toFixed(1)} m above the lowest surface in the scan.`,
      { code: 'line-floor', above: floorM - ground },
    );
  }
  if (oneFace > 0) {
    say(
      `${oneFace} of ${runs} wall runs were scanned from one side only. They are drawn thin, behind the scanned face, and their thickness is unknown.`,
      { code: 'line-one-face', count: oneFace, of: runs },
    );
  }
  say(
    `Openings read from the wall faces: ${doors} to the floor (doors, passages or full-height glazing) and ${windows} above a sill (windows). A closed door flush with its wall reads as wall.`,
    { code: 'line-openings', doors, windows },
  );
  if (lines.angled.length > 0) {
    say(
      `Wall runs at another angle: ${lines.angled.length}. Openings are not looked for in them.`,
      { code: 'line-angled', count: lines.angled.length },
    );
  }
  const offPct = Math.round(100 * (1 - lines.explained));
  if (offPct >= 5) {
    say(
      `${offPct}% of the points at that height lie off the drawn walls: tall furniture, curved walls or clutter. The plan leaves them out.`,
      { code: 'line-rest', pct: offPct },
    );
  }
  if (found.length === 0) {
    say(
      'No room is closed on all sides by scanned walls, so the sheet gives no room areas.',
      { code: 'line-no-rooms' },
    );
  }
  if (slice.clippedCount > 0) {
    say(
      `${slice.clippedCount.toLocaleString('en-US')} stray return(s) outside the dense footprint were excluded as outliers.`,
      { code: 'stray', count: slice.clippedCount },
    );
  }
  say(closing.suitability, { code: 'suitability' });

  return {
    wallRings,
    wallRingObservedFrac: wallRings.map(() => 1),
    floorRings: found.map((room) => room.ring),
    contentRings: [],
    contentsCount: 0,
    doorways: [],
    unknownGaps: [],
    openings: lines.openings.map((o) => ({ ring: rectangle(o), axis: o.axis, kind: o.kind, open: o.open })),
    turnedRad: lines.thetaRad,
    rooms: found,
    roomSegmentation: found.length > 0 ? 'rooms' : 'unsegmented',
    openSpaceAreaM2: 0,
    fromWallGraph: false,
    wallGraphNodeCount: 0,
    wallGraphEdgeCount: 0,
    wallThicknessM: both.length > 0 ? both[both.length >> 1] : null,
    thicknessNormalized: false,
    widthM: measuredSpan(lines.walls, lines.angled, 0),
    depthM: measuredSpan(lines.walls, lines.angled, 1),
    bbox,
    cellSizeM: ROOM_CELL_M,
    floorAreaM2: floorArea(fx, fy),
    usedWallBand: true,
    floorBasis: 'histogram',
    bandBasis: 'adaptive',
    bandLowUsedM: lines.bandLowM,
    bandHighUsedM: lines.bandHighM,
    clippedCount: slice.clippedCount,
    clipBbox: slice.clipBbox,
    snappedToAxes: true,
    reasons,
    notes,
  };
}
