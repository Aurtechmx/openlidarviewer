/**
 * planFromLines.ts: the floor-plan model of a rectilinear interior, built from
 * the straight walls and openings of planLines.ts.
 *
 * The plan is drawn in the building's own directions, so its walls run square
 * to the page. `turnedRad` says how far that is from the scan's axes.
 */

import { FLOOR_STEP_M, floorCandidates, planLines, surfaceNearZero, type AngledWall, type PlanLines, type PlanOpening, type PlanWall } from './planLines';
import { detectRooms, type RoomRegion } from './roomDetect';
import type { OccupancyGrid } from './occupancyGrid';
import type { Ring } from './vectorize';
import type { WallSlice } from './wallSlice';
import type { FloorPlanModel, FloorPlanNote } from './extractFloorPlan';

/** Share of the wall-height points the fitted walls must hold. */
const MIN_EXPLAINED = 0.6;
/** A higher surface that carries rooms of about the same area is their floor: the lower one is ground beneath it. */
const SAME_ROOMS = 0.9;
/** Rooms that hold less than this share of the scanned floor get a note about the rest. */
const FULL_COVER = 0.9;
const MIN_WALLS = 4;
const MIN_WALL_LENGTH_M = 8;
const FLOOR_BAND_M = 0.15;
const FLOOR_BIN_M = 0.05;
const FLOOR_CELL_M = 0.2;
/** A room's outline runs up to this far inside its wall faces. */
const OUTLINE_IN_M = 0.04;
/** With fewer floor returns than this the floor was hardly scanned, and the cells stay small. */
const MIN_SPREAD_POINTS = 2000;
const ROOM_CELL_M = 0.025;
/** A larger building gets coarser room cells, so its grid stays within this many. */
const MAX_ROOM_CELLS = 9e6;
const MIN_ROOM_M2 = 1.5;
/** Share of a room's area that must hold floor returns. */
const MIN_ROOM_FLOOR = 0.4;
/** A closed space without a scanned floor is named when it is at least this large. Smaller ones are ducts and closets. */
const BARE_M2 = 4;
/** Steps of one wall that is out of square: at most this far apart across it, and less than a doorway along it. */
const JOG_M = 0.15;
const JOG_GAP_M = 0.5;
/** Two runs of one wall show the same face when their faces are this near. */
const SAME_FACE_M = 0.03;
/** Faces nearer than this are the two sides of one thick wall, and no space lies between them. */
const THICK_WALL_M = 0.7;
/** An open space counts behind a wall when its floor was scanned along at least this much of it. */
const OPEN_SPACE_M = 1;
/** A side of a room lies on a wall face when it is this near. */
const AT_FACE_M = 0.1;
/** A room with a side stepping further than this across has no one width or depth. */
const OUT_OF_SQUARE_M = 0.1;
/** A room is a rectangle when it fills this much of its box, and misses at most this many cells along its sides. */
const RECTANGLE_FILL = 0.96;
const RECTANGLE_CELLS = 1.5;

interface WallStep {
  readonly axis: 0 | 1;
  readonly from: number;
  readonly to: number;
  readonly low: number;
  readonly high: number;
  /** How far the lower and the upper face move at the step. */
  readonly shiftM: readonly [number, number];
  /** The two runs leave a gap between them. */
  readonly gap: boolean;
}

