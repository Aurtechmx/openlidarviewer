/**
 * reportManifest.ts
 *
 * The offline integrity report — the artifact a surveyor hands over.
 *
 * "Story Mode" in a cloud viewer is a slideshow. Here it is a deterministic
 * document that carries the things that actually matter forward: every finding
 * WITH its uncertainty band and caveats, the dataset provenance, the
 * classification edit epoch the numbers were computed at, and the edit audit
 * trail. The whole body is hashed into a content DIGEST, so anyone who receives
 * the report can {@link verifyReportManifest} it and detect a figure — a value,
 * a ± band, a caveat — that was changed without recomputing the digest.
 *
 * Honesty note: the default digest is SHA-256 (v3), an UNKEYED content hash
 * over the body, computed synchronously (see `sha256` in auditLog.ts). A match
 * says the digest agrees with the contents, which catches an accidental edit
 * made without recomputing it. It proves nothing more: anyone who edits a
 * figure can recompute the digest, so it is a self-consistency check, not a
 * signature. It does not say who produced the report. The verifier compares
 * `sourceSha256` with a source file only when the reader picks one, and a
 * match says only that the file's bytes have that SHA-256. The legacy FNV-1a digest is weaker still,
 * and `verifyReport` reports an FNV-1a match as a checksum match only. The `digestAlgorithm` field
 * names the algorithm so the output is self-describing; a caller may inject the
 * older `fnv1a` checksum for a fast, non-cryptographic digest.
 *
 * Deterministic by construction (canonical, key-sorted serialization), so the
 * same inputs always produce the same digest; two parties can confirm they hold
 * the identical report. The timestamp is supplied by the caller rather than read
 * from the clock, so the core stays pure and testable.
 */

import type { CrsOriginRecord } from '../../science/crsOrigin';
import { canonicalize, sha256, type HashFn } from './auditLog';

/** The canonical serializer the digest and the optional signature both cover. */
export { canonicalize };

export const REPORT_MANIFEST_VERSION = 3;

/**
 * Default digest algorithm name stamped into the manifest (self-describing).
 * v3 promotes the default from FNV-1a to SHA-256 — a cryptographic-strength
 * content hash, still synchronous (see `sha256` in auditLog.ts). The digest is
 * deterministic, so verification is unchanged in shape; only the algorithm name
 * and the hash width differ. A caller may still inject `fnv1a` for the old
 * fast checksum.
 */
export const DEFAULT_DIGEST_ALGORITHM = 'SHA-256';

export interface ReportFinding {
  /** Human label, e.g. "Stockpile volume". */
  readonly label: string;
  /**
   * The measured value, or null when the frame refuses it (a grade, angle or
   * length on a geographic CRS). A null finding carries an empty unit and a
   * caveat stating why, and the digest covers the null like any other value.
   */
  readonly value: number | null;
  /** Unit, e.g. "m³" / "m²" / "m". */
  readonly unit: string;
  /** 1σ uncertainty band, if the measurement carries one. */
  readonly sigma?: number;
  /** Confidence tier, e.g. "high" | "medium" | "low". */
  readonly confidence?: string;
  /** Honesty notes attached to this finding. */
  readonly caveats?: readonly string[];
}

export interface ReportManifestInput {
  readonly dataset: {
    readonly id: string;
    readonly crs?: string;
    readonly pointCount?: number;
    /** SHA-256 of the source file bytes, or null with the reason in `sourceSha256Note`. */
    readonly sourceSha256?: string | null;
    readonly sourceSha256Note?: string | null;
    readonly crsOrigin?: CrsOriginRecord;
  };
  /** ISO timestamp, supplied by the caller (keeps the core deterministic). */
  readonly generatedAt: string;
  /**
   * The producing app version (e.g. "0.5.2"), so a later reader can tell whether
   * a newer build would regenerate the report differently (see
   * `exportStaleness.ts`). Optional + additive: a manifest built without it
   * still verifies against its own digest. Covered by the digest once present.
   */
  readonly software?: string;
  /** Every reported number, with its band and caveats. */
  readonly findings: readonly ReportFinding[];
  /**
   * Statements that qualify EVERY figure in this report — an unverified unit
   * scale, an unstated frame. They belong in the manifest rather than beside
   * it: the caller downloads `text` and nothing else, so a caveat that lived
   * only on the returned object never reached the reader, and the file went
   * out asserting metres with nothing to the contrary anywhere in it.
   *
   * Optional and additive, like `software`: a manifest built without them
   * still verifies against its own digest, and once present they are covered
   * by it, so the qualification cannot be stripped without breaking the seal.
   */
  readonly notes?: readonly string[];
  /**
   * The classification edit epoch the findings were computed at — provenance so
   * a later reader can tell whether the cloud was edited after this report.
   */
  readonly classificationEpoch?: number;
  /** The edit audit trail (hash-chained {@link AuditEntry} list), if any. */
  readonly edits?: readonly unknown[];
}

export interface ReportManifest extends ReportManifestInput {
  readonly version: number;
  /** Name of the digest algorithm (e.g. "FNV-1a-32"). Covered by the digest. */
  readonly digestAlgorithm: string;
  /**
   * Content digest over the canonical manifest body. Catches a figure changed
   * without recomputing the digest (accidental or casual edits). NOT a
   * secret-keyed signature — see the file header.
   */
  readonly digest: string;
}

/** Assemble a report manifest and stamp it with a content digest. */
export function buildReportManifest(
  input: ReportManifestInput,
  hashFn: HashFn = sha256,
  digestAlgorithm: string = DEFAULT_DIGEST_ALGORITHM,
): ReportManifest {
  // `digestAlgorithm` is inside the hashed body, so the named algorithm can't be
  // swapped without breaking verification.
  const body = { version: REPORT_MANIFEST_VERSION, digestAlgorithm, ...input };
  const digest = hashFn(canonicalize(body));
  return { ...body, digest };
}

/** Deterministic, canonical serialization for export / transmission. */
export function serializeReportManifest(manifest: ReportManifest): string {
  return canonicalize(manifest);
}

/**
 * Recompute the digest from the manifest body and confirm it matches — returns
 * false if any field was altered after the digest was stamped. Pass the same
 * hashFn that built the manifest (the default matches `DEFAULT_DIGEST_ALGORITHM`).
 */
export function verifyReportManifest(
  manifest: ReportManifest,
  hashFn: HashFn = sha256,
): boolean {
  // An optional signature block sits beside the digest, outside what it covers,
  // so signing a report never changes its digest. See export/reportSignature.ts.
  const { digest, reportSignature: _signature, ...body } = manifest as ReportManifest & { reportSignature?: unknown };
  return hashFn(canonicalize(body)) === digest;
}
