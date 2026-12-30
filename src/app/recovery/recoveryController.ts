/**
 * recoveryController.ts — crash and reload recovery, loaded lazily after boot.
 *
 * Writes the current session (the Save session JSON) to the recovery journal
 * a second after the last interaction, at least every few seconds while
 * interactions go on, and when the page is hidden. On
 * boot, a saved entry shows a small notice; once the user reopens a source,
 * the notice offers "Restore previous work" only if that source matches the
 * entry's fingerprint, and says the file differs otherwise. The journal keeps
 * several sources; the newest entry for the reopened one is offered, then the
 * next, each at most once until another scan opens. Restoring goes through the
 * normal session import, which checks the match again. A copy that its question
 * sets aside waits for the next visit, or for a scan to open. The notice on
 * screen follows the scans that stay when one is removed.
 *
 * Each page visit writes its live entries under keys of its own, so neither
 * saved work waiting to be restored, nor work kept before a Replace, nor the
 * work of another tab on the same scan is written over. Closing a scan removes
 * only the live entry this visit wrote for it.
 *
 * Session work held for a scan that was not open (`pendingSessionRestore.ts`)
 * is copied to the journal each time it changes, under a key of its own, and
 * removed when it is placed or forgotten. A copy found on boot is offered
 * through the same notice: it names the scans it waits for, and once one of
 * them is open it offers the restore, which runs the session code's own match
 * and source check. It is never placed without that click, and what was placed
 * leaves the stored copy once the session of the page is stored with it. When
 * all places are taken, newer work replaces an earlier visit's copy whose items
 * are all in this page's held work, in another state. The copy of held work
 * replaces an entry of this visit when it has all of that entry's work. While
 * it is refused, each write of a session that leaves that work out tries again.
 *
 * While a file opens, writes go on during the steps that leave the scene as it
 * is (`sceneWhole.ts`) and wait during the others. The work on the preview of a
 * large LAS or LAZ is stored under a key of its own, until the entry of the
 * scan that replaces the preview, or the copy of held work, holds it.
 *
 * Saved work the page already holds in full (a review package or a session file
 * brought it back) is not offered, and an offer on screen closes. Its copy
 * stays stored until this visit's live entry holds the same work. A copy that
 * holds another state of an item on the page stays stored.
 *
 * A scan that does not state its name, extents and number of points, as a 3D
 * Tiles scan, cannot be recognised when it opens again. Its work is not stored,
 * and a message says so.
 *
 * A deletion of all saved work reaches every tab: what another tab was about to
 * write is dropped, and it saves again from its next interaction on.
 *
 * A write refused for its size or the storage quota is skipped and noted;
 * other storage failures turn the journal off and record why for Copy
 * diagnostics. The first time work cannot be kept, a message says so and why.
 */
import { unsavedCopyNote, unsavedCopyNotes } from '../memoryCopies';
import type { AppLifetime } from '../appLifetime';
import { matchSessionToScan, parseSession, type SessionScanSummary } from '../../io/session';
import {
  buildEntry,
  buildHeldWorkEntry,
  createDebouncer,
  DEBOUNCE_MS,
  LONGEST_WAIT_MS,
  entryMatchesSource,
  holdsOtherState,
  isStale,
  liveKeyOf,
  newVisit,
  newestMatch,
  fingerprintKey,
  hasAllWorkOf,
  heldKey,
  heldWorkItemIds,
  isSizeRefusal,
  LOCAL_STORAGE_MAX_BYTES,
  MAX_ENTRIES,
  openRecoveryStore,
  pageHolds,
  removeLocalFallback,
  pruneStale,
  sameSource,
  type RecoveryEntry,
  type RecoveryStore,
} from './recoveryJournal';
import { onSourceDigestSettled } from '../../io/sourceFiles';
import { OFF_UNSTORED, recoveryEnabled, setRecoveryEnabled, setRecoveryStatus } from './recoveryStatus';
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
  /** True while a source that loads changes the scene; writes wait until it settles. False in the steps of a load that leave the scene as it is. */
  isLoading(): boolean;
  /** Where the notice mounts. */
  readonly host?: HTMLElement;
  /** Session work held for a scan that is not open. Absent: none is kept or offered. */
  readonly heldWork?: HeldWorkRecovery;
  /** The facts of every open scan. Absent: saved work is matched to the active scan alone. */
  openSources?(): Promise<readonly SessionScanSummary[]>;
  /** Name of the flight path on screen. `serialize` leaves the path out, since its positions could pass the size limit. */
  flightPathName?(): string | undefined;
  /** Tell the user that work on this page is not being kept, with a way to save it to a file. */
  notKept?(message: string): void;
}

/** Why the work on the page is not kept, as the end of a status token. */
type NotKept = 'skipped-quota' | 'skipped-too-large' | 'skipped-full' | 'skipped-no-source' | 'storage-unavailable' | 'write-failed';
const NOT_KEPT_WHY: Readonly<Record<NotKept, string>> = {
  'skipped-quota': 'the storage of this browser is full. Save the session to keep the work.',
  'skipped-too-large': 'it is too large for the storage of this browser. Save the session to keep the work.',
  'skipped-full': `all ${MAX_ENTRIES} places hold earlier work that waits to be restored. Save the session to keep the work, or run Clear recovery data.`,
  'skipped-no-source': 'this scan cannot be recognised when it opens again. Save the session to keep the work.',
  'storage-unavailable': 'this browser does not let the page store data. Save the session to keep the work.',
  'write-failed': 'the storage of this browser failed. Save the session to keep the work.',
};
/** Said for `skipped-full` when work of this page or of another tab takes one of the places. */
const PLACES_IN_USE = `all ${MAX_ENTRIES} places are in use. Save the session to keep the work, or run Clear recovery data.`;

/** What `get` reaches, or undefined when it is missing or refused: with site data blocked, even naming `indexedDB` throws. */
const reach = <T>(get: () => T): T | undefined => {
  try {
    return get();
  } catch {
    return undefined;
  }
};
const browserStores = (): { indexedDB: IDBFactory | undefined; localStorage: Storage | undefined } =>
  ({ indexedDB: reach(() => indexedDB), localStorage: reach(() => localStorage) });

/** How the journal reads, matches and restores session work held for a scan that is not open. */
export interface HeldWorkRecovery {
  /** Call `fn` with the held work as a session document now, and on every change; null when none is held. */
  watch(fn: (json: string | null) => void): void;
  /**
   * The work on the preview of a file that is opening, as a session document:
   * `serialize` leaves it out. Null when nothing is on the preview, undefined
   * when none is on screen.
   */
  preview?(): string | null | undefined;
  /** Whether a stored copy has work to place on an open scan, or `'on-page'` when all of it is on the page. */
  matchesOpen(json: string): Promise<boolean | 'on-page'>;
  /**
   * Place a stored copy on the open scans it names, after the session source
   * check. `rest` is the document of what is still held in the copy, or null.
   */
  restore(json: string): Promise<{ readonly placed: number; readonly rest: string | null }>;
}

