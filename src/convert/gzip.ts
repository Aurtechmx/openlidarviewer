/**
 * gzip.ts
 *
 * Gzip-compressed LAS (`.las.gz`), one of the Export panel's compression
 * choices beside LAZ (`lazWrite.ts`). It uses the platform's built-in
 * `CompressionStream`, adds no dependency, shrinks a LAS file about 2 to 4
 * times, and is read by the viewer, by `gunzip` and, once extracted, by PDAL
 * and `las2las`.
 *
 * This is a CONTAINER compression, not LAZ's point-format compression, and
 * the UI labels it as such so a `.las.gz` is not mistaken for a `.laz`.
 *
 * Async by nature (streaming), so it lives at the I/O boundary: `convertCloud`
 * stays synchronous and pure, and the download path awaits this last step.
 */

import type { ConvertedFile } from './types';

/**
 * Gzip a byte buffer using `CompressionStream` (browsers + Node ≥ 18). Throws if
 * the platform lacks it, so the caller can fall back to an uncompressed write
 * rather than silently producing a corrupt file.
 */
export async function gzipBytes(data: Uint8Array): Promise<Uint8Array> {
  const CS = (globalThis as { CompressionStream?: typeof CompressionStream }).CompressionStream;
  if (typeof CS !== 'function') {
    throw new Error('Gzip compression is not available in this browser.');
  }
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CS('gzip'));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

/** True when gzip export can run here. Drives the UI's availability gate. */
export function gzipAvailable(): boolean {
  return typeof (globalThis as { CompressionStream?: unknown }).CompressionStream === 'function';
}

/**
 * Wrap a produced file as its gzip-compressed sibling: `name.las` → `name.las.gz`,
 * `application/gzip` MIME, gzipped bytes. Returns the file untouched when
 * `compress` is false. Only meaningful for binary LAS output.
 */
export async function gzipConvertedFile(
  file: ConvertedFile,
  compress: boolean,
): Promise<ConvertedFile> {
  if (!compress) return file;
  const bytes = await gzipBytes(file.bytes);
  return { filename: `${file.filename}.gz`, mime: 'application/gzip', bytes };
}
