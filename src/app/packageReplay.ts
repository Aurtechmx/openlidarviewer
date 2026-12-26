/**
 * packageReplay.ts: builds the terrain of a review package again from the
 * points the package holds, and compares it with the packaged receipt.
 *
 * It needs no scan, session or finding, changes nothing on screen, and leaves
 * the package's own report as it is. Every way it can end is a value.
 */
import type { TerrainCoreParams } from '../terrain/contour/analyseContours';
import { loadComputeTerrainCoreAsync } from '../lazyChunks';
import { method, methodTag } from '../science/methodRegistry';
import { parseAreaReceipt, type AreaReceipt } from '../terrain/export/areaReceipt';
import { receiptPlanProblem } from '../terrain/export/areaReceiptPlan';
import type { ReviewManifest } from '../review/packageManifest';
import { decodeReplayPoints, replayMemoryBytes, REPLAY_MEMORY_LIMIT, type ReplayPoints } from '../review/replayInputs';
import { isSyncFallbackRefused } from '../workers/syncFallbackRefusedError';
import { chunkFailureText, classifyLoadError } from './staleChunkReload';
import { differenceLine, inputChecks, notCheckedText, receiptChecks, replayCheck, replayParams, terrainMethodsOf, uncheckedParts, type AreaReplay, type ReplayCheck } from './areaReceiptReplay';

export type PackagedReplay =
  /** Nothing was compared; the message says why. */
  | { readonly kind: 'stopped'; readonly message: string }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'done'; readonly same: boolean; readonly checks: readonly ReplayCheck[]; /** What the receipt states and no check compares. */ readonly notChecked: readonly string[] };

/** A finished check of a packaged receipt as the review panel shows it. */
export function replayOutcome({ same, checks, notChecked: parts, notes = [] }: Pick<AreaReplay, 'same' | 'checks' | 'notChecked'> & Partial<Pick<AreaReplay, 'notes'>>) {
  const said = { notChecked: notCheckedText(parts), notes };
  return same ? { kind: 'same' as const, ...said } : { kind: 'different' as const, fields: checks.filter((c) => !c.same).map(differenceLine), ...said };
}

type Compute = (xyz: Float32Array, params: TerrainCoreParams, signal: AbortSignal) => Promise<Pick<AreaReplay, 'dtm' | 'execution'>>;

export interface PackagedReplayInput {
  readonly manifest: Pick<ReviewManifest, 'replay' | 'sources'>;
  /** A packaged file whose bytes match their recorded SHA-256, or null. */
  readonly read: (path: string) => Promise<Uint8Array | null>;
  readonly signal: AbortSignal;
  readonly compute?: Compute;
}

/** In the worker or not at all: the sender chose the settings, and some would block the page for minutes. */
const inTerrainWorker: Compute = async (xyz, params, signal) => (await loadComputeTerrainCoreAsync()).computeTerrainCoreApart(xyz, params, signal, { maxSyncFallbackPoints: 0 });

/** Whether this build has the method a tag names, at that version. */
function hasMethod(tag: string): boolean {
  const entry = method(tag.slice(0, tag.lastIndexOf('@')));
  return !!entry && methodTag(entry) === tag;
}

/** Why a terrain of `points` points on the receipt's grid is not built, or null. */
export function replayMemoryProblem(points: number, { grid, margin }: AreaReceipt): string | null {
  const need = replayMemoryBytes(points, { cols: grid.cols, rows: grid.rows, margin: margin.cells });
  const mib = (n: number): string => Math.ceil(n / 1024 ** 2).toLocaleString('en-US');
  return need > REPLAY_MEMORY_LIMIT ? `Building this terrain needs about ${mib(need)} MiB of memory, over the ${mib(REPLAY_MEMORY_LIMIT)} MiB a replay may take.` : null;
}

/** The checks made on the points before anything is computed. */
const pointChecks = (receipt: AreaReceipt, points: ReplayPoints): ReplayCheck[] =>
  inputChecks(receipt, { ...points, insideUsed: points.inside.reduce((n, v) => n + v, 0) });

export async function replayPackagedTerrain({ manifest, read, signal, compute = inTerrainWorker }: PackagedReplayInput): Promise<PackagedReplay> {
  const stopped = (message: string): PackagedReplay => ({ kind: 'stopped', message });
  const { replay } = manifest;
  if (!replay) return stopped('The package holds no replay inputs.');
  const unknown = replay.algorithm.filter((tag) => !hasMethod(tag));
  if (unknown.length > 0) return stopped(`This version of OLV does not have ${unknown.join(', ')}, which the package names.`);

  const file = async (path: string): Promise<Uint8Array> => {
    const bytes = await read(path);
    if (!bytes) throw new Error(`"${path}" could not be read, or does not match its recorded SHA-256.`);
    return bytes;
  };
  try {
    const receipt = parseAreaReceipt(new TextDecoder().decode(await file(replay.receipt)));
    const problem = receiptPlanProblem(receipt);
    if (problem) return stopped(problem.detail);
    const listed = manifest.sources.find((s) => s.id === replay.sourceId)?.sha256;
    if (listed && receipt.source.sha256 && listed !== receipt.source.sha256) return stopped('The receipt names another scan file than the package does: their SHA-256 values differ.');
    const memory = replayMemoryProblem(replay.rows, receipt);
    if (memory) return stopped(memory);
    if (signal.aborted) return { kind: 'cancelled' };

    const points = decodeReplayPoints(replay.rows, { xyz: await file(replay.xyz), classes: await file(replay.classes), inside: await file(replay.inside) });
    if ('problem' in points) return stopped(`The included points cannot be used: ${points.problem}.`);
    const before = pointChecks(receipt, points);
    const differ = before.filter((c) => !c.same).map((c) => c.name);
    if (differ.length > 0) return stopped(`The included points are not those of the receipt. Different: ${differ.join(', ')}.`);
    if (signal.aborted) return { kind: 'cancelled' };

    const { dtm, execution } = await compute(points.xyz, replayParams(receipt, points, receipt.selection.edgeTolerance), signal);
    if (signal.aborted) return { kind: 'cancelled' };
    const checks = [
      ...receiptChecks(receipt, { inputs: before, dtm }),
      replayCheck('methods', replay.algorithm.join(', '), execution ? terrainMethodsOf(execution).map(methodTag).join(', ') : 'not stated'),
    ];
    return { kind: 'done', same: checks.every((c) => c.same), checks, notChecked: uncheckedParts(receipt, { scan: false, reference: false, wholeFile: false }) };
  } catch (e) {
    if (signal.aborted) return { kind: 'cancelled' };
    if (classifyLoadError(e) === 'stale-chunk') return stopped(chunkFailureText('The terrain worker'));
    if (isSyncFallbackRefused(e)) return stopped('The terrain worker gave no result: it is unavailable, took too long, or stopped on these inputs. Reload the page and try again.');
    return stopped(e instanceof Error ? e.message : String(e));
  }
}
