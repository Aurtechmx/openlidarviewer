/**
 * lazDecode.ts
 *
 * Lazy-loaded LAZ decompression path. Hosts the heavyweight imports the LAS
 * loader doesn't need on uncompressed `.las` files:
 *
 *   - `laz-perf` (~100 KB JS glue + WASM bindings)
 *   - the embedded laz-perf WebAssembly bundle (~286 KB base64 blob)
 *
 * Splitting these out of `loadLas.ts` lets Vite emit a separate
 * `lazDecode-*.js` chunk that is only fetched when:
 *
 *   - the user opens a `.laz` file (`loadLas.ts` calls `await import('./lazDecode')`)
 *   - the EPT laszip tile decoder needs the WASM (also via dynamic import)
 *
 * Uncompressed `.las` files never pay the WASM download cost. This was the
 * single biggest contributor to the `loadLas` bundle warning — the WASM
 * blob alone is 286 KB of static content statically imported by every load
 * path.
 *
 * Contract:
 *
 *  - `getLazPerf()` is memoised. The first call instantiates the WASM (~30–50 ms);
 *    every later call returns the same module. The EPT laszip tile decoder
 *    relies on this single-instantiation guarantee for its hot path.
 *  - `decodeLaz()` honours the same `RawPoints` output shape and `stride` /
 *    `onProgress` contract as the inline implementation it replaces.
 */

import { createLazPerf } from 'laz-perf';
import { LoadError } from './loadErrors';
import { FLAG_NOT_A_FLAG } from './lasExtraBytes';
import { LAZ_PERF_WASM_BASE64 } from './lazPerfWasm';
import type { LasHeader } from './lasHeader';
import type { ProgressUpdate } from './loadProgress';
import { makePrng, pickInBucket, STRIDE_SAMPLE_SEED } from './strideSample';
import { assertLazPointCount, type LazChunkRange } from './heavy/lazChunkTable';
import { assertLazOutputFits } from './heavy/lazOutputLimit';
import {
  allocRawPoints,
  decodeContext,
  decodeRecord,
  decodingUpdate,
  finalizeRawColors,
  validityFields,
  type RawPoints,
  type ValidityField,
} from './lasDecodeShared';

