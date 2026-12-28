/**
 * measurementExport.ts
 *
 * Pure serializers that let placed measurements LEAVE the tool in open formats —
 * GeoJSON (for GIS software and web maps) and CSV (for spreadsheets). Both are an
 * open-format trust signal and the round-trip surface for survey/UAV users.
 *
 * Coordinates in `Measurement.points` are LOCAL (render-space). The caller
 * supplies a `toOutput` transform that maps a local point into the desired
 * output frame — geographic WGS84 lon/lat (when a CRS is known and the user
 * wants a web-map-ready file) or the source projected CRS. That keeps this
 * module free of the CRS service, the DOM, and three.js, so it is fully
 * unit-testable; the call site wires the real transform.
 *
 * Honesty: derived metrics are recomputed from the geometry (never invented),
 * reported in METRES (lengths × `unitToMetres`, areas × `unitToMetres²`), and a
 * value the geometry can't establish is left blank rather than zero-filled.
 */

import { sourceRecordText } from '../model/sourceRecord';
import type { Measurement, Vec3 } from '../render/measure/types';
import { atPole, openAtPole, orientPolarRing, polarRingClosed, ringCrossesMeridian, ringTurns, splitAtAntimeridian, splitPolarRing, splitRingAtAntimeridian, unwrapLongitudes, unwrapRing, type LonLatZ, type Pole } from '../geo/antimeridian';
import { GEOGRAPHIC_NOT_AVAILABLE, VERTICAL_NOT_AVAILABLE, VERTICAL_SCALE_NOT_AVAILABLE, checkedVolumeFigures, equalAreaFillPercent, footprintVolumeReason, frameRefusalText, geographicRefusesKind, isComplete, reductionExportFields, volumeFootprintPlanVerdict, volumeMethodHasShares, withheldVolumeRecord } from '../render/measure/types';
import {
  evidenceNote,
  evidenceStatus,
  geographicRefusalCaveat,
  unverifiedUnitsCaveat,
  verticalRefusalCaveat,
  verticalScaleRefusalCaveat,
} from '../validation/exportEvidenceNote';

/** The refusal rule and wording, for the report and KML serializers. */
export { GEOGRAPHIC_NOT_AVAILABLE, VERTICAL_NOT_AVAILABLE, VERTICAL_SCALE_NOT_AVAILABLE, geographicRefusesKind, volumeMethodHasShares };
export { equalAreaBaseClause, formatVolumeNumber, interpolatedSharePercent, outsideSharePercent, reducedSampleCaveat, sharePercent } from '../render/measure/types';
/** The position-step rule, for the report serializers. */
export { HEADLINE_METRIC_KEY, unresolvedMetricKeys, unresolvedReason, type AxisSteps };
import { lightProvenance, type LightProvenanceInput } from './lightProvenance';
import {
  BOX_NO_HEIGHT_NOTE,
  CLIP_REGION_NOTE,
  flatBox,
  distance,
  polylineLength,
  profileMetrics,
  polygonAreaHorizontal,
  polygonAreaPlanar,
  areaRingVerdict,
  type AreaRingVerdict,
  polygonPerimeter,
  angleAtVertex,
  slopeBetween,
  verticalDelta,
  boxFromCorners,
  boxCorners,
  boxMetrics,
  toMetricFrame,
  unresolvedMetricKeys,
  unresolvedReason,
  HEADLINE_METRIC_KEY,
  type AxisSteps,
} from '../render/measure/geometry';

export interface MeasurementExportContext {
  /**
   * Map a LOCAL render-space point into the output frame (lon/lat/alt or
   * x/y/z). The measurement is passed so a point leaves through the frame of
   * the scan it was taken on.
   */
  readonly toOutput: (p: Vec3, m?: Measurement) => [number, number, number];
  /** The source file a measurement was taken on, written as `source`; null when unknown. */
  readonly sourceOf?: (m: Measurement) => string | null;
  /** World up vector, for the height / grade / slope derivations. */
  readonly up: Vec3;
  /**
   * The step a measurement's positions are held at, per axis, on the layer(s)
   * it was taken on. Absent or null: no figure is withheld on that basis.
   */
  readonly positionSteps?: (m: Measurement) => AxisSteps | null;
  /** Render-units → metres (1 for metric scans; e.g. 0.3048 for US-foot scans). */
  readonly unitToMetres: number;
  /**
   * VERTICAL render-units → metres (up-axis height unit). Defaults to
   * `unitToMetres`; differs only for a compound CRS (metre eastings over foot
   * heights). Vertical quantities (height, rise, drop) and volumes scale by
   * this so the export matches the on-screen headline, which already does.
   */
  readonly verticalUnitToMetres?: number;
  /** Source CRS label, written as the per-feature `crs` property (the file's frame is always WGS 84). */
  readonly crsName?: string;
  /**
   * The WGS 84 placement the GeoJSON geometry is written in. RFC 7946 fixes
   * GeoJSON coordinates to WGS 84 longitude/latitude, so without it the
   * GeoJSON writer refuses ({@link GeoJsonLonLatError}); the CSV ignores it.
   */
  readonly lonLat?: GeoJsonLonLat;
  /**
   * True when the scan's frame is geographic (degrees), so `toOutput` yields
   * WGS84 lon/lat (the RFC 7946 default frame). The live Measure tool refuses
   * every kind but a height on such a frame, and so does the export: see
   * {@link geographicFilter}.
   */
  readonly geographic?: boolean;
  /**
   * True when the frame has no valid local vertical (geocentric, depth-down):
   * `SpatialContext.verticalMetricRefused`. Heights, grades, profiles and
   * volumes are then withheld too, pure-vertical keys included.
   */
  readonly verticalRefused?: boolean;
  /**
   * True when the source declares a vertical unit that cannot be read
   * (`SpatialContext.verticalScaleState === 'invalid'`). `verticalUnitToMetres`
   * is then not a metre factor: every figure that reads Z is withheld, and
   * only the purely horizontal figures of a measurement are written.
   */
  readonly verticalScaleInvalid?: boolean;
  /**
   * True when the scan's linear scale is KNOWN (a resolved CRS unit), so the
   * `_m` / `_m2` / `_m3` columns genuinely mean metres. False for a local /
   * unknown-unit scan, where the factor is an inert 1 and the export must not
   * claim metres — the evidence note then carries an explicit units caveat
   * (pass-6 M1). Defaults to true so every georeferenced caller is unchanged.
   */
  readonly unitsVerified?: boolean;
  /**
   * Each measurement's support grade (green, yellow, red) and the panel's
   * caption for it. When given, the CSV gains `support_grade` and `support`
   * columns and every GeoJSON feature the same two properties, so a figure
   * the panel reads as Unverified does not leave as a bare number. Absent:
   * both files are as before.
   */
  readonly supportOf?: (m: Measurement) => { readonly grade: string; readonly caption: string } | null;
  /**
   * Why a volume has no cut and fill, or a profile no chart, when the scans it
   * was drawn on are the reason, as its row says it. Written in the CSV's
   * `evidence` cell and as `volume_withheld` or `chart_withheld` of the GeoJSON.
   */
  readonly unreadOf?: (m: Measurement) => string | undefined;
  /**
   * Build, source, CRS, interpretation level and data basis for the file.
   * Written as a `provenance` foreign member of the GeoJSON FeatureCollection
   * (RFC 7946 section 6.1). The CSV has no metadata slot and does not carry it.
   */
  readonly provenance?: LightProvenanceInput;
}

/**
 * How the GeoJSON geometry reaches WGS 84. `map` takes a point in the OUTPUT
 * frame (what `toOutput` returns) and gives `[lon, lat, sourceZ]`; only the
 * first two are converted. `withAltitude` is true only when the vertical
 * reference is proven (the KML `absolute` rule), and `altitudeNote` says which
 * way it went. `datumCaveat` is the mapper's note when the source datum is
 * not WGS 84 (NAD83 and its kin): the transformation applied, or none.
 */
export interface GeoJsonLonLat {
  readonly map: (p: readonly [number, number, number]) => [number, number, number];
  readonly withAltitude: boolean;
  readonly altitudeNote: string;
  readonly datumCaveat: string | null;
  /**
   * When set, each feature carries its source elevations (unconverted) as
   * `elevations_source`, and the file states their datum and unit once as
   * `vertical_reference`. The GeoJSON height policy sets it; RFC 7946 heights
   * are ellipsoidal, so an orthometric source height rides here instead.
   */
  readonly sourceHeights?: { readonly verticalDatum: string | null; readonly unit: string };
}

/** The refusal when a GeoJSON cannot be placed in WGS 84 longitude/latitude. */
export const GEOJSON_NEEDS_LONLAT =
  'GeoJSON coordinates must be WGS 84 longitude/latitude (RFC 7946), and this scan cannot be placed '
  + 'in longitude/latitude. Export CSV instead for the measured values.';

/** Raised when a GeoJSON geometry cannot be written as a real WGS 84 position. */
export class GeoJsonLonLatError extends Error {
  override readonly name = 'GeoJsonLonLatError';
}

/** One RFC 7946 position before the degrees are rounded, refusing anything that is not a real lon/lat. */
function lonLatUnrounded(lonLat: GeoJsonLonLat, p: readonly [number, number, number]): number[] {
  const [lon, lat, z] = lonLat.map(p);
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90) {
    throw new GeoJsonLonLatError(`A point maps to (${lon}, ${lat}), which is not a WGS 84 longitude/latitude.`);
  }
  if (!lonLat.withAltitude) return [lon, lat];
  if (!Number.isFinite(z)) throw new GeoJsonLonLatError(`A point has a non-finite height (${z}).`);
  return [lon, lat, Math.round(z * 1e4) / 1e4];
}

/**
 * An unrounded position written with its degrees at `decimals` places: 8 by
 * default (about 1 mm of latitude), finer only for a ring that needs it (see
 * {@link POLYGON_DEGREE_DECIMALS}).
 */
function writtenAt(q: readonly number[], decimals = 8): number[] {
  const r = [degreesAt(q[0], decimals), degreesAt(q[1], decimals)];
  return q.length > 2 ? [...r, q[2]] : r;
}

/** A finite number rounded to `d` decimals, or null when not finite. */
export function roundMeasured(v: number, d = 3): number | null {
  if (!Number.isFinite(v)) return null;
  const f = 10 ** d;
  const r = Math.round(v * f) / f;
  // A nonzero value that rounds to zero keeps three significant digits, so a
  // rounded zero is never mistaken for a measured zero.
  if (r === 0 && v !== 0) return Number(v.toPrecision(3));
  return r === 0 ? 0 : r;
}

const num = roundMeasured;

/**
 * A finite number as plain decimal text, never in exponent form, so a tiny
 * value such as 1.2e-9 is written as 0.0000000012 for CSV and KML readers.
 */
export function plainDecimal(v: number): string {
  const s = String(v);
  if (!/e/i.test(s)) return s;
  const exp = Math.floor(Math.log10(Math.abs(v)));
  const digits = Math.min(100, Math.max(0, 2 - exp));
  return v.toFixed(digits);
}

/**
 * The applicable derived metrics for one measurement, in METRES / m² / m³ /
 * degrees / %. Only the keys that the kind actually establishes are present;
 * a value the geometry can't compute is simply omitted (never zero-filled).
 */
