/**
 * geojsonContours.ts
 *
 * the cheapest real downstream path. Emits the contour feature
 * model as GeoJSON that GIS software ingest directly. Each
 * single-grade run becomes a LineString Feature carrying its elevation,
 * display grade, provenance, basis, index flag, and confidence, so the
 * recipient can style or filter the uncertain spans rather than trusting one
 * flat line.
 *
 * In the NATIVE writer elevation goes into the coordinate Z (3D positions) AS
 * WELL AS the `elevation` property — a 2D LineString with attribute-only
 * elevation imports flat (every contour at Z=0) in 3D-aware GIS/CAD, which
 * reads as "contours have no elevation". The RFC 7946 writer gates that
 * ordinate on a proven WGS 84 ellipsoidal height and a resolved vertical unit,
 * and converts it to metres, because RFC 7946 defines the third element as
 * exactly that and nothing else.
 *
 * CRS note (honest, documented): RFC 7946 assumes WGS84 lon/lat, but
 * LiDAR contours are in a projected CRS (UTM etc.). We emit the
 * coordinates in their native projected CRS and include the legacy
 * top-level `crs` member (the pre-RFC GeoJSON convention GIS software still
 * reads) so the file is georeferenced in practice. When the CRS is
 * unknown we omit the member and the model warning explains the file is
 * not georeferenced.
 *
 * Pure data: no DOM, no three.js, no I/O. Returns a string / object.
 */

import {
  contourBasis,
  featureEvidence,
  modelLengthShares,
  modelVerticalReference,
  type ContourFeatureModel,
} from './contourFeatureModel';
import { serializeProvenance } from './contourSegmentEvidence';
import { contourShapeStyleLabel } from './contourShapeStyle';
import { provenanceJson, type ExportProvenance } from '../export/exportProvenance';
import { NOT_SURVEY_GRADE_NOTE } from '../export/exportNotes';
import { crsUrn as sharedCrsUrn } from '../../export/crsIdentifier';
import { verticalUnitLabel } from '../../units/units';

/**
 * The short unit labels spelled out for a GeoJSON property, where the name is
 * read by a person or a downstream schema rather than squeezed into a UI. The
 * 'units' case keeps its unknown meaning: an unresolved factor is not metre.
 */
const ELEVATION_UNIT_NAME = {
  m: 'metre',
  ft: 'foot',
  units: 'unknown',
} as const;



/**
 * Build the GeoJSON object (foreign members included for provenance). When the
 * unified {@link ExportProvenance} is supplied, its structured fields are merged
 * into the top-level `metadata` member (the superset) WITHOUT clobbering the
 * model-derived keys already there — so the existing `contourStyle`, `warnings`,
 * `verticalDatum` etc. are preserved and the file gains the same provenance every
 * other export carries (CRS, datum, export readiness, software + metric version,
 * accuracy, generation date).
 */
