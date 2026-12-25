/**
 * copcChunkDecompress.ts
 *
 * laz-perf decompression of one compressed COPC node chunk into raw
 * concatenated LAS records — the WASM half of the worker's decode, extracted
 * from `worker/copcWorker.ts` so the malformed-chunk boundary is unit-testable
 * in Node (the worker file itself needs a `DedicatedWorkerGlobalScope`).
 *
 * laz-perf is compiled without exception catching: on a corrupt LAZ stream its
 * chunk decoder aborts by throwing a raw Emscripten value ("<address> —
 * Exception catching is disabled…"), not an `Error`. That must never surface
 * to a caller, so every failure leaves here as a typed
 * `LoadError('malformed-file', …)` whose message names COPC. The word
 * "malformed" in the messages is deliberate: workers post `error.message`
 * strings across the thread boundary, and `classifyLoadError` keys on it to
 * recover the category on the main thread.
 *
 * Pure — no DOM, no three.js; the caller supplies the instantiated module.
 */

import type { createLazPerf } from 'laz-perf';
import { LoadError } from '../loadErrors';
import { assertCountIsInteger, minLazChunkBytes } from '../validateCount';
import {
  MAX_CHUNK_POINTS,
  MAX_DECODED_ALLOCATION_BYTES,
  MAX_DECODE_PEAK_BYTES,
  withinDecodedByteBudget,
} from '../heavy/heavyByteBudget';
import type { ChunkDecodeMetadata } from './copcChunkDecode';
import { copcDecodedChannelBytes } from './copcChunkDecode';

/** The instantiated laz-perf WASM module. */
export type LazPerfModule = Awaited<ReturnType<typeof createLazPerf>>;

/**
 * Hard ceiling on points in a single COPC node. The hierarchy parser
 * (`copcHierarchy.ts`) accepts any positive int32 point count, but real
 * COPC nodes are bounded in practice — writers target tens of thousands
 * of points per node; even pathological single-node files stay far under
 * this. A node claiming more is malformed, and honouring it would size
 * `pointCount * recordLength` output buffers (plus the decoded attribute
 * arrays in `decodeRecords`) into the gigabytes.
 */
export const MAX_NODE_POINTS = MAX_CHUNK_POINTS;

/**
 * Hard ceiling on a node's DECOMPRESSED size, `pointCount * recordLength`, in
 * bytes. The point cap above bounds the count but not the allocation: a node with
 * a low point count and a huge record length (LAS Extra Bytes reaches 65535 bytes
 * per record) still sizes `new Uint8Array(pointCount * recordLength)` into the
 * gigabytes. COPC is remote and untrusted, so the byte cost is bounded here,
 * before the output buffer is allocated, by the shared decode budget.
 */
export const MAX_DECOMPRESSED_NODE_BYTES = MAX_DECODED_ALLOCATION_BYTES;

/** Records decoded into one WASM heap block before it is copied out. */
export const DECODE_BLOCK_RECORDS = 1024;
/** Byte ceiling on that block, so a huge (Extra Bytes) record takes fewer per block. */
const DECODE_BLOCK_MAX_BYTES = 1024 * 1024;

/** Records per WASM block for a node: up to 1,024, fewer for long records, at least one. */
export function decodeBlockRecords(pointCount: number, recordLength: number): number {
  const byBytes = Math.max(1, Math.floor(DECODE_BLOCK_MAX_BYTES / Math.max(1, recordLength)));
  return Math.max(1, Math.min(DECODE_BLOCK_RECORDS, byBytes, pointCount));
}

/**
 * The true peak resident bytes of decoding one COPC node, the larger of the two
 * phases that never overlap but are each unbounded on their own:
 *
 *   phase 1 (laz-perf decompression) = 2·Bc + B_raw + B_block — the JS-side
 *   compressed buffer plus laz-perf's WASM-heap duplicate of it, both live
 *   while the raw LAS records are staged, and the WASM block records are
 *   decoded into before each copy out ({@link decodeBlockRecords}).
 *
 *   phase 2 (`decodeRecords`) = Bc + B_raw + B_channels — the compressed chunk
 *   the worker still holds, the raw records handed in, and the decoded channel
 *   arrays being filled, all resident at once.
 *
 * Bc is the compressed chunk size, B_raw = pointCount · recordLength, and
 * B_channels is {@link copcDecodedChannelBytes} for the PDRF. The old guard
 * charged only phase 1 (`2·Bc + B_raw`) and so admitted a node whose phase-2
 * working set — where B_channels is a second copy the size of B_raw — blew the
 * budget. Returns the max so a node is refused when EITHER phase exceeds the cap.
 */
