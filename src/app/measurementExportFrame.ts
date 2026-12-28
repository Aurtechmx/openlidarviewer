/**
 * measurementExportFrame.ts
 *
 * The complete export frame of ONE scan, resolved from that scan itself: origin,
 * resolved CRS (user overrides included), horizontal and vertical unit scales,
 * the geographic flag, the unit-verified flag and the source up-axis.
 *
 * A measurement is placed through the scan it was taken on, so the file's
 * coordinates, units, CRS label, lon/lat mapper and source digests must all come
 * from that scan. Reading any of them from whichever scan happens to be active
 * labels one scan's points with another scan's frame (a UTM 12N measurement
 * exported as UTM 13N while the 13N scan is active), with no refusal.
 *
 * The decision of whether a set of measurements shares one frame, and the
 * sentence that refuses when it does not, are pure and live here.
 */

import type { GeoExportContext } from './reportExport';
import type { PointCloud } from '../model/PointCloud';
import { ownCodeUnitConflict } from '../convert/epsgUnitConflict';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import type { CrsService } from '../geo/CrsService';
import { datasetIdentity } from '../geo/CrsService';
import { describeVerticalReference } from '../geo/frameCompatibility';
import { layerUpFrameOf } from './layerUpFrames';
import { heightsBorrowUnit } from './measureConfidenceContext';
import { measurementHorizontalIdentity } from '../model/compatibilityFrame';
import { spatialUpAxisOf } from '../geo/frame/layerUpFrame';
import { geoContextForCloud } from './reportExport';
import { groundMetresPermitted, spatialContextFrom, verticalMetresPerUnit, type SpatialContext, type SpatialUpAxis } from '../geo/SpatialContext';
import type { MeasureUnitFrame } from '../render/measure/types';

/** One scan's complete export frame. */
export interface ExportFrame {
  /** Origin, resolved CRS label and name, source key and interpretation of the scan. */
  readonly geo: GeoExportContext;
  readonly unitToMetres: number;
  /**
   * Up-axis factor. With a valid vertical scale it is that scale; with none
   * declared it is the horizontal one (the GeoTIFF default); with an invalid
   * one it is only a drawing factor, and {@link verticalScaleInvalid} is set.
   */
  readonly verticalUnitToMetres: number;
  /**
   * The source declares a vertical unit that cannot be read
   * (`SpatialContext.verticalScaleState === 'invalid'`): every figure that
   * reads Z is withheld, whatever {@link verticalUnitToMetres} holds.
   */
  readonly verticalScaleInvalid: boolean;
  /**
   * Horizontal ground metrics are refused: `SpatialContext.horizontalMetricRefused`
   * (geographic degrees, a Web Mercator grid or a geocentric frame). The same
   * flag the live Measure tool refuses on.
   */
  readonly geographic: boolean;
  /**
   * Vertical metrics are refused: `SpatialContext.verticalMetricRefused`
   * (geocentric, depth-positive-down). The same flag the live tool reads.
   */
  readonly verticalRefused: boolean;
  /** Linear scale known and horizontal metrics permitted: the metre columns are real metres. */
  readonly unitsVerified: boolean;
  readonly upAxis: SpatialUpAxis;
  /** The scan's own classification edit epoch (0 when none), for its class-edit state. */
  readonly classificationEpoch: number;
  /** Identity of the frame for equality: every field a coordinate, unit or label depends on. */
  readonly key: string;
  /** Whether distinct scans can prove their horizontal frames agree by this identity. */
  readonly horizontalIdentityKnown: boolean;
  /** Short label for a refusal sentence: the EPSG code, else the CRS name. */
  readonly label: string;
  /** The vertical datum the scan declares, or `not declared`, for a refusal sentence. */
  readonly verticalDatum: string;
}

/**
 * The frame scalars and permissions of a resolved spatial context. The
 * permissions are the CANONICAL ones the live Measure tool is fed from the same
 * context (`main.ts` hands `horizontalMetricRefused` / `verticalMetricRefused`
 * to the controller): there is no second rule here. A known metre unit alone
 * never authorizes a distance; the frame must also permit horizontal metrics.
 */
export function frameScalars(ctx: SpatialContext): Pick<ExportFrame, 'unitToMetres' | 'verticalUnitToMetres' | 'verticalScaleInvalid' | 'geographic' | 'verticalRefused' | 'unitsVerified'> {
  // An invalid vertical scale draws with the horizontal factor, and is refused
  // through `verticalScaleInvalid`; it is never a metre value.
  const invalid = ctx.verticalScaleState === 'invalid';
  return {
    unitToMetres: ctx.linearUnitToMetres,
    verticalUnitToMetres: (invalid ? undefined : verticalMetresPerUnit(ctx, 'horizontal')) ?? ctx.linearUnitToMetres,
    verticalScaleInvalid: invalid,
    geographic: ctx.horizontalMetricRefused,
    verticalRefused: ctx.verticalMetricRefused,
    unitsVerified: groundMetresPermitted(ctx),
  };
}

