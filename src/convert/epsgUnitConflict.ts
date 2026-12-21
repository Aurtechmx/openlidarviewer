/**
 * epsgUnitConflict.ts: whether the definition of an EPSG code can stand for
 * coordinates whose own unit is known.
 *
 * A definition written for a code states that code's unit. A file that names
 * the code and declares another unit (EPSG:2229, which is in US survey feet,
 * with a unit key of metres) would then get a definition its own coordinates
 * contradict, 3.28 times out one way or the other, so none is written.
 *
 * Pure data, no DOM.
 */

import type { CrsLinearUnit } from '../io/crs';
import { epsgCrsKind } from './epsg';

const UNIT_NAME = { metre: 'metres', foot: 'feet', 'us-survey-foot': 'US survey feet' } as const;

export interface StatedHorizontalUnit {
  /**
   * The unit the source states for these coordinates, 'unknown' when it states
   * none that can be used (its keys contradict each other); null or absent when
   * the source makes no statement about them.
   */
  readonly unit?: CrsLinearUnit | null;
  /** True when the coordinates are degrees. */
  readonly geographic?: boolean;
}

/**
 * Why the definition of the projected code `epsg` cannot describe coordinates
 * in the unit stated, as a sentence; null when it can, or when the code is not
 * a projected CRS in a named unit.
 */
export function epsgUnitConflict(epsg: number | null, stated: StatedHorizontalUnit): string | null {
  const { kind, unit } = epsgCrsKind(epsg);
  if (kind !== 'projected' || unit == null || !(unit in UNIT_NAME)) return null;
  const defined = `EPSG:${epsg} is defined in ${UNIT_NAME[unit as keyof typeof UNIT_NAME]}`;
  if (stated.geographic === true) return `${defined}, but the source gives its coordinates in degrees.`;
  if (stated.unit == null || stated.unit === unit) return null;
  return stated.unit === 'unknown'
    ? `${defined}, but the source does not confirm that unit: the unit it declares differs or cannot be read.`
    : `${defined}, but the source gives its coordinates in ${UNIT_NAME[stated.unit]}.`;
}

export interface CodeDefinition {
  /** WKT for the code, or null when none is held or it cannot describe the coordinates. */
  readonly wkt: string | null;
  /** Why a held definition is withheld, as a sentence; null when it is not. */
  readonly conflict: string | null;
}

/** `held`, the definition of `epsg` (`wktForEpsg`), for coordinates in the unit stated: withheld when the two disagree. */
export function definitionForStatedUnit(held: string | null, epsg: number | null, stated: StatedHorizontalUnit): CodeDefinition {
  const conflict = held == null ? null : epsgUnitConflict(epsg, stated);
  return { wkt: conflict == null ? held : null, conflict };
}
