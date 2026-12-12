/**
 * exportScanIdentity.ts
 *
 * The identity check every export owes the user: the file that lands in
 * Downloads has to describe the scan the export was asked for.
 *
 * An export is not instantaneous. A full-resolution re-decode runs off-thread
 * for seconds, a contour regeneration rebuilds geometry, and even a "warm" lazy
 * `import()` yields the event loop. Nothing is disabled while that happens, so
 * the user can open another scan — or reclassify points — in the gap between
 * "what am I exporting" and "write the bytes". Every input read AFTER that gap
 * belongs to whatever is active now: the world origin, the CRS, the filename
 * stem. Pair those with geometry captured before it and the file is internally
 * inconsistent while reporting success.
 *
 * The codebase already answers this for async analysis: openScan.ts captures a
 * target id before its first await and drops the result when `activeId` moved
 * (openScan.ts:361), and terrainAnalysisRunner.ts re-checks the same id after
 * every await (terrainAnalysisRunner.ts:333-335). This is that rule carried to
 * the export boundary — capture the target before the first await, compare
 * before writing, and refuse rather than ship a file whose provenance is a
 * guess.
 *
 * KNOWN REACH: a streaming scan reports a null id, so swapping one streaming
 * scan for another is invisible to this comparison. That is the same blind spot
 * the runner's stale guard has, because both read the same shell identity;
 * closing it means giving streaming scans a stable id in the shell, which is a
 * change to the shell rather than to this rule.
 *
 * Effect-free: the comparison, the refusal wording, and the shared
 * load-snapshot-verify-write flow every scan-scoped export follows. Every side
 * effect is injected by the caller, so this module itself does no DOM, no I/O.
 */

/**
 * Whether two readings of "which scan is this" name the same target.
 *
 * A null id is a value, not "unknown" — the shell reports null for a streaming
 * scan, and that is the identity the terrain runner's own guard compares. If
 * null were treated as a wildcard the check would fail OPEN on exactly the path
 * where a mismatch is hardest to see, so null matches only null.
 */
export function sameExportTarget(a: string | null, b: string | null): boolean {
  return a === b;
}

/**
 * Refusal for a point-cloud export whose scan was swapped mid-flight. Names the
 * consequence (a file stamped with the wrong scan's frame) and the way forward,
 * in the voice of the full-res classification refusal it sits next to.
 */
export const EXPORT_SCAN_CHANGED_REFUSAL =
  'The active scan changed while this export was being prepared, so nothing was '
  + 'written: the file would have carried one scan\'s points under another scan\'s '
  + 'coordinate system and name. Select the scan you want and export again.';

/**
 * Refusal for a terrain deliverable built from an analysis that belongs to a
 * scan which is no longer active. Distinct wording from the mid-export race
 * above because this one is not a race at all: the result simply outlived its
 * scan (an additive open never clears it), so the user needs to re-run rather
 * than retry.
 */
export const TERRAIN_RESULT_FOREIGN_SCAN_REFUSAL =
  'This terrain analysis was computed on a different scan than the one now '
  + 'active, so nothing was written: the contours, rasters and report would have '
  + 'been stamped with the active scan\'s origin, coordinate system and name. '
  + 'Re-run the analysis on this scan to export it.';

/**
 * Said after a session save that did not collect class changes while a loaded
 * scan carries some (the save's own sentence, from
 * `app/session/classChanges.ts`, replaces it when the save did collect them).
 */
export const SESSION_CLASS_EDITS_NOT_STORED =
  'Class edits are not stored in the session file. To keep them, export the scan as LAS at display resolution.';

