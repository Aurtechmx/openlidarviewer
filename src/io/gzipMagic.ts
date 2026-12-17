/** gzipMagic.ts: the gzip and ZIP magic-byte tests, kept apart so the open path can check them without loading the readers. */

/** True when a file starts with the gzip magic bytes (1f 8b). */
export function isGzipHead(head: ArrayBuffer): boolean {
  if (head.byteLength < 2) return false;
  const b = new Uint8Array(head, 0, 2);
  return b[0] === 0x1f && b[1] === 0x8b;
}

/** True when a file named .zip starts with a ZIP signature (PK 03 04, or PK 05 06 for an empty archive). */
export function isZipScanCandidate(name: string, head: ArrayBuffer): boolean {
  if (!/\.zip$/i.test(name) || head.byteLength < 4) return false;
  const b = new Uint8Array(head, 0, 4);
  return b[0] === 0x50 && b[1] === 0x4b && ((b[2] === 3 && b[3] === 4) || (b[2] === 5 && b[3] === 6));
}
