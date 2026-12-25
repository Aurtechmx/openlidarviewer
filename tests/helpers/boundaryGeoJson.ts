/**
 * boundaryGeoJson.ts: a projected outline written as the GeoJSON a user would
 * choose, through the app's inverse projection.
 */
import { utmConverter } from '../../src/geo/UtmConverter';
import { parseAnalysisBoundary, type AnalysisBoundary } from '../../src/io/analysisBoundary';

export type Outline = ReadonlyArray<readonly [number, number]>;

export function lonLatOf(ring: Outline, epsg: number): Array<[number, number]> {
  return ring.map(([x, y]) => {
    const r = utmConverter.toGeographic({ x, y, z: 0 }, { kind: 'projected', name: `EPSG:${epsg}`, epsg } as never);
    if (!r.ok) throw new Error('no position');
    return [r.value.lon, r.value.lat];
  });
}

/** One Feature with the outline, closed, in longitude and latitude. */
export function boundaryText(ring: Outline, epsg: number, name = 'North pad'): string {
  const c = lonLatOf(ring, epsg);
  return JSON.stringify({ type: 'Feature', properties: { name }, geometry: { type: 'Polygon', coordinates: [[...c, c[0]]] } });
}

export function readBoundary(text: string): AnalysisBoundary {
  const b = parseAnalysisBoundary(new TextEncoder().encode(text));
  if ('refusal' in b) throw new Error(b.refusal);
  return b;
}
