/**
 * imageReproject.ts: reproject a decoded image onto another CRS.
 *
 * Inverse mapping: the output is a north-up grid over the image footprint in
 * the target CRS, with square pixels of the same area as the source's on
 * average. Each output pixel centre is transformed back to the image CRS and
 * takes the colour of the source pixel it falls in (nearest neighbour), so a
 * pixel moves by up to half a pixel. Output pixels that fall outside the image
 * stay transparent. Rows are done in bounded slices, yielding to the page
 * between slices. The point transform is the converter's proj4 definition for
 * each EPSG code. A datum leg is run on longitude and latitude between the two
 * projections for two kinds of pair:
 * - GDA94 and GDA2020: EPSG:8048 (see `gdaHelmert.ts`).
 * - WGS 84 and a datum with EPSG transformations to WGS 84 (see
 *   `datumToWgs84.ts`): at each point the transformation PROJ selects there,
 *   or its inverse. The image is refused when part of it lies outside the area
 *   of use of every transformation for a datum that has a geocentric
 *   translation (NAD83), as no shift is known there. For a datum whose
 *   transformations are all null, longitude and latitude are unchanged
 *   everywhere and the note says where none applies.
 * British National Grid needs no leg here: its proj4 definition holds the shift
 * from OSGB36 to WGS 84, EPSG:1314 (`GRID_SHIFTS`), which proj4 applies at every
 * point, and the note names it. No other datum shift is applied.
 */
import proj4 from 'proj4';
import { epsgDatumFamily, epsgToProj4, type DatumFamily } from '../convert/epsg';
import { gda2020ToGda94, gda94ToGda2020 } from '../geo/gdaHelmert';
import {
  GRID_SHIFTS,
  WGS84_TRANSFORMATIONS,
  applyWgs84Transformation,
  geographicBaseEpsg,
  inArea,
  invertWgs84Transformation,
  selectWgs84Transformation,
  type GridShift,
  type Wgs84Transformation,
} from '../geo/datumToWgs84';
import { DATUM_LABEL, driftSentence, gridShiftClause, nullTransformationSize, transformationClause } from '../geo/datumNotes';
import type { Affine, DecodedImage } from '../io/geotiffRead';

/** Most output pixels a reprojection draws. */
export const REPROJECT_MAX_PIXELS = 16 * 1024 * 1024;
const MAX_SIDE = 8192;
/** Points sampled along each image edge to find the footprint. */
const EDGE_SAMPLES = 64;

export interface ReprojectOptions {
  readonly maxPixels?: number;
  /** Output pixels done between yields to the page. */
  readonly slicePixels?: number;
  readonly yieldToPage?: () => Promise<void>;
  /** True when the caller has dropped the request; the work stops at the next slice. */
  readonly stale?: () => boolean;
}

export type ReprojectOutcome =
  | { readonly ok: true; readonly image: DecodedImage & { readonly transform: Affine }; readonly note: string }
  | { readonly ok: false; readonly reason: string };

const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

type Xy = [number, number];
interface PointTransform {
  readonly forward: (p: Xy) => Xy;
  readonly inverse: (p: Xy) => Xy;
  /** Added to the layer note when the transform carries a datum leg. */
  readonly datumNote: string | null;
  /** Set when the datum leg is a transformation to WGS 84. */
  readonly wgs84?: Wgs84Leg;
  /** Set when a side's own definition shifts it to WGS 84. */
  readonly gridShift?: GridShiftLeg;
}

interface GridShiftLeg {
  readonly shift: GridShift;
  /** Datum family of the other side. */
  readonly other: DatumFamily;
  /** True when the grid is the scan's, so the inverse of the shift applies. */
  readonly inverse: boolean;
  /** WGS 84 longitude and latitude of an image point (image CRS coordinates). */
  readonly lonLat: (p: Xy) => Xy;
}

interface Wgs84Leg {
  /** Datum family of the side that is not WGS 84. */
  readonly family: DatumFamily;
  /** True when the image is the WGS 84 side, so the inverse of each transformation applies. */
  readonly inverse: boolean;
  /** Some transformation for the datum is a geocentric translation. */
  readonly shifts: boolean;
  /** The transformations PROJ lists for the datum, in its order. */
  readonly operations: readonly Wgs84Transformation[];
  /** The transformation selected at an image point (image CRS coordinates), or null outside every area of use. */
  readonly at: (p: Xy) => Wgs84Transformation | null;
}

/** Geographic CRS of each side of the GDA94 / GDA2020 pair. */
const GDA_GEOGRAPHIC = { GDA94: 4283, GDA2020: 7844 } as const;

const GDA_NOTE = 'moved between GDA94 and GDA2020 by EPSG:8048 GDA94 to GDA2020 (1), the conformal 7-parameter Helmert with a stated accuracy of 0.01 m; the distortion model is not applied';

