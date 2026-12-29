/**
 * reproject.ts — coordinate transformation via proj4.
 *
 * Transforms the horizontal X/Y of a GlobalPoints set from a source EPSG to a
 * target EPSG. Z (elevation) is passed through unchanged — a vertical-datum
 * transform is a separate concern this converter does not claim to perform.
 *
 * Isolated here so proj4 only enters the bundle through the converter chunk,
 * and so the pure EPSG resolver in `epsg.ts` stays dependency-free.
 */

import proj4 from 'proj4';
import type { GlobalPoints } from './globalPoints';
import {
  epsgToProj4,
  datumShiftCaveat,
  GEOCENTRIC_REPROJECT_REFUSAL,
  isGeocentricProj4,
  isGeographicProj4,
} from './epsg';
import { utmPlaceFailure } from '../geo/UtmConverter';
import { mostlyDegrees } from '../io/possibleDegrees';
import { checkSampleIndices } from '../io/strideSample';
import {
  buildTransformProvenance,
  type TransformCrsHints,
  type TransformProvenance,
} from './transformProvenance';

export interface ReprojectResult {
  readonly points: GlobalPoints;
  readonly transformed: boolean;
  readonly note: string;
  /**
   * Non-null when the transform "succeeded" but its DATUM leg is known to be
   * missing or degenerate (grid-less NAD27, identity GDA94↔GDA2020 — see
   * `datumShiftCaveat`). The caller MUST surface this as a warning: a silent
   * "reprojected ✓" on such a pair ships coordinates metres-to-tens-of-metres
   * off. Always null when `transformed` is false (nothing moved).
   */
  readonly datumCaveat: string | null;
  /**
   * Provenance of the operation this result came from — which transform, its
   * accuracy, the source/target datum + realization, and the source coordinate
   * epoch (see {@link TransformProvenance}). Derived from the src/dst CRS, not
   * from the coordinates, so it is present on EVERY outcome (transformed,
   * skipped, or failed); a skipped/failed transform still discloses the
   * operation that was attempted. Never affects a returned coordinate.
   */
  readonly provenance: TransformProvenance;
}

/**
 * Why most points cannot be in the UTM zone of `def`, or null. Points outside
 * the zone are grouped by reason, ignoring the numbers in it. The largest group
 * gives the answer, in the words for its first point.
 */
function zoneProblem(g: GlobalPoints, def: string, zone: number): string | null {
  const place = proj4(def, '+proj=longlat +datum=WGS84 +no_defs');
  const reasons = new Map<string, { points: number; readonly words: string }>();
  let finite = 0;
  let outside = 0;
  for (const i of checkSampleIndices(g.count)) {
    const x = g.x[i]!, y = g.y[i]!;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    finite++;
    const [lon, lat] = place.forward([x, y]);
    const failure = utmPlaceFailure(x, y, zone, { lon: lon!, lat: lat! });
    if (failure === null) continue;
    outside++;
    const kind = failure.reason.replace(/-?\d+(?:\.\d+)?/g, '');
    const same = reasons.get(kind);
    if (same) same.points++;
    else reasons.set(kind, { points: 1, words: failure.reason });
  }
  if (outside * 2 <= finite) return null;
  return [...reasons.values()].reduce((most, r) => (r.points > most.points ? r : most), { points: 0, words: '' }).words;
}

/** The range of the finite values, as "0 to 500010". */
function rangeText(values: Float64Array): string {
  let min = Infinity, max = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return [min, max].map((v) => Math.round(v * 1000) / 1000).join(' to ');
}

/**
 * The refusal for points that cannot be where the source code puts them, or
 * null: a UTM zone most of them cannot be in, or a code in degrees over values
 * that are mostly not longitude and latitude. Most points decide, so a stray
 * one, such as a row of zeros, neither stops a scan nor lets one through.
 * `own`: the code is the scan's, not one typed for the export.
 */
export function reprojectPlaceProblem(g: GlobalPoints, srcEpsg: number, own: boolean): string | null {
  const def = epsgToProj4(srcEpsg);
  if (!def || g.count === 0) return null;
  const zone = /^\+proj=utm .*\+zone=(\d+)/.exec(def)?.[1];
  let reason: string | null = null;
  if (zone) {
    reason = zoneProblem(g, def, Number(zone));
  } else if (isGeographicProj4(def) && !mostlyDegrees(g.count, (i, out) => { out[0] = g.x[i]!; out[1] = g.y[i]!; })) {
    reason = `x ${rangeText(g.x)} and y ${rangeText(g.y)} are not longitude and latitude, and EPSG:${srcEpsg} is in degrees.`;
  }
  return reason && `Reproject refused: ${reason} ${own
    ? 'Use the Inspector to set the coordinate system the points are in, and reproject in the Export tab.'
    : 'Give the EPSG code of the system the points are in.'}`;
}

