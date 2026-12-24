/**
 * inspectTerrain.ts: the levels, reasons and groups of one terrain grid, and
 * the optional step search, as jobs that hold plain values and typed arrays.
 *
 * {@link inspectionRequest} copies what a job reads, so the terrain result on
 * screen keeps its own arrays. {@link runInspectionJob} is what the worker runs.
 *
 * Pure: no DOM, no three.js.
 */
import { attentionOf, type AttentionScale } from '../export/attentionInputs';
import { ATTENTION_NO_DATA } from '../export/demAttention';
import type { DtmGrid } from '../ground/cellConfidence';
import { gridIdentity, type GridFrame } from '../ground/gridIdentity';
import { LIVE_SUPPORT } from '../ground/supportMasks';
import { checkGridBudget, DEFAULT_SOFT_MAX_CELLS, DEFAULT_SOFT_MAX_CPU_BYTES } from '../quality/gridBudget';
import { GROUP_FIELDS, groupAttention, inspectedMask, type GroupTable } from './attentionGroups';
import { findSteps, type StepPreview, type StepThresholds } from './stepPreview';

/** One finished analysis and the frame it is read in. */
export interface InspectionSource {
  readonly dtm: DtmGrid;
  readonly scale: AttentionScale;
  /** Per-cell range of an ensemble run on this same grid, or null when there is none. */
  readonly sensitivityRange: Float32Array | null;
  readonly worldOrigin: { readonly x: number; readonly y: number; readonly z: number };
  readonly frame: GridFrame;
}

type GridCopy = Pick<
  DtmGrid,
  'z' | 'coverage' | 'counts' | 'confidence' | 'interpDistanceCells' | 'selection' | 'cols' | 'rows' | 'cellSizeM' | 'originH1' | 'originH2' | 'horizontalEpsg' | 'verticalEpsg'
>;

export interface AttentionRequest extends Omit<InspectionSource, 'dtm'> {
  readonly kind: 'attention';
  readonly jobId: string;
  readonly grid: GridCopy;
}

export interface StepRequest {
  readonly kind: 'steps';
  readonly jobId: string;
  readonly grid: Pick<GridCopy, 'z' | 'coverage' | 'selection' | 'cols' | 'rows'>;
  readonly verticalUnitToMetres: number;
  readonly thresholds: StepThresholds;
}
export type InspectionRequest = AttentionRequest | StepRequest;

/** Cells of the inspected grid. Cells outside a selected area are in none of the counts. */
export interface InspectionCounts {
  readonly measured: number;
  readonly interpolated: number;
  /** Cells with no height. */
  readonly missing: number;
  /** Measured cells whose residual was tried. */
  readonly sampled: number;
  /** Sampled cells that had a measured neighbour, and so have a residual. */
  readonly reconstructed: number;
  /** Measured cells the sampling skipped. */
  readonly unsampled: number;
  /** Every k-th measured cell was tried. */
  readonly stride: number;
  /** Cells at level 0, 1, 2 and 3. */
  readonly levels: readonly [number, number, number, number];
  /** Measured cells with no level, because the sampling skipped them and no other input flags them. */
  readonly unresolved: number;
}

export interface Inspection {
  readonly gridId: string;
  readonly cols: number;
  readonly rows: number;
  /** 0 to 3, or 255 where the level is not known. Read only where `mask` is 1. */
  readonly level: Uint8Array;
  readonly reason: Uint8Array;
  /** 1 on each cell the DEM writes a height for, inside the selected area. */
  readonly mask: Uint8Array;
  readonly labels: Int32Array;
  readonly table: GroupTable;
  readonly counts: InspectionCounts;
  readonly sensitivityIncluded: boolean;
}
export type InspectionReply = { readonly jobId: string } & (
  | { readonly ok: true; readonly kind: 'attention'; readonly value: Inspection }
  | { readonly ok: true; readonly kind: 'steps'; readonly value: StepPreview }
  | { readonly ok: false; readonly error: string }
);

/**
 * Bytes per cell at the largest moment of a job: the copied inputs, the
 * residual, and then either the arrays behind the cell states or the levels,
 * labels, queue and group rows. The second is counted with one group per cell,
 * the most a grid can hold.
 */
const INPUT_BYTES = 4 + 1 + 4 + 4 + 4 + 1 + 4; // z, coverage, counts, confidence, distance, selection, sensitivity
const RESIDUAL_BYTES = 4 + 1;
const STATE_BYTES = 4 + 4 + 1 + 8 + 4 + 4 + 8 + 4 + 4 + 1 + 1;
const GROUP_BYTES = 1 + 2 + 1 + 4 + 4 + 2 * (GROUP_FIELDS * 4 + 4) + 4 + 4 + 1;
export const INSPECTION_BYTES_PER_CELL = INPUT_BYTES + RESIDUAL_BYTES + Math.max(STATE_BYTES, GROUP_BYTES);

/** The most cells the memory limit leaves room for. */
export const INSPECTION_MAX_CELLS = Math.min(DEFAULT_SOFT_MAX_CELLS, Math.floor(DEFAULT_SOFT_MAX_CPU_BYTES / INSPECTION_BYTES_PER_CELL));