export function measurementMetrics(
  m: Measurement,
  up: Vec3,
  unitToMetres: number,
  verticalToMetres: number = unitToMetres,
  decimals = 3,
  steps: AxisSteps | null = null,
): Record<string, number> {
  const out: Record<string, number> = {};
  // Round at the surface's chosen precision. The tabular exports (CSV / GeoJSON /
  // KML / integrity) keep the default 3 decimals — millimetre columns, byte-
  // identical to before. The PDF report and any display path pass a higher
  // `decimals` so a value like 0.9144 m survives to feed formatLinear's adaptive
  // sub-centimetre precision and agree with the live panel to the digit (M6);
  // `num` still drops a non-finite value to null (omitted, never zero-filled).
  const set = (k: string, v: number | null): void => {
    const r = v === null ? null : num(v, decimals);
    if (r !== null) out[k] = r;
  };
  // An angle is rounded plainly: the few-ulp remainder of collinear picks is
  // not a measured angle, so it is written as 0.
  const setAngle = (v: number): void => {
    if (Number.isFinite(v)) out.angle_deg = Math.round(v * 10 ** decimals) / 10 ** decimals + 0;
  };
  const pts = m.points;
  const L = unitToMetres;
  // Vertical (up-axis) factor; defaults to L so a single-unit CRS is uniform.
  const Vv = Number.isFinite(verticalToMetres) && verticalToMetres > 0 ? verticalToMetres : L;
  // Volume factor for STORED cut/fill (not point-derived): linear²·vertical.
  const Vol = L * L * Vv;
  if (!isComplete(m)) return out;

  // Every point-derived metric is computed in the isotropic METRE frame, so the
  // result is already in metres and no per-axis factor is juggled onto a 3D
  // quantity — the compound-CRS self-contradiction (M2). Single-unit CRSs make
  // this a uniform scale, so the numbers are byte-identical to before.
  const mp = pts.map((p) => toMetricFrame(p, up, L, Vv));

  switch (m.kind) {
    case 'distance': {
      set('length_m', distance(mp[0], mp[1]));
      // The run, rise, grade and grade angle the panel shows beside the
      // length, under both column names a reader may look for (profile and
      // slope use one each).
      const p = profileMetrics(mp[0], mp[1], up);
      set('horizontal_m', p.lengthHorizontal);
      set('vertical_m', p.verticalDrop);
      set('run_m', p.lengthHorizontal);
      set('rise_m', p.verticalDrop);
      set('grade_pct', p.gradePercent);
      setAngle(p.gradeAngleDeg);
      break;
    }
    case 'polyline':
      set('length_m', polylineLength(mp).total);
      break;
    case 'height': {
      const v = verticalDelta(mp[0], mp[1], up);
      set('vertical_m', v.vertical);
      set('horizontal_m', v.horizontal);
      break;
    }
    case 'angle':
      // Physically correct now — the arms are in the metric frame, so a mix of
      // horizontal and vertical units no longer skews the angle (M3's compute).
      setAngle(angleAtVertex(mp[0], mp[1], mp[2]));
      break;
    case 'slope': {
      const s = slopeBetween(mp[0], mp[1], up);
      set('grade_pct', s.gradePercent);
      setAngle(s.angleDeg);
      set('rise_m', s.rise);
      set('run_m', s.run);
      break;
    }
    case 'profile': {
      const p = profileMetrics(mp[0], mp[1], up);
      set('length_m', p.length3d);
      set('horizontal_m', p.lengthHorizontal);
      set('vertical_m', p.verticalDrop);
      set('grade_pct', p.gradePercent);
      break;
    }
    case 'area':
      // `area_m2` is the PRIMARY Area measurement — the true tilted-plane area
      // the live headline and the aggregate chain both report (polygonAreaPlanar).
      // Exporting the horizontal projection here made a vertical 1 m×1 m wall
      // read ~1 m² on screen but 0 m² in the file (pass-6 M4). The map footprint
      // is still exported alongside as `horizontal_area_m2` for GIS use.
      // A ring that does not establish an area (it crosses itself, repeats a
      // vertex, collapses, or is far from planar) carries no area figure at all:
      // both keys are omitted and `areaWithheldNote` states why.
      if (ringVerdict(pts, mp).ok) {
        set('area_m2', polygonAreaPlanar(mp));
        set('horizontal_area_m2', polygonAreaHorizontal(mp, up));
      }
      set('perimeter_m', polygonPerimeter(mp));
      break;
    case 'box': {
      const mb = boxMetrics(boxFromCorners(mp[0], mp[1]), up);
      set('width_m', mb.width);
      set('depth_m', mb.depth);
      // A clip region's height is the scan's, not measured; no height is no
      // volume, not a volume of 0 (see boxVolumeWithheldNote).
      if (m.clipRegion !== true) set('height_m', mb.height);
      if (m.clipRegion !== true && !flatBox(pts[0], pts[1], up)) set('volume_m3', mb.volume);
      break;
    }
    case 'volume':
      // A volume's base is a horizontal footprint (the map area under it). A
      // footprint that is no simple plan ring (it crosses or touches itself,
      // repeats a corner, or collapses) has no area: the key is omitted and
      // `footprintWithheldNote` states why. With no area there is nothing to
      // integrate over, so the stored cut/fill/net, cross-check and shares
      // are withheld too (`withCheckedVolume`), as they are for a record
      // whose stored figures are inconsistent.
      if (footprintVerdict(pts, mp, up).ok) set('area_m2', polygonAreaHorizontal(mp, up));
      const cv = m.volume ? withCheckedVolume(m, up, L, Vv).volume : undefined;
      if (cv && (cv === m.volume || cv.gridAuthority !== 'withheld')) {
        // cut/fill/net are stored volumes in native units, not point-derived.
        // A withheld grid figure carries none of the three — `set` already
        // omits a non-finite value, so `undefined * Vol` (NaN) drops the column
        // rather than exporting a fabricated zero.
        if (cv.cut !== undefined) set('cut_m3', cv.cut * Vol);
        if (cv.fill !== undefined) set('fill_m3', cv.fill * Vol);
        if (cv.net !== undefined) set('net_m3', cv.net * Vol);
        // Covered share of the footprint the figures are integrated over.
        if (cv.coverageFraction !== undefined) set('coverage_fraction', cv.coverageFraction);
        if (cv.interpolatedFraction !== undefined) set('interpolated_fraction', cv.interpolatedFraction);
        if (cv.excludedFraction !== undefined) set('excluded_fraction', cv.excludedFraction);
        // The cut-fill cross-check a switched lasso record keeps beside the
        // grid figure — named so a reader never confuses it with the canonical
        // cut_m3/fill_m3/net_m3 above. The `pointsample_` prefix is kept for
        // existing readers; the estimator it names is `crossCheck.method`.
        // A withheld grid exports no cross-check either.
        if (cv.crossCheck && cv.gridAuthority !== 'withheld') {
          set('pointsample_cut_m3', cv.crossCheck.cut * Vol);
          set('pointsample_fill_m3', cv.crossCheck.fill * Vol);
          set('pointsample_net_m3', cv.crossCheck.net * Vol);
        }
      }
      break;
  }
  // A figure below the step this scan's positions are held at cannot be told
  // from zero: it is omitted, like any figure the geometry cannot establish,
  // and `unresolvedNote` states why.
  for (const k of unresolvedMetricKeys(m, up, L, Vv, steps)) delete out[k];
  return out;
}

/**
 * Why some of `m`'s figures are omitted because they are smaller than the step
 * its scan's positions are held at, or undefined when none is. The figures are
 * named by their source-unit keys when the scale is not verified.
 */
export function unresolvedNote(
  m: Measurement,
  up: Vec3,
  unitToMetres: number,
  verticalToMetres: number = unitToMetres,
  steps: AxisSteps | null = null,
  unitsKnown = true,
): string | undefined {
  if (!steps || !isComplete(m)) return undefined;
  const Vv = Number.isFinite(verticalToMetres) && verticalToMetres > 0 ? verticalToMetres : unitToMetres;
  const keys = unresolvedMetricKeys(m, up, unitToMetres, Vv, steps);
  return keys.length > 0 ? `${(unitsKnown ? keys : keys.map(sourceUnitKey)).join(', ')} ${unresolvedReason(steps, up, unitToMetres, Vv)}` : undefined;
}

/**
 * The ring verdict: the stored vertices must be numbers before the metric frame
 * is applied, since a null or string component would otherwise coerce to a
 * finite value.
 */
function ringVerdict(stored: readonly Vec3[], metric: readonly Vec3[]): AreaRingVerdict {
  const v = areaRingVerdict(stored);
  return v.ok ? areaRingVerdict(metric) : v;
}

/**
 * A Volume footprint's ring verdict, judged in plan: the metric vertices are
 * projected onto the plane normal to `up` and then given the Area ring
 * verdict. The footprint is a map area, so the heights its vertices were
 * picked at (terrain under a lasso) take no part and no planarity test
 * applies. A stored component that is not a number is a non-finite vertex.
 */
function footprintVerdict(stored: readonly Vec3[], metric: readonly Vec3[], up: Vec3): AreaRingVerdict {
  return volumeFootprintPlanVerdict(
    metric.map((p, i): Vec3 => (stored[i].every((c) => typeof c === 'number') ? p : [NaN, NaN, NaN])),
    up,
  );
}

/** The footprint verdict of a complete Volume, or null for any other record. */
function volumeFootprintVerdict(m: Measurement, up: Vec3, unitToMetres: number, verticalToMetres: number): AreaRingVerdict | null {
  if (m.kind !== 'volume' || !isComplete(m)) return null;
  const Vv = Number.isFinite(verticalToMetres) && verticalToMetres > 0 ? verticalToMetres : unitToMetres;
  return footprintVerdict(m.points, m.points.map((p) => toMetricFrame(p, up, unitToMetres, Vv)), up);
}

/**
 * `m` as the exporters read it: a Volume whose footprint is no simple plan
 * ring, or whose stored figures are inconsistent, has its cut, fill, net,
 * cross-check and coverage shares withheld under the reason
 * (`volumeRecordCheck.ts`). Any other record is returned as it is.
 */
export function withCheckedVolume(
  m: Measurement,
  up: Vec3,
  unitToMetres: number,
  verticalToMetres: number = unitToMetres,
): Measurement {
  if (m.kind !== 'volume' || !m.volume) return m;
  const ring = volumeFootprintVerdict(m, up, unitToMetres, verticalToMetres);
  const volume = ring && !ring.ok
    ? withheldVolumeRecord(m.volume, footprintVolumeReason(ring))
    : checkedVolumeFigures(m.volume, m.points, up);
  return volume === m.volume ? m : { ...m, volume };
}

/**
 * Why a Volume carries no cut, fill or net, or undefined when it carries them
 * (or is not a Volume). The same reason the report and the panel state.
 */
export function volumeFiguresWithheldNote(m: Measurement): string | undefined {
  if (m.kind !== 'volume' || m.volume?.gridAuthority !== 'withheld') return undefined;
  return `Volume withheld: ${m.volume.gridAuthorityReason || 'insufficient observations'}`;
}

/**
 * The tier a previewed Volume stands under and why, so its figures are not
 * read as a full-coverage result; undefined for any other record.
 */
export function volumePreviewNote(m: Measurement): string | undefined {
  if (m.kind !== 'volume' || m.volume?.gridAuthority !== 'preview') return undefined;
  return `Volume preview${m.volume.gridAuthorityReason ? `: ${m.volume.gridAuthorityReason}` : ''}`;
}

/** {@link withCheckedVolume} over a list; the same array when nothing changes. */
export function withCheckedVolumes(
  measurements: readonly Measurement[],
  up: Vec3,
  unitToMetres: number,
  verticalToMetres: number = unitToMetres,
): readonly Measurement[] {
  const out = measurements.map((m) => withCheckedVolume(m, up, unitToMetres, verticalToMetres));
  return out.every((m, i) => m === measurements[i]) ? measurements : out;
}

/**
 * The stated reason a Volume reports no footprint `area_m2`, or undefined when
 * it reports one (or is not a complete Volume). Such a Volume has no area to
 * integrate over, so its cut, fill and net are withheld as well
 * ({@link withCheckedVolume}).
 */
export function footprintWithheldNote(
  m: Measurement,
  up: Vec3,
  unitToMetres: number,
  verticalToMetres: number = unitToMetres,
): string | undefined {
  const v = volumeFootprintVerdict(m, up, unitToMetres, verticalToMetres);
  return v && !v.ok ? `Footprint area withheld: ${v.text}` : undefined;
}

/**
 * The stated reason an Area measurement reports no area figure, or undefined
 * when it reports one (or is not a complete Area). The same verdict that
 * `measurementMetrics` uses to omit the keys.
 */
export function areaWithheldNote(
  m: Measurement,
  up: Vec3,
  unitToMetres: number,
  verticalToMetres: number = unitToMetres,
): string | undefined {
  if (m.kind !== 'area' || !isComplete(m)) return undefined;
  const Vv = Number.isFinite(verticalToMetres) && verticalToMetres > 0 ? verticalToMetres : unitToMetres;
  const v = ringVerdict(m.points, m.points.map((p) => toMetricFrame(p, up, unitToMetres, Vv)));
  return v.ok ? undefined : `Area withheld: ${v.text}`;
}

