/**
 * sourceFiles.ts: the original File behind each loaded static cloud, so an
 * export can hash the source bytes on demand. Keyed weakly by the cloud, so a
 * closed scan releases its File. Streamed snapshots are marked in
 * `streamedClouds.ts`.
 */
const files = new WeakMap<object, File>();

/** `positions`, when given, identifies the cloud inside a terrain sample. */
export function rememberCloudFile(cloud: object, file: File, positions?: object): void {
  files.set(cloud, file);
  if (positions) files.set(positions, file);
}

export function cloudFileOf(cloud: object): File | undefined {
  return files.get(cloud);
}

/** Files whose whole-file digest has settled, so an export will not wait for it. */
const settledDigests = new WeakMap<File, string>();

/** Record that `file`'s digest has settled (computed or given up). */
export function markSourceDigestSettled(file: File, sha256: string): void {
  settledDigests.set(file, sha256);
  failedDigests.delete(file);
  notifySettled(file);
}

/** Run every listener; one that throws is reported without stopping the rest or the caller. */
function notifySettled(file: File): void {
  for (const fn of settledListeners) {
    try {
      fn(file);
    } catch (e) {
      queueMicrotask(() => { throw e; });
    }
  }
}

/** Files whose whole-file digest could not be computed (not cancelled: failed). */
const failedDigests = new WeakSet<File>();

/** Record that hashing `file` failed, so nothing waits on its digest. Listeners run as for a settle. */
export function markSourceDigestFailed(file: File): void {
  if (settledDigests.has(file)) return;
  failedDigests.add(file);
  notifySettled(file);
}

/** The whole-file SHA-256 of `file` once computed, or null. */
export function settledFileSha256(file: File): string | null {
  return settledDigests.get(file) ?? null;
}

/** Whether hashing `file` failed. */
export function fileDigestFailed(file: File): boolean {
  return failedDigests.has(file);
}

/** Forget that hashing `file` failed, before hashing it again. Listeners run: its correction is pending again. */
export function clearSourceDigestFailed(file: File): void {
  if (!failedDigests.delete(file)) return;
  for (const fn of settledListeners) fn(file);
}

/** Whether `cloud`'s source is a held File whose digest could not be computed. */
export function sourceDigestFailed(cloud: object | null | undefined): boolean {
  const file = cloud ? files.get(cloud) : undefined;
  return !!file && failedDigests.has(file);
}

const settledListeners = new Set<(file: File) => void>();

/** Call `fn` with the file each time a source digest settles or fails; returns the unsubscribe. */
export function onSourceDigestSettled(fn: (file: File) => void): () => void {
  settledListeners.add(fn);
  return () => { settledListeners.delete(fn); };
}

/** The whole-file SHA-256 of `cloud`'s source, when it has been computed. */
export function knownSourceSha256(cloud: object | null | undefined): string | null {
  const file = cloud ? files.get(cloud) : undefined;
  return (file && settledDigests.get(file)) ?? null;
}

/** `{ sha256 }` when `cloud`'s source digest is known, else an empty object, to spread into a record. */
export function knownSha256Field(cloud: object | null | undefined): { sha256?: string } {
  const sha256 = knownSourceSha256(cloud);
  return sha256 ? { sha256 } : {};
}

/** True when an export of `cloud` would not wait for a source-file hash. */
export function sourceDigestReady(cloud: object | null | undefined): boolean {
  const file = cloud ? files.get(cloud) : undefined;
  return !file || settledDigests.has(file);
}