const count = (v: number): string => v.toLocaleString('en-US');
const megabytes = (bytes: number): string => count(Math.round(bytes / (1024 * 1024)));

/** Why the grid is too large to inspect, or null. Read before anything is copied. */
export function inspectionBudgetProblem(grid: { readonly cols: number; readonly rows: number }): string | null {
  const budget = checkGridBudget({ cols: grid.cols, rows: grid.rows, bytesPerCell: INSPECTION_BYTES_PER_CELL });
  if (budget.verdict === 'ready') return null;
  if (budget.cellCount === 0) return budget.reason;
  // In tenths, and one more cell along each side than the division gives.
  let tenths = Math.ceil(Math.sqrt(budget.cellCount / INSPECTION_MAX_CELLS) * 10);
  while ((Math.ceil((grid.cols * 10) / tenths) + 1) * (Math.ceil((grid.rows * 10) / tenths) + 1) > INSPECTION_MAX_CELLS) tenths++;
  return `This grid has ${count(budget.cellCount)} cells, and inspecting it needs up to ${megabytes(budget.cpuBytes)} MB of memory. The limit is ${megabytes(DEFAULT_SOFT_MAX_CPU_BYTES)} MB, or ${count(INSPECTION_MAX_CELLS)} cells. Analyse a smaller area with the clip box, or analyse again with cells at least ${(tenths / 10).toFixed(1)} times as wide.`;
}

export function attentionRequest(source: InspectionSource, jobId: string): AttentionRequest {
  const { dtm } = source;
  return {
    kind: 'attention',
    jobId,
    grid: {
      z: dtm.z.slice(),
      coverage: dtm.coverage.slice(),
      counts: dtm.counts.slice(),
      confidence: dtm.confidence.slice(),
      interpDistanceCells: dtm.interpDistanceCells.slice(),
      ...(dtm.selection ? { selection: dtm.selection.slice() } : {}),
      cols: dtm.cols,
      rows: dtm.rows,
      cellSizeM: dtm.cellSizeM,
      originH1: dtm.originH1,
      originH2: dtm.originH2,
      horizontalEpsg: dtm.horizontalEpsg ?? null,
      verticalEpsg: dtm.verticalEpsg ?? null,
    },
    scale: source.scale,
    sensitivityRange: source.sensitivityRange?.slice() ?? null,
    worldOrigin: source.worldOrigin,
    frame: source.frame,
  };
}

export function stepRequest(dtm: DtmGrid, verticalUnitToMetres: number, thresholds: StepThresholds, jobId: string): StepRequest {
  return {
    kind: 'steps',
    jobId,
    grid: { z: dtm.z.slice(), coverage: dtm.coverage.slice(), ...(dtm.selection ? { selection: dtm.selection.slice() } : {}), cols: dtm.cols, rows: dtm.rows },
    verticalUnitToMetres,
    thresholds,
  };
}

/** The buffers to move with a message. */
export function buffersOf(values: object): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  for (const v of Object.values(values)) {
    if (ArrayBuffer.isView(v)) out.push(v.buffer as ArrayBuffer);
    else if (typeof v === 'object' && v !== null) out.push(...buffersOf(v));
  }
  return out;
}

function inspect(req: AttentionRequest): Inspection {
  const { grid } = req;
  const { bands, residual } = attentionOf(grid as DtmGrid, req.scale, req.sensitivityRange);
  const selection = grid.selection ?? null;
  const mask = inspectedMask(grid.coverage, grid.z, selection);
  const { labels, table } = groupAttention(bands, { cols: grid.cols, rows: grid.rows, coverage: grid.coverage, residual: residual.residual }, mask);
  const levels: [number, number, number, number] = [0, 0, 0, 0];
  let measured = 0;
  let interpolated = 0;
  let missing = 0;
  let unresolved = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0) {
      if (selection === null || selection[i] === 1) missing++;
      continue;
    }
    if (grid.coverage[i] === LIVE_SUPPORT.measured) measured++;
    else interpolated++;
    const lv = bands.level[i]!;
    if (lv === ATTENTION_NO_DATA) unresolved++;
    else levels[lv as 0 | 1 | 2 | 3]++;
  }
  return {
    gridId: gridIdentity(grid, req.worldOrigin, req.frame),
    cols: grid.cols,
    rows: grid.rows,
    level: bands.level,
    reason: bands.reason,
    mask,
    labels,
    table,
    counts: {
      measured,
      interpolated,
      missing,
      sampled: residual.sampledCells,
      reconstructed: residual.residualCells,
      unsampled: residual.measuredCells - residual.sampledCells,
      stride: residual.stride,
      levels,
      unresolved,
    },
    sensitivityIncluded: req.sensitivityRange !== null,
  };
}

export function runInspectionJob(req: InspectionRequest): InspectionReply {
  if (req.kind === 'attention') return { jobId: req.jobId, ok: true, kind: 'attention', value: inspect(req) };
  const { grid, verticalUnitToMetres, thresholds, jobId } = req;
  return { jobId, ok: true, kind: 'steps', value: findSteps({ ...grid, selection: grid.selection ?? null, verticalUnitToMetres }, thresholds) };
}
