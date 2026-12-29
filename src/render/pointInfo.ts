/**
 * pointInfo.ts
 *
 * Pure, DOM-free helpers for the Inspect tool: the picked-point data shape,
 * ASPRS classification names, coordinate rounding, and the clipboard / JSON
 * serialisations. Kept free of three.js and the DOM so it can be unit-tested
 * in Node; `InspectTool` renders it.
 */

import type { ResolvedCrs } from '../geo/CoordinateTypes';
import type { CrsLinearUnit } from '../io/crs';
import type { PointField, PointFieldsAnswer } from '../io/lasScalarFields';
import { classificationName, classificationNameUnknownFormat } from '../lasSemantics';
import {
  type HeightValue,
  type VerticalReference,
  heightLabel,
  makeHeight,
} from '../geo/height';
import { mercatorGridOfContext, spatialContextFrom, type SpatialUpAxis } from '../geo/SpatialContext';
import { UNIT_FACTORS } from '../units/units';

/**
 * Labels + per-axis unit suffixes for the inspector's World coordinate group.
 *
 * The headings/labels switch on the CRS kind — Easting/Northing for a
 * projected CRS, Longitude/Latitude for a geographic one, plain X/Y/Z for
 * local/unknown. The UNIT suffixes matter as much as the labels, and there are
 * two honesty failures the suffix logic must avoid:
 *   - a geographic dataset's X/Y are DEGREES, not metres (rendering them " m"
 *     printed "Longitude: -122.4 m"); and
 *   - the axis unit of a PROJECTED CRS is its own linear unit — a foot-based
 *     survey's Easting/Northing are FEET. The card used to hardcode " m" for
 *     every projected and every local/unknown scan, so a US-survey-foot survey
 *     read as metres, and an unknown-unit scan asserted metres it never knew —
 *     directly contradicting the inspector's own "shown in source units only"
 *     note. When the linear unit is unknown we now assert NO suffix rather than
 *     fabricate metres.
 * Pure + DOM-free so it lives next to `splitPointCoords` and is unit-tested here
 * rather than dragging the three.js-bound `InspectTool` into Node.
 */
export interface WorldCoordLabels {
  readonly heading: string;
  readonly x: string;
  readonly y: string;
  readonly z: string;
  readonly xUnit: string;
  readonly yUnit: string;
  readonly zUnit: string;
}

/**
 * Axis unit suffix for a CRS's linear unit. HONESTY: an unknown linear unit
 * yields NO suffix — the coordinate is shown in bare source units, never
 * asserted as metres.
 */
function linearAxisSuffix(unit: CrsLinearUnit): string {
  switch (unit) {
    case 'metre':
      return ' m';
    case 'foot':
    case 'us-survey-foot':
      return ' ft';
    case 'unknown':
      return '';
  }
}

/** True when a metres-per-unit factor is an international or US-survey foot. */
function isFootFactor(metresPerUnit: number): boolean {
  return (
    Math.abs(metresPerUnit - UNIT_FACTORS.M_PER_FT) < 1e-6 ||
    Math.abs(metresPerUnit - UNIT_FACTORS.M_PER_US_FT) < 1e-6
  );
}

/**
 * Elevation-axis suffix. HONESTY for the Z axis, which the v0.5.8 horizontal fix
 * did not cover:
 *   - when the CRS DECLARES a distinct vertical linear unit we honour it, so a
 *     foot vertical datum (e.g. NAVD88 height in US survey feet on a geographic
 *     or metre-projected CRS) reads " ft", NEVER the hardcoded " m" the card used
 *     to print for every elevation;
 *   - an unrecognised vertical scale asserts NO suffix rather than fabricate
 *     metres; and
 *   - when the file declares no vertical unit the elevation follows the axis's
 *     own `fallback` (the GeoTIFF default: vertical units follow the model's
 *     linear units — degrees-horizontal CRSs pass " m" by convention, projected
 *     CRSs pass their horizontal linear-unit suffix).
 */