/** Longitude and latitude on GRS80 with no datum, so proj4 adds no datum step; every datum with a transformation to WGS 84 here is on GRS80. */
const GRS80_LONLAT = '+proj=longlat +ellps=GRS80 +no_defs';
const WGS84_LONLAT = '+proj=longlat +datum=WGS84 +no_defs';

/**
 * The point transform between WGS 84 and a datum with EPSG transformations to
 * WGS 84, or null for any other pair. Down to longitude and latitude on the
 * source side, the transformation selected at the point on the datum side (or
 * its inverse), then up onto the target plane.
 */
function wgs84Transform(from: number, to: number, fromDef: string, toDef: string): PointTransform | null {
  const a = epsgDatumFamily(from);
  const b = epsgDatumFamily(to);
  if (a === b || (a !== 'WGS84' && b !== 'WGS84')) return null;
  const datum = a === 'WGS84' ? to : from;
  const family = a === 'WGS84' ? b : a;
  const base = geographicBaseEpsg(datum);
  if (family === null || base === null) return null;
  const operations = WGS84_TRANSFORMATIONS[base] ?? [];
  const shifts = operations.some((o) => o.method === 'geocentric-translation');
  const select = (q: Xy): Wgs84Transformation | null => selectWgs84Transformation(datum, q[0], q[1]);
  const keep = (q: Xy): Xy => q;
  // Datum longitude and latitude to WGS 84.
  const toWgs84 = (q: Xy): Xy => {
    const t = select(q);
    return t ? applyWgs84Transformation(t, q[0], q[1]) : q;
  };
  // WGS 84 to the datum: the transformation whose selection at the point it
  // gives is itself. Across the edge of an area of use the piecewise map can
  // leave a gap; a point in the gap takes the transformation selected at it.
  const fromWgs84 = (q: Xy): Xy => {
    const first = select(q);
    const undo = (t: Wgs84Transformation | null): Xy => (t ? invertWgs84Transformation(t, q[0], q[1]) : q);
    const p = undo(first);
    if (select(p) === first) return p;
    for (const t of [...operations, null]) {
      if (t === first) continue;
      const r = undo(t);
      if (select(r) === t) return r;
    }
    return p;
  };
  // Null transformations leave longitude and latitude unchanged, so only a
  // datum with a geocentric translation needs the selection at every pixel.
  const there = shifts ? toWgs84 : keep;
  const back = shifts ? fromWgs84 : keep;
  if (b === 'WGS84') {
    const down = proj4(fromDef, GRS80_LONLAT);
    const up = proj4(WGS84_LONLAT, toDef);
    return {
      forward: (p) => up.forward(there(down.forward(p) as Xy)) as Xy,
      inverse: (p) => down.inverse(back(up.inverse(p) as Xy)) as Xy,
      datumNote: null,
      wgs84: { family, inverse: false, shifts, operations, at: (p) => select(down.forward(p) as Xy) },
    };
  }
  const down = proj4(fromDef, WGS84_LONLAT);
  const up = proj4(GRS80_LONLAT, toDef);
  return {
    forward: (p) => up.forward(back(down.forward(p) as Xy)) as Xy,
    inverse: (p) => down.inverse(there(up.inverse(p) as Xy)) as Xy,
    datumNote: null,
    wgs84: { family, inverse: true, shifts, operations, at: (p) => select(fromWgs84(down.forward(p) as Xy)) },
  };
}

/**
 * The layer note for a WGS 84 leg: each transformation the image takes, by
 * name, code, method and published accuracy, and the difference from WGS 84
 * that a null transformation, or none, leaves in place.
 */
function wgs84Note(leg: Wgs84Leg, used: readonly Wgs84Transformation[], outside: boolean): string {
  const label = DATUM_LABEL[leg.family];
  const clauses = used.map((t) => `${leg.inverse ? 'inverse of ' : ''}${transformationClause(t)}`);
  const parts: string[] = [];
  if (used.length === 0) {
    parts.push(`no EPSG transformation between ${label} and WGS 84 applies where the image lies, so ${label} is treated there as identical to WGS 84`);
  } else if (used.length === 1) {
    parts.push(`datum transformation between ${label} and WGS 84: ${clauses[0]}`);
  } else {
    parts.push(`datum transformations between ${label} and WGS 84, each pixel taking the one PROJ selects where it lies: ${clauses.join('; ')}`);
  }
  if (outside && used.length > 0) parts.push(`no EPSG transformation to WGS 84 applies to part of the image, where ${label} is treated as identical to WGS 84`);
  const nullUsed = used.find((t) => t.method === 'null');
  const drift = driftSentence(leg.family).replace(/\.$/, '');
  if (nullUsed || outside) {
    const size = nullTransformationSize(leg.family, nullUsed ?? leg.operations[0]!);
    parts.push(leg.family === 'NAD83' ? drift : `approximate positions (${size}): ${drift}`);
  } else {
    parts.push(`approximate positions (up to ${Math.max(...used.map((t) => t.accuracyMetres))} m)`);
  }
  return parts.join('; ');
}

