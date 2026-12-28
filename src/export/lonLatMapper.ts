/**
 * lonLatMapper.ts — mapping local render-space points to longitude/latitude
 * for the KML export.
 *
 * Lived inline in `main.ts`, which left the two behaviours that matter here —
 * declining a CRS the converter cannot handle, and REFUSING a point it cannot
 * convert rather than emitting projected coordinates as degrees — covered by
 * tsc and e2e only. Extracted so both are pinned by unit tests; `main.ts`
 * keeps only the wiring.
 */

import proj4 from 'proj4';

import { utmConverter, decodeUtmEpsg, placeNearestZoneMiddle, utmPlaceFailure } from '../geo/UtmConverter';
import { epsgToProj4, epsgDatumFamily, datumShiftCaveat, type DatumFamily } from '../convert/epsg';
import { ownCodeUnitConflict, statedUnitOf } from '../convert/epsgUnitConflict';
import { exportUnderCode } from '../convert/sourceInEffect';
import { applyWgs84Transformation, geographicBaseEpsg, GRID_SHIFTS, selectWgs84Transformation, WGS84_TRANSFORMATIONS, type Wgs84Transformation } from '../geo/datumToWgs84';
import { DATUM_LABEL, NULL_SHIFT_SIZE, driftSentence, gridShiftNote, nullTransformationSize, transformationClause } from '../geo/datumNotes';
import type { ResolvedCrs } from '../geo/CoordinateTypes';

const WGS84_LONLAT = '+proj=longlat +datum=WGS84 +no_defs';

/** proj4's datum_type for a definition that carries no datum (`PJD_NODATUM`). */
const PJD_NODATUM = 5;

/**
 * Raised when a point cannot be expressed in longitude/latitude. The KML
 * caller declines the whole export: its coordinates are geographic by
 * specification, so one unplaceable feature makes the file wrong rather than
 * incomplete.
 */
export class LonLatConversionError extends Error {}

/**
 * A mapper from LOCAL render space to `[lon, lat, sourceZ]`.
 *
 * The name states the whole contract: the first two ordinates are CONVERTED,
 * the third is NOT. A horizontal reprojection establishes nothing about the
 * vertical axis, so the height that comes out is the height that went in —
 * possibly feet, possibly a local engineering height, possibly an ellipsoidal
 * height, possibly a sign-flipped depth. It was previously returned in an
 * `[lon, lat, alt]` tuple, and the KML writer put it straight into a geometry
 * tagged `absolute`, which asserts metres above mean sea level about a number
 * nothing in this pipeline ever placed on that reference. Consumers must
 * either prove the vertical reference themselves or decline to publish it.
 *
 * `datumCaveat`, when set, says the output is NOT exact WGS 84: the source is
 * on a datum (NAD83, ETRS89, GDA94, GDA2020, NZGD2000, RGF93, OSGB36, CH1903+,
 * S-JTSK). It names the
 * EPSG transformation to WGS 84 that was applied and its published accuracy,
 * or says that none was applied. Every file that states WGS 84
 * longitude/latitude must carry it.
 */
export type LocalToLonLatSourceZ = ((
  p: readonly [number, number, number],
) => [number, number, number]) & {
  readonly datumCaveat?: string | null;
  /**
   * Projected sources only: the same conversion, but the longitude is kept
   * continuous with the scan origin instead of refused outside -180 to 180.
   * A UTM zone 60 scan that crosses 180 degrees gives 180.2 here rather than
   * an error. Writers that split lines at the antimeridian (RFC 7946 section
   * 3.1.9) use it; everything else uses the checked call.
   */
  readonly continuous?: (p: readonly [number, number, number]) => [number, number, number];
};

/** The mapper for a CRS, or the sentence that says why there is none. */
export type LonLatMapperResult =
  | {
    readonly ok: true;
    readonly map: LocalToLonLatSourceZ;
    readonly datumCaveat: string | null;
    /** Set when the grid's own definition shifts it to WGS 84 ({@link GRID_SHIFTS}); the caveat then states that shift. */
    readonly gridShift?: true;
  }
  | { readonly ok: false; readonly reason: string };

/** The refusal for a CRS this mapper has no conversion for at all. */
export const LONLAT_UNSUPPORTED_CRS =
  "This scan's CRS isn't supported for longitude and latitude export yet.";