/** A wall slightly out of square is a stair of runs. Each step, as a strip across both runs. */
function wallSteps(walls: readonly PlanWall[], cellM = ROOM_CELL_M): WallStep[] {
  return walls.flatMap((a) => walls.flatMap((b) => {
    if (a === b || a.axis !== b.axis || Math.abs(b.from - a.to) > JOG_GAP_M) return [];
    const across = Math.max(a.low, b.low) - Math.min(a.high, b.high);
    const shiftM = [Math.abs(a.low - b.low), Math.abs(a.high - b.high)] as const;
    if (across > JOG_M || (across <= 0 && Math.max(...shiftM) > JOG_M)) return [];
    return [{
      axis: a.axis, from: Math.min(a.to, b.from) - cellM, to: Math.max(a.to, b.from) + cellM,
      low: Math.min(a.low, b.low), high: Math.max(a.high, b.high), shiftM, gap: across > 0,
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
    const upper = mid > (c0 + c1) / 2;
    sides[2 * w.axis + (upper ? 1 : 0)] += w.shiftM[upper ? 0 : 1];
  }
  return sides.some((shift) => shift > OUT_OF_SQUARE_M);
}

const rectangle = (w: { axis: 0 | 1; from: number; to: number; low: number; high: number }): Ring =>
  w.axis === 0
    ? [[w.from, w.low], [w.to, w.low], [w.to, w.high], [w.from, w.high]]
    : [[w.low, w.from], [w.high, w.from], [w.high, w.to], [w.low, w.to]];

/** Cell size of the room grid: larger for a building that would need more than `MAX_ROOM_CELLS`. */
export function roomCellM(widthM: number, depthM: number): number {
  return Math.max(ROOM_CELL_M, Math.sqrt((widthM * depthM) / MAX_ROOM_CELLS));
}

function wallGrid({ walls, angled }: PlanLines, bbox: readonly [number, number, number, number]): OccupancyGrid {
  const cell = roomCellM(bbox[2] - bbox[0], bbox[3] - bbox[1]);
  const margin = 3 * cell;
  const originX = bbox[0] - margin;
  const originY = bbox[1] - margin;
  const cols = Math.ceil((bbox[2] - originX + margin) / cell);
  const rows = Math.ceil((bbox[3] - originY + margin) / cell);
  const mask = new Uint8Array(cols * rows);
  for (const w of [...walls, ...wallSteps(walls, cell).filter((s) => s.gap)]) {
    const [[x0, y0], , [x1, y1]] = rectangle(w);
    const c0 = Math.floor((x0 - originX) / cell);
    const c1 = Math.max(c0 + 1, Math.ceil((x1 - originX) / cell));
    const r0 = Math.floor((y0 - originY) / cell);
    const r1 = Math.max(r0 + 1, Math.ceil((y1 - originY) / cell));
    for (let r = r0; r < r1; r++) mask.fill(1, r * cols + c0, r * cols + c1);
  }
  const mark = (x: number, y: number): void => {
    const col = Math.floor((x - originX) / cell);
    const row = Math.floor((y - originY) / cell);
    if (col >= 0 && col < cols && row >= 0 && row < rows) mask[row * cols + col] = 1;
  };
  // Each convex angled strip in fans of half cells from its first corner, so no cell under it is missed.
  for (const { ring: [a, ...rest] } of angled) for (let k = 1; k < rest.length; k++) {
    const [b, d] = [rest[k - 1], rest[k]];
    const n = Math.max(1, Math.ceil((2 * Math.hypot(d[0] - b[0], d[1] - b[1])) / cell));
    for (let i = 0; i <= n; i++) {
      const x = b[0] + ((d[0] - b[0]) * i) / n; const y = b[1] + ((d[1] - b[1]) * i) / n;
      const m = Math.max(1, Math.ceil((2 * Math.hypot(x - a[0], y - a[1])) / cell));
      for (let j = 0; j <= m; j++) mark(a[0] + ((x - a[0]) * j) / m, a[1] + ((y - a[1]) * j) / m);
    }
  }
  return { mask, cols, rows, cellX: cell, cellY: cell, originX, originY, threshold: 1 };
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

/**
 * The listed rooms that end at a wall whose own face was not scanned, or may
 * not have been. One face does not show which space it belongs to, or how thick
 * the wall is, so such a room can end a wall's thickness further in. That holds
 * when the other side is a closed space of any size, or an open one with
 * scanned floor along half the wall and {@link OPEN_SPACE_M} of it. Floor at an
 * open door or window is seen through it and says nothing about the wall beside
 * it. A wall with nothing scanned behind it leaves the room as measured.
 */
function besideOneFace({ walls, angled, openings }: PlanLines, spaces: readonly RoomRegion[], listed: ReadonlySet<RoomRegion>, grid: OccupancyGrid, hasFloor: (x: number, y: number) => boolean, floorCell: number): ReadonlySet<RoomRegion> {
  const found = new Set<RoomRegion>();
  const cell = grid.cellX;
  /** The side of a one-face run that the face belongs to, when a wall with both faces continues it. Side 0 lies to the right of the run's direction. */
  const ownSide = (w: PlanWall): 0 | 1 | null => {
    const off = (t: PlanWall): number => Math.min(Math.abs(t.low - w.face), Math.abs(t.high - w.face));
    const next = walls.find((t) => t.bothFaces && t.axis === w.axis && t.from - w.to <= JOG_GAP_M && w.from - t.to <= JOG_GAP_M && off(t) <= SAME_FACE_M);
    if (!next) return null;
    const upper = Math.abs(next.high - w.face) < Math.abs(next.low - w.face);
    return upper === (w.axis === 0) ? 1 : 0;
  };
  const strips: readonly { readonly face: AngledWall['face']; readonly ring: AngledWall['ring']; readonly own: 0 | 1 | null; readonly seenThrough: readonly PlanOpening[] }[] = [
    ...walls.filter((w) => !w.bothFaces).map((w) => ({
      face: w.axis === 0 ? [[w.from, w.face], [w.to, w.face]] as const : [[w.face, w.from], [w.face, w.to]] as const,
      ring: rectangle(w),
      own: ownSide(w),
      seenThrough: openings.filter((o) => o.open && o.axis === w.axis && o.low <= w.high + SAME_FACE_M && o.high >= w.low - SAME_FACE_M),
    })),
    ...angled.filter((w) => !w.bothFaces).map((w) => ({ ...w, own: null, seenThrough: [] })),
  ];
  const isWall = (x: number, y: number): boolean => {
    const col = Math.floor((x - grid.originX) / cell);
    const row = Math.floor((y - grid.originY) / cell);
    return col >= 0 && col < grid.cols && row >= 0 && row < grid.rows && grid.mask[row * grid.cols + col] === 1;
  };
  const wallGaps = Array.from({ length: Math.ceil(THICK_WALL_M / cell) }, (_, k) => (k + 2) * cell);
  for (const { face: [a, b], ring, own, seenThrough } of strips) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const across = ring.map(([x, y]) => (y - a[1]) * ux - (x - a[0]) * uy);
    const edges = [Math.min(...across), Math.max(...across)] as const;
    /** What `test` gives first at `along` the wall, at these distances from the strip on one side. */
    const beyond = <T>(along: number, side: 0 | 1, gaps: readonly number[], test: (x: number, y: number) => T | undefined): T | undefined => {
      for (const gap of gaps) {
        const v = edges[side] + (side === 0 ? -gap : gap);
        const hit = test(a[0] + along * ux - v * uy, a[1] + along * uy + v * ux);
        if (hit) return hit;
      }
      return undefined;
    };
    const spaceAt = (along: number, side: 0 | 1): RoomRegion | undefined =>
      beyond(along, side, [1.5 * cell, 3 * cell], (x, y) => spaces.find((r) => inside(x, y, r.ring)));
    /** Per room: the steps of wall beside it, those of them with floor behind, and all steps with floor behind, openings included. */
    const open = new Map<RoomRegion, { wall: number; backed: number; floor: number }>();
    const steps = Math.ceil(length / Math.max(cell, FLOOR_CELL_M));
    for (let i = 0; i < steps; i++) {
      const along = (length * (i + 0.5)) / steps;
      const at = [spaceAt(along, 0), spaceAt(along, 1)] as const;
      if (at[0] === at[1]) continue;
      const place = a[0] * ux + a[1] * uy + along;
      const opening = seenThrough.some((o) => place >= o.from && place <= o.to);
      for (const side of [0, 1] as const) {
        const room = at[side];
        const back = side === 0 ? 1 : 0;
        const other = at[back];
        if (!room || side === own || !listed.has(room)) continue;
        if (other && listed.has(other)) { found.add(room); continue; }
        // A second wall face close behind this one: both faces of a thick wall were scanned.
        const thick = beyond(along, back, wallGaps, isWall);
        if (other && !thick) { found.add(room); continue; }
        const count = open.get(room) ?? { wall: 0, backed: 0, floor: 0 };
        // From one floor cell away, past the cells that hold the foot of the wall itself.
        const floor = !thick && beyond(along, back, [floorCell, 2 * floorCell], hasFloor) === true;
        if (floor) count.floor++;
        if (!opening) { count.wall++; if (floor) count.backed++; }
        open.set(room, count);
      }
    }
    for (const [room, { wall, backed, floor }] of open) {
      if (wall > 0 && 2 * backed >= wall && floor * (length / steps) >= OPEN_SPACE_M) found.add(room);
    }
  }
  return found;
}

/** Returns near the main floor, in plan metres, with their height above it. */
interface FloorPoints { readonly x: Float64Array; readonly y: Float64Array; readonly h: Float64Array }

/** The rooms of a plan, the share of the scanned floor they hold, and the areas of closed spaces with too little scanned floor. */
interface ScannedRooms { readonly rooms: readonly RoomRegion[]; readonly floorShare: number; readonly bare: readonly number[] }

/** Rooms with a scanned floor, each at its own height. A closed outline round an unscanned space is left out. */
function scannedRooms(lines: PlanLines, grid: OccupancyGrid, near: FloorPoints): ScannedRooms {
  // The sample is spread thin over a very large floor, so its cells are larger.
  const spread = Math.sqrt((3 * grid.cols * grid.rows * grid.cellX * grid.cellY) / near.x.length);
  const CELL = near.x.length >= MIN_SPREAD_POINTS ? Math.max(FLOOR_CELL_M, spread) : FLOOR_CELL_M;
  const BINS = Math.round((2 * FLOOR_STEP_M) / FLOOR_BIN_M);
  const BAND = Math.round((2 * FLOOR_BAND_M) / FLOOR_BIN_M);
  // One bit per height bin that holds a return in the cell.
  const cells = new Map<string, { x: number; y: number; bins: number }>();
  for (let i = 0; i < near.x.length; i++) {
    const c = Math.floor(near.x[i] / CELL);
    const r = Math.floor(near.y[i] / CELL);
    const bin = Math.min(BINS - 1, Math.max(0, Math.floor((near.h[i] + FLOOR_STEP_M) / FLOOR_BIN_M)));
    const cell = cells.get(`${c},${r}`);
    if (cell) cell.bins |= 1 << bin;
    else cells.set(`${c},${r}`, { x: (c + 0.5) * CELL, y: (r + 0.5) * CELL, bins: 1 << bin });
  }
  const floor = [...cells.values()];
  /** The most cells of a room that hold returns within one floor's thickness. */
  const floorCells = (ring: Ring): number => {
    const own = floor.filter((c) => inside(c.x, c.y, ring));
    return Array.from({ length: BINS - BAND + 1 }, (_, b) => ((1 << BAND) - 1) << b)
      .reduce((most, band) => Math.max(most, own.filter((c) => (c.bins & band) !== 0).length), 0);
  };
  const atFace = Math.max(AT_FACE_M, 2.5 * grid.cellX);
  // The strip behind a wall scanned from one side is only drawn, so its back is no face to measure to.
  const faces = (axis: 0 | 1): number[] => lines.walls.filter((w) => w.axis === axis)
    .flatMap((w) => w.bothFaces ? [w.low, w.high] : [w.face]);
  const across = [faces(1), faces(0)];
  /** The nearest wall face, or NaN when none is at the side: the room then gets no width and depth. */
  const toFace = (v: number, set: readonly number[]): number => {
    const face = set.reduce((best, f) => (Math.abs(f - v) < Math.abs(best - v) ? f : best), Infinity);
    return Math.abs(face - v) <= atFace ? face : Number.NaN;
  };
  const steps = wallSteps(lines.walls);
  const bare: number[] = [];
  const spaces = detectRooms(grid, [], null, { minRoomAreaM2: 0, maxRooms: Infinity }).rooms;
  const regions = spaces.flatMap((room) => {
    if (room.areaM2 < MIN_ROOM_M2) return [];
    if (floorCells(room.ring) * CELL * CELL < MIN_ROOM_FLOOR * room.areaM2) { bare.push(room.areaM2); return []; }
    return [room];
  });
  const unsure = besideOneFace(lines, spaces, new Set(regions), grid, (x, y) => cells.has(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`), CELL);
  const rooms: RoomRegion[] = regions.map((room) => {
    const xs = room.ring.map((p) => p[0]);
    const ys = room.ring.map((p) => p[1]);
    const box = [toFace(Math.min(...xs), across[0]), toFace(Math.max(...xs), across[0]), toFace(Math.min(...ys), across[1]), toFace(Math.max(...ys), across[1])];
    const w = box[1] - box[0];
    const d = box[3] - box[2];
    const missing = w * d - room.areaM2;
    const square = missing <= Math.min((1 - RECTANGLE_FILL) * w * d, RECTANGLE_CELLS * grid.cellX * 2 * (w + d)) && !outOfSquare(steps, box);
    if (unsure.has(room)) return { ...room, areaM2: square ? w * d : room.areaM2, uncertainDivider: true };
    return square ? { ...room, areaM2: w * d, sizeM: [w, d] } : room;
  });
  // A cell that holds the foot of a wall belongs to the room beside it. Its centre lies up to this far outside.
  const beside = CELL / 2 + OUTLINE_IN_M;
  const shifts = [0, -beside, beside];
  const inRoom = (x: number, y: number): boolean => rooms.some(({ ring }) => shifts.some((dx) => shifts.some((dy) => inside(x + dx, y + dy, ring))));
  const low = Math.round((FLOOR_STEP_M - FLOOR_BAND_M) / FLOOR_BIN_M);
  const onFloor = floor.filter((c) => (c.bins & (((1 << BAND) - 1) << low)) !== 0);
  return { rooms, bare, floorShare: onFloor.length > 0 ? onFloor.filter((c) => inRoom(c.x, c.y)).length / onFloor.length : 1 };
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
  readonly floorShare: number;
  readonly bare: readonly number[];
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
  const low: number[] = [];
  slice.allHeights.forEach((h, i) => { if (Math.abs(h - floorM) <= FLOOR_STEP_M) low.push(i); });
  const near: FloorPoints = {
    x: Float64Array.from(low, (i) => c * slice.allXs[i] + s * slice.allYs[i]),
    y: Float64Array.from(low, (i) => -s * slice.allXs[i] + c * slice.allYs[i]),
    h: Float64Array.from(low, (i) => slice.allHeights[i] - floorM),
  };
  const onFloor = (_: number, i: number): boolean => Math.abs(near.h[i]) <= FLOOR_BAND_M;
  const fx = near.x.filter(onFloor);
  const fy = near.y.filter(onFloor);
  const { rooms: found, floorShare, bare } = scannedRooms(lines, wallGrid(lines, bbox), near);
  const roomsM2 = found.reduce((sum, room) => sum + room.areaM2, 0);
  return { lines, floorM, wallRings, bbox, fx, fy, found, floorShare, bare, score: lines.explained * (1 + roomsM2) };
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
  for (const at of floorCandidates(slice.allHeights.map((h) => h - ground)).map((h) => h + ground)) {
    const tried = candidateAt(slice, at);
    if (tried && (!best || (tried.found.length > 0 && tried.score > SAME_ROOMS * best.score))) best = tried;
  }
  if (!best) return null;
  const { lines, floorM, wallRings, bbox, fx, fy, found, floorShare, bare } = best;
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
      `${oneFace} of ${runs} wall runs show one face only. They are drawn thin, behind that face, and their thickness is unknown.`,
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
  if (found.length === 0 && !bare.some((m2) => m2 >= BARE_M2)) {
    say(
      'No room is closed on all sides by scanned walls, so the sheet gives no room areas.',
      { code: 'line-no-rooms' },
    );
  }
  if (found.length > 0 && floorShare < FULL_COVER) {
    const pct = Math.round(100 * floorShare);
    say(
      `The listed rooms hold about ${pct}% of the scanned floor. The rest lies outside or in spaces that scanned walls do not close.`,
      { code: 'line-coverage', pct },
    );
  }
  const bareM2 = bare.filter((m2) => m2 >= BARE_M2).reduce((sum, m2) => sum + m2, 0);
  if (bareM2 > 0) {
    say(
      `Closed spaces with little or no scanned floor are drawn without a room number: about ${bareM2.toFixed(0)} m² in all.`,
      { code: 'line-bare', area: bareM2 },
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
    wallRingObservedFrac: [],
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
