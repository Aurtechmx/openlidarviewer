/** gzipMagic.ts: the gzip magic-byte test, kept apart so the open path can check it without loading the decompressor. */

/** True when a file starts with the gzip magic bytes (1f 8b). */
export function isGzipHead(head: ArrayBuffer): boolean {
  if (head.byteLength < 2) return false;
  const b = new Uint8Array(head, 0, 2);
  return b[0] === 0x1f && b[1] === 0x8b;
}