/** The refusal for a scan with no coordinate system: there is nothing to convert from. */
export const LONLAT_NO_CRS =
  'This scan has no coordinate system, so it cannot be converted to longitude and latitude.';

/**
 * The refusal for a scan that declares a local or engineering frame (a WKT
 * LOCAL_CS or ENGCRS, or a frame its format specification states): the frame
 * is real, it only has no tie to the Earth.
 */
export const LONLAT_LOCAL_FRAME =
  "This scan's coordinate system is a local frame with no tie to the Earth, so it cannot be converted to longitude and latitude.";

/**
 * The refusal for a scan whose origin is withheld because its layer shares a
 * project frame with other loaded scans that sit at other origins.
 */
export const LONLAT_SHARED_FRAME =
  'This scan is placed in a project frame shared with other loaded scans, so the export is not in real-world '
  + 'coordinates. Open the scan on its own to export longitude and latitude.';

/**
 * The refusal for an export whose active scan is not the scan the terrain run
 * read (the active scan is hidden, locked or isolated away): its origin and CRS
 * do not describe the surface, so the export is left in the local frame. The
 * held result belongs to the scan that was active when it ran, so making the
 * scan analysed active is not enough: the step includes a new run.
 */
export const LONLAT_ANCHOR_NOT_ANALYSED =
  'The active scan is not the scan analysed, so this export is not placed in real coordinates. '
  + 'Make the scan analysed the active scan, run terrain analysis again, then export.';

/**
 * The same refusal when the scan analysed is now hidden, locked or isolated
 * away: making it active alone leaves it out of the next run, and any other
 * shown scan would be read with it, so the step shows it and hides the others.
 */
export const LONLAT_ANCHOR_HIDDEN =
  'The active scan is not the scan analysed, and the scan analysed is now hidden, locked or isolated away, so this export is not placed in real coordinates. '
  + 'Show and unlock the scan analysed and hide any other shown scans (or isolate it), make it the active scan, run terrain analysis again, then export.';

/** The same refusal when the scan analysed is shown but another shown scan would also be read by a new run. */
export const LONLAT_ANCHOR_OTHER_SHOWN =
  'The active scan is not the scan analysed, and another shown scan would also be read by a new run, so this export is not placed in real coordinates. '
  + 'Hide the other shown scans (or isolate the scan analysed), make the scan analysed the active scan, run terrain analysis again, then export.';

/** The same refusal when the scan analysed has been closed since the run. */
export const LONLAT_ANCHOR_CLOSED =
  'The active scan is not the scan analysed, and the scan analysed has been closed, so this export is not placed in real coordinates. '
  + 'Open the scan analysed again, make it the active scan, hide any other shown scans, run terrain analysis again, then export.';

/**
 * Where the scan analysed is now, which picks the step: shown and alone in a
 * new run (`run`), hidden, locked or isolated away (`show`), shown beside
 * another scan a new run would read (`hideOthers`), or closed (`reopen`).
 */
export type AnchorStep = 'run' | 'show' | 'hideOthers' | 'reopen';

const ANCHOR_STEP_REFUSAL: Readonly<Record<AnchorStep, string>> = {
  run: LONLAT_ANCHOR_NOT_ANALYSED, show: LONLAT_ANCHOR_HIDDEN, hideOthers: LONLAT_ANCHOR_OTHER_SHOWN, reopen: LONLAT_ANCHOR_CLOSED,
};

/** Whether a refusal is one of those for an active scan that the run did not read. */
export function isAnchorNotAnalysedRefusal(reason: string | null | undefined): boolean {
  return reason != null && Object.values(ANCHOR_STEP_REFUSAL).includes(reason);
}

/**
 * The no-conversion sentence for a CRS that is local or unknown, or null for
 * a CRS that names a place on the Earth. No CRS record (the unknown default)
 * and the user's Local coordinates choice have no coordinate system at all; a
 * declared local frame has one with no tie to the Earth. A declared CRS whose
 * horizontal part could not be read stays with the unsupported sentence.
 */
function localOrUnknownRefusal(resolved: ResolvedCrs | null): string | null {
  if (!resolved) return LONLAT_NO_CRS;
  if (resolved.kind === 'unknown') return resolved.source === 'default-assumption' ? LONLAT_NO_CRS : null;
  if (resolved.kind !== 'local') return null;
  const declared = resolved.localFrameName != null || resolved.formatSpecification != null;
  return declared && resolved.source !== 'user-override' ? LONLAT_LOCAL_FRAME : LONLAT_NO_CRS;
}

