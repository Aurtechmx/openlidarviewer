/**
 * exportDigests.ts: resolves the source-file SHA-256 for an export: hashed in
 * a worker on first request and cached per File, so a large scan never stalls
 * the page. A streamed scan, or a cloud whose File is not held, resolves to a
 * null digest with the reason (`exportDigestRecord.ts`).
 *
 * Lazy: only export paths load it.
 */
import type { CrsOriginInput } from '../science/crsOrigin';
import {
  exportDigests,
  SOURCE_CANCELLED_NOTE,
  SOURCE_NOT_COMPUTED_NOTE,
  SOURCE_NOT_HELD_NOTE,
  STREAMED_SOURCE_NOTE,
  type ExportDigests,
  type SourceDigest,
} from '../science/exportDigestRecord';
import { cloudFileOf, markSourceDigestFailed, markSourceDigestSettled } from '../io/sourceFiles';
import { analysisInputsOf, isStreamedCloud } from '../io/streamedClouds';
import { sourceCreditsOf, type SourceCredit } from '../model/sourceCredit';
import { sourceContentDigestFromRange } from '../io/heavy/fileFingerprint';
import { LocalOocIndexerClient } from '../io/heavy/worker/localOocIndexerWorkerClient';

/** The credits of the layers a terrain result was sampled from; `fallback` as for its digest. */
export function analysisCredits(result: object, fallback: object | null): readonly SourceCredit[] {
  const inputs = analysisInputsOf(result);
  return inputs ? inputs.credits ?? [] : sourceCreditsOf(fallback);
}

/** Which source an export describes: a static cloud or a streamed one. */
export interface ExportSourceRef {
  readonly key: object;
  readonly streamed: boolean;
}

export type FileDigest = (file: File, signal?: AbortSignal) => Promise<string | null>;

const fileRange = (file: File) => ({
  readRange: (offset: number, length: number) => file.slice(offset, offset + length).arrayBuffer(),
});

/** Whole-file SHA-256 in a worker; in process only where no Worker exists. */
export const wholeFileSha256: FileDigest = async (file, signal) => {
  if (typeof Worker === 'undefined') return sourceContentDigestFromRange(fileRange(file), file.size, signal, (p) => reportProgress(file, p.bytesHashed / p.totalBytes));
  try {
    return await new LocalOocIndexerClient().digest({ file, fileBytes: file.size, signal, onProgress: (p) => reportProgress(file, p.bytesHashed / p.totalBytes) });
  } catch {
    return null;
  }
};

const progress = new WeakMap<File, Set<(fraction: number) => void>>();

function reportProgress(file: File, fraction: number): void {
  for (const fn of progress.get(file) ?? []) fn(fraction);
}

/** Follow the hash of `file`, whoever started it. Returns the unsubscribe. */
export function onDigestProgress(file: File, fn: (fraction: number) => void): () => void {
  const set = progress.get(file) ?? new Set();
  progress.set(file, set.add(fn));
  return () => { set.delete(fn); };
}

/** The one hash of a File that every caller shares, and how many of them have not cancelled. */
interface SharedHash {
  readonly result: Promise<string | null>;
  readonly stop: AbortController;
  waiting: number;
}

const cache = new WeakMap<File, SharedHash>();

/**
 * The source-file digest for `ref`, computed once per File. `signal` cancels
 * the wait of this caller, which returns at once. The hash itself ends when
 * every caller has cancelled; one without a signal never does. A cancelled or
 * failed hash is not cached.
 */