function verticalAxisSuffix(verticalUnitToMetres: number | undefined, fallback: string): string {
  if (verticalUnitToMetres === undefined) return fallback;
  if (verticalUnitToMetres === 1) return ' m';
  if (isFootFactor(verticalUnitToMetres)) return ' ft';
  return '';
}

/** Build the World-group labels + units for a resolved CRS (or undefined). */
export function worldCoordLabels(crs: ResolvedCrs | undefined): WorldCoordLabels {
  // The unit/kind decisions come from the one SpatialContext façade instead of
  // being re-read off `crs` here — so the inspector, the scan report, and every
  // other consumer read the SAME horizontal-unit and vertical-scale facts. The
  // façade uses a ResolvedCrs directly, so `ctx.kind`, `ctx.linearUnit`,
  // `ctx.verticalUnitToMetres`, and `ctx.crsName` are byte-identical to the
  // `crs.*` fields this used to read (and `undefined` resolves to `kind:
  // 'unknown'`, matching the old `!crs` guard).
  const ctx = spatialContextFrom(crs);
  // No CRS, local, or unknown: the coordinates are in the file's own units.
  // Assert no unit rather than fabricate metres, unless a local frame carries
  // a unit the user declared (Override > Local in metres or feet).
  if (ctx.kind === 'local' || ctx.kind === 'unknown') {
    const u = ctx.kind === 'local' && ctx.linearUnitKnown ? linearAxisSuffix(ctx.linearUnit) : '';
    return { heading: 'World', x: 'X', y: 'Y', z: 'Z', xUnit: u, yUnit: u, zUnit: u };
  }
  // Geocentric (ECEF): Cartesian X / Y / Z about the Earth's centre, not grid
  // coordinates or a height.
  if (ctx.kind === 'geocentric') {
    const u = linearAxisSuffix(ctx.linearUnit);
    return { heading: 'World (geocentric)', x: 'X', y: 'Y', z: 'Z', xUnit: u, yUnit: u, zUnit: u };
  }
  if (ctx.kind === 'geographic') {
    return {
      heading: 'World (geographic)',
      x: 'Longitude',
      y: 'Latitude',
      z: 'Elevation',
      xUnit: '°',
      yUnit: '°',
      // Elevation is metres by the geographic convention, UNLESS the file
      // declared a distinct (e.g. foot) vertical unit — then honour that.
      zUnit: verticalAxisSuffix(ctx.verticalUnitToMetres, ' m'),
    };
  }
  // Projected: the axis unit is the CRS's own linear unit, so a foot-based CRS
  // shows Easting/Northing/Elevation in feet, not metres. Z follows the same
  // horizontal linear unit by default, but a CRS with a DISTINCT declared
  // vertical unit (e.g. metre easting/northing over a foot height) now reports
  // the elevation in its own unit rather than inheriting the horizontal one.
  // A Mercator grid's metre is not a ground metre, so its Easting and Northing
  // name no unit; the elevation keeps its own.
  const suffix = linearAxisSuffix(ctx.linearUnit);
  const planUnit = mercatorGridOfContext(ctx) === null ? suffix : '';
  return {
    heading: `World (${ctx.crsName})`,
    x: 'Easting',
    y: 'Northing',
    z: 'Elevation',
    xUnit: planUnit,
    yUnit: planUnit,
    zUnit: verticalAxisSuffix(ctx.verticalUnitToMetres, suffix),
  };
}

/** A picked point's world X, Y, Z with each axis's own unit, e.g. "−105.1°, 40.2°, 1601.2 m". */
export function coordTripletText(info: { readonly x: number; readonly y: number; readonly z: number }, labels: WorldCoordLabels): string {
  return `${info.x}${labels.xUnit}, ${info.y}${labels.yUnit}, ${info.z}${labels.zUnit}`;
}