/**
 * The name of the local frame a scan declares (a WKT LOCAL_CS or ENGCRS, or a
 * frame its format specification states), or null when it declares none. The
 * user's Local coordinates choice and the unknown default are not declared
 * frames.
 */
export function declaredLocalFrameName(resolved: ResolvedCrs | null): string | null {
  if (localOrUnknownRefusal(resolved) !== LONLAT_LOCAL_FRAME || !resolved) return null;
  return resolved.localFrameName ?? resolved.name ?? null;
}

const NEEDS_TRANSFORM =
  'Longitude and latitude export needs a datum transformation that OLV does not apply yet.';
const REPROJECT_ELSEWHERE = 'Reproject the scan to WGS 84 with PROJ, GDAL or PDAL, then open the result.';

/**
 * The refusal of a projected scan whose stated unit is not that of its code. Its
 * numbers can be in range of the zone in either unit, 3.28 times apart, so the
 * range does not show which one holds, and the way out depends on which is
 * right. For the code it is the export that states the unit of the code. The
 * definitions held here are in metres and degrees only: points in feet need a
 * reprojection elsewhere, and a code in feet is refused for its missing
 * definition unless the file gives metres. The Inspector lists some systems in
 * metres and no State Plane zone, so it can lack the one needed.
 */
function unitRefusal(resolved: ResolvedCrs): string | null {
  const { epsg } = resolved;
  const conflict = ownCodeUnitConflict(resolved);
  if (conflict === null || epsg == null) return null;
  const held = epsgToProj4(epsg) !== null;
  const inMetres = statedUnitOf(resolved).unit === 'metre';
  if (!held && !inMetres) return null;
  const elsewhere = REPROJECT_ELSEWHERE.replace(/^R/, 'r');
  return `${conflict} If the code is right, export with ${exportUnderCode(resolved, epsg)}${held ? ' and open that file.' : `, ${elsewhere.replace('the scan', 'that file')}`} If the unit is right, ${
    inMetres ? 'set the coordinate system the points are in, in the Inspector. If it is not listed there, reproject the scan from that system with PROJ, GDAL or PDAL.' : elsewhere}`;
}

/** Whether a refusal is the one of {@link unitRefusal}: the source gives another unit than its EPSG code. */
export function isUnitRefusal(reason: string): boolean {
  return /^EPSG:\d+ is defined in .+, but the source gives its coordinates in /.test(reason);
}

const REPROJECT_NAD27 =
  'Reproject in OLV applies no NAD27 shift. Reproject the scan to WGS 84 with PROJ, GDAL or PDAL '
  + 'using the NADCON or NTv2 grids, then open the result.';

/** The user-facing refusal for a datum the mapper will not treat as WGS 84. */
export function lonLatDatumRefusal(epsg: number | undefined): string {
  if (epsg == null) {
    return "This scan's CRS has no EPSG code, so its datum cannot be confirmed as WGS 84. "
      + `${NEEDS_TRANSFORM} ${REPROJECT_ELSEWHERE}`;
  }
  const family = epsgDatumFamily(epsg);
  if (family === 'NAD27') {
    // OLV's own Reproject has no NAD27 grids either, so the advice names a
    // grid-capable tool instead of sending the user back to a null shift.
    return `This scan is on NAD27. ${NEEDS_TRANSFORM.replace(/\.$/, ', and')} ${REPROJECT_NAD27}`;
  }
  return family
    ? `This scan is on ${DATUM_LABEL[family]}. ${NEEDS_TRANSFORM} ${REPROJECT_ELSEWHERE}`
    : `This scan's CRS (EPSG:${epsg}) is on a datum OLV cannot confirm as WGS 84. ${NEEDS_TRANSFORM} ${REPROJECT_ELSEWHERE}`;
}

/**
 * The note an export carries for an approximate (NAD83) source. Built from
 * {@link datumShiftCaveat}, so the export and the reprojection warning state
 * the same thing.
 */
function nad83Note(epsg: number): string | null {
  const caveat = datumShiftCaveat(epsg, 4326);
  return caveat
    ? `Approximate positions (about 1 to 2 m): the source CRS is on NAD83. ${caveat}.`
    : null;
}

