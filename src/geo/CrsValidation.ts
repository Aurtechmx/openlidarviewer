/**
 * CrsValidation.ts
 *
 * Pure-data answer to one practical question: "Is this CRS safe to do
 * metric measurements in?" The volume tool, the lasso volume tool, the
 * area / distance / height measurements, and the PDF report card all
 * need the same decision and they all need to surface the same caveats
 * — so the rule lives in one place.
 *
 * The verdict layer:
 *
 *   `safe-metric`
 *       Projected CRS with a known linear unit and a non-degenerate
 *       metres-per-unit ratio. Measurements display real cubic metres.
 *
 *   `safe-explicit-local`
 *       Local-coordinate dataset (phone scans, raw scanner output,
 *       LOCAL_CS / ENGCRS frames), with no projection claim. A frame that
 *       declares its linear unit (in the file, or by the user's local
 *       choice in the Inspector) is converted by it; one that declares
 *       none withholds every metric figure, since metres would be an
 *       assumption.
 *
 *   `requires-projection`
 *       Geographic (lat/lon in degrees). Distance and volume in
 *       degrees is nonsense; the inspector must surface a "project
 *       before measuring" caveat AND the volume tool should refuse to
 *       claim a metric value without an explicit projection step.
 *
 *   `unknown-needs-confirmation`
 *       Confidence is `'none'`, the kind is `'unknown'`, or the kind is
 *       `'projected'` with no known linear unit. Block the
 *       cubic-metre headline; show the value as "—" with a "confirm CRS
 *       to measure" prompt.
 *
 *   `grid-only`
 *       Web Mercator (EPSG:3857 and its aliases), World Mercator (EPSG:3395),
 *       the ocean-wide Mercator grids, and any other Mercator grid that is
 *       more than 1% off true scale at the scan (`mercatorGridOf`). It has a
 *       metre unit but a grid metre is not a ground metre: the scale grows as
 *       1/cos φ, so a 100-unit segment at 60° N is about 50 m on the ground.
 *       Horizontal lengths, areas, slopes and volumes are refused; a pure
 *       height difference (the vertical axis) stays available.
 *
 *   `unsupported-frame`
 *       Geocentric (Earth-centred Cartesian) CRS. X/Y are not a ground plane
 *       and Z is not elevation, so every metric and elevation claim is refused.
 *
 *   `non-finite-unit`
 *       The CRS reports a `linearUnitToMetres` that is NaN, zero, or
 *       negative. Defensive — should be impossible from a well-formed
 *       VLR but easy to slip in from a hand-edited session file. We
 *       block the metric headline and surface a "linear unit invalid"
 *       reason.
 *
 * Pure, deterministic, allocation-light, importable in Node tests
 * with no DOM / proj4 stubbing.
 */

import { epsgToProj4 } from '../convert/epsg';
import { isLinearUnitKnown, resolvedFromCrsInfo, unitColumnsWords, type ResolvedCrs } from './CoordinateTypes';
import { isCaspianMercator, mercatorDefinitionOf, type MercatorScaleFacts } from './mercatorScale';
import type { CrsInfo } from '../io/crs';

/** The verdict tags the inspector branches on. */
export type CrsValidity =
  | 'safe-metric'
  | 'safe-explicit-local'
  | 'requires-projection'
  | 'unknown-needs-confirmation'
  | 'grid-only'
  | 'unsupported-frame'
  | 'non-finite-unit';

/** EPSG codes for Web Mercator (Pseudo-Mercator) and its historical aliases. */
const WEB_MERCATOR_EPSG: ReadonlySet<number> = new Set([3857, 900913, 3785, 102100, 102113]);

/**
 * Whether the CRS code, or a WKT or name, says Web Mercator:
 * Pseudo-Mercator, Popular Visualisation, Google Maps Global Mercator or, as
 * Esri writes it, Web_Mercator or the method Mercator_Auxiliary_Sphere.
 */