/**
 * Reproject `g` from `srcEpsg` to `dstEpsg`. Returns the (possibly unchanged)
 * points plus a human note. If either CRS can't be resolved to a proj4 def,
 * the points are returned untouched with an explanatory note so the caller
 * can downgrade to "assign" or surface a warning rather than corrupt data.
 *
 * `hints` is optional source/target `CrsInfo` used ONLY to enrich the result's
 * {@link TransformProvenance} (realization-preserving datum name + source
 * coordinate epoch). It never influences the projection math or any returned
 * coordinate, so existing 3-argument callers behave exactly as before.
 */
export function reprojectGlobal(
  g: GlobalPoints,
  srcEpsg: number,
  dstEpsg: number,
  hints: TransformCrsHints = {},
): ReprojectResult {
  // Provenance is a pure function of the src/dst CRS (+ optional hints), not of
  // the coordinates or the transform's success, so derive it once and stamp it
  // on every return path — a skipped/failed transform still discloses what was
  // attempted.
  const provenance = buildTransformProvenance(srcEpsg, dstEpsg, hints);
  if (srcEpsg === dstEpsg) {
    return { points: g, transformed: false, note: 'source and target CRS are identical: no transform needed', datumCaveat: null, provenance };
  }
  const srcDef = epsgToProj4(srcEpsg);
  const dstDef = epsgToProj4(dstEpsg);
  if (!srcDef) {
    return { points: g, transformed: false, note: `cannot resolve source EPSG:${srcEpsg}, so coordinates are left unchanged`, datumCaveat: null, provenance };
  }
  if (!dstDef) {
    return { points: g, transformed: false, note: `cannot resolve target EPSG:${dstEpsg}, so coordinates are left unchanged`, datumCaveat: null, provenance };
  }

  // A geocentric CRS has three coupled metric axes. The transform below maps
  // X/Y and carries Z through, which for ECEF writes wrong X/Y and the old
  // elevation as the geocentric Z, so refuse rather than report success.
  if (isGeocentricProj4(srcDef) || isGeocentricProj4(dstDef)) {
    const which = isGeocentricProj4(srcDef) ? `source EPSG:${srcEpsg}` : `target EPSG:${dstEpsg}`;
    return {
      points: g,
      transformed: false,
      note: `${GEOCENTRIC_REPROJECT_REFUSAL} The ${which} is geocentric. Coordinates left unchanged.`,
      datumCaveat: null,
      provenance,
    };
  }

  try {
    const fwd = proj4(srcDef, dstDef);
    const n = g.count;
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    // Z passes through; clone so the result owns its buffers.
    const z = g.z.slice();
    let nonFinite = 0;
    for (let i = 0; i < n; i++) {
      const out = fwd.forward([g.x[i], g.y[i]]);
      x[i] = out[0];
      y[i] = out[1];
      // Validate all three components of the point this function returns: the
      // transformed x/y, and the z it carries through. proj4 can emit Infinity
      // or NaN for an x/y outside the projection's valid domain, and a source z
      // could already be non-finite — either way the returned point would be
      // corrupt.
      if (
        !Number.isFinite(out[0]) ||
        !Number.isFinite(out[1]) ||
        !Number.isFinite(z[i])
      ) {
        nonFinite++;
      }
    }
    // proj4 does not throw for inputs outside a projection's valid domain — it
    // returns Infinity or NaN. Shipping those as "reprojected ✓" would write a
    // corrupt export (NaN coordinates) and poison every downstream bound. Treat
    // any non-finite coordinate as a failed transform and leave the source
    // coordinates untouched, so the caller can downgrade or warn rather than
    // emit corrupt data — the same contract the unresolved-CRS paths follow.
    if (nonFinite > 0) {
      return {
        points: g,
        transformed: false,
        note:
          `reprojection EPSG:${srcEpsg} → EPSG:${dstEpsg} left a non-finite ` +
          `coordinate on ${nonFinite.toLocaleString('en-US')} of ` +
          `${n.toLocaleString('en-US')} points (x/y outside the target ` +
          `projection's valid area, or a non-finite source elevation): ` +
          `coordinates left unchanged`,
        datumCaveat: null,
        provenance,
      };
    }
    return {
      points: { ...g, x, y, z },
      transformed: true,
      note: `reprojected EPSG:${srcEpsg} → EPSG:${dstEpsg}`,
      // Datum honesty: proj4 has now "succeeded", but for grid-less / identity
      // datum pairs that success is only the PROJECTION math — flag it.
      datumCaveat: datumShiftCaveat(srcEpsg, dstEpsg),
      provenance,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      points: g,
      transformed: false,
      note: `reprojection failed (${detail}): coordinates left unchanged`,
      datumCaveat: null,
      provenance,
    };
  }
}
