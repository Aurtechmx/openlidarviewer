/**
 * surveyDrawing.ts: a searched area and the tiles listed for it as the paths of
 * a small drawing, north up, with the places of the area no listed tile lies
 * over.
 *
 * What is drawn is bounded: outlines are cut to the frame, and vertices closer
 * together than a step are left out, with the step doubled until all of them
 * fit {@link MAX_DRAWN_VERTICES}. The search for gaps and
 * {@link SurveyDrawing.at} read the outlines as stated.
 *
 * A tile without a usable outline is drawn by its extent. Longitude is scaled
 * by the cosine of the middle latitude; the area does not cross 180 degrees.
 *
 * Pure: no DOM, no network.
 */
import { itemCoverage } from './planetaryComputer';
import type { SurveyArea, SurveyMatch } from './surveyAreaSearch';

type Point = readonly [number, number];
type Ring = readonly Point[];
/** `[minX, minY, maxX, maxY]`. */
type Box = readonly [number, number, number, number];

/** Vertices drawn for all tiles together, and for the area. */
export const MAX_DRAWN_VERTICES = 12_000;
/** Tiles drawn; the search reads 1,000 records at most. */
export const MAX_DRAWN_TILES = 1000;
/** Longer side of the frame, in drawing units, and the least shorter one. */
const FRAME = 1000, LEAST = 300;
/** Smallest distance between drawn vertices, in drawing units. */
const STEP = 0.5;
/** Tiles are shown this far out of the area, as a share of its longer side. */
const AROUND = 0.6;
const PLACES = [['north-west', 'north', 'north-east'], ['west', 'middle', 'east'], ['south-west', 'south', 'south-east']] as const;

export interface TileShape {
  /** One path per part, holes included, for even-odd filling. */
  readonly paths: readonly string[];
  /** The tile states no usable outline, so its extent is drawn. */
  readonly extentOnly: boolean;
}

export interface SurveyDrawing {
  readonly width: number;
  readonly height: number;
  readonly outline: string;
  /** In the order of the matches given. */
  readonly tiles: readonly TileShape[];
  /** The tiles from the largest extent to the smallest, so that a small one is drawn on top. */
  readonly order: readonly number[];
  /** Matches past {@link MAX_DRAWN_TILES}. */
  readonly left: number;
  /** Outlines are drawn coarser than {@link STEP}. */
  readonly simplified: boolean;
  /** Smallest distance between the drawn vertices of a tile. */
  readonly step: number;
  /** Parts of the area with a place under no listed tile. */
  readonly gaps: readonly string[];
  /** Parts of the area with a place only an extent reaches. */
  readonly unsure: readonly string[];
  /** Places of the area that were looked at. */
  readonly checked: number;
  /** Longitude and latitude to drawing units. */
  place(lon: number, lat: number): [number, number];
  /** The drawn tiles whose stated outline, or extent, holds this place of the drawing; smallest first. */
  at(x: number, y: number): readonly number[];
}

function boxOf(points: Ring): Box {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1];
}

/** The part of a ring inside a box, cut at one side after the other. */
function clip(ring: Ring, box: Box): Ring {
  let out = ring;
  for (const [axis, limit, way] of [[0, box[0], 1], [1, box[1], 1], [0, box[2], -1], [1, box[3], -1]] as const) {
    const inside = (p: Point): boolean => (p[axis] - limit) * way >= 0;
    if (out.every(inside)) continue;
    const cut: Point[] = [];
    out.forEach((b, i) => {
      const a = out[(i + out.length - 1) % out.length]!;
      if (inside(a) !== inside(b)) {
        const t = (limit - a[axis]) / (b[axis] - a[axis]);
        cut.push(axis === 0 ? [limit, a[1] + t * (b[1] - a[1])] : [a[0] + t * (b[0] - a[0]), limit]);
      }
      if (inside(b)) cut.push(b);
    });
    out = cut;
  }
  return out;
}

/** The ring without vertices within `step` of the last one kept, each put through `to` first. */
function thin(ring: Ring, step: number, to: (p: Point) => Point = (p) => p): Ring {
  const out: Point[] = [];
  for (const stated of ring) {
    const p = to(stated);
    const last = out.at(-1);
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > step) out.push(p);
  }
  // The closing vertex, and any near the first one.
  while (out.length > 1 && Math.hypot(out.at(-1)![0] - out[0]![0], out.at(-1)![1] - out[0]![1]) <= step) out.pop();
  return out;
}

const pathOf = (rings: readonly Ring[]): string =>
  rings.map((r) => `M${r.map(([x, y]) => `${Number(x.toFixed(2))} ${Number(y.toFixed(2))}`).join('L')}Z`).join('');

/** Holes and parts too small for the step are not drawn; a tile that is all too small is drawn as a small box. */
function partsAt(stated: readonly (readonly Ring[])[], step: number): readonly (readonly Ring[])[] {
  const parts: Ring[][] = [];
  for (const rings of stated) {
    const exterior = thin(rings[0]!, step);
    // Two vertices are left of a sliver, which is drawn as a line.
    if (exterior.length > 1) parts.push([exterior, ...rings.slice(1).map((r) => thin(r, step)).filter((h) => h.length > 2)]);
  }
  if (parts.length === 0 && stated.length > 0) {
    const [x0, y0, x1, y1] = boxOf(stated[0]![0]!);
    const [w, h] = [Math.max(x1 - x0, 1), Math.max(y1 - y0, 1)];
    parts.push([[[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]]]);
  }
  return parts;
}

