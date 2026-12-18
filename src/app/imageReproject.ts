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
 * each EPSG code. Between a GDA94 and a GDA2020 CRS the datum leg is EPSG:8048
 * (see `gdaHelmert.ts`), run on longitude and latitude between the two
 * projections; no other datum shift is added here.
 */
import proj4 from 'proj4';
import { epsgDatumFamily, epsgToProj4 } from '../convert/epsg';
import { gda2020ToGda94, gda94ToGda2020 } from '../geo/gdaHelmert';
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
}

/** Geographic CRS of each side of the GDA94 / GDA2020 pair. */
const GDA_GEOGRAPHIC = { GDA94: 4283, GDA2020: 7844 } as const;

const GDA_NOTE = 'moved between GDA94 and GDA2020 by EPSG:8048 GDA94 to GDA2020 (1), the conformal 7-parameter Helmert with a stated accuracy of 0.01 m; the distortion model is not applied';

/** The point transform from EPSG `from` to `to`, or null when either has no definition. */
function pointTransform(from: number, to: number): PointTransform | null {
  const fromDef = epsgToProj4(from);
  const toDef = epsgToProj4(to);
  if (!fromDef || !toDef) return null;
  const a = epsgDatumFamily(from);
  const b = epsgDatumFamily(to);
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
  return { forward: (p) => conv.forward(p) as Xy, inverse: (p) => conv.inverse(p) as Xy, datumNote: null };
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
    }
  }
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
    note: `reprojected from EPSG:${from} to EPSG:${to}; nearest-neighbour resampling moves each pixel by up to half a pixel${conv.datumNote ? `; ${conv.datumNote}` : ''}`,
  };
}
