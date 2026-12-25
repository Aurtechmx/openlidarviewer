/**
 * hashSteps.ts: feed a grid's arrays to a SHA-256 in bounded steps.
 *
 * Each value is written as explicit little-endian bytes through one staging
 * buffer, in array order, with a pause after every {@link SLICE_CELLS} values.
 * The bytes hashed do not depend on where the pauses fall. The caller keeps
 * the arrays unchanged until the digest is read.
 *
 * Pure: no DOM, no I/O, no clock.
 */
import { IncrementalSha256 } from '../io/heavy/incrementalSha256';
import { SLICE_CELLS, type Steps } from '../simulation/simulationSteps';

/** Writes one value of an array at a byte offset. */
type Put = (view: DataView, at: number, value: number) => void;

const putFloat32: Put = (view, at, value) => { view.setFloat32(at, value, true); };
const putFloat64: Put = (view, at, value) => { view.setFloat64(at, value, true); };
const putInt32: Put = (view, at, value) => { view.setInt32(at, value, true); };
const putUint32: Put = (view, at, value) => { view.setUint32(at, value, true); };

function* feed(hasher: IncrementalSha256, values: ArrayLike<number>, width: number, put: Put): Steps<void> {
  const view = new DataView(new ArrayBuffer(Math.min(SLICE_CELLS, values.length) * width));
  const slice = (from: number, to: number): void => {
    for (let i = from; i < to; i++) put(view, (i - from) * width, values[i]!);
    hasher.update(new Uint8Array(view.buffer, 0, (to - from) * width));
  };
  for (let from = 0; from < values.length; from += SLICE_CELLS) {
    slice(from, Math.min(from + SLICE_CELLS, values.length));
    yield;
  }
}

/** Each value as a little-endian Float32, rounded to nearest. */
export const feedFloat32 = (hasher: IncrementalSha256, values: ArrayLike<number>): Steps<void> => feed(hasher, values, 4, putFloat32);
/** Each value as a little-endian Float64. */
export const feedFloat64 = (hasher: IncrementalSha256, values: ArrayLike<number>): Steps<void> => feed(hasher, values, 8, putFloat64);
/** Each value as a little-endian Int32. */
export const feedInt32 = (hasher: IncrementalSha256, values: ArrayLike<number>): Steps<void> => feed(hasher, values, 4, putInt32);
/** Each value as a little-endian Uint32. */
export const feedUint32 = (hasher: IncrementalSha256, values: ArrayLike<number>): Steps<void> => feed(hasher, values, 4, putUint32);

/** Bytes hashed between two pauses. */
const SLICE_BYTES = SLICE_CELLS * 4;

/** Bytes as they are. */
export function* feedBytes(hasher: IncrementalSha256, bytes: Uint8Array): Steps<void> {
  for (let from = 0; from < bytes.length; from += SLICE_BYTES) {
    hasher.update(bytes.subarray(from, from + SLICE_BYTES));
    yield;
  }
}

/** Lowercase hex SHA-256 of `bytes`. */
export function* bytesDigestSteps(bytes: Uint8Array): Steps<string> {
  const hasher = new IncrementalSha256();
  yield* feedBytes(hasher, bytes);
  return hasher.digestHex();
}

/** Lowercase hex SHA-256 of `values` as little-endian Float32. */
export function* float32DigestSteps(values: ArrayLike<number>): Steps<string> {
  const hasher = new IncrementalSha256();
  yield* feedFloat32(hasher, values);
  return hasher.digestHex();
}
