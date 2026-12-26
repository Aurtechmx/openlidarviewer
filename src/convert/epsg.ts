/**
 * epsg.ts — resolve EPSG codes to proj4 definition strings.
 *
 * proj4 ships only WGS84 (4326) and Web Mercator (3857) built in, so we derive
 * the common parametric families (UTM in several datums) on demand and keep a
 * curated table of widely-used national/regional grids. This covers the great
 * majority of LiDAR/survey CRS without bundling the full EPSG registry or
 * making any network call. Anything unresolved returns null, and the converter
 * refuses to reproject from or to it.
 *
 * Pure data — no DOM, no proj4 import (keeps this leaf trivially testable).
 */

import { EPSG_DATASET_VERSION, GEOGRAPHIC_EPSG_RANGES, GEOGRAPHIC_GRAD_EPSG_RANGES } from './geographicEpsgCodes';
import { GRID_SHIFTS, type GridShift } from '../geo/datumToWgs84';
import {
  COMPOUND_EPSG_RANGES,
  ENGINEERING_EPSG_RANGES,
  GEOCENTRIC_EPSG_RANGES,
  PROJECTED_EPSG_RANGES,
  PROJECTED_FOOT_EPSG_RANGES,
  PROJECTED_OTHER_UNIT_EPSG_RANGES,
  PROJECTED_US_FOOT_EPSG_RANGES,
  VERTICAL_EPSG_RANGES,
} from './epsgCrsKindTable';

/** Curated non-parametric definitions for common named CRS. */
const STATIC_DEFS: Record<number, string> = {
  // Geographic (lon/lat)
  4326: '+proj=longlat +datum=WGS84 +no_defs',
  4269: '+proj=longlat +datum=NAD83 +no_defs',
  4267: '+proj=longlat +datum=NAD27 +no_defs',
  4258: '+proj=longlat +ellps=GRS80 +towgs84=0,0,0 +no_defs', // ETRS89
  4283: '+proj=longlat +ellps=GRS80 +towgs84=0,0,0 +no_defs', // GDA94
  7844: '+proj=longlat +ellps=GRS80 +no_defs', // GDA2020
  4167: '+proj=longlat +ellps=GRS80 +no_defs', // NZGD2000
  4490: '+proj=longlat +ellps=GRS80 +no_defs', // CGCS2000
  4978: '+proj=geocent +datum=WGS84 +units=m +no_defs', // ECEF
  // World projected
  3857: '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +no_defs',
  3395: '+proj=merc +lon_0=0 +k=1 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs',
  // National / regional grids
  27700:
    '+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy +towgs84=446.448,-125.157,542.06,0.15,0.247,0.842,-20.489 +units=m +no_defs', // British National Grid
  2154:
    '+proj=lcc +lat_1=49 +lat_2=44 +lat_0=46.5 +lon_0=3 +x_0=700000 +y_0=6600000 +ellps=GRS80 +towgs84=0,0,0 +units=m +no_defs', // RGF93 / Lambert-93 (France)
  2056:
    '+proj=somerc +lat_0=46.9524055555556 +lon_0=7.43958333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs', // CH1903+ / LV95 (Switzerland)
  3794:
    '+proj=tmerc +lat_0=0 +lon_0=15 +k=0.9999 +x_0=500000 +y_0=-5000000 +ellps=GRS80 +towgs84=0,0,0 +units=m +no_defs', // Slovenia 1996 / Slovene National Grid (D96/TM), on an ETRS89 realization
  2193:
    '+proj=tmerc +lat_0=0 +lon_0=173 +k=0.9996 +x_0=1600000 +y_0=10000000 +ellps=GRS80 +towgs84=0,0,0 +units=m +no_defs', // NZGD2000 / NZTM
  3035:
    '+proj=laea +lat_0=52 +lon_0=10 +x_0=4321000 +y_0=3210000 +ellps=GRS80 +towgs84=0,0,0 +units=m +no_defs', // ETRS89-LAEA Europe
  3577:
    '+proj=aea +lat_1=-18 +lat_2=-36 +lat_0=0 +lon_0=132 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0 +units=m +no_defs', // GDA94 / Australian Albers
  5070:
    '+proj=aea +lat_1=29.5 +lat_2=45.5 +lat_0=23 +lon_0=-96 +x_0=0 +y_0=0 +datum=NAD83 +units=m +no_defs', // NAD83 / CONUS Albers
  6350:
    '+proj=aea +lat_1=29.5 +lat_2=45.5 +lat_0=23 +lon_0=-96 +x_0=0 +y_0=0 +datum=NAD83 +units=m +no_defs', // NAD83(2011) / Conus Albers, on NAD83 as the NAD83(2011) UTM zones are
  5514:
    '+proj=krovak +lat_0=49.5 +lon_0=24.8333333333333 +alpha=30.2881397527778 +k=0.9999 +x_0=0 +y_0=0 +ellps=bessel +towgs84=570.8,85.7,462.8,4.998,1.587,5.261,3.56 +units=m +no_defs', // S-JTSK / Krovák East-North (Czechia). East-North → negated axes → negative easting/northing. The 7-parameter Bursa-Wolf datum shift agrees with authoritative PROJ to ~5 cm on the surveyed reference points (Zenodo 15421291); the naive 3-parameter shift was off by ~10 m.
};