export function toGeoJSON(
  model: ContourFeatureModel,
  provenance?: ExportProvenance,
): Record<string, unknown> {
  const features = model.features.map((f) => ({
    type: 'Feature',
    properties: {
      interval: model.intervalM,
      elevation: f.value,
      // `grade` is the DISPLAY grade (presentation), retained for compatibility.
      grade: f.grade,
      // `provenance` is the REAL source evidence (measured/interpolated/mixed),
      // or 'unavailable' — never reconstructed from the display grade. It
      // replaces the former `evidenceGrade`, which fabricated provenance from
      // stroke style.
      provenance: serializeProvenance(featureEvidence(f)),
      // What the run stands on, grade and provenance read together:
      // measured | sparse | interpolated | gap | unavailable. A dashed run is
      // `sparse` on measured cells and `interpolated` on cells touching
      // interpolated ground. `provenance` above is the union over the run's
      // vertices, so a sparse run ending where interpolated ground begins
      // reads `mixed` there.
      basis: contourBasis(f),
      index: f.isIndex,
      // A display score that pools measured and interpolated cells along the
      // run, named so it cannot be read as one confidence or a probability.
      presentationSupport: Math.round(f.meanConfidence),
      coverageMode: model.coverageMode,
    },
    geometry: {
      type: 'LineString',
      // 3D positions: elevation rides in the coordinate Z (RFC 7946's optional
      // third element), NOT only in the `elevation` property. A 2D LineString
      // with attribute-only elevation imports flat (every contour at Z=0) in
      // 3D-aware GIS/CAD — "contours have no elevation". The property is kept
      // for attribute-driven styling/labelling; the Z carries the real height.
      coordinates: f.coordinates.map(([x, y]) => [x, y, f.value]),
    },
  }));

  const shares = modelLengthShares(model);
  const fraction = (v: number): number | null => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);
  // Foreign members carry honest provenance into the file itself.
  // The levels are in the SOURCE vertical unit. `interval` carries that value
  // beside `intervalUnit`; `intervalM` is metres, or null when the unit never
  // resolved, so a key named for metres never holds feet.
  const vf = model.verticalUnitToMetres;
  const metresPerUnit = vf != null && Number.isFinite(vf) && vf > 0 ? vf : null;
  const inMetres = (v: number): number | null => (metresPerUnit == null ? null : v * metresPerUnit);
  const metadata: Record<string, unknown> = {
      interval: model.intervalM,
      intervalUnit: metresPerUnit == null ? 'unknown' : verticalUnitLabel(metresPerUnit),
      intervalM: inMetres(model.intervalM),
      // Present only when the emitted levels were thinned off the requested
      // interval; `interval` above always describes the levels in this file.
      ...(model.requestedIntervalM != null && model.requestedIntervalM !== model.intervalM
        ? { requestedInterval: model.requestedIntervalM, requestedIntervalM: inMetres(model.requestedIntervalM) }
        : {}),
      verticalDatum: model.verticalDatum,
      coverageMode: model.coverageMode,
      // Honest record of the shape transform applied to the geometry. When the
      // style is not 'crisp' the lines have been smoothed/generalized (within
      // the confidence gate — gaps are never bridged), so a downstream GIS knows
      // these are not the raw marching-squares vertices.
      contourStyle: model.contourStyle,
      contourStyleLabel: contourShapeStyleLabel(model.contourStyle),
      geometryNote:
        model.contourStyle === 'crisp'
          ? 'Geometry is the raw marching-squares vertices (no smoothing or simplification).'
          : `Geometry is smoothed/generalized (style: ${contourShapeStyleLabel(model.contourStyle)}); low-confidence and gap vertices are preserved exactly.`,
      interpolatedFraction: fraction(model.interpolatedFraction),
      interpolatedLengthFraction: fraction(shares.interpolated),
      sparseLengthFraction: fraction(shares.sparse),
      gapLengthFraction: fraction(shares.gap),
      lengthFractionNote:
        'Shares are by contour length. interpolatedFraction is everything below the solid threshold ' +
        '(sparse ground, interpolated and gap together) and is kept for compatibility.',
      warnings: model.warnings,
      // The one canonical wording, shared with the text stamp every DXF / SVG /
      // README / PDF carries. A single claim in two strings, split by artifact
      // format, is a claim a reader cannot match across the deliverable set.
      notSurveyGrade: NOT_SURVEY_GRADE_NOTE,
  };

  // Merge the unified provenance as the metadata superset. Existing model-derived
  // keys win (so nothing regresses — contourStyle, verticalDatum stay exactly as
  // before); the provenance only ADDS the fields the file lacked (software +
  // version, CRS, export readiness, accuracy, generation date …).
  //
  // `warnings` is the exception, and it has to be. Model-derived keys winning
  // meant a run whose provenance carried a warning shipped a GeoJSON declaring
  // an empty warning list, while every text stamp of the same run printed it —
  // a caveat lost at the file boundary. The file carries the UNION instead: no
  // warning present in either source is absent from the artifact. Order is
  // model-first then provenance-first-seen, de-duplicated, which is stable for
  // a given run — these artifacts are hashed, so an unstable order would make
  // one run fingerprint two ways.
  if (provenance) {
    const pj = provenanceJson(provenance);
    for (const [k, v] of Object.entries(pj)) {
      if (!(k in metadata)) metadata[k] = v;
    }
    metadata.warnings = [...new Set([...(model.warnings ?? []), ...provenance.warnings])];
  }

  const obj: Record<string, unknown> = {
    type: 'FeatureCollection',
    name: 'contours',
    metadata,
    features,
  };
  // FRAME CONTRACT: the CRS stamp asserts the coordinates are IN that CRS
  // frame. The caller (serializeContours) is responsible for shifting a
  // local-frame model into the world frame first — or for nulling `crs`
  // when no world origin is known — so this writer never georeferences
  // recentred local coordinates.
  // The name must be a resolvable IDENTIFIER. `model.crs` is the parser's
  // DISPLAY label, and a reader that cannot resolve it falls back to the RFC
  // default of WGS84 — placing projected contours in the ocean rather than
  // failing. When no code can be recovered the member is omitted, which makes a
  // reader ask instead of quietly assuming. The measurement exporter already
  // works this way; this writer kept a pass-through that defeated it.
  const urn = model.crs ? sharedCrsUrn(model.crs) : null;
  if (urn) {
    obj.crs = { type: 'name', properties: { name: urn } };
  }
  return obj;
}

