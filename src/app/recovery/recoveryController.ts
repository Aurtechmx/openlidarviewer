/**
 * recoveryController.ts — crash and reload recovery, loaded lazily after boot.
 *
 * Writes the current session (the Save session JSON) to the recovery journal
 * a few seconds after the last interaction and when the page is hidden. On
 * boot, a saved entry shows a small notice; once the user reopens a source,
 * the notice offers "Restore previous work" only if that source matches the
 * entry's fingerprint, and says the file differs otherwise. The journal keeps
 * several sources; the newest entry for the reopened one is offered. Restoring goes
 * through the normal session import, which checks the match again.
 *
 * Saved work waiting to be restored, and work kept before a Replace, is held
 * under its own key, so the open source's live entry keeps being written
 * beside it. Closing a scan removes only that source's live entry.
 *
 * Session work held for a scan that was not open (`pendingSessionRestore.ts`)
 * is copied to the journal each time it changes, under a key of its own, and
 * removed when it is placed or forgotten. A copy found on boot is offered
 * through the same notice: it names the scans it waits for, and once one of
 * them is open it offers the restore, which runs the session code's own match
 * and source check. It is never placed without that click.
 *
 * Saved work the page already holds in full (a review package or a session file
 * brought it back) is not offered, and an offer on screen closes. Its copy
 * stays stored until this visit's live entry holds the same work.
 *
 * A write refused for its size or the storage quota is skipped and noted;
 * other storage failures turn the journal off and record why for Copy
 * diagnostics.
 */
import type { AppLifetime } from '../appLifetime';
import { matchSessionToScan, parseSession, type SessionScanSummary } from '../../io/session';
import {
  buildEntry,
  buildHeldWorkEntry,
  createDebouncer,
  DEBOUNCE_MS,
  entryMatchesSource,
  isStale,
  newestMatch,
  fingerprintKey,
  heldKey,
  heldWorkItemIds,
  isSizeRefusal,
  LOCAL_STORAGE_MAX_BYTES,
  openRecoveryStore,
  pageHolds,
  removeLocalFallback,
  pruneStale,
  type RecoveryEntry,
  type RecoveryStore,
} from './recoveryJournal';
import { recoveryEnabled, setRecoveryEnabled, setRecoveryStatus } from './recoveryStatus';
import { appTransientLane } from '../../ui/transientLane';
import { seatClear, watchSeat } from '../../ui/hudSeat';

/**
 * What the notice lifts above at the bottom left: the dock, the phone strip
 * and sheet, the review drawer (a bottom sheet there), the navigation row, a bottom toast, the first-run hint, the
 * active-tool pill and the hold-Space hint.
 */
const NOTICE_CLEAR_OF = ['.olv-review-panel', '.olv-dock', '.olv-state-strip', '.olv-mobile-sheet:not(.olv-hidden)', '.olv-navbar', '.olv-lasso-toast.olv-visible', '.olv-touch-hint.olv-visible', '.olv-ati:not(.olv-hidden)', '.olv-nav-prompt-tool.olv-visible'];

export interface RecoveryDeps {
  readonly lifetime: AppLifetime;
  /** The current session JSON, or null when no source is open. */
  serialize(): Promise<string | null>;
  /** Restore a session JSON through the normal import path. Resolves true once its work is applied. */
  restore(json: string): Promise<boolean | void>;
  /** True while a source is loading; writes wait until it settles. */
  isLoading(): boolean;
  /** Where the notice mounts. */
  readonly host?: HTMLElement;
  /** Session work held for a scan that is not open. Absent: none is kept or offered. */
  readonly heldWork?: HeldWorkRecovery;
}

/** How the journal reads, matches and restores session work held for a scan that is not open. */
export interface HeldWorkRecovery {
  /** Call `fn` with the held work as a session document now, and on every change; null when none is held. */
  watch(fn: (json: string | null) => void): void;
  /** Whether a stored copy names a scan that is open now. */
  matchesOpen(json: string): Promise<boolean>;
  /**
   * Place a stored copy on the open scans it names, after the session source
   * check. `rest` is the document of what is still held in the copy, or null.
   */
  restore(json: string): Promise<{ readonly placed: number; readonly rest: string | null }>;
}

