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
 *
 * The projection is OLV's own definition for the EPSG code when it holds one.
 * Otherwise it is read from the CRS's WKT: polar stereographic and Krovak East
 * North by polarKrovakWkt.ts, the other methods with proj4's WKT parser where
 * its reading agrees with PROJ (see WKT_METHODS). A WKT whose axes do not point
 * east and north gives no angle (see wktGridAxes.ts).
 */
import proj4 from 'proj4';
import { epsgToProj4 } from '../../convert/epsg';
import { utmPlaceFailure } from '../../geo/UtmConverter';
import { polarOrKrovakDefinition } from './polarKrovakWkt';
import { isSouthWestCode, wktGridAxes } from './wktGridAxes';

/**
 * True north at (`x`, `y`) of the CRS `epsg`, in degrees from grid north,
 * clockwise positive (east of grid north). `wkt` is the CRS's own WKT, read
 * when OLV holds no definition for `epsg` or there is no code. Null when the
 * CRS is unknown, has neither a definition here nor a WKT whose projection
 * OLV reads, is geographic (no grid), its axes do not point east and north,
 * the point does not convert, or it is
 * within 0.1° of a pole, where the angle turns by degrees over a short way and
 * at the pole itself has no value.
 */
export function trueNorthFromGridDeg(
  epsg: number | null | undefined, x: number, y: number, wkt?: string | null,
): number | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const conv = converterFor(epsg, wkt);
  if (!conv) return null;
  try {
    const [lon, lat] = conv.inverse([x, y]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > MAX_LAT) return null;
    if (conv.roundTripTolerance != null) {
      // A WKT reading that does not return to the point is not used.
      const [bx, by] = conv.forward([lon, lat]);
      if (!(Math.abs(bx - x) <= conv.roundTripTolerance && Math.abs(by - y) <= conv.roundTripTolerance)) return null;
    }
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

/**
 * Why no angle is given at a point where the projection has one. `unit`: the unit
 * the file states and its EPSG code contradict each other. `zone`: the point
 * cannot be in the UTM zone of the CRS.
 */
export type TrueNorthGap = 'unit' | 'zone';

/** True north on a map sheet. */
export interface SheetTrueNorth {
  /** The angle from grid north, clockwise positive; NaN with a `gap`. */
  readonly convergenceDeg: number;
  /** Why no angle is given. */
  readonly gap?: TrueNorthGap;
}

/**
 * True north at a point of a scan, as its bearings, the compass and the sheets
 * state it: {@link trueNorthFromGridDeg}, or why none is given. `unitConflict`
 * is what `ownCodeUnitConflict` says of the scan's CRS record.
 */
export function trueNorthAt(
  epsg: number | null | undefined, x: number, y: number, wkt?: string | null, unitConflict?: string | null,
): number | TrueNorthGap | null {
  if (unitConflict) return 'unit';
  return isOutsideZone(converterFor(epsg, wkt), x, y) ? 'zone' : trueNorthFromGridDeg(epsg, x, y, wkt);
}

/** Whether the projection is a UTM zone and the point cannot be in it. */
function isOutsideZone(conv: Converter | null, x: number, y: number): boolean {
  if (conv?.utmZone === undefined || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  let place = [Number.NaN, Number.NaN];
  try { place = conv.inverse([x, y]); } catch { /* a point that does not convert is in no zone */ }
  return utmPlaceFailure(x, y, conv.utmZone, { lon: place[0]!, lat: place[1]! }) !== null;
}

/**
 * Whether OLV can work the projection of `epsg` (or, without a definition for
 * it, of `wkt`). A geographic CRS has none.
 */
export function hasProjectionFor(epsg: number | null | undefined, wkt?: string | null): boolean {
  return converterFor(epsg, wkt) !== null;
}

/** Whether OLV reads the projection from `wkt` and gives no angle because the axes do not point east and north. */
export function gridAxesRefused(epsg: number | null | undefined, wkt?: string | null): boolean {
  return heldConverter(epsg, wkt) === OTHER_AXES;
}

/** Latitude in degrees past which no angle is given. */
const MAX_LAT = 89.9;

/** Grid to longitude and latitude in degrees and back, in the CRS's own units. */
interface Converter {
  forward(p: [number, number]): number[];
  inverse(p: [number, number]): number[];
  /** Set on a converter read from WKT: how far, in CRS units, a point may move on inverse then forward. */
  readonly roundTripTolerance?: number;
  /** The UTM zone, when the projection is one in metres. */
  readonly utmZone?: number;
}

/**
 * One converter per EPSG code or WKT: the measurement labels ask on every
 * frame. A WKT is keyed by a hash of its text and its length.
 */
const converters = new Map<string, Converter | null>();
/** Distinct WKTs held at once; the cache starts again past this. */
const MAX_WKT_ENTRIES = 64;
let wktEntries = 0;

function converterFor(epsg: number | null | undefined, wkt: string | null | undefined): Converter | null {
  const conv = heldConverter(epsg, wkt);
  return conv === OTHER_AXES ? null : conv;
}

/** The converter, null, or {@link OTHER_AXES}. */
function heldConverter(epsg: number | null | undefined, wkt: string | null | undefined): Converter | null {
  const text = typeof wkt === 'string' && wkt.trim() !== '' ? wkt : null;
  if (epsg != null) {
    const key = `epsg:${epsg}`;
    let conv = converters.get(key);
    if (conv === undefined) {
      const def = epsgToProj4(epsg);
      const built = def ? converterFromDef(def) : null;
      // A code OLV defines with no grid (geographic) has none, whatever its WKT says.
      conv = def && !built ? NO_GRID : built;
      converters.set(key, conv);
    }
    if (conv === NO_GRID) return null;
    if (!text) return conv ?? null;
    // The definition is for east and north axes and is never polar, so a WKT that states others is not the grid it describes.
    if (conv) return heldForWkt('axes:', text, () => (['other', 'polar'].includes(wktGridAxes(text).axes) ? OTHER_AXES : null)) ?? conv;
  }
  if (!text) return null;
  const southWest = isSouthWestCode(epsg);
  return heldForWkt(southWest ? 'sw:' : '', text, () => converterFromWkt(text, southWest));
}

/** What `make` reads from a WKT, held by its text and `use`. */
function heldForWkt(use: string, text: string, make: () => Converter | null): Converter | null {
  const key = `wkt:${use}${hashText(text)}:${text.length}`;
  const held = converters.get(key);
  if (held !== undefined) return held;
  if (wktEntries >= MAX_WKT_ENTRIES) {
    for (const k of [...converters.keys()]) if (k.startsWith('wkt:')) converters.delete(k);
    wktEntries = 0;
  }
  const conv = make();
  converters.set(key, conv);
  wktEntries++;
  return conv;
}

/** Marks an EPSG code whose definition here gives no grid. */
const NO_GRID: Converter = { forward: () => [NaN, NaN], inverse: () => [NaN, NaN] };
/** Marks a WKT whose projection OLV reads and whose axes do not point east and north. */
const OTHER_AXES: Converter = { forward: () => [NaN, NaN], inverse: () => [NaN, NaN] };

function converterFromDef(def: string): Converter | null {
  if (/\+proj=(longlat|latlong|lonlat|latlon)\b/.test(def)) return null;
  // Longitude and latitude on the projection's own datum: the same datum
  // parameters on both sides, so no shift to WGS 84 moves the meridian.
  const datum = def.match(/\+(?:datum|ellps|towgs84|nadgrids|a|b|rf|R)=\S+/g) ?? [];
  const zone = /^\+proj=utm .*\+zone=(\d+)/.exec(def)?.[1];
  try {
    const conv = proj4(`+proj=longlat ${datum.join(' ')} +no_defs`, def);
    return zone ? { forward: (p) => conv.forward(p), inverse: (p) => conv.inverse(p), utmZone: Number(zone) } : conv;
  } catch {
    return null;
  }
}

/**
 * The proj4 implementations proj4's WKT parser may resolve to. Checked against PROJ 9.8.1:
 * transverse Mercator, Lambert conformal conic (1SP and 2SP), oblique
 * stereographic, Hotine oblique Mercator, Lambert azimuthal equal area, Albers
 * equal area, Cassini-Soldner and Mercator. Polar stereographic and Krovak are
 * left out: the parser gives them a wrong angle or a wrong point, so
 * polarKrovakWkt.ts reads their parameters.
 */
const WKT_METHODS: readonly string[] = ['tmerc', 'etmerc', 'utm', 'lcc', 'sterea', 'omerc', 'laea', 'aea', 'cass', 'merc'];
/** Method names proj4 maps onto one of those without the variant's own form or orientation. */
const WKT_VARIANTS_REFUSED = /south|west|polar|pole|two.?point|hyperbolic/i;

/** The part of a proj4 projection read here. */
interface WktProjection {
  readonly projName?: string;
  readonly names?: readonly string[];
  readonly to_meter?: number;
  /** Latitude of origin and central meridian, radians. */
  readonly lat0?: number;
  readonly long0?: number;
  /** Scale at the central meridian, and false easting in metres. */
  readonly k0?: number;
  readonly x0?: number;
  forward(p: { x: number; y: number }): { x: number; y: number } | null | undefined;
  inverse(p: { x: number; y: number }): { x: number; y: number } | null | undefined;
}

const DEG = Math.PI / 180;

/** The UTM zone whose parameters a transverse Mercator in metres has, or undefined. */
function utmZoneOf(p: WktProjection): number | undefined {
  const zone = ((p.long0 ?? Number.NaN) / DEG + 183) / 6;
  const isUtm = (p.names ?? []).includes('tmerc') && (p.to_meter ?? 1) === 1 && p.k0 === 0.9996 && p.x0 === 500000 && p.lat0 === 0; // NOSONAR S1244: the numbers a UTM zone is defined with, as the WKT writes them
  return isUtm && Math.abs(zone - Math.round(zone)) < 1e-6 ? Math.round(zone) : undefined;
}

/** `southWest` when the EPSG code beside the WKT names a grid whose axes point south and west. */
function converterFromWkt(wkt: string, southWest: boolean): Converter | null {
  // A WKT opens with a keyword and a bracket; anything else could be taken by
  // proj4 as the name of a definition it holds.
  if (!/^\s*[A-Za-z][A-Za-z0-9_]*\s*\[/.test(wkt)) return null;
  const own = polarOrKrovakDefinition(wkt);
  if (own === null) return null;
  let p: WktProjection;
  try {
    p = proj4.Proj(own ? own.def : wkt) as unknown as WktProjection;
  } catch {
    return null;
  }
  if (!p || typeof p.forward !== 'function' || typeof p.inverse !== 'function') return null;
  if (!own) {
    const impl = p.names ?? [];
    if (!WKT_METHODS.some((m) => impl.includes(m))) return null;
    if (WKT_VARIANTS_REFUSED.test(p.projName ?? '')) return null;
    const stated = wktGridAxes(wkt);
    const atPole = impl.includes('laea') && Math.abs(Math.abs(p.lat0 ?? 0) - Math.PI / 2) < 1e-9;
    if (stated.axes === 'other' || (stated.axes === 'polar' && !atPole)) return OTHER_AXES;
    if (stated.axes === 'none' && (southWest || stated.southWest)) return OTHER_AXES;
  }
  const unit = own ? own.toMetre : p.to_meter;
  const k = typeof unit === 'number' && Number.isFinite(unit) && unit > 0 ? unit : 1;
  // The projection's own forward and inverse, in radians and metres: no datum
  // and no axis order is applied, so X stays easting and Y northing.
  return {
    inverse([x, y]) {
      const r = p.inverse({ x: x * k, y: y * k });
      return r ? [r.x / DEG, r.y / DEG] : [NaN, NaN];
    },
    forward([lon, lat]) {
      const r = p.forward({ x: lon * DEG, y: lat * DEG });
      return r ? [r.x / k, r.y / k] : [NaN, NaN];
    },
    roundTripTolerance: 0.01,
    utmZone: utmZoneOf(p),
  };
}

/** A 53-bit hash of a string (cyrb53). */
function hashText(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
