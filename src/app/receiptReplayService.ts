/**
 * receiptReplayService.ts: repeats an area receipt on the open COPC scan.
 *
 * The receipt check and the repeat analysis both run through here, so both read
 * the same points, on the same scan, in the same terrain worker. Each states
 * the outcome in its own way.
 */
import type { Viewer } from '../render/Viewer';
import type { StreamingPointCloud } from '../render/streaming/StreamingPointCloud';
import type { ChunkDecoder } from '../io/copc/copcChunkDecode';
import { AreaRefusedError, type AreaReadProgress } from '../io/copc/copcAreaReader';
import type { AreaReceipt } from '../terrain/export/areaReceipt';
import type { TerrainCoreParams } from '../terrain/contour/analyseContours';
import { TerrainRefusalError } from '../terrain/ground/horizontalScale';
import { loadComputeTerrainCoreAsync } from '../lazyChunks';
import { ReceiptRefusalError, reproduceAreaReceipt, type AreaReplay } from './areaReceiptReplay';

/** A receipt is a few kilobytes plus its ring; anything far larger is not one. */
export const MAX_RECEIPT_BYTES = 16 * 1024 * 1024;

export type ReplayViewer = Pick<Viewer, 'streamingCloud' | 'streamingDecoder' | 'clouds'>;

export interface ReplayScan {
  readonly cloud: StreamingPointCloud;
  readonly decoder: ChunkDecoder;
}

/** The open COPC scan a receipt can be repeated on, or why there is none. `another` is what to do about a second scan. */
export function replayScanOf(viewer: ReplayViewer, another: string, decoderOverride?: ChunkDecoder): ReplayScan | { readonly refusal: string } {
  const cloud = viewer.streamingCloud;
  const decoder = decoderOverride ?? viewer.streamingDecoder;
  if (!cloud || !decoder || cloud.kind !== 'copc') return { refusal: 'Checking a receipt needs the COPC scan it was made from to be open.' };
  if (viewer.clouds().length > 0) return { refusal: `Another scan is open beside the COPC scan. ${another}` };
  return { cloud: cloud as StreamingPointCloud, decoder };
}

/** Said when a receipt or the scan has no head fingerprint; null when both have one. */
export function unidentifiedSource(receipt: AreaReceipt, scan: ReplayScan): string | null {
  return receipt.source.headFingerprint && scan.cloud.source.sourceDigest
    ? null
    : 'The receipt or the open scan does not identify its source file, so they cannot be shown to be the same file.';
}

/** A repeat that was refused by design; its message is for the user. */
export const isReplayRefusal = (e: unknown): e is Error =>
  e instanceof ReceiptRefusalError || e instanceof AreaRefusedError || e instanceof TerrainRefusalError;

interface ReplayOptions {
  readonly signal: AbortSignal;
  /** Whether the scan the repeat began on is still the open one. A repeat stops at its next chunk once it is not. */
  readonly scanChanged: () => boolean;
  /** SHA-256 of the whole source file, when it was hashed. */
  readonly sourceSha256?: string | null;
  readonly onProgress?: (p: AreaReadProgress) => void;
}

/** Read the receipt's points and build its terrain again. The result is the caller's alone; nothing on screen changes. */
export async function replayReceipt(receipt: AreaReceipt, { cloud, decoder }: ReplayScan, opts: ReplayOptions): Promise<AreaReplay> {
  const watched: ChunkDecoder = {
    decode: (chunk, meta, s) => (opts.scanChanged() ? Promise.reject(new Error('The scan changed.')) : decoder.decode(chunk, meta, s)),
  };
  // The terrain runs in a worker of its own: Cancel ends it at once and leaves
  // any analysis on the shared worker alone.
  const { computeTerrainCoreApart } = await loadComputeTerrainCoreAsync();
  const compute = (xyz: Float32Array, params: TerrainCoreParams) => computeTerrainCoreApart(xyz, params, opts.signal);
  return reproduceAreaReceipt(receipt, {
    source: cloud.source, decoder: watched, hierarchy: cloud.octree, compute, signal: opts.signal, sourceSha256: opts.sourceSha256, onProgress: opts.onProgress,
  });
}