/** True when `code` falls inside one of the flattened inclusive ranges. */
function inRanges(r: readonly number[], code: number): boolean {
  let lo = 0;
  let hi = r.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (code < r[2 * mid]) hi = mid - 1;
    else if (code > r[2 * mid + 1]) lo = mid + 1;
    else return true;
  }
  return false;
}

/**
 * True when an EPSG code names a geographic (longitude/latitude) CRS, 2D or 3D,
 * per the EPSG dataset table in {@link GEOGRAPHIC_EPSG_RANGES}. A fallback for
 * when only a code is known: a resolved CRS's own kind (a WKT, GeoKeys, or the
 * proj4 definition a reprojection used) takes precedence over this. Geocentric
 * codes such as 4978, projected codes such as 4547 (CGCS2000 / 3-degree
 * Gauss-Kruger), and compound codes such as 6349 return false, and so does a
 * code the table does not hold: false here does NOT mean projected. Use
 * {@link epsgCrsKind} when the difference matters.
 */
export function isGeographicEpsg(epsg: number): boolean {
  return Number.isInteger(epsg) && inRanges(GEOGRAPHIC_EPSG_RANGES, epsg);
}

/** The kind of CRS an EPSG code names, or `unknown` when it cannot be determined. */
export type EpsgCrsKind = 'geographic' | 'projected' | 'geocentric' | 'compound' | 'vertical' | 'engineering' | 'unknown';

/** The unit of a CRS's first axis, as far as it is known. */
export type EpsgCrsUnit = 'degree' | 'grad' | 'metre' | 'foot' | 'us-survey-foot' | 'other';

export interface EpsgCrsKindInfo {
  readonly kind: EpsgCrsKind;
  /** The horizontal unit; null for unknown, compound, vertical and engineering codes. */
  readonly unit: EpsgCrsUnit | null;
  /** Where the answer came from: the built-in proj4 registry, the EPSG table, or nowhere. */
  readonly basis: 'registry' | 'epsg-table' | 'none';
}

/** The EPSG dataset version the code tables were generated from (for messages). */
export const EPSG_TABLE_VERSION = EPSG_DATASET_VERSION;

function unitFromProj4(def: string): EpsgCrsUnit {
  const m = /(?:^|\s)\+units=(\S+)/.exec(def);
  if (m == null || m[1] === 'm') return 'metre';
  if (m[1] === 'ft') return 'foot';
  if (m[1] === 'us-ft') return 'us-survey-foot';
  return 'other';
}

/**
 * The kind and horizontal unit of the CRS an EPSG code names. The built-in
 * proj4 registry answers first, then the EPSG dataset tables. A code in
 * neither is `unknown`, and a caller must not read that as projected: it is
 * the case where writing GeoKeys, a scale or a decimal count would be a guess.
 */
