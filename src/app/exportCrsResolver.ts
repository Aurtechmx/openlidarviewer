/**
 * exportCrsResolver.ts
 *
 * The seam that hands the export adapter a RESOLVED CRS per static cloud, so the
 * ortho georeference (`.prj` / world file) describes the CRS the user actually
 * chose — never the file's rejected declared one (release blocker #2 / pass-5
 * C10). Extracted from the composition root so `main.ts` wires it in one line and
 * the resolution rule is unit-testable without a Viewer.
 *
 * The rule: the ACTIVE scan's definitive resolved CRS is `crsService.current()`
 * (the override, when the user set one). Any other visible cloud resolves its own
 * declared CRS via `resolveFor`: a global override applies to the active scan, not
 * to a co-loaded layer. A CRS that does not resolve to a known projected /
 * geographic frame (a local or unknown one) yields a null WKT AND a null key, so
 * it neither georeferences nor forces a false CRS conflict in the equality gate.
 *
 * It also gives the point readouts the frame of the scan a point is on, from the
 * same per-scan resolution (`makePickFrames`).
 */

import type { PointCloud } from '../model/PointCloud';
import type { ExportCloudCrs } from '../render/exportAdapter';
import type { PickFrames } from '../render/InspectTool';
import type { PointFrame } from '../render/pointInfo';
import type { Viewer } from '../render/Viewer';
import type { CrsSource, ResolvedCrs } from '../geo/CoordinateTypes';
import { withoutBaseCode } from '../convert/baseCode';
import { cloudFitsDegrees, scanFitsDegrees, streamFitsDegrees, type StreamExtent } from '../io/possibleDegrees';
import { crsIsKnown } from './kmlActions';
import { crsDefinitionKey, linearUnitLabel, type CrsInfo } from '../io/crs';
import { datasetIdentity, type CrsService } from '../geo/CrsService';
import type { StreamingSourceKind } from '../render/streaming/StreamingSource';
import { resolveLayerUpFrame, spatialUpAxisOf } from '../geo/frame/layerUpFrame';
import { scanCrsOf } from './measurementExportFrame';
import { drawnFrom } from './sceneFollow';

export interface ExportCrsResolverDeps {
  /** The active scan's resolved CRS (override applied), or null. */
  readonly current: () => ResolvedCrs | null;
  /** Resolve a non-active cloud's declared CRS (no override applies to it). */
  readonly resolveForCloud: (cloud: PointCloud) => ResolvedCrs;
  /** The active scan's cloud instance, for identity comparison, or null. */
  readonly activeCloud: () => PointCloud | null;
}

/**
 * A stable equality key for a resolved CRS: EPSG when known, else the label
 * plus the normalised definition, so two custom CRSs that share a name but not
 * their parameters conflict.
 */
function crsKeyOf(resolved: ResolvedCrs): string {
  if (resolved.epsg != null) return `epsg:${resolved.epsg}`;
  const definition = crsDefinitionKey(resolved.wkt);
  return `name:${resolved.name.trim().toLowerCase()}${definition ? `|${definition}` : ''}`;
}

/**
 * The export CRS fields for one already-resolved CRS. A local / unknown /
 * unresolved CRS yields every field null (no `.prj`, no false conflict, no CRS
 * name/unit in the export report) — the C10/1C guard, so a rejected override's
 * declared CRS never ships in any form. Shared by the per-cloud resolver and the
 * active-scan accessor (the latter is how a STREAMING scan reaches the resolved
 * authority, since its cloud is not a static `PointCloud` the resolver can key on).
 * A code that is the base of a projection places nothing, so it is left out; the
 * key keeps it, since layers are compared by what their records give.
 */
export function resolvedExportCrs(resolved: ResolvedCrs | null, fitDegrees?: () => boolean): ExportCloudCrs {
  if (!resolved || !crsIsKnown(resolved)) {
    return { wkt: null, key: null, name: null, unit: null, epsg: null, resolved };
  }
  const { name, epsg } = withoutBaseCode(resolved, fitDegrees);
  return {
    wkt: resolved.wkt ?? null,
    key: crsKeyOf(resolved),
    name,
    unit: linearUnitLabel(resolved.linearUnit, resolved),
    epsg: epsg ?? null,
    resolved,
  };
}

/** {@link resolvedExportCrs} for the scan in view, a loaded cloud or a stream. */
export function viewedExportCrs(crs: ResolvedCrs | null, cloud: PointCloud | null | undefined, stream: StreamExtent | null | undefined): ExportCloudCrs {
  return resolvedExportCrs(crs, () => scanFitsDegrees(cloud, stream));
}

/** What the terrain and field exports call the system of the scan in view: its EPSG code, else its name. */
export function codeOrName(crs: ResolvedCrs | null, cloud: PointCloud | null | undefined, stream: StreamExtent | null | undefined): string | null {
  const own = crs && withoutBaseCode(crs, () => scanFitsDegrees(cloud, stream));
  return own ? (own.epsg != null ? `EPSG:${own.epsg}` : own.name ?? null) : null;
}