export interface RecoveryHandle {
  /** Call after a source finishes opening. */
  onSourceLoaded(): void;
  /** Call after a scan is removed, with whether any is still open: a notice on screen then says which scans to open. */
  onSourceRemoved(anyOpen: boolean): void;
  /** Call after an import put work on the page: an offer of work the page then holds closes. */
  onWorkRestored(): void;
  /**
   * Every open source closed: drop the live journal entries of this visit and the notice. Work
   * held for a restore (from an earlier visit, another file or a Replace) stays.
   */
  clear(): void;
  /** True while saved work from an earlier visit is waiting to be restored or discarded. */
  hasPending(): boolean;
  /**
   * Store the current session now, as saved work waiting to be restored, before
   * something replaces it. With `held`, work that waits for scans that are not
   * open is kept too. Resolves true once all of it is stored.
   */
  snapshotNow(held?: boolean): Promise<boolean>;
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
  const left = [
    e.viewsLeftOut && `${plural(e.viewsLeftOut, 'saved view')} too large to keep`,
    e.attachedFiles && plural(e.attachedFiles, 'attached file'),
    e.flightPath && `the flight path ${e.flightPath.slice(0, 80)}`,
  ].filter(Boolean).join(' and ');
  return `${parts.join(', ')} on ${workScans(e)}, saved ${new Date(e.savedAt).toLocaleString()}${left ? `, without ${left}` : ''}`;
}

/** The scans the work is on, as one phrase. */
const workScans = (e: RecoveryEntry): string => (e.workOn?.join(' and ') ?? e.fileName).slice(0, 200);

/** The scans to open. The one the entry is matched by goes last, since the scan opened last is the one that is matched. */
const scansToOpen = (e: RecoveryEntry, isOpen: (name: string) => boolean = () => false): string => {
  const all = [...(e.workOn ?? []).filter((n) => n !== e.fileName), e.fileName];
  const left = all.filter((n) => !isOpen(n));
  // Every name is open and none matched: another file of that name is needed.
  const names = (left.length > 0 ? left : all).join(', then ');
  return names.length > 200 && e.workOn ? `those scans, then ${e.fileName}` : names;
};

/** How to make each of those scans again that was a copy held only in memory. */
const copyNotes = (e: RecoveryEntry): string => {
  if (!e.workOn) return unsavedCopyNote(e.summary);
  const names = [...e.workOn, e.fileName];
  try {
    return unsavedCopyNotes(JSON.parse(e.json) as Parameters<typeof unsavedCopyNotes>[0], (c) => names.includes(c.fileName));
  } catch {
    return unsavedCopyNote(e.summary);
  }
};

/** Whether `e` is a copy of held work whose items and views are all in `ids`. */
const heldWithin = (e: RecoveryEntry, ids: ReadonlySet<string>): boolean => {
  const theirs = e.heldWork ? heldWorkItemIds(e.json) : [];
  return theirs.length > 0 && theirs.every((id) => ids.has(id));
};

const summaryOf = (json: string): SessionScanSummary | undefined => {
  try {
    return (JSON.parse(json) as { scanSummary?: SessionScanSummary }).scanSummary;
  } catch {
    return undefined;
  }
};

/** The scans the held work `json` waits for, as one phrase. */
const scansOfHeld = (json: string): string => {
  const built = buildHeldWorkEntry(json, 0, '', Infinity);
  return 'entry' in built ? built.entry.fileName : 'its scan';
};

/**
 * `load`, asked once: later calls get the same loaded module. A save asked for
 * as the page goes away then waits on no import, and reaches the store.
 */
export function keepLoaded<T>(load: () => Promise<T>): () => Promise<T> {
  let loaded: Promise<T> | null = null;
  return () => (loaded ??= load().catch((err: unknown) => {
    loaded = null;
    throw err;
  }));
}

let activeHandle: RecoveryHandle | null = null;
let activeInDatabase = (): boolean => false;
let activeWipe: (() => Promise<void> | undefined) | null = null;

/** Tells the other tabs that all saved work was deleted. Absent in a browser that blocks it: they find out when they next use the store. */
const openTabs = (): BroadcastChannel | undefined => reach(() => new BroadcastChannel('olv-recovery'));
const tellTabs = (): void => {
  const tabs = openTabs();
  tabs?.postMessage('cleared');
  tabs?.close();
};