/**
 * The live probe's two lines: the CRS's own axis names with fixed decimals
 * (seven for degrees, three otherwise, so values line up while hovering), then
 * the datum-aware height label the Inspect card uses. A local or unknown
 * frame reads X, Y, Z.
 */
export function probeCoordText(p: { readonly x: number; readonly y: number; readonly z: number }, crs: ResolvedCrs | undefined): [string, string] {
  const l = worldCoordLabels(crs);
  const v = (n: number, unit: string): string => `${n.toFixed(unit === '°' ? 7 : 3)}${unit}`;
  return [`${l.x} ${v(p.x, l.xUnit)}  ${l.y} ${v(p.y, l.yUnit)}`, `${heightRowLabel(crs)} ${v(p.z, l.zUnit)}`];
}

/**
 * The camera distance with its unit. The distance is measured in render units,
 * which are the source's linear units, so it carries a real unit only on a
 * projected CRS whose linear unit is known and is a ground unit; otherwise it
 * says "render units".
 */
export function cameraDistanceText(distance: number, crs: ResolvedCrs | undefined): string {
  const ctx = spatialContextFrom(crs);
  const known = (ctx.kind === 'projected' && mercatorGridOfContext(ctx) === null) || ctx.kind === 'geocentric' || (ctx.kind === 'local' && ctx.linearUnitKnown);
  const suffix = known ? linearAxisSuffix(ctx.linearUnit) : '';
  return suffix ? `${distance}${suffix}` : `${distance} render units`;
}

/**
 * The vertical reference a picked point's height is measured from, per the
 * resolved CRS. `local` and `unknown` scans have no georeferenced datum, so
 * their heights are `'local'` / `'unknown'`; a projected or geographic scan
 * takes the reference from its declared vertical datum (and is honestly
 * `'unknown'` when none is declared — never upgraded to a datum it never had).
 */
export function pointVerticalReference(crs: ResolvedCrs | undefined): VerticalReference {
  // Frame classes first: 'local' and 'unknown' are properties of the coordinate
  // frame, not of a datum, so they are decided here — the façade never returns
  // 'local' (per height.ts) and would flatten a local frame to 'unknown'.
  if (!crs || crs.kind === 'unknown') return 'unknown';
  if (crs.kind === 'local') return 'local';
  // Datum → reference now reads the single SpatialContext definition instead of a
  // second direct `verticalReferenceFromDatum` call. Behaviour-identical: the
  // façade computes `verticalReference` as exactly
  // `verticalReferenceFromDatum({ verticalEpsg, verticalDatum })` over these same
  // fields, so the inspector and the façade can never disagree about a datum.
  return spatialContextFrom(crs).verticalReference;
}

/**
 * A picked point's height (world Z) as an explicit {@link HeightValue}: the
 * source-unit magnitude, the CRS's declared vertical scale (absent ⇒ unknown
 * scale), and the reference from {@link pointVerticalReference}. Lets the
 * inspector carry a typed height end to end instead of a bare "elevation" number.
 */
export function pointHeight(z: number, crs: ResolvedCrs | undefined): HeightValue {
  // Reference from the frame-aware helper; vertical scale from the same façade
  // (`ctx.verticalUnitToMetres === crs?.verticalUnitToMetres`, so this is a pure
  // re-route, not a behaviour change).
  return makeHeight(
    z,
    pointVerticalReference(crs),
    spatialContextFrom(crs).verticalUnitToMetres,
  );
}

/**
 * The inspector's Z-row label, honest about the vertical datum. A local or
 * unknown-CRS scan keeps the neutral `'Z'` the World group already uses for its
 * X / Y axes — no datum is implied there. A projected or geographic scan reads a
 * reference-aware label, so an undeclared vertical datum shows "Height (datum
 * unknown)" rather than "Elevation" (which asserts a sea-level datum the file
 * never stated); a declared orthometric datum still reads "Elevation".
 */