/**
 * The layer note for a grid whose own definition shifts it to WGS 84. The
 * accuracy is given only for the part of the image inside the shift's area.
 */
function gridShiftLayerNote(leg: GridShiftLeg, samples: number, outside: number): string {
  const parts = [`datum transformation between ${leg.shift.datum} and WGS 84: ${leg.inverse ? 'inverse of ' : ''}${gridShiftClause(leg.shift)}`];
  if (leg.other !== 'WGS84') parts.push(`${DATUM_LABEL[leg.other]} is treated as identical to WGS 84`);
  if (outside < samples) parts.push(`approximate positions (about ${leg.shift.accuracyMetres} m)`);
  if (outside === samples) parts.push('the image lies outside that area, so the accuracy of its positions is not known');
  else if (outside > 0) parts.push('part of the image lies outside that area, where the accuracy of its positions is not known');
  return parts.join('; ');
}

/** The point transform from EPSG `from` to `to`, or null when either has no definition. */
function pointTransform(from: number, to: number): PointTransform | null {
  const fromDef = epsgToProj4(from);
  const toDef = epsgToProj4(to);
  if (!fromDef || !toDef) return null;
  const a = epsgDatumFamily(from);
  const b = epsgDatumFamily(to);
  const leg = wgs84Transform(from, to, fromDef, toDef);
  if (leg) return leg;
  if ((a === 'GDA94' && b === 'GDA2020') || (a === 'GDA2020' && b === 'GDA94')) {
    // Source map plane to its own longitude and latitude, the Helmert, then onto the target plane.
    const down = proj4(fromDef, epsgToProj4(GDA_GEOGRAPHIC[a])!);
    const up = proj4(epsgToProj4(GDA_GEOGRAPHIC[b])!, toDef);
    const there = a === 'GDA94' ? gda94ToGda2020 : gda2020ToGda94;
    const back = a === 'GDA94' ? gda2020ToGda94 : gda94ToGda2020;
    return {
      forward: (p) => up.forward(there(...(down.forward(p) as Xy))) as Xy,
      inverse: (p) => down.inverse(back(...(up.inverse(p) as Xy))) as Xy,
      datumNote: GDA_NOTE,
    };
  }
  const conv = proj4(fromDef, toDef);
  const plain: PointTransform = { forward: (p) => conv.forward(p) as Xy, inverse: (p) => conv.inverse(p) as Xy, datumNote: null };
  const inverse = GRID_SHIFTS[from] === undefined;
  const shift = GRID_SHIFTS[inverse ? to : from];
  const other = inverse ? a : b;
  if (!shift || other === null || a === b) return plain;
  const down = proj4(fromDef, WGS84_LONLAT);
  return { ...plain, gridShift: { shift, other, inverse, lonLat: (p) => down.forward(p) as Xy } };
}

