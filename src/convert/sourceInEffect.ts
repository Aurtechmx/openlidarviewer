/**
 * sourceInEffect.ts: the coordinate system a conversion reads the source
 * coordinates in, and whether its unit is the one the file states.
 *
 * It is the scan's own, except in a reprojection with a typed source code. The
 * code stands in for a scan that has none, and replaces the scan's own when the
 * request says so. What the scan states of its horizontal system (name, WKT,
 * datum, epoch, unit) then describes another one and is not carried over. Its
 * heights are, since no mode moves Z.
 *
 * The converter and the Export panel both ask here, so the panel checks the
 * code the converter uses. Pure: no DOM, no I/O. The panel loads it at start,
 * so it holds no WKT tables.
 */

import { crsFromEpsg, type CrsInfo } from '../io/crs';
import { getCrsEntry } from '../geo/CrsRegistry';
import { baseCodeOf, withoutBaseCode } from './baseCode';
import { fromGeoKeys, hasText, isGeographicRecord, ownName, statesUnit, type SourceCrs } from './crsStatement';
import { isGeographicEpsg } from './epsg';
import { definitionConflict, degreeCodeConflict, epsgUnitConflict, keyUnitOf, statedUnitOf, type StatedHorizontalUnit } from './epsgUnitConflict';
import { asGeographic, degreesByCode } from './outputCrsKind';

export interface SourceInEffect {
  /** The code the coordinates are read in; null when there is none. */
  readonly epsg: number | null;
  /**
   * The record of that system as the writers read it: the scan's own, or that
   * of the typed code with the scan's heights. A geographic code in the
   * projected key of the file makes it geographic when the values fit degrees.
   */
  readonly crs: SourceCrs | null;
  /** The scan's own record, as given. */
  readonly own: SourceCrs | null;
  /** The scan's own code when a typed one replaces it, else null. */
  readonly replaced: number | null;
  /** Whether the scan's own record gives a geographic code as the projected one, over values that fit degrees. */
  readonly ownDegrees: boolean;
  /**
   * A geographic code the scan gives for coordinates that are no degrees, else
   * null. It is the base of a projection the record does not name, so `epsg`,
   * `crs` and `own` are those of a scan with no code.
   */
  readonly baseCode: number | null;
}

/** What a record says of its heights: the name of every such field begins with `vertical`. */
function heightsOf(crs: SourceCrs): Partial<CrsInfo> {
  return Object.fromEntries(Object.entries(crs).filter(([field]) => field.startsWith('vertical')));
}

/**
 * `typed`: the source code of a reprojection, null in the other modes.
 * `replaces`: it stands in the place of the scan's own code. `fitDegrees`:
 * whether most points fit longitude and latitude (`mostlyDegrees`), asked only
 * for a record that needs it.
 */
export function sourceInEffect(given: SourceCrs | null | undefined, typed: number | null | undefined, replaces: boolean, fitDegrees: () => boolean): SourceInEffect {
  if (given == null) return { epsg: typed ?? null, crs: null, own: null, replaced: null, ownDegrees: false, baseCode: null };
  const baseCode = baseCodeOf(given, fitDegrees);
  const own = withoutBaseCode(given, fitDegrees);
  const code = own.epsg ?? null;
  const ownDegrees = degreesByCode(own) === 'stated' && fitDegrees();
  if (code === null || typed == null || typed === code || !replaces) {
    return { epsg: code ?? typed ?? null, crs: ownDegrees ? asGeographic(own) : own, own, replaced: null, ownDegrees, baseCode };
  }
  return { epsg: typed, crs: { ...crsFromEpsg(typed, { isGeographic: isGeographicEpsg(typed) }), ...heightsOf(own) }, own, replaced: code, ownDegrees, baseCode };
}

/** Whether a typed source code stands in the place of what the scan states of its system: a code, the base of its projection, a WKT or a name. */
export function typedCodeReplaces({ epsg, own, replaced, baseCode }: SourceInEffect): boolean {
  if (replaced !== null) return true;
  if (epsg === null || own === null || own.epsg === epsg) return false;
  return baseCode !== null || hasText(own.wkt) || ownName(own) !== null;
}

/** The unit of a record: degrees, or the length it states. */
const unitOf = (crs: SourceCrs): StatedHorizontalUnit => ({ ...statedUnitOf(crs), geographic: isGeographicRecord(crs) });

/** Why {@link SourceInEffect.baseCode} cannot name the coordinates of `own`, as a clause. */
export function baseCodeReason(baseCode: number, own: SourceCrs | null): string {
  return (degreeCodeConflict(baseCode, own ? unitOf(own) : { unit: 'unknown' }) ?? '').replace(/\.$/, '');
}

/** The unit a file states apart from the one its code implies: in a record that calls itself geographic, a unit key, a WKT, or beside no code. */
function unitBesideOwnCode(crs: SourceCrs): StatedHorizontalUnit | null {
  if (isGeographicRecord(crs)) return hasText(crs.wkt) || fromGeoKeys(crs) ? { geographic: true } : null;
  if (crs.projLinearUnitsKey !== undefined) return keyUnitOf(crs);
  return (hasText(crs.wkt) || crs.epsg == null) && statesUnit(crs) ? unitOf(crs) : null;
}

