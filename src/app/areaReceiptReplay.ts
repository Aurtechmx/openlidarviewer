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
import { executedMethodIds, type TerrainExecution } from '../terrain/ground/terrainExecution';
import { methodRef, type MethodRef } from '../science/methodRegistry';
import { AREA_MARGIN_CELLS, type AreaReport } from '../terrain/ground/areaReport';
import type { GridExtent } from '../terrain/ground/groundFilter';
import { AREA_HEIGHT_TOLERANCE, AREA_RECEIPT_RULES, areaResultDigests, type AreaReceipt } from '../terrain/export/areaReceipt';
import { unknownFields } from '../terrain/export/areaReceiptPlan';
import { pointsSha256 } from '../science/pointsSha256';
import { sha256Hex } from '../terrain/export/sha256';
import type { AreaRunFacts } from '../terrain/export/areaRunFacts';
import type { IndexGap } from '../render/streaming/StreamingOctree';
import { indexGapClause } from './indexGapReason';

type Ring = ReadonlyArray<readonly [number, number]>;

/** `[minX, minY, maxX, maxY]` of an outline. */
export function ringSpan(ring: Ring): [number, number, number, number] {
  // A loop, not a spread: a long outline would pass more arguments than a call can take.
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return [minX, minY, maxX, maxY];
}

/** What a file states of its points: how many, and their lowest and highest corner. */
type ScanHeader = Pick<AreaSource['metadata']['header'], 'pointCount' | 'min' | 'max'>;

/** Whether an outline reaches past the extent the file states for its points. */
export function ringReachesPast(ring: Ring, { min, max }: Pick<ScanHeader, 'min' | 'max'>): boolean {
  const [x0, y0, x1, y1] = ringSpan(ring);
  return x0 < min[0] || y0 < min[1] || x1 > max[0] || y1 > max[1];
}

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

/** The grid extent of an area run: the outline's span relative to `origin`, with the edge band around it. */
export function areaExtent(ring: Ring, origin: readonly number[], edgeTolerance: number): GridExtent {
  const [x0, y0, x1, y1] = ringSpan(ring);
  const pad = areaEdgePad(edgeTolerance, ring, origin);
  return { minH1: x0 - origin[0] - pad, minH2: y0 - origin[1] - pad, maxH1: x1 - origin[0] + pad, maxH2: y1 - origin[1] + pad };
}

/** Points inside handed on after `excluded` classes are left out. */
export const groundEligible = (read: Pick<AreaReadResult, 'classification' | 'inside'>, excluded: readonly number[]): number =>
  read.classification.reduce((k, c, i) => k + (read.inside[i] === 1 && !excluded.includes(c) ? 1 : 0), 0);

/** What the open learned about the file's hierarchy. */
interface AreaHierarchy {
  indexGap(): IndexGap | null;
}

/** The read, made incomplete by any gap the open recorded in the file's hierarchy. */
export function withHierarchyGaps(read: AreaReadResult, hierarchy: AreaHierarchy): AreaReadResult {
  const gap = hierarchy.indexGap();
  return gap ? { ...read, complete: false, problems: [...read.problems, indexGapClause(gap)] } : read;
}

export interface ReplayCheck {
  readonly name: string;
  readonly stated: string;
  readonly repeated: string;
  readonly same: boolean;
}

function text(v: unknown): string {
  if (v === null || v === undefined) return 'not stated';
  return Object.is(v, -0) ? '0' : String(v);
}

export function replayCheck(name: string, stated: unknown, repeated: unknown): ReplayCheck {
  return { name, stated: text(stated), repeated: text(repeated), same: (stated ?? null) === (repeated ?? null) };
}

/** The registered ground and surface methods a run took; its own validations give nothing a receipt states. */
export const terrainMethodsOf = (x: TerrainExecution): MethodRef[] =>
  executedMethodIds(x).filter((id) => !id.startsWith('olv.validation.')).map(methodRef);

/** The points a terrain is built from, and how many of them lie inside the area. */
type ReplayInputs = Pick<AreaReadResult, 'xyz' | 'classification' | 'inside' | 'insideUsed'>;

