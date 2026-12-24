/**
 * areaAnalysis.ts
 *
 * "Analyse this area": a terrain analysis of the points a drawn polygon selects,
 * read from the open COPC file rather than from whatever the display holds. The
 * same file, polygon and frame give the same points, grid and figures wherever
 * the camera is and whatever the display budget.
 *
 * This module decides whether the action is correct for a measurement and says
 * why when it is not, reads the points through `io/copc/copcAreaReader`, fixes
 * the grid from the polygon, and hands the run to the terrain runner, which
 * computes it in the terrain worker and puts it on the Analyse panel with its
 * basis stated. Loaded on the first use of the action.
 *
 * A clip box and an outline read from a file (`planImportedArea`) become the
 * same plan and are read, computed and stopped the same way.
 */

import type { Viewer } from '../render/Viewer';
import type { Measurement } from '../render/measure/types';
import type { AnalysePanel } from '../ui/AnalysePanel';
import type { StreamingPointCloud } from '../render/streaming/StreamingPointCloud';
import type { ChunkDecoder } from '../io/copc/copcChunkDecode';
import type { AnalysisBoundary } from '../io/analysisBoundary';
import { AreaRefusedError, readCopcArea, type AreaReadProgress, type AreaReadResult } from '../io/copc/copcAreaReader';
import { NON_GROUND_CLASSES } from '../terrain/ground/classificationFilter';
import { areaEdgePad, areaInputDigests, areaReportOf, withHierarchyGaps } from './areaReceiptReplay';
import { rememberCloudFile } from '../io/sourceFiles';
import { AREA_MARGIN_CELLS } from '../terrain/ground/areaReport';
import { TerrainRefusalError } from '../terrain/ground/horizontalScale';
import { AREA_COPC_ONLY, type AnalysedArea } from '../terrain/export/analysedBasis';
import type { AreaRunFacts } from '../terrain/export/areaRunFacts';
import type { TerrainCoreParams } from '../terrain/contour/analyseContours';
import type { GridExtent } from '../terrain/ground/groundFilter';
import { recordAnalysisCredits, recordAnalysisInputs } from '../io/streamedClouds';
import { describeValidity, validatePolygon } from '../render/measure/polygonHygiene';
import { ownershipOf } from './measurementOwnership';
import { otherDatum, projectBoundary, wgs84UtmGrid } from './importedBoundary';
import type { ImportedOutline } from '../geo/utmRing';
import { elevationWorkflowRefusal } from '../geo/SpatialContext';
import { boxReachesRing } from '../model/planRing';
import { EDGE_TEST_CEILING } from '../model/planEdgeIndex';
import type { TerrainRequest } from './terrainRequests';
import { deriveCoreParams, terrainCellSize, type AreaTerrainRun, type TerrainAnalysisRunner, type TerrainCrsFacts } from './terrainAnalysisRunner';
import { el } from '../ui/dom';
import { clipBoxHeights, clipBoxRing, terrainClipKey } from './terrainClip';

/** What eligibility reads of the viewer. */
type AreaViewer = Pick<Viewer, 'streamingCloud' | 'streamingDecoder' | 'clouds'>;
/** What the clip-box action reads of the viewer. */
type ClipAreaViewer = AreaViewer & Pick<Viewer, 'getClip'>;

export interface AreaPlan {
  readonly cloud: StreamingPointCloud;
  readonly decoder: ChunkDecoder;
  readonly name: string;
  /** Plan outline in source coordinates. */
  readonly ring: ReadonlyArray<readonly [number, number]>;
  /** Metres per horizontal unit, for the cell size. */
  readonly metresPerUnit: number;
  /** Lowest and highest height to read, source coordinates; absent reads every height. */
  readonly heightRange?: readonly [number, number];
  /** The clip the region came from ({@link terrainClipKey}); absent for a drawn polygon. */
  readonly clipKey?: string;
  /** What a refusal for size asks the user to do. */
  readonly smallerHint?: string;
  /** The file an imported outline came from; absent for a drawn polygon and a clip box. */
  readonly imported?: ImportedOutline;
  /** Edge tests one pass over the points may make; absent sets no ceiling. */
  readonly edgeTestCeiling?: number;
}