export function epsgCrsKind(epsg: number | null | undefined): EpsgCrsKindInfo {
  if (epsg == null || !Number.isInteger(epsg) || epsg <= 0) return { kind: 'unknown', unit: null, basis: 'none' };
  const def = epsgToProj4(epsg);
  if (def != null) {
    if (isGeographicProj4(def)) return { kind: 'geographic', unit: 'degree', basis: 'registry' };
    if (isGeocentricProj4(def)) return { kind: 'geocentric', unit: 'metre', basis: 'registry' };
    return { kind: 'projected', unit: unitFromProj4(def), basis: 'registry' };
  }
  if (inRanges(GEOGRAPHIC_EPSG_RANGES, epsg)) {
    return { kind: 'geographic', unit: inRanges(GEOGRAPHIC_GRAD_EPSG_RANGES, epsg) ? 'grad' : 'degree', basis: 'epsg-table' };
  }
  if (inRanges(PROJECTED_EPSG_RANGES, epsg)) {
    const unit: EpsgCrsUnit = inRanges(PROJECTED_US_FOOT_EPSG_RANGES, epsg)
      ? 'us-survey-foot'
      : inRanges(PROJECTED_FOOT_EPSG_RANGES, epsg)
        ? 'foot'
        : inRanges(PROJECTED_OTHER_UNIT_EPSG_RANGES, epsg)
          ? 'other'
          : 'metre';
    return { kind: 'projected', unit, basis: 'epsg-table' };
  }
  if (inRanges(GEOCENTRIC_EPSG_RANGES, epsg)) return { kind: 'geocentric', unit: 'metre', basis: 'epsg-table' };
  if (inRanges(COMPOUND_EPSG_RANGES, epsg)) return { kind: 'compound', unit: null, basis: 'epsg-table' };
  if (inRanges(VERTICAL_EPSG_RANGES, epsg)) return { kind: 'vertical', unit: null, basis: 'epsg-table' };
  if (inRanges(ENGINEERING_EPSG_RANGES, epsg)) return { kind: 'engineering', unit: null, basis: 'epsg-table' };
  return { kind: 'unknown', unit: null, basis: 'none' };
}

/** True when a proj4 definition describes a longitude/latitude CRS. */
export function isGeographicProj4(def: string | null): boolean {
  return def != null && /(^|\s)\+proj=(longlat|latlong|lonlat|latlon)(\s|$)/.test(def);
}

/**
 * Build a UTM proj4 string. With an explicit `datum` (WGS84/NAD83/NAD27) it is
 * used directly; otherwise the GRS80 ellipsoid with a null Helmert is applied
 * — the right reference for the ETRS89 / GDA families.
 */
function utm(zone: number, opts: { south?: boolean; datum?: string }): string {
  const south = opts.south ? ' +south' : '';
  const ref = opts.datum ? `+datum=${opts.datum}` : '+ellps=GRS80 +towgs84=0,0,0';
  return `+proj=utm +zone=${zone}${south} ${ref} +units=m +no_defs`;
}

/**
 * Resolve an EPSG code to a proj4 definition string, or null when it isn't one
 * we can derive without an external registry.
 *
 *   326zz → WGS84 / UTM zz N        327zz → WGS84 / UTM zz S
 *   269zz → NAD83 / UTM zz N        267zz → NAD27 / UTM zz N
 *   6329+zz → NAD83(2011) / UTM zz N (6330–6348, zones 1N–19N; 6339 is
 *             zone 10N; 6349 is the compound NAD83(2011) + NAVD88 height)
 *   258zz → ETRS89 / UTM zz N (258 = 25800)
 *   283zz → GDA94 / MGA zz S        78zz  → GDA2020 / MGA zz S (7846–7859)
 */