export function estimateCopcPeakBytes(
  meta: ChunkDecodeMetadata,
  compressedBytes: number,
  pointCount: number,
): number {
  const bc =
    Number.isFinite(compressedBytes) && compressedBytes >= 0
      ? compressedBytes
      : Number.POSITIVE_INFINITY;
  const rawBytes =
    Number.isFinite(pointCount) && pointCount >= 0 && meta.pointRecordLength > 0
      ? pointCount * meta.pointRecordLength
      : Number.POSITIVE_INFINITY;
  const channelBytes = copcDecodedChannelBytes(
    meta.pointDataRecordFormat,
    pointCount,
    meta.pointSemantics,
  );
  const blockBytes =
    Number.isFinite(pointCount) && pointCount >= 0 && meta.pointRecordLength > 0
      ? decodeBlockRecords(pointCount, meta.pointRecordLength) * meta.pointRecordLength
      : Number.POSITIVE_INFINITY;
  const phase1 = 2 * bc + rawBytes + blockBytes;
  // One mask byte per point when the file declares validity fields.
  const phase2 = bc + rawBytes + channelBytes + (meta.validity && Number.isFinite(pointCount) && pointCount >= 0 ? pointCount : 0);
  return Math.max(phase1, phase2);
}

/**
 * Refuse a chunk of formats 6 to 10 that stores fewer points than the `declared`
 * ones: laz-perf makes up the rest. The count is a uint32 after the first
 * record, and 0 when the writer left it unset.
 */
export function assertStoredPointCount(
  chunk: ArrayBuffer | Uint8Array,
  pointFormat: number,
  recordLength: number,
  declared: number,
): void {
  if (pointFormat < 6 || chunk.byteLength < recordLength + 4) return;
  const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
  const stored = new DataView(bytes.buffer, bytes.byteOffset).getUint32(recordLength, true);
  if (stored === 0 || stored >= declared) return;
  throw new LoadError(
    'malformed-file',
    `malformed COPC node or LAZ chunk: ${declared.toLocaleString('en-US')} points are declared for it, ` +
      `but it stores ${stored.toLocaleString('en-US')}.`,
  );
}

/**
 * Decompress one COPC node chunk into raw concatenated LAS records using
 * laz-perf's per-chunk `ChunkDecoder` — the same `open(pdrf, recordLength,
 * pointer)` + N×`getPoint` contract a C++ COPC reader uses.
 *
 * Throws `LoadError('malformed-file')` when the chunk is too short to be one,
 * when the declared point count is over the limits below, or when laz-perf
 * rejects the stream.
 */