/** Whether a record gives the unit of its heights. */
const statesHeightUnit = (crs: SourceCrs): boolean => crs.verticalLinearUnit !== undefined || crs.verticalUnitToMetres !== undefined;

const KEEP = 'Keep as LAS 1.2';

/**
 * The export that writes the coordinates of `own` as they are, in a file that
 * states the unit of `epsg` for them: Assign, or Keep as LAS 1.2 for heights
 * whose unit neither the record nor its horizontal unit gives, since Assign has
 * no unit to write for those. Heights in a unit that LAS has no code for need
 * the header of a text file. So does the code of a record that calls itself
 * geographic beside it: LAS 1.2 repeats that kind.
 */
export function exportUnderCode(own: SourceCrs | null, epsg: number): string {
  const assign = `Assign EPSG:${epsg}`;
  if (own === null) return assign;
  const declared = statesHeightUnit(own);
  const heights = declared ? own.verticalLinearUnit ?? 'unknown' : own.linearUnit;
  if (heights === 'unknown') return declared || own.linearUnitByFactor ? `${assign} as XYZ` : KEEP;
  return own.epsg === epsg && isGeographicRecord(own) ? `${assign} as XYZ` : assign;
}

/**
 * How to reproject the coordinates of `own` when `epsg` is right for them. Keep
 * writes the record of the file again, so it is a way only for a projected
 * record of that code. Any other record needs the code in the Inspector, which
 * lists some of the systems held here. That is no way for a code in degrees,
 * since heights with no unit take that of x and y, nor for the code of the file
 * beside a unit key, which stays in effect.
 */
function stepUnderCode(own: SourceCrs | null, epsg: number): string {
  const way = exportUnderCode(own, epsg);
  const isOwn = own !== null && own.epsg === epsg;
  if (way !== KEEP || (isOwn && !isGeographicRecord(own) && !isGeographicEpsg(epsg))) return `export with ${way} and reproject that file.`;
  return getCrsEntry(epsg)?.kind === 'projected' && !(isOwn && own.projLinearUnitsKey !== undefined)
    ? `set EPSG:${epsg} in the Inspector and reproject in the Export tab.`
    : `reproject with PROJ, GDAL or PDAL, with EPSG:${epsg} as the source.`;
}

/**
 * The refusal for a reprojection whose source code is defined in another unit
 * than the coordinates, or null. A projected code of the scan is held to the
 * unit of its record. Any other code is held to what the file states apart from
 * its own code: the unit a code implies goes with that code. `lonLat`: the
 * columns of the file are named longitude and latitude, which holds whoever
 * gives the code. With one code for source and target nothing moves.
 */
export function reprojectUnitProblem({ epsg, own, ownDegrees }: SourceInEffect, targetEpsg: number | null, lonLat = false): string | null {
  if (epsg === null || epsg === targetEpsg) return null;
  const isOwn = own !== null && own.epsg === epsg;
  const stated = lonLat ? { geographic: true } : isOwn && !isGeographicEpsg(epsg) ? unitOf(own) : own && unitBesideOwnCode(own);
  if (!stated) return null;
  // Degrees given by the code and the values stand whatever unit key is beside them.
  const conflict = epsgUnitConflict(epsg, stated) ?? (ownDegrees ? null : degreeCodeConflict(epsg, stated));
  if (conflict === null) return null;
  const unit = stated.geographic ? 'degrees' : stated.unit === 'metre' ? 'metres' : null;
  // Heights with no unit stop a move to a projected system, unless the source code replaces the record and is in a length.
  const heightsFirst = targetEpsg !== null && !isGeographicEpsg(targetEpsg) && own !== null && !statesHeightUnit(own)
    && (stated.geographic || (own.epsg == null && own.linearUnit === 'unknown'));
  const underUnit = unit
    ? `${heightsFirst ? 'add a vertical unit to the source file, open it again and ' : ''}give a source EPSG in ${unit}${isOwn ? ' in the Export tab' : ''}.`
    : 'reproject with PROJ, GDAL or PDAL: OLV holds source definitions in metres and degrees only.';
  // The columns are read by these names only where the values fit degrees, so no code in a length is right for them.
  return `Reproject refused: ${conflict} ${lonLat ? 'Its columns are longitude and latitude, so' : `If the code is right, ${stepUnderCode(own, epsg)} If the unit is right,`} ${underUnit}`;
}

/**
 * That a code set in the Inspector is defined in another unit than the file
 * states for its coordinates, as a warning, or null. The code stands: setting
 * it is the way to correct a wrong record. `file`: the record of the file.
 */
export function inspectorUnitWarning(inEffect: SourceCrs | null | undefined, file: SourceCrs | null | undefined): string | null {
  if (inEffect?.source !== 'user-override' || inEffect.epsg == null || inEffect.epsg === file?.epsg) return null;
  const stated = file ? unitBesideOwnCode(file) : null;
  const conflict = stated && definitionConflict(inEffect.epsg, stated);
  return conflict && `${conflict} The code was set in the Inspector, and the coordinates are read in its unit.`;
}
