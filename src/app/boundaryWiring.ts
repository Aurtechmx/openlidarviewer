/**
 * boundaryWiring.ts: "Analyse by boundary", from a GeoJSON file to the figures
 * of the terrain cells inside it.
 *
 * Choosing a file reads that file alone. The preview is worked out from the
 * scan's header and node list, and points are read only on Run, through the
 * same reader, grid and terrain run as an area drawn on screen. Loaded on the
 * first use of the action.
 */
import type { Viewer } from '../render/Viewer';
import type { AnalysePanel } from '../ui/AnalysePanel';
import { readBoundaryFile, type AnalysisBoundary } from '../io/analysisBoundary';
import { estimateCopcArea, MAX_AREA_ESTIMATOR_POINTS } from '../io/copc/copcAreaReader';
import type { SpatialContext } from '../geo/SpatialContext';
import { AREA_MARGIN_CELLS } from '../terrain/ground/areaReport';
import { NON_GROUND_CLASSES } from '../terrain/ground/classificationFilter';
import { gridFrameOf, gridIdentity, type GridFrame } from '../terrain/ground/gridIdentity';
import { summariseZone, ZONE_RULE } from '../terrain/ground/zoneSummary';
import { areaRunOf, type AreaRunFacts } from '../terrain/export/areaRunFacts';
import { areaReceiptBytes, buildAreaReceipt } from '../terrain/export/areaReceipt';
import { sha256Hex } from '../terrain/export/sha256';
import { zoneSummaryPayload, type ZoneSummaryPayload } from '../terrain/export/zoneSummaryPayload';
import type { AnalysedArea, AnalysedBasis } from '../terrain/export/analysedBasis';
import type { DtmGrid } from '../terrain/ground/cellConfidence';
import type { TerrainAnalysisRunner, TerrainCrsFacts } from './terrainAnalysisRunner';
import { areaCellSize, boundaryTarget, extentText, planImportedArea, reachesPastSource, runAreaPlan, type AreaPlan } from './areaAnalysis';
import { ringSpan } from './areaReceiptReplay';
import { holdZoneSummary } from './heldZoneSummary';
import { heightUnit } from './heightUnit';
import { openBoundaryDialog, type BoundaryPreview, type BoundaryRunResult } from '../ui/boundaryDialog';

export { heightUnit };

export interface BoundaryShell {
  readonly getViewer: () => Viewer;
  readonly crsService: TerrainCrsFacts;
  readonly runner: () => Pick<TerrainAnalysisRunner, 'runArea' | 'ticket' | 'beginArea'>;
  /** Bring the Analyse panel forward and return it. */
  readonly showPanel: () => Promise<Pick<AnalysePanel, 'currentResultForProvenance' | 'currentAnalysedBasis' | 'flowPulseInput' | 'subscribeResult'>>;
  readonly toast: (message: string) => void;
}

const fmt = (n: number): string => n.toLocaleString('en-US');
const length = (m: number): string => `${Number(m.toPrecision(4)).toLocaleString('en-US', { maximumFractionDigits: 4 })} m`;
const list = (items: readonly (string | number)[]): string => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** How far the boundary reaches past each side of the scan, or that it does not. */
function pastText(plan: AreaPlan): string {
  if (!reachesPastSource(plan)) return 'No. The scan covers the boundary\'s extent.';
  const [x0, y0, x1, y1] = ringSpan(plan.ring);
  const { min, max } = plan.cloud.source.metadata.header;
  const sides = ([['west', min[0] - x0], ['east', x1 - max[0]], ['south', min[1] - y0], ['north', y1 - max[1]]] as const)
    .filter(([, by]) => by > 0).map(([side, by]) => `${length(by)} to the ${side}`);
  return `Yes: ${list(sides)}. No other survey is read there.`;
}

/** What is read of the heights, and the unit they are in. */
function heightsRead(ctx: SpatialContext, unit: string): string {
  if (unit === 'units') return 'Every height is read, in the scan\'s own unit, which is not known.';
  return ctx.verticalUnitToMetres === undefined
    ? 'Every height is read. The scan states no height unit, so its heights are taken to be in metres, like its coordinates.'
    : `Every height is read, in ${unit}.`;
}

