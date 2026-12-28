/**
 * sourceFingerprint.ts — a cheap, versioned content fingerprint of a source,
 * taken at open from bytes the open already holds or can read in two small
 * slices. It is what the CRS override identity uses to tell two files apart
 * that agree on name, point count, spans and position but hold different
 * bytes.
 *
 * It is not a whole-file digest: an edit confined to the unsampled interior of
 * a static file keeps the fingerprint. That is the trade for never reading the
 * whole file at open. The out-of-core cache, which must never serve stale data,
 * keeps its own whole-file digest (`io/heavy/fileFingerprint.ts`).
 *
 * The result names its scheme, `olvsrc<version>-<kind>:<sha256 hex>`, so a
 * fingerprint taken one way is never compared with one taken another way:
 *
 *   - `file`: the first and last {@link FILE_FINGERPRINT_WINDOW_BYTES} of a
 *     local or fetched file, plus its size.
 *   - `copc`: the head a COPC open parses (header and VLRs) plus the root
 *     hierarchy page, plus the file size.
 *   - `ept`: the canonical manifest plus the root hierarchy document.
 *
 * Each part hashes at most its first {@link FINGERPRINT_PART_MAX_BYTES}.
 *
 * A page served over plain HTTP gives the same fingerprint as a secure one.
 * Fails soft: when a read fails, the fingerprint is null and the identity falls
 * back to its metadata facts.
 */
import { sha256OfBytes } from './heavy/sha256OfBytes';

/** Bumped when any scheme's inputs or layout change. */
export const SOURCE_FINGERPRINT_VERSION = 1;

/** Bytes hashed from each end of a file for the `file` scheme. */
export const FILE_FINGERPRINT_WINDOW_BYTES = 64 * 1024;

/** How the fingerprinted bytes were chosen. */
export type SourceFingerprintKind = 'file' | 'copc' | 'ept';

/** A session may carry a sampled source fingerprint written by an older version. */
export function sessionContentFingerprint(value: unknown): string | undefined {
  return typeof value === 'string' && /^olvsrc[0-9]{1,3}-(file|copc|ept):[a-f0-9]{64}$/.test(value) ? value : undefined;
}

/** A positive conflict needs two fingerprints of the same version and byte-selection scheme. */
export function sessionContentsDiffer(saved: string | undefined, live: string | undefined): boolean {
  return !!saved && !!live && saved !== live && saved.split(':', 1)[0] === live.split(':', 1)[0];
}

/** What the record of a scan states about the file it was read from. */
export interface ScanFileFacts {
  readonly fileName?: string;
  readonly contentFingerprint?: string;
  /** The number of points in the file. */
  readonly sourcePoints?: number;
  readonly epsg?: number;
  readonly sha256?: string;
}

/**
 * Whether two scans are one file, whatever density each was read at: the same
 * sampled content, file name, number of points in the file and EPSG code, and
 * no two whole-file SHA-256 that differ. Extents are not compared, since a
 * sample leaves out points at the edge of the scan.
 */
export function sameScanFile(a: ScanFileFacts, b: ScanFileFacts): boolean {
  return !!a.contentFingerprint && a.contentFingerprint === b.contentFingerprint
    && !!a.fileName && a.fileName.toLowerCase() === b.fileName?.toLowerCase()
    && Number.isFinite(a.sourcePoints) && a.sourcePoints === b.sourcePoints
    && (a.epsg ?? null) === (b.epsg ?? null)
    && !(a.sha256 && b.sha256 && a.sha256.toLowerCase() !== b.sha256.toLowerCase());
}

/**
 * Most bytes hashed from any one part. A part's size is declared by the source
 * (a COPC root hierarchy page, an EPT root document), so an unbounded part
 * would let a hostile file make the hash copy as much as it likes. Only the
 * first this-many bytes of a longer part are hashed; its full length is still
 * in the scheme line, so two parts that differ in length still fingerprint
 * apart.
 */
export const FINGERPRINT_PART_MAX_BYTES = 64 * 1024;

/**
 * Fingerprint an ordered list of byte parts. The hashed stream starts with a
 * line naming the scheme, the total source size and each part's length, so the
 * same bytes split differently, or the same bytes from a source of another
 * size, fingerprint apart. Each part contributes at most
 * {@link FINGERPRINT_PART_MAX_BYTES}. Null, never a throw, when hashing or the
 * buffer it needs fails.
 */
export async function fingerprintParts(
  kind: SourceFingerprintKind,
  totalBytes: number,
  parts: readonly Uint8Array[],
): Promise<string | null> {
  const scheme = `olvsrc${SOURCE_FINGERPRINT_VERSION}-${kind}`;
  try {
    const head = new TextEncoder().encode(`${scheme}|${totalBytes}|${parts.map((p) => p.byteLength).join(',')}\n`);
    const hashed = parts.map((p) => (p.byteLength > FINGERPRINT_PART_MAX_BYTES ? p.subarray(0, FINGERPRINT_PART_MAX_BYTES) : p));
    const buffer = new Uint8Array(head.byteLength + hashed.reduce((n, p) => n + p.byteLength, 0));
    buffer.set(head, 0);
    let offset = head.byteLength;
    for (const p of hashed) {
      buffer.set(p, offset);
      offset += p.byteLength;
    }
    return `${scheme}:${await sha256OfBytes(buffer)}`;
  } catch {
    return null;
  }
}

/**
 * The `file` fingerprint of a Blob: its first and last window and its size.
 * `head`, when given, is a prefix the open already read; it is reused when it
 * covers the first window, so the only extra read is the tail slice.
 */
export async function fileSourceFingerprint(blob: Blob, head?: ArrayBuffer): Promise<string | null> {
  try {
    const size = blob.size;
    const headLen = Math.min(FILE_FINGERPRINT_WINDOW_BYTES, size);
    const first = head && head.byteLength >= headLen
      ? new Uint8Array(head, 0, headLen)
      : new Uint8Array(await blob.slice(0, headLen).arrayBuffer());
    const tailStart = Math.max(headLen, size - FILE_FINGERPRINT_WINDOW_BYTES);
    const last = tailStart < size
      ? new Uint8Array(await blob.slice(tailStart, size).arrayBuffer())
      : new Uint8Array(0);
    return await fingerprintParts('file', size, [first, last]);
  } catch {
    return null;
  }
}

