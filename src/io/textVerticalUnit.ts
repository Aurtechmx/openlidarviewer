/**
 * textVerticalUnit.ts: the `# vertical-unit:` header line of an OLV XYZ or
 * ASC export.
 *
 * The line states the unit of the heights apart from any vertical CRS, so a
 * unit the source declared without a vertical datum (LAS VerticalUnitsGeoKey
 * 4099 alone) survives the export. It is written for a declared unit; a unit
 * the app borrowed from the horizontal one is written only after Assign or
 * Reproject changes that horizontal unit, marked assumed. Forms:
 *
 *   # vertical-unit: EPSG:9001 metre
 *   # vertical-unit: EPSG:9002 foot (0.3048 m)
 *   # vertical-unit: EPSG:9003 US survey foot (1200/3937 m)
 *   # vertical-unit: 0.01 m per unit        (any other length, exact factor)
 *   # vertical-unit: declared, not readable (the source unit is not a length)
 *   # vertical-unit: EPSG:9003 US survey foot (1200/3937 m), assumed from the source horizontal unit
 *
 * The last form follows an Assign or Reproject that changed the horizontal
 * unit: the source declared no height unit, so its heights were read in its
 * own horizontal unit, and the line keeps that unit with the word "assumed".
 *
 * The reader takes the EPSG unit code or the factor; any other value in an OLV
 * header reads as a declared unit that cannot be read, so no height is
 * converted with a guessed unit.
 *
 * Pure data, no DOM.
 */

import { UNIT_FACTORS } from '../units/units';

const NAMED: ReadonlyArray<{ readonly code: number; readonly toMetres: number; readonly text: string }> = [
  { code: 9001, toMetres: 1, text: 'metre' },
  { code: 9002, toMetres: UNIT_FACTORS.M_PER_FT, text: 'foot (0.3048 m)' },
  { code: 9003, toMetres: UNIT_FACTORS.M_PER_US_FT, text: 'US survey foot (1200/3937 m)' },
];

const LINE = /^#\s*vertical-unit:\s*(.*?)\s*$/;
const CODE = /^EPSG:(\d{4,5})(?:\s.*)?$/;
const ASSUMED_SUFFIX = ', assumed from the source horizontal unit';
const FACTOR = /^(\d+(?:\.\d+)?(?:e[+-]?\d+)?) m per unit$/i;

/**
 * The header line for a declared vertical unit, given as metres per unit, or
 * null when none was declared. A value that is not finite and positive is a
 * declared unit that cannot be read, and says so.
 */
export function verticalUnitComment(toMetres: number | null | undefined, assumed = false): string | null {
  if (toMetres == null) return null;
  if (!(Number.isFinite(toMetres) && toMetres > 0)) return '# vertical-unit: declared, not readable';
  const named = NAMED.find((u) => Math.abs(u.toMetres - toMetres) < 1e-12);
  const line = named ? `# vertical-unit: EPSG:${named.code} ${named.text}` : `# vertical-unit: ${String(toMetres)} m per unit`;
  return assumed ? `${line}${ASSUMED_SUFFIX}` : line;
}

/** Whether a `# vertical-unit:` line marks its unit as assumed from the source horizontal unit. */
export function verticalUnitCommentAssumed(line: string): boolean {
  return LINE.test(line) && line.trimEnd().endsWith(ASSUMED_SUFFIX);
}

/**
 * Metres per unit a `# vertical-unit:` line states: the exact factor of a
 * named unit, the written factor, or NaN for a value that cannot be read.
 * Undefined when the line is not a vertical-unit line.
 */
export function readVerticalUnitComment(line: string): number | undefined {
  const m = LINE.exec(line);
  if (!m) return undefined;
  const value = m[1]!.endsWith(ASSUMED_SUFFIX) ? m[1]!.slice(0, -ASSUMED_SUFFIX.length) : m[1]!;
  const code = CODE.exec(value);
  if (code) return NAMED.find((u) => u.code === Number(code[1]))?.toMetres ?? Number.NaN;
  const factor = FACTOR.exec(value);
  const n = factor ? Number(factor[1]) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : Number.NaN;
}