/**
 * The live Measure tool's unit frame for a resolved spatial context: the same
 * scalars and permissions as {@link frameScalars}, so a panel row and an
 * exported value of one measurement use one factor. `crsKnown` is the linear
 * unit alone, with a usable factor (the trust grade's scale signal); the grade
 * applies the geographic refusal separately. `wkt` is the resolved CRS's WKT, carried
 * beside the projected EPSG code for true north, and `crs` the resolved record,
 * for the unit the file states beside that code.
 */
export function measureUnitFrameOf(ctx: SpatialContext, wkt?: string | null, crs?: Parameters<typeof ownCodeUnitConflict>[0]): MeasureUnitFrame {
  const s = frameScalars(ctx);
  const unitConflict = ownCodeUnitConflict(crs);
  return {
    unitToMetres: s.unitToMetres,
    verticalUnitToMetres: s.verticalUnitToMetres,
    verticalUnitKnown: verticalMetresPerUnit(ctx, 'none') !== undefined,
    verticalUnitInvalid: s.verticalScaleInvalid,
    ...(heightsBorrowUnit(ctx) ? { verticalUnitBorrowed: true } : {}),
    crsKnown: ctx.linearUnitKnown && Number.isFinite(ctx.linearUnitToMetres) && ctx.linearUnitToMetres > 0,
    geographic: s.geographic,
    verticalRefused: s.verticalRefused,
    projected: ctx.kind === 'projected' && ctx.epsg != null,
    ...(ctx.kind === 'projected' && ctx.epsg != null ? { projectedEpsg: ctx.epsg } : {}),
    ...(ctx.kind === 'projected' && ctx.epsg != null && typeof wkt === 'string' && wkt.trim() !== '' ? { projectedWkt: wkt } : {}),
    ...(ctx.kind === 'projected' && ctx.epsg != null && unitConflict ? { projectedUnitConflict: unitConflict } : {}),
    // The surface heights are measured from, as the datum resolves it; a
    // profile records it. Unknown stays unstated, the frame's absent value.
    ...(ctx.verticalReference !== 'unknown' ? { verticalReference: ctx.verticalReference } : {}),
  };
}

/** A non-active scan's own spatial context: its resolved CRS, a remembered override included. */
export function scanCrsOf(crs: Pick<CrsService, 'resolveFor'>, c: PointCloud): ResolvedCrs {
  return crs.resolveFor({ name: c.name, detected: c.metadata?.crs ?? undefined, source: 'las-vlr', identity: datasetIdentity(c) });
}

/** Build a frame from a scan's geo context, spatial context and resolved up-axis. */
export function exportFrameOf(geo: GeoExportContext, ctx: SpatialContext, upAxis: SpatialUpAxis, classificationEpoch = 0): ExportFrame {
  const scalars = frameScalars(ctx);
  const horizontalId = measurementHorizontalIdentity(geo.crs);
  const key = JSON.stringify([
    ctx.kind, ctx.epsg ?? null, geo.crsName ?? null, ctx.linearUnit, horizontalId,
    scalars.unitToMetres, scalars.verticalUnitToMetres, scalars.verticalScaleInvalid, scalars.geographic, scalars.verticalRefused, scalars.unitsVerified,
    ctx.verticalReference, ctx.verticalDatum ?? null, ctx.verticalEpsg ?? null, upAxis,
  ]);
  const label = ctx.epsg != null ? `EPSG:${ctx.epsg}` : geo.crsName ?? 'no CRS';
  const horizontalIdentityKnown = horizontalId !== null;
  // Without the geoid model, which the key does not compare.
  const verticalDatum = describeVerticalReference({ verticalDatum: ctx.verticalDatum, verticalEpsg: ctx.verticalEpsg });
  return { geo, ...scalars, upAxis, classificationEpoch, key, horizontalIdentityKnown, label, verticalDatum };
}