/** The receipt's counts and digests of its points against `points`. */
export function inputChecks({ counts, inputs: stated, settings }: AreaReceipt, points: ReplayInputs): ReplayCheck[] {
  const inputs = areaInputDigests(points);
  return [
    replayCheck('points sent to the estimator', counts.sentToEstimator, points.insideUsed),
    replayCheck('margin points', counts.marginPoints, points.xyz.length / 3 - points.insideUsed),
    replayCheck('points offered to the ground filter', counts.groundEligible, groundEligible(points, settings.excludeClasses ?? [])),
    replayCheck('point positions', stated.xyz, inputs.xyz),
    replayCheck('point classes', stated.classes, inputs.classes),
    replayCheck('inside flags', stated.inside, inputs.inside),
  ];
}

/** What the receipt states of its scan file against the open one. */
export function sourceChecks({ source, area }: Pick<AreaReceipt, 'source' | 'area'>, header: ScanHeader): ReplayCheck[] {
  return [
    replayCheck('points in the scan file', source.pointCount, header.pointCount),
    replayCheck('area reaches past the scan', area.reachesPastSource, ringReachesPast(area.ring, header)),
  ];
}

/** What the receipt states of the read of its scan against the read made again. */
function readChecks({ read: stated, counts, selection }: AreaReceipt, read: AreaReadResult): ReplayCheck[] {
  return [
    replayCheck('read status', stated.status, read.complete ? 'complete' : 'partial'),
    replayCheck('nodes needed', stated.nodesRequired, read.nodesRequired),
    replayCheck('nodes read', stated.nodesRead, read.nodesRead),
    replayCheck('parts not read', stated.problems.length, read.problems.length),
    replayCheck('points selected', counts.selected, read.pointsInside),
    replayCheck('Withheld points left out', counts.withheldExcluded, read.withheldExcluded),
    replayCheck('edge tolerance', selection.edgeTolerance, read.edgeTolerance),
  ];
}

interface ReceiptRules {
  readonly frame: { readonly coordinates: unknown };
  readonly grid: { readonly registration: unknown };
  readonly margin: { readonly use: unknown };
  readonly selection: { readonly edge: unknown; readonly withheld: unknown; readonly thinned: unknown; readonly order: unknown };
  readonly result: { readonly heightTolerance: unknown };
}

/** The rules an area run selects and places its points by, one entry each. */
function rulesOf({ frame, grid, margin, selection, result }: ReceiptRules): string[] {
  return [
    `coordinates ${text(frame.coordinates)}`, `edge ${text(selection.edge)}`, `Withheld points ${text(selection.withheld)}`, `thinned ${text(selection.thinned)}`,
    `order ${text(selection.order)}`, `grid origin at ${text(grid.registration)}`, `margin for ${text(margin.use)}`, `height tolerance ${text(result.heightTolerance)}`,
  ];
}

/** The rules of every version 1 receipt, which the repeat follows. */
const RULES = rulesOf({
  frame: { coordinates: 'source' },
  grid: { registration: AREA_RECEIPT_RULES.registration },
  margin: { use: AREA_RECEIPT_RULES.marginUse },
  selection: { edge: 'included', withheld: 'excluded', thinned: false, order: AREA_RECEIPT_RULES.order },
  result: { heightTolerance: AREA_HEIGHT_TOLERANCE },
});

/** The receipt's rules against {@link RULES}: every rule when they agree, else only those that differ. */
function rulesCheck(receipt: AreaReceipt): ReplayCheck {
  const stated = rulesOf(receipt);
  const differ = RULES.flatMap((rule, i) => (stated[i] === rule ? [] : [i]));
  const line = (rules: readonly string[]): string => (differ.length > 0 ? differ.map((i) => rules[i]) : rules).join('; ');
  return replayCheck('rules', line(stated), line(RULES));
}

/** The settings that build a receipt's terrain again from its points. */
export function replayParams({ settings, area, frame, margin }: AreaReceipt, points: Pick<ReplayInputs, 'classification' | 'inside'>, edgeTolerance: number): TerrainCoreParams {
  const { ring } = area;
  return {
    ...settings,
    classification: points.classification,
    areaReport: areaReportOf(ring, frame.renderOrigin, areaEdgePad(edgeTolerance, ring, frame.renderOrigin), points.inside, margin.cells),
  };
}

/**
 * The receipt's rules, grid, ground count and result against a terrain built
 * again. The grid's origin is compared in source coordinates by the sum that
 * placed it, so an unchanged receipt gives the same number at any position.
 * With `heights`, the packaged surface is compared cell by cell within the
 * receipt's tolerance.
 */