/**
 * Why a complete Area's boundary cannot be written as a polygon because the
 * measured ring itself crosses or touches itself (the same verdict that
 * withholds its area), or null. Other reasons a ring reports no area (too far
 * from planar, collinear) leave the written footprint to the plan checks.
 * A complete Volume's footprint is withheld on any defect of its plan ring.
 */
export function ringCrossingWithheld(
  m: Measurement,
  up: Vec3,
  unitToMetres: number,
  verticalToMetres: number = unitToMetres,
): string | null {
  const footprint = volumeFootprintVerdict(m, up, unitToMetres, verticalToMetres);
  if (footprint) {
    if (footprint.ok) return null;
    // A Volume footprint is a plan ring, so any defect leaves no valid Polygon.
    return footprint.reason === 'self-intersecting'
      ? `${footprint.text} No geometry is written, because a boundary that crosses itself is not a valid Polygon. The measured values are kept with the feature.`
      : `${footprint.text} No geometry is written, because the footprint encloses no plan area. The measured values are kept with the feature.`;
  }
  if (m.kind !== 'area' || !isComplete(m)) return null;
  const Vv = Number.isFinite(verticalToMetres) && verticalToMetres > 0 ? verticalToMetres : unitToMetres;
  const v = ringVerdict(m.points, m.points.map((p) => toMetricFrame(p, up, unitToMetres, Vv)));
  if (v.ok || v.reason !== 'self-intersecting') return null;
  return `${v.text} No geometry is written, because a boundary that crosses itself is not a valid Polygon. The measured values are kept with the feature.`;
}

/** The stated reason a complete Box reports no volume, or undefined when it reports one. */
export function boxVolumeWithheldNote(m: Measurement, up: Vec3): string | undefined {
  if (m.kind !== 'box' || !isComplete(m)) return undefined;
  if (m.clipRegion === true) return CLIP_REGION_NOTE;
  return flatBox(m.points[0], m.points[1], up) ? BOX_NO_HEIGHT_NOTE : undefined;
}

/** Why an Angle reports no angle: an arm has zero length, so the angle is undefined. */
export const ANGLE_UNDEFINED_NOTE =
  'Angle withheld: an arm has zero length (the vertex coincides with an end point), so the angle is undefined.';

/**
 * The stated reason an Angle measurement reports no `angle_deg`, or undefined
 * when it reports one (or is not a complete Angle). Same verdict
 * `measurementMetrics` uses to omit the key.
 */
export function angleWithheldNote(
  m: Measurement,
  up: Vec3,
  unitToMetres: number,
  verticalToMetres: number = unitToMetres,
): string | undefined {
  if (m.kind !== 'angle' || !isComplete(m)) return undefined;
  const Vv = Number.isFinite(verticalToMetres) && verticalToMetres > 0 ? verticalToMetres : unitToMetres;
  const mp = m.points.map((p) => toMetricFrame(p, up, unitToMetres, Vv));
  return Number.isFinite(angleAtVertex(mp[0], mp[1], mp[2])) ? undefined : ANGLE_UNDEFINED_NOTE;
}

/**
 * Metric keys measured along the up axis alone, in the Z unit. On a geographic
 * frame they are still honest figures, so a refused kind keeps them.
 */
const PURE_VERTICAL_KEYS: ReadonlySet<string> = new Set(['vertical_m', 'rise_m', 'height_m']);

/**
 * Metric keys measured in the horizontal plane alone, by kind: they read X/Y
 * at the horizontal scale and never Z. When only the vertical scale is invalid
 * they are still honest metres, so a refused measurement keeps them. A volume's
 * `area_m2` is its horizontal footprint; an area's `area_m2` is the tilted
 * plane and is not listed.
 */
const PURE_HORIZONTAL_KEYS: Readonly<Partial<Record<Measurement['kind'], ReadonlySet<string>>>> = {
  distance: new Set(['horizontal_m', 'run_m']),
  height: new Set(['horizontal_m']),
  profile: new Set(['horizontal_m']),
  slope: new Set(['run_m']),
  area: new Set(['horizontal_area_m2']),
  box: new Set(['width_m', 'depth_m']),
  volume: new Set(['area_m2']),
};

/**
 * True when a geographic frame refuses this measurement's figures. The kind
 * rule is the live grade's own (`geographicRefusesKind`), so an export cannot
 * publish a number the Measure panel marks as not a distance.
 */
export function geographicRefuses(m: Measurement, geographic: boolean | undefined, verticalRefused?: boolean, verticalScaleInvalid?: boolean): boolean {
  return refusalNote(m, geographic, verticalRefused, verticalScaleInvalid) !== null;
}

/** The sentence a refused measurement carries in place of its figures, or null. */
export function refusalNote(m: Measurement, geographic: boolean | undefined, verticalRefused?: boolean, verticalScaleInvalid?: boolean): string | null {
  return frameRefusalText(m.kind, geographic === true, verticalRefused === true, verticalScaleInvalid === true);
}

/**
 * Whether a refused measurement still writes metric key `k`: a pure-vertical
 * key while the vertical is valid (a geographic frame keeps heights), and a
 * purely horizontal key while the horizontal is valid (an unreadable vertical
 * unit keeps plan figures). A frame with no local vertical keeps neither.
 */
function keptUnderRefusal(m: Measurement, k: string, geographic: boolean | undefined, verticalRefused?: boolean, verticalScaleInvalid?: boolean): boolean {
  if (verticalRefused === true) return false;
  if (PURE_VERTICAL_KEYS.has(k)) return verticalScaleInvalid !== true;
  return geographic !== true && verticalScaleInvalid === true && PURE_HORIZONTAL_KEYS[m.kind]?.has(k) === true;
}

/**
 * The metrics with every refused figure set to null. A refused measurement on
 * a geographic frame keeps only its pure-vertical keys; every other figure
 * mixes degree X/Y with linear Z. With an unreadable vertical unit it keeps
 * only its purely horizontal keys. Key order is unchanged. A measurement that
 * is not refused passes through as is.
 */
/**
 * Whether a figure of a kind the degree frame allows is written there: the
 * pure-vertical figures only, since every other figure reads X/Y in degrees.
 */
function degreeFrameKeeps(k: string): boolean {
  return PURE_VERTICAL_KEYS.has(k);
}

export function geographicFilter(
  metrics: Record<string, number>,
  m: Measurement,
  geographic: boolean | undefined,
  verticalRefused?: boolean,
  verticalScaleInvalid?: boolean,
): Record<string, number | null> {
  if (!geographicRefuses(m, geographic, verticalRefused, verticalScaleInvalid)) {
    // A kind the degree frame allows still reads only its vertical figures
    // there: a horizontal run in degrees is not a ground distance.
    if (geographic !== true) return metrics;
    return Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, degreeFrameKeeps(k) ? v : null]));
  }
  return Object.fromEntries(
    Object.entries(metrics).map(([k, v]) => [k, keptUnderRefusal(m, k, geographic, verticalRefused, verticalScaleInvalid) ? v : null]),
  );
}

type GeoJsonGeometry = { type: 'Point' | 'LineString' | 'MultiLineString' | 'Polygon' | 'MultiPolygon'; coordinates: unknown };

/** The points a kind's geometry is drawn through, in LOCAL frame; null when incomplete. */
function geometryPoints(m: Measurement, ctx: MeasurementExportContext): { type: 'LineString' | 'Polygon'; points: Vec3[] } | null {
  switch (m.kind) {
    case 'distance':
    case 'polyline':
    case 'height':
    case 'angle':
    case 'slope':
    case 'profile':
      return m.points.length >= 2 ? { type: 'LineString', points: m.points } : null;
    case 'area':
    case 'volume':
      return m.points.length >= 3 ? { type: 'Polygon', points: m.points } : null;
    case 'box': {
      if (m.points.length < 2) return null;
      // Footprint = the four bottom corners (indices 0..3 of boxCorners).
      const corners = boxCorners(boxFromCorners(m.points[0], m.points[1]), ctx.up);
      return { type: 'Polygon', points: [corners[0], corners[1], corners[2], corners[3]] };
    }
  }
}

/** Distinct lon/lat pairs (the height is not part of the planar shape). */
function distinctLonLat(positions: readonly number[][]): number {
  return new Set(positions.map((q) => `${q[0]},${q[1]}`)).size;
}

/**
 * Distinct written positions, every ordinate included. A line written with
 * heights is a 3D line, so two positions that share lon/lat and differ in
 * height are two positions; 2D positions compare as lon/lat pairs.
 */
function distinctPositions(positions: readonly number[][]): number {
  return new Set(positions.map((q) => q.join(','))).size;
}

/** The step GeoJSON positions are usually written at, in degrees (see {@link writtenAt}). */
const GEOJSON_DEGREE_STEP = 1e-8;

/**
 * Shoelace area of an open ring in lon/lat; positive when counter-clockwise.
 *
 * The ring is first moved so its first vertex is the origin. On absolute
 * degrees each product is about lon x lat (thousands of square degrees), and
 * the rounding of those products was larger than the whole area of a parcel a
 * few centimetres across, which erased the area or flipped its sign. After the
 * move the products are of the ring's own size.
 */
export function signedLonLatRingArea(ring: readonly number[][]): number {
  if (ring.length === 0) return 0;
  const [ox, oy] = ring[0];
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const x1 = ring[i][0] - ox;
    const y1 = ring[i][1] - oy;
    const j = (i + 1) % ring.length;
    const x2 = ring[j][0] - ox;
    const y2 = ring[j][1] - oy;
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

/**
 * The most the area of a ring written at `step` degrees can differ from the
 * area of the ring before rounding. Each coordinate moves by at most half a
 * step; the first-order change of the shoelace sum at a vertex is bounded by
 * that move times the span of its two neighbours, plus the second-order terms.
 * A written area no larger than this cannot be told apart from a line.
 */
function roundingAreaBound(ring: readonly number[][], step: number): number {
  const d = step / 2;
  const n = ring.length;
  let b = 0;
  for (let i = 0; i < n; i++) {
    const prev = ring[(i + n - 1) % n];
    const next = ring[(i + 1) % n];
    b += 0.5 * d * (Math.abs(next[0] - prev[0]) + Math.abs(next[1] - prev[1])) + 3 * d * d;
  }
  return b;
}

/** A polygon ring's plan verdict: its signed written area, and why it is no polygon (or null). */
function polygonPlan(positions: readonly number[][], step: number): { signedArea: number; reason: string | null } {
  const signedArea = signedLonLatRingArea(positions);
  let span = 0;
  for (const q of positions) for (const r of positions) span = Math.max(span, Math.abs(q[0] - r[0]), Math.abs(q[1] - r[1]));
  // The one signed area decides both: its size against what rounding alone
  // could make (and against the ring's own extent), and below, its sign.
  const area = Math.abs(signedArea);
  const flat = distinctLonLat(positions) < 3 || !(area > roundingAreaBound(positions, step)) || !(area > 1e-9 * span * span);
  return {
    signedArea,
    reason: flat
      ? 'The ring has no plan area in longitude/latitude (it is vertical or collinear in plan), so no valid Polygon can be written. The measured values are kept with the feature.'
      : null,
  };
}

/**
 * Why a written geometry would be degenerate, or null when it is a valid
 * RFC 7946 shape. Checked AFTER conversion to the output frame, on the
 * positions as written. A vertical wall is valid in 3D but has no plan area,
 * so it is no Polygon. A purely vertical line is a LineString only when its
 * heights are written; in 2D it collapses to one lon/lat, and the GeoJSON and
 * KML writers place it as a Point (see {@link isPlanVertical}). `step` is the
 * degree step the positions are written at.
 */
export function collapsedGeometryReason(type: 'LineString' | 'Polygon', positions: readonly number[][], step = GEOJSON_DEGREE_STEP): string | null {
  if (type === 'LineString') {
    if (distinctPositions(positions) >= 2) return null;
    return positions.some((q) => q.length > 2)
      ? 'The line collapses to a single position (it is shorter than the coordinate precision), so no LineString can be written. The measured values are kept with the feature.'
      : 'The line collapses to a single longitude/latitude (it is shorter than the coordinate precision in plan), so no LineString can be written. The measured values are kept with the feature.';
  }
  return polygonPlan(positions, step).reason;
}

// ── Ring simplicity on written coordinates ──────────────────────────────────
//
// A polygon ring is simple (OGC Simple Features) when no edge crosses or
// touches a non-adjacent edge, two adjacent edges meet only at their shared
// vertex, and no vertex repeats except the closing one. The test runs on
// integer grid coordinates (the written decimals times a power of ten), so
// every orientation is exact: products are taken as BigInt.

type GridPoint = readonly [number, number];

/** Sign of the cross product (b - a) x (c - a), exact on integer coordinates. */
function orient(a: GridPoint, b: GridPoint, c: GridPoint): number {
  const v = BigInt(b[0] - a[0]) * BigInt(c[1] - a[1]) - BigInt(b[1] - a[1]) * BigInt(c[0] - a[0]);
  return v > 0n ? 1 : v < 0n ? -1 : 0;
}

/** True when c, already collinear with a-b, lies on the closed segment a-b. */
function onSegment(a: GridPoint, b: GridPoint, c: GridPoint): boolean {
  return Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0])
    && Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);
}

