/**
 * imageLayerPlacement.ts: where a georeferenced image sits in the scene.
 *
 * An image is placed only when its horizontal CRS is proven to be the active
 * scan's, the scan's up axis is Z, and the image is a north-up or rotated
 * affine in a projected frame. Anything else returns a reason, and the image
 * is offered as a standalone preview instead of being drawn over the scan.
 *
 * Scene position follows the scan's own placement: a survey coordinate P maps
 * to P - sourceOrigin + layerOffset, the same sum the scan's points take. The
 * subtraction runs in float64 before anything becomes float32.
 */
import type { CrsInfo } from '../io/crs';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { resolvedFromCrsInfo } from '../geo/CoordinateTypes';
import { measurementHorizontalIdentity } from '../model/compatibilityFrame';
import type { Affine } from '../io/geotiffRead';

export interface ScanFrame {
  /** The active scan's resolved CRS (metadata with any correction applied). */
  readonly crs: ResolvedCrs | null;
  /** The scan's source origin: its points are stored relative to it. */
  readonly sourceOrigin: readonly [number, number, number];
  /** The scan's placement offset in the scene. */
  readonly layerOffset: readonly [number, number, number];
  readonly upAxis: 'z' | 'y' | 'unknown';
  /** Lowest and highest scene Z of the scan, so the image can sit just below it. */
  readonly sceneMinZ: number;
  readonly sceneMaxZ: number;
}

export type ImagePlacement =
  | {
      readonly ok: true;
      /** Scene XY of the image corners: top-left, top-right, bottom-right, bottom-left. */
      readonly corners: readonly (readonly [number, number])[];
      readonly z: number;
    }
  | { readonly ok: false; readonly reason: string };

export function placeImage(transform: Affine | null, width: number, height: number, imageCrs: CrsInfo | null, scan: ScanFrame | null): ImagePlacement {
  if (!transform) return { ok: false, reason: 'The image has no georeferencing, so it cannot be placed.' };
  if (!scan) return { ok: false, reason: 'No scan is open to place the image against.' };
  if (!imageCrs) return { ok: false, reason: 'The image declares no coordinate reference system.' };
  if (imageCrs.isGeographic) return { ok: false, reason: 'The image is in geographic coordinates (degrees); OLV places images in a projected frame only.' };
  // The source tag does not enter the identity; GeoTIFF keys are the same GeoKeys a LAS VLR carries.
  const imageKey = measurementHorizontalIdentity(resolvedFromCrsInfo(imageCrs, 'las-vlr'));
  const scanKey = measurementHorizontalIdentity(scan.crs);
  if (imageKey === null) return { ok: false, reason: 'The image coordinate reference system could not be identified.' };
  if (scanKey === null) return { ok: false, reason: 'The scan has no identified coordinate reference system to match the image against.' };
  if (imageKey !== scanKey) return { ok: false, reason: `The image is in ${imageCrs.name} and the scan in ${scan.crs?.name ?? 'another frame'}; OLV does not reproject images.` };
  if (scan.upAxis !== 'z') return { ok: false, reason: 'The scan is not Z-up, so a map image cannot lie on its ground plane.' };
  const [ox, oy] = scan.sourceOrigin;
  const [lx, ly] = scan.layerOffset;
  const toScene = (col: number, row: number): [number, number] => {
    // Each term is formed in float64; the large origin cancels before any float32 cast.
    const x = transform.a * col + transform.b * row + transform.c;
    const y = transform.d * col + transform.e * row + transform.f;
    return [x - ox + lx, y - oy + ly];
  };
  const corners = [toScene(0, 0), toScene(width, 0), toScene(width, height), toScene(0, height)];
  if (!corners.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))) {
    return { ok: false, reason: 'The image georeferencing does not give finite corners.' };
  }
  // Just under the scan, so points draw over the image in 3D and in plan.
  const span = Math.max(1e-3, scan.sceneMaxZ - scan.sceneMinZ);
  return { ok: true, corners, z: scan.sceneMinZ - span * 0.01 };
}

/** Image pixel (column, row), corner-based, under a scene XY point, or null outside the image. */
export function scenePointToPixel(transform: Affine, scan: Pick<ScanFrame, 'sourceOrigin' | 'layerOffset'>, x: number, y: number, width: number, height: number): [number, number] | null {
  const mx = x - scan.layerOffset[0] + scan.sourceOrigin[0] - transform.c;
  const my = y - scan.layerOffset[1] + scan.sourceOrigin[1] - transform.f;
  const det = transform.a * transform.e - transform.b * transform.d;
  const col = (transform.e * mx - transform.b * my) / det;
  const row = (-transform.d * mx + transform.a * my) / det;
  // Rounding can put a point on the edge a hair outside; the edge belongs to the image.
  const eps = 1e-9 * Math.max(width, height);
  if (col < -eps || row < -eps || col >= width || row >= height) return null;
  return [Math.max(0, col), Math.max(0, row)];
}
