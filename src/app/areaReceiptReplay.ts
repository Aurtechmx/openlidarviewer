/**
 * areaReceiptReplay.ts
 *
 * Repeats an area analysis from its receipt and the same source file, and says
 * check by check whether the points, the support mask and the terrain come out
 * the same.
 */
import { EDGE_TEST_CEILING } from '../model/planEdgeIndex';
import { readCopcArea, type AreaReadProgress, type AreaReadResult, type AreaSource } from '../io/copc/copcAreaReader';
import type { ChunkDecoder } from '../io/copc/copcChunkDecode';
import type { TerrainCoreParams } from '../terrain/contour/analyseContours';
import type { DtmGrid } from '../terrain/ground/cellConfidence';
import type { TerrainExecution } from '../terrain/ground/terrainExecution';
import { AREA_MARGIN_CELLS, type AreaReport } from '../terrain/ground/areaReport';
import { areaResultDigests, type AreaReceipt } from '../terrain/export/areaReceipt';
import { pointsSha256 } from '../science/pointsSha256';
import { sha256Hex } from '../terrain/export/sha256';
import type { AreaRunFacts } from '../terrain/export/areaRunFacts';

/** Digests of one area's points, as the receipt states them. */
export function areaInputDigests(read: Pick<AreaReadResult, 'xyz' | 'classification' | 'inside'>): AreaRunFacts['inputs'] {
  return { xyz: pointsSha256(read.xyz), classes: sha256Hex(read.classification), inside: sha256Hex(read.inside) };
}

/** The area report of a run: its ring relative to the points' origin. */
export function areaReportOf(
  ring: ReadonlyArray<readonly [number, number]>, origin: readonly number[], edgeTolerance: number, inside: Uint8Array, marginCells: number,
): AreaReport {
  return { ring: Float64Array.from(ring.flatMap(([x, y]) => [x - origin[0], y - origin[1]])), edgeTolerance, inside, marginCells };
}

/** Room for a point in the edge band after its float32 store. */
export function areaEdgePad(edgeTolerance: number, ring: ReadonlyArray<readonly [number, number]>, origin: readonly number[]): number {
  // A loop, not a spread: a long outline would pass more arguments than a call can take.
  let reach = -Infinity;
  for (const [x, y] of ring) reach = Math.max(reach, Math.abs(x - origin[0]), Math.abs(y - origin[1]));
  return edgeTolerance + reach * 2 ** -22;
}

/** What the open learned about the file's hierarchy. */
interface AreaHierarchy {
  readonly isComplete: boolean;
  readonly errors: readonly string[];
}

/** The read, made incomplete by any gap the open recorded in the file's hierarchy. */
export function withHierarchyGaps(read: AreaReadResult, hierarchy: AreaHierarchy): AreaReadResult {
  if (hierarchy.isComplete) return read;
  const why = hierarchy.errors[0] ?? 'the point total could not be checked';
  return { ...read, complete: false, problems: [...read.problems, `the file's hierarchy is not whole: ${why}`] };
}

export interface ReplayCheck {
  readonly name: string;
  readonly stated: string;
  readonly repeated: string;
  readonly same: boolean;
}

export interface AreaReplay {
  readonly same: boolean;
  readonly checks: readonly ReplayCheck[];
  /** What the checks do not say: a receipt made with settings this version no longer uses. */
  readonly notes: readonly string[];
  readonly dtm: DtmGrid;
  /** The operations the terrain core ran. */
  readonly execution?: TerrainExecution;
  /** The points the repeat read, with any gap of the file's hierarchy counted in. */
  readonly read: AreaReadResult;
}

/** Said when a receipt's margin is not the one an analysis reads now. The repeat keeps the receipt's. */
export function receiptMarginNote(cells: number): string | null {
  if (cells === AREA_MARGIN_CELLS) return null;
  return `The receipt's margin is ${cells} cells, and this version reads ${AREA_MARGIN_CELLS}. `
    + `The check repeated the receipt's ${cells} cells. A new analysis of this area reads ${AREA_MARGIN_CELLS} cells, so cells near the polygon's edge can differ from the receipt.`;
}

type ReplayCore = Pick<AreaReplay, 'dtm' | 'execution'>;

