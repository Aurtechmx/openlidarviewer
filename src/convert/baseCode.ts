/**
 * baseCode.ts: the geographic code of a projected record that is not the
 * system of its coordinates.
 *
 * GeodeticCRSGeoKey (2048) of a projected CRS holds the geographic CRS it is
 * based on, and some files repeat that code in ProjectedCRSGeoKey (3072). When
 * no code names the projection itself, the reader gives the base code. A file
 * that states it for x and y in metres is read in degrees, so an output leaves
 * it out and keeps the name, the unit and the heights.
 *
 * Pure: no DOM, no I/O.
 */

import { isLinearUnitKnown } from '../geo/CoordinateTypes';
import { hasText, ownName, type SourceCrs } from './crsStatement';
import { isGeographicEpsg } from './epsg';

/**
 * The geographic code of a record that calls itself projected, when the unit it
 * states or its values show that the coordinates are not degrees; else null.
 * `fitDegrees` says whether the values fit longitude and latitude, and is asked
 * only when the record states no length. Without it the code stands.
 */
export function baseCodeOf(crs: SourceCrs, fitDegrees: () => boolean = () => true): number | null {
  const projected = 'kind' in crs ? crs.kind === 'projected' : !crs.isGeographic && crs.geocentric !== true && crs.localFrame !== true;
  if (crs.epsg == null || !projected || hasText(crs.wkt) || !isGeographicEpsg(crs.epsg)) return null;
  return isLinearUnitKnown(crs) || !fitDegrees() ? crs.epsg : null;
}

/** `crs`, or the same record with no code when its code is the base of its projection ({@link baseCodeOf}). */
export function withoutBaseCode<T extends SourceCrs>(crs: T, fitDegrees?: () => boolean): T {
  return baseCodeOf(crs, fitDegrees) === null ? crs : { ...crs, epsg: undefined, name: ownName(crs) ?? 'Unknown CRS' };
}
