/**
 * datumNotes.ts: the sentence parts that describe a datum and its EPSG
 * transformation to WGS 84. The KML and GeoJSON export note
 * (`src/export/lonLatMapper.ts`) and the image layer note
 * (`src/app/imageReproject.ts`) both build their text from these, so the two
 * state the same name, code, method, accuracy and remaining difference.
 */
import type { DatumFamily } from '../convert/epsg';
import { inArea, type GridShift, type Wgs84Transformation } from './datumToWgs84';

export const DATUM_LABEL: Record<DatumFamily, string> = {
  WGS84: 'WGS 84',
  NAD83: 'NAD83',
  NAD27: 'NAD27',
  ETRS89: 'ETRS89',
  GDA94: 'GDA94',
  GDA2020: 'GDA2020',
  NZGD2000: 'NZGD2000',
  CGCS2000: 'CGCS2000',
  OSGB36: 'OSGB36',
  RGF93: 'RGF93',
};

/**
 * Datums whose proj4 definitions here are a null shift to WGS 84
 * (`+towgs84=0,0,0`, or none for the geographic forms), and how far they
 * have moved from WGS 84. Each is fixed to a plate at a reference epoch while
 * WGS 84 follows ITRF, so the difference grows every year. Sizes are PROJ
 * time-dependent pipelines to ITRF2014 at epoch 2026.75: ETRS89 0.93 m at
 * (10 E, 50 N), GDA2020 0.40 m and GDA94 1.97 m at (145 E, 37 S). RGF93 v2b
 * is aligned to ETRS89. NZGD2000 needs the New Zealand deformation model,
 * which PROJ does not have offline; New Zealand moves several centimetres a
 * year, about 1 m since 2000.
 */
export const NULL_SHIFT_SIZE: Partial<Record<DatumFamily, string>> = {
  ETRS89: 'about 1 m',
  RGF93: 'about 1 m',
  GDA94: 'about 2 m',
  GDA2020: 'about 0.4 m',
  NZGD2000: 'about 1 m',
};

/** How the source datum differs from WGS 84, after a transformation is applied. */
export function driftSentence(family: DatumFamily): string {
  if (family === 'NAD83') {
    return 'NAD83 and WGS 84 differ by about 1 to 2 m (0.9 to 1.6 m for NAD83(2011) against WGS 84 in the '
      + 'conterminous United States in 2026).';
  }
  const label = DATUM_LABEL[family];
  return `${label} is fixed to its tectonic plate, so its difference from WGS 84 grows each year.`;
}

/** The size of the difference from WGS 84 that a null transformation leaves in place. */
export function nullTransformationSize(family: DatumFamily, t: Wgs84Transformation): string {
  return family === 'NAD83' ? 'about 1 to 2 m' : NULL_SHIFT_SIZE[family] ?? `up to ${t.accuracyMetres} m`;
}

/**
 * The transformation's name, code, method and published accuracy. A null
 * transformation leaves longitude and latitude unchanged, and the clause says so.
 */
export function transformationClause(t: Wgs84Transformation): string {
  const head = `${t.name} (EPSG:${t.epsg}), `;
  return t.method === 'geocentric-translation'
    ? `${head}a geocentric translation with a published accuracy of ${t.accuracyMetres} m`
    : `${head}a null transformation with a published accuracy of ${t.accuracyMetres} m, so the longitude and latitude are unchanged`;
}

/** The shift's name, code, method, published accuracy and the area that accuracy holds in. */
export function gridShiftClause(s: GridShift): string {
  return `${s.name} (EPSG:${s.epsg}), a ${s.method} with a published accuracy of ${s.accuracyMetres} m in ${s.areaName}`;
}

/**
 * The export note for a grid whose own definition shifts it to WGS 84: the
 * EPSG transformation, its published accuracy and where that accuracy holds.
 * `lon` and `lat` are the scan origin's. Where a neighbour that uses the grid
 * can hold the origin too, no size is given for its positions.
 */
export function gridShiftNote(s: GridShift, lon: number, lat: number): string {
  const inside = inArea(s.area, lon, lat);
  const shared = inside && s.neighbour && inArea(s.neighbour.area, lon, lat) ? s.neighbour.areaName : null;
  const size = inside && !shared ? ` (about ${s.accuracyMetres} m)` : '';
  return `Approximate positions${size}: the source CRS is on ${s.datum}. Datum transformation applied: ${gridShiftClause(s)}.`
    + (shared ? ` In ${shared} the accuracy of this shift is not known.` : '')
    + (inside ? '' : ' The scan origin is outside that area, so the accuracy of its positions is not known.');
}
