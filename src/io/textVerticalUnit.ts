/**
 * textVerticalUnit.ts: the `# vertical-unit:` and `# horizontal-unit:` header
 * lines of an OLV XYZ or ASC export.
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
 * The `# horizontal-unit:` line states the unit of local x and y, which no EPSG
 * code carries. It is a unit only, never a georeference. It is written for
 * metres, international feet and US survey feet, in the first three forms.
 *
 * `# vertical-axis: down` says z is a depth, positive down.
 *
 * Pure data, no DOM.
 */

import { UNIT_FACTORS } from '../units/units';

const NAMED: ReadonlyArray<{ readonly code: number; readonly toMetres: number; readonly text: string }> = [
  { code: 9001, toMetres: 1, text: 'metre' },
  { code: 9002, toMetres: UNIT_FACTORS.M_PER_FT, text: 'foot (0.3048 m)' },
  { code: 9003, toMetres: UNIT_FACTORS.M_PER_US_FT, text: 'US survey foot (1200/3937 m)' },
];

/** Says that z is a depth. Heights take no such line. */
export const DEPTH_AXIS_LINE = '# vertical-axis: down';
const DEPTH_AXIS = /^#\s*vertical-axis:\s*down\s*$/i;
/** Whether a header line says that z is a depth. */
export const isDepthAxisLine = (line: string): boolean => DEPTH_AXIS.test(line);

/** Read on a line with no space at its end. */
const LINE = /^#\s*vertical-unit:\s*(?!\s)(.*)$/;
const HORIZONTAL_LINE = /^#\s*horizontal-unit:\s*(?!\s)(.*)$/;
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
  const text = line.trimEnd();
  return LINE.test(text) && text.endsWith(ASSUMED_SUFFIX);
}

/**
 * Metres per unit a `# vertical-unit:` line states: the exact factor of a
 * named unit, the written factor, or NaN for a value that cannot be read.
 * Undefined when the line is not a vertical-unit line.
 */
export function readVerticalUnitComment(line: string): number | undefined {
  const m = LINE.exec(line.trimEnd());
  if (!m) return undefined;
  const value = m[1]!.endsWith(ASSUMED_SUFFIX) ? m[1]!.slice(0, -ASSUMED_SUFFIX.length) : m[1]!;
  const code = CODE.exec(value);
  if (code) return NAMED.find((u) => u.code === Number(code[1]))?.toMetres ?? Number.NaN;
  const factor = FACTOR.exec(value);
  const n = factor ? Number(factor[1]) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : Number.NaN;
}

/** The header line for the unit of local x and y, given as metres per unit, or null when it is not one of the named units. */
export function horizontalUnitComment(toMetres: number | null | undefined): string | null {
  const named = toMetres == null ? undefined : NAMED.find((u) => Math.abs(u.toMetres - toMetres) < 1e-12);
  return named ? `# horizontal-unit: EPSG:${named.code} ${named.text}` : null;
}

/**
 * Metres per unit a `# horizontal-unit:` line states, or NaN for a value that
 * cannot be read. Undefined when the line is not a horizontal-unit line.
 */
export function readHorizontalUnitComment(line: string): number | undefined {
  const m = HORIZONTAL_LINE.exec(line.trimEnd());
  if (!m) return undefined;
  const code = CODE.exec(m[1]!);
  return NAMED.find((u) => u.code === Number(code?.[1]))?.toMetres ?? Number.NaN;
}