export interface RecoveryHandle {
  /** Call after a source finishes opening. */
  onSourceLoaded(): void;
  /** Call after an import put work on the page: an offer of work the page then holds closes. */
  onWorkRestored(): void;
  /**
   * The open source closed: drop its live journal entry and the notice. Work
   * held for a restore (from an earlier visit, another file or a Replace) stays.
   */
  clear(): void;
  /** True while saved work from an earlier visit is waiting to be restored or discarded. */
  hasPending(): boolean;
  /**
   * Store the current session now, as saved work waiting to be restored, before
   * something replaces it. Resolves true once the entry is stored.
   */
  snapshotNow(): Promise<boolean>;
}

/**
 * One choice on the notice. `look` is how it is drawn (99y6e-lit-shell.css):
 * `go` is the safe choice, the one bright button; `risk` deletes saved work
 * and is amber text; without one it is quiet text.
 */
type Action = readonly [label: string, run: () => void, tip: string, look?: 'go' | 'risk'];
const ACTION_LOOK = { go: 'olv-lt-go is-plain', risk: 'olv-lt-quiet is-risk', quiet: 'olv-lt-quiet' } as const;

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

function describe(e: RecoveryEntry): string {
  const parts = [
    e.measurements && plural(e.measurements, 'measurement'),
    e.annotations && plural(e.annotations, 'annotation'),
    e.views && plural(e.views, 'saved view'),
  ].filter(Boolean);
  const left = e.viewsLeftOut ? `, without ${plural(e.viewsLeftOut, 'saved view')} too large to keep` : '';
  return `${parts.join(', ')} on ${e.fileName}, saved ${new Date(e.savedAt).toLocaleString()}${left}`;
}

const summaryOf = (json: string): SessionScanSummary | undefined => {
  try {
    return (JSON.parse(json) as { scanSummary?: SessionScanSummary }).scanSummary;
  } catch {
    return undefined;
  }
};

let activeHandle: RecoveryHandle | null = null;
let activeWipe: (() => Promise<void> | undefined) | null = null;