type Refusal = { readonly refusal: string; readonly code?: string };
const no = (refusal: string): Refusal => ({ refusal });
const noFrame = (refusal: string): Refusal => ({ refusal, code: 'frame.unsupported' });

/** The open COPC scan and its unit, or why an area cannot be read from it. */
function sourceFor(
  viewer: AreaViewer,
  crs: TerrainCrsFacts,
): Pick<AreaPlan, 'cloud' | 'decoder' | 'metresPerUnit'> | Refusal {
  const cloud = viewer.streamingCloud;
  const decoder = viewer.streamingDecoder;
  if (!cloud || !decoder) return no('Reading an area from the source needs an open COPC scan.');
  if (cloud.kind !== 'copc') {
    return no(AREA_COPC_ONLY);
  }
  if (viewer.clouds().length > 0) {
    return no('Another scan is open beside the COPC scan. Close it, so the polygon and the points are known to be in one frame.');
  }
  const ctx = crs.context();
  if (ctx.kind !== 'projected') {
    return noFrame('This area can only be analysed in a projected coordinate system. Assign one to the scan, or reproject it.');
  }
  if (!ctx.linearUnitKnown) return noFrame('The scan does not state a usable length unit, so the grid cannot be sized.');
  if (ctx.horizontalMetricRefused) {
    return noFrame('Horizontal distances in this coordinate system are not ground distances (Web or World Mercator for example). Reproject the scan to a local one.');
  }
  return { cloud: cloud as StreamingPointCloud, decoder, metresPerUnit: ctx.linearUnitToMetres };
}

/** The area to read, or the sentence saying why this measurement cannot be analysed from the source. */
export function planArea(
  m: Measurement | undefined,
  viewer: AreaViewer,
  crs: TerrainCrsFacts,
): AreaPlan | Refusal {
  if (m?.kind !== 'area') return no('Only an area measurement can be analysed from the source.');
  if (m.closed !== true) return no('Close the polygon first, then analyse the area.');
  const viewerSource = viewer.streamingCloud && viewer.streamingDecoder && viewer.streamingCloud.kind === 'copc' && viewer.clouds().length === 0;
  // Ownership is asked once the scan checks pass, so the refusals keep their order.
  const source = sourceFor(viewer, crs);
  if (viewerSource && ownershipOf(m, { layers: [], activeViewerId: null }).kind !== 'own') {
    return no('This polygon was drawn on a scan that is no longer open. Draw it again on this scan.');
  }
  if ('refusal' in source) return source;
  // Relative to the first corner, so a survey-scale origin costs the checks no precision.
  const [x0, y0] = m.points[0] ?? [0, 0];
  const verdict = validatePolygon(m.points.map((p) => ({ x: p[0] - x0, y: p[1] - y0 }))).validity;
  if (verdict !== 'ok') return no(`The polygon's plan outline cannot be used: ${describeValidity(verdict)}`);
  const [ox, oy] = source.cloud.renderOrigin;
  return { ...source, name: m.name, ring: m.points.map((p): [number, number] => [p[0] + ox, p[1] + oy]) };
}

/** Why a boundary was not planned, with a code that stays the same when the sentence changes. */
export type ImportRefusal = Refusal & { readonly code: string };

type AreaSourceFacts = Pick<AreaPlan, 'cloud' | 'decoder' | 'metresPerUnit'>;

/** The open scan and its EPSG code, when a boundary file can be placed on it. */
export function boundaryTarget(viewer: AreaViewer, crs: TerrainCrsFacts): (AreaSourceFacts & { readonly epsg: number }) | ImportRefusal {
  const source = sourceFor(viewer, crs);
  if ('refusal' in source) return { refusal: source.refusal, code: source.code ?? 'source.unsupported' };
  const ctx = crs.context();
  const vertical = elevationWorkflowRefusal(ctx);
  if (vertical) return { code: 'vertical.unverified', refusal: vertical };
  const frame = (why: string): ImportRefusal => ({
    code: 'frame.unsupported',
    refusal: `A boundary file is placed on scans in a WGS 84 UTM zone in metres (EPSG 32601 to 32660 or 32701 to 32760). ${why}`,
  });
  const datum = otherDatum(crs.current());
  if (ctx.epsg === undefined) {
    return frame(`This scan is in ${ctx.crsName}, but gives no EPSG code.${datum ? '' : ' If it is in one of those zones and the zone is listed, choose it under Override in the Coordinate system section of the Inspector.'}`);
  }
  if (!wgs84UtmGrid(ctx.epsg)) return frame(`This scan is in ${ctx.crsName}.`);
  if (datum) return frame(`This scan states EPSG:${ctx.epsg}, a WGS 84 UTM zone, but its text names the datum ${datum}. No datum shift is made, so no boundary is placed on it.`);
  if (source.metresPerUnit !== 1) return frame(`This scan states EPSG:${ctx.epsg}, but its coordinates are not in metres.`);
  return { ...source, epsg: ctx.epsg };
}

