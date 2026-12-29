/**
 * captureProvenance.ts
 *
 * The one capture-type verdict every surface reads.
 *
 * `provenance.classify` was called at three sites with three different argument
 * lists: the Inspector's Provenance card (`app/inspectorCardRefreshers.ts`), the
 * technical-report PDF (`app/reportExport.ts`) and the scan-report card stamped
 * into every exported image (`render/exportAdapter.ts`). Only the report passed
 * `isNonTerrain`, so one scan produced two opposite answers at the same moment:
 * the panel read "Drone-mounted LiDAR (UAV ALS), medium confidence" while the
 * PDF exported from the same session read "Ground-based scan, capture method not
 * determined" with the shape-router signal that ruled airborne out.
 *
 * The shape verdict also lands AFTER the panel refreshes. `openScan.ts` calls
 * `refreshProvenance` (line 338) then `revealAnalysePanel` (line 515);
 * `openStreaming.ts` calls `refreshProvenanceFromStreaming` (line 189) then
 * `revealAnalysePanel` (line 509 for COPC, line 806 for EPT).
 * `revealAnalysePanel` is what runs `applyScanRoute`, which produces the
 * verdict. A surface that classifies once at open time therefore cannot see the
 * verdict at all, and a streaming re-route or a manual "Treat as" pick moves it
 * again later in the session.
 *
 * This store holds the inputs and derives the verdict on read, so the three
 * surfaces state one answer:
 *
 *   - `setScan` records the scan's signals AND the layer they were read from,
 *     and drops the previous scan's verdict and override so neither leaks
 *     across a load;
 *   - a stream opened beside a loaded scan takes the panel, and the loaded
 *     scan's entry is kept beside it for the report of that scan;
 *   - `ownedBy` answers whether an entry is held for a given layer, and `clearIf`
 *     drops the entry when that layer goes. Static layers are additive
 *     (`app/openScan.ts`) and the newest open becomes the active scan, so the
 *     store can describe a layer that is hidden or no longer in the scene. A
 *     scene-scoped surface asks `ownedBy` before it states the verdict;
 *   - `setVerdict` records the shape router's decision whenever it changes;
 *   - `setOverride` records the user's capture-type pick, which is part of the
 *     shared verdict and therefore reaches the PDF and the exported images
 *     rather than only the panel;
 *   - `fingerprint` composes all three through `classify`;
 *   - `onChange` pushes each new verdict into the Inspector, so the panel
 *     follows a verdict that lands after it first rendered.
 *
 * One instance per document, exported as {@link captureProvenance}. The three
 * surfaces sit in `src/app`, `src/render` and the `src/main.ts` wiring with no
 * shared construction seam between them, and a per-surface instance is the
 * defect this module closes. `createCaptureProvenance` is exported so tests get
 * an isolated store.
 */

import {
  classify,
  fingerprintFor,
  type CaptureType,
  type ProvenanceFingerprint,
  type ScanSignals,
} from './provenance';
import type { SpaceKind } from '../terrain/scanShape';

/**
 * True for a compact object / interior scan. This is the capture-lens verdict
 * that rules out an aerial density guess in the provenance fingerprint (v0.5.7):
 * a temple is not drone LiDAR just because its density resembles a UAV survey.
 */
export function isNonTerrainVerdict(verdict: SpaceKind | null): boolean {
  return verdict === 'object' || verdict === 'interior';
}

/**
 * The scan the store describes: its classifier signals plus the identity of the
 * source they were read from. `layerId` is the static layer's id, or `null` for
 * a streaming source, which has no static layer id and is the whole scene while
 * it is open.
 */
export interface CaptureProvenanceScan {
  readonly layerId: string | null;
  readonly signals: ScanSignals;
}

/**
 * The shared capture-type verdict for the active scan. A method called without
 * a `layerId` answers for the scan shown. Called with one, it answers for that
 * scan (`null`: the stream). While a stream is shown, it answers nothing for a
 * loaded scan that has no entry.
 */