export function startRecovery(deps: RecoveryDeps): RecoveryHandle {
  let store: RecoveryStore | null = null;
  let pending: RecoveryEntry | null = null;
  // Fresh entries read on boot, newest first, not yet restored or discarded.
  // Writes never replace or delete one of these, and pass their keys to the
  // store so its count and byte caps never evict one.
  let saved: RecoveryEntry[] = [];
  const held = (key: string | null): boolean => saved.some((e) => e.key === key);
  // The same saved work, though a write may have moved it to its held key since.
  const sameWork = (a: RecoveryEntry, b: RecoveryEntry): boolean => a === b || (a.savedAt === b.savedAt && a.json === b.json);
  // The live entry this visit wrote for the open source; closing it removes only this.
  let liveKey: string | null = null;
  // This page's held session work as last reported, and the key its copy is stored under.
  let heldWorkJson: string | null = null;
  let heldWorkKey: string | null = null;
  // Keys no write may evict: saved work waiting, and this page's held session work.
  const keepKeys = (): string[] => [...saved.map((e) => e.key), ...(heldWorkKey ? [heldWorkKey] : [])];
  // The open source's scan summary, read when it was matched.
  let openSummary: SessionScanSummary | undefined;
  // The page's session when it was last read, for telling whether saved work is already on the page.
  let openJson: string | null = null;
  const readPage = (json: string | null): void => {
    openJson = json;
    openSummary = json ? summaryOf(json) : undefined;
  };
  const onPage = (e: RecoveryEntry): boolean =>
    openJson !== null && entryMatchesSource(e, openSummary, matchSessionToScan) && pageHolds(openJson, e.json, parseSession);
  // Counts imports that put work on the page, so a match read before one is taken again.
  let imports = 0;
  // Entries saved before this belong to an earlier visit.
  const startedAt = Date.now();
  // Restored entries, deleted once the next live write for their source stores the work they brought back.
  let retired: RecoveryEntry[] = [];
  // A source finished opening. The store may still be opening.
  let sourceOpen = false;
  let notice: HTMLElement | null = null;
  let unseat: () => void = () => {};
  let off = false;
  // True while a restore runs, so a source that finishes loading meanwhile does not offer it again.
  let restoring = false;
  // Set by Clear all or Turn off. One asked for before the store opens is applied once it does.
  let cleared = false;
  // Clear, Turn off, closing a source and loading one each move this on. A
  // write reads it before it serializes and stores nothing once it has moved.
  let generation = 0;
  // Writes run one at a time in the order they were asked for, so a slow
  // snapshot taken earlier cannot land after a later write. Clears skip the
  // queue: a write still serializing sees the generation move and stores
  // nothing, and a put already sent reaches IndexedDB first, so it is applied
  // before the clear and then deleted by it.
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (op: () => Promise<unknown> | undefined): void => {
    queue = queue.then(op).then(() => {}, () => {});
  };

  const disable = (why: string): void => {
    off = true;
    debounce.cancel();
    setRecoveryStatus(`off:${why}`);
  };

  const hideNotice = (): void => {
    if (notice) appTransientLane().release(notice);
    unseat();
    unseat = () => {};
    notice?.remove();
    notice = null;
  };

  const button = (label: string, run: () => void, tip: string, look?: 'go' | 'risk'): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.title = tip;
    b.className = `olv-toast-cancel ${ACTION_LOOK[look ?? 'quiet']}`;
    b.textContent = label;
    b.addEventListener('click', run);
    return b;
  };

  /**
   * Show the notice. With `compact`, a phone shows only its short line, the
   * actions it names and Review, which opens the full text and every action
   * (99y3-workspace-polish.css). Elsewhere the full notice shows as before.
   */
  const showNotice = (
    text: string,
    actions: ReadonlyArray<Action>,
    compact?: { text: string; actions?: ReadonlyArray<Action> },
  ): void => {
    hideNotice();
    const el = document.createElement('div');
    el.className = `olv-toast olv-recovery-notice${compact ? ' has-compact' : ''}`;
    el.setAttribute('role', 'status');
    Object.assign(el.style, { position: 'fixed', top: 'auto', bottom: 'calc(16px + var(--olv-seat, 0px))', transform: 'none', zIndex: '40' });
    const p = document.createElement('div');
    p.className = 'olv-toast-text olv-recovery-full';
    p.textContent = text;
    const row = document.createElement('div');
    row.className = 'olv-toast-row olv-recovery-full';
    for (const [label, run, tip, look] of actions) row.append(button(label, run, tip, look));
    el.append(p, row);
    if (compact) {
      const short = document.createElement('div');
      short.className = 'olv-recovery-compact';
      const line = document.createElement('span');
      line.className = 'olv-recovery-compact-text';
      line.textContent = compact.text;
      short.append(line);
      for (const [label, run, tip, look] of compact.actions ?? []) short.append(button(label, run, tip, look));
      const review = button('Review', () => {
        el.classList.add('is-expanded');
        review.setAttribute('aria-expanded', 'true');
        (row.firstElementChild as HTMLElement | null)?.focus();
      }, 'Show the details and every choice.');
      review.setAttribute('aria-expanded', 'false');
      short.append(review);
      el.append(short);
    }
    (deps.host ?? document.body).append(el);
    notice = el;
    // On a phone the notice waits behind any other transient card.
    appTransientLane().claim(el);
    unseat = watchSeat(el, NOTICE_CLEAR_OF, () => seatClear(el, NOTICE_CLEAR_OF, 'up'));
  };

  /** Drop the pending entry and the notice, and void every write in flight. */
  const invalidate = (): void => {
    generation += 1;
    pending = null;
    saved = [];
    hideNotice();
  };

  /**
   * The saved work to offer on what is open: the newest that matches the open
   * source by fingerprint and is not on the page already, else held session work that names an open scan.
   */
  const matchFor = async (now: number): Promise<RecoveryEntry | null> => {
    if (!sourceOpen) return null;
    const e = newestMatch(saved.filter((x) => !onPage(x)), openSummary, now, matchSessionToScan);
    if (e || !deps.heldWork) return e;
    for (const h of saved) {
      if (!h.heldWork || isStale(h, now)) continue;
      if (await deps.heldWork.matchesOpen(h.json).catch(() => false)) return saved.includes(h) ? h : null;
    }
    return null;
  };

  /** Offer the next saved work that matches the open source, if any. */
  const offerNext = (): void => {
    const gen = generation;
    void matchFor(Date.now()).then((next) => {
      if (!next || gen !== generation || pending || restoring || off || !saved.includes(next)) return;
      pending = next;
      offerRestore(next);
    });
  };

  /** Close an offer whose work is all on the page. The copy stays in `saved`. */
  const closeIfOnPage = (): void => {
    if (restoring || !pending || !onPage(pending)) return;
    pending = null;
    hideNotice();
  };

  const discard = (): void => {
    const e = pending;
    pending = null;
    hideNotice();
    saved = saved.filter((x) => x !== e);
    // A write that moved the entry aside meanwhile stored the live entry under its old key.
    if (e) enqueue(() => (e.key === liveKey ? undefined : store?.remove(e.key).catch(() => disable('remove-failed'))));
    offerNext();
  };

  /** Delete the whole journal now, without waiting on queued writes. */
  const wipe = (): Promise<void> | undefined => {
    invalidate();
    cleared = true;
    heldWorkKey = null;
    // A fallback copy that did not migrate to IndexedDB is deleted with the rest.
    removeLocalFallback((() => { try { return localStorage; } catch { return undefined; } })());
    return store?.clear();
  };

  const clearAll = (): void => {
    void (wipe() ?? Promise.resolve()).then(() => {
      // Confirm in place of the notice, then let it go.
      showNotice('Recovery data in this browser was deleted.', []);
      const shown = notice;
      setTimeout(() => { if (notice === shown) hideNotice(); }, 4000);
    }, () => disable('clear-failed'));
  };

  // The two delete actions differ in scope, so each label names it.
  const DISCARD = 'Discard this work';
  const CLEAR = 'Clear all saved work';
  const DISCARD_TIP = 'Delete only this unsaved work from the browser. Other saved work stays.';
  const CLEAR_TIP = 'Delete every piece of work saved for recovery in this browser, for all files.';

  const turnOff = (): void => {
    setRecoveryEnabled(false);
    void wipe()?.catch(() => {});
    disable('user');
  };

  const offerReopen = (e: RecoveryEntry): void =>
    showNotice(e.heldWork
      ? `Session work is waiting for its scan: ${describe(e)}. Open ${e.fileName} to restore it.`
      : `Unsaved work found: ${describe(e)}. Open ${e.fileName} again (the same file or URL) to restore it.`, [
      [DISCARD, discard, DISCARD_TIP, 'risk'],
      [CLEAR, clearAll, CLEAR_TIP, 'risk'],
      ['Turn off recovery', turnOff, 'Stop saving work for recovery in this browser and delete what is saved.', 'risk'],
    ], { text: e.heldWork ? `Session work for ${e.fileName}` : `Unsaved work on ${e.fileName}` });

  /**
   * A snapshot taken at `gen` no longer describes what the user wants kept:
   * the journal was cleared or turned off, a source closed, loaded or is
   * loading, or the app is shutting down.
   */
  const stale = (gen: number): boolean =>
    gen !== generation || off || !recoveryEnabled() || deps.isLoading() || deps.lifetime.signal.aborted;

  /**
   * Saved work from an earlier visit sits under the live key of the source it
   * was saved over. Copy it to its held key before the first live write for
   * that source replaces it. Rejects, storing nothing, when it does not fit.
   */
  const moveAside = async (s: RecoveryStore, e: RecoveryEntry): Promise<void> => {
    const moved: RecoveryEntry = { ...e, key: heldKey(e) };
    // The copy replaces the entry, so the original need not be kept beside it.
    await s.put(moved, keepKeys().filter((k) => k !== e.key));
    if (saved.includes(e)) {
      saved = saved.map((x) => (x === e ? moved : x));
      if (pending === e) pending = moved;
    } else if (retired.includes(e)) {
      // Restored meanwhile: the copy goes once the live entry holds that work.
      retired = retired.map((x) => (x === e ? moved : x));
    } else {
      // Discarded meanwhile: the copy is not wanted either.
      await s.remove(moved.key).catch(() => {});
    }
  };

  /**
   * The session JSON, or null when it could not be taken. A failure leaves a
   * console line and a status Copy diagnostics reports, since nothing is saved
   * until a later snapshot succeeds.
   */
  const snapshotFailed = (err: unknown): null => {
    console.warn('OpenLiDARViewer: recovery snapshot could not be taken.', err);
    if (!off && store) setRecoveryStatus(`on:${store.backend}:serialize-failed`);
    return null;
  };
  const snapshot = (): Promise<string | null> => deps.serialize().catch(snapshotFailed);

  /** A put was refused: note a skipped write, or turn the journal off on any other failure. */
  const putFailed = (s: RecoveryStore, err: unknown): void => {
    // The journal is full of work waiting to be restored: skip this write.
    if (err instanceof Error && err.message === 'held-full') return setRecoveryStatus(`on:${s.backend}:skipped-full`);
    // Too large for this store, or over the browser's quota: skip this write, keep journaling.
    if (isSizeRefusal(err)) return setRecoveryStatus(`on:${s.backend}:${(err as Error).message === 'too-large-for-localstorage' ? 'skipped-too-large' : 'skipped-quota'}`);
    return disable(`write-failed:${err instanceof Error ? err.name : 'error'}`);
  };

  /**
   * Bring the stored copy of this page's held session work in line with what
   * the page holds now: stored when it changed, removed when none is held.
   * Nothing is stored while recovery is off.
   */
  const syncHeldWork = async (): Promise<void> => {
    const s = store;
    if (!s || off || !recoveryEnabled() || deps.lifetime.signal.aborted) return;
    const json = heldWorkJson;
    const dropCopy = async (): Promise<void> => {
      const k = heldWorkKey;
      heldWorkKey = null;
      if (k) await s.remove(k).catch(() => {});
    };
    if (json === null) return dropCopy();
    // A copy read on boot that this page now holds in full is the same work: one copy is kept.
    const ids = new Set(heldWorkItemIds(json));
    const same = saved.filter((e) => {
      const theirs = e.heldWork ? heldWorkItemIds(e.json) : [];
      return theirs.length > 0 && theirs.every((id) => ids.has(id));
    });
    if (same.length > 0) {
      saved = saved.filter((e) => !same.includes(e));
      if (pending && same.includes(pending)) {
        pending = null;
        hideNotice();
      }
      for (const e of same) await s.remove(e.key).catch(() => {});
    }
    const cap = s.backend === 'localstorage' && json.length > LOCAL_STORAGE_MAX_BYTES ? LOCAL_STORAGE_MAX_BYTES : undefined;
    const built = buildHeldWorkEntry(json, Date.now(), heldWorkKey ?? undefined, cap);
    if ('skip' in built) {
      if (built.skip === 'too-large') setRecoveryStatus(`on:${s.backend}:skipped-too-large`);
      return dropCopy();
    }
    try {
      await s.put(built.entry, [...saved.map((e) => e.key), ...(liveKey ? [liveKey] : [])]);
      heldWorkKey = built.entry.key;
    } catch (err) {
      putFailed(s, err);
    }
  };
  deps.heldWork?.watch((json) => {
    heldWorkJson = json;
    enqueue(syncHeldWork);
  });

  const write = async (): Promise<void> => {
    if (!off && !recoveryEnabled()) disable('user');
    const gen = generation;
    const s = store;
    if (!s || stale(gen)) return;
    const seen = imports;
    const json = await snapshot();
    // Serializing waits on lazy imports. Everything from this check to the
    // store call below runs in one task, so nothing can change in between.
    if (!json || stale(gen)) return;
    const built = buildEntry(json, Date.now());
    if ('skip' in built) {
      if (built.skip === 'too-large') setRecoveryStatus(`on:${s.backend}:skipped-too-large`);
      // Work cleared on this source: drop its entry so an empty session is never offered.
      const key = built.skip === 'no-work' ? fingerprintKey(summaryOf(json)) : null;
      if (key && !held(key)) await s.remove(key).catch(() => {});
      return;
    }
    const live = built.entry;
    try {
      // Never overwrite work that is waiting to be restored or discarded.
      const occupant = saved.find((e) => e.key === live.key);
      if (occupant) {
        await moveAside(s, occupant);
        if (stale(gen)) return;
      }
      liveKey = live.key;
      await s.put(live, keepKeys());
      setRecoveryStatus(`on:${s.backend}`);
    } catch (err) {
      return putFailed(s, err);
    }
    // Restored work is now in the live entry: its held copy can go.
    const done = retired.filter((e) => fingerprintKey(e.summary) === live.key && e.key !== live.key && !held(e.key));
    retired = retired.filter((e) => !done.includes(e));
    for (const e of done) await s.remove(e.key).catch(() => {});
    // So can a copy from an earlier visit whose work the live entry holds. Work
    // set aside in this visit stays: a Replace is about to take it off the page.
    // An import since the snapshot means `json` is not what the page holds.
    if (stale(gen) || seen !== imports) return;
    readPage(json);
    closeIfOnPage();
    const covered = saved.filter((e) => e.key !== live.key && e.savedAt < startedAt && e !== pending && onPage(e));
    saved = saved.filter((e) => !covered.includes(e));
    for (const e of covered) await s.remove(e.key).catch(() => {});
  };

  const debounce = createDebouncer(() => enqueue(write), DEBOUNCE_MS);
  const opts = { capture: true, passive: true, signal: deps.lifetime.signal } as const;
  for (const type of ['pointerup', 'wheel', 'keyup', 'change', 'input']) {
    window.addEventListener(type, () => { if (!off) debounce.schedule(); }, opts);
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') debounce.flush(); }, opts);
  deps.lifetime.register(() => { debounce.cancel(); hideNotice(); }, 'session recovery');

  if (!recoveryEnabled()) {
    setRecoveryStatus('off:user');
    off = true;
  } else {
    setRecoveryStatus('starting');
    void openRecoveryStore({
      indexedDB: typeof indexedDB === 'undefined' ? undefined : indexedDB,
      localStorage: (() => { try { return localStorage; } catch { return undefined; } })(),
    })
      .then(async (s) => {
        if (!s) return disable('storage-unavailable');
        store = s;
        setRecoveryStatus(`on:${s.backend}`);
        // A clear asked for while the store was opening had nothing to delete yet.
        if (cleared) return void s.clear().catch(() => {});
        // Work this page held before the store opened.
        if (heldWorkJson !== null) enqueue(syncHeldWork);
        // Entries past the age limit are deleted before anything is offered.
        const fresh = await pruneStale(s, Date.now());
        // A clear during the prune deleted what it read.
        if (fresh.length && !off && !cleared) {
          saved = fresh;
          pending = fresh[0];
          if (sourceOpen) matchSource();
          else offerReopen(fresh[0]);
        }
      })
      .catch(() => disable('storage-unavailable'));
  }

  const offerRestore = (e: RecoveryEntry): void => {
    const restore: Action = e.heldWork
      ? ['Restore previous work', () => void restoreHeldEntry(e), 'Place the saved measurements, annotations and views on this scan, after its source is checked.', 'go']
      : ['Restore previous work', () => void restoreEntry(e), 'Put the saved measurements, annotations, views and camera back on this file.', 'go'];
    showNotice(e.heldWork ? `This scan matches session work kept for it: ${describe(e)}.` : `This file matches your unsaved work: ${describe(e)}.`,
      [restore, [DISCARD, discard, DISCARD_TIP, 'risk'], [CLEAR, clearAll, CLEAR_TIP, 'risk']],
      { text: e.heldWork ? `Session work for ${e.fileName}` : `Unsaved work for ${e.fileName}`, actions: [restore] });
  };

  /** Offer the newest saved work for the open source, or say it differs. */
  const matchSource = (): void => {
    const gen = generation;
    const seen = imports;
    if (!saved.length || off) return;
    // A failed snapshot cannot say whether the open file matches, so it offers nothing.
    void deps.serialize().then(async (json) => {
      // Another load, a clear, Turn off or shutdown since: this answer is out of date.
      const outdated = (): boolean => gen !== generation || restoring || off || deps.lifetime.signal.aborted;
      if (outdated()) return;
      const now = Date.now();
      readPage(json);
      const e = await matchFor(now);
      if (outdated()) return;
      if (seen !== imports) return matchSource();
      const newest = saved.find((x) => !isStale(x, now) && !onPage(x));
      pending = e ?? newest ?? null;
      if (e) offerRestore(e);
      else if (newest) {
        showNotice(
          newest.heldWork
            ? `Session work was not placed: ${describe(newest)}. It needs ${newest.fileName} open.`
            : `The open file differs from ${newest.fileName}, so the unsaved work (${describe(newest)}) was not restored. Open ${newest.fileName} to restore it.`,
          [['Keep for later', hideNotice, 'Close this notice. The unsaved work stays saved in this browser.', 'go'], [DISCARD, discard, DISCARD_TIP, 'risk'], [CLEAR, clearAll, CLEAR_TIP, 'risk']],
          { text: newest.heldWork ? `Session work for ${newest.fileName}` : `Unsaved work on ${newest.fileName}` },
        );
      } else hideNotice();
    }, snapshotFailed);
  };

  const restoreEntry = async (e: RecoveryEntry): Promise<void> => {
    hideNotice();
    // The entry stays pending, so no write can replace or delete it, until the
    // import reports that it applied the saved work.
    restoring = true;
    const applied = await deps.restore(e.json).catch(() => false);
    restoring = false;
    // A write may have moved the entry to its held key meanwhile.
    const cur = pending;
    if (!cur || !sameWork(cur, e)) return;
    if (applied === true) {
      pending = null;
      saved = saved.filter((x) => x !== cur);
      retired.push(cur);
      hideNotice();
      offerNext();
    } else offerRestore(cur);
  };

  /**
   * Restore held session work read on boot. What it placed leaves the stored
   * copy; what still waits for another scan stays in it, or moves to this
   * page's own held work, which is stored under its own key.
   */
  const restoreHeldEntry = async (e: RecoveryEntry): Promise<void> => {
    const held = deps.heldWork;
    if (!held) return;
    hideNotice();
    restoring = true;
    const out = await held.restore(e.json).catch(() => null);
    restoring = false;
    const cur = pending;
    if (!cur || !sameWork(cur, e)) return;
    if (!out || out.placed === 0) return offerRestore(cur);
    pending = null;
    const left = out.rest === null ? null : buildHeldWorkEntry(out.rest, cur.savedAt, cur.key);
    const kept = left && 'entry' in left ? { ...(cur.viewsLeftOut ? { viewsLeftOut: cur.viewsLeftOut } : {}), ...left.entry } : null;
    saved = saved.flatMap((x) => (x === cur ? (kept ? [kept] : []) : [x]));
    enqueue(() => (kept ? store?.put(kept, keepKeys()).catch(() => {}) : store?.remove(cur.key).catch(() => disable('remove-failed'))));
    // The page's own held work may have changed with it.
    enqueue(syncHeldWork);
    hideNotice();
    offerNext();
  };

  activeHandle = {
    onSourceLoaded() {
      generation += 1;
      sourceOpen = true;
      liveKey = null;
      readPage(null);
      matchSource();
    },
    onWorkRestored() {
      imports += 1;
      const gen = generation;
      if (!saved.length || !sourceOpen || off) return;
      void deps.serialize().then((json) => {
        if (!json || gen !== generation || off || deps.lifetime.signal.aborted) return;
        readPage(json);
        closeIfOnPage();
        if (!pending) offerNext();
      }, snapshotFailed);
    },
    hasPending: () => saved.length > 0,
    async snapshotNow() {
      const s = store;
      if (!s || off || !recoveryEnabled()) return false;
      const json = await snapshot();
      if (!json || off || !recoveryEnabled()) return false;
      const built = buildEntry(json, Date.now());
      if ('skip' in built) return false;
      // Under its held key, so live writes for this source go on beside it.
      const entry: RecoveryEntry = { ...built.entry, key: heldKey(built.entry) };
      if (held(entry.key)) return false;
      try {
        await s.put(entry, keepKeys());
      } catch {
        return false;
      }
      // Held from now on: later writes never replace it, and reopening the file offers it back.
      saved = [entry, ...saved];
      pending = entry;
      if (sourceOpen) matchSource();
      return true;
    },
    clear() {
      sourceOpen = false;
      readPage(null);
      // Writes still serializing for the closed source store nothing.
      generation += 1;
      pending = null;
      hideNotice();
      debounce.cancel();
      // Goes out at once: a put already sent is applied first, then removed by this.
      const k = liveKey;
      liveKey = null;
      if (k && !held(k)) void store?.remove(k).catch(() => {});
    },
  };
  activeWipe = wipe;
  return activeHandle;
}

/**
 * Delete every journal entry, whatever store holds them. Used by Clear recovery data and when the user turns recovery off.
 * Every clear is attempted; rejects if any of them failed.
 */
export async function clearRecoveryJournal(): Promise<void> {
  let failed = false;
  activeHandle?.clear();
  await activeWipe?.()?.catch(() => { failed = true; });
  removeLocalFallback((() => { try { return localStorage; } catch { return undefined; } })());
  const store = await openRecoveryStore({
    indexedDB: typeof indexedDB === 'undefined' ? undefined : indexedDB,
    localStorage: (() => { try { return localStorage; } catch { return undefined; } })(),
  }).catch(() => null);
  await store?.clear().catch(() => { failed = true; });
  if (failed) throw new Error('recovery-clear-failed');
}