function resultChecks(receipt: AreaReceipt, dtm: DtmGrid, edgeTolerance: number, heights?: ArrayLike<number>): ReplayCheck[] {
  const { area, frame, grid, counts, result, settings } = receipt;
  const digests = areaResultDigests(dtm);
  const size = (e: GridExtent | undefined): string | null => (e ? `${e.maxH1 - e.minH1} x ${e.maxH2 - e.minH2}` : null);
  const checks = [
    rulesCheck(receipt),
    replayCheck('grid', `${grid.cols} x ${grid.rows}`, `${dtm.cols} x ${dtm.rows}`),
    replayCheck('grid origin', grid.origin.join(', '), `${dtm.originH1 + frame.renderOrigin[0]}, ${dtm.originH2 + frame.renderOrigin[1]}`),
    replayCheck('grid extent', size(settings.gridExtent), size(areaExtent(area.ring, frame.renderOrigin, edgeTolerance))),
    replayCheck('grid spacing', grid.cellSize, dtm.cellSizeM),
    replayCheck('accepted ground returns', counts.acceptedGround, dtm.sourcePointCount),
    replayCheck('measured cells', result.measuredCells, digests.measuredCells),
    replayCheck('filled cells', result.filledCells, digests.filledCells),
    replayCheck('support mask', result.supportMask, digests.supportMask),
  ];
  if (!heights) return [...checks, replayCheck('terrain heights', result.heights, digests.heights)];
  let worst = heights.length === dtm.z.length ? 0 : Number.POSITIVE_INFINITY;
  for (let i = 0; i < dtm.z.length; i++) {
    if (dtm.coverage[i] === 0) continue;
    const d = Math.abs(dtm.z[i] - heights[i]);
    worst = Math.max(worst, Number.isFinite(d) ? d : Number.POSITIVE_INFINITY);
  }
  return [...checks, {
    name: 'terrain heights', stated: `within ${result.heightTolerance}`, repeated: `largest difference ${worst}`,
    same: worst <= result.heightTolerance,
  }];
}

/** What a repeat has beside the terrain it built. */
interface Repeated {
  /** {@link inputChecks} of the points, taken before the terrain was built from them. */
  readonly inputs: readonly ReplayCheck[];
  readonly dtm: DtmGrid;
  /** The read of the scan and the scan's header; absent when the points came without the scan. */
  readonly scan?: { readonly read: AreaReadResult; readonly header: ScanHeader };
  readonly heights?: ArrayLike<number>;
}

/** The one list every repeat of a receipt is judged by: the receipt check, the repeat analysis and the package replay. */
export function receiptChecks(receipt: AreaReceipt, { inputs, dtm, scan, heights }: Repeated): ReplayCheck[] {
  return [
    ...(scan ? [...readChecks(receipt, scan.read), ...sourceChecks(receipt, scan.header)] : []),
    ...inputs,
    ...resultChecks(receipt, dtm, scan?.read.edgeTolerance ?? receipt.selection.edgeTolerance, heights),
  ];
}

/**
 * What each setting of a receipt is held to. `checked`: the receipt states it a
 * second time or a check repeats it. `noted`: a new analysis may take another
 * value; the repeat uses the receipt's, and the repeat analysis says so. `app`:
 * an area analysis of the open scan has one value for it. The repeat analysis
 * refuses a receipt with another; the other repeats list it as not checked,
 * because some of these change a density or accuracy figure and nothing the
 * receipt states. Keyed by the type, so a new setting is placed here.
 */
export const RECEIPT_SETTINGS: { readonly [K in keyof Required<AreaReceipt['settings']>]: 'checked' | readonly [held: 'noted' | 'app', name: string] } = {
  cellSizeM: ['noted', 'grid spacing'],
  excludeClasses: ['noted', 'excluded classes'],
  ground: ['app', 'ground filter'],
  trustGroundClassification: ['app', 'use of ground classes'],
  aggregation: ['app', 'height of a cell'],
  interpolation: ['app', 'gap filling'],
  geodesicNodeBudget: ['app', 'gap filling limit'],
  holdoutSeed: ['app', 'held-out sample'],
  samplePointScale: ['app', 'density scale'],
  residentOnly: ['app', 'choice of points'],
  localFrameName: ['app', 'local frame'],
  isGeographic: ['app', 'use of degrees'],
  latitudeDeg: ['app', 'latitude'],
  verticalAxis: ['app', 'up axis'],
  gridExtent: 'checked',
  crs: 'checked',
  horizontalEpsg: 'checked',
  verticalEpsg: 'checked',
  horizontalUnitToMetres: 'checked',
  horizontalScaleKnown: 'checked',
  verticalUnitToMetres: 'checked',
  verticalScaleKnown: 'checked',
  verticalDatum: 'checked',
  sampled: 'checked',
  withheldExcluded: 'checked',
  withheldExcludedCount: 'checked',
};