/**
 * A boundary read from a file, as an area to read from the open COPC scan. Its
 * outline is in source coordinates already, so no render origin is added, and
 * every height is read. Nothing is read from the scan to decide.
 */
export function planImportedArea(boundary: AnalysisBoundary, viewer: AreaViewer, crs: TerrainCrsFacts): AreaPlan | ImportRefusal {
  const target = boundaryTarget(viewer, crs);
  if ('refusal' in target) return target;
  const { epsg, ...source } = target;
  const placed = projectBoundary(boundary, epsg);
  if ('refusal' in placed) return placed;
  const { min, max } = source.cloud.source.metadata.header;
  const [x0, y0] = placed.ring[0]!;
  const local = Float64Array.from(placed.ring.flatMap(([x, y]) => [x - x0, y - y0]));
  if (!boxReachesRing(local, [min[0] - x0, min[1] - y0, max[0] - x0, max[1] - y0], 0)) {
    return {
      code: 'extent.disjoint',
      refusal: `The boundary does not overlap this scan. The boundary covers ${extentText(ringSpan(placed.ring))}; the scan covers ${extentText([min[0], min[1], max[0], max[1]])}.`,
    };
  }
  return {
    ...source, name: placed.label, ring: placed.ring, imported: placed.imported,
    smallerHint: 'Use a smaller boundary.', edgeTestCeiling: EDGE_TEST_CEILING,
  };
}

const wholeMetres = (v: number): string => v.toLocaleString('en-US', { maximumFractionDigits: 0 });

/** "E 500,000 to 500,029, N ...", from `[minX, minY, maxX, maxY]` in metres. */
export const extentText = (b: readonly [number, number, number, number]): string =>
  `E ${wholeMetres(b[0])} to ${wholeMetres(b[2])}, N ${wholeMetres(b[1])} to ${wholeMetres(b[3])}`;

/** The name an analysis of the clip box goes by in its messages and its basis. */
export const CLIP_AREA_NAME = 'the clip box';

/**
 * The clip box as an area to read from the file: its plan rectangle and its
 * height range. Only a keep-inside clip has a region to read.
 */
export function planClipBox(viewer: ClipAreaViewer, crs: TerrainCrsFacts): AreaPlan | Refusal {
  const clip = viewer.getClip();
  if (!clip?.enabled) return no('Turn the clip box on first, then analyse it from the file.');
  if (clip.mode !== 'keep-inside') return no('Only a clip that keeps the inside of the box can be read from the file. Switch it to Keep inside.');
  const source = sourceFor(viewer, crs);
  if ('refusal' in source) return source;
  const { min, max } = clip.box;
  if (![...min, ...max].every(Number.isFinite) || !(max[0] > min[0] && max[1] > min[1] && max[2] >= min[2])) {
    return no('The clip box has no area in plan, so there is nothing to read.');
  }
  return {
    ...source,
    name: CLIP_AREA_NAME,
    ring: clipBoxRing(clip, source.cloud.renderOrigin),
    heightRange: clipBoxHeights(clip, source.cloud.renderOrigin),
    clipKey: terrainClipKey(clip),
    smallerHint: 'Make the clip box smaller.',
  };
}

/** `[minX, minY, maxX, maxY]` of an outline. */
export const ringSpan = (ring: AreaPlan['ring']): [number, number, number, number] => {
  // A loop, not a spread: a long outline would pass more arguments than a call can take.
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return [minX, minY, maxX, maxY];
};

