/**
 * las14Availability.ts — whether LAS 1.4 can carry the CRS an export will write.
 *
 * LAS 1.4 stores the CRS as OGC WKT, and this build holds a verified WKT for
 * the EPSG codes `io/epsgWkt.ts` covers. Any other code is refused for LAS 1.4
 * and written as LAS 1.2 GeoTIFF keys. The panels ask here before the user
 * presses Export so the default format is one that can succeed. The answer
 * comes from `planLas14Crs`, the plan the writer itself runs, with the unit
 * facts `lasOutputUnits` gives the converter, so a refusal over the unit of the
 * coordinates or of the heights is known here too. A caller with no resolved
 * CRS (a batch file not yet read) gets the horizontal answer only, and the
 * rest is reported when Export runs.
 *
 * The WKT tables are a static import of this module, so once it has loaded
 * every answer is final: a code is never refused because a table is on its way.
 *
 * Pure: no DOM, no I/O.
 */

import type { CrsInfo } from '../io/crs';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import type { CrsMode } from './types';
import { epsgToProj4 } from './epsg';
import { lasOutputUnits } from './lasOutputUnits';
import { outputCrsKind } from './outputCrsKind';
import { planLas14Crs, type WriteLas14Options } from './writeLas';
import { isUsableWkt } from '../io/epsgWkt';

/** The facts that decide the CRS an export writes. */
export interface Las14Request {
  readonly mode: CrsMode;
  /** The resolved source EPSG, when one is known. */
  readonly sourceEpsg: number | null;
  /** The resolved source WKT; used only when the export keeps the source CRS. */
  readonly sourceWkt: string | null;
  /** The EPSG an assign or reproject writes. */
  readonly targetEpsg: number | null;
  /**
   * The resolved source CRS the export will use, null for a scan with none.
   * Absent when it is not known, which leaves the unit checks to the export.
   */
  readonly sourceCrs?: CrsInfo | ResolvedCrs | null;
  /** Whether the columns of the source are named longitude and latitude. */
  readonly lonLat?: boolean;
}

export type Las14Availability =
  | { readonly ok: true }
  | { readonly ok: false; readonly epsg: number | null; readonly message: string };

/** The EPSG code the output carries, or null when the export writes no code. */
export function las14OutputEpsg(r: Pick<Las14Request, 'mode' | 'sourceEpsg' | 'targetEpsg'>): number | null {
  return r.mode === 'keep' ? r.sourceEpsg : r.targetEpsg;
}

/** Whether the converter moves the coordinates for this request: two different codes with a transform between them. */
function canReproject(r: Las14Request): boolean {
  return r.sourceEpsg != null && r.targetEpsg != null && r.sourceEpsg !== r.targetEpsg && epsgToProj4(r.sourceEpsg) != null && epsgToProj4(r.targetEpsg) != null;
}

/**
 * The unit options the converter would pass the writer for this request, or
 * null when they cannot be known, or when the export is refused for a reason
 * every LAS version shares and the export itself will state.
 */
function unitOptions(r: Las14Request, epsg: number | null): Partial<WriteLas14Options> | null {
  if (r.sourceCrs === undefined) return null;
  const reprojectApplied = r.mode === 'reproject' && canReproject(r);
  const kind = outputCrsKind({ mode: r.mode, reprojectApplied, outEpsg: epsg, ownEpsg: r.sourceCrs?.epsg ?? null, sourceCrs: r.sourceCrs });
  if (!kind.ok) return null;
  const units = lasOutputUnits({ mode: r.mode, sourceCrs: r.sourceCrs, reprojectApplied, outEpsg: epsg, geographic: kind.geographic, lonLat: r.lonLat });
  if (!units.vertical.ok) return null;
  return {
    isGeographic: kind.geographic,
    linearUnitCode: units.linearUnitCode,
    stated: units.stated,
    verticalEpsg: units.vertical.verticalEpsg,
    verticalUnitCode: units.vertical.unitCode,
  };
}

/** Whether LAS 1.4 can be written for this request, and why not when it cannot. */
export function las14Availability(r: Las14Request): Las14Availability {
  // With no transform between the codes, or one code for both, the converter
  // leaves the coordinates in the source CRS and writes the source code.
  const skipped = r.mode === 'reproject' && r.sourceCrs !== undefined && r.sourceEpsg != null && r.targetEpsg != null && !canReproject(r);
  const epsg = skipped ? r.sourceEpsg : las14OutputEpsg(r);
  // The source WKT describes the output only while the CRS is kept.
  const wkt = r.mode === 'keep' ? r.sourceWkt : null;
  if (epsg == null && !isUsableWkt(wkt)) {
    return { ok: false, epsg, message: 'LAS 1.4 point formats 6 and 7 require a coordinate system as OGC WKT. This scan has no known CRS. Supply its actual CRS, or choose XYZ for unreferenced coordinates.' };
  }
  const plan = planLas14Crs({ ...unitOptions(r, epsg), epsg, wkt });
  if (plan.ok) return { ok: true };
  if (plan.reason !== 'no-definition') return { ok: false, epsg, message: `LAS 1.4 cannot be written here. ${plan.detail}` };
  return {
    ok: false,
    epsg,
    message:
      `LAS 1.4 needs the CRS as WKT, and this build has no definition for EPSG:${epsg}. ` +
      'LAS 1.2 records the code as GeoTIFF keys.',
  };
}
