/**
 * imageLayerPlacement.ts: where a georeferenced image sits in the scene.
 *
 * An image is placed as it is when its horizontal CRS is proven to be the
 * active scan's, the scan's up axis is Z, and the image is a north-up or
 * rotated affine in a projected frame. An image in another CRS is marked
 * `crsDiffers`; `planImageReprojection` says whether it can be reprojected
 * onto the scan's CRS. Anything else returns a reason, and the image is
 * offered as a standalone preview and is not drawn over the scan.
 *
 * Scene position follows the scan's own placement: a survey coordinate P maps
 * to P - sourceOrigin + layerOffset, the same sum the scan's points take. The
 * subtraction runs in float64 before anything becomes float32.
 */
import { isGeocentricEpsg, type CrsInfo } from '../io/crs';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { resolvedFromCrsInfo } from '../geo/CoordinateTypes';
import { measurementHorizontalIdentity } from '../model/compatibilityFrame';
import type { Affine } from '../io/geotiffRead';
import { epsgDatumFamily, epsgToProj4, isGeocentricProj4, isGeographicProj4 } from '../convert/epsg';
import { geographicBaseEpsg } from '../geo/datumToWgs84';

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
  | { readonly ok: false; readonly reason: string; readonly crsDiffers?: true };

export function placeImage(transform: Affine | null, width: number, height: number, imageCrs: CrsInfo | null, scan: ScanFrame | null): ImagePlacement {
  if (!transform) return { ok: false, reason: 'The image has no georeferencing, so it cannot be placed.' };
  if (!scan) return { ok: false, reason: 'No scan is open to place the image against.' };
  if (!imageCrs) return { ok: false, reason: 'The image declares no coordinate reference system.' };
  // The source tag does not enter the identity; GeoTIFF keys are the same GeoKeys a LAS VLR carries.
  const imageKey = measurementHorizontalIdentity(resolvedFromCrsInfo(imageCrs, 'las-vlr'));
  const scanKey = measurementHorizontalIdentity(scan.crs);
  if (imageKey === null) return { ok: false, reason: 'The image coordinate reference system could not be identified.' };
  if (scanKey === null) return { ok: false, reason: 'The scan has no identified coordinate reference system to match the image against.' };
  if (scan.upAxis !== 'z') return { ok: false, reason: 'The scan is not Z-up, so a map image cannot lie on its ground plane.' };
  if (scan.crs?.kind === 'geocentric' || imageCrs.geocentric || isGeocentricEpsg(imageCrs.epsg)) return { ok: false, reason: 'A geocentric coordinate reference system has no map plane, so the image is not placed.' };
  if (imageKey !== scanKey) return { ok: false, reason: `The image is in ${imageCrs.name} and the scan in ${scan.crs?.name ?? 'another frame'}.`, crsDiffers: true };
  if (imageCrs.isGeographic) return { ok: false, reason: 'The image is in geographic coordinates (degrees); OLV places images in a projected frame only.' };
  return placeAffine(transform, width, height, scan);
}