export interface CaptureProvenanceStore {
  /**
   * Record the scan shown, or `null` for none. Resets the shape verdict
   * and any user override, which describe the scan being replaced. A stream
   * (`layerId: null`) leaves the entry of the loaded scan in place.
   */
  setScan(scan: CaptureProvenanceScan | null): void;
  /**
   * Replace the scan's signals, read again under a new frame. The shape
   * verdict and the user's pick stay. Does nothing when no scan is stored.
   */
  setSignals(signals: ScanSignals, layerId?: string | null): void;
  /**
   * Whether an entry is held for `layerId` (`null` for the streaming source).
   * False whenever no scan is stored, so an empty store owns nothing.
   */
  ownedBy(layerId: string | null): boolean;
  /** Drop the scan, the verdict and the override of `layerId`. */
  clearIf(layerId: string): void;
  /** The stream has closed: the entry held beside it is shown again when it is that of `layerId`, the active loaded scan. */
  streamClosed(layerId: string | null): void;
  /** Record the shape router's latest verdict for the active scan. */
  setVerdict(verdict: SpaceKind | null, layerId?: string | null): void;
  /** The shape router's latest verdict for the active scan. */
  verdict(layerId?: string | null): SpaceKind | null;
  /** Record the user's capture-type pick for the scan shown, or `null` to return to the classifier. */
  setOverride(type: CaptureType | null): void;
  /** The user's capture-type pick, or `null` when the classifier decides. */
  override(): CaptureType | null;
  /** The verdict every surface states, or `null` when no scan is loaded. */
  fingerprint(layerId?: string | null): ProvenanceFingerprint | null;
  /**
   * Run `fn` with each new verdict, replacing any previous listener. One slot:
   * the Inspector is the only surface that has to be pushed to, because the
   * report and the image exports read `fingerprint()` when they build.
   */
  onChange(fn: ((f: ProvenanceFingerprint | null) => void) | null): void;
  /** Drop the scan, the verdict and the override. A closed scan states nothing. */
  clear(): void;
}

/** A cheap equality key, so an unchanged verdict does not re-render the panel. */
function key(f: ProvenanceFingerprint | null): string {
  if (!f) return '';
  return `${f.captureType}|${f.confidence}|${f.label}|${f.signals.join(' ')}`;
}

/** What the store holds for one scan. */
interface Entry {
  scan: CaptureProvenanceScan | null;
  verdict: SpaceKind | null;
  override: CaptureType | null;
}

const entryOf = (scan: CaptureProvenanceScan | null): Entry => ({ scan, verdict: null, override: null });

/** An isolated store. The application uses the shared {@link captureProvenance}. */
export function createCaptureProvenance(): CaptureProvenanceStore {
  let shown = entryOf(null);
  // The loaded scan's entry while a stream opened beside it is shown.
  let kept: Entry | null = null;
  let listener: ((f: ProvenanceFingerprint | null) => void) | null = null;
  let lastKey = '';

  /** The entry that answers for `layerId`; the one shown when none is named. */
  function entry(layerId?: string | null): Entry | null {
    if (layerId == null) return shown;
    if (kept?.scan?.layerId === layerId) return kept;
    return shown.scan?.layerId === null ? null : shown;
  }

  function fingerprint(layerId?: string | null): ProvenanceFingerprint | null {
    const e = entry(layerId);
    if (e?.override) return fingerprintFor(e.override);
    if (!e?.scan) return null;
    return classify({ ...e.scan.signals, isNonTerrain: isNonTerrainVerdict(e.verdict) });
  }

  function clearAll(): void {
    shown = entryOf(null);
    kept = null;
    // Unconditional, unlike the mutators: closing a scan restores the panel's
    // placeholder even when the store was already empty, and resetting
    // `lastKey` lets the next scan notify from a clean slate.
    lastKey = '';
    listener?.(null);
  }

  function notify(): void {
    const f = fingerprint();
    const k = key(f);
    if (k === lastKey) return;
    lastKey = k;
    listener?.(f);
  }

  return {
    setScan(next) {
      if (next?.layerId !== null) kept = null;
      else if (shown.scan && shown.scan.layerId !== null) kept = shown;
      shown = entryOf(next);
      notify();
    },
    setSignals(signals, layerId) {
      const e = entry(layerId);
      if (!e?.scan) return;
      e.scan = { layerId: e.scan.layerId, signals };
      notify();
    },
    ownedBy: (layerId) => [shown, kept].some((e) => !!e?.scan && e.scan.layerId === layerId),
    clearIf(layerId) {
      if (kept?.scan?.layerId === layerId) kept = null;
      else if (shown.scan?.layerId === layerId) clearAll();
    },
    streamClosed(layerId) {
      const beside = kept;
      kept = null;
      if (!beside || beside.scan?.layerId !== layerId) return;
      shown = beside;
      notify();
    },
    setVerdict(next, layerId) {
      const e = entry(layerId);
      if (e) e.verdict = next;
      notify();
    },
    verdict: (layerId) => entry(layerId)?.verdict ?? null,
    setOverride(type) {
      shown.override = type;
      notify();
    },
    override: () => shown.override,
    fingerprint,
    onChange(fn) {
      listener = fn;
    },
    clear: clearAll,
  };
}

/**
 * The shared store the Inspector, the report PDF and the image exports all read.
 * Module-scoped so the three of them cannot hold separate copies.
 */
export const captureProvenance: CaptureProvenanceStore = createCaptureProvenance();