/** Serialise the model to a GeoJSON string. */
export function geojsonString(
  model: ContourFeatureModel,
  pretty = true,
  provenance?: ExportProvenance,
): string {
  return JSON.stringify(toGeoJSON(model, provenance), null, pretty ? 2 : 0);
}

/**
 * Whether the model's heights ARE WGS 84 ellipsoidal height — the only thing
 * RFC 7946 allows in a position's third element.
 *
 * This no longer keeps its own datum allow-list. It reads the vertical
 * reference the model was built with, which is the same classification the
 * SpatialContext carries, so the contour file, the scan report, the measure
 * tool and the inspector cannot disagree about what a datum is. The narrowness
 * is preserved by that classifier: only EPSG:4979 (WGS 84 3D) resolves to
 * `'ellipsoidal'`, and an unrecognised datum resolves to `'unknown'` rather
 * than being guessed in the permissive direction — which is what puts a
 * contour tens of metres out with nothing in the file to reveal it.
 */
function isWgs84EllipsoidalHeight(model: ContourFeatureModel): boolean {
  return modelVerticalReference(model) === 'ellipsoidal';
}

/** Thrown when a standards-compliant GeoJSON cannot be produced honestly. */
export class GeoJsonFrameError extends Error {
  override name = 'GeoJsonFrameError';
}

/**
 * A point in the source frame → WGS 84 `[lon, lat, elevation]`.
 * Throws (rather than approximating) for a point it cannot convert.
 */
export type ToLonLat = ((p: readonly [number, number, number]) => [number, number, number]) & {
  /** Set when the source datum is not exact WGS 84 (NAD83, ETRS89, GDA, ...); see lonLatMapper. */
  readonly datumCaveat?: string | null;
  /** The same conversion with longitude kept continuous past 180 degrees; see lonLatMapper. */
  readonly continuous?: (p: readonly [number, number, number]) => [number, number, number];
};

type Pos = [number, number, number];

/**
 * Split a line of continuous longitudes at the antimeridian (RFC 7946 section
 * 3.1.9). Each crossing ends one part at +/-180 and starts the next at the
 * opposite sign, with latitude and height interpolated linearly in degrees.
 * Every part is wrapped into -180 to 180. A line that never crosses comes back
 * as one part, unchanged.
 */
