/**
 * kmlActions.ts: the Products lane's two KML exports, lifted out of
 * `main.ts`.
 *
 * Both write KML, both place local render-space coordinates through the same
 * resolved-CRS transform, and both must REFUSE rather than approximate when
 * that transform does not exist. Keeping them together (and out of the shell)
 * means the readiness rule and the export path for each product sit next to each
 * other, so a button cannot say "ready" for a reason the exporter does not
 * actually honour.
 *
 * They differ in what they claim, which is why they gate differently:
 *
 *   - The SITE file publishes annotations, measurements, saved views and the
 *     scan outline, so it needs at least one of those that it can place.
 *   - The SCAN AREA file publishes only the outline of the capture, so it needs
 *     nothing placed. It does need a coordinate system the user has confirmed,
 *     because a polygon in lon/lat is a claim about where on Earth the scan is;
 *     `footprintCrsRefusal` owns that judgement and supplies the wording. It
 *     also needs the extent's own two axes to BE the horizontal plane, which
 *     only holds for a Z-up frame — `footprintUpAxisRefusal` owns that half.
 *
 * The shell's running state arrives through {@link KmlActionDeps}, accessors
 * rather than snapshots, the same seam `reportExport.ts` uses. The heavy KML
 * serialiser is a lazy loader so this module stays off the boot graph.
 */

import { creditText, sourceCreditsOf } from '../model/sourceCredit';
import { activeScanPositionSteps, float32SourceOf } from './measurementPositionSteps';
import {
  resolveLocalToLonLat,
  LonLatConversionError,
  type LocalToLonLatSourceZ,
} from '../export/lonLatMapper';
import {
  footprintCrsRefusal,
  footprintConvexHullRing,
  footprintLonLatRing,
  footprintRectangleRing,
  lonLatUpAxisRefusal,
  footprintUpAxisRefusal,
  ScanFootprintError,
  type FootprintExtent,
  type FootprintExtentBasis,
} from '../export/scanFootprint';
import type { KmlExportInput, KmlSiteOutline, KmlViewpoint } from '../export/kmlExport';
import type { GeoExportContext } from './reportExport';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { mercatorGridOfCrs } from '../geo/CrsValidation';
import { groundMetresPermitted, spatialContextFrom, type SpatialUpAxis } from '../geo/SpatialContext';
import type { SessionLayerRecord } from '../io/sessionFrame';
import type { Annotation } from '../render/annotate/types';
import type { Measurement, Vec3 } from '../render/measure/types';
import type { loadKmlExport } from '../lazyChunks';
import type { StoredView } from './appContext';
import { waitForExportSource } from './exportSourceWait';
import type { DigestProgressUi } from './sessionSourceGate';
import { annotationsOwnedByActive, measurementsOwnedByActive, type OwnershipView } from './measurementOwnership';
import { sameSource, viewCamera, type OpenScans } from './sessionViewFrame';

/** Whether a product can be exported right now, and why not when it cannot. */
export interface KmlActionStatus {
  readonly ready: boolean;
  readonly reason: string;
}

/**
 * The scan's horizontal extent plus a plain-language note on where it came
 * from. The note travels into the file: for a streaming scan the extent is the
 * DECLARED header extent, which can be wider than the points downloaded so far,
 * and a reader deserves to know which of the two they are holding.
 *
 * `upAxis` travels with it because the extent is read off local X/Y, and X/Y is
 * the horizontal plane only in a Z-up frame. A reading with no stated axis is a
 * reading nobody can check, so the field is required rather than optional and
 * `'unknown'` is a real answer the gate refuses — see `footprintUpAxisRefusal`.
 */
export interface ScanExtentReading {
  readonly extent: FootprintExtent;
  readonly basis: FootprintExtentBasis;
  readonly upAxis: SpatialUpAxis;
}