/** Decode the embedded base64 laz-perf WASM into bytes for `createLazPerf`. */
function lazPerfWasmBinary(): Uint8Array {
  const binary = atob(LAZ_PERF_WASM_BASE64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** The instantiated laz-perf WASM module. */
export type LazPerfModule = Awaited<ReturnType<typeof createLazPerf>>;

/**
 * Memoised laz-perf WASM module. Instantiating the decoder is the fixed cost
 * of a LAZ load; once this module instance has done it, every later `.laz`
 * file reuses the same module — only the per-file `LASZip` reader is created
 * and freed each time. If instantiation fails the memo is cleared so the next
 * load can retry.
 */
let lazPerfModule: Promise<LazPerfModule> | undefined;

/**
 * exported so the EPT laszip tile decoder can reuse the same
 * cached WASM module. The single-instantiation contract (one WASM compile +
 * initialise per session, ~30-50 ms) is the load-bearing performance
 * guarantee — every EPT tile decode hits the cached path.
 */
export function getLazPerf(): Promise<LazPerfModule> {
  const existing = lazPerfModule;
  if (existing) return existing;
  const mod = createLazPerf({ wasmBinary: lazPerfWasmBinary() }).catch((err: unknown) => {
    lazPerfModule = undefined;
    throw err;
  });
  lazPerfModule = mod;
  return mod;
}

/** What a stream laz-perf stops on is refused with. */
const DECOMPRESSION_FAILED = 'malformed LAZ: decompression failed. The compressed point data is corrupt or truncated.';

/** The bytes put behind the chunk for each decoder of {@link assertLastChunkHoldsPoints}. */
const CHUNK_TAILS = [new Uint8Array(64), Uint8Array.from({ length: 64 }, (_, i) => (i * 167 + 91) & 0xff)];

/**
 * Refuse a LAZ of point formats 0 to 3 whose last chunk holds fewer points than
 * the header leaves for it. Such a chunk stores no point count, and laz-perf
 * reads on past its end and makes points up. A sound chunk decodes from its own
 * bytes alone, so two decoders that find different bytes behind it give the same
 * points. The first point that differs is one the chunk does not hold.
 */
export function assertLastChunkHoldsPoints(
  lazPerf: LazPerfModule,
  chunk: ArrayBuffer | Uint8Array,
  header: Pick<LasHeader, 'pointFormat' | 'pointDataRecordLength'>,
  last: Pick<LazChunkRange, 'firstPointIndex' | 'pointCount'>,
): void {
  if (header.pointFormat > 3) return;
  const length = header.pointDataRecordLength;
  // One record per decoder, then the chunk, then the bytes behind it.
  const points = lazPerf._malloc(2 * length + chunk.byteLength + CHUNK_TAILS[0].length);
  const start = points + 2 * length;
  const decoders = CHUNK_TAILS.map(() => new lazPerf.ChunkDecoder());
  let same = true;
  try {
    lazPerf.HEAPU8.set(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk), start);
    for (const decoder of decoders) decoder.open(header.pointFormat, length, start);
    for (let i = 0; same && i < last.pointCount; i++) {
      for (let d = 0; d < 2; d++) {
        lazPerf.HEAPU8.set(CHUNK_TAILS[d], start + chunk.byteLength);
        decoders[d].getPoint(points + d * length);
      }
      const heap = lazPerf.HEAPU8;
      for (let at = points; same && at < start - length; at++) same = heap[at] === heap[at + length];
    }
  } catch (err) {
    throw new LoadError('malformed-file', DECOMPRESSION_FAILED, undefined, { cause: err });
  } finally {
    for (const decoder of decoders) decoder.delete();
    lazPerf._free(points);
  }
  if (same) return;
  const n = (v: number): string => v.toLocaleString('en-US');
  throw new LoadError(
    'malformed-file',
    `malformed LAZ: the last chunk should hold ${n(last.pointCount)} of the ` +
      `${n(last.firstPointIndex + last.pointCount)} declared points, but it ends sooner: ` +
      'the header count is too high, or the chunk is damaged.',
  );
}

/** A table under which no stored byte is a non-flag, for an absent field. */
const NO_FIELD = new Uint8Array(256);

/** A validity field as the record offset, flag table and bit the decode loop reads; inert when absent. */
function fieldScalars(field: ValidityField | undefined): [number, Uint8Array, number] {
  return field ? [field.at, field.flags, field.bit] : [0, NO_FIELD, 0];
}

/**
 * Decode a compressed `.laz` file via the laz-perf WASM.
 *
 * Stride note: laz-perf decodes records strictly sequentially, so a
 * `stride > 1` cannot skip the decompression work — every record is still
 * decompressed. What stride saves on a `.laz` file is the coordinate transform
 * and the output storage: only one decompressed record per bucket is kept,
 * picked at a jittered offset so the result does not band along the scan lines.
 */
export async function decodeLaz(
  buffer: ArrayBuffer,
  header: LasHeader,
  origin: [number, number, number],
  stride: number,
  onProgress?: (u: ProgressUpdate) => void,
  pointSemantics?: boolean,
): Promise<RawPoints> {
  const ctx = decodeContext(header, origin);
  // Bound the declared count by the file's chunks BEFORE sizing the output
  // arrays or entering the getPoint loop.
  const table = assertLazPointCount(buffer, header, 'LAZ');
  const pointCount = header.pointCount;
  const step = Math.max(1, Math.floor(stride));
  const total = Math.ceil(pointCount / step);

  const lazPerf = await getLazPerf();
  const fileBytes = new Uint8Array(buffer);
  if (table?.last) {
    const { byteOffset, byteLength } = table.last;
    assertLastChunkHoldsPoints(lazPerf, fileBytes.subarray(byteOffset, byteOffset + byteLength), header, table.last);
  }

  const filePtr = lazPerf._malloc(fileBytes.byteLength);
  // Created inside the try so a constructor that throws still frees the file
  // copy above.
  let reader: InstanceType<typeof lazPerf.LASZip> | undefined;
  let pointPtr = 0;
  try {
    reader = new lazPerf.LASZip();
    lazPerf.HEAPU8.set(fileBytes, filePtr);
    // laz-perf looks for the chunk table offset in front of the chunks only.
    if (table) new DataView(lazPerf.HEAPU8.buffer).setBigInt64(filePtr + header.offsetToPointData, BigInt(table.offset), true);
    reader.open(filePtr, fileBytes.byteLength);

    const recordLength = reader.getPointLength();
    pointPtr = lazPerf._malloc(recordLength);

    assertLazOutputFits(total, header, fileBytes.byteLength, { pointSemantics, extraBytes: ctx.extraWidth });
    const out = allocRawPoints(total, ctx.gpsTimeOffset !== null, ctx.rgbOffset !== null, ctx.extended, {
      pointSemantics, hasNir: ctx.nirOffset !== null, extraBytes: ctx.extraWidth, validity: ctx.validity,
    });
    const reportEvery = Math.max(1, Math.floor(pointCount / 20));

    const rand = step > 1 ? makePrng(STRIDE_SAMPLE_SEED) : undefined;
    let bucket = 0;
    let chosen = rand ? pickInBucket(0, step, pointCount, rand) : 0;

    // Every record passes through here at any stride, so a strided decode
    // also notes which validity fields hold a value that is not a flag in a
    // record it does not keep. A field drops out once seen.
    const fields = step > 1 ? validityFields(ctx.validity) : [];
    let pending = fields.reduce((bits, f) => bits | f.bit, 0);
    let notFlag = 0;
    // Up to three fields, unrolled; an absent one reads byte 0 of a table that holds no non-flag.
    const [a0, t0, m0] = fieldScalars(fields[0]);
    const [a1, t1, m1] = fieldScalars(fields[1]);
    const [a2, t2, m2] = fieldScalars(fields[2]);

    let bytes = lazPerf.HEAPU8;
    let heap = new DataView(bytes.buffer);
    for (let i = 0; i < pointCount; i++) {
      reader.getPoint(pointPtr);
      if (bytes !== lazPerf.HEAPU8) {
        bytes = lazPerf.HEAPU8;
        heap = new DataView(bytes.buffer);
      }
      if (pending !== 0) {
        const hit = (t0[bytes[pointPtr + a0]] === FLAG_NOT_A_FLAG ? m0 : 0)
          | (t1[bytes[pointPtr + a1]] === FLAG_NOT_A_FLAG ? m1 : 0)
          | (t2[bytes[pointPtr + a2]] === FLAG_NOT_A_FLAG ? m2 : 0);
        notFlag |= hit;
        pending &= ~hit;
      }
      if (i === chosen && bucket < total) {
        decodeRecord(heap, pointPtr, bucket, ctx, out);
        bucket++;
        if (bucket < total) {
          chosen = rand ? pickInBucket(bucket, step, pointCount, rand) : bucket;
        }
      }
      if (onProgress && i % reportEvery === 0) onProgress(decodingUpdate(bucket, total));
    }
    finalizeRawColors(out); // narrow staged 16-bit RGB once, per-file
    if (step > 1) out.recordsNotFlag = notFlag;
    return out;
  } catch (err) {
    // laz-perf is compiled without exception catching: on a corrupt stream it
    // aborts by throwing a raw Emscripten value (a string such as "<address> -
    // Exception catching is disabled…", or a bare number), or a WebAssembly
    // trap, not an Error from our code. Left alone, that reaches the caller as
    // a non-Error with no category. Only those are rewrapped, and the original
    // stays as the cause. A LoadError (the count guard above), an allocation
    // RangeError and any other Error, such as a TypeError from a bug here, keep
    // their own shape instead of being reported as a corrupt file. Emscripten's
    // abort() throws an Error whose message starts "Aborted(", which is the
    // same corrupt-stream case and is rewrapped too.
    const emscriptenAbort = err instanceof Error && err.message.startsWith('Aborted(');
    if (typeof err === 'string' || typeof err === 'number' || err instanceof WebAssembly.RuntimeError || emscriptenAbort) {
      throw new LoadError('malformed-file', DECOMPRESSION_FAILED, undefined, { cause: err });
    }
    throw err;
  } finally {
    reader?.delete();
    if (pointPtr) lazPerf._free(pointPtr);
    lazPerf._free(filePtr);
  }
}
