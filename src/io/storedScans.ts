/**
 * storedScans.ts: who is using a scan unpacked into browser storage.
 *
 * A scan too large to unpack in memory is written to browser storage
 * (scanStore.ts) and opened from there as a File. That file is as large as
 * the scan, so it is deleted when nothing uses it: the open that made it, a
 * layer, and a stream each hold the File, and the last one to let go removes
 * it. A File that did not come from storage is not registered, and holding or
 * releasing it does nothing.
 */
import { cloudFileOf } from './sourceFiles';

/** Directory names of unpacked scans. Not `ooc-`: the index sweeps leave these to sweepStoredScans. */
export const STORED_SCAN_PREFIX = 'olv-scan-';

/** What to unpack into storage. `name` is the inner file's name; a tar's scan is named by its entry. */
export type UnpackRequest =
  | { readonly kind: 'gzip-las'; readonly file: File; readonly name: string }
  | { readonly kind: 'gzip-tar'; readonly file: File }
  | { readonly kind: 'zip'; readonly packed: Blob; readonly name: string; readonly size: number; readonly crc: number };

/** Unpacks a scan into browser storage and returns it as a File, or null where this browser cannot. */
export type StoreScan = (request: UnpackRequest, lastModified: number) => Promise<File | null>;

interface StoredScan {
  readonly holders: Set<object>;
  readonly remove: () => Promise<void>;
}

const stored = new WeakMap<File, StoredScan>();

/** Record that `file` lives in browser storage, held by `holder`; `remove` deletes it once nothing holds it. */
export function registerStoredScan(file: File, remove: () => Promise<void>, holder: object): void {
  stored.set(file, { holders: new Set([holder]), remove });
}

/** Keep the storage behind `file`, if it has any, until `holder` releases it. */
export function holdStoredScan(file: File | undefined, holder: object): void {
  if (file) stored.get(file)?.holders.add(holder);
}

/** Let go of `file`. The last holder to let go deletes its storage. */
export function releaseStoredScan(file: File | undefined, holder: object): void {
  const entry = file && stored.get(file);
  if (!entry || !entry.holders.delete(holder) || entry.holders.size > 0) return;
  stored.delete(file);
  // A deletion that fails leaves a directory the next start-up sweep removes.
  entry.remove().catch(() => {});
}

/** Keep the storage behind the file `cloud` was read from while the cloud is open. */
export function holdCloudStorage(cloud: object): void {
  holdStoredScan(cloudFileOf(cloud), cloud);
}

/** Let go of the storage behind the file `cloud` was read from, once the cloud has closed. */
export function releaseCloudStorage(cloud: object): void {
  releaseStoredScan(cloudFileOf(cloud), cloud);
}