export function splitAtAntimeridian(line: readonly Pos[]): Pos[][] {
  // Which 360-degree turn a longitude sits in; +180 belongs to turn 0.
  const turn = (lon: number): number => Math.ceil((lon - 180) / 360);
  const k0 = line.length > 0 ? turn(line[0][0]) : 0;
  if (line.every((q) => turn(q[0]) === k0)) return [line.map((q): Pos => [q[0] - 360 * k0, q[1], q[2]])];
  const parts: Pos[][] = [];
  let cur: Pos[] = [];
  const push = (q: Pos): void => {
    const last = cur[cur.length - 1];
    if (!last || last[0] !== q[0] || last[1] !== q[1]) cur.push(q);
  };
  for (let i = 0; i < line.length; i++) {
    const b = line[i];
    const kb = turn(b[0]);
    if (i > 0) {
      const a = line[i - 1];
      const ka = turn(a[0]);
      // One boundary per step between turns; a contour step never spans more.
      for (let k = ka; k !== kb; k += kb > ka ? 1 : -1) {
        const east = kb > ka;
        const edge = 180 + 360 * (east ? k : k - 1);
        const t = (edge - a[0]) / (b[0] - a[0]);
        const lat = a[1] + t * (b[1] - a[1]);
        const z = a[2] + t * (b[2] - a[2]);
        push([east ? 180 : -180, lat, z]);
        if (cur.length >= 2) parts.push(cur);
        cur = [[east ? -180 : 180, lat, z]];
      }
    }
    push([b[0] - 360 * kb, b[1], b[2]]);
  }
  if (cur.length >= 2) parts.push(cur);
  return parts;
}

/**
 * Build an RFC 7946 GeoJSON: WGS 84 longitude/latitude, and NO `crs` member.
 *
 * The native writer above emits projected coordinates and declares them with
 * the pre-RFC top-level `crs` member. RFC 7946 requires WGS 84 lon/lat and
 * REMOVED that member, so a compliant reader discards the only thing naming
 * the frame and then reads an easting of 517,047 as a longitude — it does not
 * error, it just puts the data somewhere impossible. Since the member cannot
 * carry the source frame any more, the source CRS is recorded in `metadata`
 * instead, where it is provenance rather than a positioning instruction.
 */