function namesWebMercator(crs: Pick<ResolvedCrs, 'epsg' | 'name' | 'wkt'>): boolean {
  if (crs.epsg !== undefined && WEB_MERCATOR_EPSG.has(crs.epsg)) return true;
  const text = `${crs.name} ${crs.wkt ?? ''}`.toLowerCase();
  return /pseudo[ -_]?mercator|(?:web|google[ _]maps[ _]global)[ _]mercator|mercator_auxiliary_sphere|popular[ _]visuali[sz]ation/.test(text);
}

/** The horizontal CRS of a WKT: the text before a vertical CRS or a datum shift, which list parameters of their own. */
const horizontalWkt = (wkt: string): string => wkt.split(/ABRIDGEDTRANSFORMATION|VERT_?CS\s*\[|VERT(?:ICAL)?CRS\s*\[/i)[0]!;

/** The semi-major axis in metres and the inverse flattening (0 for a sphere) of a WKT's ellipsoid, or null when it names none. */
function ellipsoidOf(wkt: string): { readonly a: number; readonly rf: number } | null {
  const m = /(?:SPHEROID|ELLIPSOID)\s*\[\s*"[^"]*"\s*,\s*([^\s,\]]+)\s*,\s*([^\s,\]]+)(?:\s*,\s*LENGTHUNIT\s*\[\s*"[^"]*"\s*,\s*([^\s,\]]+))?/i.exec(wkt);
  return m && { a: Number(m[1]) * Number(m[3] ?? 1), rf: Number(m[2]) };
}

/** Whether a WKT's ellipsoid is not the size of the Earth, as on the Moon or Mars. */
function isOtherBody(wkt: string): boolean {
  const e = ellipsoidOf(wkt);
  return e !== null && (e.a < 6.3e6 || e.a > 6.4e6);
}

/** Whether `crs` is Web Mercator on the Earth. */
export function isWebMercator(crs: Pick<ResolvedCrs, 'epsg' | 'name' | 'wkt'>): boolean {
  return namesWebMercator(crs) && !isOtherBody(crs.wkt ?? '');
}

/** A Mercator grid whose metres are not ground metres, by the name its refusal gives. A grid of another body is 'Mercator'. */
export type MercatorGrid = 'Mercator' | 'Web Mercator' | 'World Mercator' | 'PDC Mercator' | 'Mercator 41' | 'Caspian Sea Mercator';

/**
 * The Mercator grids, other than Web Mercator, that cover an ocean or the
 * world. Over its EPSG area of use the grid scale runs from 1.00 to 9.54 on
 * World Mercator (3395; Esri 54004, and 53004 on a sphere), 1.00 to 2.52 on
 * PDC Mercator (3832, formerly 3349) and 0.83 to 1.51 on Mercator 41 (3994,
 * formerly 3752). The Mercator grids made for one area stay within 1% of true
 * scale (NEIEZ 3000 to 3002 and 5329 to 5331, Brazil 5641) and are not
 * listed. The Caspian Sea grid (3388) is up to 9% off at the edges of its area,
 * so it is checked at the scan. Figures are from PROJ 9.8.1.
 */
const WIDE_MERCATOR_GRIDS: ReadonlyArray<{ readonly grid: MercatorGrid; readonly codes: readonly number[]; readonly name: RegExp }> = [
  { grid: 'World Mercator', codes: [3395, 54004, 53004], name: /(?:^|[^a-z])(?:world|sphere)[ _]mercator(?![a-z])/im },
  { grid: 'PDC Mercator', codes: [3832, 3349], name: /(?:^|[^a-z])pdc[ _]mercator(?![a-z])/im },
  { grid: 'Mercator 41', codes: [3994, 3752], name: /wgs[ _](?:19)?84[ _/]+mercator[ _]41(?!\d)/i },
];

/**
 * Whether a WKT is a whole-world Mercator by its parameters, whatever its
 * name: a normal-aspect Mercator with scale 1 on the equator, longitude 0 and
 * no false origin. A grid made for one area has an origin or a scale of its own.
 */
function hasWorldMercatorParameters(wkt: string): boolean {
  const own = horizontalWkt(wkt);
  if (!/(?:PROJECTION|METHOD)\s*\[\s*"Mercator(?:_[12]SP|_Variant_[AB]| \((?:variant [AB]|Spherical)\))?"/i.test(own)) return false;
  return [...own.matchAll(/PARAMETER\s*\[\s*"([^"]*)"\s*,\s*([^\s,\]]+)/gi)]
    .every(([, name, value]) => Number(value) === (/scale/i.test(name!) ? 1 : 0));
}

/** Whether a Mercator WKT is computed on the sphere of radius 6378137 m, as Web Mercator is: by its ellipsoid, or by the PROJ text GDAL adds. */
function onWebMercatorSphere(wkt: string): boolean {
  const e = ellipsoidOf(wkt);
  return (e?.a === 6378137 && e.rf === 0) || /\+a=6378137(?:\.0*)?\s+\+b=6378137(?:\.0*)?(?![\d.])/.test(wkt);
}

/**
 * The Mercator grid of `crs` when its metres are not ground metres, or null.
 * Names are read from the CRS name and the projected CRS in the WKT. A
 * transverse or oblique Mercator grid, and a Mercator grid made for one area,
 * give null. Any other Mercator, and the Caspian Sea grid, gives null when its
 * scale at the scan is within the limit terrain on Web Mercator uses
 * (`withMercatorScale`). With no position or no readable parameters the scale
 * is not known, and the grid is returned.
 */
export function mercatorGridOf(crs: MercatorFacts): MercatorGrid | null {
  const { epsg, wkt = '' } = crs;
  if (isOtherBody(wkt)) return namesWebMercator(crs) || hasWorldMercatorParameters(wkt) ? 'Mercator' : ownMercatorGrid(crs, crs.name);
  if (namesWebMercator(crs)) return 'Web Mercator';
  const names = `${crs.name}\n${projectedName(wkt)}`;
  const known = WIDE_MERCATOR_GRIDS.find((g) => (epsg !== undefined && g.codes.includes(epsg)) || g.name.test(names));
  if (known) return known.grid;
  if (hasWorldMercatorParameters(wkt)) return onWebMercatorSphere(wkt) ? 'Web Mercator' : 'World Mercator';
  return ownMercatorGrid(crs, names);
}

/** What {@link mercatorGridOf} reads. The unit and the scale verdict are absent where a caller holds only the names. */
type MercatorFacts = Pick<ResolvedCrs, 'epsg' | 'name' | 'wkt'> & Partial<Pick<MercatorScaleFacts, 'mercatorScale' | 'linearUnitToMetres'>>;

/** The grid of a Mercator with parameters of its own when its scale at the scan is not known to be within the limit. */
function ownMercatorGrid(crs: MercatorFacts, names: string): MercatorGrid | null {
  if (crs.mercatorScale === 'within-limit' || isLocalMercator(crs.epsg, names)) return null;
  if (mercatorDefinitionOf({ linearUnitToMetres: 1, ...crs }) === undefined) return null;
  return isCaspianMercator({ epsg: crs.epsg, name: names }) ? 'Caspian Sea Mercator' : 'Mercator';
}

/** The name of the projected CRS in a WKT, or an empty string. */
const projectedName = (wkt: string): string => /PROJ(?:CS|CRS|ECTEDCRS)\s*\[\s*"([^"]*)"/i.exec(wkt)?.[1] ?? '';

/**
 * EPSG codes of the other grids whose distances can be far from ground
 * distances: the Caspian Sea, PDC and Mercator 41 grids, the EASE-Grid global
 * grids, the equidistant cylindrical grids and Equal Earth, with their
 * deprecated codes.
 */
const WORLD_MAP_EPSG: ReadonlySet<number> = new Set([
  3349, 3388, 3410, 3752, 3786, 3832, 3975, 3994, 4087, 4088, 6933, 8857, 8858, 8859, 32662, 32663,
]);

/** Mercator grids made for one area, within 1% of true scale: NEIEZ and Brazil Mercator. */
const LOCAL_MERCATOR_EPSG: ReadonlySet<number> = new Set([3000, 3001, 3002, 5329, 5330, 5331, 5641]);

/** Whether a code or a name is one of those grids. */
const isLocalMercator = (epsg: number | undefined, names: string): boolean =>
  (epsg !== undefined && LOCAL_MERCATOR_EPSG.has(epsg)) || /(?:^|[^a-z])neiez(?![a-z])|brazil[ _]mercator/im.test(names);

/**
 * Whether `crs` is a map projection whose grid distance can be far from the
 * distance on the ground: any Mercator that is not transverse, oblique, one
 * of the area grids or within 1% of true scale at the scan, a cylindrical projection,
 * Mollweide, Robinson or Equal Earth. At latitude 60 a World Mercator metre is
 * half a metre on the ground.
 */
export function isWorldMapGrid(crs: MercatorFacts): boolean {
  const { epsg, wkt = '' } = crs;
  if (mercatorGridOf(crs) !== null) return true;
  if (crs.mercatorScale === 'within-limit') return false;
  if (epsg !== undefined && WORLD_MAP_EPSG.has(epsg)) return true;
  const names = `${crs.name}\n${projectedName(wkt)}`;
  if (isLocalMercator(epsg, names)) return false;
  // Robinson is also a county, so only the projection's own name counts.
  if (/(?:world|sphere)[ _]robinson/i.test(names) || /(?:PROJECTION|METHOD)\s*\[\s*"Robinson"/i.test(wkt)) return true;
  const text = `${crs.name} ${wkt}`.replace(/(?:transverse|oblique)[ _](?:mercator|cylindrical)/gi, '');
  return /mercator|cylindrical|plate[ _]carr|mollweide|behrmann|equal[ _]earth/i.test(text);
}

/** The refusal reason for a Mercator grid. */
export const mercatorGridReason = <G extends MercatorGrid>(grid: G) =>
  `${grid} grid units are not ground metres (the scale grows with latitude), so horizontal lengths, areas, slopes and volumes are refused.` as const;

/** The refusal reason for a Web Mercator grid. */
export const WEB_MERCATOR_REASON = mercatorGridReason('Web Mercator');

/** The refusal reason for a geocentric frame. */
export const GEOCENTRIC_REASON =
  'Geocentric CRS (Earth-centred X/Y/Z): X/Y are not a ground plane and Z is not elevation, so metric and elevation workflows refuse it.';

/** What to do about a geocentric frame. The app's own Reproject refuses one, so this names tools that read it. */
export const GEOCENTRIC_ADVICE =
  'Reproject with PROJ, GDAL or PDAL to a projected CRS with a vertical datum, then open the result.';

/** Whether a verdict refuses horizontal ground metrics while the frame itself is identified. */
export function refusesHorizontalGround(validity: CrsValidity): boolean {
  return validity === 'grid-only' || validity === 'unsupported-frame';
}

/** Severity of the verdict — drives the badge colour in the inspector. */
export type CrsValiditySeverity = 'ok' | 'caution' | 'warn' | 'block';

/** Structured outcome of `validateCrsForMeasurement`. */
export interface CrsValidationResult {
  /** The verdict tag. */
  readonly validity: CrsValidity;
  /** UI severity — `'ok'` is silent; everything else shows a badge. */
  readonly severity: CrsValiditySeverity;
  /** Whether the cubic-metre / square-metre headline is safe to display. */
  readonly canDisplayMetric: boolean;
  /**
   * Whether the volume tool should attach the result to the session.
   * `false` for `requires-projection` and `unknown-needs-confirmation`
   * so the user has to take a confirmation action (override the CRS,
   * project the dataset) before a misleading value is persisted.
   */
  readonly canSaveMeasurement: boolean;
  /** Human-readable reason, shown verbatim in the empty-state caveat. */
  readonly reason: string;
  /** Short next-step suggestion (e.g. "Choose a projected CRS"). */
  readonly suggestion: string;
}

/** A local frame's declared linear unit, in words. */
function localUnitWords(crs: ResolvedCrs): string {
  switch (crs.linearUnit) {
    case 'metre': return 'metres';
    case 'foot': return 'international feet';
    case 'us-survey-foot': return 'US survey feet';
    case 'unknown': return `a unit of ${Number(crs.linearUnitToMetres.toPrecision(6))} m`;
  }
}

/**
 * Classify a `ResolvedCrs` for measurement safety.
 *
 * The function intentionally does NOT consult `userConfirmed`. A user
 * who explicitly chose "treat as local" gets the `safe-explicit-local`
 * branch via `kind === 'local'`; a user who chose a projected CRS
 * gets `safe-metric` via `kind === 'projected'` when its linear unit is
 * known (`isLinearUnitKnown`). The override flag
 * matters for round-tripping in sessions, not for measurement gating.
 */
export function validateCrsForMeasurement(
  crs: ResolvedCrs | null | undefined,
): CrsValidationResult {
  // Defensive: a missing CRS is treated as unknown. Practically this
  // happens when the controller is wired before the loader has resolved
  // a CRS — a transient state, but the inspector reads better when the
  // verdict is structured rather than a thrown null.
  if (!crs) {
    return {
      validity: 'unknown-needs-confirmation',
      severity: 'warn',
      canDisplayMetric: false,
      canSaveMeasurement: false,
      reason: 'No CRS resolved for this scan yet.',
      suggestion: 'Wait for the loader to resolve a CRS, or pick one in the Inspector.',
    };
  }

  // ── Defensive: linear unit must be a positive real number. ──────────
  const ratio = crs.linearUnitToMetres;
  if (!Number.isFinite(ratio) || ratio <= 0) {
    return {
      validity: 'non-finite-unit',
      severity: 'block',
      canDisplayMetric: false,
      canSaveMeasurement: false,
      reason: `Linear unit ratio is invalid (${ratio}).`,
      suggestion: 'Pick a CRS in the Inspector: the loaded metadata is corrupt.',
    };
  }

  switch (crs.kind) {
    case 'projected': {
      const mercator = mercatorGridOf(crs);
      if (mercator !== null) {
        return {
          validity: 'grid-only',
          severity: 'block',
          canDisplayMetric: false,
          canSaveMeasurement: false,
          reason: mercatorGridReason(mercator),
          suggestion: crs.epsg !== undefined && epsgToProj4(crs.epsg) !== null
            ? 'Reproject to a conformal local CRS (UTM, state plane) before measuring.'
            : 'Reproject with PROJ, GDAL or PDAL to a conformal local CRS (UTM, state plane), then open the result.',
        };
      }
      // A projected kind is not a unit. With no known linear unit (the
      // placeholder factor 1) the metres would be source units relabelled, so
      // this verdict agrees with the context's unit gate and withholds them.
      if (!isLinearUnitKnown(crs)) {
        return {
          validity: 'unknown-needs-confirmation',
          severity: 'warn',
          canDisplayMetric: false,
          canSaveMeasurement: false,
          reason: 'Projected CRS with no known linear unit; metric measurements are withheld.',
          suggestion: 'Pick a CRS whose unit is known in the Inspector before measuring.',
        };
      }
      return {
        validity: 'safe-metric',
        severity: 'ok',
        canDisplayMetric: true,
        canSaveMeasurement: true,
        reason: `Projected CRS with linear unit ${crs.linearUnitByFactor ? `of ${crs.linearUnitToMetres} m` : crs.linearUnit}.`,
        suggestion: '',
      };
    }

    case 'local':
      // A local or engineering frame with no declared unit gives no metres:
      // reading its numbers as metres would be an assumption, so no metric
      // figure is shown or saved. A declared unit converts as usual.
      // Its severity matches a projected frame with no unit: every metric
      // figure is withheld.
      if (!isLinearUnitKnown(crs)) {
        return {
          validity: 'safe-explicit-local',
          severity: 'warn',
          canDisplayMetric: false,
          canSaveMeasurement: false,
          reason: 'Local coordinates with no declared unit; metric measurements are withheld.',
          suggestion:
            'If you know the unit, choose Local coordinates in metres or feet in the Inspector; otherwise pick the correct CRS. Accuracy also depends on the source data.',
        };
      }
      return {
        validity: 'safe-explicit-local',
        severity: 'caution',
        canDisplayMetric: true,
        canSaveMeasurement: true,
        reason: crs.source === 'format-specification' && crs.formatSpecification
          ? `Local coordinates in metres, as the ${crs.formatSpecification} specification defines them.`
          : crs.source === 'column-names' && crs.unitColumns
            ? `Local coordinates in ${localUnitWords(crs)}, as the column names ${unitColumnsWords(crs.unitColumns)} state.`
            : `Local coordinates in ${localUnitWords(crs)}; measurements are converted from the declared unit.`,
        suggestion: 'Accuracy also depends on the source data.',
      };

    case 'geographic':
      return {
        validity: 'requires-projection',
        severity: 'warn',
        canDisplayMetric: false,
        canSaveMeasurement: false,
        reason:
          'Geographic CRS (lat/lon in degrees). Distance and volume in degrees are meaningless.',
        suggestion:
          'Pick a projected CRS (UTM, state plane, etc.) before measuring.',
      };

    case 'geocentric':
      return {
        validity: 'unsupported-frame',
        severity: 'block',
        canDisplayMetric: false,
        canSaveMeasurement: false,
        reason: GEOCENTRIC_REASON,
        suggestion: GEOCENTRIC_ADVICE,
      };

    case 'unknown':
      return {
        validity: 'unknown-needs-confirmation',
        severity: 'warn',
        canDisplayMetric: false,
        canSaveMeasurement: false,
        reason: 'No CRS metadata was detected for this scan.',
        // A phone scan (glTF, PLY) is the usual case, and its remedy is the
        // local-unit choice, so both remedies are named.
        suggestion:
          "Pick the scan's CRS in the Inspector, or, if its coordinates are local in a known unit, choose Local coordinates in metres or feet.",
      };
  }
}

/**
 * Compact one-line CRS caveat for the volume / measurement headline,
 * tuned for the toast and panel-footer surfaces. Returns an empty
 * string when the verdict is `safe-metric` so callers can do
 * `if (caveat) hud.push(caveat)` without a special case.
 */
export function crsCaveatLine(result: CrsValidationResult): string {
  if (result.validity === 'safe-metric') return '';
  return result.reason;
}

/**
 * `true` when the inspector should NOT show a confident metric value
 * to the user. Sugar over `!canDisplayMetric` so call sites read
 * declaratively.
 */
export function shouldBlockMetricHeadline(result: CrsValidationResult): boolean {
  return !result.canDisplayMetric;
}

/**
 * The Mercator grid of a CRS as the verdict above decides it, or null when its
 * units are ground metres, are unknown or are degrees. It reads the CRS name, so
 * it takes a CRS; a spatial context goes to `mercatorGridOfContext`.
 */
export function mercatorGridOfCrs(crs: CrsInfo | ResolvedCrs | null | undefined): MercatorGrid | null {
  if (!crs || typeof crs.name !== 'string') return null;
  const resolved = 'kind' in crs ? crs : resolvedFromCrsInfo(crs, 'las-vlr');
  return resolved && validateCrsForMeasurement(resolved).validity === 'grid-only' ? mercatorGridOf(resolved) : null;
}
