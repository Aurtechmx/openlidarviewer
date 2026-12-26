/**
 * openPackage.ts: open a review package for reading.
 *
 * Checks the archive and its manifest before anything else is read, then
 * reads each file on request. Each file is checked against the SHA-256 the
 * manifest lists, so one damaged file fails on its own and the rest of the
 * package stays readable. An included scan is handed on as a slice of the
 * archive; its identity is confirmed by the session source check, which hashes
 * it as it would any opened file.
 *
 * No DOM.
 */
import { readZipDirectory, readZipEntry, zipEntryBlob, ZipReadError, type ZipDirEntry } from '../io/zipRead';
import { sha256OfBytes } from '../io/heavy/sha256OfBytes';
import { parseReviewManifest, REVIEW_MANIFEST_PATH, type ReviewArtifact, type ReviewManifest } from './packageManifest';

/** Largest manifest read. */
const MANIFEST_MAX_BYTES = 4 * 1024 * 1024;

export class ReviewPackageError extends Error {
  readonly problems: readonly string[];
  constructor(message: string, problems: readonly string[] = []) {
    super(message);
    this.name = 'ReviewPackageError';
    this.problems = problems;
  }
}

export type ArtifactRead =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly artifact: ReviewArtifact }
  | { readonly ok: false; readonly reason: 'digest' | 'damaged' | 'missing'; readonly message: string; readonly path: string };

export interface OpenedReviewPackage {
  readonly manifest: ReviewManifest;
  readonly fileName: string;
  /** Read one listed file, checked against its listed SHA-256. */
  readArtifact(path: string): Promise<ArtifactRead>;
  /** An included scan as a File, or null when the scan was not included. */
  sourceFile(sourceId: string): Promise<File | null>;
}

export async function openReviewPackage(file: Blob, fileName = 'review.olvreview'): Promise<OpenedReviewPackage> {
  let dir: ZipDirEntry[];
  try {
    dir = await readZipDirectory(file);
  } catch (e) {
    if (e instanceof ZipReadError) throw new ReviewPackageError(`This file cannot be opened as a review package: ${e.message}`);
    throw e;
  }
  const manifestEntry = dir.find((e) => e.name === REVIEW_MANIFEST_PATH);
  if (!manifestEntry) throw new ReviewPackageError('This ZIP is not an OLV review package: it has no review.json.');
  if (manifestEntry.size > MANIFEST_MAX_BYTES) throw new ReviewPackageError('The package manifest is too large.');
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(await readZipEntry(file, manifestEntry)));
  } catch (e) {
    throw new ReviewPackageError(e instanceof ZipReadError ? `The package manifest cannot be read: ${e.message}` : 'The package manifest cannot be read.');
  }
  const parsed = parseReviewManifest(raw, dir);
  if (!parsed.ok) throw new ReviewPackageError('The package is not valid.', parsed.problems);
  const manifest = parsed.manifest;
  const entries = new Map(dir.map((e) => [e.name, e]));
  const artifacts = new Map(manifest.artifacts.map((a) => [a.path, a]));

  return {
    manifest,
    fileName,
    async readArtifact(path) {
      const artifact = artifacts.get(path);
      const entry = entries.get(path);
      if (!artifact || !entry) return { ok: false, reason: 'missing', message: `"${path}" is not in the package.`, path };
      if (artifact.type === 'source') return { ok: false, reason: 'missing', message: `"${path}" is a scan; open it as a source.`, path };
      if (entry.size !== artifact.bytes) {
        return { ok: false, reason: 'digest', message: `"${path}" does not match its recorded size.`, path };
      }
      let bytes: Uint8Array;
      try {
        bytes = await readZipEntry(file, entry);
      } catch (e) {
        return { ok: false, reason: 'damaged', message: e instanceof Error ? e.message : String(e), path };
      }
      if ((await sha256OfBytes(bytes)) !== artifact.sha256) {
        return { ok: false, reason: 'digest', message: `"${path}" does not match its recorded SHA-256.`, path };
      }
      return { ok: true, bytes, artifact };
    },
    async sourceFile(sourceId) {
      const source = manifest.sources.find((s) => s.id === sourceId);
      if (!source?.path) return null;
      const entry = entries.get(source.path);
      if (!entry) return null;
      const blob = await zipEntryBlob(file, entry);
      return new File([blob], source.name, { type: 'application/octet-stream' });
    },
  };
}