function nullShiftNote(family: DatumFamily): string | null {
  const size = NULL_SHIFT_SIZE[family];
  if (!size) return null;
  const label = DATUM_LABEL[family];
  return `Approximate positions (${size}): the source CRS is on ${label}, which is treated here as `
    + `identical to WGS 84. ${label} is fixed to its tectonic plate, so the difference grows each `
    + `year; no ${label} to WGS 84 transformation was applied.`;
}

/**
 * The note for a source on which an EPSG transformation to WGS 84 was applied:
 * its name, code, method and published accuracy. A null transformation leaves
 * the values unchanged, so the note says so and keeps the size of the
 * difference from WGS 84.
 */
function appliedTransformationNote(family: DatumFamily, t: Wgs84Transformation): string {
  const head = `the source CRS is on ${DATUM_LABEL[family]}. Datum transformation applied: ${transformationClause(t)}.`;
  if (t.method === 'geocentric-translation') return `Approximate positions (up to ${t.accuracyMetres} m): ${head}`;
  return `Approximate positions (${nullTransformationSize(family, t)}): ${head} ${driftSentence(family)}`;
}

/**
 * The transformation to WGS 84 at each point, and the note the export carries.
 * As in PROJ, each point takes the transformation whose area of use holds it
 * (see {@link selectWgs84Transformation}), so a scan that crosses the edge of
 * an area of use gets the right one on each side. The note names the
 * transformation at the origin, or keeps the gate's note when none applies
 * there, and says when points elsewhere can take another or none.
 */
function transformationAt(
  epsg: number | undefined,
  lon: number,
  lat: number,
  gateCaveat: string | null,
  where = 'at the scan origin',
): { readonly select: (lon: number, lat: number) => Wgs84Transformation | null; readonly caveat: string | null } {
  const family = epsg != null ? epsgDatumFamily(epsg) : null;
  if (!family || family === 'WGS84') return { select: () => null, caveat: gateCaveat };
  const base = epsg != null ? geographicBaseEpsg(epsg) : null;
  const operations = base != null ? WGS84_TRANSFORMATIONS[base] ?? [] : [];
  const select = (x: number, y: number): Wgs84Transformation | null => selectWgs84Transformation(epsg, x, y);
  // Null transformations leave longitude and latitude unchanged, so the choice
  // only moves points where the datum also has a geocentric translation.
  const shifts = operations.some((o) => o.method === 'geocentric-translation');
  const t = select(lon, lat);
  if (t) {
    const others = shifts ? ' Each point takes the transformation PROJ selects where it lies, so points elsewhere in the scan can take another one or none.' : '';
    return { select, caveat: appliedTransformationNote(family, t) + others };
  }
  if (!shifts) return { select, caveat: gateCaveat };
  // The gate's note says no transformation was applied, which is not true of
  // points inside the area of use of a geocentric translation.
  const moved = operations.filter((o) => o.method === 'geocentric-translation');
  const widest = Math.max(...moved.map((o) => o.accuracyMetres));
  const list = moved.map((o) => `${o.name} (EPSG:${o.epsg}, ${o.accuracyMetres} m)`).join(' or ');
  return {
    select,
    caveat: `Approximate positions (up to ${widest} m): the source CRS is on ${DATUM_LABEL[family]}. No EPSG transformation `
      + `to WGS 84 applies ${where}, so positions there are unchanged. ${driftSentence(family)} A point inside `
      + `the area of use of ${list} is moved by that geocentric translation.`,
  };
}

/** Apply the transformation that holds at a converted point, when there is one. */
function toWgs84(select: (lon: number, lat: number) => Wgs84Transformation | null, q: [number, number, number]): [number, number, number] {
  const t = select(q[0], q[1]);
  if (!t) return q;
  const [lon, lat] = applyWgs84Transformation(t, q[0], q[1]);
  return [lon, lat, q[2]];
}

/**
 * The datum gate both paths share. WGS 84 is exact. NAD83 and the null-shift
 * families above are allowed with a note, because the EPSG registry itself
 * gives null transformations to WGS 84 for them (NAD83 EPSG:1188 at 4 m and
 * NAD83(2011) EPSG:9774 at 2 m; ETRS89 and NZGD2000 at 1 m; GDA94 and GDA2020
 * at 3 m). Everything else (NAD27, CGCS2000 with only a ballpark offset, an
 * unknown or missing code) is refused.
 */
