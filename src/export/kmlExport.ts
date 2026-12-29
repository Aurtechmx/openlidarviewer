/**
 * kmlExport.ts
 *
 * A pure serializer that lets placed annotations, measurements, and saved
 * viewpoints LEAVE the tool as a KML 2.2 document for KML viewers and GIS software, in
 * georeferenced lon/lat/alt. It mirrors the GeoJSON/CSV path in
 * `measurementExport.ts`: the same "not survey-grade" honesty caveat, a carried
 * CRS name + unit label, and a caller-injected coordinate transform.
 *
 * Pure: no DOM, no proj4, no three.js. `toLonLat` maps a LOCAL render-space
 * point into geographic [lon, lat, altMetres]; injecting it keeps the module
 * free of the CRS service and fully unit-testable. The UI gates this export on
 * a known georeference, so `toLonLat` is always supplied.
 *
 * Honesty intent: the caveat (unit label, CRS name, "not survey-grade") travels
 * INSIDE every feature's <description> as well as the <Document> description —
 * so when the .kml is shared, opened, or split, the provenance and the
 * not-survey-grade warning cannot be lost from any individual feature.
 *
 * Coordinate order is KML's: lon,lat,alt — NOT lat,lon. All text and attribute
 * content is XML-escaped (& < > " ').
 */

import { sourceRecordText } from '../model/sourceRecord';
import type { AxisSteps } from '../render/measure/geometry';
import type { ExportDigests } from '../science/exportDigestRecord';
import { lightProvenance, lightProvenanceLine, type LightProvenanceInput } from './lightProvenance';
import type { Annotation } from '../render/annotate/types';
import type { Measurement, Vec3 } from '../render/measure/types';
import { isComplete, reducedSampleCaveat } from '../render/measure/types';
import {
  geographicFilter,
  refusalNote,
  measurementMetrics,
  supportVerdict,
  plainDecimal,
  areaWithheldNote,
  footprintWithheldNote,
  volumeFiguresWithheldNote,
  volumePreviewNote,
  withCheckedVolumes,
  angleWithheldNote,
  sourceUnitKey,
  unresolvedNote,
  collapsedGeometryReason,
  isPlanVertical,
  signedLonLatRingArea,
  crossesAntimeridian,
  antimeridianLineParts,
  antimeridianRingParts,
  ANTIMERIDIAN_RING_SPLIT_NOTE,
  ANTIMERIDIAN_RING_CUT_NOTE,
  ANTIMERIDIAN_SPLIT_NOTE,
  poleRingNote,
  poleVertexNote,
  poleEdgeNote,
  poleEdgeRing,
  type PoleEdgeRing,
  ringFrame,
  type RingFrame,
  type RingParts,
  RING_NOT_SIMPLE_WITHHELD,
  ringCrossingWithheld,
  simpleRingDecimals,
} from './measurementExport';
import { verticalReferenceKey } from '../model/layerCompatibility';
import type { LocalToLonLatSourceZ } from './lonLatMapper';
import { metresPerDegreeLatitude, metresPerDegreeLongitude } from '../terrain/ground/horizontalScale';
import { atPole } from '../geo/antimeridian';
import {
  ScanFootprintError,
  type FootprintRing,
  type FootprintExtentBasis,
  type FootprintShape,
} from './scanFootprint';

/**
 * A saved camera viewpoint to serialise as a KML <LookAt> placemark.
 * `position` and `target` are LOCAL render-space [x, y, z] (the same space as
 * annotations and measurement points); `toLonLat` maps them to geographic.
 */
export interface KmlViewpoint {
  /** User-facing label for the placemark. */
  name: string;
  /** Camera eye position, LOCAL render-space [x, y, z]. */
  position: [number, number, number];
  /** Optional look-at target, LOCAL render-space [x, y, z]. */
  target?: [number, number, number];
}

/** Everything the KML document is built from, plus the injected transform. */
/** The scan's outline for the site file: a closed lon/lat ring and what it was measured from. */
export interface KmlSiteOutline {
  readonly ring: FootprintRing;
  readonly basis: string;
}

export interface KmlExportInput {
  /** The step each measurement's positions are held at on its own layer(s); a figure below it is withheld. */
  readonly positionSteps?: (m: Measurement) => AxisSteps | null;
  /** Annotations → <Point> placemarks. */
  readonly annotations: readonly Annotation[];
  /** Measurements → <LineString> / <Polygon> placemarks. */
  readonly measurements: readonly Measurement[];
  /** Saved viewpoints → <LookAt> placemarks. */
  readonly viewpoints: readonly KmlViewpoint[];
  /** The scan's outline → one <Polygon> placemark; absent when it cannot be placed. */
  readonly siteOutline?: KmlSiteOutline | null;
  /** CRS label, surfaced in the document + every feature description. */
  readonly crsName: string | null;
  /** Unit label for the reported metric values: "m", or source units when the scale is unverified. */
  readonly unitLabel: string;
  /**
   * False when the frame states no usable linear unit: figures are then written
   * in source units, under `_source` names. Defaults true.
   */
  readonly unitsVerified?: boolean;
  /** World up vector for the height / grade / slope derivations (parity with the GeoJSON/CSV path). */
  readonly up: Vec3;
  /** Render-units → metres, so measured values report true metres (1 for metric scans; e.g. 0.3048 for US-foot). */
  readonly unitToMetres: number;
  /** Vertical render-units → metres (up-axis). Defaults to `unitToMetres`; scales
   *  heights/drops/volumes for a compound CRS to match the panel headline. */
  readonly verticalUnitToMetres?: number;
  /**
   * Map a LOCAL render-space point to [lon, lat, sourceZ]. Only the first two
   * are converted; the third is the SOURCE height, in the source's own unit
   * and on the source's own vertical reference — see {@link LocalToLonLatSourceZ}.
   */
  readonly toLonLat: LocalToLonLatSourceZ;
  /** The "not survey-grade" caveat, embedded in every description. */
  readonly notSurveyGradeNote: string;
  /** Provenance for the document description (build, source, CRS, interpretation, data basis). */
  readonly provenance?: LightProvenanceInput;
  /**
   * Declared vertical datum of the source heights, or null when undeclared.
   * Decides the geometry's `<altitudeMode>`: KML's `absolute` means metres
   * above mean sea level, so it may only be claimed for a metric orthometric
   * datum. Anything else clamps to ground and says why.
   */
  readonly verticalDatum?: string | null;
  /**
   * True when the scan's frame is geographic (degrees). A measurement the live
   * Measure tool refuses there lists only its pure-vertical figures and says
   * the rest are not available. Defaults false.
   */
  readonly geographic?: boolean;
  /**
   * True when the frame has no valid local vertical (geocentric, depth-down):
   * heights, grades, profiles and volumes are withheld too. Defaults false.
   */
  readonly verticalRefused?: boolean;
  /**
   * True when the source declares a vertical unit that cannot be read: every
   * figure that reads Z is withheld, plan figures are kept. Defaults false.
   */
  readonly verticalScaleInvalid?: boolean;
  /**
   * Why measurements were left out of this file (taken on another scan, or on
   * one whose owner cannot be resolved). Stated in the document; absent when
   * every measurement belongs to the scan this file describes.
   */
  readonly withheldMeasurements?: string | null;
  /** Why annotations were left out, on the same ownership terms as measurements. */
  readonly withheldAnnotations?: string | null;
  /** How many saved views were left out, and why. */
  readonly withheldViews?: string | null;
  /** Why the scan outline was left out. */
  readonly withheldOutline?: string | null;
}