/** The run's cell size, from the polygon and the length unit alone. */
export function areaCellSize(plan: Pick<AreaPlan, 'ring' | 'metresPerUnit'>): number {
  const [x0, y0, x1, y1] = ringSpan(plan.ring);
  return terrainCellSize(Math.max(x1 - x0, y1 - y0), plan.metresPerUnit);
}

/** Whether the area reaches past the extent the file states for its points. */
export function reachesPastSource(plan: Pick<AreaPlan, 'cloud' | 'ring'>): boolean {
  const [x0, y0, x1, y1] = ringSpan(plan.ring);
  const { min, max } = plan.cloud.source.metadata.header;
  return x0 < min[0] || y0 < min[1] || x1 > max[0] || y1 > max[1];
}

/** Read the area. Any gap the open recorded in the file's hierarchy makes the result incomplete too. */
export async function readPlannedArea(
  plan: AreaPlan,
  signal?: AbortSignal,
  onProgress?: (p: AreaReadProgress) => void,
): Promise<AreaReadResult> {
  const read = await readCopcArea({
    source: plan.cloud.source, decoder: plan.decoder, ring: plan.ring, renderOrigin: plan.cloud.renderOrigin, signal, onProgress,
    margin: AREA_MARGIN_CELLS * areaCellSize(plan), heightRange: plan.heightRange, smallerHint: plan.smallerHint, edgeTestCeiling: plan.edgeTestCeiling,
  });
  return withHierarchyGaps(read, plan.cloud.octree);
}

/** The run's points from the source again. Refused when the file or the points are not the ones analysed. */
export async function rereadArea(plan: AreaPlan, inputs: AreaRunFacts['inputs'], signal?: AbortSignal): Promise<Float32Array> {
  const changed = new Error('the source no longer gives the points this area was analysed from; run the analysis again');
  if ((await plan.cloud.source.rereadDigest(signal)) !== plan.cloud.source.sourceDigest) throw changed;
  const read = await readPlannedArea(plan, signal);
  const now = areaInputDigests(read);
  if (now.xyz !== inputs.xyz || now.classes !== inputs.classes || now.inside !== inputs.inside) throw changed;
  return read.xyz;
}

/** The settings of a run: grid from the polygon, classes and Withheld rule from the read, frame from the scan's context. */
export function areaCoreParams(plan: Pick<AreaPlan, 'cloud' | 'ring' | 'metresPerUnit'>, read: AreaReadResult, crs: TerrainCrsFacts): TerrainCoreParams & { readonly gridExtent: GridExtent } {
  const n = read.xyz.length / 3;
  const derived = deriveCoreParams(read.xyz, read.classification, crs, n, false, undefined, {
    withheldExcluded: true,
    withheldExcludedCount: read.withheldExcluded,
  });
  const [ox, oy] = plan.cloud.renderOrigin;
  const bounds = ringSpan(plan.ring);
  const [minX, minY, maxX, maxY] = [bounds[0] - ox, bounds[1] - oy, bounds[2] - ox, bounds[3] - oy];
  const pad = areaEdgePad(read.edgeTolerance, plan.ring, plan.cloud.renderOrigin);
  const extent = { minH1: minX - pad, minH2: minY - pad, maxH1: maxX + pad, maxH2: maxY + pad };
  return { ...derived, cellSizeM: areaCellSize(plan), gridExtent: extent, excludeClasses: NON_GROUND_CLASSES, sampled: !read.complete,
      areaReport: areaReportOf(plan.ring, plan.cloud.renderOrigin, pad, read.inside, AREA_MARGIN_CELLS) };
}

/** Points inside handed on after `excluded` classes are left out. */
export const groundEligible = (read: Pick<AreaReadResult, 'classification' | 'inside'>, excluded: readonly number[]): number =>
  read.classification.reduce((k, c, i) => k + (read.inside[i] === 1 && !excluded.includes(c) ? 1 : 0), 0);

/** Tie an area's points to the scan they were read from, so an export can name its file and credits. */
export function recordAreaSource(xyz: Float32Array, cloud: StreamingPointCloud): void {
  // A local file can be digested whole; a remote one is known by its fingerprint.
  const file = cloud.source.localFile;
  if (file) rememberCloudFile(cloud.source, file);
  recordAnalysisInputs(xyz, file ? { files: [cloud.source], streamed: false } : { files: [], streamed: true });
  recordAnalysisCredits(xyz, [cloud]);
}