/** The lines a preview states, and why the read would be refused, if it would. Reads no points. */
export function describeBoundaryPlan(plan: AreaPlan, ctx: SpatialContext): Omit<BoundaryPreview, 'run'> {
  const cell = areaCellSize(plan);
  const margin = AREA_MARGIN_CELLS * cell;
  const { min, max } = plan.cloud.source.metadata.header;
  const scan = [min[0], min[1], max[0], max[1]] as const;
  const cost = estimateCopcArea({
    source: plan.cloud.source, ring: plan.ring, margin, nodes: plan.cloud.octree.nodes().map((n) => n.record), smallerHint: plan.smallerHint,
  });
  const { fileVertices, toEpsg, transform } = plan.imported!;
  const zone = `UTM zone ${toEpsg % 100}${toEpsg < 32700 ? 'N' : 'S'}`;
  const unit = heightUnit(ctx);
  return {
    name: plan.name,
    figure: { ring: plan.ring, scan, margin },
    refusal: cost.refusal,
    // The estimate counts whole nodes, so the boundary can hold fewer points than it states.
    caution: cost.points > MAX_AREA_ESTIMATOR_POINTS
      ? `One run takes at most ${fmt(MAX_AREA_ESTIMATOR_POINTS)} points inside the boundary and its margin. The nodes to read hold ${fmt(cost.points)}, so the run may be refused.` : null,
    facts: [
      ['Boundary', `${fmt(fileVertices)} vertices in the file, ${fmt(plan.ring.length)} on the scan's grid. ${extentText(ringSpan(plan.ring))}.`],
      ['Scan extent', `${extentText(scan)}.`],
      ['Reaches past the scan', pastText(plan)],
      ['Coordinates', `Read as longitude, then latitude, on WGS 84, and projected to EPSG:${toEpsg} (${zone}). A long edge is a straight line in longitude and latitude, followed to within ${transform.maxDeviation} m. No datum shift is applied.`],
      ['Grid spacing', length(cell)],
      ['Working margin', `${length(margin)} (${AREA_MARGIN_CELLS} cells) read round the boundary for ground filtering and gap filling. It adds no cell to the summary.`],
      ['Left out', `Points marked Withheld, and classes ${list(NON_GROUND_CLASSES)} before ground filtering.`],
      ['Heights', heightsRead(ctx, unit)],
      ['Estimated read', `${plan.cloud.octree.isComplete ? '' : 'At least '}${fmt(cost.nodes)} ${cost.nodes === 1 ? 'node' : 'nodes'}, ${fmt(cost.points)} points, ${fmt(Math.max(1, Math.round(cost.bytes / 1024)))} KiB. Points outside the boundary and its margin are dropped as they are read.`],
    ],
  };
}

/** A zone's figures and the area receipt they name. The receipt is made of the same run. */
export interface ZoneResult {
  readonly payload: ZoneSummaryPayload;
  readonly receipt: Uint8Array;
}

/** Summarise the cells inside the outline a terrain grid was made for. */
export function zoneResultOf(dtm: DtmGrid, run: AreaRunFacts, basis: Pick<AnalysedBasis, 'coverage' | 'area'>, frame: GridFrame, units: string, software: string): ZoneResult {
  const [x, y, z] = run.renderOrigin;
  const receipt = areaReceiptBytes(buildAreaReceipt({ run, dtm, sourceSha256: null, sourceSha256Note: 'not computed for this summary', software }));
  return {
    receipt,
    payload: zoneSummaryPayload({
      summary: summariseZone(dtm, run.area.polygon, run.area.edgeTolerance, run.renderOrigin),
      basis,
      gridId: gridIdentity(dtm, { x, y, z }, frame),
      units,
      receiptSha256: sha256Hex(receipt),
    }),
  };
}

/** What qualifies the figures of `area`. */
export function zoneNotes(area: AnalysedArea): string[] {
  return [
    ...(area.complete ? [] : [`${fmt(area.nodesRead)} of the ${fmt(area.nodesRequired)} nodes this boundary needs were read. The figures describe the points that were read, not the whole boundary. Run it again for a complete summary.`]),
    ...(area.pastSource ? ['The boundary reaches past the scan. Cells there have no returns of their own.'] : []),
    `Cells are ${length(area.cellSize)} wide and count when their centre is inside the boundary or on its edge. Interpolated cells have no ground return of their own. The mean gives every cell equal weight. How far this terrain can be relied on is on the Analyse panel.`,
  ];
}

