/**
 * verifyReport.ts
 *
 * The read side of the integrity report: take a report JSON (the artifact a
 * surveyor hands over) and check that its digest still matches its contents.
 *
 * The manifest is self-describing — it names its own digest algorithm — so this
 * verifier picks the matching hash function (SHA-256 for v3+, the legacy FNV-1a
 * for older files) and recomputes the digest over the canonical body. A mismatch
 * means a value, a ± band, a caveat, or the classification epoch was changed
 * without recomputing the digest.
 *
 * What a match means: neither digest is keyed, so anyone who edits the body
 * can recompute a matching digest. A match catches accidental edits only; it
 * does not show who made the report. `cryptographic` records whether the digest is SHA-256
 * or the legacy FNV-1a checksum, and an FNV-1a match is reported as a checksum
 * match, so the file-named algorithm cannot upgrade the wording.
 *
 * Source match: {@link checkReportSource} hashes a file the user picks and
 * compares it with the report's stamped whole-file `sourceSha256`. It is a
 * third verdict, kept apart from the digest and the signature: it says only
 * whether the file's bytes have the recorded SHA-256.
 *
 * Pure: no DOM. The lazy `src/ui/reportVerifier.ts` dialog renders the result.
 */

import { verifyReportManifest, type ReportManifest } from '../render/measure/reportManifest';
import { canonicalize, fnv1a, sha256, type HashFn } from '../render/measure/auditLog';
import { REPORT_SIGNATURE_FIELD, hasRepeatedMemberName, trustedKeyIdFrom, verifyReportSignature, type SignatureVerdict } from './reportSignature';

export interface VerifyReportResult {
  /** The text parsed as JSON and looked like an integrity report. */
  readonly recognised: boolean;
  /** The digest recomputes to the stamped value: it matches the contents. */
  readonly valid: boolean;
  /**
   * The digest is SHA-256. When false, a `valid` match is a fast FNV-1a
   * checksum. Neither is keyed: a match means the digest agrees with the
   * contents, not that nobody edited them and recomputed it.
   */
  readonly cryptographic?: boolean;
  /** Named digest algorithm from the file, if present. */
  readonly algorithm?: string;
  /** Producing app version, if the file carries one (v0.5.2+). */
  readonly software?: string;
  /** Classification edit epoch the findings were computed at, if present. */
  readonly classificationEpoch?: number;
  /** Number of findings in the report. */
  readonly findingsCount?: number;
  /**
   * The signature check, present only when the report carries a signature
   * field. Unsigned reports leave it undefined and read as before.
   */
  readonly signature?: SignatureVerdict;
  /**
   * The source-file comparison, present only once the reader picked a file.
   * Independent of `valid` and `signature`.
   */
  readonly source?: SourceMatchVerdict;
  /** A short, user-facing summary line. */
  readonly reason: string;
}

/** Map a self-described algorithm name to its hash function. */
function hashFnFor(algorithm: string): HashFn | null {
  if (algorithm === 'SHA-256') return sha256;
  if (algorithm === 'FNV-1a-32') return fnv1a;
  return null;
}

/**
 * Verify a report JSON string. Never throws — a malformed file returns a result
 * with `recognised: false` and a reason, so the caller can render it directly.
 */