/** The shell state both exports read, as accessors evaluated at call time. */
export interface KmlActionDeps {
  /** False until the lazily-loaded Viewer chunk is in place. */
  readonly hasViewer: () => boolean;
  /** Origin + CRS label + name for the active scan, static or streaming. */
  readonly geo: () => GeoExportContext;
  /** The resolved CRS for the active scan, or null. */
  readonly crsCurrent: () => ResolvedCrs | null;
  /** Placed annotations, in LOCAL render space. */
  readonly annotations: () => readonly Annotation[];
  /** Placed measurements, in LOCAL render space. */
  readonly measurements: () => readonly Measurement[];
  /**
   * Open static layers. The site file places every feature through the active
   * scan's origin, so it is written only while one scan is open.
   */
  readonly layerCount?: () => number;
  /**
   * The active layer's placement offset into the project frame, or null when
   * unplaced. Features, measurements and views are in scene coordinates; a
   * placed layer's scene is its file frame shifted by this offset.
   */
  readonly sceneOffset?: () => readonly [number, number, number] | null;
  /** The active static cloud and the open streamed source, read for the step their files store coordinates at. */
  readonly sourceScan?: () => Parameters<typeof float32SourceOf>;
  /** Saved camera views, in LOCAL render space, and those made on another scan ({@link siteViewpoints}). */
  readonly viewpoints: () => readonly (KmlViewpoint | ViewElsewhere)[];
  /** World up vector for the measurement metrics. */
  readonly worldUp: () => Vec3;
  /** Render-units to metres for the measurement metrics. */
  readonly unitToMetres: () => number;
  /**
   * The resolved up-axis of the active scan. Read independently of
   * {@link scanExtent} because the site KML places features without needing an
   * extent, yet is built on the same X/Y-is-horizontal assumption.
   */
  readonly upAxis: () => SpatialUpAxis;
  /**
   * True when the active scan's frame is geographic (degrees), from the one
   * spatial context. Measurements then publish only their pure-vertical
   * figures, as the live Measure tool allows.
   */
  readonly isGeographic?: () => boolean;
  /**
   * True when the active frame has no valid local vertical (geocentric,
   * depth-down): `SpatialContext.verticalMetricRefused`. Heights are withheld too.
   */
  readonly verticalRefused?: () => boolean;
  /**
   * The open layers and the active scan, so the site file places only the
   * measurements the active scan owns. Omitted: only a measurement recording
   * no scan is the active scan's.
   */
  readonly measurementOwnership?: () => OwnershipView;
  /** The active scan's horizontal extent in LOCAL space, or null when none. */
  readonly scanExtent: () => ScanExtentReading | null;
  /**
   * The active scan's resident points as an interleaved local `xyz` buffer, for
   * the tighter convex-hull outline — or null when it must fall back to the
   * bounding rectangle. Null for a streaming scan (its resident set is a subset
   * of the declared extent, so its hull would understate the area) and for any
   * non-Z-up frame (already refused upstream). Read at click time only, never
   * during the status check that renders the button.
   */
  readonly scanHullPositions: () => Float32Array | null;
  /** A file name without its extension (the shell's `baseName`). */
  readonly baseName: (name: string) => string;
  /** Write a text file to the user's downloads. */
  readonly downloadText: (filename: string, text: string) => void;
  /** Surface a refusal to the user. */
  readonly setError: (message: string) => void;
  /** Says what a site file that was written leaves out. */
  readonly notify?: (message: string) => void;
  /** The load toast, which shows the wait for the source checksum. Absent: the wait shows nothing. */
  readonly progress?: () => DigestProgressUi;
  /** Lazily import the KML serialiser. */
  readonly loadKmlExport: typeof loadKmlExport;
}

/** The caveat every published product carries, verbatim across the exports. */
const NOT_SURVEY_GRADE =
  'Estimates only: not survey-grade. Validate against ground control where survey-grade accuracy is required.';

/** The unit the file states for its figures, with the reason when they are in source units. */
function kmlUnitLabel(resolved: ResolvedCrs | null, metres: boolean): string {
  if (metres) return 'm';
  const grid = resolved === null ? null : mercatorGridOfCrs(resolved);
  return `source units (${grid === null ? 'scale unverified' : `${grid} grid units are not ground metres`})`;
}

