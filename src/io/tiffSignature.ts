/**
 * tiffSignature.ts: recognise a TIFF or BigTIFF from its first four bytes, in
 * either byte order. Kept apart from the reader so the open router can route
 * an image without loading it.
 */
export function isTiffHead(head: Uint8Array): boolean {
  if (head.length < 4) return false;
  const le = head[0] === 0x49 && head[1] === 0x49 && head[3] === 0;
  const be = head[0] === 0x4d && head[1] === 0x4d && head[2] === 0;
  return (le && (head[2] === 42 || head[2] === 43)) || (be && (head[3] === 42 || head[3] === 43));
}
