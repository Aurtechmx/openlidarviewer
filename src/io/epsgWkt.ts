/**
 * epsgWkt.ts — OGC WKT for the EPSG codes OLV can describe exactly.
 *
 * LAS 1.4 requires the CRS as WKT for point data record formats 6-10, with
 * global-encoding bit 4 set. A scan georeferenced by GeoTIFF keys alone (what
 * LAS 1.2 uses, and what many tools emit) has no WKT of its own, so one has to
 * be written for it, and it has to be the right one.
 *
 * Every string this module returns is the one PROJ writes
 * (`projinfo EPSG:<code> -o WKT1_GDAL`): stored whole for the geographic,
 * geocentric and vertical codes (epsgWktTable.ts), and rebuilt from a packed
 * table for the projected codes (epsgProjectedWktTable.ts). The generator
 * compared every one of them with projinfo. The projected set is every EPSG
 * projected CRS that is not deprecated, is in metres, feet or US survey feet,
 * and that PROJ reads back from its WKT1 as the same projection on the same axes.
 *
 * Any other code returns null: a datum is not something to guess at when the
 * difference is metres on the ground, and the LAS 1.4 writer then refuses
 * rather than write a GeoKey-only file that strict readers report as having no
 * CRS.
 *
 * The tables are a static import. Every module that imports this one is loaded
 * on demand, so the tables stay out of the first page load, and a caller that
 * has this module has its answer without waiting.
 */

import { readProjectedWkt, type ProjectedWkt } from './epsgProjectedWkt';
import { PROJECTED_WKT_TABLE } from './epsgProjectedWktTable';
import { STATIC_WKT, VERT_CS_WKT } from './epsgWktTable';

let projected: ProjectedWkt | null = null;

/** The projected codes, unpacked on first use. */
function projectedWkt(): ProjectedWkt {
  return (projected ??= readProjectedWkt(PROJECTED_WKT_TABLE));
}

/**
 * OGC WKT1 for a horizontal (or geocentric) EPSG `code`, or null when this
 * build holds no verified definition for it.
 */
export function wktForEpsg(code: number | null | undefined): string | null {
  if (code == null || !Number.isInteger(code)) return null;
  return STATIC_WKT[code] ?? projectedWkt().get(code);
}

/** Every projected EPSG code {@link wktForEpsg} answers from the packed table, ascending. */
export function projectedWktCodes(): number[] {
  return projectedWkt().codes();
}

/** The name in a WKT1 node's first quoted string. */
function wktName(wkt: string): string | null {
  const m = /^[A-Z_]+\["([^"]*)"/.exec(wkt);
  return m ? m[1] : null;
}

/**
 * A WKT1 compound CRS of a horizontal WKT1 (`PROJCS` or `GEOGCS`) and the
 * stored VERT_CS for `verticalEpsg`, in the form PROJ writes for
 * `EPSG:<h>+<v>`. Null when either half is missing or not WKT1.
 * `verticalName`, with no quote in it, stands for the EPSG name of the VERT_CS.
 */
export function compoundWkt(horizontal: string, verticalEpsg: number | null | undefined, verticalName?: string | null): string | null {
  if (verticalEpsg == null) return null;
  const stored = VERT_CS_WKT[verticalEpsg];
  if (stored == null) return null;
  const vert = verticalName ? `VERT_CS["${verticalName}"${stored.slice(stored.indexOf('"', 9) + 1)}` : stored;
  if (!/^(PROJCS|GEOGCS)\[/.test(horizontal)) return null;
  const h = wktName(horizontal);
  const v = wktName(vert);
  if (h == null || v == null) return null;
  return `COMPD_CS["${h} + ${v}",${horizontal},${vert}]`;
}

/** WKT1 and WKT2 root keywords a coordinate-system WKT can start with. */
const WKT_ROOT =
  /^(PROJCS|GEOGCS|GEOCCS|COMPD_CS|LOCAL_CS|PROJCRS|PROJECTEDCRS|GEOGCRS|GEOGRAPHICCRS|GEODCRS|GEODETICCRS|COMPOUNDCRS|BOUNDCRS|ENGCRS|ENGINEERINGCRS)\s*[[(]/i;

/**
 * True when `text` has the shape of a coordinate-system WKT: a CRS root
 * keyword and balanced brackets outside quoted names. A VERT_CS alone is not
 * accepted because it cannot stand for a point cloud's horizontal frame.
 * This is a shape check, not a parse; it keeps a truncated or empty record
 * from being copied into an output file as if it were a definition.
 */
export function isUsableWkt(text: string | null | undefined): text is string {
  if (text == null) return false;
  const s = text.trim();
  if (!WKT_ROOT.test(s)) return false;
  let depth = 0;
  let quoted = false;
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '[' || ch === '(')) depth++;
    else if (!quoted && (ch === ']' || ch === ')')) {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0 && !quoted && /[\])]$/.test(s);
}
