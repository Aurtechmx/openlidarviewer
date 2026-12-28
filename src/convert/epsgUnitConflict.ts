/**
 * epsgUnitConflict.ts: whether the definition of an EPSG code can stand for
 * coordinates whose own unit is known.
 *
 * A definition written for a code states that code's unit. A file that names
 * the code and declares another unit (EPSG:2229, which is in US survey feet,
 * with a unit key of metres) would then get a definition its own coordinates
 * contradict, 3.28 times out one way or the other, so none is written. The same
 * holds for a geographic code (EPSG:4269) beside coordinates in metres.
 *
 * Pure data, no DOM.
 */

import { metresPerLinearUnit, type CrsLinearUnit } from '../io/crs';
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
  /** The metres in one unit, for a stated length that is not a named unit; read with `unit` 'unknown'. */
  readonly metres?: number;
}

/** The unit the source gives, as the second half of a conflict. */
function sourceGives({ unit, geographic, metres }: StatedHorizontalUnit): string {
  if (geographic === true) return 'but the source gives its coordinates in degrees.';
  if (unit != null && unit !== 'unknown') return `but the source gives its coordinates in ${UNIT_NAME[unit]}.`;
  return metres === undefined
    ? 'but the source does not confirm that unit: the unit it declares differs or cannot be read.'
    : `but the source gives its coordinates in a unit of ${metres} m.`;
}

/**
 * Whether a unit given by its size is `unit` as files round it: a US survey foot
 * is written as 0.3048006 or 0.304801. The two feet are 6.1e-7 m apart, and the
 * international foot is a named unit, so neither is read as the other.
 */
const isRounded = (metres: number | undefined, unit: CrsLinearUnit): boolean =>
  metres !== undefined && Math.abs(metres - metresPerLinearUnit(unit)) < 5e-7;

/**
 * Why the definition of the projected code `epsg` cannot describe coordinates
 * in the unit stated, as a sentence; null when it can, or when the code is not
 * a projected CRS in a named unit.
 */
export function epsgUnitConflict(epsg: number | null, stated: StatedHorizontalUnit): string | null {
  const { kind, unit } = epsgCrsKind(epsg);
  if (kind !== 'projected' || unit == null || !(unit in UNIT_NAME)) return null;
  const own = unit as keyof typeof UNIT_NAME;
  if (stated.geographic !== true && (stated.unit == null || stated.unit === own || isRounded(stated.metres, own))) return null;
  return `EPSG:${epsg} is defined in ${UNIT_NAME[own]}, ${sourceGives(stated)}`;
}

/** What a CRS record holds of its horizontal unit. */
export interface RecordUnit {
  readonly linearUnit: CrsLinearUnit;
  readonly linearUnitToMetres?: number;
  readonly linearUnitByFactor?: boolean;
  readonly projLinearUnitsKey?: CrsLinearUnit;
  readonly projLinearUnitsKeyMetres?: number;
}

/** The unit of the unit key in a record: named, or by its metres. */
export function keyUnitOf({ projLinearUnitsKey: unit, projLinearUnitsKeyMetres: metres }: Partial<RecordUnit>): StatedHorizontalUnit {
  return { unit, ...(metres === undefined ? {} : { metres }) };
}

/**
 * The unit a record states. One the reader withholds, because the unit key
 * disagrees with the code or gives neither metres nor feet, is the unit of the
 * key, and one that is not a named unit is stated by its metres.
 */
export function statedUnitOf(crs: Partial<RecordUnit>): StatedHorizontalUnit {
  if (crs.linearUnit === 'unknown' && crs.projLinearUnitsKey !== undefined) return keyUnitOf(crs);
  return { unit: crs.linearUnit, ...(crs.linearUnitByFactor ? { metres: crs.linearUnitToMetres } : {}) };
}

/**
 * The same for a record and its own code, by the unit the record states. A unit
 * that cannot be read is no conflict: the code gives one. Nor is no record.
 */
export function ownCodeUnitConflict(crs: (Partial<RecordUnit> & { readonly epsg?: number | null }) | null | undefined): string | null {
  if (!crs) return null;
  const stated = statedUnitOf(crs);
  return stated.unit === 'unknown' && stated.metres === undefined ? null : epsgUnitConflict(crs.epsg ?? null, stated);
}

/** The same for a geographic code in degrees and coordinates the source gives in a length. */
export function degreeCodeConflict(epsg: number, stated: StatedHorizontalUnit): string | null {
  const { kind, unit } = epsgCrsKind(epsg);
  if (kind !== 'geographic' || unit !== 'degree' || stated.geographic === true || stated.unit == null) return null;
  return `EPSG:${epsg} is defined in degrees, ${sourceGives(stated)}`;
}

export interface CodeDefinition {
  /** WKT for the code, or null when none is held or it cannot describe the coordinates. */
  readonly wkt: string | null;
  /** Why a held definition is withheld, as a sentence; null when it is not. */
  readonly conflict: string | null;
}

/**
 * Why no definition of `epsg` can stand for coordinates in the unit stated,
 * whether the code is projected or geographic. An unknown unit is no conflict
 * for a geographic code: a system in degrees has no length to state.
 */
export function definitionConflict(epsg: number | null, stated: StatedHorizontalUnit): string | null {
  if (epsg === null) return null;
  const length = stated.metres !== undefined || (stated.unit != null && stated.unit !== 'unknown');
  return epsgUnitConflict(epsg, stated) ?? (length ? degreeCodeConflict(epsg, stated) : null);
}

/** `held`, the definition of `epsg` (`wktForEpsg`), for coordinates in the unit stated: withheld when the two disagree. */
export function definitionForStatedUnit(held: string | null, epsg: number | null, stated: StatedHorizontalUnit): CodeDefinition {
  const conflict = held == null ? null : definitionConflict(epsg, stated);
  return { wkt: conflict == null ? held : null, conflict };
}
