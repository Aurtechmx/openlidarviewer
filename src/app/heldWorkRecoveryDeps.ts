/**
 * heldWorkRecoveryDeps.ts: binds held session work to the recovery journal
 * and to a streamed open, for the shell.
 *
 * Eager and small: it reports the page's held work, and the work on a preview,
 * as a session document and loads `heldWorkRestore.ts` only when a stored copy
 * is matched or restored, or a stream opens while work is held.
 */
import { loadHeldWorkRestore } from '../lazyChunks';
import { heldWorkToJson } from './heldWorkDoc';
import { previewWorkOnScreen, watchHeldSessionWork } from './pendingSessionRestore';
import type { HeldWorkRecovery } from './recovery/recoveryController';
import type { SessionIoDeps } from './sessionIo';

export interface HeldWorkBinding extends HeldWorkRecovery {
  /** Check this page's held work against the stream that has just opened. Resolves with how many items were placed. */
  onStreamOpened(): Promise<number>;
}

export function heldWorkRecovery(io: SessionIoDeps): HeldWorkBinding {
  return {
    watch: (fn) => watchHeldSessionWork((work) => fn(work ? heldWorkToJson(work) : null)),
    preview: () => { const work = previewWorkOnScreen(); return work && heldWorkToJson(work); },
    matchesOpen: (json) => loadHeldWorkRestore().then((m) => m.storedHeldWorkMatchesOpen(json, io)),
    restore: (json) => loadHeldWorkRestore().then((m) => m.restoreStoredHeldWork(json, io)),
    onStreamOpened: () => loadHeldWorkRestore().then((m) => m.restoreHeldWorkOntoStream(io)).catch(() => 0),
  };
}
