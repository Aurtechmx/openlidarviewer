/**
 * buildPackage.ts: assemble a review package from what the author selected.
 *
 * Small files (session, reports, thumbnails, attachments, comparison outputs)
 * arrive as bytes. A scan the author chose to include arrives as a File and is
 * stored as is, streamed once for its CRC-32 so it is never copied into one
 * buffer. The manifest records each file's SHA-256; a scan's SHA-256 is the
 * whole-file digest the source check already computed.
 *
 * No DOM. Returns the archive as a Blob.
 */
import { compareCodeUnits } from '../canonicalHash';
import { ANALYSIS_KIND_LABEL } from './analysisText';
import type { AnalysisKind } from './analysisRecords';
import { crc32, zipStoreParts, ZIP_MAX_TOTAL_BYTES } from '../convert/zipStore';
import { unsafeEntryName } from '../export/safeText';
import { sha256OfBytes } from '../io/heavy/sha256OfBytes';
import {
  REVIEW_MANIFEST_MAX_BYTES,
  REVIEW_MANIFEST_PATH,
  reviewSelectionProblem,
  REVIEW_PACKAGE_BASE_VERSION,
  REVIEW_PACKAGE_FORMAT,
  REVIEW_PACKAGE_VERSION,
  type ReviewAnalysisEntry,
  type ReviewArtifact,
  type ReviewArtifactType,
  type ReviewComparison,
  type ReviewFinding,
  type ReviewImageLayer,
  type ReviewManifest,
  type ReviewSource,
  type ReviewView,
} from './packageManifest';
import type { ReviewReplayEntry } from './replayEntry';

export interface PackageFile {
  readonly path: string;
  readonly type: Exclude<ReviewArtifactType, 'source'>;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
  /** Name to show the reader, when it differs from the path. */
  readonly name?: string;
}

/** A scan to place in the package. Its SHA-256 must already be known. */
export interface PackageScan {
  readonly sourceId: string;
  readonly path: string;
  readonly file: Blob;
  readonly sha256: string;
}

export interface ReviewPackageInput {
  readonly title: string;
  readonly createdAt: string;
  readonly generator: ReviewManifest['generator'];
  readonly project: Readonly<Record<string, string>>;
  readonly files: readonly PackageFile[];
  readonly scans: readonly PackageScan[];
  readonly sources: readonly Omit<ReviewSource, 'path'>[];
  readonly views: readonly ReviewView[];
  readonly findings: readonly ReviewFinding[];
  readonly comparison?: ReviewComparison;
  readonly imageLayers?: readonly ReviewImageLayer[];
  /** One entry for each file of type `analysis`. With at least one, the package is format 2. */
  readonly analysisRecords?: readonly ReviewAnalysisEntry[];
  /** The entry for the four files of type `replay`. With it, the package is format 2. */
  readonly replay?: ReviewReplayEntry;
}

export interface BuildOptions {
  readonly signal?: AbortSignal;
  /** Fraction of scan bytes read for their CRC-32. */
  readonly onProgress?: (fraction: number) => void;
}

async function crcOfBlob(blob: Blob, onBytes: (n: number) => void, signal?: AbortSignal): Promise<number> {
  const reader = blob.stream().getReader();
  let crc = 0;
  try {
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      const { done, value } = await reader.read();
      if (done) return crc;
      crc = crc32(value, crc);
      onBytes(value.length);
    }
  } finally {
    reader.releaseLock();
  }
}