export function verifyReportFile(jsonText: string): VerifyReportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    return { recognised: false, valid: false, reason: 'This file is not valid JSON.' };
  }
  if (
    typeof raw !== 'object' ||
    raw === null ||
    typeof (raw as { digest?: unknown }).digest !== 'string' ||
    !Array.isArray((raw as { findings?: unknown }).findings)
  ) {
    return { recognised: false, valid: false, reason: 'This is not an OpenLiDARViewer integrity report.' };
  }
  const m = raw as ReportManifest & { software?: unknown; classificationEpoch?: unknown };
  const algorithm = typeof m.digestAlgorithm === 'string' ? m.digestAlgorithm : '';
  const software = typeof m.software === 'string' ? m.software : undefined;
  const classificationEpoch = typeof m.classificationEpoch === 'number' ? m.classificationEpoch : undefined;
  const findingsCount = m.findings.length;

  const hashFn = hashFnFor(algorithm);
  if (!hashFn) {
    return {
      recognised: true, valid: false, algorithm, software, classificationEpoch, findingsCount,
      reason: `Cannot verify: unknown digest algorithm "${algorithm || '(none)'}".`,
    };
  }

  let valid: boolean;
  try {
    valid = verifyReportManifest(m, hashFn);
  } catch {
    // canonicalize refuses a non-finite number (1e999 parses to Infinity) and
    // very deep nesting exhausts the stack. Neither is a report this can check.
    return {
      recognised: true, valid: false, algorithm, software, classificationEpoch, findingsCount,
      reason: 'This file cannot be checked: it holds a number too large to read or is nested too deeply to be a report.',
    };
  }
  // SHA-256 or FNV-1a, the digest is unkeyed: a match is a self-consistency
  // check, never proof of who made the report or which file it came from.
  const cryptographic = algorithm === 'SHA-256';
  let reason: string;
  if (!valid) {
    reason = 'Report has been modified, or the digest does not match its contents.';
  } else if (cryptographic) {
    reason = 'The SHA-256 digest matches the contents. This catches accidental edits, but anyone can recompute the digest after an edit, so it does not show who made the report or that it came from the named source file.';
  } else {
    reason = `The ${algorithm} checksum matches the contents. It is a weaker accidental-edit check than SHA-256: its 32-bit digest gives a much higher chance that a different body has the same checksum. Like any unkeyed digest, anyone can recompute it after an edit.`;
  }
  return {
    recognised: true, valid, cryptographic, algorithm, software, classificationEpoch, findingsCount,
    reason,
  };
}

/**
 * Verify a report, including its optional signature. An unsigned report returns
 * exactly what {@link verifyReportFile} returns. A report with a signature
 * field also gets a {@link SignatureVerdict}; a signature that does not verify,
 * is malformed or is unsupported makes the result invalid. `trustedKeyText` is
 * a public key (JSON) or key id the reader trusts, compared to the signer's.
 * Never throws.
 */
export async function verifyReportFileWithSignature(
  jsonText: string,
  trustedKeyText?: string,
): Promise<VerifyReportResult> {
  let base: VerifyReportResult;
  try {
    base = verifyReportFile(jsonText);
  } catch {
    return { recognised: false, valid: false, reason: 'This file cannot be checked.' };
  }
  if (!base.recognised) return base;
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    return base;
  }
  if (typeof raw !== 'object' || raw === null || !(REPORT_SIGNATURE_FIELD in raw)) return base;

  if (hasRepeatedMemberName(jsonText)) {
    return {
      ...base,
      valid: false,
      signature: {
        status: 'malformed',
        signatureValid: false,
        reason: 'The file repeats a member name, so different tools could read different figures from it.',
      },
      reason: 'A signed report may not repeat a member name. The file repeats one, so different tools could read different figures from it.',
    };
  }

  const wanted = trustedKeyText?.trim() ? trustedKeyText : undefined;
  const trustedId = wanted === undefined ? undefined : await trustedKeyIdFrom(wanted);
  let signature = await verifyReportSignature(raw, canonicalize, trustedId);
  if (wanted !== undefined && trustedId === null && signature.signatureValid) {
    signature = {
      ...signature,
      status: 'valid-unknown-signer',
      reason: 'The text you supplied is not a P-256 public key or key id, so the signer is still unverified.',
    };
  }
  if (!signature.signatureValid) {
    return {
      ...base,
      valid: false,
      signature,
      reason: base.valid
        ? `The report carries a signature that does not verify. ${signature.reason}`
        : base.reason,
    };
  }
  return { ...base, signature };
}

/** The whole-file source digest a report records, or why it records none. */
export type RecordedSource =
  | { readonly sha256: string }
  | { readonly sha256: null; readonly reason: string };

