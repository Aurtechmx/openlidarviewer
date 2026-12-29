/**
 * strideSample.ts
 *
 * Stratified, jittered subsampling for the fast-load path.
 *
 * Plain decimation — keep record 0, N, 2N, … — aliases badly with the way
 * LiDAR files store points: records are written in scan order, so a fixed
 * stride locks onto the scan geometry, keeps the same phase on every scan
 * line, and the cloud shows regular scan-line banding.
 *
 * Stratified sampling fixes this. The records are split into consecutive
 * buckets of `step`, and one record is taken from each bucket at a *jittered*
 * offset. Every bucket still contributes exactly one point — so the density
 * stays uniform and the kept count is unchanged — but the per-bucket phase is
 * randomised, so there is no periodic structure left to alias.
 *
 * The randomness is a seeded PRNG, so a given file always loads identically
 * and the behaviour is unit-testable. No DOM or three.js dependency.
 */

/** Added to the generator's state for every value drawn. */
const PRNG_STEP = 0x6d2b79f5;

/** Fixed seed for the stride sampler — keeps every load deterministic. */
export const STRIDE_SAMPLE_SEED = 0x9e3779b9;

/**
 * A small, fast, deterministic PRNG (mulberry32). Returns a function that
 * yields successive values in the range [0, 1).
 */
export function makePrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + PRNG_STEP) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The record index chosen within bucket `b` — a jittered offset inside the
 * bucket's `[b*step, (b+1)*step)` range.
 *
 * The offset is drawn across the records the bucket actually holds, not across
 * `step`. When `count` is not a multiple of `step` the final bucket is short,
 * and drawing across the full `step` would land past the end for every
 * overshoot. Clamping those back onto the last record gives it
 * `(step - size + 1) / step` of the bucket's probability instead of `1 / size`:
 * at count 11, step 3 that is two thirds rather than one third, and at
 * count 10, step 100 the last record is drawn about nine times in ten. Drawing
 * across `size` makes every record in every bucket equally likely.
 *
 * Consumes exactly one value from `rand`, so a caller must invoke it once per
 * bucket, in ascending bucket order, for the sampling to be reproducible.
 */
export function pickInBucket(
  b: number,
  step: number,
  count: number,
  rand: () => number,
): number {
  // Two independent guards. `size` narrows the draw to the records the bucket
  // holds, which is what makes the pick uniform. The clamp keeps the return
  // inside the file for every argument, including a bucket at or past the end,
  // which no caller walks but which this exported function must still answer
  // safely: without it, b*step alone lands beyond the last record.
  const size = Math.max(1, Math.min(step, count - b * step));
  return Math.min(count - 1, b * step + Math.floor(rand() * size));
}

/**
 * The record index the sample keeps for bucket `b`, without drawing the
 * buckets before it: the generator's state after `b` draws is known.
 */
export function sampledRecordIndex(b: number, step: number, count: number, seed = STRIDE_SAMPLE_SEED): number {
  return pickInBucket(b, step, count, makePrng((seed + Math.imul(b, PRNG_STEP)) | 0)); // i32-ok: the generator's 32-bit state
}

/**
 * The full set of record indices a stratified stride-decode keeps, in
 * ascending order, one per bucket. Pure; the reference definition of the
 * sampling, and the sample of {@link checkSampleIndices}. (The decoders compute
 * the same indices on the fly via `pickInBucket`, so they never materialise
 * this.)
 */
export function stratifiedSampleIndices(
  count: number,
  step: number,
  seed = STRIDE_SAMPLE_SEED,
): number[] {
  const s = Math.max(1, Math.floor(step));
  const total = count > 0 ? Math.ceil(count / s) : 0;
  const rand = makePrng(seed);
  const out: number[] = [];
  for (let b = 0; b < total; b++) out.push(pickInBucket(b, s, count, rand));
  return out;
}

/** The most points a check of the coordinates of a scan reads. */
const CHECK_SAMPLE = 4096;

/**
 * The points that a check of the coordinates reads: every one of a small scan,
 * else one from each of at most 4,096 equal buckets, at a seeded random place in
 * the bucket. An organised scan repeats its rows in every column, so an even step
 * could read the same row each time.
 */
export function checkSampleIndices(count: number): number[] {
  return stratifiedSampleIndices(count, Math.ceil(count / CHECK_SAMPLE));
}