function datumNote(epsg: number | undefined): { ok: true; caveat: string | null } | { ok: false; reason: string } {
  const family = epsg != null ? epsgDatumFamily(epsg) : null;
  if (epsg == null || family == null) return { ok: false, reason: lonLatDatumRefusal(epsg) };
  if (family === 'WGS84') return { ok: true, caveat: null };
  if (family === 'NAD83') return { ok: true, caveat: nad83Note(epsg) };
  const note = nullShiftNote(family);
  return note ? { ok: true, caveat: note } : { ok: false, reason: lonLatDatumRefusal(epsg) };
}

/**
 * Check a longitude/latitude pair before it leaves the mapper.
 *
 * Longitude outside [-180, 180] is REFUSED, not wrapped. In a scan the usual
 * cause is a projected coordinate (an easting of 500000, a state plane value)
 * under a geographic label, and wrapping would turn that into a plausible
 * longitude in the wrong place. Data on a 0 to 360 convention is refused too;
 * reprojecting it to WGS 84 in [-180, 180] first is a one-step fix.
 */
function checkedLonLat(lon: number, lat: number, what: string): void {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
    throw new LonLatConversionError(`${what} is not a finite longitude/latitude.`);
  }
  if (lat < -90 || lat > 90) {
    throw new LonLatConversionError(`${what} has latitude ${lat}, outside -90 to 90.`);
  }
  if (lon < -180 || lon > 180) {
    throw new LonLatConversionError(
      `${what} has longitude ${lon}, outside -180 to 180. Longitudes are not wrapped.`,
    );
  }
}

type RawLonLat = (p: readonly [number, number, number]) => [number, number, number];

function withCaveat(fn: RawLonLat, caveat: string | null, continuous?: RawLonLat): LocalToLonLatSourceZ {
  return Object.assign(fn, continuous ? { datumCaveat: caveat, continuous } : { datumCaveat: caveat });
}

/**
 * The checked mapper and its continuous twin from one raw projected
 * conversion. The twin moves the longitude by whole turns to within 180
 * degrees of the origin's longitude; it still refuses a non-finite value or a
 * latitude outside -90 to 90.
 */
function projectedMapper(raw: RawLonLat, originLon: number, what: string, caveat: string | null): LocalToLonLatSourceZ {
  const map: RawLonLat = (p) => {
    const q = raw(p);
    checkedLonLat(q[0], q[1], what);
    return q;
  };
  const continuous: RawLonLat = (p) => {
    const [lon, lat, z] = raw(p);
    checkedLonLat(0, lat, what);
    if (!Number.isFinite(lon)) throw new LonLatConversionError(`${what} is not a finite longitude/latitude.`);
    return [lon + 360 * Math.round((originLon - lon) / 360), lat, z];
  };
  return withCaveat(map, caveat, continuous);
}

/** Where the points to export lie, in the local frame the mapper reads. */
export interface DataExtent { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number }

/** Where the measured points lie, in the frame they are stored in; null when there are none. */
export function extentOf(measurements: readonly { readonly points: readonly (readonly number[])[] }[]): DataExtent | null {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { points } of measurements) {
    for (const [x, y] of points) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return minX <= maxX && minY <= maxY ? { minX, minY, maxX, maxY } : null;
}

/** Where a note on the transformation holds, for a scan judged by its extent. */
const WHERE_IT_LIES = 'where the scan lies';

/**
 * The middle of an extent in degrees, within `limit` of 0 where it reaches it.
 * One wider than `limit` crosses the antimeridian or holds a stray point, and
 * is taken at its lower edge.
 */
function middleOnEarth(lo: number, hi: number, limit: number): number {
  if (lo > limit) return lo;
  if (hi < -limit) return hi;
  const from = Math.max(lo, -limit);
  return hi - lo > limit ? from : (from + Math.min(hi, limit)) / 2;
}

/** An extent in the frame that lies `by` further along. */
export function movedExtent(e: DataExtent | null | undefined, by: readonly number[] | null): DataExtent | null {
  const [dx, dy] = by ?? [0, 0];
  return e ? { minX: e.minX + dx, minY: e.minY + dy, maxX: e.maxX + dx, maxY: e.maxY + dy } : null;
}

