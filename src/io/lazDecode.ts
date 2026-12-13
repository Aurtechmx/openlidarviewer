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
import {
  validateDeclaredPointCount,
  compressedBytesPerPointFloor,
} from './validateCount';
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
  // Bound the declared count by the compressed payload BEFORE sizing the
  // output arrays or entering the getPoint loop — the LAZ mirror of the
  // record-length clamp `loadLas.ts` applies to uncompressed files.
  const pointCount = validateDeclaredPointCount(
    header.pointCount,
    buffer.byteLength,
    compressedBytesPerPointFloor(header.pointDataRecordLength),
    'LAZ file',
  );
  const step = Math.max(1, Math.floor(stride));
  const total = Math.ceil(pointCount / step);

  const lazPerf = await getLazPerf();
  const fileBytes = new Uint8Array(buffer);

  const filePtr = lazPerf._malloc(fileBytes.byteLength);
  // Created inside the try so a constructor that throws still frees the file
  // copy above.
  let reader: InstanceType<typeof lazPerf.LASZip> | undefined;
  let pointPtr = 0;
  try {
    reader = new lazPerf.LASZip();
    lazPerf.HEAPU8.set(fileBytes, filePtr);
    reader.open(filePtr, fileBytes.byteLength);

    const recordLength = reader.getPointLength();
    pointPtr = lazPerf._malloc(recordLength);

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
      throw new LoadError(
        'malformed-file',
        'malformed LAZ: decompression failed. The compressed point data is corrupt or truncated.',
        undefined,
        { cause: err },
      );
    }
    throw err;
  } finally {
    reader?.delete();
    if (pointPtr) lazPerf._free(pointPtr);
    lazPerf._free(filePtr);
  }
}