/** What came of picking a source file. */
export type PickedSource =
  | { readonly kind: 'hashed'; readonly sha256: string }
  | { readonly kind: 'read-failed' }
  | { readonly kind: 'cancelled' };

/** Whether a picked file's bytes have the SHA-256 the report records. */
export interface SourceMatchVerdict {
  readonly status: 'match' | 'mismatch' | 'unverified';
  readonly reason: string;
}

/** Hashes a whole file; null when it could not be read in full. */
export type SourceFileDigest = (file: File, signal?: AbortSignal) => Promise<string | null>;

const SHA256_HEX = /^[0-9a-f]{64}$/i;

/** The note an analysis that combined several inputs stamps in place of a digest. */
const MULTIPLE_SOURCES = /combined \d+ sources/;

/** Read the stamped `dataset.sourceSha256` from a report. Never throws. */
export function recordedSourceDigest(jsonText: string): RecordedSource {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    return { sha256: null, reason: 'This file is not a report, so there is no source digest to compare.' };
  }
  const dataset = typeof raw === 'object' && raw !== null ? (raw as { dataset?: unknown }).dataset : undefined;
  const d = typeof dataset === 'object' && dataset !== null ? dataset as { sourceSha256?: unknown; sourceSha256Note?: unknown } : {};
  const sha = d.sourceSha256;
  const note = typeof d.sourceSha256Note === 'string' ? d.sourceSha256Note : '';
  if (typeof sha === 'string' && SHA256_HEX.test(sha)) return { sha256: sha.toLowerCase() };
  if (sha === undefined) {
    return { sha256: null, reason: 'This report records no source digest, so no file can be compared with it. Reports from older versions do not carry one.' };
  }
  if (sha === null && MULTIPLE_SOURCES.test(note)) {
    return { sha256: null, reason: 'This report was made from several source files and records no single source digest, so one file cannot be compared with it.' };
  }
  if (sha === null) {
    return { sha256: null, reason: note ? `This report records no source digest (${note}), so no file can be compared with it.` : 'This report records no source digest, so no file can be compared with it.' };
  }
  return { sha256: null, reason: 'The source digest in this report is not a SHA-256 value, so no file can be compared with it.' };
}

/** Compare a picked file's digest with the recorded one. */
export function sourceMatchVerdict(recorded: RecordedSource, picked: PickedSource): SourceMatchVerdict {
  if (recorded.sha256 === null) return { status: 'unverified', reason: recorded.reason };
  if (picked.kind === 'cancelled') return { status: 'unverified', reason: 'No file was chosen, so the source is unverified.' };
  if (picked.kind === 'read-failed') return { status: 'unverified', reason: 'The file could not be read in full, so the source is unverified.' };
  if (picked.sha256.toLowerCase() === recorded.sha256) {
    return { status: 'match', reason: 'The SHA-256 of the chosen file\'s bytes is the same as the source digest this report records. Only the bytes are compared, not the file name.' };
  }
  return { status: 'mismatch', reason: 'The SHA-256 of the chosen file\'s bytes differs from the source digest this report records.' };
}

/**
 * Hash `file` and compare it with the report's recorded source digest. `null`
 * means the picker was cancelled. Never throws.
 */
export async function checkReportSource(
  jsonText: string,
  file: File | null,
  hash: SourceFileDigest,
  signal?: AbortSignal,
): Promise<SourceMatchVerdict> {
  const recorded = recordedSourceDigest(jsonText);
  if (recorded.sha256 === null || !file) return sourceMatchVerdict(recorded, { kind: 'cancelled' });
  let sha: string | null;
  try {
    sha = await hash(file, signal);
  } catch {
    sha = null;
  }
  return sourceMatchVerdict(recorded, sha ? { kind: 'hashed', sha256: sha } : { kind: 'read-failed' });
}

/** Attach a source verdict without touching the digest or signature verdicts. */
export function withSourceVerdict(result: VerifyReportResult, source: SourceMatchVerdict): VerifyReportResult {
  return { ...result, source };
}
