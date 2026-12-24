import { incrementalSha256Hex } from './incrementalSha256';

/**
 * Lower-case hex SHA-256 of some bytes. Browsers offer `crypto.subtle` only on
 * HTTPS and localhost pages; on a plain HTTP page the digest is computed here.
 */
export async function sha256OfBytes(bytes: Uint8Array | ArrayBuffer): Promise<string> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const subtle = globalThis.crypto?.subtle as SubtleCrypto | undefined;
  if (!subtle) return incrementalSha256Hex(view);
  const digest = await subtle.digest('SHA-256', view as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