export function heightRowLabel(crs: ResolvedCrs | undefined): string {
  if (!crs || crs.kind === 'local' || crs.kind === 'unknown' || crs.kind === 'geocentric') return 'Z';
  return heightLabel(pointVerticalReference(crs));
}

/**
 * ASPRS class names come from src/lasSemantics.ts, which keys them by point
 * data record format. This module previously kept its own table that named
 * class 12 "Overlap" for every format, which is the legacy reading; from
 * format 6 the code is reserved and overlap is a flag.
 */

/**
 * Human-readable name for an ASPRS classification code.
 *
 * `pdrf` is the point data record format the source declared. Pass it whenever
 * the cloud is known, because four codes read differently between the legacy
 * and extended tables. Omitting it reports both readings for those four rather
 * than picking one.
 */
export function classificationLabel(code: number, pdrf?: number): string {
  return pdrf === undefined
    ? classificationNameUnknownFormat(code)
    : classificationName(code, pdrf);
}

/** What a scan's points are read in: the origin it is drawn from, its resolved CRS and its up axis. */
export interface PointFrame {
  readonly origin?: readonly [number, number, number];
  readonly crs?: ResolvedCrs;
  readonly upAxis?: SpatialUpAxis;
}

/** A picked point's data — coordinates already rounded for display. */
export interface PointInfo {
  /** Source layer / file name. */
  layer: string;
  /**
   * The LAS point data record format the source declared, when it declared
   * one. Class names depend on it, so without it the four codes that differ
   * between the legacy and extended tables have to report both readings.
   */
  pointFormat?: number;
  /**
   * The renderer's own id for the layer this point belongs to.
   *
   * ADDED for the Range Frame Workbench's identity link, and kept as small as
   * it can be: one optional string, set only on the static-cloud pick path
   * where the renderer knows the id. It exists because {@link PointInfo.layer}
   * is a display NAME read from the file, so two layers opened from two
   * directories with the same basename are indistinguishable by it and a rename
   * would break a link that is supposed to be about identity. Nothing displays
   * this field; it keys the link and nothing else. A streaming pick carries no
   * id, and a consumer that has none must refuse the link rather than guess.
   */
  layerId?: string;
  /** The frame of the scan the point is on, as the pick found it. Absent on a record made outside the Viewer. */
  frame?: PointFrame;
  /** Point index within the cloud's buffer. */
  index: number;
  /**
   * Real-world x / y / z coordinates — the cloud's local position plus the
   * origin subtracted on load — rounded to 3 decimals (millimetres). For a
   * georeferenced LAS/LAZ survey these are the absolute survey coordinates.
   */
  x: number;
  y: number;
  z: number;
  /** Straight-line distance from the camera at pick time, rounded to 2 dp. */
  distance: number;
  /** Intensity, or null when the cloud carries none. */
  intensity: number | null;
  /** ASPRS classification code, or null when the cloud carries none. */
  classification: number | null;
  /** True when the classification was derived in the viewer, not producer-supplied. */
  classificationDerived: boolean;
  /** RGB triple, each 0–255, or null when the cloud carries no colour. */
  rgb: [number, number, number] | null;
  /**
   * LAS return number — which return of the originating pulse this point is.
   * Undefined for clouds with no return data (any non-LAS format).
   */
  returnNumber?: number;
  /** LAS number of returns recorded for the originating pulse. */
  returnCount?: number;
  /** LAS point source ID — the flight line / source the point came from. */
  pointSourceId?: number;
  /** LAS GPS time, in the file's GPS-time encoding; undefined when absent. */
  gpsTime?: number;
  /** Surface normal (xyz, rounded), when the cloud carries per-point normals. */
  normal?: [number, number, number];
  /**
   * "Still refining" hint. Present only on streaming COPC
   * picks where the picked node is shallower than the deepest currently-
   * resident node, signalling that this region of the scan still has finer
   * detail loading. Static-cloud picks omit this field entirely.
   */
  streamingRefining?: boolean;
}

