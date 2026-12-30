/**
 * crsRecord.ts: which part of a source coordinate system an output does not
 * hold. An output that records codes only has no place for a name, a unit
 * beside a name, or a vertical datum given in words, so they are compared one
 * by one and the converter lists what is missing.
 *
 * Pure: no DOM, no I/O.
 */

import { crsFromWkt } from '../io/crs';
import { compoundWkt, wktForEpsg } from '../io/epsgWkt';
import { isLinearUnitKnown } from '../geo/CoordinateTypes';
import { getCrsEntry } from '../geo/CrsRegistry';
import { saysMoreThanCode, verticalReferenceFromDatum } from '../geo/height';
import { hasText, isGeographicRecord, localUnitOf, ownName, statesUnit, type SourceCrs } from './crsStatement';
import { epsgCrsKind, epsgLabel, isGeographicEpsg } from './epsg';
import { epsgUnitConflict, statedUnitOf } from './epsgUnitConflict';

/** Whether the source states the unit of its horizontal axes: one the scan is measured in, or the size its unit key gives. */
const givesUnit = (crs: SourceCrs): boolean => isLinearUnitKnown(crs) || crs.projLinearUnitsKeyMetres !== undefined;

/**
 * Whether the assigned code `epsg` stands in the place of a system that says
 * something else. With no code, WKT or name in the source, only its unit can
 * disagree with the code.
 */
export function assignReplaces(crs: SourceCrs | null | undefined, sourceEpsg: number | null, epsg: number): boolean {
  if (sourceEpsg != null) return sourceEpsg !== epsg;
  if (crs == null) return false;
  if (hasText(crs.wkt) || ownName(crs) !== null) return true;
  return givesUnit(crs) && (isGeographicEpsg(epsg) || epsgUnitConflict(epsg, statedUnitOf(crs)) !== null);
}

/**
 * Why the unit the source states for its horizontal axes cannot be read from
 * the code `epsg`, or null when it can or when the source states none.
 */
export function unitBesideCode(crs: SourceCrs, epsg: number): string | null {
  const geographic = isGeographicRecord(crs);
  const stated = geographic || givesUnit(crs) || crs.linearUnitNote !== undefined;
  return stated ? epsgUnitConflict(epsg, { ...statedUnitOf(crs), geographic }) : null;
}

/** Words of a citation that do not tell one system from another. */
const LABEL_WORDS = ['epsg', 'crs', 'pcs', 'gcs', 'name', 'projected', 'geographic', 'coordinate', 'system', 'state', 'plane', 'stateplane', 'zone'];
const UNIT_WORDS: Readonly<Partial<Record<string, readonly string[]>>> = {
  degree: ['degree', 'degrees'],
  metre: ['m', 'metre', 'metres', 'meter', 'meters'],
  foot: ['ft', 'foot', 'feet', 'intl', 'international'],
  'us-survey-foot': ['ft', 'ftus', 'usft', 'us', 'survey', 'foot', 'feet'],
};

/** The words and numbers of a name in one spelling: "WGS_1984_UTM_Zone_05N" gives wgs, 84, utm, zone, 5, n. */
function nameWords(name: string): string[] {
  const text = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    // The Esri names of the state plane systems hold a FIPS zone number beside the zone name.
    .replace(/fips[\s_]*\d+/g, ' ')
    .replace(/(zone[\s_]*\d+)[\s,_]*([ns])(?:orth|outh)(?:ern)?(?:[\s_]+hemisphere)?/g, '$1 $2');
  return (text.match(/\p{L}+|\p{N}+/gu) ?? []).map((w) => w.replace(/^19(?=\d\d$)/, '').replace(/^0+(?=\d)/, ''));
}

/**
 * The name the source gives its system, when it holds a word or a number that
 * the names of the code `epsg`, and of the vertical code written with it, do
 * not: another realisation, a site calibration, a geoid model.
 * Null for a name that is another spelling or a part of the codes' own names.
 */