/** True when the closed segments p1-p2 and q1-q2 share any point. */
function segmentsMeet(p1: GridPoint, p2: GridPoint, q1: GridPoint, q2: GridPoint): boolean {
  const d1 = orient(q1, q2, p1);
  const d2 = orient(q1, q2, p2);
  const d3 = orient(p1, p2, q1);
  const d4 = orient(p1, p2, q2);
  if (d1 * d2 < 0 && d3 * d4 < 0) return true;
  return (d1 === 0 && onSegment(q1, q2, p1))
    || (d2 === 0 && onSegment(q1, q2, p2))
    || (d3 === 0 && onSegment(p1, p2, q1))
    || (d4 === 0 && onSegment(p1, p2, q2));
}

/**
 * True when the open ring (no repeated closing vertex) of integer grid points
 * is simple. Edges are swept in order of their smallest x, so only edges whose
 * x ranges overlap are compared.
 */
function gridRingIsSimple(ring: readonly GridPoint[]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (a[0] === b[0] && a[1] === b[1]) return false; // a repeated vertex
  }
  const order = Array.from({ length: n }, (_, i) => i);
  const lo = (i: number): number => Math.min(ring[i][0], ring[(i + 1) % n][0]);
  const hi = (i: number): number => Math.max(ring[i][0], ring[(i + 1) % n][0]);
  order.sort((x, y) => lo(x) - lo(y));
  const active: number[] = [];
  for (const i of order) {
    const start = lo(i);
    for (let k = active.length - 1; k >= 0; k--) if (hi(active[k]) < start) active.splice(k, 1);
    const a1 = ring[i];
    const a2 = ring[(i + 1) % n];
    for (const j of active) {
      const b1 = ring[j];
      const b2 = ring[(j + 1) % n];
      if (Math.max(a1[1], a2[1]) < Math.min(b1[1], b2[1]) || Math.max(b1[1], b2[1]) < Math.min(a1[1], a2[1])) continue;
      if ((i + 1) % n === j || (j + 1) % n === i) {
        // Adjacent edges share one vertex. They may not fold back over each
        // other: the far end of either may not lie on the other edge. A
        // triangle's edges are all adjacent, and its far ends are covered the
        // same way.
        const shared = (i + 1) % n === j ? a2 : a1;
        const farA = shared === a2 ? a1 : a2;
        const farB = shared === b1 ? b2 : b1;
        if (orient(a1, a2, farB) === 0 && onSegment(a1, a2, farB)) return false;
        if (orient(b1, b2, farA) === 0 && onSegment(b1, b2, farA)) return false;
        continue;
      }
      if (segmentsMeet(a1, a2, b1, b2)) return false;
    }
    active.push(i);
  }
  return true;
}

/**
 * The decimal places a polygon's degrees may be written at, coarsest first.
 * Eight (about 1 mm of latitude) is the usual step. A ring that is simple
 * before rounding can cross or touch itself on that grid (two sides less than
 * a step apart land on one line), and is then written at the first finer step
 * that keeps it simple.
 */
export const POLYGON_DEGREE_DECIMALS = [8, 9, 10] as const;

/** Why a polygon is not written: its longitude/latitude ring crosses or touches itself at every written step. */
export const RING_NOT_SIMPLE_WITHHELD =
  'The boundary crosses or touches itself in longitude/latitude at the written coordinate precision, so no valid Polygon can be written. '
  + 'The measured values are kept with the feature.';

/**
 * The decimals at which the unrounded lon/lat ring (open, no closing vertex)
 * is a simple ring once rounded, or null when it is simple at none of
 * {@link POLYGON_DEGREE_DECIMALS}. The test is exact on the written grid.
 */
export function simpleRingDecimals(ring: readonly (readonly number[])[]): number | null {
  for (const d of POLYGON_DEGREE_DECIMALS) {
    const f = 10 ** d;
    if (gridRingIsSimple(ring.map((q) => [Math.round(q[0] * f), Math.round(q[1] * f)] as const))) return d;
  }
  return null;
}

