/**
 * sessionCrs.ts: the serialized form of a resolved CRS, and its parser.
 *
 * Lifted out of `session.ts` unchanged so the session document and the v8
 * project-frame records can read the SAME CRS shape through the same parser.
 * Two copies of this validation would be two definitions of what a persisted
 * CRS is, and the one that drifted would be the one deciding what a restored
 * measurement's units mean.
 *
 * Pure: no DOM, no proj4.
 */

import { isEpsgCodeInRange, type CrsSource, type ResolvedCrs } from '../geo/CoordinateTypes';

/**
 * A resolved CRS as it is written into a session file. Structurally identical
 * to the in-memory {@link ResolvedCrs}: the encoder has always written the
 * whole record and the parser reads the whole record back, so naming the
 * serialized form is a clarification of the existing contract, not a new shape.
 */
export type SerializedResolvedCrs = ResolvedCrs;

const CRS_KINDS = ['local', 'projected', 'geographic', 'unknown'] as const;
const CRS_SOURCES = [
  'las-vlr',
  'las-evlr',
  'copc-meta',
  'ept-srs',
  'tileset-region',
  'catalog-tile',
  'text-header',
  'e57-header',
  'user-override',
  'format-specification',
  'column-names',
  'default-assumption',
] as const;
// Fails to compile when a CrsSource value is missing from the list above, so a
// session never drops a CRS whose source the app can produce.
const _everySourceListed: Exclude<CrsSource, (typeof CRS_SOURCES)[number]> extends never ? true : never = true;
void _everySourceListed;
const CRS_CONFIDENCES = ['high', 'medium', 'low', 'none'] as const;
const CRS_LINEAR_UNITS = ['metre', 'foot', 'us-survey-foot', 'unknown'] as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Tolerantly parse a serialized resolved CRS. Returns null when the object is
 * missing, not a record, or fails the required-field set. Optional fields
 * (`epsg`, `wkt`) are dropped individually on bad shape; the rest of the
 * resolved CRS still imports. This matches the "v3 optional fields" discipline:
 * a partly-broken record never blocks the rest of the session.
 */
export function parseResolvedCrs(v: unknown): SerializedResolvedCrs | null {
  if (!isRecord(v)) return null;
  // Required fields.
  if (typeof v.name !== 'string' || v.name.length === 0) return null;
  if (typeof v.kind !== 'string' || !CRS_KINDS.includes(v.kind as never)) return null;
  if (typeof v.source !== 'string' || !CRS_SOURCES.includes(v.source as never)) return null;
  if (typeof v.confidence !== 'string' || !CRS_CONFIDENCES.includes(v.confidence as never)) return null;
  if (typeof v.linearUnit !== 'string' || !CRS_LINEAR_UNITS.includes(v.linearUnit as never)) {
    return null;
  }
  if (!isFiniteNumber(v.linearUnitToMetres)) return null;
  if (typeof v.userConfirmed !== 'boolean') return null;
  const out: ResolvedCrs = {
    kind: v.kind as ResolvedCrs['kind'],
    name: v.name,
    linearUnit: v.linearUnit as ResolvedCrs['linearUnit'],
    linearUnitToMetres: v.linearUnitToMetres,
    // A valid non-named horizontal unit is known only by its factor; keep the
    // flag only with a factor that can carry it.
    ...(v.linearUnitByFactor === true && v.linearUnit === 'unknown' && v.linearUnitToMetres > 0 ? { linearUnitByFactor: true as const } : {}),
    source: v.source as ResolvedCrs['source'],
    // Who asserted a catalogue CRS. Dropped on read, a restored catalog-tile
    // record no longer said whose statement the frame rests on.
    ...(typeof v.assertedBy === 'string' && v.assertedBy.length > 0 ? { assertedBy: v.assertedBy } : {}),
    confidence: v.confidence as ResolvedCrs['confidence'],
    userConfirmed: v.userConfirmed,
    // Only a whole number in the EPSG range. Any other value names no CRS, and
    // without a code the session's projected or geographic claim is not restored.
    ...(isEpsgCodeInRange(v.epsg) ? { epsg: v.epsg } : {}),
    ...(typeof v.wkt === 'string' && v.wkt.length > 0 ? { wkt: v.wkt } : {}),
    // The vertical + datum fields. The serializer has always written the whole
    // ResolvedCrs; only these were dropped on the way back in, so a
    // compound-CRS session reopened with its geometry intact and the metadata
    // needed to interpret its heights silently gone.
    ...(isFiniteNumber(v.verticalEpsg) ? { verticalEpsg: v.verticalEpsg } : {}),
    ...(v.verticalEpsgFromName === true ? { verticalEpsgFromName: true as const } : {}),
    ...(typeof v.verticalDatum === 'string' && v.verticalDatum.length > 0
      ? { verticalDatum: v.verticalDatum }
      : {}),
    ...(typeof v.verticalGeoid === 'string' && v.verticalGeoid.length > 0 ? { verticalGeoid: v.verticalGeoid } : {}),
    ...(typeof v.verticalReferenceConflict === 'string' && v.verticalReferenceConflict.length > 0
      ? { verticalReferenceConflict: v.verticalReferenceConflict }
      : {}),
    // A depth axis under a code or name that does not say depth on its own.
    ...(v.verticalAxisDown === true ? { verticalAxisDown: true as const } : {}),
    // A declared vertical unit that could not be read was saved as a
    // non-finite factor, which JSON writes as null. It comes back invalid
    // (NaN), never absent: absent would let heights borrow the horizontal unit.
    ...(isFiniteNumber(v.verticalUnitToMetres) && v.verticalUnitToMetres > 0
      ? { verticalUnitToMetres: v.verticalUnitToMetres }
      : 'verticalUnitToMetres' in v && v.verticalUnitToMetres !== undefined ? { verticalUnitToMetres: Number.NaN } : {}),
    ...(typeof v.verticalLinearUnit === 'string' && CRS_LINEAR_UNITS.includes(v.verticalLinearUnit as never)
      ? { verticalLinearUnit: v.verticalLinearUnit as ResolvedCrs['linearUnit'] }
      : {}),
    ...(typeof v.horizontalDatum === 'string' && v.horizontalDatum.length > 0
      ? { horizontalDatum: v.horizontalDatum }
      : {}),
    // Which specification gives the metres of a `format-specification` frame.
    // The specification fixes Z in metres as well; a session saved before the
    // frame carried that gets it back here.
    ...(v.source === 'format-specification' && (v.formatSpecification === 'glTF' || v.formatSpecification === 'E57')
      ? {
          formatSpecification: v.formatSpecification,
          ...(v.verticalUnitToMetres === undefined ? { verticalUnitToMetres: 1, verticalLinearUnit: 'metre' as const } : {}),
        }
      : {}),
    // The column names that state the unit of a `column-names` frame.
    ...(v.source === 'column-names' && Array.isArray(v.unitColumns) && v.unitColumns.length === 3 && v.unitColumns.every((c) => typeof c === 'string' && c.length > 0)
      ? { unitColumns: v.unitColumns as string[] }
      : {}),
  };
  return out;
}