export function nameBesideCode(crs: SourceCrs, epsg: number, verticalEpsg: number | null): string | null {
  const name = ownName(crs);
  if (name === null) return null;
  const stored = /^[A-Z_]+\["([^"]*)"/.exec(definitionOfCodes(epsg, verticalEpsg) ?? '')?.[1];
  const known = new Set([
    ...[stored, getCrsEntry(epsg)?.label, epsgLabel(epsg)].flatMap((n) => nameWords(n ?? '')),
    ...LABEL_WORDS, ...(UNIT_WORDS[epsgCrsKind(epsg).unit ?? ''] ?? []), String(epsg),
  ]);
  return nameWords(name).every((w) => known.has(w)) ? null : name;
}

/** Whether a text header with no EPSG code leaves out the unit the source states: it holds that of a local frame in a named unit. */
export function unitBesideName(crs: SourceCrs | null | undefined): boolean {
  return crs != null && statesUnit(crs) && localUnitOf(crs) === null;
}

/** What an output holds of the heights: a vertical code, and the compound WKT of the source when it is written as it is. */
export interface WrittenHeights {
  readonly code: number | null | undefined;
  readonly wkt?: string | null;
  /** The output has a line of its own that says z is a depth. */
  readonly axisDown?: boolean;
}

/** Whether z of the source is a depth and `code`, the vertical code written, does not say so. */
export function statesDepthAxis(crs: { readonly verticalAxisDown?: boolean; readonly verticalEpsg?: number | null } | null | undefined, code: number | null | undefined): boolean {
  if (verticalReferenceFromDatum({ verticalEpsg: code ?? undefined }) === 'depth') return false;
  return crs?.verticalAxisDown === true || verticalReferenceFromDatum({ verticalEpsg: crs?.verticalEpsg ?? undefined }) === 'depth';
}

/**
 * What the source says of its heights that the output leaves out, one phrase
 * each. A source with a compound WKT can state more in the GeoKeys beside it,
 * so a written WKT is read and compared. The height unit is not part of it:
 * every output states a declared one or refuses.
 */
export function heightsNotStated(crs: SourceCrs | null | undefined, written: WrittenHeights): string[] {
  if (crs == null) return [];
  const held = hasText(written.wkt) ? crsFromWkt(written.wkt) : null;
  const code = crs.verticalEpsg ?? undefined;
  const { verticalDatum: name, verticalGeoid: geoid, verticalReferenceConflict: conflict } = crs;
  const out: string[] = [];
  if (code !== undefined && written.code == null && held?.verticalEpsg !== code) out.push(`the vertical CRS EPSG:${code}`);
  if (hasText(name) && held?.verticalDatum !== name && (code === undefined || saysMoreThanCode(name, code))) out.push(`the vertical datum name "${name}"`);
  if (hasText(geoid) && held?.verticalGeoid !== geoid) out.push(`the geoid model ${geoid}`);
  if (hasText(conflict) && held?.verticalReferenceConflict !== conflict) out.push(`a vertical name and code that disagree (${conflict})`);
  if (crs.verticalAxisDown === true && written.axisDown !== true && held?.verticalAxisDown !== true && verticalReferenceFromDatum({ verticalEpsg: code }) !== 'depth') out.push('the depth axis');
  return out;
}

/** The vertical code written in the place of the source's own, or null when the source's code or none is written. */
export function verticalCodeReplaced(crs: SourceCrs | null | undefined, written: WrittenHeights): number | null {
  const code = crs?.verticalEpsg;
  if (code == null || written.code == null || written.code === code) return null;
  return hasText(written.wkt) && crsFromWkt(written.wkt).verticalEpsg === code ? null : written.code;
}

const flat = (wkt: string): string => wkt.replace(/\s+/g, '');

/** Whether a source WKT was given and `written`, the definition the output holds or names by code, does not contain it. */
export function wktReplaced(source: string | null | undefined, written: string | null | undefined): boolean {
  return hasText(source) && !(hasText(written) && flat(written).includes(flat(source)));
}

/** The stored definition that a horizontal and a vertical code stand for, or null when none is held. */
export function definitionOfCodes(epsg: number | null, verticalEpsg: number | null): string | null {
  const horizontal = wktForEpsg(epsg);
  return horizontal === null ? null : compoundWkt(horizontal, verticalEpsg) ?? horizontal;
}
