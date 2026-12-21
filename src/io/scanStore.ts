/**
 * scanStore.ts: open a scan past the in-memory limit from browser storage.
 *
 * The scan is unpacked by a worker into a directory of its own and handed on
 * as a File over the stored bytes, so it takes the path a large LAS dropped
 * from disk takes. The directory lives as long as something holds the File
 * (storedScans.ts).
 *
 * This tab holds a shared Web Lock named for the directory from before it is
 * created until after it is deleted, and a browser drops the locks of a tab
 * that goes away. The start-up sweep (opfsStoreJanitor.ts) deletes only a
 * directory whose lock nobody holds, so it clears what a crash left and never
 * a file another tab has open. Without storage, workers or Web Locks nothing
 * is unpacked and the caller refuses the archive.
 */
import { acquireStoreResidency, resolveLockManager, type LockManagerLike } from './heavy/oocStoreLiveness';
import { removeOpfsStore, type OpfsDirHandle } from './heavy/opfsSpillStore';
import { opfsRoot, sweepStoredScans } from './heavy/opfsStoreJanitor';
import { LoadError } from './loadErrors';
import { STORED_SCAN_FILE, unpackFailed } from './scanUnpack';
import { runScanUnpack } from './scanUnpackWorkerClient';
import { registerStoredScan, STORED_SCAN_PREFIX, type UnpackRequest } from './storedScans';

/** Tries at deleting a directory whose file handle an ended worker has yet to release. */
const REMOVE_TRIES = 6;
const REMOVE_WAIT_MS = 250;

export interface StoreScanOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (fraction: number) => void;
  /** Holds the stored File until it releases it with releaseStoredScan. */
  readonly holder: object;
  readonly lastModified: number;
  /** Overrides for tests. */
  readonly getRoot?: () => Promise<OpfsDirHandle | null>;
  readonly locks?: LockManagerLike | null;
  readonly run?: typeof runScanUnpack;
}

async function removeDirectory(root: OpfsDirHandle, name: string): Promise<void> {
  for (let left = REMOVE_TRIES - 1; ; left--) {
    try {
      await removeOpfsStore(root, name);
      return;
    } catch (err) {
      if (left === 0) throw err;
      await new Promise((resolve) => setTimeout(resolve, REMOVE_WAIT_MS));
    }
  }
}

/**
 * Unpack `request` into browser storage and return the scan as a File, or null
 * where this browser cannot. Rejects with a refusal when the scan does not fit
 * or the archive is damaged, and with the signal's reason on a cancel; nothing
 * is left in storage either way.
 */
export async function storeArchivedScan(request: UnpackRequest, opts: StoreScanOptions): Promise<File | null> {
  const run = opts.run ?? runScanUnpack;
  const locks = opts.locks !== undefined ? opts.locks : resolveLockManager();
  if (!locks || (run === runScanUnpack && typeof Worker === 'undefined')) return null;
  const root = await (opts.getRoot ?? opfsRoot)();
  if (!root) return null;
  // Space a crashed tab left behind is freed before this scan is measured against it.
  await sweepStoredScans(root, locks);
  const store = `${STORED_SCAN_PREFIX}${crypto.randomUUID()}`;
  const release = await acquireStoreResidency(locks, store, opts.signal);
  const remove = async (): Promise<void> => {
    try {
      await removeDirectory(root, store);
    } finally {
      await release();
    }
  };
  try {
    const reply = await run({ store, request }, { signal: opts.signal, onProgress: opts.onProgress });
    if (reply.type === 'error') throw new LoadError(reply.category, reply.message, undefined, { userFacing: true });
    if (reply.type === 'done') {
      const handle = await (await root.getDirectoryHandle(store)).getFileHandle(STORED_SCAN_FILE);
      const stored = (await handle.getFile()) as unknown as File;
      if (stored.size !== reply.bytes) throw unpackFailed(request, new Error(`${stored.size} of ${reply.bytes} bytes were stored`));
      const file = new File([stored], reply.name, { lastModified: opts.lastModified });
      registerStoredScan(file, remove, opts.holder);
      return file;
    }
  } catch (err) {
    await remove().catch(() => {});
    if (err instanceof LoadError || (opts.signal?.aborted ?? false)) throw err;
    throw unpackFailed(request, err);
  }
  await remove().catch(() => {});
  return null;
}
