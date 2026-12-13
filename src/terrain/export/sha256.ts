/**
 * sha256.ts
 *
 * A small, synchronous, dependency-free SHA-256 (FIPS 180-4) over raw bytes.
 *
 * Why hand-rolled rather than WebCrypto: the export path that consumes it
 * (`buildDemPackage` → `buildZip`) is deterministic and SYNCHRONOUS, mirroring
 * the hand-rolled CRC-32 in `zipStore.ts`. `crypto.subtle.digest` is async-only,
 * which would force every ZIP builder and its tests to become async for no
 * behavioural gain. A pure sync digest keeps the deliverable assembly one
 * straight-line function and lets the integrity manifest be unit-tested against
 * the published FIPS vectors without a WebCrypto shim.
 *
 * Pure and deterministic. ~2–3 MB/s in JS — fine for the KB-to-MB text/raster
 * files in a terrain deliverable; not intended for hashing whole point clouds.
 */

// Round constants: first 32 bits of the fractional parts of the cube roots of
// the first 64 primes (FIPS 180-4 §4.2.2).
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

/** Compute the raw 32-byte SHA-256 digest of `bytes`. */
export function sha256Bytes(bytes: Uint8Array): Uint8Array {
  // Initial hash values: fractional parts of the square roots of the first 8 primes.
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;

  // The byte count as a plain unsigned integer, so the padding index is a number.
  const len = bytes.byteLength >>> 0;
  const bitLen = len * 8;
  // Padded length: message + 0x80 + zeros + 8-byte length, up to a 64-byte multiple.
  const padded = new Uint8Array((len + 1 + 8 + 63) & ~63);
  padded.set(bytes);
  padded[len] = 0x80;
  // 64-bit big-endian bit length in the final 8 bytes (high word is 0 for our sizes).
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(padded.length - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }

  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((hv, i) => odv.setUint32(i * 4, hv >>> 0, false));
  return out;
}

/** Compute the lowercase hex SHA-256 digest of `bytes`. */
export function sha256Hex(bytes: Uint8Array): string {
  const d = sha256Bytes(bytes);
  let s = '';
  for (const b of d) s += b.toString(16).padStart(2, '0');
  return s;
}

/** One file of a deliverable, as the ZIP builders carry them. */
export interface NamedBytes {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/**
 * A `SHA256SUMS` integrity manifest over `entries`, in the standard
 * `sha256sum` format (`<lowercase-hex>\u2420\u2420<name>`, one per line).
 *
 * It covers every file in the deliverable except itself, per the `sha256sum`
 * convention, so a recipient can run `sha256sum -c` and confirm nothing was
 * truncated or altered in transit.
 *
 * Here rather than in a package module because both deliverables write one and
 * a recipient checks them the same way. It lived in the DEM package and the
 * contour package inlined the same expression, which is the kind of duplicate
 * that stays correct right up until one of them is changed.
 */
export function buildSha256Manifest(entries: readonly NamedBytes[]): string {
  return entries.map((e) => `${sha256Hex(e.bytes)}  ${e.name}`).join('\n') + '\n';
}