/** The slice of the app the per-scan frame reads. */
export interface FrameResolverDeps {
  /** Viewer id of the active scan, or null. */
  readonly activeId: () => string | null;
  /** The active scan's geo context (also covers a streaming scan). */
  readonly activeGeo: () => GeoExportContext;
  /** The active scan's spatial context. */
  readonly activeContext: () => SpatialContext;
  /** The active scan's resolved up-axis. */
  readonly activeUpAxis: () => SpatialUpAxis;
  readonly cloud: (viewerId: string) => PointCloud | undefined;
  /** Resolve a scan's own CRS, override included, without making it active. */
  readonly resolveCrs: (cloud: PointCloud) => ResolvedCrs;
  /** Resolved up-axis of a non-active scan from its own format and CRS. */
  readonly upAxisOf: (cloud: PointCloud, resolved: SpatialUpAxis) => SpatialUpAxis;
  /** The geo context of a static cloud under a resolved CRS. */
  readonly geoOf: (cloud: PointCloud, crs: ResolvedCrs | null) => GeoExportContext;
  /** A scan's classification edit epoch. */
  readonly epochOf: (viewerId: string) => number;
}

export interface ExportFrames {
  /** The frame of the scan with this viewer id, or null when it is not open. */
  readonly of: (viewerId: string) => ExportFrame | null;
  /** The active scan's frame. */
  readonly active: () => ExportFrame;
}

export function makeExportFrames(deps: FrameResolverDeps): ExportFrames {
  const activeFrame = (): ExportFrame => exportFrameOf(deps.activeGeo(), deps.activeContext(), deps.activeUpAxis(), deps.activeId() ? deps.epochOf(deps.activeId()!) : 0);
  return {
    active: activeFrame,
    of: (viewerId) => {
      if (deps.activeId() === viewerId) return activeFrame();
      const cloud = deps.cloud(viewerId);
      if (!cloud) return null;
      const crs = deps.resolveCrs(cloud);
      const ctx = spatialContextFrom(crs);
      return exportFrameOf(deps.geoOf(cloud, crs), ctx, deps.upAxisOf(cloud, ctx.upAxis), deps.epochOf(viewerId));
    },
  };
}

/** One scan a set of measurements was taken on. */
export interface OwnerRef {
  readonly viewerId: string;
  readonly name: string;
}

/** The units and up-axis of a frame, for a refusal sentence. */
const unitDetail = (f: ExportFrame): string =>
  `, ${f.unitToMetres} m/unit, vertical ${f.verticalScaleInvalid ? 'unit unreadable' : `${f.verticalUnitToMetres} m/unit`}, ${f.upAxis}-up`;

/**
 * `EPSG:32612`, or the label plus a detail when two frames share a label: the
 * vertical datum when it differs, and the units and up-axis unless the datum
 * alone tells the frames apart.
 */
function describeFrames(groups: readonly { frame: ExportFrame; names: readonly string[] }[]): string[] {
  return groups.map(({ frame: f, names }) => {
    const alike = groups.filter((g) => g.frame.label === f.label).map((g) => g.frame);
    const datum = alike.some((o) => o.verticalDatum !== f.verticalDatum);
    const units = alike.length > 1 && (!datum || alike.some((o) => unitDetail(o) !== unitDetail(f)));
    return `${names.join(', ')} (${f.label}${units ? unitDetail(f) : ''}${datum ? `, vertical datum ${f.verticalDatum}` : ''})`;
  });
}

/** The sentence refusing an export that spans different coordinate frames. */
export function mixedFrameRefusal(groups: readonly { frame: ExportFrame; names: readonly string[] }[]): string {
  const parts = describeFrames(groups);
  const list = parts.length === 2 ? `${parts[0]} and ${parts[1]}` : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `Not exported: measurements on ${list} use different coordinate frames; export one scan's measurements at a time.`;
}

/**
 * The single frame a set of measurements shares, or the refusal. Each entry is
 * the scans one measurement was taken on. This runs only while several scans
 * are open, so an empty entry (a measurement with no recorded owner) has no
 * resolvable owner, and the export is refused rather than borrowing the active
 * scan's frame.
 */