export function sourceDigestOf(
  ref: ExportSourceRef | null | undefined,
  digest: FileDigest = wholeFileSha256,
  signal?: AbortSignal,
): Promise<SourceDigest> {
  if (ref && (ref.streamed || isStreamedCloud(ref.key))) return Promise.resolve({ sha256: null, note: STREAMED_SOURCE_NOTE });
  const file = ref ? cloudFileOf(ref.key) : undefined;
  if (!file) return Promise.resolve({ sha256: null, note: SOURCE_NOT_HELD_NOTE });
  if (signal?.aborted) return Promise.resolve({ sha256: null, note: SOURCE_CANCELLED_NOTE });
  const hash = cache.get(file) ?? startHash(file, digest);
  hash.waiting++;
  const forget = (): void => { if (cache.get(file) === hash) cache.delete(file); };
  const done = hash.result.then((sha256): SourceDigest => {
    if (sha256) return { sha256, note: null };
    forget();
    return { sha256: null, note: SOURCE_NOT_COMPUTED_NOTE };
  });
  if (!signal) return done;
  return new Promise((resolve, reject) => {
    const cancel = (): void => {
      resolve({ sha256: null, note: SOURCE_CANCELLED_NOTE });
      if (--hash.waiting > 0) return;
      // Dropped at once, so the next export starts its own.
      forget();
      hash.stop.abort();
    };
    signal.addEventListener('abort', cancel, { once: true });
    const settled = (): void => signal.removeEventListener('abort', cancel);
    done.then((d) => { settled(); resolve(d); }, (e: unknown) => { settled(); reject(e); });
  });
}

function startHash(file: File, digest: FileDigest): SharedHash {
  const stop = new AbortController();
  const hash: SharedHash = { result: digest(file, stop.signal), stop, waiting: 0 };
  cache.set(file, hash);
  // A hash that failed (not one cancelled) is recorded, so a correction
  // waiting on it is kept for this session only instead of waiting forever.
  const failed = (): void => { if (!stop.signal.aborted) markSourceDigestFailed(file); };
  void hash.result.then((sha256) => { if (sha256) markSourceDigestSettled(file, sha256); else failed(); }, failed);
  return hash;
}

/**
 * Start hashing `cloud`'s source file in the background, so the first export
 * does not wait for it. The hash runs in a worker and is the one every export
 * of this file reads afterwards.
 */
export function prefetchSourceDigest(cloud: object): void {
  void sourceDigestOf({ key: cloud, streamed: false });
}

/** Why a terrain export names no single source file. */
export const MULTIPLE_SOURCES_NOTE = (n: number, streamed: boolean): string =>
  `not recorded: the analysis combined ${n} sources${streamed ? ', one of them streamed' : ''}`;

/**
 * The source digest for a terrain result: the one input file it was sampled
 * from, the streamed note, or no single digest when several inputs were
 * combined. With no recorded inputs (a recovered core) it falls back to
 * `fallback`, the active cloud; with neither, it is not computed.
 */
export function analysisSourceDigest(result: object, fallback: object | null, signal?: AbortSignal): Promise<SourceDigest> {
  const inputs = analysisInputsOf(result);
  if (!inputs) {
    return fallback ? sourceDigestOf({ key: fallback, streamed: false }, undefined, signal) : Promise.resolve({ sha256: null, note: SOURCE_NOT_COMPUTED_NOTE });
  }
  const n = inputs.files.length + (inputs.streamed ? 1 : 0);
  if (n > 1) return Promise.resolve({ sha256: null, note: MULTIPLE_SOURCES_NOTE(n, inputs.streamed) });
  return sourceDigestOf({ key: inputs.files[0] ?? result, streamed: inputs.streamed }, undefined, signal);
}

/** Resolve the record for an export in one call. With `waited`, the digest the caller waited for, no hash is read. */
export async function resolveExportDigests(
  ref: ExportSourceRef | null | undefined,
  crs: CrsOriginInput | null | undefined,
  analysisInputSha256?: string | null,
  signal?: AbortSignal,
  waited?: SourceDigest,
): Promise<ExportDigests> {
  // Read before the hash is awaited, with the rest of the scan's state.
  const credits = sourceCreditsOf(ref?.key);
  return exportDigests(waited ?? await sourceDigestOf(ref, undefined, signal), crs, analysisInputSha256, credits);
}