/**
 * The vertical references for which KML `absolute` is a TRUE statement.
 *
 * `absolute` in KML 2.2 means metres above MEAN SEA LEVEL specifically. A
 * datum string with a unit factor of 1 is not enough: a WGS 84 ellipsoidal
 * height is off from a sea-level height by the geoid separation, tens of
 * metres in places, and a depth axis is sign-flipped as well.
 *
 * So this is an allow-list, not a deny-list: an unrecognised reference does
 * not qualify. Keys are {@link verticalReferenceKey} identities, so a datum
 * that arrives as a catalog name ("NAVD88") and one that arrives as a code
 * ("EPSG:5703") are the same entry.
 */
const ORTHOMETRIC_METRIC_VERTICAL: ReadonlySet<string> = new Set([
  'epsg:5703', // NAVD88 height (metres)
  'epsg:5714', // MSL height (metres) — the definition itself
  'epsg:3855', // EGM2008 geoid height (metres)
  'epsg:5773', // EGM96 geoid height (metres)
]);

/**
 * KML altitude mode for a set of heights, and the reason for it.
 *
 * With no `<altitudeMode>` a reader applies the default, `clampToGround`, and
 * the altitude in `<coordinates>` is silently discarded — the geometry drapes
 * onto whatever terrain the viewer has. That is not wrong, but it is invisible:
 * nothing tells the reader the heights were dropped. Declaring the mode makes
 * the treatment explicit either way, and `absolute` is claimed only for a
 * vertical reference that actually means metres above sea level.
 */
export function kmlAltitudeMode(
  verticalDatum: string | null | undefined,
  verticalUnitToMetres: number | undefined,
): { mode: 'absolute' | 'clampToGround'; reason: string } {
  // Fail closed: the vertical unit must be stated, finite, and one. An absent
  // unit is not evidence of metres, and the value arriving here comes through
  // a path that can fall back to the HORIZONTAL factor, so a foot-based scan
  // could otherwise present as metric.
  const metric =
    verticalUnitToMetres !== undefined
    && Number.isFinite(verticalUnitToMetres)
    && Math.abs(verticalUnitToMetres - 1) < 1e-9;
  const declared = verticalDatum?.trim();
  if (!declared) {
    return {
      mode: 'clampToGround',
      reason:
        'Heights are clamped to ground: the source declares no vertical datum, so no absolute '
        + 'elevation can be claimed. Altitudes in this file are not authoritative.',
    };
  }
  if (!metric) {
    return {
      mode: 'clampToGround',
      reason:
        'Heights are clamped to ground: the source vertical unit is not stated as metres, and KML '
        + 'absolute altitude is defined in metres. Altitudes in this file are not authoritative.',
    };
  }
  if (!ORTHOMETRIC_METRIC_VERTICAL.has(verticalReferenceKey({ id: 'kml', verticalDatum: declared }) ?? '')) {
    return {
      mode: 'clampToGround',
      reason:
        `Heights are clamped to ground: ${declared} is not a recognised metric height above mean `
        + 'sea level, so KML absolute altitude cannot be claimed for it. Altitudes in this file '
        + 'are not authoritative.',
    };
  }
  // OGC KML 2.2/2.3 define `absolute` as height above sea level, which readers
  // realise as the EGM96 geoid. Only an EGM96 height means exactly that. Any
  // other orthometric datum (NAVD88, EGM2008, local MSL) is a different surface
  // and no geoid conversion is applied here, so its heights are clamped to
  // ground rather than written as if they were EGM96. The source elevation, unit
  // and datum stay in each feature's description.
  if (verticalReferenceKey({ id: 'kml', verticalDatum: declared }) !== 'epsg:5773') {
    return {
      mode: 'clampToGround',
      reason:
        `Heights are clamped to ground: ${declared} is a metric height above mean sea level, but KML `
        + 'absolute altitude is referenced to the EGM96 geoid and no conversion to it is applied. '
        + 'The source elevation, unit and datum are stated in each description; altitudes in this '
        + 'file are not authoritative.',
    };
  }
  return {
    mode: 'absolute',
    reason: `Altitudes are absolute metres above mean sea level on ${declared}.`,
  };
}