export function decompressChunk(
  lazPerf: LazPerfModule,
  chunk: ArrayBuffer | Uint8Array,
  meta: ChunkDecodeMetadata,
): Uint8Array {
  // laz-perf's ChunkDecoder takes a pointer and no length, and reads past the
  // end of a short input into whatever WASM heap follows it, producing a full
  // set of points without an error. It cannot detect truncation itself, so the
  // chunk is checked against the size the hierarchy declared for the node.
  if (meta.compressedBytes !== undefined && chunk.byteLength !== meta.compressedBytes) {
    throw new LoadError(
      'malformed-file',
      `malformed COPC node chunk: ${chunk.byteLength.toLocaleString('en-US')} bytes where the hierarchy declares ` +
        `${meta.compressedBytes.toLocaleString('en-US')}; the chunk is truncated or misread, so it is not decoded.`,
    );
  }
  // Checks before the output buffer below is sized. The bytes give no ratio to
  // hold the count to, so the count is bounded by the limits that follow; the
  // chunk itself must at least hold its first record and its layer sizes.
  const pointCount = meta.pointCount;
  assertCountIsInteger(pointCount, 'COPC node');
  const leastBytes = minLazChunkBytes(meta.pointDataRecordFormat, meta.pointRecordLength);
  if (pointCount > 0 && chunk.byteLength < leastBytes) {
    throw new LoadError(
      'malformed-file',
      `malformed COPC node: ${pointCount.toLocaleString('en-US')} points are declared for a chunk of ` +
        `${chunk.byteLength.toLocaleString('en-US')} bytes, and any chunk of this format has at least ` +
        `${leastBytes.toLocaleString('en-US')}.`,
    );
  }
  assertStoredPointCount(chunk, meta.pointDataRecordFormat, meta.pointRecordLength, pointCount);
  if (pointCount > MAX_NODE_POINTS) {
    throw new LoadError(
      'malformed-file',
      `malformed COPC: node claims ${pointCount.toLocaleString('en-US')} points ` +
        `(limit ${MAX_NODE_POINTS.toLocaleString('en-US')}).`,
    );
  }
  // Decoded-byte cap: refuse before sizing `pointCount * recordLength` output.
  // A node can pass the point cap yet still stage gigabytes when its record is
  // huge (Extra Bytes), so bound the actual decompressed size, not just the count.
  // Passing the PDRF and `pointSemantics` makes this at least as strict as the
  // channel-array width `decodeRecords` will allocate next, so a node that
  // would only overflow the wider RawPoints allocation (not the raw record
  // buffer itself) is still refused here, before any allocation.
  if (
    !withinDecodedByteBudget(
      pointCount,
      meta.pointRecordLength,
      MAX_DECOMPRESSED_NODE_BYTES,
      meta.pointDataRecordFormat,
      { pointSemantics: meta.pointSemantics },
    )
  ) {
    throw new LoadError(
      'malformed-file',
      `malformed COPC: node of ${pointCount.toLocaleString('en-US')} points × ` +
        `${meta.pointRecordLength} bytes exceeds the ` +
        `${MAX_DECOMPRESSED_NODE_BYTES.toLocaleString('en-US')}-byte decode budget.`,
    );
  }
  // Peak-memory cap: the decoded guard above bounds the OUTPUT buffer, but decode
  // holds several allocations at once across two non-overlapping phases, and each
  // phase is unbounded on its own. Phase 1 (laz-perf decompression) peaks at
  // 2·Bc + B_raw + B_block — the JS compressed buffer, laz-perf's WASM-heap
  // duplicate, the raw records, and the WASM block records are decoded into. Phase 2 (decodeRecords) peaks at Bc + B_raw + B_channels —
  // the compressed chunk the worker still holds, the raw records, and the decoded
  // channel arrays. The old guard charged only phase 1, so a node whose phase-2
  // working set (B_channels is a second B_raw-sized copy) blew the budget slipped
  // through. Bound the MAX of both phases before either malloc.
  const peakBytes = estimateCopcPeakBytes(meta, chunk.byteLength, pointCount);
  if (peakBytes > MAX_DECODE_PEAK_BYTES) {
    throw new LoadError(
      'malformed-file',
      `malformed COPC: node of ${pointCount.toLocaleString('en-US')} points would peak at ` +
        `${peakBytes.toLocaleString('en-US')} bytes, over the ` +
        `${MAX_DECODE_PEAK_BYTES.toLocaleString('en-US')}-byte decode budget ` +
        `(max of laz-perf decompression 2·compressed + raw records + decode block, and decodeRecords ` +
        `compressed + raw records + decoded channel arrays).`,
    );
  }

  const compressed = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
  const recordLength = meta.pointRecordLength;
  // Records land side by side in one WASM block and leave it in one copy,
  // rather than one `subarray` + `set` per record.
  const blockRecords = decodeBlockRecords(pointCount, recordLength);
  const chunkPtr = lazPerf._malloc(compressed.byteLength);
  const blockPtr = lazPerf._malloc(blockRecords * recordLength);
  const decoder = new lazPerf.ChunkDecoder();
  try {
    lazPerf.HEAPU8.set(compressed, chunkPtr);
    decoder.open(meta.pointDataRecordFormat, recordLength, chunkPtr);
    const out = new Uint8Array(pointCount * recordLength);
    for (let i = 0; i < pointCount; i += blockRecords) {
      const n = Math.min(blockRecords, pointCount - i);
      for (let k = 0; k < n; k++) decoder.getPoint(blockPtr + k * recordLength);
      // `HEAPU8` is read after the block — laz-perf may grow (and detach) it.
      out.set(lazPerf.HEAPU8.subarray(blockPtr, blockPtr + n * recordLength), i * recordLength);
    }
    return out;
  } catch (err) {
    if (err instanceof LoadError) throw err;
    // A corrupt LAZ stream — laz-perf aborted with a raw Emscripten value.
    throw new LoadError(
      'malformed-file',
      'malformed COPC node chunk: LAZ decompression failed. The compressed data is corrupt or truncated.',
    );
  } finally {
    decoder.delete();
    lazPerf._free(blockPtr);
    lazPerf._free(chunkPtr);
  }
}
