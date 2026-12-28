/**
 * remoteSourceIdentity.ts: what identifies a remote streamed source when its
 * whole file cannot be hashed, and whether a saved record and an open stream
 * name the same object.
 *
 * Sameness needs all three: the same address without credentials, query and
 * fragment, the same fingerprint of the header, VLRs and root hierarchy page
 * (which also covers the file size), and the same strong ETag from the server.
 * A weak or missing ETag is not enough, since the point data are never read
 * whole. Two addresses that differ only in their query (`?file=A` and
 * `?file=B` on one host and path) share one stored address, so for them the
 * fingerprint and the ETag alone tell the files apart.
 *
 * A stream with no fingerprint, as a 3D Tiles tileset has none, is recorded by
 * its address alone. One address can serve other data later, so that record is
 * never taken as sameness.
 *
 * Pure apart from a WeakMap keyed on the open stream.
 */

export interface RemoteIdentity {
  /** Address without credentials, query and fragment, as `canonicalSource` keeps it. */
  readonly address: string;
  /** Set when the address leaves out a query string or sign-in the stream was opened with. Not compared. */
  readonly addressPartial?: true;
  /** Fingerprint of the head and root hierarchy page, as `sourceDigest`. Absent when the stream has none. */
  readonly headFingerprint?: string;
  /** Strong ETag at open, verbatim. Kept beside a fingerprint only. */
  readonly etag?: string;
}

const etags = new WeakMap<object, string>();

/** Record the strong ETag a stream was opened with. */
export function rememberStrongEtag(stream: object, etag: string | null): void {
  if (etag) etags.set(stream, etag);
}

export function strongEtagOf(stream: object): string | null {
  return etags.get(stream) ?? null;
}

/** The identity of an open stream, or null without an address. */
export function remoteIdentity(address: string | null, headFingerprint: string | null | undefined, etag: string | null, addressPartial = false): RemoteIdentity | null {
  if (!address) return null;
  return { address, ...(addressPartial ? { addressPartial: true as const } : {}), ...(headFingerprint ? { headFingerprint, ...(etag ? { etag } : {}) } : {}) };
}

/** What was compared and what differed, for the restore and its dialog. */
interface RemoteComparison {
  readonly same: boolean;
  /** One sentence: on what basis, or why sameness is not shown. */
  readonly basis: string;
}

export const REMOTE_SAME_BASIS =
  'the address, the fingerprint of the header and root hierarchy page, and the server’s strong ETag match the session record; the point data were not hashed';

export function compareRemote(saved: RemoteIdentity | undefined, open: RemoteIdentity | null | undefined): RemoteComparison | null {
  if (!saved || !open) return null;
  if (saved.address !== open.address) return { same: false, basis: 'the stream address differs from the one the session records' };
  if (!saved.headFingerprint || !open.headFingerprint) {
    return { same: false, basis: `the address matches, but ${saved.headFingerprint ? 'the open stream has' : 'the session records'} no fingerprint to compare` };
  }
  if (saved.headFingerprint !== open.headFingerprint) {
    return { same: false, basis: 'the header and root hierarchy fingerprint differs from the one the session records' };
  }
  if (!saved.etag || !open.etag) {
    return { same: false, basis: `the address and header fingerprint match, but ${saved.etag ? 'the server sent no strong ETag now' : 'the session records no strong ETag'}, so the point data cannot be confirmed` };
  }
  if (saved.etag !== open.etag) return { same: false, basis: 'the address and header fingerprint match, but the server’s ETag differs' };
  return { same: true, basis: REMOTE_SAME_BASIS };
}