export function resolveOwnerFrame(
  entries: readonly (readonly OwnerRef[])[],
  frames: ExportFrames,
): { frame: ExportFrame; owners: readonly OwnerRef[] } | { refused: string } | { frame: null; owners: readonly [] } {
  const owners = new Map<string, OwnerRef>();
  const groups = new Map<string, { frame: ExportFrame; names: Set<string> }>();
  const add = (frame: ExportFrame, name: string): void => {
    const g = groups.get(frame.key) ?? { frame, names: new Set<string>() };
    g.names.add(name);
    groups.set(frame.key, g);
  };
  let unowned = 0;
  for (const e of entries) {
    if (e.length === 0) {
      unowned++;
      continue;
    }
    for (const o of e) {
      if (owners.has(o.viewerId)) continue;
      const f = frames.of(o.viewerId);
      if (!f) return { refused: `Not exported: the scan "${o.name}" is not open, so its coordinate frame cannot be resolved. Reopen it, then export again.` };
      owners.set(o.viewerId, o);
      add(f, o.name);
    }
  }
  if (unowned > 0) {
    return { refused: `Not exported: ${unowned} of ${entries.length} measurements ${unowned === 1 ? 'has' : 'have'} no record of the scan ${unowned === 1 ? 'it was' : 'they were'} taken on, so ${unowned === 1 ? 'its' : 'their'} units and frame cannot be resolved while several scans are open. Close every scan but the one the measurements were taken on, then export again.` };
  }
  if (owners.size === 0) return { frame: null, owners: [] };
  if (groups.size > 1) {
    return { refused: mixedFrameRefusal([...groups.values()].map((g) => ({ frame: g.frame, names: [...g.names].sort((a, b) => a.localeCompare(b)) }))) };
  }
  const only = [...groups.values()][0]!;
  if (owners.size > 1 && !only.frame.horizontalIdentityKnown) {
    const names = [...only.names].sort((a, b) => a.localeCompare(b)).join(' and ');
    return { refused: `Not exported: the horizontal coordinate systems of ${names} cannot be verified as the same. Export one scan's measurements at a time.` };
  }
  return { frame: only.frame, owners: [...owners.values()] };
}

/** What the running app hands over so any open scan's frame can be resolved. */
export interface AppFrameSource {
  readonly activeId: () => string | null;
  /** The active scan's geo context (also covers a streaming scan). */
  readonly activeGeo: () => GeoExportContext;
  /** The active scan's resolved up-axis. */
  readonly activeUpAxis: () => SpatialUpAxis;
  readonly cloud: (viewerId: string) => PointCloud | undefined;
  /** A scan's classification edit epoch. */
  readonly classificationEpoch: (viewerId: string) => number;
  readonly crs: Pick<CrsService, 'context' | 'resolveFor'>;
}

/** Per-scan frames over the running app: the active scan from the live context, every other scan resolved on its own. */
export function framesOfApp(src: AppFrameSource): ExportFrames {
  return makeExportFrames({
    activeId: src.activeId,
    activeGeo: src.activeGeo,
    activeContext: () => src.crs.context(),
    activeUpAxis: src.activeUpAxis,
    cloud: src.cloud,
    // The scan's OWN resolved CRS, a remembered override included, as the
    // Inspector shows it; never the active scan's.
    resolveCrs: (c) => scanCrsOf(src.crs, c),
    // The scan's own resolved frame (`app/layerUpFrames.ts`): a PLY under a CRS is Z-up.
    upAxisOf: (c) => spatialUpAxisOf(layerUpFrameOf(src.crs, c, false)),
    geoOf: geoContextForCloud,
    epochOf: src.classificationEpoch,
  });
}

/**
 * Metres per source unit for the profile section, or null when there is no
 * valid factor: the linear unit is unknown, the CRS is geographic, where
 * X and Y are degrees and the linear factor does not apply to them, or the
 * frame refuses horizontal ground distances, as a Mercator grid does.
 */
export function profileMetresPerUnit(ctx: SpatialContext): number | null {
  return !ctx.isGeographic && groundMetresPermitted(ctx) ? ctx.linearUnitToMetres : null;
}

/**
 * The profile section's height unit. A declared vertical unit that cannot be
 * read is unknown; an undeclared one is read in a known horizontal unit, and
 * the readouts say so.
 */
export function profileVerticalScale(ctx: SpatialContext): { readonly toMetres: number | null; readonly assumed: boolean } {
  const declared = verticalMetresPerUnit(ctx, 'none');
  if (declared !== undefined) return { toMetres: declared, assumed: false };
  const borrowed = ctx.isGeographic ? undefined : verticalMetresPerUnit(ctx, 'horizontal-when-known');
  return borrowed === undefined ? { toMetres: null, assumed: false } : { toMetres: borrowed, assumed: true };
}

/**
 * Whether the height unit is stated rather than read from the horizontal unit:
 * by the source, or by the user, whose local unit is one unit for every axis.
 */
export function verticalUnitDeclared(ctx: SpatialContext, crs: ResolvedCrs | null): boolean {
  if (verticalMetresPerUnit(ctx, 'none') !== undefined) return true;
  if (ctx.verticalScaleState === 'invalid') return false;
  return crs?.kind === 'local' && crs.source === 'user-override' && ctx.linearUnitKnown;
}
