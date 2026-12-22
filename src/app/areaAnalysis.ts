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
 */

import type { Viewer } from '../render/Viewer';
import type { Measurement } from '../render/measure/types';
import type { AnalysePanel } from '../ui/AnalysePanel';
import type { StreamingPointCloud } from '../render/streaming/StreamingPointCloud';
import type { ChunkDecoder } from '../io/copc/copcChunkDecode';
import { AreaRefusedError, readCopcArea, type AreaReadProgress, type AreaReadResult } from '../io/copc/copcAreaReader';
import { NON_GROUND_CLASSES } from '../terrain/ground/classificationFilter';
import { areaEdgePad, areaInputDigests, areaReportOf, withHierarchyGaps } from './areaReceiptReplay';
import { rememberCloudFile } from '../io/sourceFiles';
import { AREA_MARGIN_CELLS } from '../terrain/ground/areaReport';
import { TerrainRefusalError } from '../terrain/ground/horizontalScale';
import { AREA_COPC_ONLY, type AnalysedArea } from '../terrain/export/analysedBasis';
import type { AreaRunFacts } from '../terrain/export/areaRunFacts';
import type { TerrainCoreParams } from '../terrain/contour/analyseContours';
import { recordAnalysisCredits, recordAnalysisInputs } from '../io/streamedClouds';
import { describeValidity, validatePolygon } from '../render/measure/polygonHygiene';
import { ownershipOf } from './measurementOwnership';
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
}