export function epsgToProj4(epsg: number): string | null {
  if (!Number.isInteger(epsg)) return null;
  if (epsg in STATIC_DEFS) return STATIC_DEFS[epsg];

  // WGS84 UTM north / south.
  if (epsg >= 32601 && epsg <= 32660) return utm(epsg - 32600, { datum: 'WGS84' });
  if (epsg >= 32701 && epsg <= 32760) return utm(epsg - 32700, { datum: 'WGS84', south: true });
  // NAD83 / UTM (zones 1–23 N).
  if (epsg >= 26901 && epsg <= 26923) return utm(epsg - 26900, { datum: 'NAD83' });
  // NAD83(2011) / UTM (zones 1–19 N): 6330 is zone 1, so zone = epsg - 6329.
  // 6349 is the compound CRS NAD83(2011) + NAVD88 height, not a UTM zone.
  if (epsg >= 6330 && epsg <= 6348) return utm(epsg - 6329, { datum: 'NAD83' });
  // NAD27 / UTM (zones 1–22 N).
  if (epsg >= 26701 && epsg <= 26722) return utm(epsg - 26700, { datum: 'NAD27' });
  // ETRS89 / UTM (zones 28–38 N).
  if (epsg >= 25828 && epsg <= 25838) return utm(epsg - 25800, {});
  // GDA94 / MGA (zones 48–58 S).
  if (epsg >= 28348 && epsg <= 28358) return utm(epsg - 28300, { south: true });
  // GDA2020 / MGA (zones 46–59 S).
  if (epsg >= 7846 && epsg <= 7859) return utm(epsg - 7800, { south: true });

  return null;
}

/**
 * The geodetic datum family behind an EPSG code we can resolve. Used ONLY for
 * transform honesty (below) — never for the projection math itself.
 */
export type DatumFamily =
  | 'WGS84'
  | 'NAD83'
  | 'NAD27'
  | 'ETRS89'
  | 'GDA94'
  | 'GDA2020'
  | 'NZGD2000'
  | 'CGCS2000'
  | 'OSGB36'
  | 'RGF93';

/** Map a resolvable EPSG code to its datum family, or null when unknown. */
export function epsgDatumFamily(epsg: number): DatumFamily | null {
  if (!Number.isInteger(epsg)) return null;
  // Geographic + world codes.
  if (epsg === 4326 || epsg === 4979 || epsg === 3857 || epsg === 3395 || epsg === 4978) return 'WGS84';
  // 6318 is NAD83(2011) geographic 2D. It has no proj4 definition here; it is
  // named so the longitude/latitude export can attach the NAD83 caveat to it.
  // 6349 is the compound NAD83(2011) + NAVD88 height, whose horizontal part is
  // 6318; it has no proj4 definition here either.
  if (epsg === 4269 || epsg === 6318 || epsg === 6349 || epsg === 5070 || epsg === 6350) return 'NAD83';
  if (epsg === 4267) return 'NAD27';
  if (epsg === 4258 || epsg === 3035 || epsg === 3794) return 'ETRS89';
  if (epsg === 4283 || epsg === 3577) return 'GDA94';
  if (epsg === 7844) return 'GDA2020';
  if (epsg === 4167 || epsg === 2193) return 'NZGD2000';
  if (epsg === 4490) return 'CGCS2000';
  if (epsg === 27700) return 'OSGB36';
  if (epsg === 2154 || epsg === 4171) return 'RGF93';
  // Parametric UTM / MGA families (mirror epsgToProj4's ranges exactly).
  if (epsg >= 32601 && epsg <= 32660) return 'WGS84';
  if (epsg >= 32701 && epsg <= 32760) return 'WGS84';
  if (epsg >= 26901 && epsg <= 26923) return 'NAD83';
  if (epsg >= 6330 && epsg <= 6348) return 'NAD83';
  if (epsg >= 26701 && epsg <= 26722) return 'NAD27';
  if (epsg >= 25828 && epsg <= 25838) return 'ETRS89';
  if (epsg >= 28348 && epsg <= 28358) return 'GDA94';
  if (epsg >= 7846 && epsg <= 7859) return 'GDA2020';
  return null;
}