/** Inputs for {@link makePointInfo} — local coordinates plus the load origin. */
export interface RawPointInfo {
  /** The LAS point data record format the source declared, when it has one. */
  pointFormat?: number;
  layer: string;
  /** See {@link PointInfo.layerId}. Null and undefined both mean "no id". */
  layerId?: string | null;
  /** See {@link PointInfo.frame}. */
  frame?: PointFrame;
  index: number;
  /** Local (recentred) coordinates straight from the render buffer. */
  local: [number, number, number];
  /**
   * The world-space origin subtracted from the cloud on load. Adding it back
   * recovers the real, georeferenced coordinates that survey and topographic
   * work needs — not the internal recentred values.
   */
  origin: [number, number, number];
  distance: number;
  /**
   * True when the horizontal frame is geographic (lon/lat degrees). Three
   * decimals is millimetres in metres and ~111 m in degrees, and this rounding
   * happens BEFORE the inspector's conversions, clipboard and JSON read the
   * value — so a degree frame keeps 7 decimals (~1.1 cm, the survey
   * convention). Elevation stays at 3: a height is a linear unit either way.
   */
  geographicHorizontal?: boolean;
  intensity: number | null;
  classification: number | null;
  /**
   * True when this cloud's classification was DERIVED by the viewer's heuristic
   * rather than read from the producer file — so the inspector can say the class
   * is not an authoritative label. A per-cloud fact, carried on each pick.
   */
  classificationDerived?: boolean;
  rgb: [number, number, number] | null;
  /** LAS return number, when the cloud carries return data. */
  returnNumber?: number;
  /** LAS number of returns, when the cloud carries return data. */
  returnCount?: number;
  /** LAS point source ID, when the cloud carries it. */
  pointSourceId?: number;
  /** LAS GPS time, when the point format carries a GPS-time field. */
  gpsTime?: number;
  /** Raw surface normal (xyz), when the cloud carries per-point normals. */
  normal?: [number, number, number];
  /** Streaming-refinement-pending flag — see {@link PointInfo.streamingRefining}. */
  streamingRefining?: boolean;
}

/** Round `n` to `places` decimals. */
function round(n: number, places: number): number {
  const k = 10 ** places;
  return Math.round(n * k) / k;
}

/**
 * Build a display-ready {@link PointInfo}: the local coordinates are shifted
 * back by the load-time origin to recover real-world coordinates, then rounded
 * to 3 decimals (millimetres); the camera distance is rounded to 2.
 */
export function makePointInfo(raw: RawPointInfo): PointInfo {
  const info: PointInfo = {
    layer: raw.layer,
    index: raw.index,
    x: round(raw.local[0] + raw.origin[0], raw.geographicHorizontal ? 7 : 3),
    y: round(raw.local[1] + raw.origin[1], raw.geographicHorizontal ? 7 : 3),
    z: round(raw.local[2] + raw.origin[2], 3),
    distance: round(raw.distance, 2),
    intensity: raw.intensity,
    classification: raw.classification,
    classificationDerived: raw.classificationDerived ?? false,
    rgb: raw.rgb,
  };
  if (raw.pointFormat !== undefined) info.pointFormat = raw.pointFormat;
  // The inspection extras — carried only when the cloud supplies them,
  // so the inspector card can omit a row entirely rather than show a blank.
  if (raw.returnNumber !== undefined) info.returnNumber = raw.returnNumber;
  if (raw.returnCount !== undefined) info.returnCount = raw.returnCount;
  if (raw.pointSourceId !== undefined) info.pointSourceId = raw.pointSourceId;
  if (raw.gpsTime !== undefined) info.gpsTime = round(raw.gpsTime, 3);
  if (raw.normal) {
    info.normal = [
      round(raw.normal[0], 4),
      round(raw.normal[1], 4),
      round(raw.normal[2], 4),
    ];
  }
  if (raw.streamingRefining) info.streamingRefining = true;
  // Carried only when the renderer supplied one, so a picked point either has a
  // real layer id or has none — never an empty string a caller could key on.
  if (raw.layerId) info.layerId = raw.layerId;
  if (raw.frame) info.frame = raw.frame;
  return info;
}