/** The manifest and archive for `input`. Throws with a plain reason when the selection cannot be packaged. */
export async function buildReviewPackage(
  input: ReviewPackageInput,
  opts: BuildOptions = {},
): Promise<{ readonly manifest: ReviewManifest; readonly blob: Blob }> {
  const analysis = input.analysisRecords ?? [];
  const problem = reviewSelectionProblem(input.findings, analysis.length);
  if (problem) throw new Error(problem);
  const paths = new Set<string>();
  for (const p of [...input.files.map((f) => f.path), ...input.scans.map((s) => s.path)]) {
    const unsafe = unsafeEntryName(p);
    if (unsafe || p === REVIEW_MANIFEST_PATH) throw new Error(`Cannot package "${p}": ${unsafe ?? 'the name is reserved'}.`);
    if (paths.has(p)) throw new Error(`Cannot package "${p}" twice.`);
    paths.add(p);
  }
  for (const il of input.imageLayers ?? []) {
    if (!input.files.some((f) => f.path === il.path && f.type === 'image')) throw new Error(`The image layer ${il.name} has no packaged file.`);
  }
  const analysisFiles = new Set(input.files.filter((f) => f.type === 'analysis').map((f) => f.path));
  for (const r of analysis) if (!analysisFiles.delete(r.path)) throw new Error(`The analysis record ${r.id} has no packaged file.`);
  const [unlisted] = analysisFiles;
  if (unlisted !== undefined) throw new Error(`Cannot package "${unlisted}": no record lists it.`);
  const { replay } = input;
  const replayFiles = input.files.filter((f) => f.type === 'replay').map((f) => f.path).sort(compareCodeUnits);
  if (replayFiles.join() !== (replay ? [replay.receipt, replay.xyz, replay.classes, replay.inside].sort(compareCodeUnits).join() : '')) throw new Error('The replay files are not those the replay entry lists.');
  const sourceIds = new Set(input.sources.map((s) => s.id));
  for (const s of input.scans) {
    if (!sourceIds.has(s.sourceId)) throw new Error(`The included scan "${s.path}" has no source record.`);
    if (!/^[0-9a-f]{64}$/.test(s.sha256)) throw new Error(`The included scan "${s.path}" has no whole-file SHA-256.`);
  }

  const artifacts: ReviewArtifact[] = [];
  const entries: Array<{ name: string; size: number; crc: () => number; parts: Array<Blob | Uint8Array<ArrayBuffer>> }> = [];
  for (const f of input.files) {
    artifacts.push({
      path: f.path,
      type: f.type,
      mediaType: f.mediaType,
      bytes: f.bytes.length,
      sha256: await sha256OfBytes(f.bytes),
      ...(f.name !== undefined ? { name: f.name } : {}),
    });
    const crc = crc32(f.bytes);
    entries.push({ name: f.path, size: f.bytes.length, crc: () => crc, parts: [f.bytes as Uint8Array<ArrayBuffer>] });
  }

  for (const s of input.scans) artifacts.push({ path: s.path, type: 'source', mediaType: 'application/octet-stream', bytes: s.file.size, sha256: s.sha256 });

  const scanPath = new Map(input.scans.map((s) => [s.sourceId, s.path]));
  const sessionFile = input.files.find((f) => f.type === 'session');
  const manifest: ReviewManifest = {
    format: REVIEW_PACKAGE_FORMAT,
    version: analysis.length > 0 || replay ? REVIEW_PACKAGE_VERSION : REVIEW_PACKAGE_BASE_VERSION,
    title: input.title,
    createdAt: input.createdAt,
    generator: input.generator,
    project: input.project,
    session: sessionFile ? sessionFile.path : null,
    reports: input.files.filter((f) => f.type === 'report').map((f) => f.path),
    sources: input.sources.map((s) => (scanPath.has(s.id) ? { ...s, path: scanPath.get(s.id)! } : s)),
    views: input.views,
    findings: input.findings,
    ...(input.comparison ? { comparison: input.comparison } : {}),
    ...(input.imageLayers?.length ? { imageLayers: input.imageLayers } : {}),
    ...(analysis.length > 0 ? { analysisRecords: analysis } : {}),
    ...(replay ? { replay } : {}),
    artifacts,
  };
  const json = new TextEncoder().encode(JSON.stringify(manifest, null, 2) + '\n');
  if (json.byteLength > REVIEW_MANIFEST_MAX_BYTES) throw new Error('The review manifest exceeds 4 MiB. Select fewer findings or shorten their notes.');

  // The scans can be several GB, so they are read after the manifest is known to fit.
  const scanTotal = input.scans.reduce((n, s) => n + s.file.size, 0);
  let read = 0;
  for (const s of input.scans) {
    const crc = await crcOfBlob(
      s.file,
      (n) => {
        read += n;
        opts.onProgress?.(scanTotal > 0 ? read / scanTotal : 1);
      },
      opts.signal,
    );
    entries.push({ name: s.path, size: s.file.size, crc: () => crc, parts: [s.file] });
  }
  const manifestCrc = crc32(json);
  const total = entries.reduce((n, e) => n + e.size + 76 + 2 * e.name.length, json.length + 22);
  if (total > ZIP_MAX_TOTAL_BYTES) throw new Error('The package would be over 4 GiB. Leave the scans out and send them separately.');
  const parts = zipStoreParts<Blob | Uint8Array<ArrayBuffer>>([
    { name: REVIEW_MANIFEST_PATH, size: json.length, crc: () => manifestCrc, parts: [json] },
    ...entries,
  ]);
  return { manifest, blob: new Blob(parts, { type: 'application/zip' }) };
}

