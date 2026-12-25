/**
 * validateCount.ts
 *
 * Shared allocation guard for declared point / record counts.
 *
 * Every binary loader reads a count from a header and then allocates
 * output arrays sized by it — and every one of those headers can arrive
 * from a remote URL. A malformed (or hostile) file that declares 10^12
 * points would otherwise drive a multi-terabyte `TypedArray` allocation
 * before a single record is decoded: at best an opaque RangeError, at
 * worst a tab-killing OOM. The fix is the same everywhere, so it lives
 * here once: bound the declared count by what the bytes we actually
 * hold could plausibly decompress to.
 *
 * The bound is deliberately loose: `minBytesPerPoint` is a conservative floor,
 * because the goal is blocking absurd allocations, not byte-exact validation.
 * It throws and does not clamp, where `loadLas.ts` clamps uncompressed records.
 *
 * It fits a record whose smallest size is known, as in E57. A LASzip stream has
 * no such size per point: a point that continues a regular pattern costs a
 * small part of a bit, so any ratio refuses some valid file. LAZ counts are
 * bounded by the chunk table (`heavy/lazChunkTable.ts`), and a single chunk by
 * {@link minLazChunkBytes} with the limits of `heavy/heavyByteBudget.ts`.
 *
 * Throws the typed {@link LoadError} (`malformed-file`) so the toast
 * explains the failure clearly. The message also contains the word
 * "malformed" on purpose: workers post `error.message` strings across
 * the thread boundary, and `classifyLoadError` keys on that word to
 * recover the category on the main thread.
 *
 * Pure — no DOM, no three.js — safe to import from workers and tests.
 */

import { LoadError } from './loadErrors';
import { minimumRecordLength } from '../lasSemantics';

/**
 * Smallest floor the guard will use, whatever a caller passes.
 *
 * A zero or negative floor makes the bound vacuous, which is the one thing this
 * guard must never be. A hundredth of a byte per point still refuses a header
 * claiming a trillion points behind a kilobyte.
 */
export const MIN_BYTES_PER_POINT_FLOOR = 0.01;

/** Layer sizes a layered chunk stores for the point fields of formats 6 to 10. */
const POINT14_LAYERS = 9;
/** Further layer sizes for colour, near infrared and wave packets, by point format. */
const FORMAT_LAYERS: Readonly<Record<number, number>> = { 7: 1, 8: 2, 9: 1, 10: 3 };

/**
 * Fewest bytes a LASzip chunk of at least one point can have. Every chunk
 * stores its first record uncompressed. A layered chunk (formats 6 to 10)
 * follows it with a uint32 point count and one uint32 size per layer, with one
 * layer per extra byte. What the other points add has no useful lower bound.
 */
export function minLazChunkBytes(
  pointFormat: number,
  recordLength: number,
  layered: boolean = pointFormat >= 6,
): number {
  if (!layered) return recordLength;
  const extraBytes = Math.max(0, recordLength - (minimumRecordLength(pointFormat) ?? recordLength));
  return recordLength + 4 + 4 * (POINT14_LAYERS + (FORMAT_LAYERS[pointFormat] ?? 0) + extraBytes);
}

/** Refuse a count that is not a safe non-negative integer: it poisons array lengths and byte offsets. */
export function assertCountIsInteger(declared: number, context: string): void {
  if (Number.isSafeInteger(declared) && declared >= 0) return;
  throw new LoadError('malformed-file', `malformed ${context}: invalid declared point count (${declared}).`);
}

/**
 * Validate a header-declared point/record count against the bytes that
 * actually back it. Returns the count unchanged when plausible; throws
 * a `malformed-file` {@link LoadError} when the count is not a safe
 * non-negative integer, or when even `minBytesPerPoint` bytes per point
 * could not fit `declared` points into `bytesAvailable`.
 *
 * @param declared        The count the file's header claims.
 * @param bytesAvailable  The bytes actually present (compressed or raw).
 * @param minBytesPerPoint Conservative floor on bytes consumed per point. May
 *                         be fractional; clamped to
 *                         {@link MIN_BYTES_PER_POINT_FLOOR}, because a zero or
 *                         negative floor would make the bound vacuous.
 * @param context         Loader name for the error message
 *                        ("E57 CompressedVector", …).
 */
export function validateDeclaredPointCount(
  declared: number,
  bytesAvailable: number,
  minBytesPerPoint: number,
  context: string,
): number {
  assertCountIsInteger(declared, context);
  const floor = Number.isFinite(minBytesPerPoint)
    ? Math.max(MIN_BYTES_PER_POINT_FLOOR, minBytesPerPoint)
    : MIN_BYTES_PER_POINT_FLOOR;
  const plausibleMax = Math.floor(Math.max(0, bytesAvailable) / floor);
  if (declared > plausibleMax) {
    throw new LoadError(
      'malformed-file',
      `malformed ${context}: header declares ${declared.toLocaleString('en-US')} points, ` +
        `but only ${bytesAvailable.toLocaleString('en-US')} bytes are available ` +
        `(at least ${floor.toFixed(2)} byte(s) per point expected).`,
    );
  }
  return declared;
}