/**
 * Honesty check for a cross-datum transform our proj4 definitions cannot model
 * faithfully. Returns a human-readable caveat when the requested src→dst pair
 * resolves and proj4 will happily "succeed", but the DATUM leg of the
 * transform is known to be missing or degenerate:
 *
 *   - NAD27 ↔ anything else: proj4js bundles no NADCON/NTv2 distortion grids,
 *     and its `+datum=NAD27` definition then has datum_type PJD_NODATUM, so
 *     the NAD27 leg is a NULL shift. Against PROJ with grids the error is
 *     34.6 m at (-100, 40) and 61.7 m in UTM zone 12 near (-111, 40); it is
 *     larger in Alaska and at datum edges.
 *   - GDA94 ↔ GDA2020: both are defined here as null shifts to WGS84, so the
 *     "transform" applies an IDENTITY datum shift while the true plate-motion
 *     difference is ≈ 1.8 m and growing.
 *
 * Transforms WITHIN one family (e.g. NAD27 UTM zone → NAD27 geographic) are a
 * pure projection change — no datum leg, no caveat. Conventionally-coincident
 * pairs (WGS84↔ETRS89/NZGD2000/CGCS2000/GDA2020, sub-metre by definition at
 * their reference epochs) stay quiet so the warning keeps its signal.
 */
/**
 * The datum families our proj4 definitions realise as an IDENTITY shift to
 * WGS84 and that geodetic convention treats as coincident at their reference
 * epochs (sub-metre). A transform among these is intentionally quiet so the
 * caveat keeps its signal. NAD83 is deliberately NOT in this set: it is also
 * modelled as identity-to-WGS84 here, but it differs from this cluster by
 * ≈ 1–2 m, so it earns its own caveat below.
 */
const WGS84_COINCIDENT: ReadonlySet<DatumFamily> = new Set([
  'WGS84',
  'ETRS89',
  'NZGD2000',
  'CGCS2000',
  'GDA2020',
]);

/**
 * The three degenerate datum-shift classes our proj4 definitions cannot model
 * faithfully, and the grids whose definition carries one published shift for
 * every point (`grid-shift`, {@link GRID_SHIFTS}). `null` means the pair is clean (same family, a pure projection
 * change, or a conventionally-coincident cluster pair) OR unresolvable. This is
 * the SINGLE classification both {@link datumShiftCaveat} (the human warning) and
 * {@link datumShiftAccuracyMetres} (the machine-readable magnitude) read, so the
 * two can never disagree about which pairs are degenerate.
 */
type DatumShiftClass = 'nad27-legless' | 'gda94-gda2020-identity' | 'nad83-wgs84-identity' | 'grid-shift';

/** The published shifts a transform between the two codes applies. */
function gridShiftsBetween(srcEpsg: number, dstEpsg: number): GridShift[] {
  if (srcEpsg === dstEpsg) return [];
  return [srcEpsg, dstEpsg].filter((c) => Object.hasOwn(GRID_SHIFTS, c)).map((c) => GRID_SHIFTS[c]!);
}

function classifyDatumShift(srcEpsg: number, dstEpsg: number): DatumShiftClass | null {
  const a = epsgDatumFamily(srcEpsg);
  const b = epsgDatumFamily(dstEpsg);
  if (gridShiftsBetween(srcEpsg, dstEpsg).length > 0) return 'grid-shift';
  if (a == null || b == null || a === b) return null;
  if (a === 'NAD27' || b === 'NAD27') return 'nad27-legless';
  if ((a === 'GDA94' && b === 'GDA2020') || (a === 'GDA2020' && b === 'GDA94')) {
    return 'gda94-gda2020-identity';
  }
  // NAD83 is realised here as an identity shift to WGS84, but it is offset from
  // the WGS84-coincident cluster (modern WGS84 / ETRS89 / GDA2020) by ≈ 1–2 m
  // in CONUS, and no NADCON/NTv2 grid is applied. Flag the identity so a
  // NAD83 ↔ WGS84/ETRS89 transform is not read as exact.
  if (
    (a === 'NAD83' && WGS84_COINCIDENT.has(b)) ||
    (b === 'NAD83' && WGS84_COINCIDENT.has(a))
  ) {
    return 'nad83-wgs84-identity';
  }
  return null;
}

