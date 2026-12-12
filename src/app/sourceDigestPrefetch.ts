/**
 * sourceDigestPrefetch.ts: start hashing a local source file once its open
 * has settled, so the first export does not stall on a whole-file checksum and
 * a CRS correction stored under that checksum can apply. The hash runs in a
 * worker; a large file takes tens of seconds, which this hides. Only a held
 * File is hashed: a remote source is never read in full.
 */
import { loadExportDigests } from '../lazyChunks';
import { clearSourceDigestFailed, cloudFileOf, markSourceDigestFailed, sourceDigestFailed } from '../io/sourceFiles';

export function prefetchDigestWhenIdle(cloud: object): void {
  // A chunk that fails to load marks the digest failed, so the layer offers
  // Retry checksum instead of waiting on a digest that never starts.
  const start = (): void => { void loadExportDigests().then((m) => m.prefetchSourceDigest(cloud), () => markFailed(cloud)); };
  const idle = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  setTimeout(() => (idle ? idle(start, { timeout: 5000 }) : start()), 2000);
}

/**
 * Hash `cloud`'s source file again now, after a failed digest. The failure is
 * forgotten first, so a combination waits on the new digest instead of
 * refusing the layer as unidentified.
 */
export function retrySourceDigest(cloud: object): void {
  const file = cloudFileOf(cloud);
  if (!file || !sourceDigestFailed(cloud)) return;
  clearSourceDigestFailed(file);
  void loadExportDigests().then((m) => m.prefetchSourceDigest(cloud), () => markFailed(cloud));
}

function markFailed(cloud: object): void {
  const file = cloudFileOf(cloud);
  if (file) markSourceDigestFailed(file);
}
