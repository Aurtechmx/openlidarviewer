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
}

export interface LasOutputUnits {
  readonly context: SpatialContext;
  /** ProjLinearUnits code of the output coordinates, or null when none is stated. */
  readonly linearUnitCode: number | null;
  /**
   * The unit the source states for coordinates written unmoved in its own CRS,
   * 'unknown' when it is withheld; null when no such statement applies.
   */
  readonly statedUnit: CrsLinearUnit | null;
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

/** Decide the unit facts of a LAS export. */
export function lasOutputUnits(input: LasOutputUnitsInput): LasOutputUnits {
  const { mode, sourceCrs, reprojectApplied, outEpsg, geographic } = input;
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
    statedUnit: inSourceCrs ? context.linearUnit : null,
    byFactorUnit: inSourceCrs && context.linearUnit === 'unknown' && context.linearUnitKnown,
    vertical: planLasVertical(context, sourceCrs != null, mode, assumedHeightScaleOf(outEpsg, geographic)),
  };
}