/** Rounding allowed where two outlines share an edge, in degrees (about 0.1 mm). */
const EDGE = 1e-9;

interface StatedTile { readonly extentOnly: boolean; readonly parts: readonly (readonly Ring[])[] }
/** Places at the middle of square cells, from the north-west corner of a box in degrees. */
interface Places { readonly west: number; readonly north: number; readonly dx: number; readonly dy: number; readonly cols: number; readonly rows: number }

/** Mark the places inside a polygon, by even-odd, with its edges inside. Each edge is read once. */
function fill(rings: readonly Ring[], g: Places, mark: (at: number) => void): void {
  const edge = Math.min(EDGE, g.dx / 100);
  const crossings = new Map<number, number[]>();
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[j]!, [bx, by] = ring[i]!;
      // The rows between the two ends, with room for rounding.
      const from = (g.north - Math.max(ay, by)) / g.dy - 0.5, to = (g.north - Math.min(ay, by)) / g.dy - 0.5;
      const last = Math.min(g.rows - 1, Math.floor(to + 1e-6));
      for (let row = Math.max(0, Math.ceil(from - 1e-6)); row <= last; row++) {
        const y = g.north - (row + 0.5) * g.dy;
        if (ay > y === by > y) continue;
        const x = ax + ((y - ay) / (by - ay)) * (bx - ax);
        const xs = crossings.get(row);
        if (xs) xs.push(x); else crossings.set(row, [x]);
      }
    }
  }
  for (const [row, xs] of crossings) {
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const last = Math.min(g.cols - 1, Math.floor((xs[i + 1]! + edge - g.west) / g.dx - 0.5));
      for (let col = Math.max(0, Math.ceil((xs[i]! - edge - g.west) / g.dx - 0.5)); col <= last; col++) mark(row * g.cols + col);
    }
  }
}

/** Look at places on a grid over the area: which parts of it hold one that no tile lies over, or only an extent. */
function look(area: SurveyArea, kx: number, tiles: readonly StatedTile[]): Pick<SurveyDrawing, 'gaps' | 'unsure' | 'checked'> {
  const [w, s, e, n] = area.outline.box;
  const span = Math.max((e - w) * kx, n - s);
  let g!: Places;
  let own: number[] = [];
  // A thin area holds few places of a coarse grid.
  for (let along = 32; along <= 128 && own.length < 200; along *= 2) {
    const cell = span / along;
    g = { west: w, north: n, dx: cell / kx, dy: cell, cols: Math.ceil(((e - w) * kx) / cell), rows: Math.ceil((n - s) / cell) };
    own = [];
    fill([area.ring], g, (at) => own.push(at));
  }
  /** 0 under no tile, 1 under an extent, 2 under a stated outline. */
  const over = new Uint8Array(g.cols * g.rows);
  for (const t of tiles) {
    const value = t.extentOnly ? 1 : 2;
    for (const rings of t.parts) fill(rings, g, (at) => { if (over[at]! < value) over[at] = value; });
  }
  const third = (from: number, whole: number): number => Math.min(2, Math.floor((from / whole) * 3));
  const named = (value: number): string[] => {
    const found = new Set(own.filter((at) => over[at] === value).map((at) =>
      PLACES[third((Math.floor(at / g.cols) + 0.5) * g.dy, n - s)]![third(((at % g.cols) + 0.5) * g.dx, e - w)]!));
    return PLACES.flat().filter((name) => found.has(name));
  };
  return { gaps: named(0), unsure: named(1), checked: own.length };
}