interface AreaReplayOptions {
  readonly source: AreaSource & { readonly sourceDigest?: string | null };
  readonly decoder: ChunkDecoder;
  /** The open file's hierarchy, so a gap in it counts against the read as it did in the run. */
  readonly hierarchy: AreaHierarchy;
  readonly compute: (xyz: Float32Array, params: TerrainCoreParams) => ReplayCore | Promise<ReplayCore>;
  /** SHA-256 of the source file, when the caller has it. */
  readonly sourceSha256?: string | null;
  /** Heights of the packaged surface on the receipt's grid, relative to the render origin; compared within the stated tolerance. */
  readonly heights?: ArrayLike<number>;
  readonly signal?: AbortSignal;
  readonly onProgress?: (p: AreaReadProgress) => void;
}

/** A repeat refused by design, such as another file than the receipt's source. Its message is meant for the user. */
export class ReceiptRefusalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReceiptRefusalError';
  }
}

/** Read the points a receipt selects from `source`, by the receipt's own margin, height range and origin. */
export async function readReceiptArea(receipt: AreaReceipt, opts: Pick<AreaReplayOptions, 'source' | 'decoder' | 'hierarchy' | 'signal' | 'onProgress'>): Promise<AreaReadResult> {
  return withHierarchyGaps(await readCopcArea({
    source: opts.source, decoder: opts.decoder, ring: receipt.area.ring, heightRange: receipt.area.heightRange, renderOrigin: receipt.frame.renderOrigin, margin: receipt.margin.distance, signal: opts.signal, onProgress: opts.onProgress,
    ...(receipt.area.imported ? { edgeTestCeiling: EDGE_TEST_CEILING } : {}),
  }), opts.hierarchy);
}

/** Repeat the analysis a receipt describes. Throws a {@link ReceiptRefusalError} when the source is not the stated one. */
export async function reproduceAreaReceipt(receipt: AreaReceipt, opts: AreaReplayOptions): Promise<AreaReplay> {
  const { source, frame, margin, grid, counts } = receipt;
  const differs = (a: string | null | undefined, b: string | null | undefined): boolean => a != null && b != null && a !== b;
  if (differs(source.headFingerprint, opts.source.sourceDigest) || differs(source.sha256, opts.sourceSha256)) {
    throw new ReceiptRefusalError('This file is not the source the receipt was made from.');
  }
  const checks: ReplayCheck[] = [];
  const check = (name: string, stated: unknown, repeated: unknown): void => {
    checks.push({ name, stated: String(stated), repeated: String(repeated), same: stated === repeated });
  };
  const read = await readReceiptArea(receipt, opts);
  check('read status', receipt.read.status, read.complete ? 'complete' : 'partial');
  check('points selected', counts.selected, read.pointsInside);
  check('points sent to the estimator', counts.sentToEstimator, read.insideUsed);
  check('margin points', counts.marginPoints, read.xyz.length / 3 - read.insideUsed);
  const inputs = areaInputDigests(read);
  check('point positions', receipt.inputs.xyz, inputs.xyz);
  check('point classes', receipt.inputs.classes, inputs.classes);
  check('inside flags', receipt.inputs.inside, inputs.inside);

  const { dtm, execution } = await opts.compute(read.xyz, {
    ...receipt.settings,
    classification: read.classification,
    areaReport: areaReportOf(receipt.area.ring, frame.renderOrigin, areaEdgePad(read.edgeTolerance, receipt.area.ring, frame.renderOrigin), read.inside, margin.cells),
  });
  const digests = areaResultDigests(dtm);
  check('grid', `${grid.cols} x ${grid.rows}`, `${dtm.cols} x ${dtm.rows}`);
  check('accepted ground returns', counts.acceptedGround, dtm.sourcePointCount);
  check('support mask', receipt.result.supportMask, digests.supportMask);
  if (opts.heights) {
    let worst = opts.heights.length === dtm.z.length ? 0 : Number.POSITIVE_INFINITY;
    for (let i = 0; i < dtm.z.length; i++) {
      if (dtm.coverage[i] === 0) continue;
      const d = Math.abs(dtm.z[i] - opts.heights[i]);
      worst = Math.max(worst, Number.isFinite(d) ? d : Number.POSITIVE_INFINITY);
    }
    checks.push({
      name: 'terrain heights', stated: `within ${receipt.result.heightTolerance}`, repeated: `largest difference ${worst}`,
      same: worst <= receipt.result.heightTolerance,
    });
  } else check('terrain heights', receipt.result.heights, digests.heights);
  const note = receiptMarginNote(margin.cells);
  return { same: checks.every((c) => c.same), checks, notes: note ? [note] : [], dtm, execution, read };
}
