/**
 * crsStatement.ts: what a source coordinate system states.
 *
 * A source can state a system without an EPSG code or a WKT: GeoKeys with a
 * citation and a unit code, or a vertical datum given by name. The metres that
 * the E57 and glTF specifications give are a rule of the format, not a
 * statement of the file, and are not counted.
 *
 * Pure: no DOM, no I/O. The Export panel loads it at start, so it holds no
 * code tables.
 */

import type { CrsInfo } from '../io/crs';
import { isLinearUnitKnown, resolvedFromCrsInfo, type ResolvedCrs } from '../geo/CoordinateTypes';
import { isLocalLinearUnit, type LocalLinearUnit } from '../geo/CrsOverrideStore';
import type { StatedHorizontalUnit } from './epsgUnitConflict';

export type SourceCrs = CrsInfo | ResolvedCrs;

/** Labels for a system that is not known or not named, and names made from a code. */
const NOT_A_NAME = /^(unknown( crs\b.*)?|crs unknown|unnamed|local coordinates\b.*|epsg:\d.*)$/i;

export const hasText = (s: string | null | undefined): s is string => s != null && s.trim() !== '';

/** The sources of a record that GeoKeys or a WKT of a LAS file can stand behind. */
const LAS_RECORD_SOURCES: ReadonlySet<string> = new Set(['geotiff', 'las-vlr', 'las-evlr', 'copc-meta']);

/** Whether GeoKeys gave a record that has no WKT; every other source gives its code on its own. */
export const fromGeoKeys = (crs: SourceCrs): boolean => !hasText(crs.wkt) && LAS_RECORD_SOURCES.has(crs.source);

function statedName(crs: SourceCrs): string | null | undefined {
  if (!('kind' in crs)) return crs.horizontalUnresolved ? null : crs.name;
  if (crs.kind === 'unknown') return null;
  return crs.kind === 'local' ? crs.localFrameName : crs.name;
}

/** The name the source gives its system, or null for a placeholder or a name made from its code. */
export function ownName(crs: SourceCrs): string | null {
  // The reader puts the code after a name; the CRS override can add what the file declares.
  const name = statedName(crs);
  const bare = name?.replace(/\((?:EPSG:\d+|the file declares [^()]*)\)$/, '');
  const own = bare === name ? name : bare?.trimEnd();
  return hasText(own) && !NOT_A_NAME.test(own.trim()) ? own : null;
}

/** The sources that give a unit and no CRS record: the rule of a format, column names, the header lines of a point list. */
const NO_CRS_RECORD: ReadonlySet<string> = new Set(['format-specification', 'column-names', 'text-header', 'default-assumption']);

/**
 * What a scan with no EPSG code has for a horizontal system: one it names, with
 * the words for it; local coordinates set in the Inspector; a CRS set there
 * that cannot be used; a CRS record that identifies none; or no record.
 */
export type UncodedSystem = { readonly name: string } | 'set-local' | 'set-unusable' | 'not-identified' | 'none';

export function uncodedSystem(source: SourceCrs | null | undefined): UncodedSystem {
  const crs = source == null || 'kind' in source ? source : resolvedFromCrsInfo(source, 'las-vlr');
  if (crs == null) return 'none';
  if (crs.source === 'user-override') return crs.kind === 'local' ? 'set-local' : 'set-unusable';
  const name = ownName(crs);
  if (crs.kind === 'unknown' || (name === null && !hasText(crs.wkt))) return crs.kind === 'local' || NO_CRS_RECORD.has(crs.source) ? 'none' : 'not-identified';
  const what = crs.kind === 'local' ? 'local frame' : crs.kind === 'geocentric' ? 'geocentric CRS' : name === null ? 'CRS' : '';
  return { name: name === null ? `unnamed ${what}` : `${what} ${name}`.trim() };
}

/** Whether the source states the unit of its horizontal axes. */
export function statesUnit(crs: SourceCrs): boolean {
  return crs.formatSpecification === undefined && isLinearUnitKnown(crs);
}

/**
 * Whether anything says what the horizontal axes are: a code, a WKT that gives a horizontal system, a name, a unit, a local
 * frame, a geographic or geocentric system or the rule of the format. A projected system with none of these comes from a CRS
 * record that names no horizontal system.
 */
export function statesHorizontal(crs: SourceCrs | null | undefined): boolean {
  if (crs == null) return false;
  const resolved = 'kind' in crs ? crs.kind !== 'unknown' : crs.horizontalUnresolved !== true;
  return crs.epsg != null || (resolved && hasText(crs.wkt)) || ownName(crs) !== null || isLinearUnitKnown(crs)
    || crs.formatSpecification !== undefined || ('kind' in crs ? resolved && crs.kind !== 'projected' : crs.localFrame === true || crs.isGeographic === true || crs.geocentric === true);
}

/** Whether the record calls its system geographic. */
export const isGeographicRecord = (crs: SourceCrs): boolean => ('kind' in crs ? crs.kind === 'geographic' : crs.isGeographic);

/** The root of a WKT that describes heights only. */
const VERTICAL_ROOT = /^\s*VERT/i;

/**
 * What the source states of x and y, whatever code is given for them: degrees,
 * or the unit of a length, 'unknown' when it is withheld or cannot be read. A
 * record that holds heights only states nothing of them (`unit` null), and
 * `lonLat`, columns named longitude and latitude, then says that they are
 * degrees.
 */
export function statedXY(crs: SourceCrs, lonLat = false): StatedHorizontalUnit {
  const stated = statesHorizontal(crs) || crs.projLinearUnitsKey !== undefined || crs.linearUnitNote !== undefined
    || (hasText(crs.wkt) && !VERTICAL_ROOT.test(crs.wkt));
  return stated ? { unit: crs.linearUnit, geographic: isGeographicRecord(crs) } : { unit: null, geographic: lonLat };
}

/** Whether the source states a local frame, which no map projection places. */
export function isLocalFrame(crs: SourceCrs | null | undefined): boolean {
  return crs != null && ('kind' in crs ? crs.kind === 'local' : crs.localFrame === true);
}

/** The unit of a local frame that a text header can state, or null for any other system or unit. */
export function localUnitOf(crs: SourceCrs | null | undefined): LocalLinearUnit | null {
  return crs != null && isLocalFrame(crs) && isLocalLinearUnit(crs.linearUnit) ? crs.linearUnit : null;
}

function statesVertical(crs: SourceCrs): boolean {
  return crs.verticalEpsg != null || hasText(crs.verticalDatum) || hasText(crs.verticalGeoid) || crs.verticalAxisDown === true
    || (crs.formatSpecification === undefined && crs.verticalUnitToMetres !== undefined);
}

/** Whether a source coordinate system states anything: a code, a WKT, a name, a unit or a height reference. */
export function statesCrs(crs: SourceCrs | null | undefined): boolean {
  return crs != null && (crs.epsg != null || hasText(crs.wkt) || ownName(crs) !== null || statesUnit(crs) || statesVertical(crs));
}