/** The counts a session file holds, as the save toast states them. */
export interface SessionSavedWork {
  readonly measurements: number;
  readonly annotations: number;
  readonly views: number;
  /**
   * What the save did with class changes, as a sentence, or null when there
   * were none. Absent when the save did not collect them.
   */
  readonly classNote?: string | null;
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/**
 * The toast after every session save: what the file holds, that it holds no
 * points, and what became of class changes: the save's own sentence when it
 * collected them, else, when the scan carries class edits, that those are not
 * in it.
 */
export function sessionSavedNotice(work: SessionSavedWork, hasClassEdits: boolean, withheld?: string | null): string {
  const saved =
    `Session saved: ${count(work.measurements, 'measurement')}, ${count(work.annotations, 'annotation')}, `
    + `${count(work.views, 'saved view')}. It holds no points; open it with the same scan file.`;
  // Work left out of the file is said on the same toast: a second toast would replace this one.
  const classes = work.classNote !== undefined ? work.classNote : hasClassEdits ? SESSION_CLASS_EDITS_NOT_STORED : null;
  return [saved, classes, withheld || null].filter(Boolean).join(' ');
}

/** What a serialised session holds, counted from the text that is written. */
export function sessionSavedWorkFromText(text: string): SessionSavedWork {
  try {
    const o = JSON.parse(text) as Record<string, unknown> | null;
    const n = (key: string): number => (o && Array.isArray(o[key]) ? (o[key] as unknown[]).length : 0);
    return { measurements: n('measurements'), annotations: n('annotations'), views: n('views') };
  } catch {
    return { measurements: 0, annotations: 0, views: 0 };
  }
}

/**
 * Refusal for a `.olvsession` export whose active scan was swapped while the
 * session writer was loading. A session file embeds the scan's summary, origin,
 * CRS and unit alongside the measurements, annotations and saved views, so a
 * mid-load swap would pair one scan's coordinate frame with another scan's
 * contents. Non-alarming: nothing is lost, the user re-exports on the scan they
 * meant. Kept free of an em dash so it reads plainly at any width.
 */
export const SESSION_EXPORT_SCAN_CHANGED_REFUSAL =
  'The active scan changed while the session was being prepared, so it was not '
  + 'saved. The file would have paired one scan\'s coordinate frame with another '
  + 'scan\'s measurements and views. Select the scan you want and export the '
  + 'session again.';

/**
 * The moving parts of a scan-scoped export, injected so the load-then-snapshot
 * ordering and the identity backstop can be exercised in a Node test without the
 * shell. `D` is whatever {@link ScanScopedExportIo.load} resolves to (a bundle
 * of lazily imported writers), handed straight to {@link ScanScopedExportIo.serialize}.
 */
export interface ScanScopedExportIo<D> {
  /** The active scan id sampled when the export was requested (null = streaming). */
  readonly requestedScanId: string | null;
  /** Load the lazy writer(s). Runs to completion BEFORE the snapshot is taken. */
  load(): Promise<D>;
  /** Read ONE coherent snapshot of scan/viewer state and serialise it. No await inside. */
  serialize(deps: D): string;
  /** The active scan id now, re-read after serialising and before the write. */
  activeScanId(): string | null;
  /** Commit the serialised text (e.g. trigger the download). */
  write(text: string): void;
  /** Tell the user the export was refused. Called instead of {@link write} on a swap. */
  refuse(): void;
}

/**
 * Load the lazy dependencies first, let the caller take one coherent snapshot and
 * serialise it with no await in between, then write only when the scan the export
 * was requested for is still active. A scan opened while the writer loaded is
 * refused rather than written, so the file can never splice two scans. Returns
 * after the write OR the refusal, never both. Resolves true only when the
 * text was written.
 */
export async function writeScanScopedExport<D>(io: ScanScopedExportIo<D>): Promise<boolean> {
  const deps = await io.load();
  const text = io.serialize(deps);
  if (!sameExportTarget(io.activeScanId(), io.requestedScanId)) {
    io.refuse();
    return false;
  }
  io.write(text);
  return true;
}

/**
 * ── Space / Object exports ───────────────────────────────────────────────────
 *
 * The same rule, for the space side. Both space exports capture the routing
 * context, await a lazy chunk (the report path pulls pdf-lib), and only THEN
 * gather positions — and the gather prefers a fresh dense read whenever it is
 * larger than the captured snapshot, which for a 60k capture and a 300k
 * re-gather is the ordinary case rather than the edge. Scan opens are additive,
 * so that read can return the newly opened scan or both fused, while the name,
 * metrics, unit factor and up-axis still come from the captured one.
 *
 * The frame counts for the same reason: every dimension in the captured metrics
 * was scaled by the unit factor resolved when they ran. So does the clip box:
 * the metrics were measured on the points it kept, and the floor-plan gather
 * reads the clip in force when it runs.
 */

/** The identity a captured space/object context carries. */
export interface SpaceContextStamp {
  readonly targetId: string | null;
  readonly crsRevision: number;
  /** The clip box as a key (empty with none); absent reads as no clip. */
  readonly clipKey?: string;
}

/** Refusal when the scan, the frame or the clip box moved while the export was preparing. */
export const SPACE_CONTEXT_MOVED =
  'The scan, its coordinate system or the clip box changed while this export was preparing, so the '
  + 'measurements and the geometry would come from different states. Export again.';

/**
 * True when the capture still matches live state: the same scan and CRS
 * revision every other export boundary compares, and the same clip box.
 */
export function spaceContextStillCurrent(
  stamp: SpaceContextStamp,
  now: SpaceContextStamp,
): boolean {
  return sameExportTarget(stamp.targetId, now.targetId)
    && stamp.crsRevision === now.crsRevision
    && (stamp.clipKey ?? '') === (now.clipKey ?? '');
}

/**
 * ── Findings report export ───────────────────────────────────────────────────
 *
 * The export chunk loads lazily, and the report reads the dataset name, CRS,
 * source digest and classification epoch. Read after that load, they describe
 * whatever scan is active by then. So the scan context is read before the first
 * await, and the export is refused if the active scan changed in between.
 */

/** The scan-dependent reads a findings report export makes. */
export interface PinnableExportDeps {
  readonly geo: () => unknown;
  readonly activeClassificationEpoch: () => number;
  readonly measure: { readonly crsKnown: boolean; readonly geographicCrs: boolean; readonly verticalRefused?: boolean };
}

/** Freeze the scan-dependent reads of `deps` at this moment. */
export function pinFindingsExportDeps<D extends PinnableExportDeps>(deps: D): D {
  const geo = deps.geo();
  const epoch = deps.activeClassificationEpoch();
  const measure = Object.create(deps.measure, {
    crsKnown: { value: deps.measure.crsKnown },
    geographicCrs: { value: deps.measure.geographicCrs },
    verticalRefused: { value: deps.measure.verticalRefused === true },
  }) as D['measure'];
  return { ...deps, measure, geo: () => geo, activeClassificationEpoch: () => epoch };
}

/**
 * Export `findings` as the report. `isCurrent` says whether the scan the
 * findings belong to is still active; it is checked after the chunk loads.
 */
export async function runFindingsExport<D extends PinnableExportDeps, F>(
  load: () => Promise<{ exportFindingsReport(deps: D, findings: readonly F[]): Promise<void> }>,
  deps: D,
  findings: readonly F[],
  isCurrent: () => boolean,
): Promise<'done' | 'stale'> {
  const pinned = pinFindingsExportDeps(deps);
  const copy = [...findings];
  const actions = await load();
  if (!isCurrent()) return 'stale';
  await actions.exportFindingsReport(pinned, copy);
  return 'done';
}

/**
 * The Measurements GeoJSON button's ready state, read synchronously while the
 * Export panel draws. The check lives in the lazy measurement-export chunk, so
 * the first read starts that chunk loading and counts as ready (the click then
 * runs the export, which says why if it refuses); `onLoaded` redraws the panel.
 * From then on the button runs the steps the export runs at click time.
 */
export function measurementGeoJsonButton<D>(
  load: () => Promise<{ measurementGeoJsonStatus(deps: D): { ready: boolean; reason: string } }>,
  onLoaded: () => void = () => undefined,
): (deps: D | null) => { ready: boolean; reason: string } {
  const ready = { ready: true, reason: '' };
  let actions: { measurementGeoJsonStatus(deps: D): { ready: boolean; reason: string } } | null = null;
  let loading = false;
  return (deps) => {
    if (deps === null) return ready;
    if (!actions) {
      if (!loading) {
        loading = true;
        load().then(
          (m) => {
            actions = m;
            onLoaded();
          },
          () => {
            loading = false;
          },
        );
      }
      return ready;
    }
    try {
      return actions.measurementGeoJsonStatus(deps);
    } catch {
      return ready;
    }
  };
}

/**
 * True while the scan that owns the findings is open and still the active one.
 * Findings with no owning scan never reach a report.
 */
export function findingsScanOpen(owner: string | null, activeId: () => string | null): boolean {
  return owner !== null && activeId() === owner;
}

/**
 * Collect measurement findings for `owner`, dropping the result when that scan
 * closed or stopped being active while the converter chunk loaded.
 */
export async function collectForOpenScan<F>(
  owner: string | null,
  activeId: () => string | null,
  collect: () => Promise<readonly F[]>,
): Promise<readonly F[]> {
  if (!findingsScanOpen(owner, activeId)) return [];
  const found = await collect();
  return findingsScanOpen(owner, activeId) ? found : [];
}
