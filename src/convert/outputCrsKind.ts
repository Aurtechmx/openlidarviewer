/**
 * outputCrsKind.ts — whether a converted file's coordinates are degrees.
 *
 * The answer picks the GeoKey that carries the EPSG code (Geographic or
 * ProjectedCSType), the default LAS scale (1e-7 degree or 1 mm) and the ASCII
 * decimal count. It used to fall back to "projected" whenever a code was not
 * known to be geographic, so a geographic code missing from an old table was
 * written as a projected CRS at millidegree precision. A code whose kind
 * cannot be determined now refuses the export instead.
 *
 * Pure data — no DOM.
 */

import type { CrsInfo } from '../io/crs';
import { isLinearUnitKnown, type ResolvedCrs } from '../geo/CoordinateTypes';
import { fromGeoKeys, hasText } from './crsStatement';
import { EPSG_TABLE_VERSION, epsgCrsKind, epsgToProj4, isGeographicProj4, type EpsgCrsUnit } from './epsg';

export type OutputCrsKind =
  | { readonly ok: true; readonly geographic: boolean; readonly unit: EpsgCrsUnit | null }
  | { readonly ok: false; readonly message: string };

export interface OutputCrsKindInput {
  readonly mode: 'keep' | 'assign' | 'reproject';
  readonly reprojectApplied: boolean;
  readonly outEpsg: number | null;
  /** The code the record of the source gives, or null when it gives none. */
  readonly ownEpsg: number | null;
  /** The resolved source CRS, when there is one. */
  readonly sourceCrs: CrsInfo | ResolvedCrs | null | undefined;
}

/**
 * The source CRS's own statement of being geographic, or null when it makes
 * none a writer can rely on: a CrsInfo built from a bare code ('epsg') takes a
 * default of "not geographic", and a resolved CRS of unknown kind says nothing.
 */
function statedGeographic(crs: CrsInfo | ResolvedCrs | null | undefined): boolean | null {
  if (crs == null) return null;
  if ('kind' in crs) {
    if (crs.kind === 'geographic') return true;
    if (crs.kind === 'projected' || crs.kind === 'geocentric') return false;
    return null;
  }
  if (crs.source === 'epsg') return null;
  return crs.isGeographic;
}

/**
 * What the code of a record that calls itself projected says of degrees.
 *
 *   - 'stated': the EPSG table lists the code as a geographic CRS, and the code
 *     stands for the record: it is in ProjectedCRSGeoKey (3072), or it is all
 *     the source gives (an E57 file). The values have to agree
 *     (`mostlyDegrees`): the base code of a grid in metres is found there too.
 *   - 'open': the code is not a projected CRS and does not say what x and y
 *     are, as 4326 in GeodeticCRSGeoKey (2048) names the base of a projection.
 *
 * Null for a code that is projected or not in the table, and for a record with
 * a WKT or a unit that can be used.
 */
export function degreesByCode(crs: CrsInfo | ResolvedCrs | null | undefined): 'stated' | 'open' | null {
  if (crs?.epsg == null || hasText(crs.wkt) || isLinearUnitKnown(crs)) return null;
  if ('kind' in crs ? crs.kind !== 'projected' : crs.isGeographic || crs.geocentric === true) return null;
  const { kind } = epsgCrsKind(crs.epsg);
  if (kind === 'projected' || kind === 'unknown') return null;
  // The reader withholds the unit with a note when 3072 itself holds the code.
  return kind === 'geographic' && (crs.linearUnitNote !== undefined || !fromGeoKeys(crs)) ? 'stated' : 'open';
}

/** `crs` as a geographic record. */
export function asGeographic(crs: CrsInfo | ResolvedCrs): CrsInfo | ResolvedCrs {
  return 'kind' in crs ? { ...crs, kind: 'geographic' } : { ...crs, isGeographic: true };
}

const KIND_PHRASE: Record<string, string> = {
  geocentric: 'a geocentric (ECEF) CRS',
  compound: 'a compound (horizontal + vertical) CRS',
  vertical: 'a vertical CRS',
  engineering: 'an engineering (local) CRS',
};

/** Decide the kind of the output CRS, or refuse when it cannot be determined. */
export function outputCrsKind(input: OutputCrsKindInput): OutputCrsKind {
  const { mode, reprojectApplied, outEpsg, ownEpsg, sourceCrs } = input;
  // A code the record does not give comes from the user.
  const given = outEpsg !== ownEpsg;
  // A CRS read from the file (WKT or GeoKeys) states its own kind, for its own
  // code and for points that stay where they are. A code given for it, or a CRS
  // known only by a code (e.g. an override), is resolved from the code below.
  const stated = given || reprojectApplied ? null : statedGeographic(sourceCrs);
  // A record can call itself projected and give the geographic code it is based on. When that code is assigned, the output is in degrees.
  const assignsDegrees = mode === 'assign' && stated === false && epsgCrsKind(outEpsg).kind === 'geographic';
  if (stated != null && !assignsDegrees) return { ok: true, geographic: stated, unit: null };
  if (outEpsg == null) return { ok: true, geographic: false, unit: null };
  if (reprojectApplied) {
    const def = epsgToProj4(outEpsg);
    if (def != null) return { ok: true, geographic: isGeographicProj4(def), unit: null };
  }
  const info = epsgCrsKind(outEpsg);
  const verb = mode === 'assign' ? 'assigned' : 'exported';
  if (info.kind === 'geographic') return { ok: true, geographic: true, unit: info.unit };
  if (info.kind === 'projected') return { ok: true, geographic: false, unit: info.unit };
  if (info.kind === 'unknown') {
    return {
      ok: false,
      message:
        `EPSG:${outEpsg} was not ${verb}: it is not in the built-in registry or the EPSG ${EPSG_TABLE_VERSION} table, ` +
        'so whether it is a geographic or a projected CRS, and its units, cannot be determined. ' +
        'Check the code, or export without assigning a CRS.',
    };
  }
  if (mode === 'assign' || given) {
    return {
      ok: false,
      message:
        `EPSG:${outEpsg} was not ${verb}: it is ${KIND_PHRASE[info.kind]}, and a point cloud export records a ` +
        `geographic or projected horizontal CRS. ${mode === 'assign' ? 'Assign' : 'Give'} the horizontal CRS (for a compound CRS, its horizontal part); ` +
        'a vertical datum the source declares is carried separately.',
    };
  }
  // Kept or skipped-reproject code-only source of another kind: not degrees.
  return { ok: true, geographic: false, unit: info.unit };
}