/** Reproject `image` from EPSG `from` to EPSG `to`; null when the request went stale. */
export async function reprojectImage(image: DecodedImage, from: number, to: number, opts: ReprojectOptions = {}): Promise<ReprojectOutcome | null> {
  const t = image.transform;
  if (!t) return { ok: false, reason: 'The image has no georeferencing, so it cannot be reprojected.' };
  const failed: ReprojectOutcome = { ok: false, reason: `The image could not be transformed from EPSG:${from} to EPSG:${to}, so it is not reprojected.` };
  const conv = pointTransform(from, to);
  if (!conv) return failed;
  const run = (dir: 'forward' | 'inverse', x: number, y: number): [number, number] | null => {
    try {
      const p = conv[dir]([x, y]);
      return Number.isFinite(p[0]) && Number.isFinite(p[1]) ? [p[0], p[1]] : null;
    } catch {
      return null;
    }
  };

  // Footprint: the image outline, sampled densely, in the target CRS.
  const { width: w, height: h } = image;
  const ring: [number, number][] = [];
  const edges: [number, number, number, number][] = [[0, 0, w, 0], [w, 0, w, h], [w, h, 0, h], [0, h, 0, 0]];
  // For a WGS 84 leg, the transformation selected at each sample and at the
  // centre; for a grid with its own shift, whether they lie in the shift's area.
  const leg = conv.wgs84;
  const grid = conv.gridShift;
  const hit = new Set<Wgs84Transformation>();
  let samples = 0;
  let outsideSamples = 0;
  const select = (sx: number, sy: number): void => {
    if (!leg && !grid) return;
    let inside = false;
    try {
      const op = leg?.at([sx, sy]);
      if (op) hit.add(op);
      inside = grid ? inArea(grid.shift.area, ...grid.lonLat([sx, sy])) : Boolean(op);
    } catch {
      inside = false;
    }
    samples++;
    if (!inside) outsideSamples++;
  };
  select(t.a * (w / 2) + t.b * (h / 2) + t.c, t.d * (w / 2) + t.e * (h / 2) + t.f);
  for (const [c0, r0, c1, r1] of edges) {
    for (let k = 0; k < EDGE_SAMPLES; k++) {
      const col = c0 + ((c1 - c0) * k) / EDGE_SAMPLES;
      const row = r0 + ((r1 - r0) * k) / EDGE_SAMPLES;
      const sx = t.a * col + t.b * row + t.c;
      const sy = t.d * col + t.e * row + t.f;
      const p = run('forward', sx, sy);
      const back = p && run('inverse', p[0], p[1]);
      const tol = 1e-6 * Math.max(1, Math.abs(sx), Math.abs(sy));
      if (!p || !back || Math.abs(back[0] - sx) > tol || Math.abs(back[1] - sy) > tol) return failed;
      ring.push(p);
      select(sx, sy);
    }
  }
  let datumNote = conv.datumNote;
  if (leg) {
    if (leg.shifts && outsideSamples > 0) {
      const where = outsideSamples === samples ? 'The image lies' : 'Part of the image lies';
      return { ok: false, reason: `${where} outside the area of use of every EPSG transformation between ${DATUM_LABEL[leg.family]} and WGS 84, so it is not reprojected.` };
    }
    datumNote = wgs84Note(leg, leg.operations.filter((o) => hit.has(o)), outsideSamples > 0);
  }
  if (grid) datumNote = gridShiftLayerNote(grid, samples, outsideSamples);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, twiceArea = 0;
  ring.forEach(([x, y], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length]!;
    // Relative to the first point, so large coordinates do not swamp the area.
    twiceArea += (x - ring[0]![0]) * (ny - ring[0]![1]) - (nx - ring[0]![0]) * (y - ring[0]![1]);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  });
  const px = Math.sqrt(Math.abs(twiceArea) / 2 / (w * h));
  if (!(px > 0) || !Number.isFinite(px)) return failed;
  const outW = Math.max(1, Math.ceil((maxX - minX) / px - 1e-6));
  const outH = Math.max(1, Math.ceil((maxY - minY) / px - 1e-6));
  const maxPixels = opts.maxPixels ?? REPROJECT_MAX_PIXELS;
  if (outW * outH > maxPixels || Math.max(outW, outH) > MAX_SIDE) {
    return { ok: false, reason: `The reprojected image would be ${outW.toLocaleString('en-US')} × ${outH.toLocaleString('en-US')} pixels, above the ${maxPixels.toLocaleString('en-US')} pixel limit or ${MAX_SIDE.toLocaleString('en-US')} pixels a side, so it is not reprojected.` };
  }

  // Inverse of the source affine, from image-CRS map coordinates to pixel corners.
  const det = t.a * t.e - t.b * t.d;
  const src = image.rgba;
  const rgba = new Uint8ClampedArray(outW * outH * 4);
  const rowsPerSlice = Math.max(1, Math.floor((opts.slicePixels ?? 1 << 18) / outW));
  const yieldToPage = opts.yieldToPage ?? nextTask;
  for (let j = 0; j < outH; j++) {
    if (j > 0 && j % rowsPerSlice === 0) {
      if (opts.stale?.()) return null;
      await yieldToPage();
    }
    const y = maxY - (j + 0.5) * px;
    for (let i = 0; i < outW; i++) {
      const p = run('inverse', minX + (i + 0.5) * px, y);
      if (!p) continue;
      const mx = p[0] - t.c;
      const my = p[1] - t.f;
      const col = Math.floor((t.e * mx - t.b * my) / det);
      const row = Math.floor((-t.d * mx + t.a * my) / det);
      if (col < 0 || row < 0 || col >= w || row >= h) continue;
      const s = (row * w + col) * 4;
      rgba.set(src.subarray(s, s + 4), (j * outW + i) * 4);
    }
  }
  if (opts.stale?.()) return null;
  return {
    ok: true,
    image: { width: outW, height: outH, rgba, transform: { a: px, b: 0, c: minX, d: 0, e: -px, f: maxY }, ...(image.stretch ? { stretch: image.stretch } : {}) },
    note: `reprojected from EPSG:${from} to EPSG:${to}; nearest-neighbour resampling moves each pixel by up to half a pixel${datumNote ? `; ${datumNote}` : ''}`,
  };
}