/**
 * A point's coordinates split into the two frames the inspector card shows.
 * `world` is the real, georeferenced position; `local` is the renderer's
 * recentred frame, or `null` when no origin shift exists (local == world,
 * so the card shows a single group instead of two identical ones).
 */
export interface SplitPointCoords {
  world: { x: number; y: number; z: number };
  local: { x: number; y: number; z: number } | null;
}

/**
 * Split a picked point into world / local coordinates for display.
 *
 * IMPORTANT frame convention: {@link makePointInfo} already adds the
 * load-time origin back, so `info.x/y/z` ARE world coordinates. The local
 * (recentred render-buffer) position is therefore `info − origin`, never
 * `info + origin` — adding the origin a second time produced doubled
 * eastings/northings in v0.4.3's inspector card and fed garbage into the
 * geographic projection. Kept pure and DOM-free so it is unit-testable.
 */
export function splitPointCoords(
  info: Pick<PointInfo, 'x' | 'y' | 'z'>,
  origin: readonly [number, number, number] | undefined,
): SplitPointCoords {
  const world = { x: info.x, y: info.y, z: info.z };
  if (!origin) return { world, local: null };
  return {
    world,
    local: {
      x: world.x - origin[0],
      y: world.y - origin[1],
      z: world.z - origin[2],
    },
  };
}

/** The intensity field's display text — the value, or "Not available". */
export function intensityText(info: PointInfo): string {
  return info.intensity === null ? 'Not available' : String(info.intensity);
}

/** The classification field's display text — a name, or "Not available". */
export function classificationText(info: PointInfo): string {
  if (info.classification === null) return 'Not available';
  const label = classificationLabel(info.classification, info.pointFormat);
  // Mark a viewer-derived class so it is never read as an authoritative
  // producer label — the single most important per-point provenance fact.
  return info.classificationDerived ? `${label} · derived (heuristic)` : label;
}

/** The RGB field's display text — "r, g, b", or "Not available". */
export function rgbText(info: PointInfo): string {
  return info.rgb ? `${info.rgb[0]}, ${info.rgb[1]}, ${info.rgb[2]}` : 'Not available';
}

/**
 * The return field's display text — "2 of 3" — or `null` when the cloud
 * carries no return data. The inspector hides the row entirely on `null`
 * rather than showing a "Not available" placeholder.
 */
export function returnText(info: PointInfo): string | null {
  if (info.returnNumber === undefined || info.returnCount === undefined) return null;
  return `${info.returnNumber} of ${info.returnCount}`;
}

/** The point-source-ID display text, or `null` when the cloud carries none. */
export function pointSourceIdText(info: PointInfo): string | null {
  return info.pointSourceId === undefined ? null : String(info.pointSourceId);
}

/** The GPS-time display text, or `null` when the point format carries none. */
export function gpsTimeText(info: PointInfo): string | null {
  return info.gpsTime === undefined ? null : String(info.gpsTime);
}

/** The normal-vector display text — "x, y, z" — or `null` when absent. */
export function normalText(info: PointInfo): string | null {
  return info.normal ? `${info.normal[0]}, ${info.normal[1]}, ${info.normal[2]}` : null;
}

/**
 * The class-scope stamp a copied / exported point carries while a class
 * filter is active — e.g. `"Ground + Building · 2 of 5 classes"`. An empty
 * string means the view is full (or unscoped), in which case every copy /
 * JSON path stays byte-identical to the pre-feature output. Callers obtain
 * the stamp from `scopeStamp(scope, nameOf)` in `class/classScope.ts`; this
 * module takes the finished string so it stays free of the scope types and
 * remains trivially unit-testable.
 */