/** True when the resolved CRS is a real-world frame (projected / geographic). */
export function crsIsKnown(resolved: ResolvedCrs | null): boolean {
  return resolved != null && (resolved.kind === 'projected' || resolved.kind === 'geographic');
}

/**
 * Whether the active scan's coordinate system and vertical datum are known, for
 * the Dataset Story and Export readiness rows. Reads the RESOLVED CRS (file
 * declaration, catalogue assertion or user override), so an assignment made in
 * the Coordinate system section shows at once; the file's declaration alone
 * kept a scan the user had georeferenced at "Unknown". Undefined with no scan.
 */
export function georefKnown(resolved: ResolvedCrs | null): {
  readonly crsKnown: boolean | undefined;
  readonly datumKnown: boolean | undefined;
} {
  if (!resolved) return { crsKnown: undefined, datumKnown: undefined };
  return { crsKnown: crsIsKnown(resolved), datumKnown: !!resolved.verticalDatum };
}

/**
 * The scan's bounding rectangle in lon/lat for the site file. An error with the
 * reason when it cannot be placed there, null when the extent is unknown.
 */
function siteOutlineFor(deps: KmlActionDeps, toLonLat: LocalToLonLatSourceZ): KmlSiteOutline | ScanFootprintError | null {
  const reading = deps.scanExtent();
  if (!reading) return null;
  const axisRefusal = footprintUpAxisRefusal(reading.upAxis);
  if (axisRefusal) return new ScanFootprintError(axisRefusal, 'the up axis of the scan is not known to be Z');
  try {
    return { ring: footprintLonLatRing(footprintRectangleRing(reading.extent), toLonLat), basis: reading.basis };
  } catch (err) {
    if (err instanceof ScanFootprintError) return err;
    throw err;
  }
}

/**
 * An annotation the active scan owns, expressed in the scene frame `toLonLat`
 * undoes. A `source-local` owner's coordinates are already in the active
 * scan's file frame (the frame the mapper is built on), so the placement is
 * added back for `toLonLat` to remove; everything else is already scene-frame.
 */
export function inSceneFrame(a: Annotation, d: readonly [number, number, number] | null): Annotation {
  if (!d || a.owner?.frame !== 'source-local') return a;
  const p = a.localPosition;
  return { ...a, localPosition: { x: p.x + d[0], y: p.y + d[1], z: p.z + d[2] } };
}

/**
 * A measurement the active scan owns, in the scene frame `toLonLat` undoes, by
 * the annotation rule above. Points picked through `pickLayers` are scene-frame
 * whatever the owner says, as the measurement file export reads them.
 */
export function measurementInSceneFrame(m: Measurement, d: readonly [number, number, number] | null): Measurement {
  if (!d || m.owner?.frame !== 'source-local' || (m.pickLayers?.length ?? 0) > 0) return m;
  return { ...m, points: m.points.map((p): Vec3 => [p[0] + d[0], p[1] + d[1], p[2] + d[2]]) };
}

/** A saved view the site file leaves out: the scan it was made on, and whether that one is open too, streamed beside the layer. */
export interface ViewElsewhere {
  readonly scan: SessionLayerRecord;
  readonly open: boolean;
}

const isPlaced = (v: KmlViewpoint | ViewElsewhere): v is KmlViewpoint => 'position' in v;

/**
 * The saved views for the site file, which is placed by the open static layer,
 * else by the streamed scan. A view made on another scan is given as that scan.
 * A view that records no scan keeps its camera.
 */
export function siteViewpoints(views: readonly StoredView[], viewer: OpenScans, identity: Parameters<typeof viewCamera>[2]): (KmlViewpoint | ViewElsewhere)[] {
  const layers = viewer.clouds();
  const placing: OpenScans = {
    clouds: () => layers, getCloud: (id) => viewer.getCloud(id), layerProjectOffset: (id) => viewer.layerProjectOffset?.(id) ?? null,
    streamingCloud: layers.length > 0 ? null : viewer.streamingCloud,
  };
  return views.map((v) => {
    const camera = viewCamera(v, placing, identity);
    return camera ? { name: v.name, position: camera.position, target: camera.target } : { scan: v.scan!, open: viewCamera(v, viewer, identity) !== null };
  });
}