/** Scene corners of an image whose affine is already in the scan's CRS. */
export function placeAffine(transform: Affine, width: number, height: number, scan: ScanFrame): ImagePlacement {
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

export type ReprojectionPlan = { readonly ok: true; readonly from: number; readonly to: number } | { readonly ok: false; readonly reason: string };

/**
 * Whether an image in `imageCrs` can be reprojected onto the scan's CRS. Both
 * need an EPSG code with a bundled definition, the scan a projected frame, and
 * the pair no datum transformation that OLV does not carry. Carried:
 * - GDA94 against GDA2020, by EPSG:8048 (`gdaHelmert.ts`);
 * - WGS 84 against a datum with an EPSG transformation to WGS 84 in
 *   `datumToWgs84.ts` (NAD83, NAD83(2011), ETRS89, Slovenia 1996, GDA94,
 *   GDA2020, NZGD2000, RGF93), by the transformation PROJ selects at each point;
 * - British National Grid (OSGB36) against WGS 84, or a datum defined here as
 *   identical to it such as ETRS89, by EPSG:1314, which its definition holds.
 * Refused: NAD27 against any other datum (no grids); NAD83 against
 * NAD83(2011); NAD83, NAD83(2011) and GDA94 against any datum other than their
 * own, WGS 84 and, for GDA94, GDA2020. NAD83 and GDA94 are defined here as null
 * shifts to WGS 84 and differ from it and from the other datums by 1 to 2 m.
 * Whether the image lies inside the transformation's area of use is checked
 * when it is reprojected (`imageReproject.ts`).
 */
export function planImageReprojection(imageCrs: CrsInfo, scanCrs: ResolvedCrs | null): ReprojectionPlan {
  const refuse = (why: string): ReprojectionPlan => ({ ok: false, reason: `${why}, so the image is not reprojected.` });
  const from = imageCrs.epsg;
  const to = scanCrs && scanCrs.kind !== 'unknown' && scanCrs.kind !== 'local' ? scanCrs.epsg : undefined;
  if (from === undefined) return refuse(`The image coordinate reference system has no EPSG code (${imageCrs.name})`);
  if (to === undefined) return refuse('The scan coordinate reference system has no EPSG code');
  const fromDef = epsgToProj4(from);
  const toDef = epsgToProj4(to);
  if (!fromDef || !toDef) return refuse(`OLV has no definition for EPSG:${fromDef ? to : from}`);
  if (isGeocentricProj4(fromDef) || isGeocentricProj4(toDef)) return refuse('A geocentric coordinate reference system has no map plane');
  if (isGeographicProj4(toDef)) return { ok: false, reason: 'The scan is in geographic coordinates (degrees); OLV places images in a projected frame only.' };
  const a = epsgDatumFamily(from);
  const b = epsgDatumFamily(to);
  if (a === null || b === null) return refuse(`The datum of EPSG:${a === null ? from : to} is not known to OLV, so the need for a datum transformation cannot be checked`);
  const planned: ReprojectionPlan = { ok: true, from, to };
  if ((a === 'GDA94' && b === 'GDA2020') || (a === 'GDA2020' && b === 'GDA94')) return planned;
  const baseA = geographicBaseEpsg(from);
  const baseB = geographicBaseEpsg(to);
  if (a === b) {
    // The original NAD83 and NAD83(2011) differ by up to about a metre.
    if (a === 'NAD83' && baseA !== baseB) {
      return refuse(`This needs a transformation between ${nad83Label(baseA)} and ${nad83Label(baseB)} that OLV does not carry`);
    }
    return planned;
  }
  const needs = `This needs a datum transformation between ${a} and ${b} that OLV does not carry`;
  if (a === 'NAD27' || b === 'NAD27') return refuse(needs);
  if ((a === 'WGS84' && baseB !== null) || (b === 'WGS84' && baseA !== null)) return planned;
  if (a === 'NAD83' || b === 'NAD83' || a === 'GDA94' || b === 'GDA94') return refuse(needs);
  // EPSG gives CGCS2000 no transformation to another datum, only a ballpark
  // offset, and the KML and GeoJSON exports refuse it for the same reason.
  if (a === 'CGCS2000' || b === 'CGCS2000') return refuse(needs);
  return planned;
}

/** The NAD83 realisation of a geographic base CRS. */
function nad83Label(base: number | null): string {
  return base === 6318 ? 'NAD83(2011)' : 'NAD83';
}

/** Image pixel (column, row), corner-based, under a scene XY point, or null outside the image. */
export function scenePointToPixel(transform: Affine, scan: Pick<ScanFrame, 'sourceOrigin' | 'layerOffset'>, x: number, y: number, width: number, height: number): [number, number] | null {
  // The large coordinates cancel first, so the small ones keep their digits.
  const mx = x - scan.layerOffset[0] + (scan.sourceOrigin[0] - transform.c);
  const my = y - scan.layerOffset[1] + (scan.sourceOrigin[1] - transform.f);
  const det = transform.a * transform.e - transform.b * transform.d;
  const col = (transform.e * mx - transform.b * my) / det;
  const row = (-transform.d * mx + transform.a * my) / det;
  // Rounding can put a point on the edge a hair outside; the edge belongs to the image.
  const eps = 1e-9 * Math.max(width, height);
  if (col < -eps || row < -eps || col >= width || row >= height) return null;
  return [Math.max(0, col), Math.max(0, row)];
}