/**
 * The LOCAL render-space → [lon, lat, sourceZ] mapper for the resolved CRS,
 * or the reason there is none (unknown/local CRS, a projected CRS the
 * converter does not handle, a datum that would need a transformation OLV does
 * not apply, or coordinates that cannot be in the UTM zone of the CRS).
 *
 * The last is read from the origin and `extent`. The origin alone does not
 * settle it: the origin of a LAS whose first record is 0 0 0 can be 0,0, and the
 * origin of a COPC is the centre of its cube. The scan is refused when no
 * place in the extent can be in the zone either.
 *
 * The one-shot probe proves the ORIGIN converts, which gates the export
 * button; a point far enough from the origin can still leave the grid, so the
 * per-point path throws {@link LonLatConversionError} instead of falling back
 * to raw easting/northing — writing easting 500000 into a KML `<coordinates>`
 * element claims longitude 500000, a corrupt file rather than a degraded one.
 */
export function resolveLocalToLonLat(
  resolved: ResolvedCrs | null,
  origin: readonly number[],
  extent: DataExtent | null = null,
): LonLatMapperResult {
  const noFrame = localOrUnknownRefusal(resolved);
  if (noFrame || !resolved) return { ok: false, reason: noFrame ?? LONLAT_NO_CRS };
  const ox = origin[0] ?? 0;
  const oy = origin[1] ?? 0;
  const oz = origin[2] ?? 0;
  const lies = movedExtent(extent, [ox, oy]);
  if (resolved.kind === 'geographic') {
    // A geographic CRS is passed through with no arithmetic, so the datum is
    // the whole question.
    const gate = datumNote(resolved.epsg);
    if (!gate.ok) return gate;
    // The origin of a COPC or EPT is the centre of a cube as wide as the relief
    // in metres, which in degrees is far from the points or past the pole.
    const x = lies ? middleOnEarth(lies.minX, lies.maxX, 180) : ox;
    const y = lies ? middleOnEarth(lies.minY, lies.maxY, 90) : oy;
    try {
      checkedLonLat(x, y, lies ? 'The scan' : 'The scan origin');
    } catch (e) {
      return { ok: false, reason: (e as Error).message };
    }
    const { select, caveat } = transformationAt(resolved.epsg, x, y, gate.caveat, lies ? WHERE_IT_LIES : undefined);
    const map = withCaveat((p) => {
      const lon = p[0] + ox;
      const lat = p[1] + oy;
      checkedLonLat(lon, lat, 'A point');
      const q = toWgs84(select, [lon, lat, p[2] + oz]);
      checkedLonLat(q[0], q[1], 'A point');
      return q;
    }, caveat);
    return { ok: true, map, datumCaveat: caveat };
  }
  if (resolved.kind === 'projected') {
    const family = resolved.epsg != null ? epsgDatumFamily(resolved.epsg) : null;
    // NAD27 is refused on every path: proj4 has no NAD27 grids and applies a
    // null shift (61.7 m off PROJ in UTM zone 12), and the UTM fast path does
    // not decode it.
    if (family === 'NAD27') return { ok: false, reason: lonLatDatumRefusal(resolved.epsg) };
    const unit = unitRefusal(resolved);
    if (unit) return { ok: false, reason: unit };
    // The same note as the geographic path. A grid whose proj4 definition
    // holds a datum shift (OSGB36, CH1903+, S-JTSK) takes the note of that
    // shift on the general path below.
    const gate = datumNote(resolved.epsg);
    const gateCaveat = gate.ok ? gate.caveat : null;
    // Fast path: the vendored UTM converter handles WGS 84 and NAD83 UTM zones
    // without proj4's general machinery. It uses WGS 84 constants for both, so
    // a NAD83 zone carries the caveat.
    const probe = utmConverter.toGeographic({ x: ox, y: oy, z: oz }, resolved);
    if (probe.ok) {
      const { select, caveat } = transformationAt(resolved.epsg, probe.value.lon, probe.value.lat, gateCaveat);
      const map = projectedMapper((p) => {
        const r = utmConverter.toGeographic(
          { x: p[0] + ox, y: p[1] + oy, z: p[2] + oz },
          resolved,
        );
        if (!r.ok) throw new LonLatConversionError(r.reason);
        // Source Z, deliberately UNCONVERTED and deliberately not called an
        // altitude. The converter's `elevation` is the same value passed back
        // out, so preferring it only made the passthrough harder to see.
        return toWgs84(select, [r.value.lon, r.value.lat, p[2] + oz]);
      }, probe.value.lon, `EPSG:${resolved.epsg} point`, caveat);
      return { ok: true, map, datumCaveat: caveat };
    }
    // General path, which also takes a UTM scan whose origin is outside its zone: any projected CRS with a proj4 definition (national grids
    // like S-JTSK/Krovák, Lambert, Albers). It DECLINES — never approximates —
    // when no definition exists, so the export stays gated rather than writing
    // an easting into a KML <coordinates> element as if it were a longitude.
    // The horizontal axes are reprojected; source Z passes through unconverted,
    // the same contract as the UTM path above.
    const def = resolved.epsg != null ? epsgToProj4(resolved.epsg) : null;
    if (!def) return { ok: false, reason: LONLAT_UNSUPPORTED_CRS };
    // A definition with no datum (PJD_NODATUM) makes proj4 return the point
    // with no datum shift at all. That is right only when the EPSG datum IS
    // WGS 84 (Web Mercator's `+nadgrids=@null`); for anything else it is the
    // same silent null shift that put NAD27 61.7 m off.
    const datumType = (new proj4.Proj(def) as unknown as { datum?: { datum_type?: number } }).datum?.datum_type;
    if (datumType === PJD_NODATUM && family !== 'WGS84') {
      return { ok: false, reason: lonLatDatumRefusal(resolved.epsg) };
    }
    // The proj4 definitions of the datums with an EPSG transformation carry a
    // null shift, so this gives longitude and latitude on the source datum;
    // the transformation is applied after it.
    const projToLonLat = proj4(def, WGS84_LONLAT);
    const placeOf = (x: number, y: number): readonly [number, number] => {
      try {
        const q = projToLonLat.forward([x, y]);
        return [q[0], q[1]];
      } catch {
        return [Number.NaN, Number.NaN];
      }
    };
    // The UTM codes the converter does not read (NAD83(2011), ETRS89, GDA94,
    // GDA2020) take its rule for what can be a place in a zone.
    const zone = /^\+proj=utm .*\+zone=(\d+)/.exec(def)?.[1];
    const outsideZone = (x: number, y: number, lon: number, lat: number): string | null =>
      (zone ? utmPlaceFailure(x, y, Number(zone), { lon, lat })?.reason ?? null : null);
    let [originLon, originLat] = placeOf(ox, oy);
    const refusal = outsideZone(ox, oy, originLon, originLat);
    if (refusal) {
      if (!lies) return { ok: false, reason: refusal };
      const [x, y] = placeNearestZoneMiddle(lies);
      [originLon, originLat] = placeOf(x, y);
      if (outsideZone(x, y, originLon, originLat)) return { ok: false, reason: refusal };
    }
    if (!Number.isFinite(originLon) || !Number.isFinite(originLat)) return { ok: false, reason: LONLAT_UNSUPPORTED_CRS };
    const at = transformationAt(resolved.epsg, originLon, originLat, gateCaveat, refusal ? WHERE_IT_LIES : undefined);
    const select = at.select;
    const shift = resolved.epsg != null && Object.hasOwn(GRID_SHIFTS, resolved.epsg) ? GRID_SHIFTS[resolved.epsg] : undefined;
    const caveat = shift ? gridShiftNote(shift, originLon, originLat) : at.caveat;
    const map = projectedMapper((p) => {
      let out: number[];
      try {
        out = projToLonLat.forward([p[0] + ox, p[1] + oy]);
      } catch (e) {
        throw new LonLatConversionError(
          `EPSG:${resolved.epsg} point could not be reprojected to lon/lat: ${(e as Error).message}`,
        );
      }
      if (!Number.isFinite(out[0]) || !Number.isFinite(out[1])) {
        throw new LonLatConversionError(
          `EPSG:${resolved.epsg} reprojected to a non-finite lon/lat`,
        );
      }
      const outside = outsideZone(p[0] + ox, p[1] + oy, out[0], out[1]);
      if (outside) throw new LonLatConversionError(outside);
      return toWgs84(select, [out[0], out[1], p[2] + oz]);
    }, originLon, `EPSG:${resolved.epsg} point`, caveat);
    return { ok: true, map, datumCaveat: caveat, ...(shift ? { gridShift: true as const } : {}) };
  }
  return { ok: false, reason: LONLAT_UNSUPPORTED_CRS };
}

