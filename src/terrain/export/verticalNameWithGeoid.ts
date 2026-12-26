/**
 * verticalNameWithGeoid.ts: the vertical CRS name a height raster states when
 * the source names a geoid model.
 *
 * An EPSG code names the datum and not the geoid model behind the heights, so
 * the model travels in the name: the VERT_CS of a .prj and the vertical
 * citation of a GeoTIFF.
 *
 * Pure: no DOM.
 */
import { compareVerticalReferences, type VerticalDeclaration } from '../../geo/frameCompatibility';
import { geoidModelIn } from '../../geo/verticalNames';
import { VERTICAL_CRS_UNITS } from './demGeoTiff';

/**
 * The EPSG name of `epsg` with the source's geoid model after it ("NAVD88
 * height - Geoid12B"). Null when the source names no model, when the EPSG name
 * states it already, and when the name would not read back as the reference
 * the source declares. The files are then written with the EPSG name alone.
 */
export function verticalNameWithGeoid(source: VerticalDeclaration, epsg: number): string | null {
  const plain = VERTICAL_CRS_UNITS[epsg]?.name;
  const model = geoidModelIn(source.verticalGeoid) ?? geoidModelIn(source.verticalDatum);
  if (!plain || !model) return null;
  const agrees = (verticalDatum: string): boolean => compareVerticalReferences(source, { verticalEpsg: epsg, verticalDatum }) === 'same';
  const named = `${plain} - ${model}`;
  return !agrees(plain) && agrees(named) ? named : null;
}