/** What the site file says of the saved views it leaves out, or null with none. The records of one file are one scan. */
function viewsLeftOut(views: readonly ViewElsewhere[]): string | null {
  const n = views.length;
  if (n === 0) return null;
  const scans: SessionLayerRecord[] = [];
  for (const { scan } of views) if (!scans.some((s) => s.layerId === scan.layerId || sameSource(s, scan))) scans.push(scan);
  const why = scans.length === 1 ? `made on another scan; open that scan alone to export ${n === 1 ? 'it' : 'them'}`
    : `made on ${views.some((v) => v.open) ? 'other scans' : 'scans that are not open'}; open each one alone to export its views`;
  return `${n} saved view${n === 1 ? '' : 's'} left out of the KML: ${why}.`;
}

/** The one-open-scan rule, read at the button and again at the click. */
const ONE_SCAN = 'Site KML needs one open scan.';

/**
 * Why the site file would have nothing placed in it, or null when it has
 * content: a measurement or an annotation the active scan owns, a saved view
 * made on it, or an outline that can be placed. Withheld work only adds a note,
 * so it does not count. The reason an `outline` has no place is given when
 * there is nothing else.
 */
function siteContentRefusal(deps: KmlActionDeps, outline: ReturnType<typeof siteOutlineFor> = null): string | null {
  const noPlace = outline instanceof ScanFootprintError ? outline.message : null;
  if ((deps.scanExtent() !== null && !noPlace) || deps.viewpoints().some(isPlaced)) return null;
  const view = deps.measurementOwnership ? deps.measurementOwnership() : { layers: [], activeViewerId: null };
  const measurements = deps.measurements();
  const annotations = deps.annotations();
  if (measurementsOwnedByActive(measurements, view).own.length > 0) return null;
  if (annotationsOwnedByActive(annotations, view).own.length > 0) return null;
  if (noPlace) return noPlace;
  return measurements.length + annotations.length > 0
    ? 'Nothing on this scan to place: its measurements and annotations belong to scans that are not active, and it has no measured extent yet.'
    : 'The scan has no measured extent to place yet.';
}

/**
 * Whether the SITE KML can be written, with the reason when it cannot.
 * Resolves origin/CRS for static AND streaming, because a georeferenced streaming scan
 * can place KML too.
 */
export function siteKmlStatus(deps: KmlActionDeps): KmlActionStatus {
  if (!deps.hasViewer()) return { ready: false, reason: 'Open a scan first.' };
  const geo = deps.geo();
  if (geo.name === null) return { ready: false, reason: 'KML needs a loaded, georeferenced scan.' };
  if ((deps.layerCount?.() ?? 1) > 1) return { ready: false, reason: ONE_SCAN };
  const empty = siteContentRefusal(deps);
  if (empty) return { ready: false, reason: empty };
  const resolved = deps.crsCurrent();
  if (!crsIsKnown(resolved)) {
    return {
      ready: false,
      reason: 'KML needs a georeferenced scan (it places features on a lat/lon map).',
    };
  }
  // A known CRS is not enough: the placement also assumes X/Y is the ground
  // plane. The footprint export has always refused a Y-up scan for this reason;
  // the site KML converts the same way and must refuse on the same ground. It
  // comes first: the mapper would read a height as a northing.
  const axisRefusal = lonLatUpAxisRefusal(deps.upAxis());
  if (axisRefusal) return { ready: false, reason: axisRefusal };
  // The mapper's own refusal: an unsupported CRS, or a datum such as NAD27 that
  // needs a transformation OLV does not apply.
  const mapper = resolveLocalToLonLat(resolved, geo.origin, deps.scanExtent()?.extent);
  if (!mapper.ok) return { ready: false, reason: mapper.reason };
  // The extent counted as content above, but only the mapper can tell whether it can be placed.
  const unplaced = siteContentRefusal(deps, siteOutlineFor(deps, mapper.map));
  return { ready: unplaced === null, reason: unplaced ?? '' };
}

