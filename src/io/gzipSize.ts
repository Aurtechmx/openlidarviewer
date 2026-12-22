/**
 * gzipSize.ts: how large a gzip file's content is, before it is decompressed.
 *
 * The last four bytes of a gzip hold the content's size modulo 4 GiB. The
 * packed size gives a floor, since deflate adds at most a fraction of a
 * percent, and a ceiling, since it cannot pack more than 1032 to 1. A LAS
 * header gives a second floor.
 */
const WRAP = 2 ** 32;
const MAX_DEFLATE_RATIO = 1032;
/** Bytes a LAS may hold past its point records (extended records, waveforms) for its header to set the size. */
const LAS_TAIL_BYTES = 256 * 1024 * 1024;

/** The size a gzip states in its trailer, modulo 4 GiB. */
export async function readGzipIsize(file: Blob): Promise<number> {
  const tail = await file.slice(-4).arrayBuffer();
  return tail.byteLength === 4 ? new DataView(tail).getUint32(0, true) : 0;
}

/**
 * The least size the content of a gzip of `packedBytes` can have when its
 * trailer states `isize`. `lasBytes` is the size a LAS header describes; it
 * counts when a size the trailer allows lies at or just past it. Returns
 * 0 when no size the trailer allows fits the packed size, which a damaged
 * trailer gives.
 */
export function gzipSizeFloor(packedBytes: number, isize: number, lasBytes = 0): number {
  const atLeast = (n: number): number => isize + Math.max(0, Math.ceil((n - isize) / WRAP)) * WRAP;
  const fits = (n: number): boolean => n <= packedBytes * MAX_DEFLATE_RATIO;
  const byPacked = atLeast(packedBytes * 0.99 - 64 * 1024);
  const byLas = atLeast(lasBytes);
  if (byLas > byPacked && byLas - lasBytes <= LAS_TAIL_BYTES && fits(byLas)) return byLas;
  return fits(byPacked) ? byPacked : 0;
}