/** Most groups of left-out records named in a format 1 copy; the rest are counted. */
const OMITTED_NAMED = 10;

/** Remove the terrain data of each note `drop` accepts from a parsed session file. Returns whether any was removed. */
export function dropTerrainFindings(session: Record<string, unknown>, drop: (annotationId: string) => boolean): boolean {
  let dropped = false;
  for (const a of Array.isArray(session.annotations) ? (session.annotations as Array<Record<string, unknown> | null>) : []) {
    if (typeof a !== 'object' || a === null || !Object.hasOwn(a, 'terrainFinding') || !drop(String(a.id))) continue;
    delete a.terrainFinding;
    dropped = true;
  }
  return dropped;
}

/** The packaged session without terrain data, or the same file when it holds none. */
function plainSession(file: PackageFile): PackageFile {
  const session = JSON.parse(new TextDecoder().decode(file.bytes)) as Record<string, unknown>;
  return dropTerrainFindings(session, () => true) ? { ...file, bytes: new TextEncoder().encode(JSON.stringify(session)) } : file;
}

/**
 * `input` without its analysis records and replay inputs, for an OLV that reads format 1 only.
 * Its session holds no terrain data either. The project details of the copy
 * list what it leaves out.
 */
export function formatOneCopy(input: ReviewPackageInput): { readonly input: ReviewPackageInput; readonly omitted: readonly string[] } {
  const { analysisRecords = [], replay, ...rest } = input;
  const nameOf = new Map(input.sources.map((s) => [s.id, s.name]));
  const groups = new Map<string, { kind: string; sourceId: string; n: number }>();
  for (const r of analysisRecords) {
    const key = JSON.stringify([r.kind, r.sourceId]);
    const g = groups.get(key) ?? { kind: ANALYSIS_KIND_LABEL[r.kind as AnalysisKind], sourceId: r.sourceId, n: 0 };
    g.n++;
    groups.set(key, g);
  }
  const omitted = [...groups.values()].map(({ kind, sourceId, n }) => {
    const what = n === 1 ? kind : `${n} ${kind.toLowerCase().replace(/y$/, 'ie')}s`;
    return `${what} (${nameOf.get(sourceId) ?? sourceId})`;
  });
  if (replay) omitted.unshift(`Terrain replay inputs (${nameOf.get(replay.sourceId) ?? replay.sourceId})`);
  const more = omitted.length - OMITTED_NAMED;
  const text = omitted.slice(0, OMITTED_NAMED).join(', ') + (more > 0 ? ` and ${more} more` : '');
  // A project detail holds at most 2,000 characters.
  return {
    input: { ...rest, files: input.files.filter((f) => f.type !== 'analysis' && f.type !== 'replay').map((f) => (f.type === 'session' ? plainSession(f) : f)), project: omitted.length > 0 ? { ...input.project, 'Not in this copy': text.slice(0, 2000) } : input.project },
    omitted,
  };
}