export type ClassScopeStamp = string;

/**
 * Normalise an optional scope stamp: trims whitespace and collapses a
 * blank / full-view stamp to `null` so the copy / JSON builders can decide
 * "include a scope line" with a single truthiness check. Keeping this in one
 * place guarantees the copy text and the JSON payload agree on what counts
 * as "no active filter".
 */
function normalizeScopeStamp(stamp: ClassScopeStamp | undefined): string | null {
  if (stamp === undefined) return null;
  const trimmed = stamp.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Clean plain-text form of a picked point, for the clipboard. When a class
 * filter is active the caller passes the scope stamp, which is appended as a
 * trailing `Class scope: …` line so a pasted point is self-describing about
 * the filter it was copied under. With no stamp (full / unfiltered view) and
 * no `frame` the output is byte-identical to the pre-feature block.
 *
 * With `frame`, the coordinate lines read as the Inspect card's World group
 * does: a `CRS:` line for a georeferenced scan, the CRS's own axis names and
 * units, and the datum-aware height label. A local or unknown frame keeps
 * X / Y / Z with no CRS line, and degrees never get a metre suffix.
 *
 * `fields` are the point's Extra Bytes fields once read, or the reason they
 * were not; without it the text has no such lines.
 */
export function pointInfoCopyText(
  info: PointInfo,
  scopeStamp?: ClassScopeStamp,
  frame?: { readonly crs: ResolvedCrs | undefined },
  fields?: PointFieldsAnswer | null,
): string {
  const lines = [
    'OpenLiDARViewer Point Info',
    `Layer: ${info.layer}`,
    `Index: ${info.index}`,
    ...(frame ? framedCoordLines(info, frame.crs) : [`X: ${info.x}`, `Y: ${info.y}`, `Z: ${info.z}`]),
    `Intensity: ${intensityText(info)}`,
    `Classification: ${classificationText(info)}`,
    `RGB: ${rgbText(info)}`,
  ];
  // The extras are listed only when the cloud actually carries them.
  const ret = returnText(info);
  if (ret) lines.push(`Return: ${ret}`);
  const source = pointSourceIdText(info);
  if (source) lines.push(`Point source: ${source}`);
  const gps = gpsTimeText(info);
  if (gps) lines.push(`GPS time: ${gps}`);
  const normal = normalText(info);
  if (normal) lines.push(`Normal: ${normal}`);
  if (fields) lines.push(...fieldLines(fields));
  // Class-scope stamp — last line, present only while a filter is active so
  // the no-filter clipboard payload is unchanged.
  const scope = normalizeScopeStamp(scopeStamp);
  if (scope) lines.push(`Class scope: ${scope}`);
  return lines.join('\n');
}

/** The name of an Extra Bytes field as shown and copied. */
export function fieldName(f: PointField): string {
  return f.validity ? `${f.label} (validity field)` : f.label;
}

/** What the card and the copied text say of the fields that are not listed. */
export function fieldsNotListed({ skipped, reservedAt }: { readonly skipped: number; readonly reservedAt: number | null }): string[] {
  return [
    ...(skipped > 0 ? [`${skipped === 1 ? '1 field is' : `${skipped} fields are`} not listed: not a single value of a known type.`] : []),
    ...(reservedAt !== null ? [`Fields from field ${reservedAt} on are not listed: field ${reservedAt} has a reserved type.`] : []),
  ];
}

/** The copied Extra Bytes lines: one per field and what is not listed, or the reason there are none. */
function fieldLines(answer: PointFieldsAnswer): string[] {
  if ('reason' in answer) return [`Extra Bytes: ${answer.reason}`];
  const lines = [
    ...answer.fields.map((f) => `${fieldName(f)}: ${f.value} (${f.description ? `producer's text: ${f.description}` : 'unit not stated'})`),
    ...fieldsNotListed(answer),
  ];
  return lines.length === 0 ? [] : ['Extra Bytes:', ...lines.map((l) => `  ${l}`)];
}

/** The copied coordinate lines in the CRS's own axes, as the card's World group shows them. */
function framedCoordLines(info: PointInfo, crs: ResolvedCrs | undefined): string[] {
  const l = worldCoordLabels(crs);
  const georef = crs !== undefined && crs.kind !== 'local' && crs.kind !== 'unknown';
  // A resolved name can already carry its code ("UTM 15N (EPSG:6344)").
  const code = typeof crs?.epsg === 'number' && !new RegExp(`\\bEPSG:${crs.epsg}\\b`).test(crs.name) ? ` (EPSG:${crs.epsg})` : '';
  return [
    ...(georef ? [`CRS: ${crs.name}${code}`] : []),
    `${l.x}: ${info.x}${l.xUnit}`,
    `${l.y}: ${info.y}${l.yUnit}`,
    `${heightRowLabel(crs)}: ${info.z}${l.zUnit}`,
  ];
}

/** JSON-friendly object form of a picked point. */
export interface PointInfoJson {
  layer: string;
  index: number;
  x: number;
  y: number;
  z: number;
  intensity: number | null;
  classification: string | null;
  rgb: [number, number, number] | null;
  /** LAS extras — present only when the cloud carries them. */
  returnNumber?: number;
  returnCount?: number;
  pointSourceId?: number;
  gpsTime?: number;
  normal?: [number, number, number];
  /** Extra Bytes fields read from the stored record; values are text, so 64-bit integers keep every digit. */
  extraBytes?: { name: string; value: string; producerText?: string; validityField?: true }[];
  /**
   * Active class-filter scope stamp — e.g.
   * `"Ground + Building · 2 of 5 classes"`. Present ONLY while a class filter
   * is active, so an unfiltered point's JSON keeps exactly its prior shape
   * (and key set). Lets a downstream consumer of the copied JSON know the
   * point was inspected under a class filter.
   */
  classScope?: string;
}

/**
 * Build the JSON-friendly object form — classification as its name. When a
 * class filter is active the caller passes the scope stamp, which is added as
 * a `classScope` field. With no stamp (full / unfiltered view) the returned
 * object's key set and values are byte-identical to the pre-feature shape.
 */
export function pointInfoJson(
  info: PointInfo,
  scopeStamp?: ClassScopeStamp,
  fields?: PointFieldsAnswer | null,
): PointInfoJson {
  const json: PointInfoJson = {
    layer: info.layer,
    index: info.index,
    x: info.x,
    y: info.y,
    z: info.z,
    intensity: info.intensity,
    classification:
      info.classification === null ? null : classificationLabel(info.classification, info.pointFormat),
    rgb: info.rgb,
  };
  // Optional LAS extras are added only when present, so a non-LAS cloud's
  // JSON stays exactly the shape.
  if (info.returnNumber !== undefined) json.returnNumber = info.returnNumber;
  if (info.returnCount !== undefined) json.returnCount = info.returnCount;
  if (info.pointSourceId !== undefined) json.pointSourceId = info.pointSourceId;
  if (info.gpsTime !== undefined) json.gpsTime = info.gpsTime;
  if (info.normal) json.normal = info.normal;
  if (fields && 'fields' in fields && fields.fields.length > 0) {
    json.extraBytes = fields.fields.map((f) => ({
      name: f.label, value: f.value,
      ...(f.description ? { producerText: f.description } : {}),
      ...(f.validity ? { validityField: true as const } : {}),
    }));
  }
  // Class-scope stamp — added only while a filter is active.
  const scope = normalizeScopeStamp(scopeStamp);
  if (scope) json.classScope = scope;
  return json;
}