/** Build the `resolveCloudCrs` accessor the export host wires into the adapter. */
export function makeExportCrsResolver(
  deps: ExportCrsResolverDeps,
): (cloud: PointCloud) => ExportCloudCrs {
  return (cloud) =>
    resolvedExportCrs(
      cloud === deps.activeCloud() ? deps.current() : deps.resolveForCloud(cloud), () => cloudFitsDegrees(cloud),
    );
}

/** The facts `datasetIdentity` reads from a source, all optional. */
type DatasetIdentityFacts = NonNullable<Parameters<typeof datasetIdentity>[0]>;

/** The streaming-source fields the resolver reads. */
export interface StreamingCrsSource extends DatasetIdentityFacts {
  readonly name: string;
  readonly kind: StreamingSourceKind;
  crs(): CrsInfo | null | undefined;
}

/**
 * The frame a picked point reads in: the origin the scan it is on is drawn
 * from, and the resolved CRS and up axis of that scan, a loaded layer or the
 * open stream. `crs.current()` is the frame of one scan only, so it is not read
 * here. A CRS is resolved once and kept until the service reports a change,
 * since each resolution reads the stored systems and a hover asks every frame.
 */
export function makePickFrames(
  viewer: Pick<Viewer, 'getCloud' | 'layerProjectOffset' | 'streamingCloud'>,
  crs: Pick<CrsService, 'resolveFor' | 'subscribe'>,
): PickFrames {
  let kept = new WeakMap<object, PointFrame>();
  crs.subscribe(() => { kept = new WeakMap(); });
  const once = (scan: object, resolve: () => PointFrame): PointFrame => {
    const frame = kept.get(scan) ?? resolve();
    kept.set(scan, frame);
    return frame;
  };
  return {
    of(layerId) {
      if (layerId === undefined) {
        const s = viewer.streamingCloud;
        return s ? { origin: s.renderOrigin, ...once(s, () => ({ crs: streamCrsOf(crs, s), upAxis: 'z' })) } : undefined;
      }
      const c = viewer.getCloud(layerId);
      if (!c) return undefined;
      const own = once(c, () => {
        const resolved = scanCrsOf(crs, c);
        return { crs: resolved, upAxis: spatialUpAxisOf(resolveLayerUpFrame({ format: c.sourceFormat, crs: resolved })) };
      });
      return { origin: drawnFrom(viewer, layerId) ?? c.origin, ...own };
    },
    onChange: (fn) => { crs.subscribe(fn); },
  };
}

/**
 * Where a streaming cloud's CRS came from. A tile store carries no projection of
 * its own: whatever it reports was read from the source file's LAS VLRs during
 * the out-of-core build, so it is recorded as that, not as a manifest CRS.
 */
export function crsSourceForKind(kind: StreamingSourceKind): CrsSource {
  switch (kind) {
    case 'ept':
      return 'ept-srs';
    case 'tiles':
      return 'las-vlr';
    case '3dtiles':
      return 'tileset-region';
    case 'copc':
      return 'copc-meta';
  }
}

/**
 * The open stream's own resolved CRS: its header CRS, or the override stored for
 * it. Never the service's current one, which is the active loaded scan's while
 * one is open. A stream declaring no CRS and carrying no override is unknown.
 */
export function streamCrsOf(crs: Pick<CrsService, 'resolveFor'>, s: StreamingCrsSource): ResolvedCrs {
  return crs.resolveFor({
    name: s.name, detected: s.crs() ?? undefined, source: crsSourceForKind(s.kind),
    identity: datasetIdentity(s),
  });
}

/** What a reader about the open stream takes in place of the service. */
export type StreamCrsReads = Pick<CrsService, 'current' | 'context' | 'subscribe'>;

/**
 * The CRS service as a reader about the open stream sees it: the stream's own
 * CRS while `beside` gives one that is open beside a loaded scan, else the
 * service's, which is the stream's when it is the whole scene. The stream's CRS
 * is kept until the service notifies, so a reader may ask on every tick. Make
 * it before the subscribers that read it, since they are told in that order.
 */
export function streamCrsReads(crs: StreamCrsReads & Pick<CrsService, 'resolveFor' | 'contextOf'>, beside: () => StreamingCrsSource | null): StreamCrsReads {
  let kept: { readonly of: StreamingCrsSource; readonly crs: ResolvedCrs; readonly context: ReturnType<CrsService['contextOf']> } | null = null;
  crs.subscribe(() => { kept = null; });
  const own = (): typeof kept => {
    const s = beside();
    if (!s) return null;
    if (kept?.of !== s) {
      const resolved = streamCrsOf(crs, s);
      kept = { of: s, crs: resolved, context: crs.contextOf(resolved) };
    }
    return kept;
  };
  return {
    current: () => own()?.crs ?? crs.current(),
    context: () => own()?.context ?? crs.context(),
    subscribe: (listener) => crs.subscribe(listener),
  };
}

/** The open stream's own CRS ({@link streamCrsOf}) as the exports take it. */
export function makeStreamingCrsResolver(
  stream: () => StreamingCrsSource | null,
  crs: Pick<CrsService, 'resolveFor'>,
): () => ExportCloudCrs {
  return () => {
    const s = stream();
    if (!s) return resolvedExportCrs(null);
    return resolvedExportCrs(streamCrsOf(crs, s), () => streamFitsDegrees(s));
  };
}
