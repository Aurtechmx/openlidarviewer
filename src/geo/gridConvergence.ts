/**
 * gridConvergence.ts: the angle between grid north and true north at the scan
 * centre, and the sentence every azimuth readout states it with.
 *
 * The compass, the hillshade and sun shading azimuths and the measured
 * bearings are taken from the scan's +Y axis, which is grid north on a
 * projected CRS. The angle is worked from the projection itself by
 * `trueNorthFromGridDeg`: the centre is taken to longitude and latitude, moved
 * a short way north along its meridian and projected back, and the grid
 * direction of that step is true north.
 *
 * Sign: the angle is that of true north from grid north, clockwise positive.
 * East of a UTM central meridian in the northern hemisphere it is negative,
 * true north lying west of grid north.
 */
import { gridAxesRefused, hasProjectionFor, trueNorthFromGridDeg } from '../export/sheetKit/trueNorth';
import type { CrsKind } from './CoordinateTypes';

/** What the scan centre's convergence is worked from. */
export interface GridConvergenceInput {
  /** The horizontal CRS shape. */
  readonly kind: CrsKind;
  /** The horizontal CRS's EPSG code, when it has one. */
  readonly epsg?: number | null;
  /** The horizontal CRS's WKT, read when OLV holds no definition for the code or there is no code. */
  readonly wkt?: string | null;
  /** Whether the scan is Z-up, so its X and Y are easting and northing. */
  readonly upIsZ: boolean;
  /** The scan centre in CRS coordinates; null when its position is not known. */
  readonly centre: { readonly x: number; readonly y: number } | null;
}

/** Why no convergence is stated. */
export type GridConvergenceGap =
  | 'geographic'
  | 'local'
  | 'unknown-crs'
  | 'not-grid'
  | 'no-definition'
  | 'axes'
  | 'no-position'
  | 'not-converted';

/** The convergence at the scan centre, or why there is none. */
export type GridConvergence =
  | { readonly kind: 'stated'; readonly trueNorthFromGridDeg: number }
  | {
    readonly kind: 'none';
    readonly reason: GridConvergenceGap;
    readonly epsg?: number | null;
    /** Set on 'no-definition' when the CRS has a WKT OLV cannot read the projection from. */
    readonly wkt?: true;
  };

/** The convergence at the scan centre, from the projection the CRS names. */
export function gridConvergenceAt(input: GridConvergenceInput): GridConvergence {
  if (input.kind === 'geographic') return { kind: 'none', reason: 'geographic' };
  if (input.kind === 'local') return { kind: 'none', reason: 'local' };
  if (input.kind !== 'projected') return { kind: 'none', reason: 'unknown-crs' };
  if (!input.upIsZ) return { kind: 'none', reason: 'not-grid' };
  const epsg = input.epsg ?? null;
  const wkt = typeof input.wkt === 'string' && input.wkt.trim() !== '' ? input.wkt : null;
  const noDefinition: GridConvergence = { kind: 'none', reason: 'no-definition', epsg, ...(wkt ? { wkt: true as const } : {}) };
  if (epsg == null && !wkt) return noDefinition;
  if (gridAxesRefused(epsg, wkt)) return { kind: 'none', reason: 'axes', epsg };
  const defined = hasProjectionFor(epsg, wkt);
  if (!input.centre || !Number.isFinite(input.centre.x) || !Number.isFinite(input.centre.y)) {
    return defined ? { kind: 'none', reason: 'no-position', epsg } : noDefinition;
  }
  if (!defined) return noDefinition;
  const deg = trueNorthFromGridDeg(epsg, input.centre.x, input.centre.y, wkt);
  return deg != null ? { kind: 'stated', trueNorthFromGridDeg: deg } : { kind: 'none', reason: 'not-converted', epsg };
}

/** Why no figure is given, in words. */
function gapText(reason: GridConvergenceGap, epsg: number | null | undefined, wkt: boolean): string {
  switch (reason) {
    case 'geographic': return 'the coordinate system is geographic (longitude and latitude), so north is along the meridian';
    case 'local': return 'the coordinates are a local frame, so north is the scan’s +Y axis';
    case 'unknown-crs': return 'the coordinate system is unknown, so north is the scan’s +Y axis';
    case 'not-grid': return 'this scan is Y-up, so its horizontal axes are not a map grid';
    case 'no-definition':
      if (epsg != null) {
        return wkt
          ? `OLV has no projection definition for EPSG:${epsg} and cannot read the projection from its WKT`
          : `OLV has no projection definition for EPSG:${epsg}, and the coordinate system has no WKT to read one from`;
      }
      return wkt
        ? 'the coordinate system has no EPSG code, and OLV cannot read the projection from its WKT'
        : 'the coordinate system has no EPSG code or WKT OLV can project with';
    case 'axes': return 'the axes of the coordinate system do not point east and north';
    case 'no-position': return 'the scan’s position in its coordinate system is not known';
    case 'not-converted': return 'the scan centre does not convert in this projection or is within 0.1° of a pole';
  }
}

/**
 * The convergence in one sentence, with its side in words, e.g. "True north is
 * 1.29° west of grid north at the scan centre.", or why there is no figure.
 */
export function convergenceSentence(c: GridConvergence): string {
  if (c.kind === 'none') return `No grid convergence figure: ${gapText(c.reason, c.epsg, c.wkt === true)}.`;
  const d = c.trueNorthFromGridDeg;
  const abs = Math.abs(d).toFixed(2);
  if (abs === '0.00') return 'True north is 0.00° from grid north at the scan centre.';
  return `True north is ${abs}° ${d > 0 ? 'east' : 'west'} of grid north at the scan centre.`;
}

