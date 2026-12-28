/**
 * lasOutputUnits.ts: the horizontal and vertical unit facts a LAS export
 * states, decided from the resolved source CRS and the CRS mode.
 *
 * The converter and the LAS 1.4 availability check both read this, so the
 * panel judges a request with the same units the writer is given.
 *
 * Pure: no DOM, no I/O.
 */

import type { CrsInfo, CrsLinearUnit } from '../io/crs';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { spatialContextFrom, type SpatialContext } from '../geo/SpatialContext';
import { isLocalFrame, statedXY, statesCrs, statesUnit } from './crsStatement';
import type { StatedHorizontalUnit } from './epsgUnitConflict';
import { assumedHeightScaleOf, planLasVertical, type LasVerticalPlan } from './lasVerticalIdentity';
import type { CrsMode } from './types';

export interface LasOutputUnitsInput {
  readonly mode: CrsMode;
  /** The resolved source CRS, or null for a scan with none. */
  readonly sourceCrs: CrsInfo | ResolvedCrs | null | undefined;
  /** Whether a reprojection moves the coordinates into the output CRS. */
  readonly reprojectApplied: boolean;
  readonly outEpsg: number | null;
  /** Whether the output coordinates are degrees. */
  readonly geographic: boolean;
  /** Whether the columns of the source are named longitude and latitude. */
  readonly lonLat?: boolean;
}

export interface LasOutputUnits {
  readonly context: SpatialContext;
  /** ProjLinearUnits code of the output coordinates, or null when none is stated. */
  readonly linearUnitCode: number | null;
  /**
   * What is stated of the output coordinates besides their code. For
   * coordinates written unmoved in the CRS of the source it is what the source
   * states; for any other output it is that they are degrees, or null.
   */
  readonly stated: StatedHorizontalUnit | null;
  /** A valid source unit that is not metre, foot or US survey foot, kept in the output. */
  readonly byFactorUnit: boolean;
  readonly vertical: LasVerticalPlan;
}

/** The GeoTIFF linear unit code of a named unit, or null for 'unknown'. */
export function linearUnitGeoKeyCode(unit: CrsLinearUnit): number | null {
  switch (unit) {
    case 'metre': return 9001;
    case 'foot': return 9002;
    case 'us-survey-foot': return 9003;
    default: return null;
  }
}

/**
 * Whether LAS 1.2 can record the unit and the heights of a source that gives no
 * EPSG code. Such a record names no system: a reader takes x and y for lengths
 * on the ground and z for heights. That holds for a projected grid in ground
 * lengths, and for a source that states its heights only. Degrees, a geocentric
 * system, a Mercator grid off true scale at the scan, a system whose type is
 * not known and a vertical axis that points down are not measured here, and
 * their copy would be, so they get no record. A local frame is no coordinate
 * system.
 */
export function unitsHoldWithoutCode(
  sourceCrs: LasOutputUnitsInput['sourceCrs'],
  context: SpatialContext,
  /** Whether x and y are degrees, by the source CRS or by the names of the columns. */
  degrees: boolean,
): boolean {
  return sourceCrs != null && statesCrs(sourceCrs) && !isLocalFrame(sourceCrs) && !degrees && !context.horizontalMetricRefused && !context.verticalAxisDown
    && (context.metricClaimsPermitted || !statesUnit(sourceCrs));
}

/** Decide the unit facts of a LAS export. */
export function lasOutputUnits(input: LasOutputUnitsInput): LasOutputUnits {
  const { mode, sourceCrs, reprojectApplied, outEpsg, geographic, lonLat } = input;
  const context = spatialContextFrom(sourceCrs);
  const inSourceCrs = sourceCrs != null && (mode === 'keep' || (mode === 'reproject' && !reprojectApplied));
  // Linear unit: kept files carry the source unit; output that was ACTUALLY
  // reprojected is in metres (our reproject targets are metric/degree); a
  // SKIPPED reproject leaves the file in its source CRS, so it carries the
  // source unit exactly like keep mode (stamping 9001 on a skipped reproject
  // mislabelled foot data as metres). Assigned tags leave the unit implied by
  // the EPSG. Vertical datum is preserved (no mode moves Z).
  const linearUnitCode =
    mode === 'reproject' && reprojectApplied ? 9001 : inSourceCrs ? linearUnitGeoKeyCode(context.linearUnit) : null;
  return {
    context,
    linearUnitCode,
    stated: inSourceCrs ? statedXY(sourceCrs, lonLat) : geographic ? { geographic } : null,
    byFactorUnit: inSourceCrs && context.linearUnit === 'unknown' && context.linearUnitKnown,
    vertical: planLasVertical(context, sourceCrs != null, mode, assumedHeightScaleOf(outEpsg, geographic)),
  };
}