async function runBoundary(shell: BoundaryShell, boundary: AnalysisBoundary, seen: { readonly plan: AreaPlan; readonly revision: number }, signal: AbortSignal, line: (text: string) => void): Promise<BoundaryRunResult> {
  const ticket = shell.runner().ticket();
  const plan = planImportedArea(boundary, shell.getViewer(), shell.crsService);
  if ('refusal' in plan) return { state: 'refused', message: plan.refusal };
  if (plan.cloud !== seen.plan.cloud || shell.crsService.crsRevision() !== seen.revision) {
    return { state: 'stale', message: 'The scan or its coordinate system changed since this preview. Close this dialog and open it again on the open scan.' };
  }
  const end = await runAreaPlan(plan, shell, {
    started: async (request) => {
      signal.addEventListener('abort', () => request.cancel(), { once: true });
      if (signal.aborted) request.cancel();
      await shell.showPanel();
    },
    line,
  }, ticket);
  if (end.state !== 'ready') return end;
  const panel = await shell.showPanel();
  const result = panel.currentResultForProvenance();
  const basis = panel.currentAnalysedBasis();
  const run = result ? areaRunOf(result.dtm) : undefined;
  const terrain = result && basis && run && run.area === end.basis ? panel.flowPulseInput() : null;
  if (!result || !basis || !run || !terrain) {
    return { state: 'stale', message: 'The terrain on the Analyse panel changed before it could be summarised. Run the analysis again.' };
  }
  const ctx = shell.crsService.context();
  const unit = heightUnit(ctx);
  const { payload } = zoneResultOf(result.dtm, run, basis, gridFrameOf(result.dtm, terrain), unit, `OpenLiDARViewer ${__APP_VERSION__}`);
  if (run.area.complete) {
    const [ox, oy] = run.renderOrigin;
    holdZoneSummary({
      name: plan.name,
      payload,
      ...(ctx.verticalUnitToMetres === undefined ? { unitNote: `The scan does not state its height unit. Its heights are taken as ${unit}.` } : {}),
      analysedBasis: basis,
      ring: run.area.polygon.map(([x, y]) => [x - ox, y - oy] as const),
      settings: { rule: ZONE_RULE, edgeTolerance: run.area.edgeTolerance, cellSize: run.area.cellSize },
      result,
      layerId: plan.cloud.id,
      isStale: () => panel.currentResultForProvenance() !== result || shell.getViewer().streamingCloud !== plan.cloud || shell.crsService.crsRevision() !== seen.revision,
    }, (fn) => panel.subscribeResult(fn));
  }
  return { state: 'ready', name: plan.name, summary: payload, notes: zoneNotes(run.area), problems: run.area.problems };
}

/** Read a file and place it on the open scan. */
export async function previewBoundary(shell: BoundaryShell, file: File): Promise<BoundaryPreview | { readonly refusal: string }> {
  const boundary = await readBoundaryFile(file);
  if ('refusal' in boundary) return boundary;
  const plan = planImportedArea(boundary, shell.getViewer(), shell.crsService);
  if ('refusal' in plan) return plan;
  const seen = { plan, revision: shell.crsService.crsRevision() };
  return {
    ...describeBoundaryPlan(plan, shell.crsService.context()),
    run: (signal, line) => runBoundary(shell, boundary, seen, signal, line),
  };
}

/**
 * Call `changed` once `cloud` stops being the open scan, stands beside another
 * one, or is in another coordinate system. Every change to what is open draws a
 * frame, so it is looked at after each one.
 */
function watchScan(shell: BoundaryShell, cloud: AreaPlan['cloud'], changed: () => void): () => void {
  const viewer = shell.getViewer();
  const revision = shell.crsService.crsRevision();
  return viewer.onDrawnFrame(() => {
    if (viewer.streamingCloud !== cloud || viewer.clouds().length > 0 || shell.crsService.crsRevision() !== revision) changed();
  });
}

/** Open the dialog, or say why the open scan takes no boundary file. */
export function openBoundaryAnalysis(shell: BoundaryShell): void {
  const target = boundaryTarget(shell.getViewer(), shell.crsService);
  if ('refusal' in target) {
    shell.toast(target.refusal);
    return;
  }
  openBoundaryDialog({
    scanLabel: target.cloud.name,
    preview: (file) => previewBoundary(shell, file),
    onScanChange: (changed) => watchScan(shell, target.cloud, changed),
  });
}