export function datumShiftCaveat(srcEpsg: number, dstEpsg: number): string | null {
  switch (classifyDatumShift(srcEpsg, dstEpsg)) {
    case 'nad27-legless':
      return (
        'NAD27 datum grids (NADCON/NTv2) are not bundled, so no NAD27 datum shift is applied: ' +
        'the NAD27 leg of this transform is a null shift, and horizontal errors of 10 m or more ' +
        'are expected (tens of metres across the conterminous United States)'
      );
    case 'gda94-gda2020-identity':
      return (
        'GDA94 and GDA2020 are both defined as identity shifts to WGS84 here, so no real ' +
        'datum shift was applied: the true GDA94→GDA2020 difference is ≈ 1.8 m (plate motion)'
      );
    case 'nad83-wgs84-identity':
      return (
        'NAD83 is treated here as identical to WGS 84, but the two differ by about 1 to 2 m ' +
        '(0.9 to 1.6 m for NAD83(2011) against WGS 84 in the conterminous United States in 2026); ' +
        'no NAD83 to WGS 84 transformation was applied'
      );
    case 'grid-shift':
      return gridShiftsBetween(srcEpsg, dstEpsg)
        .map((g) => `the ${g.datum} datum leg is ${g.name} (EPSG:${g.epsg}), a ${g.method} with a published accuracy of `
          + `${g.accuracyMetres} m in ${g.areaName}; elsewhere its accuracy is not known`)
        .join(', and ');
    default:
      return null;
  }
}

/**
 * The estimated horizontal error, in METRES, that the DATUM leg of a src→dst
 * transform introduces given our grid-less / identity proj4 definitions. It is
 * the machine-readable companion to {@link datumShiftCaveat} — the SAME
 * classification decides both — and reports the magnitude the caveat already
 * states in prose, never a fabricated precision:
 *
 *   - NAD27 leg: 10 m — the stated floor ("10 m or more"); the true error grows
 *     larger at datum edges / in Alaska, so this is a lower bound, not a claim.
 *   - GDA94 ↔ GDA2020: 1.8 m — the plate-motion difference the identity omits.
 *   - NAD83 ↔ the WGS84-coincident cluster: 2 m — the conservative top of the
 *     "≈ 1–2 m" offset.
 *   - A grid with a published shift: that shift's published accuracy, or the
 *     sum of both when each side has one. It holds in the shift's own area.
 *
 * Returns `null` when there is NO cross-datum leg to characterise (a same-family
 * projection change, a conventionally-coincident cluster pair, or an
 * unresolvable code): a projection-only transform is not assigned a survey
 * figure, and an unknown datum is reported as unknown, never as zero.
 */
export function datumShiftAccuracyMetres(srcEpsg: number, dstEpsg: number): number | null {
  switch (classifyDatumShift(srcEpsg, dstEpsg)) {
    case 'nad27-legless':
      return 10;
    case 'gda94-gda2020-identity':
      return 1.8;
    case 'nad83-wgs84-identity':
      return 2;
    case 'grid-shift':
      return gridShiftsBetween(srcEpsg, dstEpsg).reduce((sum, g) => sum + g.accuracyMetres, 0);
    default:
      return null;
  }
}