/** A degree value rounded to `decimals` places, the same grid {@link simpleRingDecimals} tests. */
export function degreesAt(n: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

/** Why a ring across the 180° meridian is not written: it cannot be split there into polygons. */
export const ANTIMERIDIAN_WITHHELD =
  'The boundary crosses the 180° meridian (the date line) and spans 360° of longitude or more, '
  + 'so it cannot be split at 180° into polygons and no geometry is written. The measured values are kept with the feature.';

/** Why a ring that winds more than once round a pole is not written. */
export const POLE_WINDING_WITHHELD =
  'The boundary winds more than once round a pole, so it crosses itself and is not a valid Polygon. '
  + 'No geometry is written. The measured values are kept with the feature.';

/** Why a ring round a pole, or through one, is not written: the side that holds the measured area is not decided. */
export const POLE_RING_WITHHELD =
  'The boundary encircles a pole or passes through one, and the side that holds the measured area is not decided, '
  + 'because the boundary has no plan area in the source frame or the conversion to longitude/latitude does not keep one orientation along it. '
  + 'No geometry is written. The measured values are kept with the feature.';

/** Why a ring through a pole is not written as a polygon. */
export const POLE_VERTEX_WITHHELD =
  'The boundary passes through a pole more than once, through both poles, or through one pole while it encircles the other, '
  + 'so it cannot be written as one polygon in longitude/latitude and no geometry is written. The measured values are kept with the feature.';

/** Why an area round a pole is written with edges along 180° and the pole. */
export function poleRingNote(pole: Pole): string {
  const [name, lat] = pole === 1 ? ['North', '90°'] : ['South', '-90°'];
  return `The boundary encircles the ${name} Pole and is written cut at the 180° meridian (the date line) and closed along 180° and latitude ${lat}, `
    + 'so map software fills the side that holds the pole. The vertices at 180° are interpolated along the boundary; '
    + `the edges along 180° and latitude ${lat} are added and are not a measured boundary. The measured values are unchanged.`;
}

/** Why an area with a vertex at a pole is written with an edge along the pole. */
export function poleVertexNote(pole: Pole, cut: boolean): string {
  const [name, lat] = pole === 1 ? ['North', '90°'] : ['South', '-90°'];
  return `The boundary has a vertex at the ${name} Pole, where longitude is undefined. That vertex is written as two vertices at latitude ${lat}, `
    + `at the longitudes of the edges that meet there, joined by an edge along latitude ${lat} that is added and is not a measured boundary. `
    + (cut ? 'The boundary is written cut at the 180° meridian (the date line), with the vertices at 180° interpolated along it. ' : '')
    + 'The measured values are unchanged.';
}

/** Why an area with an edge through a pole is written with an edge along the pole. */
export function poleEdgeNote(pole: Pole, cut: boolean): string {
  const [name, lat] = pole === 1 ? ['North', '90°'] : ['South', '-90°'];
  return `An edge of the boundary passes through the ${name} Pole, where longitude is undefined. The pole is written on that edge as two vertices at latitude ${lat}, `
    + `at the longitudes of the edge ends, joined by an edge along latitude ${lat} that is added and is not a measured boundary. `
    + (cut ? 'The boundary is written cut at the 180° meridian (the date line), with the vertices at 180° interpolated along it. ' : '')
    + 'The measured values are unchanged.';
}

/** Why an area across the 180° meridian is written in parts. */
export const ANTIMERIDIAN_RING_SPLIT_NOTE =
  'The boundary crosses the 180° meridian (the date line) and is written as polygons split there, so map software draws it the short way. '
  + 'The vertices at 180° are interpolated along the boundary; the measured values are unchanged.';

/** Why an area across the 180° meridian is written as one polygon cut there. */
export const ANTIMERIDIAN_RING_CUT_NOTE =
  'The boundary crosses the 180° meridian (the date line) and is written as one polygon cut there, so map software draws it the short way. '
  + 'Any part beyond 180° narrower than the written precision is left out. '
  + 'The vertices at 180° are interpolated along the boundary; the measured values are unchanged.';

/** Why a line across the 180° meridian is written in parts. */
export const ANTIMERIDIAN_SPLIT_NOTE =
  'The line crosses the 180° meridian (the date line) and is written in parts split there, so map software draws it the short way. '
  + 'The end points at 180° are interpolated along the line; the measured values are unchanged.';

/**
 * A line whose written positions cross the 180° meridian, split there into
 * parts (RFC 7946 section 3.1.9), each edge taken the short way. The end
 * points added at ±180° carry latitude and height interpolated along the
 * edge. Every position is written with `write`; a part that collapses to one
 * position once written is left out, and when none is left the line is
 * withheld with the collapse reason.
 */
export function antimeridianLineParts(
  positions: readonly (readonly number[])[],
  write: (q: LonLatZ) => number[],
): { parts: number[][][] } | { withheld: string } {
  const line = positions.map((q): LonLatZ => [q[0], q[1], q[2] ?? 0]);
  const written = splitAtAntimeridian(unwrapLongitudes(line)).map((part) => part.map(write));
  const parts = written.filter((part) => collapsedGeometryReason('LineString', part) === null);
  if (parts.length > 0) return { parts };
  return { withheld: collapsedGeometryReason('LineString', written[0] ?? [write(line[0])]) as string };
}

/**
 * How the source frame of a ring meets longitude/latitude, found only when a
 * ring round a pole or through one needs it.
 */
export interface RingFrame {
  /**
   * 1 when the measured area lies to the left of the ring as drawn, with
   * longitude east and latitude north; -1 to the right; null when not decided.
   */
  readonly side: 1 | -1 | null;
  /**
   * Per vertex: true when it is at a pole and the source frame holds that
   * pole as one point, so its longitude is undefined.
   */
  readonly poleIsPoint: readonly boolean[];
}

/**
 * The {@link RingFrame} of a ring of local points that `toLonLat` places. The
 * measured area is the side of the ring that is bounded in the source plan;
 * which side that is in longitude/latitude follows from the ring's plan
 * orientation and the sign of the conversion's Jacobian, found by finite
 * steps at the vertices. A vertex too near a pole for the step is skipped.
 * The side is null when the plan has no area, no vertex can be used, or the
 * sign changes along the ring. A vertex at a pole holds the pole as one point
 * when steps round it in the plan reach longitudes more than 90° apart.
 */
export function ringFrame(points: readonly Vec3[], up: Vec3, toLonLat: (p: Vec3) => readonly number[]): RingFrame {
  const len = Math.hypot(up[0], up[1], up[2]);
  const u: Vec3 = [up[0] / len, up[1] / len, up[2] / len];
  const ref: Vec3 = Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const c = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const r = c(u, ref);
  const rl = Math.hypot(r[0], r[1], r[2]);
  const e1: Vec3 = [r[0] / rl, r[1] / rl, r[2] / rl];
  const e2 = c(u, e1);
  const plan = points.map((p) => [p[0] * e1[0] + p[1] * e1[1] + p[2] * e1[2], p[0] * e2[0] + p[1] * e2[1] + p[2] * e2[2]]);
  let span = 0;
  for (const a of plan) for (const b of plan) span = Math.max(span, Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
  const area = signedLonLatRingArea(plan);
  const h = 1e-4 * span;
  const at = (p: Vec3, e: Vec3, k: number): readonly number[] => toLonLat([p[0] + k * h * e[0], p[1] + k * h * e[1], p[2] + k * h * e[2]]);
  // Longitude difference taken the short way.
  const dLon = (a: number, b: number): number => ((((a - b) % 360) + 540) % 360) - 180;
  const finite = (...qs: (readonly number[])[]): boolean => qs.every((q) => Number.isFinite(q[0]) && Number.isFinite(q[1]));
  let sign = 0;
  let mixed = false;
  const poleIsPoint = points.map((p) => {
    const q = toLonLat(p);
    if (!finite(q) || !(h > 0)) return false;
    if (atPole(q)) {
      const round = [at(p, e1, 1), at(p, e2, 1), at(p, e1, -1), at(p, e2, -1)];
      return finite(...round) && round.some((a) => round.some((b) => Math.abs(dLon(a[0], b[0])) > 90));
    }
    const a = at(p, e1, 1);
    const b = at(p, e2, 1);
    if (!finite(a, b)) return false;
    const ja = [dLon(a[0], q[0]), a[1] - q[1]];
    const jb = [dLon(b[0], q[0]), b[1] - q[1]];
    // A step that turns longitude by more than a degree is too near a pole.
    if (Math.abs(ja[0]) > 1 || Math.abs(jb[0]) > 1) return false;
    const det = Math.sign(ja[0] * jb[1] - ja[1] * jb[0]);
    if (det === 0 || (sign !== 0 && det !== sign)) mixed = true;
    sign = det;
    return false;
  });
  const flat = !(Math.abs(area) > 1e-12 * span * span);
  return { side: flat || mixed || sign === 0 ? null : ((Math.sign(area) * sign) as 1 | -1), poleIsPoint };
}

/** A ring with a vertex at the pole put on each edge through one; see {@link poleEdgeRing}. */
export interface PoleEdgeRing {
  /** The unrounded longitude, latitude and height, open, with a vertex at the pole on each edge through one. */
  readonly lonLat: LonLatZ[];
  /** The ring's frame, each added vertex held as one point. */
  readonly frame: () => RingFrame;
}

/** Plan steps along an edge to find whether it passes through a pole. */
const POLE_EDGE_STEPS = 64;
/** Degrees of latitude within which a point on an edge counts as at a pole. */
const POLE_EDGE_LATITUDE = 1e-9;
/** Degrees of longitude within which a point on an edge counts as on the meridian of an edge end. */
const POLE_EDGE_MERIDIAN = 1e-6;
/**
 * Fraction of an edge's length, in degrees of arc along its meridians, within
 * which a point on it counts as at the pole or as on the meridian of an edge
 * end. Near the pole a sideways offset far below the precision of the plan
 * turns into a large error in longitude, so there the test is by distance.
 */
const POLE_EDGE_ARC = 1e-9;
/** Degrees of longitude short of 180° within which an edge's ends count as 180° apart. */
const POLE_EDGE_ENDS = 1e-7;

/**
 * Where a straight plan edge from `pa` to `pb` passes through a pole: the
 * fraction along it and the pole, or null when it does not. Its ends `a` and
 * `b` are 180° of longitude apart. Every plan step along it lies on the
 * meridian of `a` up to the pole and on the meridian of `b` after it, as an
 * edge through the pole in a frame that holds the pole as one point does.
 * A step counts as on a meridian when its longitude is within
 * {@link POLE_EDGE_MERIDIAN} of it, or when it lies within
 * {@link POLE_EDGE_ARC} of the edge length of that meridian; it counts as at
 * the pole within that distance of it, or where no plan position lies
 * between a step on one meridian and a step on the other.
 */
function edgeThroughPole(
  pa: Vec3,
  pb: Vec3,
  a: readonly number[],
  b: readonly number[],
  toLonLat: (p: Vec3) => readonly number[],
): { t: number; pole: Pole } | null {
  const dLon = (x: number, y: number): number => ((((x - y) % 360) + 540) % 360) - 180;
  // The edge length in degrees of arc through the nearer pole, and the distance that counts as on it.
  const length = 180 - Math.abs(a[1]) - Math.abs(b[1]);
  const near = Math.max(POLE_EDGE_LATITUDE, POLE_EDGE_ARC * length);
  // Distance in degrees of arc from a point at colatitude `c` to a meridian `d` degrees of longitude away.
  const rad = Math.PI / 180;
  const offMeridian = (c: number, d: number): number => Math.asin(Math.sin(c * rad) * Math.sin(Math.min(Math.abs(d), 90) * rad)) / rad;
  const onMeridian = (q: readonly number[], m: number, c: number): boolean => {
    const d = dLon(q[0], m);
    return Math.abs(d) <= POLE_EDGE_MERIDIAN || (Math.abs(d) < 90 && offMeridian(c, d) <= near);
  };
  const pointAt = (t: number): Vec3 => [pa[0] + t * (pb[0] - pa[0]), pa[1] + t * (pb[1] - pa[1]), pa[2] + t * (pb[2] - pa[2])];
  // -1 on the meridian of a, 1 on that of b, 0 at a pole, null elsewhere.
  const sideAt = (t: number): { s: -1 | 0 | 1; lat: number } | null => {
    const q = toLonLat(pointAt(t));
    if (!Number.isFinite(q[1])) return null;
    const c = 90 - Math.abs(q[1]);
    if (c <= near) return { s: 0, lat: q[1] };
    if (!Number.isFinite(q[0])) return null;
    if (onMeridian(q, a[0], c)) return { s: -1, lat: q[1] };
    if (onMeridian(q, b[0], c)) return { s: 1, lat: q[1] };
    return null;
  };
  let lo = 0;
  let hi = 1;
  let found: { t: number; lat: number } | null = null;
  for (let k = 1; k < POLE_EDGE_STEPS; k++) {
    const t = k / POLE_EDGE_STEPS;
    const at = sideAt(t);
    if (!at) return null;
    if (at.s === 0) {
      if (hi < 1) return null;
      found ??= { t, lat: at.lat };
    } else if (at.s === -1) {
      if (found || hi < 1) return null;
      lo = t;
    } else if (hi === 1) {
      hi = t;
    }
  }
  // No step landed at the pole: halve the step between the two meridians
  // until one does, or until no plan position lies between them.
  for (let i = 0; i < 80 && !found; i++) {
    const t = (lo + hi) / 2;
    if (t <= lo || t >= hi) {
      found = { t: lo, lat: toLonLat(pointAt(lo))[1] };
      break;
    }
    const at = sideAt(t);
    if (!at) return null;
    if (at.s === 0) found = { t, lat: at.lat };
    else if (at.s === -1) lo = t;
    else hi = t;
  }
  return found && Number.isFinite(found.lat) && found.lat !== 0 ? { t: found.t, pole: found.lat > 0 ? 1 : -1 } : null;
}

/**
 * The ring's unrounded positions (open) with a vertex at the pole put on each
 * edge that passes through a pole in the source plan, or null when none does.
 * Such an edge has ends 180° of longitude apart and runs along the meridian
 * of one end up to the pole and along that of the other end from it; written
 * straight in longitude/latitude it would follow neither. The added vertex
 * takes the height interpolated along the edge, and the returned frame holds
 * it as one point, so the ring is written as a ring with a vertex at a pole
 * (see {@link antimeridianRingParts}). An edge with an end at a pole is left
 * as it is.
 */
export function poleEdgeRing(
  points: readonly Vec3[],
  unrounded: readonly (readonly number[])[],
  toLonLat: (p: Vec3) => readonly number[],
  frame: () => RingFrame,
): PoleEdgeRing | null {
  const n = points.length;
  if (n < 3 || unrounded.length !== n) return null;
  const positions: LonLatZ[] = [];
  const added: boolean[] = [];
  let any = false;
  for (let i = 0; i < n; i++) {
    const a = unrounded[i];
    const b = unrounded[(i + 1) % n];
    positions.push([a[0], a[1], a[2] ?? 0]);
    added.push(false);
    const finite = [a[0], a[1], b[0], b[1]].every(Number.isFinite);
    if (!finite || atPole(a) || atPole(b)) continue;
    const step = Math.abs(((((b[0] - a[0]) % 360) + 540) % 360) - 180);
    if (step < 180 - POLE_EDGE_ENDS) continue;
    const through = edgeThroughPole(points[i], points[(i + 1) % n], a, b, toLonLat);
    if (!through) continue;
    const za = a[2] ?? 0;
    const zb = b[2] ?? 0;
    positions.push([a[0], 90 * through.pole, za + through.t * (zb - za)]);
    added.push(true);
    any = true;
  }
  if (!any) return null;
  let found: RingFrame | undefined;
  return {
    lonLat: positions,
    frame: () => {
      found ??= (() => {
        const base = frame();
        let k = 0;
        return { side: base.side, poleIsPoint: added.map((x) => x || base.poleIsPoint[k++] === true) };
      })();
      return found;
    },
  };
}

/**
 * A simple ring (unrounded positions, open) whose written positions cross the
 * 180° meridian, or that has a vertex at a pole, split at 180° into
 * counterclockwise polygons (RFC 7946 section 3.1.9), each closed, every edge
 * taken the short way. The ring is tested as one ring in continuous
 * longitudes first: one that has no plan area once written, or is not simple
 * at any written step, is withheld with its reason.
 *
 * A vertex at a pole that the source frame holds as one point is written as
 * two vertices at the pole (see {@link openAtPole}), and `poleVertex` names
 * that pole. A ring that winds once round a pole is closed along 180° and the
 * pole on the side that holds the measured area (see {@link splitPolarRing}),
 * and `pole` names that pole. Both need `frame`; a ring whose side is not
 * decided, that winds more than once round a pole, or that passes through a
 * pole in another way is withheld with its reason.
 *
 * Every position is written with `write` at the decimals that keep the ring
 * simple. A part that collapses once written is left out. `reversed` is true
 * when the drawn order was turned, so the area is on the left. `cut` is true
 * when the ring crosses the 180° meridian.
 */
export function antimeridianRingParts(
  positions: readonly (readonly number[])[],
  write: (q: LonLatZ, decimals: number) => number[],
  frame: () => RingFrame,
): RingParts | { withheld: string } {
  const open = positions.map((q): LonLatZ => [q[0], q[1], q[2] ?? 0]);
  let found: RingFrame | undefined;
  const once = (): RingFrame => (found ??= frame());
  if (open.some((q, i) => atPole(q) && once().poleIsPoint[i])) return poleVertexRingParts(open, write, once().side);
  const turns = ringTurns(open);
  if (turns !== 0) return polarRingParts(open, turns, write, once);
  const ring = unwrapRing(open);
  if (!ring) return { withheld: ANTIMERIDIAN_WITHHELD };
  return plainRingParts(ring, write, null);
}

/** A ring written as polygons; see {@link antimeridianRingParts}. */
export interface RingParts {
  readonly parts: number[][][];
  readonly reversed: boolean;
  readonly decimals: number;
  readonly pole: Pole | null;
  readonly poleVertex: Pole | null;
  readonly cut: boolean;
}

/**
 * A ring of continuous longitudes that spans less than 360° and does not wind
 * round the axis, split at the 180° meridian it crosses. With `side` set, the
 * ring's orientation in longitude/latitude must put the measured area on
 * that side.
 */
function plainRingParts(
  ring: readonly LonLatZ[],
  write: (q: LonLatZ, decimals: number) => number[],
  side: 1 | -1 | null,
  poleVertex: Pole | null = null,
): RingParts | { withheld: string } {
  const plan = polygonPlan(ring.map((q) => [degreesAt(q[0], 8), degreesAt(q[1], 8)]), GEOJSON_DEGREE_STEP);
  if (plan.reason) return { withheld: plan.reason };
  if (poleVertex !== null && Math.sign(plan.signedArea) !== side) return { withheld: side === null ? POLE_RING_WITHHELD : POLE_VERTEX_WITHHELD };
  const decimals = simpleRingDecimals(ring);
  if (decimals === null) return { withheld: RING_NOT_SIMPLE_WITHHELD };
  const reversed = plan.signedArea < 0;
  const parts = writtenParts(splitRingAtAntimeridian(reversed ? ring.slice().reverse() : ring), write, decimals);
  return parts.length > 0
    ? { parts, reversed, decimals, pole: null, poleVertex, cut: ringCrossesMeridian(ring) }
    : { withheld: collapsedGeometryReason('Polygon', []) as string };
}

/**
 * A ring with a vertex at a pole, that vertex written as two vertices at the
 * pole (see {@link openAtPole}). The ring then does not wind round the axis;
 * its orientation must put the measured area on `side`, or the ring also
 * encircles the other pole and is withheld.
 */
function poleVertexRingParts(
  open: readonly LonLatZ[],
  write: (q: LonLatZ, decimals: number) => number[],
  side: 1 | -1 | null,
): RingParts | { withheld: string } {
  const opened = openAtPole(open);
  if (!opened) return { withheld: POLE_VERTEX_WITHHELD };
  const lons = opened.ring.map((q) => q[0]);
  if (Math.max(...lons) - Math.min(...lons) >= 360) return { withheld: ANTIMERIDIAN_WITHHELD };
  return plainRingParts(opened.ring, write, side, opened.pole);
}

/**
 * A ring that winds round a pole, closed along 180° and the pole on the side
 * that holds the measured area (see {@link antimeridianRingParts}). Its
 * simplicity is tested on the ring repeated round the axis three times and
 * closed along the pole.
 */
function polarRingParts(
  open: readonly LonLatZ[],
  turns: number,
  write: (q: LonLatZ, decimals: number) => number[],
  frame: () => RingFrame,
): RingParts | { withheld: string } {
  if (Math.abs(turns) !== 1) return { withheld: POLE_WINDING_WITHHELD };
  const side = frame().side;
  if (side === null) return { withheld: POLE_RING_WITHHELD };
  // Eastward round the axis, north is on the left; westward, south.
  const pole = (side * turns) as Pole;
  const { ring, reversed } = orientPolarRing(open, pole);
  const decimals = simpleRingDecimals(polarRingClosed(ring, pole));
  const split = decimals === null ? null : splitPolarRing(ring, pole);
  if (decimals === null || !split) return { withheld: RING_NOT_SIMPLE_WITHHELD };
  const parts = writtenParts(split, write, decimals);
  return parts.length > 0
    ? { parts, reversed, decimals, pole, poleVertex: null, cut: true }
    : { withheld: collapsedGeometryReason('Polygon', []) as string };
}

/** Open parts written at `decimals`, repeated vertices dropped, each closed; a part that collapses is left out. */
function writtenParts(split: readonly LonLatZ[][], write: (q: LonLatZ, decimals: number) => number[], decimals: number): number[][][] {
  const same = (a: readonly number[], b: readonly number[]): boolean => a[0] === b[0] && a[1] === b[1];
  const parts: number[][][] = [];
  for (const part of split) {
    const written = part.map((q) => write(q, decimals)).filter((q, i, all) => i === 0 || !same(q, all[i - 1]));
    while (written.length > 1 && same(written[0], written[written.length - 1])) written.pop();
    if (!polygonPlan(written, 10 ** -decimals).reason) parts.push([...written, written[0]]);
  }
  return parts;
}

/**
 * True when some edge of the written geometry crosses the 180° meridian: its
 * two ends are more than 180° of longitude apart, so the short way between
 * them crosses ±180° while a reader joins them the long way. A polygon's
 * closing edge counts.
 */
export function crossesAntimeridian(type: 'LineString' | 'Polygon', positions: readonly number[][]): boolean {
  const n = positions.length;
  const edges = type === 'Polygon' ? n : n - 1;
  for (let i = 0; i < edges; i++) {
    if (Math.abs(positions[(i + 1) % n][0] - positions[i][0]) > 180) return true;
  }
  return false;
}

/**
 * True when every vertex has the same plan position before any rounding and
 * the heights differ: a purely vertical line. A line that only collapses once
 * its degrees are rounded is not vertical.
 */
export function isPlanVertical(plan: readonly (readonly number[])[], heights: readonly number[]): boolean {
  if (plan.length < 2 || heights.length !== plan.length || !heights.every(Number.isFinite)) return false;
  const [lon, lat] = plan[0];
  return plan.every((q) => q[0] === lon && q[1] === lat) && heights.some((z) => z !== heights[0]);
}

/** GeoJSON geometry for a kind, validated in the output frame, plus the source heights of its points. */
function geometryFor(
  m: Measurement,
  ctx: MeasurementExportContext,
  lonLat: GeoJsonLonLat,
): { geometry: GeoJsonGeometry | null; withheld: string | null; elevations: (number | null)[]; note?: string } | null {
  const g = geometryPoints(m, ctx);
  if (!g) return null;
  const out = g.points.map((p) => ctx.toOutput(p, m));
  const unrounded = out.map((p) => lonLatUnrounded(lonLat, p));
  const positions = unrounded.map((q) => writtenAt(q));
  const elevations = out.map((p) => {
    const z = lonLat.map(p)[2];
    return Number.isFinite(z) ? Math.round(z * 1e4) / 1e4 : null;
  });
  // Before any plan test: across ±180° the degrees are not a plane. A line is
  // split at the meridian into a MultiLineString, a ring into a MultiPolygon.
  // A ring round a pole is closed along 180° and the pole. A vertex at a pole
  // that the source frame holds as one point has no longitude, so a ring with
  // one takes the same path, and so does a ring with an edge through such a
  // pole, which gets a vertex there.
  let frame: RingFrame | undefined;
  const ringFrameOnce = (): RingFrame =>
    (frame ??= ringFrame(g.points, ctx.up, (p) => lonLat.map(ctx.toOutput(p, m))));
  const poleVertex = g.type === 'Polygon' && unrounded.some((q, i) => atPole(q) && ringFrameOnce().poleIsPoint[i]);
  const poleEdge = g.type === 'Polygon'
    ? poleEdgeRing(g.points, unrounded, (p) => lonLat.map(ctx.toOutput(p, m)), ringFrameOnce)
    : null;
  if (poleVertex || poleEdge || crossesAntimeridian(g.type, positions)) {
    if (g.type === 'Polygon') {
      const crossing = ringCrossingWithheld(m, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres);
      if (crossing) return { geometry: null, withheld: crossing, elevations };
      const split = antimeridianRingParts(poleEdge?.lonLat ?? unrounded, (q, d) =>
        writtenAt(lonLat.withAltitude ? [q[0], q[1], Math.round(q[2] * 1e4) / 1e4] : [q[0], q[1]], d), poleEdge?.frame ?? ringFrameOnce);
      if ('withheld' in split) return { geometry: null, withheld: split.withheld, elevations };
      const ordered = split.reversed ? elevations.slice().reverse() : elevations;
      const geometry: GeoJsonGeometry = split.parts.length === 1
        ? { type: 'Polygon', coordinates: split.parts }
        : { type: 'MultiPolygon', coordinates: split.parts.map((r) => [r]) };
      if (split.poleVertex !== null && poleEdge) {
        const pole = poleEdgeNote(split.poleVertex, split.cut);
        const note = lonLat.sourceHeights
          ? `${pole} elevations_source lists the measured vertices only, not the vertices at the pole${split.cut ? ' or at 180°' : ''}.`
          : pole;
        return { geometry, withheld: null, elevations: ordered, note };
      }
      if (split.poleVertex !== null) {
        const pole = poleVertexNote(split.poleVertex, split.cut);
        const note = lonLat.sourceHeights
          ? `${pole} elevations_source lists the measured vertices only: one entry for the vertex at the pole${split.cut ? ', none for the vertices at 180°' : ''}.`
          : pole;
        return { geometry, withheld: null, elevations: ordered, note };
      }
      if (split.pole !== null) {
        const pole = poleRingNote(split.pole);
        const note = lonLat.sourceHeights
          ? `${pole} elevations_source lists the measured vertices only, not the vertices at 180° or at the pole.`
          : pole;
        return { geometry, withheld: null, elevations: ordered, note };
      }
      const ringNote = split.parts.length === 1 ? ANTIMERIDIAN_RING_CUT_NOTE : ANTIMERIDIAN_RING_SPLIT_NOTE;
      const note = lonLat.sourceHeights
        ? `${ringNote} elevations_source lists the measured vertices only, not the vertices at 180°.`
        : ringNote;
      return { geometry, withheld: null, elevations: ordered, note };
    }
    const split = antimeridianLineParts(positions, (q) =>
      lonLat.withAltitude ? writtenAt([q[0], q[1], Math.round(q[2] * 1e4) / 1e4]) : writtenAt([q[0], q[1]]));
    if ('withheld' in split) return { geometry: null, withheld: split.withheld, elevations };
    if (split.parts.length === 1) return { geometry: { type: 'LineString', coordinates: split.parts[0] }, withheld: null, elevations };
    const note = lonLat.sourceHeights
      ? `${ANTIMERIDIAN_SPLIT_NOTE} elevations_source lists the measured vertices only, not the end points at 180°.`
      : ANTIMERIDIAN_SPLIT_NOTE;
    return { geometry: { type: 'MultiLineString', coordinates: split.parts }, withheld: null, elevations, note };
  }
  if (g.type === 'LineString') {
    const withheld = collapsedGeometryReason('LineString', positions);
    // Written in 2D, a purely vertical line has one plan position: it is
    // written there as a Point, and its heights stay in the elevations. With
    // heights written, positions that still coincide collapse by rounding.
    if (withheld && !lonLat.withAltitude && isPlanVertical(unrounded, out.map((p) => lonLat.map(p)[2]))) {
      return { geometry: { type: 'Point', coordinates: positions[0] }, withheld: null, elevations };
    }
    if (withheld) return { geometry: null, withheld, elevations };
    return { geometry: { type: 'LineString', coordinates: positions }, withheld: null, elevations };
  }
  const plan = polygonPlan(positions, GEOJSON_DEGREE_STEP);
  if (plan.reason) return { geometry: null, withheld: plan.reason, elevations };
  // A measured ring that crosses itself is no polygon, whatever its plan.
  const crossing = ringCrossingWithheld(m, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres);
  if (crossing) return { geometry: null, withheld: crossing, elevations };
  // The ring as written must be simple; a finer step is used when the usual
  // one would join two sides that are less than a step apart.
  const decimals = simpleRingDecimals(unrounded);
  if (decimals === null) return { geometry: null, withheld: RING_NOT_SIMPLE_WITHHELD, elevations };
  const written = decimals === 8 ? positions : unrounded.map((q) => writtenAt(q, decimals));
  // RFC 7946 §3.1.6: an exterior ring is counter-clockwise. A ring picked
  // clockwise is reversed, with its elevations kept in the same order.
  const cw = plan.signedArea < 0;
  const ccw = cw ? written.slice().reverse() : written;
  const ring = ccw.concat([ccw[0]]); // close the ring (RFC 7946)
  return { geometry: { type: 'Polygon', coordinates: [ring] }, withheld: null, elevations: cw ? elevations.slice().reverse() : elevations };
}

/** The withheld keys as nulls, and why, for a record with figures below its position step. */
function unresolvedProps(m: Measurement, ctx: MeasurementExportContext, steps: AxisSteps | null, unitsKnown: boolean): Record<string, unknown> {
  const vv = ctx.verticalUnitToMetres ?? ctx.unitToMetres;
  const keys = unresolvedMetricKeys(m, ctx.up, ctx.unitToMetres, vv, steps);
  if (keys.length === 0 || !steps) return {};
  return { ...Object.fromEntries(keys.map((k) => [unitsKnown ? k : sourceUnitKey(k), null])), not_resolved: unresolvedReason(steps, ctx.up, ctx.unitToMetres, vv) };
}

/** The `area_withheld` property for a record whose ring establishes no area. */
function areaNoteProp(m: Measurement, ctx: MeasurementExportContext): { area_withheld?: string; angle_withheld?: string; volume_withheld?: string; chart_withheld?: string; volume_preview?: string; source_record?: string } {
  const note = areaWithheldNote(m, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres)
    ?? footprintWithheldNote(m, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres);
  const angle = angleWithheldNote(m, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres);
  const unread = ctx.unreadOf?.(m);
  const box = boxVolumeWithheldNote(m, ctx.up) ?? volumeFiguresWithheldNote(m) ?? (m.kind === 'volume' ? unread : undefined);
  const preview = volumePreviewNote(m);
  return { ...(note ? { area_withheld: note } : {}), ...(angle ? { angle_withheld: angle } : {}), ...(box ? { volume_withheld: box } : {}), ...(m.kind === 'profile' && unread ? { chart_withheld: unread } : {}), ...(preview ? { volume_preview: preview } : {}), ...(m.sourceRecord ? { source_record: sourceRecordText(m.sourceRecord) } : {}) };
}

/**
 * Serialise measurements to an RFC 7946 GeoJSON FeatureCollection
 * (pretty-printed): geometry in WGS 84 longitude/latitude, no `crs` member.
 * The measured values in the properties are the ones computed in the source
 * projected/metric frame, exactly as the CSV carries them; nothing is
 * recomputed from the degrees. Throws {@link GeoJsonLonLatError} when
 * `ctx.lonLat` is absent or a point cannot be placed.
 */
export function measurementsToGeoJSON(
  given: readonly Measurement[],
  ctx: MeasurementExportContext,
): string {
  const measurements = withCheckedVolumes(given, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres);
  const lonLat = ctx.lonLat;
  if (!lonLat) throw new GeoJsonLonLatError(GEOJSON_NEEDS_LONLAT);
  // Same rule as the CSV: with no resolved scale the property names say source
  // units rather than asserting metres to a parser.
  const unitsKnown = ctx.unitsVerified ?? true;
  const features = measurements
    .map((m) => {
      const placed = geometryFor(m, ctx, lonLat);
      if (!placed) return null;
      const geometry = placed.geometry;
      // A figure the geographic frame refuses stays as its key with a null
      // value, and the feature says why, so a reader sees it was withheld
      // rather than never computed.
      const steps = ctx.positionSteps?.(m) ?? null;
      const metrics = geographicFilter(
        unitsKnown
          ? measurementMetrics(m, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres, 3, steps)
          : measurementMetrics(m, ctx.up, 1, 1, 3, steps),
        m,
        ctx.geographic,
        ctx.verticalRefused,
        ctx.verticalScaleInvalid,
      );
      const refused = refusalNote(m, ctx.geographic, ctx.verticalRefused, ctx.verticalScaleInvalid);
      const properties: Record<string, unknown> = {
        id: m.id,
        name: m.name,
        kind: m.kind,
        ...(ctx.sourceOf ? { source: ctx.sourceOf(m) } : {}),
        ...(unitsKnown ? metrics : inSourceUnits(metrics)),
        ...(refused ? { not_available: refused } : {}),
        ...unresolvedProps(m, ctx, steps, unitsKnown),
        ...areaNoteProp(m, ctx),
        ...(placed.withheld ? { geometry_withheld: placed.withheld } : {}),
        ...(placed.note ? { geometry_note: placed.note } : {}),
        ...(lonLat.sourceHeights ? { elevations_source: placed.elevations } : {}),
        ...supportProps(m, ctx),
      };
      if (ctx.crsName) properties.crs = ctx.crsName;
      // Same coverage verdict the CSV's grid_authority column carries — see
      // measurementsToCsv.
      if (m.kind === 'volume' && m.volume?.gridAuthority) properties.grid_authority = gridAuthorityExportValue(m.volume.gridAuthority);
      if (m.kind === 'volume' && m.volume?.method) properties.volume_method = m.volume.method;
      Object.assign(properties, volumeBaseLevelField(m, ctx, unitsKnown));
      const w = m.kind === 'volume' ? m.volume?.withheld : undefined;
      if (w) Object.assign(properties, { source_points: w.source, withheld_excluded: w.excluded, analysed_points: w.analysed });
      // Only a volume measured on a reduced source states how; a whole one adds nothing.
      if (w?.reduction) Object.assign(properties, reductionExportFields(w));
      return { type: 'Feature' as const, geometry, properties };
    })
    .filter((f): f is NonNullable<typeof f> => f !== null);

  // RFC 7946: WGS 84 lon/lat and no `crs` member. The source CRS stays as
  // each feature's `crs` property; how the degrees were reached, and whether
  // a height was written, is stated once here.
  const fc: Record<string, unknown> = {
    type: 'FeatureCollection',
    features,
    coordinate_note: [lonLat.datumCaveat, lonLat.altitudeNote].filter(Boolean).join(' '),
  };
  if (lonLat.sourceHeights) {
    const { verticalDatum, unit } = lonLat.sourceHeights;
    fc.vertical_reference = {
      elevations_source_datum: verticalDatum ?? 'not declared',
      elevations_source_unit: unit,
      note: 'elevations_source lists each measured vertex\'s source elevation in this datum and unit, unconverted. It is not an RFC 7946 (WGS 84 ellipsoidal) height. A line or area split at the 180° meridian has vertices at 180° that are not listed.',
    };
  }
  // Route the export through the ONE evidence gate (PR6): measurements sit below
  // their required evidence level, so the file carries the exploratory verdict
  // rather than leaving with no gate stamp at all. RFC 7946 permits foreign
  // members on a FeatureCollection, so a reader that ignores it is unaffected.
  // Each kind present gets its own verdict; a mixed file carries them all
  // rather than one kind's answer standing in for the rest.
  const claims = claimsPresent(measurements);
  const evidence =
    claims.map((c) => `${c}: ${evidenceNote(c)}${COMPARED_FIGURES[c] ?? ''}`).join(' ')
    + unverifiedUnitsCaveat(ctx.unitsVerified ?? true)
    + geographicRefusalCaveat(measurements.some((m) => refusalNote(m, ctx.geographic, ctx.verticalRefused, ctx.verticalScaleInvalid) === GEOGRAPHIC_NOT_AVAILABLE))
    + verticalRefusalCaveat(measurements.some((m) => refusalNote(m, ctx.geographic, ctx.verticalRefused, ctx.verticalScaleInvalid) === VERTICAL_NOT_AVAILABLE))
    + verticalScaleRefusalCaveat(measurements.some((m) => refusalNote(m, ctx.geographic, ctx.verticalRefused, ctx.verticalScaleInvalid) === VERTICAL_SCALE_NOT_AVAILABLE));
  // A collection with nothing in it makes no claim, so there is no verdict to
  // carry — and an `evidence: ""` member would be a field that says nothing
  // where a reader expects a statement. The key is omitted instead.
  if (evidence) fc.evidence = evidence;
  if (ctx.provenance) fc.provenance = lightProvenance(ctx.provenance);
  return JSON.stringify(fc, null, 2);
}

/**
 * The registered claim each measurement kind's headline figure belongs to.
 *
 * One hardcoded `MEAS-DISTANCE` stamped every row and every collection, so a
 * CSV of profiles carried the distance claim's exploratory verdict although
 * `MEAS-PROFILE` meets its required level, and a CSV of volumes was stamped
 * with a claim that never evaluated a volume. A record naming the wrong claim
 * is the same defect as one naming the wrong method.
 */
const CLAIM_FOR_KIND: Readonly<Record<Measurement['kind'], string>> = {
  distance: 'MEAS-DISTANCE',
  polyline: 'MEAS-DISTANCE',
  area: 'MEAS-AREA',
  height: 'MEAS-HEIGHT',
  angle: 'MEAS-ANGLE',
  slope: 'MEAS-ANGLE',
  profile: 'MEAS-PROFILE',
  box: 'MEAS-BOX',
  volume: 'VOL-POINT-SAMPLE',
};

/**
 * Which figures of a claim the comparison behind its level covers, for the
 * claims that also stamp figures outside it: a polyline cites the distance
 * claim and a slope cites the angle claim, and neither figure was compared.
 * Appended to the claim's note, so the note does not vouch for them.
 */
const COMPARED_FIGURES: Readonly<Record<string, string>> = {
  'MEAS-DISTANCE': ' The comparison covers the length between two points, not polyline totals, run, rise or grade.',
  'MEAS-HEIGHT': ' The comparison covers the height difference, not the horizontal distance beside it.',
  'MEAS-ANGLE': ' The comparison covers the angle at the middle of three points, not slope or grade.',
  'MEAS-BOX': ' The comparison covers the sides and volume of an axis-aligned box, not a flat box or a clip region.',
};

/**
 * The exported `grid_authority` value. The stored top tier `measured` is
 * written `exploratory_full_coverage`: VOL-STOCKPILE is an exploratory volume
 * preview at every tier, and full coverage is all that tier adds. `preview`
 * and `withheld` are written as stored.
 */
export function gridAuthorityExportValue(a: 'measured' | 'preview' | 'withheld'): string {
  return a === 'measured' ? 'exploratory_full_coverage' : a;
}

/**
 * The area-weighted grid's bare id (no `@version` — this file names a claim,
 * not a method tag, and `lint:method-literals` only walks `id@version`
 * strings). Kept beside `CLAIM_FOR_KIND` rather than duplicated at each call
 * site below.
 */
const GRID_METHOD_ID = 'olv.volume.stockpile-area-grid';

/**
 * The claim a measurement's headline figure actually belongs to. `kind` alone
 * decided this alone before the lasso record moved to the grid: every `'volume'` measurement was stamped
 * `VOL-POINT-SAMPLE`, which is wrong for a lasso record the grid now owns —
 * the same defect `CLAIM_FOR_KIND`'s own docstring names, one level down.
 *
 * A withheld grid published no figure at all: `fill`/`cut`/`net` are absent
 * (session.ts's parser and withStockpileGrid both refuse to smuggle numbers
 * past a withheld verdict), and the row's only actual numbers are the
 * `crossCheck`'s point-sample ones. Naming VOL-STOCKPILE there would stamp an
 * estimator that contributed nothing, so a withheld record falls through to
 * the point-sample claim that produced what the row actually shows.
 */
function claimForMeasurement(m: Measurement): string | undefined {
  if (
    m.kind === 'volume'
    && m.volume?.method?.startsWith(GRID_METHOD_ID)
    && m.volume.gridAuthority !== 'withheld'
  ) return 'VOL-STOCKPILE';
  return CLAIM_FOR_KIND[m.kind];
}

/**
 * The claims a mixed collection actually draws on, in a stable order so two
 * exports of the same set produce the same stamp.
 *
 * The comparator is explicit, and it is deliberately NOT `localeCompare`.
 * These ids are stamped into a provenance record, so the order has to be the
 * same everywhere: `localeCompare` is locale-dependent, and would let the same
 * measurement set produce a differently ordered stamp on a machine with a
 * different locale — losing exactly the stability this function exists for.
 * Code-unit order over an ASCII id set is total, deterministic and machine
 * independent.
 */
function claimsPresent(measurements: readonly Measurement[]): string[] {
  const seen = new Set<string>();
  for (const m of measurements) {
    const c = claimForMeasurement(m);
    if (c) seen.add(c);
  }
  return [...seen].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Stable CSV column order — every metric any kind can emit, plus identity, and
 * a trailing `evidence` column carrying the ONE gate verdict (PR §19). The
 * GeoJSON export stamps the full note once at collection level; a CSV has no
 * document header, so the honest status rides one column per row instead —
 * every measurement row states the same central claim status, so a spreadsheet
 * of measurements can never read as a validated deliverable when the registry
 * says it is only exploratory.
 */
/**
 * What a unit-bearing column is called when the scan's linear scale was never
 * resolved.
 *
 * A row used to carry `length_m` beside an evidence cell reading
 * "units-unverified (source render units, not metres)". A human reads both; a
 * program reading the header reads metres and is not told otherwise. The value
 * is a source-unit number in that case, so the column says so. Longest suffix
 * first: `_m3` and `_m2` must not be matched as `_m`.
 */
const SOURCE_UNIT_SUFFIXES: ReadonlyArray<readonly [string, string]> = [
  ['_m3', '_source3'],
  ['_m2', '_source2'],
  ['_m', '_source'],
];

/** A metric column name, rewritten to name the source unit instead. */
export function sourceUnitKey(key: string): string {
  for (const [metric, source] of SOURCE_UNIT_SUFFIXES) {
    if (key.endsWith(metric)) return `${key.slice(0, -metric.length)}${source}`;
  }
  return key;
}

/**
 * A polygon volume's base level as an elevation: the reference plane's height,
 * carried to the output through the same mapping as the vertices, then put in
 * metres with the vertical factor like every other figure. Keyed `base_level_m`,
 * or `base_level_source` (unconverted) when the scale is not verified. Empty
 * for every other kind, and when the frame refuses heights. A lasso volume
 * whose base moves with point density adds `equal_area_base_m`, in the same
 * frame, and `equal_area_fill_pct`, about how much that base changes the fill.
 */
function volumeBaseLevelField(m: Measurement, ctx: MeasurementExportContext, unitsKnown: boolean): Record<string, number> {
  const level = volumeBaseLevel(m, ctx);
  const equal = hasEqualAreaBase(m) ? volumeBaseLevel(m, ctx, m.volume!.equalAreaBaseOffset) : null;
  const vv = unitsKnown ? ctx.verticalUnitToMetres ?? ctx.unitToMetres : 1;
  const put = (key: string, height: number | null): Record<string, number> => {
    const value = height === null || !Number.isFinite(vv) || vv <= 0 ? null : roundMeasured(height * vv);
    return value === null ? {} : { [unitsKnown ? key : sourceUnitKey(key)]: value };
  };
  // A share of a refused or unresolved fill is withheld with it.
  const fillRefused = geographicRefuses(m, ctx.geographic, ctx.verticalRefused, ctx.verticalScaleInvalid)
    || unresolvedMetricKeys(m, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres ?? ctx.unitToMetres, ctx.positionSteps?.(m) ?? null).includes('fill_m3');
  const pct = equal === null || fillRefused ? undefined : equalAreaFillPercent(m.volume!);
  return { ...put('base_level_m', level), ...put('equal_area_base_m', equal), ...(pct === undefined ? {} : { equal_area_fill_pct: pct }) };
}

/** Whether a lasso volume states an equal-area base beside its base level. */
function hasEqualAreaBase(m: Measurement): boolean {
  return m.kind === 'volume' && m.volume !== undefined && equalAreaFillPercent(m.volume) !== undefined;
}

/** The base level, or a height `offset` above it, in the output frame's own vertical unit, or null. */
function volumeBaseLevel(m: Measurement, ctx: MeasurementExportContext, offset = 0): number | null {
  const v = m.volume;
  const p = m.points[0];
  if (m.kind !== 'volume' || !v || !p || !Number.isFinite(v.referenceZ) || ctx.verticalRefused || ctx.verticalScaleInvalid) return null;
  const up = ctx.up;
  const d = v.referenceZ + offset - (p[0] * up[0] + p[1] * up[1] + p[2] * up[2]);
  const onPlane: Vec3 = [p[0] + d * up[0], p[1] + d * up[1], p[2] + d * up[2]];
  // The height is read along the frame's up as the output carries it: a Y-up
  // layer keeps its height in Y unless the output rotates it, and a point one
  // unit up the axis shows where the axis went.
  const o = ctx.toOutput(onPlane, m);
  const o1 = ctx.toOutput([onPlane[0] + up[0], onPlane[1] + up[1], onPlane[2] + up[2]], m);
  const ax = [o1[0] - o[0], o1[1] - o[1], o1[2] - o[2]];
  const len = Math.hypot(ax[0], ax[1], ax[2]) || 1;
  return (o[0] * ax[0] + o[1] * ax[1] + o[2] * ax[2]) / len;
}

/**
 * Rewrite every unit-bearing key of a metrics record. Unitless keys pass
 * through. The values must already be in source units (factor 1).
 */
function inSourceUnits<T>(metrics: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(metrics).map(([k, v]) => [sourceUnitKey(k), v]));
}

const CSV_COLUMNS = [
  'id', 'name', 'kind', 'source', 'vertices',
  'length_m', 'horizontal_m', 'vertical_m', 'rise_m', 'run_m',
  'grade_pct', 'angle_deg', 'area_m2', 'horizontal_area_m2', 'perimeter_m',
  'width_m', 'depth_m', 'height_m', 'volume_m3', 'cut_m3', 'fill_m3', 'net_m3',
  // A polygon volume's base level, an elevation in metres like the other figures.
  'base_level_m',
  // A grid-owned lasso volume's coverage verdict, and the point-sample
  // cross-check kept beside its canonical cut_m3/fill_m3/net_m3 above — blank
  // on every other kind, and on a volume record from before the switch or
  // from the hand-drawn polygon tool, which has no grid counterpart.
  'coverage_fraction', 'interpolated_fraction', 'excluded_fraction', 'volume_method',
  'grid_authority', 'pointsample_cut_m3', 'pointsample_fill_m3', 'pointsample_net_m3',
  // A lasso result's input counts; `withheld_excluded` reads `unknown` when
  // the source carried no flags, never 0.
  'source_points', 'withheld_excluded', 'analysed_points',
  'evidence',
] as const;

/**
 * Appended after `evidence` when a volume rode on a reduced source. A noise
 * count reads `unavailable` where the source's labels could not support one,
 * never 0.
 */
const REDUCTION_CSV_COLUMNS = [
  'noise_excluded', 'reduction_mode', 'resident_points', 'declared_points', 'reduction_caveat',
] as const;

/**
 * Escape a CSV cell per RFC 4180 (quote when it contains , " CR or LF), and
 * neutralise spreadsheet formula injection. A string cell that begins with
 * `= + - @` or a tab/CR is interpreted as a formula by Excel/Sheets; a
 * measurement name like `=HYPERLINK(...)` round-tripped through a shared
 * `.olvsession` is attacker-controlled, so we prefix a literal `'` (the
 * conventional neutraliser) and force-quote to keep it. Numeric cells are never
 * neutralised, so a negative value like `-1.5` stays a plain number.
 */
function csvCell(v: string | number): string {
  const s = typeof v === 'number' ? plainDecimal(v) : String(v);
  const neutralise = typeof v === 'string' && /^[=+\-@\t\r]/.test(s);
  const cell = neutralise ? `'${s}` : s;
  return neutralise || /[",\r\n]/.test(cell) ? `"${cell.replaceAll(/"/g, '""')}"` : cell;
}

export { supportVerdict } from './supportVerdict';

/** The support grade and caption of `m`, as `support_grade` and `support`, or nothing. */
function supportProps(m: Measurement, ctx: MeasurementExportContext): Record<string, string> {
  if (!ctx.supportOf) return {};
  const s = ctx.supportOf(m);
  return s ? { support_grade: s.grade, support: s.caption } : { support_grade: 'not graded', support: '' };
}

/** Serialise measurements to a CSV — one row per measurement, metres throughout. */
export function measurementsToCsv(
  given: readonly Measurement[],
  ctx: MeasurementExportContext,
): string {
  const measurements = withCheckedVolumes(given, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres);
  // With no resolved scale the values are source-unit numbers, so the header
  // names them that way rather than asserting metres a parser would believe.
  const unitsKnown = ctx.unitsVerified ?? true;
  // The reduction columns exist only when some volume rode on a reduced
  // source, so every other export keeps the header it always had.
  const reducedColumns = measurements.some((m) => m.kind === 'volume' && m.volume?.withheld?.reduction)
    ? REDUCTION_CSV_COLUMNS
    : [];
  // The same rule for the equal-area base: only when some volume states one.
  const equalAreaColumns = measurements.some(hasEqualAreaBase) ? ['equal_area_base_m', 'equal_area_fill_pct'] : [];
  const supportColumns = ctx.supportOf ? (['support_grade', 'support'] as const) : [];
  const columns = [...(unitsKnown ? CSV_COLUMNS : CSV_COLUMNS.map(sourceUnitKey)), ...reducedColumns, ...(unitsKnown ? equalAreaColumns : equalAreaColumns.map(sourceUnitKey)), ...supportColumns];
  const rows: string[] = [columns.join(',')];
  // Route the CSV through the SAME one gate the GeoJSON path uses (PR §19):
  // measurements sit below their required evidence level, so every row carries
  // the exploratory verdict rather than leaving with no gate stamp at all.
  // The gate token, plus a units-unverified marker when the scan has no known
  // scale so a spreadsheet reader sees the same caveat the GeoJSON note carries
  // — the `_m` columns then read as nominal, not confirmed metres (M1).
  // Per ROW, because a CSV holds mixed kinds and one kind's verdict is not
  // the others'. `MEAS-PROFILE` meets its required level where `MEAS-DISTANCE`
  // does not, so stamping every row with the distance answer understated one
  // and misnamed the claim behind the rest.
  // A row the geographic frame refuses also names that in its evidence cell;
  // its refused figures are empty cells, and its pure-vertical ones remain.
  const evidenceFor = (m: Measurement): string => {
    const status = evidenceStatus(claimForMeasurement(m) ?? 'MEAS-DISTANCE');
    const units = unitsKnown ? status : `${status}; units-unverified (source render units, not metres)`;
    const refused = refusalNote(m, ctx.geographic, ctx.verticalRefused, ctx.verticalScaleInvalid);
    const withGeo = refused ? `${units}; ${refused}` : units;
    const note = areaWithheldNote(m, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres)
      ?? footprintWithheldNote(m, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres)
      ?? angleWithheldNote(m, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres)
      ?? boxVolumeWithheldNote(m, ctx.up);
    const vNote = volumeFiguresWithheldNote(m) ?? volumePreviewNote(m) ?? ctx.unreadOf?.(m);
    const noted = [withGeo, note, vNote].filter(Boolean).join('; ');
    const withNote = m.sourceRecord ? `${noted}; ${sourceRecordText(m.sourceRecord)}` : noted;
    const unresolved = unresolvedNote(m, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres, ctx.positionSteps?.(m) ?? null, unitsKnown);
    return unresolved ? `${withNote}; ${unresolved}` : withNote;
  };
  for (const m of measurements) {
    // With the scale unverified, every figure is computed in the source's own
    // units (factor 1) so the values match the `_source` keys they go under.
    const all = unitsKnown
      ? measurementMetrics(m, ctx.up, ctx.unitToMetres, ctx.verticalUnitToMetres, 3, ctx.positionSteps?.(m) ?? null)
      : measurementMetrics(m, ctx.up, 1, 1, 3, ctx.positionSteps?.(m) ?? null);
    // Refused figures are dropped, so the cell is empty like any figure the
    // geometry cannot establish.
    const raw = geographicRefuses(m, ctx.geographic, ctx.verticalRefused, ctx.verticalScaleInvalid)
      ? Object.fromEntries(Object.entries(all).filter(([k]) => keptUnderRefusal(m, k, ctx.geographic, ctx.verticalRefused, ctx.verticalScaleInvalid)))
      : ctx.geographic === true
        ? Object.fromEntries(Object.entries(all).filter(([k]) => degreeFrameKeeps(k)))
        : all;
    const metrics = unitsKnown ? raw : inSourceUnits(raw);
    const base: Record<string, string | number> = {
      id: m.id,
      name: m.name,
      kind: m.kind,
      ...(ctx.sourceOf ? { source: ctx.sourceOf(m) ?? '' } : {}),
      vertices: m.points.length,
      ...metrics,
      evidence: evidenceFor(m),
      ...supportProps(m, ctx),
    };
    if (m.kind === 'volume' && m.volume?.gridAuthority) base.grid_authority = gridAuthorityExportValue(m.volume.gridAuthority);
    if (m.kind === 'volume' && m.volume?.method) base.volume_method = m.volume.method;
    Object.assign(base, volumeBaseLevelField(m, ctx, unitsKnown));
    const w = m.kind === 'volume' ? m.volume?.withheld : undefined;
    if (w) Object.assign(base, { source_points: w.source, withheld_excluded: w.excluded, analysed_points: w.analysed });
    if (w?.reduction) Object.assign(base, reductionExportFields(w));
    rows.push(columns.map((c) => (c in base ? csvCell(base[c]) : '')).join(','));
  }
  return rows.join('\n');
}

/** Source-file digest and CRS origin for this export's provenance, resolved off the main thread. */
export { resolveExportDigests } from './exportDigests';

/** The `<name>.provenance.txt` sidecar written beside a measurement CSV. */
export { measurementCsvProvenance, provenanceSidecarName } from './exportProvenanceLines';