/** Write the site KML: annotations, measurements, saved views and the scan outline. */
export async function exportSiteKml(deps: KmlActionDeps): Promise<void> {
  if (!deps.hasViewer()) return;
  const geo = deps.geo();
  const crs = deps.crsCurrent();
  const mapper = resolveLocalToLonLat(crs, geo.origin, deps.scanExtent()?.extent);
  if (!mapper.ok) {
    // Gated by siteKmlStatus; the CRS can still change before the click.
    deps.setError(`KML export stopped. ${mapper.reason}`);
    return;
  }
  // The mapper is built on the file origin; scene points first undo a placement.
  const d = deps.sceneOffset?.() ?? null;
  const toLonLat: LocalToLonLatSourceZ = d
    ? Object.assign((p: readonly [number, number, number]) => mapper.map([p[0] - d[0], p[1] - d[1], p[2] - d[2]]), { datumCaveat: mapper.map.datumCaveat })
    : mapper.map;
  // Re-checked here, not just in the status: the status renders the button, and
  // the axis can resolve differently by the time it is clicked.
  const axisRefusal = lonLatUpAxisRefusal(deps.upAxis());
  if (axisRefusal) {
    deps.setError(axisRefusal);
    return;
  }
  // The outline takes the unshifted mapper: the extent is in the file's own
  // frame.
  const outline = siteOutlineFor(deps, mapper.map);
  // The scan count and the content are re-checked for the same reason: a scan
  // opened, or work moved off this scan, after the button enabled.
  const refusal = (deps.layerCount?.() ?? 1) > 1 ? ONE_SCAN : siteContentRefusal(deps, outline);
  if (refusal) {
    deps.setError(`KML export stopped. ${refusal}`);
    return;
  }
  // Every input is read BEFORE the serialiser import. The origin and CRS above
  // were already captured pre-await while the features, up vector and unit scale
  // were read after it, so a placement made (or a scan opened) during the import
  // produced a file mixing one moment's frame with another's contents. One
  // reading of the session, then the load.
  // Every feature is placed through the ACTIVE scan's origin, mapper and
  // units, so a measurement taken on any other scan (or one whose scan is
  // closed or unrecorded) is withheld and the document says why.
  const view = deps.measurementOwnership ? deps.measurementOwnership() : { layers: [], activeViewerId: null };
  const owned = measurementsOwnedByActive(deps.measurements(), view);
  // Annotations by the same rule: one placed on another scan, a closed one, or
  // one whose owner cannot be resolved is withheld rather than placed at the
  // active scan's lon/lat for coordinates it never had there.
  const notes = annotationsOwnedByActive(deps.annotations(), view);
  const views = deps.viewpoints();
  // Deep copies: the controllers hand out their live arrays and objects, so a
  // note added or a vertex dragged during the import would otherwise reach it.
  // The step is read from each measurement as its scan holds it, before the
  // copy below is moved into the scene frame.
  const stepsOf = activeScanPositionSteps(deps.sceneOffset?.() ?? null, deps.sourceScan ? float32SourceOf(...deps.sourceScan()) : null);
  const stepsById = new Map(owned.own.map((m) => [m.id, stepsOf(m)]));
  const unitsVerified = groundMetresPermitted(spatialContextFrom(crs));
  const input: KmlExportInput = {
    positionSteps: (m) => stepsById.get(m.id) ?? null,
    annotations: notes.own.map((a) => inSceneFrame(structuredClone(a), d)),
    measurements: owned.own.map((m) => measurementInSceneFrame(structuredClone(m), d)),
    withheldMeasurements: owned.withheld,
    withheldAnnotations: notes.withheld,
    withheldViews: viewsLeftOut(views.filter((v): v is ViewElsewhere => !isPlaced(v))),
    withheldOutline: outline instanceof ScanFootprintError ? `Scan outline left out of the KML: ${outline.brief}.` : null,
    // Saved views become <LookAt> placemarks in the same LOCAL render frame as
    // the measurements, so the injected transform places them correctly.
    viewpoints: views.filter(isPlaced),
    crsName: geo.crsName ?? crs?.name ?? null,
    // The label follows the RESOLVED frame rather than asserting metres. A
    // projected frame with a known unit converts; a local or unknown-unit scan
    // has an inert factor of 1, and an angular frame has no scalar factor at
    // all, so neither may be published as metres in a file a reader will take
    // at face value. The rule is the one the GeoJSON and the CSV follow, so a
    // Web Mercator grid gives its figures in source units in all three.
    unitsVerified,
    unitLabel: kmlUnitLabel(crs, unitsVerified),
    up: deps.worldUp(),
    unitToMetres: deps.unitToMetres(),
    // The RESOLVED vertical unit, not the measurement controller's. That one
    // falls back to the horizontal factor when the CRS declares no vertical
    // unit of its own: harmless for on-screen measurement, wrong for a
    // published file, where it would let a foot-based scan look metric and be
    // stamped as absolute metres above sea level.
    verticalUnitToMetres: crs?.verticalUnitToMetres,
    // Drives the geometry's altitudeMode: absolute only for a declared metric
    // vertical datum, otherwise clamped with the reason stated.
    verticalDatum: crs?.verticalDatum ?? null,
    // A degree frame: measurements the live tool refuses publish no
    // grade, angle or length.
    geographic: deps.isGeographic?.() ?? false,
    verticalRefused: deps.verticalRefused?.() ?? false,
    // A declared vertical unit that cannot be read, from the same resolved CRS
    // as the factor above: no height leaves as metres.
    verticalScaleInvalid: spatialContextFrom(crs).verticalScaleState === 'invalid',
    toLonLat,
    notSurveyGradeNote: NOT_SURVEY_GRADE,
    siteOutline: outline instanceof ScanFootprintError ? null : outline,
    provenance: {
      generatedAt: new Date().toISOString(),
      source: geo.name ? deps.baseName(geo.name) : null,
      crsName: geo.crsName ?? crs?.name ?? null,
      interpretation: geo.interpretation,
      crs,
    },
  };
  const stem = geo.name ? deps.baseName(geo.name) : 'site';
  const { buildKml, KmlCoordinateError, resolveExportDigests } = await deps.loadKmlExport();
  const source = await waitForExportSource(geo.source, deps.progress?.(), { kind: 'kml', say: deps.notify });
  if (!source) return;
  const digests = await resolveExportDigests(geo.source, crs, undefined, undefined, source.digest);
  let text: string;
  try {
    text = buildKml(input, digests);
  } catch (err) {
    // Every KML coordinate is geographic by specification, so one unconvertible
    // point makes the whole file wrong. Decline it. Both refusals mean the same
    // thing to the user: something in this scan has no honest place on a map.
    // The mapper raises the first when a point leaves the projection's domain;
    // the exporter raises the second when a value reaches it that is not a real
    // geographic position.
    if (err instanceof LonLatConversionError || err instanceof KmlCoordinateError) {
      deps.setError(
        `KML export stopped: a point could not be placed in longitude/latitude. ${err.message}`,
      );
      return;
    }
    throw err;
  }
  deps.downloadText(`${stem}.kml`, text);
  const leftOut = [input.withheldMeasurements, input.withheldAnnotations, input.withheldViews, input.withheldOutline].filter(Boolean).join(' ');
  if (leftOut) deps.notify?.(leftOut);
}