/** A human label for an EPSG code (best-effort, for logs/UI). */
export function epsgLabel(epsg: number): string {
  const NAMED: Record<number, string> = {
    4326: 'WGS 84 (geographic)',
    4269: 'NAD83 (geographic)',
    3857: 'WGS 84 / Web Mercator',
    3395: 'WGS 84 / World Mercator',
    27700: 'OSGB36 / British National Grid',
    2154: 'RGF93 / Lambert-93',
    2193: 'NZGD2000 / NZTM',
    3035: 'ETRS89 / LAEA Europe',
    3577: 'GDA94 / Australian Albers',
    5070: 'NAD83 / CONUS Albers',
    6350: 'NAD83(2011) / Conus Albers',
  };
  if (epsg in NAMED) return NAMED[epsg];
  if (epsg >= 32601 && epsg <= 32660) return `WGS 84 / UTM zone ${epsg - 32600}N`;
  if (epsg >= 32701 && epsg <= 32760) return `WGS 84 / UTM zone ${epsg - 32700}S`;
  if (epsg >= 26901 && epsg <= 26923) return `NAD83 / UTM zone ${epsg - 26900}N`;
  if (epsg >= 25828 && epsg <= 25838) return `ETRS89 / UTM zone ${epsg - 25800}N`;
  if (epsg >= 28348 && epsg <= 28358) return `GDA94 / MGA zone ${epsg - 28300}`;
  if (epsg >= 7846 && epsg <= 7859) return `GDA2020 / MGA zone ${epsg - 7800}`;
  return `EPSG:${epsg}`;
}

/**
 * Read an EPSG code typed into a field. The whole text must be the code: digits
 * only, with an optional `EPSG:` prefix in any case. Returns null for empty
 * text and for anything else, so `4326junk`, `32614.5` and `1e3` are refused
 * instead of being cut down to a different code.
 */
export function parseEpsgField(text: string): number | null {
  const m = /^(?:epsg:)?(\d{1,9})$/i.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** The refusal to show when an EPSG field holds text that is not a code, or null when it is empty or valid. */
export function epsgFieldProblem(text: string, what: string): string | null {
  if (text.trim() === '' || parseEpsgField(text) !== null) return null;
  return `The ${what} EPSG must be a whole number such as 32614, or EPSG:32614.`;
}

/** True when a proj4 definition describes a geocentric (ECEF) CRS. */
export function isGeocentricProj4(def: string | null): boolean {
  return def != null && /(^|\s)\+proj=geocent(\s|$)/.test(def);
}

/** True when `epsg` resolves to a geocentric (ECEF) definition, e.g. 4978. */
export function isGeocentricEpsg(epsg: number): boolean {
  return isGeocentricProj4(epsgToProj4(epsg));
}

/** Why a reprojection to or from a geocentric CRS is refused. */
export const GEOCENTRIC_REPROJECT_REFUSAL =
  'Reprojection to or from a geocentric (ECEF) CRS such as EPSG:4978 is refused, because ' +
  'it needs a full 3-D transform and this converter maps only horizontal X and Y.';

/**
 * The refusal to show when a reproject's source or target field names a
 * geocentric CRS, or null. Empty or invalid fields are left to
 * {@link epsgFieldProblem}.
 */
export function geocentricReprojectProblem(sourceText: string, targetText: string): string | null {
  for (const text of [sourceText, targetText]) {
    const code = parseEpsgField(text);
    if (code !== null && isGeocentricEpsg(code)) return GEOCENTRIC_REPROJECT_REFUSAL;
  }
  return null;
}

/**
 * The refusal for a reproject whose source or target code has no proj4
 * definition here, or null. Equal codes need no transform, and a missing code
 * has its own message.
 */
export function unresolvedReprojectProblem(sourceEpsg: number | null, targetEpsg: number | null): string | null {
  if (sourceEpsg === targetEpsg) return null;
  for (const [what, code] of [['source', sourceEpsg], ['target', targetEpsg]] as const) {
    if (code !== null && epsgToProj4(code) === null) {
      return `Reproject refused: OLV has no projection definition for the ${what} EPSG:${code}, so the coordinates cannot be moved. Choose Keep, or reproject with PROJ, GDAL or PDAL.`;
    }
  }
  return null;
}

/**
 * True when `code` may be written as an EPSG code in a GeoTIFF / LAS GeoKey:
 * an integer in 1024..32766. 32767 is user-defined and 32768..65535 are
 * private (OGC 19-008r4), so those never name an EPSG definition.
 */
export function isGeoTiffEpsgCode(code: number | null | undefined): code is number {
  return code != null && Number.isInteger(code) && code >= 1024 && code <= 32766;
}