/** What a repeat compared beyond {@link receiptChecks} without a scan. */
interface Covered {
  /** The points were read from the scan again. */
  readonly scan: boolean;
  /** The settings, coordinate system and units were held to those an analysis of the open scan takes. */
  readonly reference: boolean;
  /** The SHA-256 of the whole scan file was compared, or its absence is said elsewhere. */
  readonly wholeFile: boolean;
}

/** What the receipt states and a repeat does not compare, one entry each. */
export function uncheckedParts(receipt: AreaReceipt, covered: Covered): string[] {
  const { area, source, settings } = receipt;
  const unknown = unknownFields(receipt);
  const taken = (Object.keys(RECEIPT_SETTINGS) as Array<keyof typeof RECEIPT_SETTINGS>).flatMap((key) => {
    const [held, name] = RECEIPT_SETTINGS[key];
    return held === 'app' && settings[key] != null ? [name] : [];
  });
  return [
    ...(covered.scan ? [] : ['facts of the scan (fingerprint, points selected, Withheld points left out, nodes read, edge tolerance, height origin, points in the scan file, whether the area reaches past the scan)', 'corners of the outline against the points']),
    ...(covered.wholeFile ? [] : [`SHA-256 of the whole scan file${source.sha256 ? '' : ' (the receipt states none)'}`]),
    ...(covered.reference ? [] : ['coordinate system and units against those of the scan']),
    ...(covered.reference || taken.length === 0 ? [] : [`settings the repeat took from the receipt (${taken.join(', ')})`]),
    ...(area.heightRange ? ['height range, which the repeat took from the receipt'] : []),
    ...(area.imported ? [`${covered.reference ? 'digest and vertex count' : 'digest, vertex count and placement'} of the boundary file`] : []),
    ...(unknown.length > 0 ? [`fields this version does not know (${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? ` and ${unknown.length - 5} more` : ''})`] : []),
    'names of the area, the scan file and the software',
  ];
}

/** One line for a check that differs. */
export const differenceLine = (c: ReplayCheck): string => `${c.name}: ${c.stated} stated, ${c.repeated} here`;

/** {@link uncheckedParts} as Check a receipt and the review panel word them: how many there are, and one line each. */
export const notCheckedText = (parts: readonly string[]): { readonly summary: string; readonly lines: readonly string[] } => ({
  summary: `Not checked: ${parts.length} parts of the receipt, listed last.`,
  lines: parts.map((name) => `${name}: not checked`),
});

export interface AreaReplay {
  readonly same: boolean;
  readonly checks: readonly ReplayCheck[];
  /** What the receipt states and no check compares. */
  readonly notChecked: readonly string[];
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
  const { source, margin } = receipt;
  const differs = (a: string | null | undefined, b: string | null | undefined): boolean => a != null && b != null && a !== b;
  if (differs(source.headFingerprint, opts.source.sourceDigest) || differs(source.sha256, opts.sourceSha256)) {
    throw new ReceiptRefusalError('This file is not the source the receipt was made from.');
  }
  const read = await readReceiptArea(receipt, opts);
  const inputs = inputChecks(receipt, read);
  const { dtm, execution } = await opts.compute(read.xyz, replayParams(receipt, read, read.edgeTolerance));
  const checks = receiptChecks(receipt, { inputs, dtm, scan: { read, header: opts.source.metadata.header }, heights: opts.heights });
  const notChecked = uncheckedParts(receipt, { scan: true, reference: false, wholeFile: source.sha256 != null && opts.sourceSha256 != null });
  const note = receiptMarginNote(margin.cells);
  return { same: checks.every((c) => c.same), checks, notChecked, notes: note ? [note] : [], dtm, execution, read };
}