type Refusal = { readonly refusal: string };
const no = (refusal: string): Refusal => ({ refusal });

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
    return no('This area can only be analysed in a projected coordinate system. Assign one to the scan, or reproject it.');
  }
  if (!ctx.linearUnitKnown) return no('The scan does not state a usable length unit, so the grid cannot be sized.');
  if (ctx.horizontalMetricRefused) {
    return no('Horizontal distances in this coordinate system are not ground distances (Web or World Mercator for example). Reproject the scan to a local one.');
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

const ringSpan = (ring: AreaPlan['ring']): [number, number, number, number] => {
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
export function areaCellSize(plan: AreaPlan): number {
  const [x0, y0, x1, y1] = ringSpan(plan.ring);
  return terrainCellSize(Math.max(x1 - x0, y1 - y0), plan.metresPerUnit);
}

/** Read the area. Any gap the open recorded in the file's hierarchy makes the result incomplete too. */
export async function readPlannedArea(
  plan: AreaPlan,
  signal?: AbortSignal,
  onProgress?: (p: AreaReadProgress) => void,
): Promise<AreaReadResult> {
  const read = await readCopcArea({
    source: plan.cloud.source, decoder: plan.decoder, ring: plan.ring, renderOrigin: plan.cloud.renderOrigin, signal, onProgress,
    margin: AREA_MARGIN_CELLS * areaCellSize(plan), heightRange: plan.heightRange, smallerHint: plan.smallerHint,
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

/** Fix the run: grid from the polygon, classes and Withheld rule from the read, frame from the scan's context. */
export function areaRunFrom(plan: AreaPlan, read: AreaReadResult, crs: TerrainCrsFacts, signal: AbortSignal): AreaTerrainRun {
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
  const cellSizeM = areaCellSize(plan);
  const { header } = plan.cloud.source.metadata;
  const basis: AnalysedArea = {
    name: plan.name,
    polygon: plan.ring,
    ...(plan.heightRange ? { heightRange: plan.heightRange } : {}),
    pointsInside: read.pointsInside,
    pointsUsed: read.insideUsed,
    marginPoints: n - read.insideUsed,
    marginCells: AREA_MARGIN_CELLS,
    marginDistance: AREA_MARGIN_CELLS * cellSizeM,
    source: { name: plan.cloud.name, digest: plan.cloud.source.sourceDigest, pointCount: plan.cloud.sourcePointCount },
    bounds,
    pastSource: bounds[0] < header.min[0] || bounds[1] < header.min[1] || bounds[2] > header.max[0] || bounds[3] > header.max[1],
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
  // A local file can be digested whole; a remote one is known by its fingerprint.
  const file = plan.cloud.source.localFile;
  if (file) rememberCloudFile(plan.cloud.source, file);
  recordAnalysisInputs(read.xyz, file ? { files: [plan.cloud.source], streamed: false } : { files: [], streamed: true });
  recordAnalysisCredits(read.xyz, [plan.cloud]);
  const inputs = areaInputDigests(read);
  const coreParams: TerrainCoreParams = { ...derived, cellSizeM, gridExtent: extent, excludeClasses: NON_GROUND_CLASSES, sampled: !read.complete,
      areaReport: areaReportOf(plan.ring, plan.cloud.renderOrigin, pad, read.inside, AREA_MARGIN_CELLS) };
  const eligible = read.classification.reduce((k, c, i) => k + (read.inside[i] === 1 && !NON_GROUND_CLASSES.includes(c) ? 1 : 0), 0);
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

async function analysePlan(plan: AreaPlan | Refusal, deps: AreaAnalysisDeps, ticket: number): Promise<void> {
  if ('refusal' in plan) {
    deps.toast(plan.refusal);
    return;
  }
  const viewer = deps.getViewer();
  // A sentence that starts with the area's name starts with a capital.
  const lead = plan.name.charAt(0).toUpperCase() + plan.name.slice(1);
  const request = deps.runner().beginArea(ticket);
  if (!request) {
    deps.toast(`${lead} was not analysed: a newer analysis was started.`);
    return;
  }
  const { signal } = request;
  const revision = deps.crsService.crsRevision();
  const moved = (): boolean => viewer.streamingCloud !== plan.cloud || deps.crsService.crsRevision() !== revision;
  // A read of the clip box describes the box it was started with.
  const clipMoved = (): boolean => plan.clipKey !== undefined && terrainClipKey(viewer.getClip()) !== plan.clipKey;

  const stopped = (): string => {
    if (moved()) return 'Area analysis stopped: the scan or its coordinate system changed.';
    if (clipMoved()) return 'Analysis of the clip box stopped: the clip box changed.';
    const by = request.stoppedBy();
    if (by === 'superseded') return `Analysis of ${plan.name} stopped: a newer analysis was started.`;
    if (by === 'cleared') return 'Area analysis stopped: the scan or its classes changed.';
    return `Analysis of ${plan.name} cancelled.`;
  };

  const line = el('span', { text: `Reading ${plan.name} from the source.` });
  const cancel = el('button', { className: 'olv-mp-profile-pdf', text: 'Cancel', ariaLabel: `Cancel the analysis of ${plan.name}` });
  cancel.addEventListener('click', () => request.cancel());
  const strip = el('div', { className: 'olv-caveat olv-area-progress' }, [line, cancel]);
  strip.setAttribute('role', 'status');
  try {
    (await deps.showPanel()).element.prepend(strip);
    const read = await readPlannedArea(plan, signal, (p) => {
      if (moved() || clipMoved()) request.cancel();
      line.textContent = areaProgressText(plan.name, p);
    });
    if (signal.aborted || moved() || clipMoved()) {
      deps.toast(stopped());
      return;
    }
    if (read.insideUsed === 0) {
      deps.toast(read.complete
        ? `No points to analyse inside ${plan.name}: ${fmt(read.pointsInside)} in the source, ${fmt(read.withheldExcluded)} of them Withheld.`
        : `${lead} could not be read: ${read.problems[0]}.`);
      return;
    }
    line.textContent = `Building the terrain grid for ${plan.name} from ${fmt(read.insideUsed)} points.`;
    const landed = await deps.runner().runArea({ ...areaRunFrom(plan, read, deps.crsService, signal), request });
    if (!landed) deps.toast(signal.aborted ? stopped() : `Analysis of ${plan.name} did not finish, so its result was not kept.`);
  } catch (err) {
    if (signal.aborted) deps.toast(stopped());
    else if (err instanceof AreaRefusedError || err instanceof TerrainRefusalError) deps.toast(err.message);
    else {
      console.error('OpenLiDARViewer: area analysis failed.', err);
      deps.toast(`${lead} could not be analysed: ${err instanceof Error ? err.message : String(err)}`);
    }
  } finally {
    strip.remove();
  }
}