/**
 * Whether the SCAN AREA polygon can be written, with the reason when it cannot.
 *
 * The CRS gate is the strict one and it speaks for itself: `footprintCrsRefusal`
 * returns the sentence the user reads, so the button's disabled reason and the
 * export's refusal message are the same words from the same rule.
 */
export function scanFootprintStatus(deps: KmlActionDeps): KmlActionStatus {
  if (!deps.hasViewer()) return { ready: false, reason: 'Open a scan first.' };
  const geo = deps.geo();
  if (geo.name === null) return { ready: false, reason: 'Open a scan first.' };
  const refusal = footprintCrsRefusal(deps.crsCurrent());
  if (refusal) return { ready: false, reason: refusal };
  const reading = deps.scanExtent();
  // The frame the extent was measured in, checked at the button for the same
  // reason the CRS is: a disabled control that states the real obstacle is
  // better than an enabled one that fails at the click. It comes before the
  // mapper, which would read a height as a northing.
  const axisRefusal = reading && footprintUpAxisRefusal(reading.upAxis);
  if (axisRefusal) return { ready: false, reason: axisRefusal };
  const mapper = resolveLocalToLonLat(deps.crsCurrent(), geo.origin, reading?.extent);
  if (!mapper.ok) return { ready: false, reason: mapper.reason };
  if (!reading) {
    return { ready: false, reason: 'The scan has no measured extent to outline yet.' };
  }
  return { ready: true, reason: '' };
}