export function startRecovery(deps: RecoveryDeps): RecoveryHandle {
  let store: RecoveryStore | null = null;
  let pending: RecoveryEntry | null = null;
  // Fresh entries read on boot, newest first, not yet restored or discarded.
  // Writes never replace or delete one of these, and pass their keys to the
  // store so its count and byte caps never evict one.
  let saved: RecoveryEntry[] = [];
  // Those of them a running restore set aside. None is offered until a scan opens.
  const aside = new Set<RecoveryEntry>();
  const held = (key: string | null): boolean => saved.some((e) => e.key === key);
  const visit = newVisit();
  // The live entry this visit wrote for the open source; closing it removes only this.
  let liveKey: string | null = null;
  // Every live entry this visit has stored, by its key: one for each source that was the active scan.
  const written = new Map<string, RecoveryEntry>();
  /** The key of this visit's live entry for `source`: the one stored for it at any density, else its own. Null for a source with no key. */
  const liveKeyFor = (source: SessionScanSummary): string | null => {
    const key = fingerprintKey(source);
    return [...written.values()].find((e) => sameSource(e.summary, source))?.key ?? (key && liveKeyOf({ key }, visit));
  };
  /** The entries this visit may drop to make room: those it stored itself, and earlier copies the page holds. */
  const spareKeys = (): string[] => [...written.keys(), ...[...retired.keys(), ...olderStates()].map((e) => e.key), ...(previewKey ? [previewKey] : [])];
  /** The scans open on the page that can be told apart, `active` first. */
  const openScans = async (active: SessionScanSummary | undefined): Promise<SessionScanSummary[]> =>
    [active, ...((await deps.openSources?.().catch(() => [])) ?? [])].filter((s): s is SessionScanSummary => fingerprintKey(s) !== null);
  // This page's held session work as last reported, the key its copy is stored under, and the work last stored there.
  let heldWorkJson: string | null = null;
  let heldWorkKey: string | null = null;
  let heldWorkStored: string | null = null;
  // The time alone would give two tabs that store in one millisecond the same key.
  let heldCopies = 0;
  const newHeldKey = (): string => `held-work#${visit}-${++heldCopies}`;
  // The items of earlier visits this page took over. Those it holds go on waiting in its own copy.
  const takenOver = new Set<string>();
  /** Whether the copy of held work is stored as the page holds it. */
  const heldIsStored = (): boolean => heldWorkKey !== null && heldWorkStored === heldWorkJson;
  let otherStates: { readonly json: string; readonly of: readonly RecoveryEntry[]; readonly found: readonly RecoveryEntry[] } | null = null;
  /**
   * The copies of earlier visits whose items are all in this page's held work,
   * in another state. With no room left the oldest gives its place up to newer
   * work. A copy set aside in this visit holds replaced work and keeps its
   * place.
   */
  const olderStates = (): readonly RecoveryEntry[] => {
    const json = heldWorkJson;
    if (json === null) return [];
    if (otherStates?.of !== saved || otherStates.json !== json) {
      const ids = new Set(heldWorkItemIds(json));
      otherStates = { json, of: saved, found: saved.filter((e) => e.savedAt < startedAt && heldWithin(e, ids) && holdsOtherState(e.json, json)) };
    }
    return otherStates.found;
  };
  // The key the work on a preview is sent under, and the items in the copy stored there: null while there is none.
  let previewKey: string | null = null;
  let previewIds: readonly string[] | null = null;
  const previewUp = (): boolean => deps.heldWork?.preview?.() !== undefined;
  // Keys no write may evict: saved work waiting, this page's held session work, and the work on a preview.
  // When the preview comes down, the entry that takes its work over may take the place of its copy.
  const keepKeys = (): string[] => {
    const older = olderStates();
    return [...saved.filter((e) => !older.includes(e)).map((e) => e.key), ...(heldWorkKey ? [heldWorkKey] : []), ...(previewKey && previewIds && previewUp() ? [previewKey] : [])];
  };
  // The open source's scan summary, read when it was matched.
  let openSummary: SessionScanSummary | undefined;
  // The facts of every open scan, read with it.
  let openSources: readonly SessionScanSummary[] = [];
  const isOpen = (name: string): boolean => openSources.some((s) => s.fileName.toLowerCase() === name.toLowerCase());
  // The page's session when it was last read, for telling whether saved work is already on the page.
  let openJson: string | null = null;
  const readPage = (json: string | null): void => {
    openJson = json;
    openSummary = json ? summaryOf(json) : undefined;
  };
  const onPage = (e: RecoveryEntry): boolean =>
    openJson !== null && entryMatchesSource(e, openSummary, matchSessionToScan) && pageHolds(openJson, e.json, parseSession);
  /** What the session code says of a copy of held work; null when it cannot say. */
  const heldMatch = async (e: RecoveryEntry): Promise<boolean | 'on-page' | null> =>
    deps.heldWork ? await deps.heldWork.matchesOpen(e.json).catch(() => null) : false;
  /** Like `onPage`, and also for a copy of held work, whose scans are matched by the session code. */
  const isHere = async (e: RecoveryEntry): Promise<boolean> => (e.heldWork ? (await heldMatch(e)) === 'on-page' : onPage(e));
  /**
   * The copies of earlier visits that the page holds in full, `json` being its
   * session. Work set aside in this visit is not among them: a Replace is about
   * to take it off the page.
   */
  const coveredBy = async (json: string): Promise<RecoveryEntry[]> => {
    const covered: RecoveryEntry[] = [];
    for (const e of saved) {
      if (e.savedAt >= startedAt || e === pending || aside.has(e)) continue;
      if (await isHere(e) && (!e.heldWork || (hasAllWorkOf(json, e.json) && !holdsOtherState(e.json, json)))) covered.push(e);
    }
    return covered;
  };
  // Counts imports that put work on the page, so a match read before one is taken again.
  let imports = 0;
  // Entries saved before this belong to an earlier visit.
  const startedAt = Date.now();
  // Entries whose work a restore put on the page, each with its scans. They are
  // settled once a later live write reads the page with those scans open.
  const retired = new Map<RecoveryEntry, readonly SessionScanSummary[]>();
  /** Note that the page holds the work of `e`, whose scans are `on`. The write asked for here settles its stored copy. */
  const retire = (e: RecoveryEntry, on: readonly SessionScanSummary[]): void => { retired.set(e, on); again(); };
  /** Whether a restore put work from the stored copy of `e` on the page, and no stored session holds that work yet. */
  const inTransit = (e: RecoveryEntry): boolean => [...retired.keys()].some((r) => r !== e && r.key === e.key);
  // For an entry the store does not hold yet, the copy it holds in its place.
  const firstPart = new WeakMap<RecoveryEntry, RecoveryEntry>();
  /** Bring the stored copy of a restored entry in line with `saved`: what still waits of it, or nothing. */
  const settleCopy = async (s: RecoveryStore, e: RecoveryEntry): Promise<void> => {
    const expected = firstPart.get(e) ?? e;
    const waiting = [...retired.keys()].find((r) => r !== e && r.key === e.key);
    if (waiting) {
      firstPart.set(waiting, expected);
      return;
    }
    const rest = saved.find((x) => x.key === e.key);
    await (rest ? s.put(rest, keepKeys(), false, spareKeys(), expected) : s.remove(e.key, expected.savedAt, expected.json)).catch(() => {
      // Refused, the store still holds the earlier copy.
      if (rest) firstPart.set(rest, expected);
    });
  };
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
  // The generation of the last deletion of the whole journal. A write asked for
  // before it is dropped, waiting or retried, and is not asked for again.
  let lastWipe = -1;
  // The end of the gesture that chose the deletion is not new work: the release
  // of its key, and the change event of the field it was typed in.
  let endOfWipe = false;
  // Writes run one at a time in the order they were asked for, so a slow
  // snapshot taken earlier cannot land after a later write. Clears skip the
  // queue: a write still serializing sees the generation move and stores
  // nothing, and a put already sent reaches IndexedDB first, so it is applied
  // before the clear and then deleted by it.
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (op: () => Promise<unknown> | undefined): void => {
    const gen = generation;
    queue = queue.then(() => gen < lastWipe ? undefined : op()).then(() => {}, () => {});
  };

  // Why the journal went off by itself, until the user is told, which waits for work on the page.
  let untold: NotKept | null = null;
  // Each reason is told once in a visit. `heldOn` names the scans that Save session needs open to write held work.
  const told = new Set<NotKept>();
  // Whether work of this page or another tab was in one of the places when the last put was refused as full.
  let inUse = false;
  const tellNotKept = (why: NotKept, heldOn?: string): void => {
    if (told.has(why)) return;
    told.add(why);
    const text = why === 'skipped-full' && inUse ? PLACES_IN_USE : NOT_KEPT_WHY[why];
    deps.notKept?.(`Work on this page is not being saved for recovery: ${heldOn ? text.replace('Save the session', `Open ${heldOn}, then save the session`) : text}`);
  };

  const disable = (why: string): void => {
    off = true;
    debounce.cancel();
    setRecoveryStatus(`off:${why}`);
    untold = why === 'user' ? null : why === 'storage-unavailable' ? why : 'write-failed';
  };

  // The entry the notice offers to restore.
  let offered: RecoveryEntry | null = null;
  const hideNotice = (): void => {
    offered = null;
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
    first = false,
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
    // On a phone the notice waits behind any other transient card, unless it offers work for the open scan.
    appTransientLane().claim(el, undefined, { first });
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
   * Newer held work with another state of an item comes first: once the older
   * one is on the page, the item is not placed again.
   */
  const matchFor = async (now: number): Promise<RecoveryEntry | null> => {
    if (!sourceOpen) return null;
    const e = newestMatch(saved.filter((x) => !aside.has(x) && !onPage(x)), [openSummary, ...openSources], now, matchSessionToScan);
    for (const h of deps.heldWork ? saved : []) {
      if (!h.heldWork || aside.has(h) || isStale(h, now)) continue;
      if (e && !(h.savedAt > e.savedAt && holdsOtherState(h.json, e.json))) continue;
      if (await heldMatch(h) === true) return saved.includes(h) ? h : null;
    }
    return e && saved.includes(e) ? e : null;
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

  /** Close a notice whose work is all on the page, and an offer with nothing left to place on an open scan. The copy stays in `saved`. */
  const closeIfDone = async (): Promise<void> => {
    const e = pending;
    if (!e) return;
    const offer = offered === e;
    const done = await isHere(e) || (e.heldWork && offer && (await heldMatch(e)) === false);
    if (!done || restoring || pending !== e) return;
    pending = null;
    hideNotice();
  };

  /**
   * Read the page again after work was put on it, then offer the next saved
   * work. A copy the page holds in full is not offered later in the visit,
   * whatever is deleted from the page meanwhile. A page that cannot be read
   * leaves the offers as they are, except after a restore (`restored`).
   */
  const lookAgain = async (restored: boolean): Promise<void> => {
    const gen = generation;
    const seen = imports;
    const outdated = (): boolean => gen !== generation || seen !== imports || restoring || off || deps.lifetime.signal.aborted;
    const json = await snapshot();
    if (outdated() || (!json && !restored)) return;
    if (json) {
      readPage(json);
      await closeIfDone();
      const covered = await coveredBy(json);
      const scans = covered.some((e) => e.heldWork) ? await openScans(openSummary) : [];
      if (outdated()) return;
      saved = saved.filter((e) => !covered.includes(e));
      for (const e of covered) retire(e, e.heldWork ? scans : [e.summary]);
    }
    if (!pending) offerNext();
  };

  const discard = (): void => {
    const e = pending;
    pending = null;
    hideNotice();
    saved = saved.filter((x) => x !== e);
    if (e) enqueue(() => (inTransit(e) ? undefined : store?.remove(e.key, e.savedAt).catch(() => disable('remove-failed'))));
    offerNext();
  };

  /** Drop what this page was about to write or offer, because the whole journal is deleted. */
  const forget = (): void => {
    invalidate();
    lastWipe = generation;
    endOfWipe = true;
    debounce.cancel();
    liveKey = null;
    written.clear();
    retired.clear();
    aside.clear();
    cleared = true;
    heldWorkKey = null;
    previewKey = previewIds = null;
  };

  /** Delete the whole journal now, without waiting on queued writes. Rejects when a part of it may be left. */
  const wipe = (): Promise<void> | undefined => {
    forget();
    // A fallback copy that did not migrate to IndexedDB is deleted with the rest.
    const gone = removeLocalFallback(browserStores().localStorage);
    const done = store?.clear().then(tellTabs, (err: unknown) => { disable('clear-failed'); throw err; });
    return gone ? done : (done ?? Promise.resolve()).then(() => { throw new Error('fallback-left'); });
  };

  const notCleared = (): void =>
    showNotice('Some recovery data could not be deleted.', [
      ['Try again', clearAll, CLEAR_TIP, 'risk'],
      ['Close', hideNotice, 'Close this notice.'],
    ]);

  const clearAll = (): void => {
    void (wipe() ?? Promise.resolve()).then(() => {
      // Confirm in place of the notice, then let it go.
      showNotice('Recovery data in this browser was deleted.', []);
      const shown = notice;
      setTimeout(() => { if (notice === shown) hideNotice(); }, 4000);
    }, notCleared);
  };

  // The two delete actions differ in scope, so each label names it.
  const DISCARD = 'Discard this work';
  const CLEAR = 'Clear all saved work';
  const DISCARD_TIP = 'Delete only this unsaved work from the browser. Other saved work stays.';
  const CLEAR_TIP = 'Delete every piece of work saved for recovery in this browser, for all files.';

  const turnOff = (): void => {
    setRecoveryEnabled(false);
    void (wipe() ?? Promise.resolve()).then(() => {
      // The deletion can have made room for a setting a full store refused.
      if (!setRecoveryEnabled(false)) showNotice(`Recovery is off on this page. ${OFF_UNSTORED}`, [['Close', hideNotice, 'Close this notice.']]);
    }, notCleared);
    disable('user');
  };

  const offerReopen = (e: RecoveryEntry): void =>
    showNotice(e.heldWork
      ? `Session work is waiting for its scan: ${describe(e)}. Open ${e.fileName} to restore it.${unsavedCopyNote(e.summary)}`
      : `Unsaved work found: ${describe(e)}. Open ${scansToOpen(e)} again (the same ${e.workOn ? 'files or URLs' : 'file or URL'}) to restore it.${copyNotes(e)}`, [
      [DISCARD, discard, DISCARD_TIP, 'risk'],
      [CLEAR, clearAll, CLEAR_TIP, 'risk'],
      ['Turn off recovery', turnOff, 'Stop saving work for recovery in this browser and delete what is saved.', 'risk'],
    ], { text: e.heldWork ? `Session work for ${e.fileName}` : `Unsaved work on ${workScans(e)}` });

  /**
   * A snapshot taken at `gen` no longer describes what the user wants kept:
   * the journal was cleared or turned off, a source closed, loaded or is
   * changing the scene, or the app is shutting down.
   */
  const stale = (gen: number): boolean =>
    gen !== generation || off || !recoveryEnabled() || deps.isLoading() || deps.lifetime.signal.aborted;
  /** Ask again for a write that was not made. */
  const again = (gen = generation): void => { if (gen >= lastWipe && !off && !deps.lifetime.signal.aborted) debounce.schedule(); };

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

  /** Note a write that was skipped. Journaling goes on: the next one is tried. */
  const skipped = (s: RecoveryStore, why: NotKept): NotKept => {
    setRecoveryStatus(`on:${s.backend}:${why}`);
    return why;
  };

  /** A put was refused: note a skipped write, or turn the journal off on any other failure. Returns the reason. */
  const putFailed = (s: RecoveryStore, err: unknown): NotKept => {
    // Every place is taken, by work waiting to be restored or by other work.
    if (err instanceof Error && err.message === 'held-full') {
      const { kept = [] } = err as { kept?: readonly string[] };
      inUse = !kept.every((k) => held(k) || (k === heldWorkKey && heldWorkItemIds(heldWorkStored ?? '').some((id) => takenOver.has(id))));
      return skipped(s, 'skipped-full');
    }
    // Too large for this store, or over the browser's quota.
    if (isSizeRefusal(err)) return skipped(s, (err as Error).message === 'too-large-for-localstorage' ? 'skipped-too-large' : 'skipped-quota');
    disable(`write-failed:${err instanceof Error ? err.name : 'error'}`);
    return 'write-failed';
  };

  /** A held-work document as an entry under `key`, within the size the store takes. */
  const heldEntry = (s: RecoveryStore, json: string, key: string): ReturnType<typeof buildHeldWorkEntry> =>
    buildHeldWorkEntry(json, Date.now(), key, s.backend === 'localstorage' && json.length > LOCAL_STORAGE_MAX_BYTES ? LOCAL_STORAGE_MAX_BYTES : undefined);

  const dropPreviewCopy = async (s: RecoveryStore): Promise<void> => {
    const k = previewKey;
    previewKey = previewIds = null;
    if (k) await s.remove(k).catch(() => {});
  };

  /** The entries of this visit with work that the held work `json` lacks or has in another state. */
  const besideHeld = (json: string): string[] =>
    [...written.values()].filter((e) => !hasAllWorkOf(json, e.json) || holdsOtherState(e.json, json)).map((e) => e.key);

  /**
   * Bring the stored copy of this page's held session work in line with the
   * page: stored when it changed, removed when none is held. With no place left
   * it takes that of an entry of this visit, in one step of the store. Entries
   * in `own`, by default those with other work, keep theirs. Nothing is stored
   * while recovery is off. Resolves null when the two agree, or the reason for
   * a refusal.
   */
  const syncHeldWork = async (leaving = false, own?: readonly string[]): Promise<NotKept | null | undefined> => {
    const s = store;
    if (!s || off || !recoveryEnabled() || deps.lifetime.signal.aborted) return undefined;
    const json = heldWorkJson;
    const dropCopy = async (): Promise<void> => {
      const k = heldWorkKey;
      heldWorkKey = null;
      if (k) await s.remove(k).catch(() => {});
    };
    if (json === null) {
      await dropCopy();
      return null;
    }
    // A copy read on boot that this page holds in full is the same work: one copy is kept, this page's once it is stored.
    const ids = new Set(heldWorkItemIds(json));
    const same = saved.filter((e) => heldWithin(e, ids) && !holdsOtherState(e.json, json));
    const sameKeys = same.map((e) => e.key);
    const built = heldEntry(s, json, heldWorkKey ?? newHeldKey());
    if ('skip' in built) {
      const tooLarge = built.skip === 'too-large';
      // An earlier state of the same work stays stored when the present one is too large.
      const before = tooLarge && heldWorkKey !== null && heldWorkStored !== null && heldWorkItemIds(heldWorkStored).some((id) => ids.has(id));
      if (!before) await dropCopy();
      return tooLarge ? skipped(s, 'skipped-too-large') : undefined;
    }
    // A copy under a new key has nothing stored.
    if (heldWorkKey === null) heldWorkStored = null;
    // Set before the put, so a write that does not wait for it stores the next copy in its place.
    heldWorkKey = built.entry.key;
    const gen = generation;
    try {
      await s.put(built.entry, [...keepKeys().filter((k) => !sameKeys.includes(k)), ...(own ?? besideHeld(json))], leaving, [...spareKeys(), ...sameKeys]);
      heldWorkStored = json;
    } catch (err) {
      return gen < lastWipe ? undefined : putFailed(s, err);
    }
    for (const e of [...same, ...retired.keys()]) for (const id of heldWorkItemIds(e.json)) takenOver.add(id);
    if (same.length > 0) {
      saved = saved.filter((e) => !same.includes(e));
      if (pending && same.includes(pending)) {
        pending = null;
        hideNotice();
      }
      for (const e of same) if (!inTransit(e)) await s.remove(e.key, e.savedAt).catch(() => {});
    }
    // The preview is down and its work is in this copy.
    if (previewIds?.every((id) => ids.has(id)) && !previewUp()) await dropPreviewCopy(s);
    return null;
  };
  /** Bring that copy in line after a change. When it is refused, the next write tries again (`holdApart`). */
  const heldChanged = (): void => enqueue(async () => {
    const gen = generation;
    if (await syncHeldWork()) again(gen);
  });
  deps.heldWork?.watch((json) => {
    heldWorkJson = json;
    heldChanged();
  });

  /** Store the work on a preview, `json`, under its own key. Resolves with the entry, or null when it was refused, which the user is told. */
  const putPreviewCopy = async (s: RecoveryStore, json: string, leaving: boolean): Promise<RecoveryEntry | null> => {
    const built = heldEntry(s, json, previewKey ?? `${newHeldKey()}-preview`);
    if ('skip' in built) {
      if (built.skip === 'too-large') tellNotKept(skipped(s, 'skipped-too-large'));
      return null;
    }
    // Set before the put, so a clear removes a copy that is still being sent.
    previewKey = built.entry.key;
    const gen = generation;
    try {
      await s.put(built.entry, [...keepKeys(), ...(liveKey ? [liveKey] : [])], leaving, spareKeys());
      if (previewKey === built.entry.key) previewIds = heldWorkItemIds(json);
      return built.entry;
    } catch (err) {
      if (gen >= lastWipe) tellNotKept(putFailed(s, err));
      return null;
    }
  };

  /**
   * Bring the stored copy of the work on a preview in line with the page. Once
   * the preview is down, the copy goes when the copy of held work holds its
   * work, or when nothing on the page is left to store (`stored`).
   */
  const copyPreviewWork = async (gen: number, leaving: boolean, stored = false): Promise<void> => {
    const s = store;
    if (!s || stale(gen)) return again(gen);
    const json = deps.heldWork?.preview?.();
    if (json) {
      await putPreviewCopy(s, json, leaving);
      return;
    }
    if (!previewKey) return;
    const isHeld = heldWorkJson !== null && heldWorkItemIds(heldWorkJson).some((id) => previewIds?.includes(id));
    if (json === null || (!leaving && (isHeld ? (await syncHeldWork()) === null : stored))) await dropPreviewCopy(s);
  };

  /** The journal went off by itself: tell the user once there is work on the page to lose. */
  const tellIfWork = async (why: NotKept): Promise<void> => {
    const json = await snapshot();
    if (untold !== why || !recoveryEnabled()) return;
    const built = json ? buildEntry(json, Date.now()) : null;
    const inSession = !!json && !!built && (!('skip' in built) || notStored(json, built.skip) !== null);
    if (!inSession && !deps.heldWork?.preview?.()) return;
    untold = null;
    tellNotKept(why);
  };

  const pathLeftOut = (): Pick<RecoveryEntry, 'flightPath'> => {
    const flightPath = deps.flightPathName?.();
    return flightPath ? { flightPath } : {};
  };

  /** Whether all the work in `json` waits for scans that are not open, so its held copy holds it. */
  const onlyHeldWork = (json: string): boolean =>
    heldWorkJson !== null && heldWorkItemIds(json).length > 0 && hasAllWorkOf(heldWorkJson, json);

  /** What to tell the user when `buildEntry` skipped the session `json`, or null when it leaves no work of an open scan out. */
  const notStored = (json: string, skip: string): NotKept | null =>
    skip === 'too-large' ? 'skipped-too-large' : skip === 'no-source' && heldWorkItemIds(json).length > 0 && !onlyHeldWork(json) ? 'skipped-no-source' : null;

  /**
   * Store the held work that the session `json` leaves out, for example when only
   * a streamed scan is open. This comes before the entry of that session changes,
   * because that entry may have the only copy. The entry gives up its place when
   * the page has no other work.
   * Resolves false when the copy is refused, which the user is told unless
   * another entry has the work.
   */
  const holdApart = async (s: RecoveryStore, json: string | null, leaving: boolean): Promise<boolean> => {
    const gen = generation;
    const work = heldWorkJson;
    if (work === null || heldIsStored()) return true;
    if (json && hasAllWorkOf(json, work)) {
      // The session has it. With no other work in it, the copy of held work stands for it.
      if (!leaving && onlyHeldWork(json)) await syncHeldWork();
      return true;
    }
    const has = (e: RecoveryEntry): boolean => hasAllWorkOf(e.json, work) && !holdsOtherState(e.json, work);
    if (saved.some(has)) return true;
    const source = json && heldWorkItemIds(json).length > 0 ? summaryOf(json) : undefined;
    // This session writes over its own entry, so the held work in that entry goes.
    const own = source && liveKeyFor(source);
    const why = await syncHeldWork(leaving, json ? (own ? [own] : []) : undefined);
    if (why) {
      // The store is asked once this write is done, since that changes the entries.
      if (!told.has(why)) enqueue(async () => {
        const rows = await s.list();
        // With no scan open, Save session writes it as it is.
        const scanOpen = json !== null || sourceOpen || previewUp();
        if (gen === generation && heldWorkJson === work && !rows.some(has)) tellNotKept(why, scanOpen ? scansOfHeld(work) : undefined);
      });
      return false;
    }
    return true;
  };

  const write = async (leaving: boolean): Promise<void> => {
    if (!recoveryEnabled()) disable('user');
    if (untold) return tellIfWork(untold);
    const gen = generation;
    // A page that is going away may not get to a second put, so both are sent at once.
    const copy = leaving ? copyPreviewWork(gen, true) : null;
    const stored = await writeSession(gen, leaving);
    await (copy ?? copyPreviewWork(gen, false, stored));
  };

  /** Store the session of the open scan. Resolves true when it is stored, or when there is no work to store. */
  const writeSession = async (gen: number, leaving: boolean): Promise<boolean> => {
    const s = store;
    // Nothing is written while the store opens or a file changes the scene, nor
    // from an outdated snapshot. The write is asked for again.
    const later = (): boolean => { again(gen); return false; };
    if (!s || stale(gen)) return later();
    const seen = imports;
    const before = [...retired];
    let failed = false;
    const json = await deps.serialize().catch((err: unknown) => { failed = true; return snapshotFailed(err); });
    if (stale(gen)) return later();
    const holding = holdApart(s, json, leaving);
    // A page that is going away sends its session without waiting for the held copy.
    if (!leaving) await holding;
    // Serializing waits on lazy imports. Everything from this check to the
    // store call below runs in one task, so nothing can change in between.
    if (stale(gen)) return later();
    // With a scan open, no session means it cannot be read yet, as while an imported one waits for its scan.
    if (!json) return !failed && !sourceOpen;
    const built = heldIsStored() && onlyHeldWork(json) ? { skip: 'no-work' as const } : buildEntry(json, Date.now());
    // Work a restore put on the page before the session was read: the page is its latest state, so it can leave the stored copy.
    const dropRetired = async (open: readonly SessionScanSummary[]): Promise<void> => {
      for (const [e, on] of before) {
        if (!retired.has(e) || !on.every((x) => open.some((o) => sameSource(x, o)))) continue;
        retired.delete(e);
        await settleCopy(s, e);
      }
    };
    if ('skip' in built) {
      const why = notStored(json, built.skip);
      if (why) tellNotKept(skipped(s, why));
      if (built.skip !== 'no-work') return false;
      const apart = await holding;
      // The held work is stored, at this attempt or before.
      if (apart && heldWorkJson !== null) setRecoveryStatus(`on:${s.backend}`);
      // No work on this source: drop the entry this visit wrote, so an empty session is never offered.
      // It stays while the held work it may have is in no copy of its own.
      const source = summaryOf(json);
      const own = source && liveKeyFor(source);
      if (apart && own && written.delete(own)) await s.remove(own).catch(() => {});
      const open = before.length > 0 ? await openScans(source) : [];
      if (!stale(gen)) await dropRetired(open);
      return true;
    }
    const { summary } = built.entry;
    const live: RecoveryEntry = { ...built.entry, ...pathLeftOut(), key: liveKeyFor(summary) ?? liveKeyOf(built.entry, visit) };
    // An entry written while another scan was active may have the only copy of work this session leaves out: it goes last.
    const others = [...written.values()].filter((e) => e.key !== live.key && !hasAllWorkOf(json, e.json)).map((e) => e.key);
    const put = (keep: readonly string[]): Promise<void> => s.put(live, [...keepKeys(), ...keep], leaving, spareKeys());
    try {
      liveKey = live.key;
      written.set(live.key, live);
      // A page that is going away asks to keep the other entries only while there can be a place for them.
      const first = leaving && new Set([...keepKeys(), ...others]).size >= MAX_ENTRIES ? [] : others;
      await put(first).catch((err: unknown) => { if (first.length === 0 || gen < lastWipe) throw err; return put([]); });
      setRecoveryStatus(`on:${s.backend}`);
    } catch (err) {
      if (gen >= lastWipe) tellNotKept(putFailed(s, err));
      return false;
    }
    const open = await openScans(summary);
    // A clear since the put removed what this visit wrote.
    if (stale(gen)) return false;
    // An entry written while another scan was active goes once this one holds its work.
    for (const e of [...written.values()]) {
      if (e === live || !hasAllWorkOf(json, e.json)) continue;
      written.delete(e.key);
      await s.remove(e.key).catch(() => {});
    }
    await dropRetired(open);
    // A copy from an earlier visit whose work the live entry holds can go too.
    // An import since the snapshot means `json` is not what the page holds.
    const behind = (): boolean => stale(gen) || seen !== imports;
    if (behind()) return true;
    readPage(json);
    await closeIfDone();
    const covered = await coveredBy(json);
    if (behind()) return true;
    saved = saved.filter((e) => !covered.includes(e));
    for (const e of covered) await s.remove(e.key, e.savedAt).catch(() => {});
    return true;
  };

  // True while the page is being hidden: it may be going away.
  let leaving = false;
  const debounce = createDebouncer(() => {
    const last = leaving;
    enqueue(() => write(last));
  }, DEBOUNCE_MS, LONGEST_WAIT_MS);
  const opts = { capture: true, passive: true, signal: deps.lifetime.signal } as const;
  for (const type of ['keydown', 'pointerdown', 'input']) {
    window.addEventListener(type, (e) => { if (!(e as KeyboardEvent).repeat) endOfWipe = false; }, opts);
  }
  for (const type of ['pointerup', 'wheel', 'keyup', 'change', 'input']) {
    window.addEventListener(type, () => { if ((!off || untold) && !(endOfWipe && (type === 'keyup' || type === 'change'))) debounce.schedule(); }, opts);
  }
  const flushLast = (): void => {
    leaving = true;
    debounce.flush();
    leaving = false;
  };
  const checkCleared = (): void => { void store?.checkCleared?.().catch(() => {}); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushLast(); else checkCleared(); }, opts);
  window.addEventListener('pagehide', flushLast, opts);
  // A copy stored before the source file's hash was known is stored again with it, so a restore can confirm the file.
  const offDigest = onSourceDigestSettled(() => { if (written.size > 0 && !off) debounce.schedule(); });
  deps.lifetime.register(() => { offDigest(); debounce.cancel(); hideNotice(); }, 'session recovery');

  if (!recoveryEnabled()) {
    setRecoveryStatus('off:user');
    off = true;
  } else {
    setRecoveryStatus('starting');
    void openRecoveryStore(browserStores())
      .then(async (s) => {
        if (!s) return disable('storage-unavailable');
        store = s;
        s.onCleared?.(forget);
        const tabs = s.checkCleared && openTabs();
        if (tabs) {
          tabs.onmessage = checkCleared;
          deps.lifetime.register(() => tabs.close(), 'session recovery tabs');
        }
        setRecoveryStatus(`on:${s.backend}`);
        // A clear asked for while the store was opening had nothing to delete yet.
        if (cleared) return void s.clear().catch(() => {});
        // Work this page held before the store opened.
        if (heldWorkJson !== null) heldChanged();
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
      { text: e.heldWork ? `Session work for ${e.fileName}` : `Unsaved work for ${e.fileName}`, actions: [restore] }, true);
    offered = e;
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
      const sources = (await deps.openSources?.().catch(() => [])) ?? [];
      if (outdated()) return;
      readPage(json);
      openSources = sources;
      const e = await matchFor(now);
      if (outdated()) return;
      if (seen !== imports) return matchSource();
      let newest: RecoveryEntry | undefined;
      for (const x of e ? [] : saved) {
        if (isStale(x, now) || aside.has(x) || await isHere(x)) continue;
        newest = x;
        break;
      }
      if (outdated()) return;
      if (seen !== imports) return matchSource();
      pending = e ?? newest ?? null;
      if (e) offerRestore(e);
      else if (newest) {
        showNotice(
          newest.heldWork
            ? `Session work was not placed: ${describe(newest)}. It needs ${newest.fileName} open.${unsavedCopyNote(newest.summary)}`
            : newest.workOn?.some(isOpen) && !isOpen(newest.fileName)
              ? `Unsaved work is waiting: ${describe(newest)}. Open ${scansToOpen(newest, isOpen)} as well to restore it.${copyNotes(newest)}`
              : `The open file differs from ${newest.fileName}, so the unsaved work (${describe(newest)}) was not restored. Open ${scansToOpen(newest, isOpen)} to restore it.${copyNotes(newest)}`,
          [['Keep for later', hideNotice, 'Close this notice. The unsaved work stays saved in this browser.', 'go'], [DISCARD, discard, DISCARD_TIP, 'risk'], [CLEAR, clearAll, CLEAR_TIP, 'risk']],
          { text: newest.heldWork ? `Session work for ${newest.fileName}` : `Unsaved work on ${workScans(newest)}` },
        );
      } else hideNotice();
    }, snapshotFailed);
  };

  /** Whether another tab deleted all saved work since `e` was offered. It is then not restored, and a notice says why. */
  const deletedSince = async (e: RecoveryEntry): Promise<boolean> => {
    if (!store?.checkCleared) return false;
    await store.checkCleared().catch(() => {});
    if (pending === e) return false;
    if (!pending && !off) showNotice('This work was not restored: it was deleted in another tab.', [['Close', hideNotice, 'Close this notice.']]);
    return true;
  };

  const restoreEntry = async (e: RecoveryEntry): Promise<void> => {
    hideNotice();
    // The entry stays pending, so no write can delete it, until the import
    // reports that it applied the saved work.
    restoring = true;
    if (await deletedSince(e)) {
      restoring = false;
      return;
    }
    const applied = await deps.restore(e.json).catch(() => false);
    restoring = false;
    if (pending !== e) return;
    if (applied !== true) return offerRestore(e);
    pending = null;
    // A Replace stores the open work beside its live entry: one document under two keys is one copy.
    for (const x of [e, ...saved]) if (x.json === e.json) retire(x, [x.summary]);
    saved = saved.filter((x) => !retired.has(x));
    await lookAgain(true);
  };

  /**
   * Restore held session work read on boot. What it placed leaves the stored
   * copy once the session of the page is stored. What waits for another scan
   * stays in it, or moves to this page's own held work. An item the scene has
   * already is not placed again; when the copy has another state of it, the
   * copy stays as it is.
   */
  const restoreHeldEntry = async (e: RecoveryEntry): Promise<void> => {
    const held = deps.heldWork;
    if (!held) return;
    hideNotice();
    restoring = true;
    if (await deletedSince(e)) {
      restoring = false;
      return;
    }
    const out = await held.restore(e.json).catch(() => null);
    const page = out?.placed ? await snapshot() : null;
    const scans = out?.placed ? await openScans(page === null ? openSummary : summaryOf(page)) : [];
    const match = out?.placed ? null : await heldMatch(e);
    restoring = false;
    if (pending !== e) return;
    // Declined, or not placed: it is offered again while an open scan can take a part of it.
    if (!out?.placed && match !== 'on-page' && match !== false) return offerRestore(e);
    pending = null;
    if (out?.placed) {
      imports += 1;
      if (page !== null && holdsOtherState(e.json, page)) aside.add(e);
      else {
        const left = out.rest === null ? null : buildHeldWorkEntry(out.rest, e.savedAt, e.key);
        const kept = left && 'entry' in left ? { ...(e.viewsLeftOut ? { viewsLeftOut: e.viewsLeftOut } : {}), ...left.entry } : null;
        saved = saved.flatMap((x) => (x === e ? (kept ? [kept] : []) : [x]));
        retire(e, scans);
      }
      // The page's own held work may have changed with it.
      heldChanged();
    }
    await lookAgain(true);
  };

  activeHandle = {
    onSourceLoaded() {
      generation += 1;
      sourceOpen = true;
      liveKey = null;
      openSources = [];
      aside.clear();
      readPage(null);
      matchSource();
      // Read the session once with the scan open. The modules that write it are
      // then loaded, so work done just before the page goes away is stored too.
      if (!off) debounce.schedule();
    },
    onSourceRemoved(anyOpen) {
      if (!anyOpen) sourceOpen = false;
      if (!notice || !pending) return;
      if (anyOpen) matchSource();
      else offerReopen(pending);
    },
    onWorkRestored() {
      imports += 1;
      // A restore that runs reads the page itself once it ends.
      if (saved.length && sourceOpen && !off && !restoring) void lookAgain(false);
    },
    hasPending: () => saved.length > 0,
    async snapshotNow(withHeld = false) {
      const s = store;
      const gen = generation;
      const cancelled = (): boolean => gen < lastWipe || off || !recoveryEnabled() || deps.lifetime.signal.aborted;
      if (!s || cancelled()) return false;
      // A session that cannot be written is not kept. Null without a failure means there is none.
      let failed = false;
      const json = await deps.serialize().catch((err: unknown) => { failed = true; return snapshotFailed(err); });
      if (cancelled()) return false;
      const built = json ? buildEntry(json, Date.now()) : null;
      const noSession = !json || !built || ('skip' in built && notStored(json, built.skip) === null);
      // Set aside by a running restore, a copy is not the next one to offer.
      const setAside = (copy: RecoveryEntry): void => {
        saved = [copy, ...saved];
        if (restoring) aside.add(copy);
      };
      // Held work the session does not carry, as with no scan open, is kept through its own copy.
      const apart = withHeld && heldWorkJson !== null && !(json && hasAllWorkOf(json, heldWorkJson));
      /** Whether each part kept so far is stored in full, as it is. */
      let whole = !failed && !(built && 'skip' in built && built.skip === 'unreadable');
      if (apart) {
        await queue;
        if (cancelled()) return false;
        const stored = async (): Promise<RecoveryEntry | undefined> => (await s.list().catch(() => [])).find((e) => e.key === heldWorkKey);
        let copy = await stored();
        if (cancelled()) return false;
        // Refused before, or removed by another tab, it is sent once more. A partial restore in
        // another tab leaves only the rest of it, under the same key and time.
        const complete = (row: RecoveryEntry | undefined): boolean =>
          !!row && !row.viewsLeftOut && heldIsStored() && row.json === heldWorkJson;
        if (!complete(copy) && !(copy?.viewsLeftOut && heldIsStored())) {
          // Another tab changed the stored copy. It stays, and this page's gets its own key.
          if (copy && !copy.viewsLeftOut && copy.json !== heldWorkStored) heldWorkKey = null;
          await syncHeldWork();
          copy = await stored();
          if (cancelled()) return false;
        }
        whole = whole && complete(copy);
        // A copy of an earlier state is set aside too. Otherwise the next held work is written over it.
        if (copy) {
          setAside(copy);
          heldWorkKey = null;
        }
      }
      // So is the work on a preview, which the session leaves out.
      const onPreview = !!deps.heldWork?.preview?.();
      if (onPreview) {
        await queue;
        if (cancelled()) return false;
        const work = deps.heldWork?.preview?.();
        const copy = work && await putPreviewCopy(s, work, false);
        if (cancelled()) return false;
        if (!copy || copy.viewsLeftOut) whole = false;
        // Refused, it does not stop the work of the open scan from being kept.
        if (copy) {
          setAside(copy);
          previewKey = previewIds = null;
        }
      }
      if ((apart || onPreview) && noSession) return whole;
      if (!built || 'skip' in built) return false;
      // Under its held key, so live writes for this source go on beside it.
      const entry: RecoveryEntry = { ...built.entry, ...pathLeftOut(), key: `${heldKey(built.entry)}-${visit}-${++heldCopies}` };
      if (held(entry.key)) return false;
      try {
        await s.put(entry, keepKeys(), false, spareKeys());
      } catch {
        return false;
      }
      if (cancelled()) return false;
      // Held from now on: later writes never replace it, and reopening the file offers it back.
      setAside(entry);
      if (restoring) return whole;
      pending = entry;
      if (sourceOpen) matchSource();
      return whole;
    },
    clear() {
      sourceOpen = false;
      openSources = [];
      readPage(null);
      // Writes still serializing for the closed source store nothing.
      generation += 1;
      pending = null;
      hideNotice();
      debounce.cancel();
      // Goes out at once: a put already sent is applied first, then removed by this.
      // Every layer that was active has its own entry, and all of them closed.
      const own = new Set([...written.keys(), ...(liveKey ? [liveKey] : []), ...(previewKey ? [previewKey] : [])]);
      liveKey = previewKey = previewIds = null;
      written.clear();
      for (const k of own) if (!held(k)) void store?.remove(k).catch(() => {});
      // Work restored in this visit closed with them.
      const done = [...retired.keys()];
      retired.clear();
      if (store) for (const e of done) void settleCopy(store, e);
      // Work that waits for another scan may have had its only copy in an entry removed here.
      if (heldWorkJson !== null && !heldIsStored()) heldChanged();
    },
  };
  activeWipe = wipe;
  // Its deletion is recorded in the store. A second one would read as another tab's.
  activeInDatabase = () => store?.backend === 'indexeddb';
  return activeHandle;
}

/**
 * Delete every journal entry, whatever store holds them. Used by Clear recovery data and when the user turns recovery off.
 * Every clear is attempted; rejects if any of them failed. A database that is there but does
 * not open may hold work, so it counts as failed. Firefox before 115 answers InvalidStateError
 * in a private window, where there is none.
 */
export async function clearRecoveryJournal(): Promise<void> {
  let failed = false;
  activeHandle?.clear();
  await activeWipe?.()?.catch(() => { failed = true; });
  const stores = browserStores();
  if (!removeLocalFallback(stores.localStorage)) failed = true;
  if (failed || !activeInDatabase()) {
    const refused = (why: unknown): void => { if ((why as { name?: unknown } | null)?.name !== 'InvalidStateError') failed = true; };
    const store = await openRecoveryStore(stores, refused).catch(() => null);
    await store?.clear().then(tellTabs, () => { failed = true; });
  }
  if (failed) throw new Error('recovery-clear-failed');
}
