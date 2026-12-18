/**
 * trueNorth.ts: the angle between grid north and true north at a point of a
 * projected CRS, for the true-north arrow on the map sheets.
 *
 * Worked from the projection itself: the point is taken to longitude and
 * latitude on the projection's own datum, and the meridian through it is
 * projected a short way either side. The direction of that step on the grid is
 * true north. No datum shift is involved, since the angle is a property of the
 * projection, and both ends of the step are projected forward, so a forward
 * and inverse that are not exact inverses of each other (a series transverse
 * Mercator) add no error.
 */
import proj4 from 'proj4';
import { epsgToProj4 } from '../../convert/epsg';

/**
 * True north at (`x`, `y`) of the CRS `epsg`, in degrees from grid north,
 * clockwise positive (east of grid north). Null when the CRS is unknown, not
 * one proj4 is given a definition for here, geographic (no grid), or the
 * point does not convert.
 */
export function trueNorthFromGridDeg(epsg: number | null | undefined, x: number, y: number): number | null {
  if (epsg == null || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const conv = converterFor(epsg);
  if (!conv) return null;
  try {
    const [lon, lat] = conv.inverse([x, y]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 89.9) return null;
    const step = 1e-4; // degrees of latitude, about 11 m in all
    const [x1, y1] = conv.forward([lon, lat - step / 2]);
    const [x2, y2] = conv.forward([lon, lat + step / 2]);
    const dx = x2 - x1, dy = y2 - y1;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.hypot(dx, dy) === 0) return null;
    return (Math.atan2(dx, dy) * 180) / Math.PI;
  } catch {
    return null;
  }
}

/** Whether OLV holds a projection definition for `epsg` (a geographic CRS has none). */
export function hasProjectionFor(epsg: number): boolean {
  return converterFor(epsg) !== null;
}

/** One converter per EPSG code: the measurement labels ask on every frame. */
interface Converter {
  forward(p: [number, number]): number[];
  inverse(p: [number, number]): number[];
}
const converters = new Map<number, Converter | null>();

function converterFor(epsg: number): Converter | null {
  if (converters.has(epsg)) return converters.get(epsg)!;
  const def = epsgToProj4(epsg);
  let conv: Converter | null = null;
  if (def && !/\+proj=(longlat|latlong|lonlat|latlon)\b/.test(def)) {
    // Longitude and latitude on the projection's own datum: the same datum
    // parameters on both sides, so no shift to WGS 84 moves the meridian.
    const datum = def.match(/\+(?:datum|ellps|towgs84|nadgrids|a|b|rf|R)=\S+/g) ?? [];
    try { conv = proj4(`+proj=longlat ${datum.join(' ')} +no_defs`, def); } catch { conv = null; }
  }
  converters.set(epsg, conv);
  return conv;
}