/**
 * Remove characters XML 1.0 cannot carry in any form, escaped or not: the C0
 * controls other than tab, newline and carriage return, and U+FFFE / U+FFFF.
 * A name pasted from a PDF or a terminal can hold them, and a strict XML parser
 * rejects the whole document at the first one.
 */
function stripXmlIllegal(s: string): string {
  return s.replaceAll(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

/** Escape text for XML content / attribute values (& < > " '). */
function esc(s: string): string {
  return stripXmlIllegal(s)
    .replaceAll(/&/g, '&amp;')
    .replaceAll(/</g, '&lt;')
    .replaceAll(/>/g, '&gt;')
    .replaceAll(/"/g, '&quot;')
    .replaceAll(/'/g, '&apos;');
}

/**
 * Raised when a coordinate cannot be expressed as a real longitude/latitude.
 * Exported so the caller can decline the whole export: KML coordinates are
 * geographic BY SPECIFICATION, so one unplaceable feature makes the file wrong
 * rather than incomplete.
 */
export class KmlCoordinateError extends Error {}

/** Format a finite number to at most 6 decimals (trailing zeros trimmed). */
function fmt(n: number): string {
  return String(Math.round(n * 1e6) / 1e6);
}

/**
 * Format a longitude or latitude to at most 8 decimals (about 1 mm), the
 * GeoJSON writer's precision, trailing zeros trimmed. Written in plain decimal
 * notation: a value below 1e-6 never appears in exponent form. A polygon ring
 * that needs a finer step to stay simple passes more `decimals` (the GeoJSON
 * writer's rule, see simpleRingDecimals).
 */
function fmtDeg(n: number, decimals = 8): string {
  const f = 10 ** decimals;
  const r = Math.round(n * f) / f;
  const text = r.toFixed(decimals).replace(/\.?0+$/, '');
  return text === '-0' ? '0' : text;
}

/**
 * A single "lon,lat,alt" tuple in KML order, refusing anything that is not a
 * real geographic position.
 *
 * A non-finite value used to format as `'0'`, which placed the feature at 0°N
 * 0°E — a point in the Gulf of Guinea — and read as a successful export of a
 * real place. The domain check catches the other shape of the same mistake: a
 * projected easting that reached here as a longitude is perfectly finite and
 * still impossible.
 */
function coord(lonLatAlt: readonly [number, number, number], withAltitude: boolean, decimals = 8): string {
  const [lon, lat, alt] = lonLatAlt;
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(alt)) {
    throw new KmlCoordinateError(
      `A coordinate is not a finite number (${lon}, ${lat}, ${alt}), so it cannot be placed on the map.`,
    );
  }
  if (lon < -180 || lon > 180) {
    throw new KmlCoordinateError(
      `Longitude ${lon} is outside -180..180: these look like projected coordinates, not degrees.`,
    );
  }
  if (lat < -90 || lat > 90) {
    throw new KmlCoordinateError(
      `Latitude ${lat} is outside -90..90: these look like projected coordinates, not degrees.`,
    );
  }
  // A 2D tuple when the vertical reference is unproven: `clampToGround` tells
  // a compliant reader to ignore the ordinate, but writing it anyway leaves a
  // number in the file that another tool will happily read back as a height.
  // Omitting it is the only form that cannot be mistaken for a claim.
  const x = fmtDeg(lon, decimals);
  const y = fmtDeg(lat, decimals);
  return withAltitude ? `${x},${y},${fmt(alt)}` : `${x},${y}`;
}

/** Map LOCAL points to a space-separated KML <coordinates> string. */
function coordsOf(
  points: readonly Vec3[],
  toLonLat: KmlExportInput['toLonLat'],
  withAltitude: boolean,
  decimals = 8,
): string {
  return points.map((p) => coord(toLonLat(p), withAltitude, decimals)).join(' ');
}

/** The shared provenance + caveat block appended to every description. */
function altMode(input: KmlExportInput) {
  return kmlAltitudeMode(input.verticalDatum, input.verticalUnitToMetres);
}

/**
 * The source height as a stated value — magnitude, unit, vertical reference.
 *
 * The geometry drops the ordinate whenever the vertical reference is unproven,
 * and dropping it silently would destroy the one number the reader might still
 * be able to use with their own knowledge of the site. So it is disclosed here
 * instead, labelled with everything needed to interpret it and with nothing
 * asserted about sea level.
 */
function sourceElevationLine(input: KmlExportInput, sourceZ: number): string {
  return `Source elevation: ${fmt(sourceZ)} ${sourceHeightReference(input)}.`;
}

/** The source heights of a purely vertical line, stated as {@link sourceElevationLine} states one. */
function sourceElevationsLine(input: KmlExportInput, sourceZ: readonly number[]): string {
  return `Source elevations: ${sourceZ.map(fmt).join(', ')} ${sourceHeightReference(input)}.`;
}

/** The unit and vertical datum a source height is stated in. */
function sourceHeightReference(input: KmlExportInput): string {
  const f = input.verticalUnitToMetres;
  // Unknown is its own answer. Folding it in with "metres" meant the one case
  // where the scale is NOT known printed the height as metres — beside
  // geometry that had correctly refused to carry an altitude at all. The
  // reader takes the number and its unit together, so an honest ordinate and
  // a guessed unit is not half right.
  let unit: string;
  if (f === undefined) {
    unit = 'source vertical units (scale unknown)';
  } else if (Math.abs(f - 1) < 1e-9) {
    unit = 'metres';
  } else {
    unit = `source vertical units (1 unit = ${fmt(f)} m)`;
  }
  const datum = input.verticalDatum?.trim() || 'undeclared';
  return `${unit}, vertical datum: ${datum}`;
}

function caveatBlock(input: KmlExportInput): string {
  // The altitude treatment belongs in the human-readable block too — a mode
  // tag is invisible in KML viewers, and a dropped height should not be
  // something the reader has to open the XML to discover.
  const crs = input.crsName ?? 'unknown CRS';
  return `CRS: ${crs}. Units: ${input.unitLabel}. ${altMode(input).reason} ${input.notSurveyGradeNote}`;
}

/**
 * Build a <description> from plain text lines. Readers render the decoded
 * description as HTML, so each line is HTML-escaped first (a note is user
 * text and must not become markup), lines are joined with `<br>`, and the
 * result is XML-escaped for the KML document.
 */
function description(lines: readonly string[]): string {
  const body = lines
    .filter((l) => l.length > 0)
    .flatMap((l) => l.split(/\r?\n/))
    // `&#39;` for the HTML layer: `&apos;` is not HTML 4, and some KML
    // readers render the description as HTML 4, showing it as written.
    .map((l) => esc(l).replaceAll('&apos;', '&#39;'))
    .join('<br>');
  return `<description>${esc(body)}</description>`;
}

/** One annotation → a <Point> placemark. */
function annotationPlacemark(a: Annotation, input: KmlExportInput): string {
  const lonLatAlt = input.toLonLat([
    a.localPosition.x,
    a.localPosition.y,
    a.localPosition.z,
  ]);
  const lines = [
    a.note ?? '',
    a.sourceRecord ? sourceRecordText(a.sourceRecord) : '',
    `Category: ${a.type}`,
    sourceElevationLine(input, lonLatAlt[2]),
    caveatBlock(input),
  ];
  return [
    '<Placemark>',
    `<name>${esc(a.title)}</name>`,
    description(lines),
    '<Point>',
    `<altitudeMode>${altMode(input).mode}</altitudeMode>`,
    `<coordinates>${coord(lonLatAlt, altMode(input).mode === 'absolute')}</coordinates>`,
    '</Point>',
    '</Placemark>',
  ].join('');
}

/**
 * A human-readable line of the measurement's derived metrics, in METRES.
 * Uses the caller's world up + unit scale (parity with the GeoJSON/CSV path),
 * so a foot-based scan reports true metres rather than raw render units.
 * With the scale unverified, the figures are source-coordinate values under
 * source-unit names, as the GeoJSON and CSV write them.
 */
function metricsLine(m: Measurement, input: KmlExportInput): string {
  const steps = input.positionSteps?.(m) ?? null;
  const verified = input.unitsVerified ?? true;
  const all = verified
    ? measurementMetrics(m, input.up, input.unitToMetres, input.verticalUnitToMetres, 3, steps)
    : measurementMetrics(m, input.up, 1, 1, 3, steps);
  const metrics = geographicFilter(all, m, input.geographic, input.verticalRefused, input.verticalScaleInvalid);
  const parts = Object.entries(metrics).filter(([, v]) => v !== null).map(([k, v]) => `${verified ? k : sourceUnitKey(k)}=${typeof v === 'number' ? plainDecimal(v) : v}`);
  const note0 = refusalNote(m, input.geographic, input.verticalRefused, input.verticalScaleInvalid);
  if (note0 && Object.keys(all).length > 0) {
    if (parts.length === 0) return `Figures ${note0}.`;
    return `Measured (${input.unitLabel}): ${parts.join(', ')}. Other figures ${note0}.`;
  }
  let note = areaWithheldNote(m, input.up, input.unitToMetres, input.verticalUnitToMetres)
    ?? footprintWithheldNote(m, input.up, input.unitToMetres, input.verticalUnitToMetres)
    ?? angleWithheldNote(m, input.up, input.unitToMetres, input.verticalUnitToMetres)
    ?? unresolvedNote(m, input.up, input.unitToMetres, input.verticalUnitToMetres, steps, verified);
  const vNote = volumeFiguresWithheldNote(m) ?? volumePreviewNote(m);
  if (vNote) note = note ? `${note}. ${vNote}` : vNote;
  if (parts.length === 0) return note ?? '';
  const line = `Measured (${input.unitLabel}): ${parts.join(', ')}`;
  return note ? `${line}. ${note}` : line;
}

/** The degree step KML coordinates are written at (see {@link fmtDeg}). */
const KML_DEGREE_STEP = 1e-8;

/** The written lon/lat plan of local points, as {@link fmtDeg} writes them. */
function writtenPlan(points: readonly Vec3[], input: KmlExportInput, decimals = 8): number[][] {
  return points.map((p) => {
    const [lon, lat] = input.toLonLat(p);
    return [Number(fmtDeg(lon, decimals)), Number(fmtDeg(lat, decimals))];
  });
}

/** The reason a clamped (2D) placemark geometry would collapse, or null. */
function kmlCollapse(m: Measurement, input: KmlExportInput): string | null {
  const area = isAreaKind(m.kind);
  if (m.points.length < (area ? 3 : 2)) return null;
  const plan = writtenPlan(m.points, input);
  // A non-finite position is coord()'s refusal to make, not a collapse.
  if (plan.some((q) => !Number.isFinite(q[0]) || !Number.isFinite(q[1]))) return null;
  return collapsedGeometryReason(area ? 'Polygon' : 'LineString', plan, KML_DEGREE_STEP);
}

/**
 * A line's written positions split at the 180° meridian, the GeoJSON writer's
 * rule (see antimeridianLineParts). Altitude is kept only when it is written.
 */
function kmlLineParts(m: Measurement, input: KmlExportInput, withAltitude: boolean): { parts: number[][][] } | { withheld: string } {
  const plan = writtenPlan(m.points, input);
  const positions = m.points.map((p, i) => [plan[i][0], plan[i][1], input.toLonLat(p)[2]]);
  return antimeridianLineParts(positions, (q) => {
    const r = [Number(fmtDeg(q[0])), Number(fmtDeg(q[1]))];
    return withAltitude ? [...r, q[2]] : r;
  });
}

/**
 * An area's ring split at the 180° meridian into counterclockwise polygons,
 * the GeoJSON writer's rule (see antimeridianRingParts), or why it is
 * withheld. A ring round a pole is closed along 180° and that pole; a vertex
 * at a pole, or one put on an edge through a pole (`poleEdge`), is written
 * as two vertices there. Altitude is kept only when it is written.
 */
function kmlRingParts(
  m: Measurement,
  input: KmlExportInput,
  withAltitude: boolean,
  frame: () => RingFrame,
  poleEdge: PoleEdgeRing | null,
): RingParts | { withheld: string } {
  const crossing = ringCrossingWithheld(m, input.up, input.unitToMetres, input.verticalUnitToMetres);
  if (crossing) return { withheld: crossing };
  return antimeridianRingParts(poleEdge?.lonLat ?? m.points.map((p) => input.toLonLat(p)), (q, d) => {
    const r = [Number(fmtDeg(q[0], d)), Number(fmtDeg(q[1], d))];
    return withAltitude ? [...r, q[2]] : r;
  }, poleEdge?.frame ?? frame);
}

/** A <Polygon> with one outer ring, its altitude mode on the Polygon and on the ring. */
function polygonXml(coordinates: string, mode: string): string {
  return [
    '<Polygon>',
    // On the Polygon, where KML readers look for it, and on the ring as well.
    `<altitudeMode>${mode}</altitudeMode>`,
    '<outerBoundaryIs>',
    '<LinearRing>',
    `<altitudeMode>${mode}</altitudeMode>`,
    `<coordinates>${coordinates}</coordinates>`,
    '</LinearRing>',
    '</outerBoundaryIs>',
    '</Polygon>',
  ].join('');
}

/**
 * The ring's vertices in counterclockwise order on the written map
 * coordinates. KML readers fill a polygon's front face from counterclockwise
 * order, and the GeoJSON export of the same parcel is already counterclockwise.
 * Whole vertices are reversed, so any altitude stays on its own vertex.
 */
function counterclockwise(points: readonly Vec3[], input: KmlExportInput, decimals = 8): Vec3[] {
  return signedLonLatRingArea(writtenPlan(points, input, decimals)) < 0 ? points.slice().reverse() : points.slice();
}

/**
 * How an area-like ring is written: the decimals that keep its lon/lat ring
 * simple, or why it is withheld. A measured ring that crosses itself is
 * withheld in either altitude mode. A ring with no plan area (a vertical wall
 * drawn with absolute altitude) has no plan ring to test and keeps 8 decimals.
 */
function kmlRing(m: Measurement, input: KmlExportInput): { decimals: number } | { withheld: string } {
  const crossing = ringCrossingWithheld(m, input.up, input.unitToMetres, input.verticalUnitToMetres);
  if (crossing) return { withheld: crossing };
  const plan = writtenPlan(m.points, input);
  if (plan.some((q) => !Number.isFinite(q[0]) || !Number.isFinite(q[1]))) return { decimals: 8 };
  if (collapsedGeometryReason('Polygon', plan, KML_DEGREE_STEP)) return { decimals: 8 };
  const unrounded = m.points.map((p) => input.toLonLat(p));
  const decimals = simpleRingDecimals(unrounded);
  return decimals === null ? { withheld: RING_NOT_SIMPLE_WITHHELD } : { decimals };
}

/** Area-like kinds become a closed <Polygon>; everything else a <LineString>. */
function isAreaKind(kind: Measurement['kind']): boolean {
  return kind === 'area' || kind === 'volume';
}

/** One measurement → a <LineString> or <Polygon> placemark, or null. */
function measurementPlacemark(m: Measurement, input: KmlExportInput): string | null {
  if (!isComplete(m)) return null;
  // Guarded: the degenerate-geometry checks below run after this, and a
  // zero-point measurement would otherwise be converted here.
  const first = m.points.length > 0 ? input.toLonLat(m.points[0]) : null;
  const withAltitude = altMode(input).mode === 'absolute';
  // Clamped to ground, a purely vertical line has one plan position and is
  // placed there as a Point, its heights stated in the description.
  const all = !withAltitude && !isAreaKind(m.kind) && m.points.length >= 2 ? m.points.map((p) => input.toLonLat(p)) : null;
  const vertical = all !== null && kmlCollapse(m, input) !== null && isPlanVertical(all, all.map((q) => q[2]));
  const support = supportVerdict(m);
  const lines = [
    metricsLine(m, input),
    support ? `Support grade: ${support}` : '',
    m.sourceRecord ? sourceRecordText(m.sourceRecord) : '',
    `Kind: ${m.kind}`,
    m.kind === 'volume' && m.volume?.method ? `Volume method: ${m.volume.method}` : '',
    vertical && all ? sourceElevationsLine(input, all.map((q) => q[2])) : first ? sourceElevationLine(input, first[2]) : '',
    (m.kind === 'volume' && reducedSampleCaveat(m.volume?.withheld)) || '',
    caveatBlock(input),
  ];
  if (vertical && first) {
    return [
      '<Placemark>',
      `<name>${esc(m.name)}</name>`,
      description(lines),
      '<Point>',
      `<altitudeMode>${altMode(input).mode}</altitudeMode>`,
      `<coordinates>${coord(first, false)}</coordinates>`,
      '</Point>',
      '</Placemark>',
    ].join('');
  }
  // Clamped to ground, the geometry is its lon/lat plan alone. A vertical wall,
  // or a line that collapses to one written lon/lat, has no shape there (the
  // GeoJSON writer's rule), so the placemark keeps its description and carries
  // no geometry. With absolute altitude KML draws the 3D shape, which stays
  // valid.
  // Across ±180° the written degrees are not a plane and a reader joins the
  // ends the long way round the Earth, in either altitude mode. The same
  // edge test as the GeoJSON writer, on the coordinates as written here. A
  // line or an area is split at 180° into parts; an area round a pole is
  // closed along 180° and the pole. An area with a vertex at a pole that the
  // source frame holds as one point takes the same path, and so does one with
  // an edge through such a pole, which gets a vertex there.
  const area = isAreaKind(m.kind);
  let frame: RingFrame | undefined;
  const ringFrameOnce = (): RingFrame => (frame ??= ringFrame(m.points, input.up, (p) => input.toLonLat(p)));
  const poleVertex = area && m.points.length >= 3 && m.points.some((p, i) => atPole(input.toLonLat(p)) && ringFrameOnce().poleIsPoint[i]);
  // An edge through a pole, with no vertex there, gets one at the pole.
  const poleEdge = area && m.points.length >= 3
    ? poleEdgeRing(m.points, m.points.map((p) => input.toLonLat(p)), (p) => input.toLonLat(p), ringFrameOnce)
    : null;
  const crossing = poleVertex || poleEdge !== null || (m.points.length >= (area ? 3 : 2)
    && crossesAntimeridian(area ? 'Polygon' : 'LineString', writtenPlan(m.points, input)));
  const split: { parts: number[][][]; decimals?: number; pole?: 1 | -1 | null; poleVertex?: 1 | -1 | null; cut?: boolean } | { withheld: string } | null = !crossing ? null
    : area ? kmlRingParts(m, input, withAltitude, ringFrameOnce, poleEdge) : kmlLineParts(m, input, withAltitude);
  let flat: string | null;
  if (split) flat = 'withheld' in split ? split.withheld : null;
  else flat = withAltitude ? null : kmlCollapse(m, input);
  const ringPlan = !flat && !split && area && m.points.length >= 3 ? kmlRing(m, input) : null;
  const collapsed = flat ?? (ringPlan && 'withheld' in ringPlan ? ringPlan.withheld : null);
  const parts = split && 'parts' in split ? split.parts : null;
  const decimals = ringPlan && 'decimals' in ringPlan ? ringPlan.decimals : (split && 'parts' in split && split.decimals) || 8;
  const pole = split && 'parts' in split ? split.pole ?? null : null;
  const atPoleVertex = split && 'parts' in split ? split.poleVertex ?? null : null;
  const cut = split !== null && 'parts' in split && split.cut === true;
  // An area across 180° always says so; a part narrower than the written
  // precision may have been left out.
  const splitNote = !parts ? null
    : area ? (parts.length > 1 ? ANTIMERIDIAN_RING_SPLIT_NOTE : ANTIMERIDIAN_RING_CUT_NOTE)
    : parts.length > 1 ? ANTIMERIDIAN_SPLIT_NOTE : null;
  const note = collapsed ?? (pole !== null ? poleRingNote(pole)
    : atPoleVertex !== null ? (poleEdge ? poleEdgeNote(atPoleVertex, cut) : poleVertexNote(atPoleVertex, cut)) : splitNote);
  const desc = description(note ? [...lines, note] : lines);
  if (collapsed) return ['<Placemark>', `<name>${esc(m.name)}</name>`, desc, '</Placemark>'].join('');
  if (parts) {
    const mode = altMode(input).mode;
    const shapes = parts.map((part) => {
      const coordinates = part.map((q) => coord([q[0], q[1], q[2] ?? 0], withAltitude, decimals)).join(' ');
      return area
        ? polygonXml(coordinates, mode)
        : `<LineString><altitudeMode>${mode}</altitudeMode><coordinates>${coordinates}</coordinates></LineString>`;
    });
    const geometry = shapes.length > 1 ? ['<MultiGeometry>', ...shapes, '</MultiGeometry>'] : shapes;
    return ['<Placemark>', `<name>${esc(m.name)}</name>`, desc, ...(area ? [POLYGON_STYLE_URL] : []), ...geometry, '</Placemark>'].join('');
  }

  if (isAreaKind(m.kind)) {
    if (m.points.length < 3) return null;
    // A KML polygon's front face is counterclockwise in either altitude mode,
    // so the winding is set on the written map coordinates. A ring with no
    // plan area (a vertical wall drawn with absolute altitude) has no plan
    // winding and keeps its drawn order.
    const ring = counterclockwise(m.points, input, decimals);
    ring.push(ring[0]); // close the outer ring
    return [
      '<Placemark>',
      `<name>${esc(m.name)}</name>`,
      desc,
      POLYGON_STYLE_URL,
      polygonXml(coordsOf(ring, input.toLonLat, withAltitude, decimals), altMode(input).mode),
      '</Placemark>',
    ].join('');
  }

  if (m.points.length < 2) return null;
  return [
    '<Placemark>',
    `<name>${esc(m.name)}</name>`,
    desc,
    '<LineString>',
    `<altitudeMode>${altMode(input).mode}</altitudeMode>`,
    `<coordinates>${coordsOf(m.points, input.toLonLat, withAltitude)}</coordinates>`,
    '</LineString>',
    '</Placemark>',
  ].join('');
}

/** How far the eye is above the target, in metres. A vertical unit that cannot be read leaves the horizontal one, enough to place a camera. */
function eyeAboveTarget(v: KmlViewpoint, input: KmlExportInput): number {
  if (!v.target) return 0;
  return (v.position[2] - v.target[2]) * ((input.verticalScaleInvalid ? undefined : input.verticalUnitToMetres) ?? input.unitToMetres);
}

/** Degrees of longitude from `from` to `to`, the short way across the 180° meridian. */
function longitudeStep(from: number, to: number): number {
  const d = to - from;
  return d - 360 * Math.round(d / 360);
}

/** A step, in projected CRS units, long enough for the map conversion to resolve its direction. */
const HEADING_STEP = 100;

/**
 * The direction of `look` over a step of `k`. A step that ends outside the
 * map's range is taken the other way and negated, and failing that the
 * eye-to-target offset is used, whose two ends are both on the map.
 */
function lookDirection(look: (k: number) => [number, number], k: number): [number, number] {
  try {
    return look(k);
  } catch { /* outside the range on this side */ }
  try {
    const [east, north] = look(-k);
    return [-east, -north];
  } catch { /* outside the range on both sides */ }
  return look(1);
}

/**
 * A viewpoint's heading (degrees clockwise from true north) and tilt (0 is
 * straight down, 90 the horizon, which a view looking up is written as). Both
 * are measured between the mapped eye and target, so the heading includes the
 * grid convergence. A view with no sideways offset has no direction and gets
 * heading 0. A viewpoint without a target keeps an oblique 45 degree tilt.
 */
function lookAngles(v: KmlViewpoint, input: KmlExportInput): { heading: string; tilt: string } {
  if (!v.target) return { heading: '0', tilt: '45' };
  const target = v.target;
  const dx = target[0] - v.position[0], dy = target[1] - v.position[1], length = Math.hypot(dx, dy);
  const down = eyeAboveTarget(v, input);
  if (length === 0) return { heading: '0', tilt: down < 0 ? '90' : '0' };
  const at = input.toLonLat(target);
  /** East and north in metres of `k` times the eye-to-target offset, ending at the target. */
  const look = (k: number): [number, number] => {
    const from = input.toLonLat([target[0] - dx * k, target[1] - dy * k, target[2]]);
    return [longitudeStep(from[0], at[0]) * metresPerDegreeLongitude(at[1]), (at[1] - from[1]) * metresPerDegreeLatitude(at[1])];
  };
  const deg = 180 / Math.PI;
  const [east, north] = input.geographic ? look(1) : lookDirection(look, HEADING_STEP / length);
  const heading = Math.round(Math.atan2(east, north) * deg * 10) / 10;
  const tilt = Math.min(90, Math.atan2(Math.hypot(...look(1)), down) * deg);
  return { heading: fmt((heading + 360) % 360), tilt: fmt(Math.round(tilt * 10) / 10) };
}

/** One viewpoint → a <LookAt> placemark anchored at its target (or eye). */
function viewpointPlacemark(v: KmlViewpoint, input: KmlExportInput): string {
  const eye = input.toLonLat(v.position);
  const anchor = v.target ? input.toLonLat(v.target) : eye;
  const dLon = longitudeStep(anchor[0], eye[0]);
  const dLat = eye[1] - anchor[1];
  // The eye-to-target distance in metres: the planar great-circle estimate
  // combined with the height difference, with a 1 m floor. A viewpoint hint,
  // not a survey value, consistent with the not-survey-grade caveat.
  const lat = anchor[1];
  const range = Math.max(
    Math.hypot(dLon * metresPerDegreeLongitude(lat), dLat * metresPerDegreeLatitude(lat), eyeAboveTarget(v, input)),
    1,
  );
  const { heading, tilt } = lookAngles(v, input);
  return [
    '<Placemark>',
    `<name>${esc(v.name)}</name>`,
    description(['Saved viewpoint', sourceElevationLine(input, anchor[2]), caveatBlock(input)]),
    '<LookAt>',
    `<longitude>${fmtDeg(anchor[0])}</longitude>`,
    `<latitude>${fmtDeg(anchor[1])}</latitude>`,
    // Zero unless the height is a proven sea-level metre value — the same
    // policy the geometry applies, so the camera cannot restate a claim the
    // features were denied.
    `<altitude>${altMode(input).mode === 'absolute' ? fmt(anchor[2]) : '0'}</altitude>`,
    `<heading>${heading}</heading>`,
    `<tilt>${tilt}</tilt>`,
    `<range>${fmt(range)}</range>`,
    // The same policy the geometry uses. Hardcoding `absolute` here put the
    // camera on a sea-level altitude in the very files whose features were
    // deliberately clamped because their vertical reference was unproven.
    `<altitudeMode>${altMode(input).mode}</altitudeMode>`,
    '</LookAt>',
    '</Placemark>',
  ].join('');
}

/**
 * The shared style for every filled polygon this module emits — the area /
 * volume measurement and the scan-area footprint.
 *
 * A `<Polygon>` with no `<PolyStyle>` is drawn with the reader's default, which
 * in a KML viewer is an opaque white fill: it hides the map under a white
 * block and buries the outline. This declares an explicit outline with a light
 * translucent fill, so the region reads as a highlight over the imagery.
 *
 * KML colour is `aabbggrr` (alpha, blue, green, red), NOT rgba. This is
 * OpenLiDARViewer's blue #38bdf8 as a solid 2.5px outline and a ~15% fill.
 */
const POLYGON_STYLE_ID = 'olv-area';
const POLYGON_STYLE = [
  `<Style id="${POLYGON_STYLE_ID}">`,
  '<LineStyle><color>fff8bd38</color><width>2.5</width></LineStyle>',
  '<PolyStyle><color>26f8bd38</color><fill>1</fill><outline>1</outline></PolyStyle>',
  '</Style>',
].join('');
const POLYGON_STYLE_URL = `<styleUrl>#${POLYGON_STYLE_ID}</styleUrl>`;

/** The scan's bounding rectangle as a clamped polygon; every vertex passes the same domain check as a feature. */
function siteOutlinePlacemark(outline: KmlSiteOutline): string {
  const coords = outline.ring.map(([lon, lat]) => coord([lon, lat, 0], false)).join(' ');
  return [
    '<Placemark>',
    '<name>Scan bounding rectangle</name>',
    description([`The scanned area's bounding rectangle, from ${outline.basis}.`]),
    POLYGON_STYLE_URL,
    '<Polygon>',
    '<altitudeMode>clampToGround</altitudeMode>',
    '<outerBoundaryIs>',
    '<LinearRing>',
    `<coordinates>${coords}</coordinates>`,
    '</LinearRing>',
    '</outerBoundaryIs>',
    '</Polygon>',
    '</Placemark>',
  ].join('\n');
}

/** Serialise the full input to a complete KML 2.2 document string. */
export function buildKml(input: KmlExportInput, digests?: ExportDigests): string {
  if (digests && input.provenance) input = { ...input, provenance: { ...input.provenance, digests } };
  const placemarks: string[] = [];
  for (const a of input.annotations) placemarks.push(annotationPlacemark(a, input));
  for (const m of withCheckedVolumes(input.measurements, input.up, input.unitToMetres, input.verticalUnitToMetres)) {
    const pm = measurementPlacemark(m, input);
    if (pm) placemarks.push(pm);
  }
  for (const v of input.viewpoints) placemarks.push(viewpointPlacemark(v, input));
  if (input.siteOutline) placemarks.push(siteOutlinePlacemark(input.siteOutline));
  const hasPolygon = placemarks.some((p) => p.includes('<Polygon>'));

  const crs = input.crsName ?? 'unknown CRS';
  const docDesc = description([
    `OpenLiDARViewer export. CRS: ${crs}. Units: ${input.unitLabel}.`,
    // A source on another datum names the transformation applied, or that
    // none was, next to the CRS rather than letting the coordinates read as
    // exact WGS 84.
    input.toLonLat.datumCaveat ?? '',
    input.withheldMeasurements ?? '',
    input.withheldAnnotations ?? '',
    input.withheldViews ?? '',
    input.withheldOutline ?? '',
    input.notSurveyGradeNote,
    ...(input.provenance ? [lightProvenanceLine(lightProvenance(input.provenance))] : []),
  ]);

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    '<Document>',
    '<name>OpenLiDARViewer Export</name>',
    docDesc,
    // The shared style is only referenced by a <Polygon>; declare it only when
    // one is present, so a points-and-lines export carries no unused style.
    ...(hasPolygon ? [POLYGON_STYLE] : []),
    ...placemarks,
    '</Document>',
    '</kml>',
  ].join('\n');
}

/** Everything the scan-area document is built from. Coordinates arrive already
 *  reprojected, by `scanFootprint.footprintLonLatRing`. */
export interface KmlFootprintInput {
  /** The scan name, used for the document and placemark labels. */
  readonly name: string;
  /** Closed WGS84 ring, first vertex repeated as the last. */
  readonly ring: FootprintRing;
  /** The CRS the corners were reprojected FROM, stated in the description. */
  readonly crsName: string | null;
  /** Which points the extent was read from, stated in the description. */
  readonly extentBasis: FootprintExtentBasis;
  /**
   * What the ring traces — a bounding rectangle or a point-cloud outline. Drives
   * the placemark label and the opening description line so the file names what
   * it contains. Defaults to `bounding rectangle`, the v1 shape.
   */
  readonly shape?: FootprintShape;
  /** The "not survey-grade" caveat, the same one every other product carries. */
  readonly notSurveyGradeNote: string;
  /** The credit the source's publisher asks for, when one is recorded. */
  readonly sourceCredit?: string | null;
  /**
   * The mapper's datum caveat when the source is not exact WGS 84 (NAD83 or a
   * null-shift datum such as ETRS89), so
   * the description does not claim an exact reprojection.
   */
  readonly datumCaveat?: string | null;
}

/**
 * The scanned area as a KML 2.2 `<Polygon>` document.
 *
 * Shares this module's serialiser rather than writing a second one: the same
 * escaping, the same `lon,lat` formatter with its out-of-domain guard, and the
 * same `<Document>` skeleton, so a footprint file and a site file cannot drift
 * apart in structure or in what they disclose.
 *
 * Always `clampToGround` with two-ordinate coordinates. A footprint is a claim
 * about WHERE, not about how high; writing a third ordinate would leave a
 * number in the file that another tool reads back as an elevation.
 *
 * The ring is validated here as well as built here, because the whole point of
 * a LinearRing is that it closes. An open or two-corner ring is refused rather
 * than closed on the reader's behalf.
 */
export function buildFootprintKml(input: KmlFootprintInput): string {
  const ring = input.ring;
  if (ring.length < 4) {
    throw new ScanFootprintError(
      'A scan outline needs at least three corners plus a repeated first corner.',
    );
  }
  const first = ring[0];
  const last = ring.at(-1)!;
  if (first[0] !== last[0] || first[1] !== last[1]) {
    throw new ScanFootprintError(
      'The scan outline does not close: its last corner must repeat its first.',
    );
  }
  const crs = input.crsName ?? 'unknown CRS';
  const coords = ring.map(([lon, lat]) => coord([lon, lat, 0], false)).join(' ');
  const shape: FootprintShape = input.shape ?? 'bounding rectangle';
  const shapeCap = shape[0].toUpperCase() + shape.slice(1);
  const label = `${input.name} scan area`;
  const rectLabel = `${label} (${shape})`;
  const lines = [
    input.datumCaveat
      ? `${shapeCap} of the scanned area, in longitude/latitude. ${input.datumCaveat}`
      : `${shapeCap} of the scanned area, reprojected to WGS84 longitude/latitude.`,
    `Source CRS: ${crs}. Extent read from ${input.extentBasis}.`,
    'Heights are clamped to ground: an outline states where the scan is, not how high it is.',
    input.notSurveyGradeNote,
    ...(input.sourceCredit ? [`Source credit: ${input.sourceCredit}`] : []),
  ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    '<Document>',
    `<name>${esc(label)}</name>`,
    description(lines),
    POLYGON_STYLE,
    '<Placemark>',
    `<name>${esc(rectLabel)}</name>`,
    description(lines),
    POLYGON_STYLE_URL,
    '<Polygon>',
    '<altitudeMode>clampToGround</altitudeMode>',
    '<outerBoundaryIs>',
    '<LinearRing>',
    `<coordinates>${coords}</coordinates>`,
    '</LinearRing>',
    '</outerBoundaryIs>',
    '</Polygon>',
    '</Placemark>',
    '</Document>',
    '</kml>',
  ].join('\n');
}

/** Source-file digest and CRS origin for this export's provenance, resolved off the main thread. */
export { resolveExportDigests } from './exportDigests';
