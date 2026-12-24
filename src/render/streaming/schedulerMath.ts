/**
 * schedulerMath.ts: the small pure helpers of the streaming scheduler.
 */

/** Euclidean distance between two points. */
export function distance(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** A monotonic millisecond clock, available on both the main thread and Node. */
export function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * bit-equality check on a 4×4 view-projection matrix.
 * The caller's matrix may be a `Float32Array`, a `Float64Array`, or a plain
 * `ArrayLike<number>` (Three.js's `Matrix4.elements` is typed as the broad
 * shape). Iterates the 16 entries; returns true only on exact equality.
 */
export function vpMatches(cached: Float64Array, incoming: ArrayLike<number>): boolean {
  if (incoming.length !== 16) return false;
  for (let i = 0; i < 16; i++) {
    if (cached[i] !== incoming[i]) return false;
  }
  return true;
}

/** copy 16 numbers from the live VP into the cached array. */
export function copyVp(src: ArrayLike<number>, dst: Float64Array): void {
  for (let i = 0; i < 16; i++) dst[i] = src[i];
}

/** The text of a thrown value. */
export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