/** Fix the run of `plan` over the points read. */
export function areaRunFrom(plan: AreaPlan, read: AreaReadResult, crs: TerrainCrsFacts, signal: AbortSignal): AreaTerrainRun {
  const n = read.xyz.length / 3;
  const coreParams = areaCoreParams(plan, read, crs);
  const { cellSizeM, gridExtent: extent } = coreParams;
  const [ox, oy] = plan.cloud.renderOrigin;
  const basis: AnalysedArea = {
    name: plan.name,
    polygon: plan.ring,
    ...(plan.imported ? { imported: plan.imported } : {}),
    ...(plan.heightRange ? { heightRange: plan.heightRange } : {}),
    pointsInside: read.pointsInside,
    pointsUsed: read.insideUsed,
    marginPoints: n - read.insideUsed,
    marginCells: AREA_MARGIN_CELLS,
    marginDistance: AREA_MARGIN_CELLS * cellSizeM,
    source: { name: plan.cloud.name, digest: plan.cloud.source.sourceDigest, pointCount: plan.cloud.sourcePointCount },
    bounds: ringSpan(plan.ring),
    pastSource: reachesPastSource(plan),
    withheldExcluded: read.withheldExcluded,
    excludedClasses: NON_GROUND_CLASSES,
    edgeTolerance: read.edgeTolerance,
    gridOrigin: [extent.minH1 + ox, extent.minH2 + oy],
    cellSize: cellSizeM,
    nodesRequired: read.nodesRequired,
    nodesRead: read.nodesRead,
    complete: read.complete,
    problems: read.problems,
  };
  recordAreaSource(read.xyz, plan.cloud);
  const inputs = areaInputDigests(read);
  const eligible = groundEligible(read, NON_GROUND_CLASSES);
  return {
    xyz: read.xyz,
    coreParams,
    reread: (s) => rereadArea(plan, inputs, s),
    receipt: { area: basis, renderOrigin: [ox, oy, plan.cloud.renderOrigin[2]], params: coreParams, groundEligible: eligible, inputs },
    basis,
    crsRevision: crs.crsRevision(),
    signal,
    ...(plan.clipKey !== undefined ? { clipKey: plan.clipKey } : {}),
  };
}

export interface AreaAnalysisDeps {
  readonly getViewer: () => Viewer;
  readonly crsService: TerrainCrsFacts;
  readonly runner: () => Pick<TerrainAnalysisRunner, 'runArea' | 'ticket' | 'beginArea'>;
  /** Bring the Analyse panel forward and return it. */
  readonly showPanel: () => Promise<Pick<AnalysePanel, 'element'>>;
  readonly toast: (message: string) => void;
}

const fmt = (n: number): string => n.toLocaleString('en-US');

/** One progress line. */
export function areaProgressText(name: string, p: AreaReadProgress): string {
  if (p.phase === 'hierarchy') return `Finding the nodes that reach ${name}: ${fmt(p.done)} hierarchy pages read.`;
  return `Reading ${name} from the source: ${fmt(p.done)} of ${fmt(p.total ?? 0)} nodes, ${fmt(p.inside)} points inside.`;
}

/** Run the action for one measurement. Every way it can end says so; the previous result stays until a new one lands. */
export async function analyseArea(id: string, deps: AreaAnalysisDeps, ticket: number = deps.runner().ticket()): Promise<void> {
  const viewer = deps.getViewer();
  await analysePlan(planArea(viewer.measure.getMeasurements().find((m) => m.id === id), viewer, deps.crsService), deps, ticket);
}

/** Read every point inside the clip box from the file and analyse them, as {@link analyseArea} does for a polygon. */
export async function analyseClipBox(deps: AreaAnalysisDeps, ticket: number = deps.runner().ticket()): Promise<void> {
  await analysePlan(planClipBox(deps.getViewer(), deps.crsService), deps, ticket);
}

/** How a run of a plan ended. `basis` is the object the result on the panel records as its area. */
export type AreaRunEnd =
  | { readonly state: 'ready'; readonly basis: AnalysedArea }
  | { readonly state: 'refused' | 'failed' | 'stale' | 'cancelled'; readonly message: string };

