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
import { isLinearUnitKnown, type ResolvedCrs } from '../geo/CoordinateTypes';
import { isLocalLinearUnit, type LocalLinearUnit } from '../geo/CrsOverrideStore';

export type SourceCrs = CrsInfo | ResolvedCrs;

/** Labels for a system that is not known or not named, and names made from a code. */
const NOT_A_NAME = /^(unknown( crs\b.*)?|crs unknown|unnamed|local coordinates\b.*|epsg:\d.*)$/i;

export const hasText = (s: string | null | undefined): s is string => s != null && s.trim() !== '';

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

/** Whether the source states the unit of its horizontal axes. */
export function statesUnit(crs: SourceCrs): boolean {
  return crs.formatSpecification === undefined && isLinearUnitKnown(crs);
}

/**
 * Whether anything says what the horizontal axes are: a code, a WKT, a name, a unit, a local frame or the rule of the format.
 * A projected system with none of these comes from a CRS record that names no horizontal system.
 */
export function statesHorizontal(crs: SourceCrs | null | undefined): boolean {
  return crs != null && (crs.epsg != null || hasText(crs.wkt) || ownName(crs) !== null || isLinearUnitKnown(crs)
    || crs.formatSpecification !== undefined || ('kind' in crs ? crs.kind !== 'unknown' && crs.kind !== 'projected' : crs.localFrame === true || crs.isGeographic === true));
}

/** The unit of a local frame that a text header can state, or null for any other system or unit. */
export function localUnitOf(crs: SourceCrs | null | undefined): LocalLinearUnit | null {
  const local = crs != null && ('kind' in crs ? crs.kind === 'local' : crs.localFrame === true);
  return local && isLocalLinearUnit(crs.linearUnit) ? crs.linearUnit : null;
}

function statesVertical(crs: SourceCrs): boolean {
  return crs.verticalEpsg != null || hasText(crs.verticalDatum) || hasText(crs.verticalGeoid) || crs.verticalAxisDown === true
    || (crs.formatSpecification === undefined && crs.verticalUnitToMetres !== undefined);
}

/** Whether a source coordinate system states anything: a code, a WKT, a name, a unit or a height reference. */
export function statesCrs(crs: SourceCrs | null | undefined): boolean {
  return crs != null && (crs.epsg != null || hasText(crs.wkt) || ownName(crs) !== null || statesUnit(crs) || statesVertical(crs));
}