/** Write the scanned area as a KML polygon (bounding rectangle, WGS84). */
export async function exportScanFootprintKml(deps: KmlActionDeps): Promise<void> {
  if (!deps.hasViewer()) return;
  const geo = deps.geo();
  const crs = deps.crsCurrent();
  const stem = geo.name ? deps.baseName(geo.name) : 'scan';
  // Re-checked here, not just at the button: the CRS can be overridden between
  // the render that enabled the control and the click that uses it.
  const refusal = footprintCrsRefusal(crs);
  if (refusal) {
    deps.setError(`Scan area export stopped. ${refusal}`);
    return;
  }
  const reading = deps.scanExtent();
  if (!reading) {
    deps.setError('Scan area export stopped. The scan has no measured extent to outline yet.');
    return;
  }
  // Re-checked here for the same reason the CRS gate is: the active scan can
  // change between the render that enabled the control and the click that uses
  // it, and a Y-up scan's X/Y rectangle is exactly the kind of wrong answer
  // that still looks right in KML viewers.
  const axisRefusal = footprintUpAxisRefusal(reading.upAxis);
  if (axisRefusal) {
    deps.setError(`Scan area export stopped. ${axisRefusal}`);
    return;
  }
  // Prefer the true outline (convex hull of the resident points) when the scan
  // can back one; fall back to the extent's bounding rectangle otherwise. A
  // degenerate hull (too few points, collinear) throws ScanFootprintError, which
  // the shared catch below turns into a refusal — it does NOT silently drop to
  // the rectangle, because a scan whose points enclose no area has no honest
  // outline of either shape.
  //
  // Read BEFORE the loader await, with the CRS, origin and extent it belongs
  // to. It was read after, so a scan swap during the lazy import produced a
  // polygon from B's points labelled with A's CRS and extent — the sibling site
  // export already captures its whole input before loading the serializer.
  const hullPositions = deps.scanHullPositions();
  const { buildFootprintKml, KmlCoordinateError } = await deps.loadKmlExport();
  let text: string;
  try {
    const localRing = hullPositions
      ? footprintConvexHullRing(hullPositions)
      : footprintRectangleRing(reading.extent);
    const mapper = resolveLocalToLonLat(crs, geo.origin, reading.extent);
    if (!mapper.ok) throw new ScanFootprintError(mapper.reason);
    const toLonLat = mapper.map;
    text = buildFootprintKml({
      name: stem,
      ring: footprintLonLatRing(localRing, toLonLat),
      datumCaveat: mapper.datumCaveat,
      crsName: geo.crsName ?? crs?.name ?? null,
      extentBasis: reading.basis,
      shape: hullPositions ? 'point-cloud outline' : 'bounding rectangle',
      notSurveyGradeNote: NOT_SURVEY_GRADE,
      sourceCredit: creditText(sourceCreditsOf(geo.source?.key)),
    });
  } catch (err) {
    // Same contract as the site file: a corner that cannot be placed makes the
    // polygon wrong rather than incomplete, so nothing is written.
    if (
      err instanceof ScanFootprintError
      || err instanceof LonLatConversionError
      || err instanceof KmlCoordinateError
    ) {
      deps.setError(`Scan area export stopped. ${err.message}`);
      return;
    }
    throw err;
  }
  deps.downloadText(`${stem}-scan-area.kml`, text);
}