/** Where a run shows itself. */
export interface AreaRunView {
  /** Called once the run holds the current request, before anything is read. */
  readonly started: (request: Pick<TerrainRequest, 'cancel'>) => Promise<void>;
  readonly line: (text: string) => void;
}

/** Read a plan's points and analyse them. Settles once, and the result before it stays unless this one lands. */
export async function runAreaPlan(plan: AreaPlan, deps: Pick<AreaAnalysisDeps, 'getViewer' | 'crsService' | 'runner'>, view: AreaRunView, ticket: number): Promise<AreaRunEnd> {
  const viewer = deps.getViewer();
  // A sentence that starts with the area's name starts with a capital.
  const lead = plan.name.charAt(0).toUpperCase() + plan.name.slice(1);
  const request = deps.runner().beginArea(ticket);
  if (!request) return { state: 'stale', message: `${lead} was not analysed: a newer analysis was started.` };
  const { signal } = request;
  const revision = deps.crsService.crsRevision();
  const moved = (): boolean => viewer.streamingCloud !== plan.cloud || deps.crsService.crsRevision() !== revision;
  // A read of the clip box describes the box it was started with.
  const clipMoved = (): boolean => plan.clipKey !== undefined && terrainClipKey(viewer.getClip()) !== plan.clipKey;

  const stopped = (): AreaRunEnd => {
    const stale = (message: string): AreaRunEnd => ({ state: 'stale', message });
    if (moved()) return stale('Area analysis stopped: the scan or its coordinate system changed.');
    if (clipMoved()) return stale('Analysis of the clip box stopped: the clip box changed.');
    const by = request.stoppedBy();
    if (by === 'superseded') return stale(`Analysis of ${plan.name} stopped: a newer analysis was started.`);
    if (by === 'cleared') return stale('Area analysis stopped: the scan or its classes changed.');
    return { state: 'cancelled', message: `Analysis of ${plan.name} cancelled.` };
  };

  try {
    await view.started(request);
    const read = await readPlannedArea(plan, signal, (p) => {
      if (moved() || clipMoved()) request.cancel();
      view.line(areaProgressText(plan.name, p));
    });
    if (signal.aborted || moved() || clipMoved()) return stopped();
    if (read.insideUsed === 0) {
      return read.complete
        ? { state: 'refused', message: `No points to analyse inside ${plan.name}: ${fmt(read.pointsInside)} in the source, ${fmt(read.withheldExcluded)} of them Withheld.` }
        : { state: 'failed', message: `${lead} could not be read: ${read.problems[0]}.` };
    }
    view.line(`Building the terrain grid for ${plan.name} from ${fmt(read.insideUsed)} points.`);
    const run = areaRunFrom(plan, read, deps.crsService, signal);
    if (await deps.runner().runArea({ ...run, request })) return { state: 'ready', basis: run.basis };
    return signal.aborted ? stopped() : { state: 'failed', message: `Analysis of ${plan.name} did not finish, so its result was not kept.` };
  } catch (err) {
    if (signal.aborted) return stopped();
    if (err instanceof AreaRefusedError || err instanceof TerrainRefusalError) return { state: 'refused', message: err.message };
    console.error('OpenLiDARViewer: area analysis failed.', err);
    return { state: 'failed', message: `${lead} could not be analysed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Run a plan with a progress strip on the Analyse panel, or say why there is none. */
async function analysePlan(plan: AreaPlan | Refusal, deps: AreaAnalysisDeps, ticket: number): Promise<void> {
  if ('refusal' in plan) {
    deps.toast(plan.refusal);
    return;
  }
  const line = el('span', { text: `Reading ${plan.name} from the source.` });
  const cancel = el('button', { className: 'olv-mp-profile-pdf', text: 'Cancel', ariaLabel: `Cancel the analysis of ${plan.name}` });
  const strip = el('div', { className: 'olv-caveat olv-area-progress' }, [line, cancel]);
  strip.setAttribute('role', 'status');
  try {
    const end = await runAreaPlan(plan, deps, {
      started: async (request) => {
        cancel.addEventListener('click', () => request.cancel());
        (await deps.showPanel()).element.prepend(strip);
      },
      line: (text) => { line.textContent = text; },
    }, ticket);
    if (end.state !== 'ready') deps.toast(end.message);
  } finally {
    strip.remove();
  }
}