export function toGeoJSONWgs84(
  model: ContourFeatureModel,
  toLonLat: ToLonLat,
  provenance?: ExportProvenance,
): Record<string, unknown> {
  const obj = toGeoJSON(model, provenance);
  // The frame is degrees now, so the projected stamp would be a lie.
  delete obj.crs;
  const metadata = { ...(obj.metadata as Record<string, unknown>) };
  metadata.sourceCrs = model.crs ?? null;
  // A NAD83 or null-shift (ETRS89, GDA, NZGD2000, RGF93) source is placed
  // without a datum transformation, so the frame is
  // NOT stated as plain WGS 84: the sentence names the approximation and the
  // caveat travels as its own member for readers that keep only metadata keys.
  const datumCaveat = toLonLat.datumCaveat ?? null;
  metadata.coordinateFrame = datumCaveat
    ? 'Longitude/latitude in RFC 7946 positions, computed from the source CRS named in sourceCrs '
      + 'WITHOUT a datum transformation to WGS 84, so positions are approximate; datumCaveat states by how much. '
      + 'The native projected coordinates ship in the companion source-CRS file.'
    : 'WGS 84 longitude/latitude (RFC 7946). Reprojected from the source CRS named in sourceCrs; '
      + 'the native projected coordinates ship in the companion source-CRS file.';
  if (datumCaveat) metadata.datumCaveat = datumCaveat;
  obj.metadata = metadata;

  // RFC 7946 §3.1.1 defines the third position element as height in metres
  // above the WGS 84 ellipsoid. A contour elevation is almost never that: it
  // is an orthometric height on a local vertical datum, sometimes in feet,
  // often on no declared datum at all. Writing it there tells every reader it
  // IS ellipsoidal metres and nothing in the file says otherwise, so a 65 m
  // orthometric contour quietly becomes a 65 m ellipsoidal one — tens of
  // metres from where it belongs. The ordinate is written only when the
  // vertical reference is proven to be WGS 84 ellipsoidal height; otherwise
  // the geometry is 2D and the elevation survives as a property that states
  // its own unit and reference, which cannot be mistaken for a coordinate.
  //
  // §3.1.1 also fixes that element's UNIT as metres. The source elevation is in
  // the DTM's own vertical unit, which for a foot vertical CRS is feet, so the
  // ordinate carries the metre equivalent and the source value survives on the
  // `elevation` property beside the unit it is actually in. Writing the raw
  // value there shipped 100 ft as 100 m — a 69 m error stated as a coordinate.
  // The conversion needs a resolved vertical factor; without one the metre
  // value cannot be computed, so the geometry drops to 2D rather than asserting
  // metres about a number of unknown unit.
  const vScale = model.verticalUnitToMetres;
  const metresPerVerticalUnit =
    vScale != null && Number.isFinite(vScale) && vScale > 0 ? vScale : null;
  const ellipsoidal = isWgs84EllipsoidalHeight(model) && metresPerVerticalUnit != null;
  metadata.elevationIn3d = ellipsoidal;
  if (ellipsoidal) {
    metadata.elevationOrdinateUnit = 'metre';
  } else {
    metadata.elevationNote = isWgs84EllipsoidalHeight(model)
      ? 'Geometry is 2D: the source vertical unit could not be resolved, so the height '
        + 'cannot be expressed in the metres RFC 7946 requires in the third position element. '
        + 'Elevations are carried per feature as elevation / elevationUnit / elevationDatum.'
      : 'Geometry is 2D: the source vertical reference is not WGS 84 ellipsoidal height, '
        + 'which is the only thing RFC 7946 permits in the third position element. '
        + 'Elevations are carried per feature as elevation / elevationUnit / elevationDatum.';
  }

  // The elevation PROPERTY stays in the DTM's SOURCE vertical units, so its
  // label comes from the resolved vertical factor. A constant 'metre' here
  // shipped US survey feet as metres — 100 read as 100 m instead of 30.48 m —
  // for the compound CRSs (metre horizontal over a foot height) that take this
  // WGS 84 path. An unresolved factor says so; it does not fall back to metre.
  const elevationUnit =
    metresPerVerticalUnit == null
      ? 'unknown'
      : ELEVATION_UNIT_NAME[verticalUnitLabel(metresPerVerticalUnit)];

  // A projected source can run past 180 degrees (UTM zone 60 or 1). The
  // continuous conversion keeps such a line in one piece so it can be split
  // at the antimeridian; the checked conversion would refuse the whole file.
  const convert = toLonLat.continuous ?? toLonLat;
  let splitCount = 0;
  obj.features = (obj.features as Array<Record<string, unknown>>).map((f) => {
    const geom = f.geometry as { type: string; coordinates: number[][] };
    const parts = splitAtAntimeridian(geom.coordinates.map((c) => convert([c[0], c[1], c[2] ?? 0])));
    // `toLonLat` converts the horizontal pair only and hands the source Z
    // straight back (see LocalToLonLatSourceZ), so the metre conversion
    // happens here.
    const out = parts.map((part) =>
      part.map((p) => (ellipsoidal ? [p[0], p[1], p[2] * (metresPerVerticalUnit as number)] : [p[0], p[1]])),
    );
    if (out.length > 1) splitCount++;
    return {
      ...f,
      properties: {
        ...(f.properties as Record<string, unknown>),
        // Stated on every feature, so the height cannot be read without its
        // reference — including when a reader keeps only the properties.
        elevationUnit,
        elevationDatum: model.verticalDatum ?? null,
      },
      geometry: out.length > 1
        ? { type: 'MultiLineString', coordinates: out }
        : { ...geom, coordinates: out[0] ?? [] },
    };
  });
  if (splitCount > 0) {
    metadata.antimeridianNote =
      `${splitCount} line(s) cross 180 degrees longitude and are split there into MultiLineString parts (RFC 7946 section 3.1.9).`;
  }
  return obj;
}

/** Serialise the model as RFC 7946 GeoJSON (WGS 84 degrees). */
export function geojsonStringWgs84(
  model: ContourFeatureModel,
  toLonLat: ToLonLat,
  pretty = true,
  provenance?: ExportProvenance,
): string {
  return JSON.stringify(toGeoJSONWgs84(model, toLonLat, provenance), null, pretty ? 2 : 0);
}
