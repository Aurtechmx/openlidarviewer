/**
 * wktGridAxes.ts: which way the axes of a projected CRS point, as its WKT
 * states them.
 *
 * True north is measured from the grid's Y axis with X as easting and Y as
 * northing, so it has a value only on a grid whose axes point east and north,
 * or on a polar grid whose axes both point away from the pole.
 */
import { collectWktNodes, parseWkt, wktChildNodes, wktNodeName, type WktNode } from '../../io/wktParser';

/**
 * - `east-north`: east and north, in either order.
 * - `polar`: both north or both south, as on a grid centred on a pole.
 * - `other`: any other direction, or one that contradicts the second.
 * - `none`: no axes, or axes with no direction.
 *
 * The height axis of a 3D projected CRS is left out.
 */
export type StatedAxes = 'east-north' | 'polar' | 'other' | 'none';

/** Codes whose axes point south and west in the EPSG dataset, while PROJ writes their WKT1 with no axes. */
const SOUTH_WEST_CODES: ReadonlySet<number> = new Set([8044, 8045]);
/** The names of those grids, lower case with punctuation removed, for a WKT with no code (WKT1 ESRI). */
const SOUTH_WEST_NAMES: readonly string[] = ['gusterberggridferro', 'ststephengridferro'];
/** Direction words that state none. */
const NO_DIRECTION: readonly string[] = ['', 'UNKNOWN', 'UNSPECIFIED', 'OTHER'];
/** Direction words of a height or depth axis. */
const VERTICAL: readonly string[] = ['UP', 'DOWN'];

export function isSouthWestCode(epsg: number | null | undefined): boolean {
  return epsg != null && SOUTH_WEST_CODES.has(epsg);
}

/** The axis directions the projected CRS in `wkt` states, and whether the CRS is one whose axes point south and west. */
export function wktGridAxes(wkt: string): { readonly axes: StatedAxes; readonly southWest: boolean } {
  const root = parseWkt(wkt);
  const crs = root ? collectWktNodes(root).find((n) => /^(PROJCS|PROJCRS|PROJECTEDCRS)$/.test(n.keyword)) : undefined;
  if (!crs) return { axes: 'none', southWest: false };
  const children = wktChildNodes(crs);
  const stated = children.filter((n) => n.keyword === 'AXIS').map(directionOf).filter((d) => !NO_DIRECTION.includes(d) && !VERTICAL.includes(d));
  const name = (wktNodeName(crs) ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return {
    axes: readAxes(stated),
    southWest: children.some((n) => isSouthWestCode(epsgOf(n))) || SOUTH_WEST_NAMES.includes(name),
  };
}

function readAxes(stated: readonly string[]): StatedAxes {
  if (stated.length === 0) return 'none';
  if (!stated.every((d) => d === 'EAST' || d === 'NORTH' || d === 'SOUTH')) return 'other';
  if (new Set(stated).size === stated.length) return stated.includes('SOUTH') ? 'other' : 'east-north';
  return stated.length === 2 && stated[0] !== 'EAST' ? 'polar' : 'other';
}

/** The EPSG code of an `AUTHORITY["EPSG","8044"]` or `ID["EPSG",8044]` node, or null. */
function epsgOf(n: WktNode): number | null {
  if ((n.keyword !== 'AUTHORITY' && n.keyword !== 'ID') || wktNodeName(n)?.toUpperCase() !== 'EPSG') return null;
  const code = n.children[1];
  return code && (code.type === 'string' || code.type === 'number') ? Number(code.value) : null;
}

/** An axis's direction word, upper case. */
function directionOf(axis: WktNode): string {
  for (const c of axis.children) if (c.type === 'keyword') return c.value.toUpperCase();
  return '';
}