/**
 * The CRS and datum gates of {@link resolveLocalToLonLat} without an origin:
 * the refusal a scan in this CRS gets whatever its position, or null when the
 * CRS itself converts. A UTM code that converts can still be refused for
 * coordinates that cannot be in its zone; only the full resolver checks that.
 */
export function lonLatCrsRefusal(resolved: ResolvedCrs | null): string | null {
  const noFrame = localOrUnknownRefusal(resolved);
  if (noFrame || !resolved) return noFrame ?? LONLAT_NO_CRS;
  if (resolved.kind === 'geographic') {
    const gate = datumNote(resolved.epsg);
    return gate.ok ? null : gate.reason;
  }
  if (resolved.kind !== 'projected') return LONLAT_UNSUPPORTED_CRS;
  const family = resolved.epsg != null ? epsgDatumFamily(resolved.epsg) : null;
  if (family === 'NAD27') return lonLatDatumRefusal(resolved.epsg);
  const unit = unitRefusal(resolved);
  if (unit) return unit;
  if (resolved.epsg != null && decodeUtmEpsg(resolved.epsg)) return null;
  const def = resolved.epsg != null ? epsgToProj4(resolved.epsg) : null;
  if (!def) return LONLAT_UNSUPPORTED_CRS;
  const datumType = (new proj4.Proj(def) as unknown as { datum?: { datum_type?: number } }).datum?.datum_type;
  if (datumType === PJD_NODATUM && family !== 'WGS84') return lonLatDatumRefusal(resolved.epsg);
  return null;
}