export function surveyDrawing(area: SurveyArea, matches: readonly SurveyMatch[]): SurveyDrawing {
  const shown = matches.slice(0, MAX_DRAWN_TILES);
  const [w, s, e, n] = area.outline.box;
  const kx = Math.max(Math.cos((((s + n) / 2) * Math.PI) / 180), 0.01);
  const flat = ([lon, lat]: Point): Point => [(lon - w) * kx, n - lat];
  const span = Math.max((e - w) * kx, n - s);
  const wide: Box = [-AROUND * span, -AROUND * span, (e - w) * kx + AROUND * span, n - s + AROUND * span];

  const rect = (a: number, b: number, c: number, d: number): Ring => [[a, b], [c, b], [c, d], [a, d]];
  // A unit of the drawing is at least this long, so nothing is lost by a first thinning in degrees.
  const fine = (STEP * span) / FRAME;
  const first = (r: Ring, i: number): Ring => {
    const kept = thin(r, fine, flat);
    if (kept.length > 1 || i > 0) return kept;
    const [a, b, c, d] = boxOf(r.map(flat));
    return rect(a, b, c, d);
  };
  const stated = shown.map((m) => {
    const extentOnly = m.relation === 'unconfirmed' || !m.item.footprint;
    const [bw, bs, be, bn] = m.item.bbox;
    const extent = bw <= be ? [[rect(bw, bs, be, bn)]] : [[rect(bw, bs, 180, bn)], [rect(-180, bs, be, bn)]];
    const parts: readonly (readonly Ring[])[] = extentOnly ? extent : m.item.footprint!;
    const cut = parts.map((rings) => rings.map((r, i) => clip(first(r, i), wide)).filter((r, i) => i === 0 || r.length > 2)).filter((rings) => rings[0]!.length > 1);
    return { extentOnly, stated: parts, parts: cut };
  });

  // The frame holds the area and the tiles round it, with a margin.
  const frame = boxOf([[0, 0], [(e - w) * kx, n - s], ...stated.flatMap((t) => t.parts.flatMap(([r]) => { const b = boxOf(r!); return [[b[0], b[1]], [b[2], b[3]]] as Point[]; }))]);
  const k = (FRAME * 0.92) / Math.max(frame[2] - frame[0], frame[3] - frame[1]);
  const width = Math.max((frame[2] - frame[0]) * k + FRAME * 0.08, LEAST), height = Math.max((frame[3] - frame[1]) * k + FRAME * 0.08, LEAST);
  const left = (width - (frame[2] - frame[0]) * k) / 2 - frame[0] * k, top = (height - (frame[3] - frame[1]) * k) / 2 - frame[1] * k;
  const unit = ([x, y]: Point): Point => [left + x * k, top + y * k];
  const scaled = stated.map((t) => ({ ...t, parts: t.parts.map((rings) => rings.map((r) => r.map(unit))) }));
  const own = area.ring.map(flat).map(unit);

  let step = STEP;
  let tiles = scaled.map((t) => partsAt(t.parts, step));
  const size = (): number => tiles.reduce((sum, parts) => sum + parts.reduce((m, rings) => m + rings.reduce((v, r) => v + r.length, 0), 0), 0);
  while (size() > MAX_DRAWN_VERTICES) {
    step *= 2;
    tiles = scaled.map((t) => partsAt(t.parts, step));
  }
  let ownStep = STEP;
  let outline = thin(own, ownStep);
  while (outline.length > MAX_DRAWN_VERTICES) outline = thin(own, ownStep *= 2);

  const rest = matches.length - shown.length;
  const extentSize = shown.map(({ item: { bbox: b } }) => (b[2] - b[0] + (b[0] > b[2] ? 360 : 0)) * (b[3] - b[1]));
  const bySize = shown.map((_, i) => i).sort((a, b) => extentSize[a]! - extentSize[b]! || a - b);
  return {
    width, height, step,
    outline: pathOf([outline]),
    tiles: tiles.map((parts, i) => ({ paths: parts.map(pathOf), extentOnly: scaled[i]!.extentOnly })),
    order: [...bySize].reverse(),
    left: rest,
    simplified: Math.max(step, ownStep) > STEP,
    // With tiles left out, a place without a drawn tile can have one.
    ...(rest > 0 ? { gaps: [], unsure: [], checked: 0 } : look(area, kx, stated.map((t) => ({ extentOnly: t.extentOnly, parts: t.stated })))),
    place: (lon, lat) => [...unit(flat([lon, lat]))],
    at: (x, y) => {
      const lon = w + (x - left) / k / kx, lat = n - (y - top) / k;
      return bySize.filter((i) => {
        const { item } = shown[i]!;
        return itemCoverage(scaled[i]!.extentOnly ? { ...item, footprint: undefined } : item, lat, lon) !== 'none';
      });
    },
  };
}

const list = (names: readonly string[]): string => names.join(', ');

/** The drawing in words: what it holds, where no listed tile lies, and what that does not say. */
export function drawingText(d: SurveyDrawing, complete: boolean): string {
  const count = d.tiles.length.toLocaleString('en-US');
  const parts = [`The searched area and ${count} listed ${d.tiles.length === 1 ? 'tile' : 'tiles'}, north up.`];
  if (d.left > 0) {
    parts.push(`${d.left.toLocaleString('en-US')} more ${d.left === 1 ? 'tile is' : 'tiles are'} listed and not drawn, so places without a tile are not marked.`);
  } else if (d.gaps.length > 0) {
    parts.push(`No listed tile lies over parts of the area: ${list(d.gaps)}.`);
  } else if (d.checked > 0) {
    parts.push(`No gap between the tiles was found at ${d.checked.toLocaleString('en-US')} places checked in the area. A smaller gap can be missed.`);
  } else {
    parts.push('The area is too narrow to look for gaps.');
  }
  if (d.unsure.length > 0) parts.push(`Only the extent of a tile reaches parts of the area: ${list(d.unsure)}, and a tile can be smaller than its extent.`);
  if (!complete) parts.push('The search did not finish, so a tile can be missing from the drawing.');
  if (d.simplified) parts.push('Detailed outlines are drawn with fewer vertices, so the hatching can leave out a narrow gap.');
  parts.push('Outlines do not show where a tile has points.');
  return parts.join(' ');
}