/**
 * The mapper alone, or null when {@link resolveLocalToLonLat} refuses. Callers
 * that show the user why use {@link resolveLocalToLonLat} directly.
 */
export function makeLocalToLonLat(
  resolved: ResolvedCrs | null,
  origin: readonly number[],
): LocalToLonLatSourceZ | null {
  const r = resolveLocalToLonLat(resolved, origin);
  return r.ok ? r.map : null;
}

/**
 * The Analyse panel's lon/lat context for a scan: the render-local mapper, a
 * WORLD (origin-restored) wrapper that carries the same datum caveat, or the
 * mapper's refusal. Empty when there is no origin or CRS yet. With
 * `sharedFrame` (the origin is withheld because the layers disagree) it
 * carries the shared-frame refusal; with `anchorNotAnalysed` (the active scan
 * is not the scan read), the refusal whose step fits where the scan analysed
 * is now (`anchorStep`). `extent` is where the scan's points lie, and
 * `scanOrigin` the origin it has when open on its own.
 */
export function lonLatMapContext(
  resolved: ResolvedCrs | null,
  origin: readonly number[] | null,
  opts: {
    readonly sharedFrame?: boolean; readonly anchorNotAnalysed?: boolean; readonly anchorStep?: AnchorStep | null;
    readonly extent?: DataExtent | null; readonly scanOrigin?: readonly number[] | null;
  } = {},
): {
  localToLonLat?: LocalToLonLatSourceZ;
  worldToLonLat?: LocalToLonLatSourceZ;
  lonLatRefusal?: string;
} {
  // The origin is withheld when the scan shares a project frame with other
  // loaded scans. A scan that would be refused on its own gives that reason
  // (opening it alone would not help); only a scan that converts is refused
  // for the shared frame.
  // The active scan's CRS says nothing about another scan's surface.
  if (opts.anchorNotAnalysed) return { lonLatRefusal: ANCHOR_STEP_REFUSAL[opts.anchorStep ?? 'run'] };
  if (opts.sharedFrame && resolved) {
    const own = opts.scanOrigin ? resolveLocalToLonLat(resolved, opts.scanOrigin, opts.extent) : null;
    return { lonLatRefusal: (own ? (own.ok ? null : own.reason) : lonLatCrsRefusal(resolved)) ?? LONLAT_SHARED_FRAME };
  }
  if (!origin || !resolved) return {};
  const o: [number, number, number] = [origin[0] ?? 0, origin[1] ?? 0, origin[2] ?? 0];
  const r = resolveLocalToLonLat(resolved, o, opts.extent);
  if (!r.ok) return { lonLatRefusal: r.reason };
  const local = r.map;
  const shift = (p: readonly [number, number, number]): [number, number, number] => [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
  const cont = local.continuous;
  const world = withCaveat((p) => local(shift(p)), r.datumCaveat, cont ? (p) => cont(shift(p)) : undefined);
  return { localToLonLat: local, worldToLonLat: world };
}
