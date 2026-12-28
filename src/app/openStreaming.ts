/**
 * openStreaming.ts — the remote / streaming open pipeline lifted out of main.ts.
 *
 * Two functions live here: {@link openStreamingCopc}, which opens a COPC scan
 * from any range-readable source (a local file or a remote HTTP URL) through the
 * streaming pipeline, and {@link handleRemoteEpt}, which opens a remote EPT
 * dataset by its `ept.json` URL. Both read the metadata / hierarchy, attach the
 * streaming cloud to the viewer, and reveal the streaming chrome; the format
 * difference stops at attach — the scheduler / renderer / picking path never
 * sees it.
 *
 * The genuinely pure decisions the pipeline makes are extracted as free
 * functions so they are Node-testable without a Viewer, the network or the DOM:
 * {@link isEptUrl} (the COPC-vs-EPT routing predicate the shell's URL router
 * dispatches on), {@link isAbortError} (the user-cancel classifier both remote
 * handlers surface through) and {@link linkAbortSignals} (composing an outer
 * Cancel with a load's own controller). Everything else is imperative view
 * orchestration, driven through a structural {@link OpenStreamingDeps} of
 * accessor functions closing over the shell's services and its mutable
 * streaming-session state rather than the Viewer class — the same seam
 * `openScan` and `sessionIo` use. The heavy runtime actions (the lazy COPC /
 * EPT / diagnostics chunks) are passed in so this module stays free of the boot
 * graph. `main.ts` keeps thin `openStreamingCopc` / `handleRemoteEpt` delegates
 * that bind its running state to these deps. Part of the v0.6 decomposition
 * (see `docs/architecture/architecture-map.md`).
 */

import { UrlFieldMessage } from '../ui/urlFieldMessage';
import { LoadCancelledError } from '../io/loadFile';
import { rememberCloudFile } from '../io/sourceFiles';
import { prefetchDigestWhenIdle } from './sourceDigestPrefetch';
import { coverSessionEdits, dropPendingSessionForStream, noteUncoveredSessionEdits, offerSessionAwaitingScan, pendingCopyOf, pendingSessionEdits, pendingSessionWaits, sessionWorkWaits } from './pendingSessionRestore';
import { applyImportedCredits } from '../io/sessionCredits';
import { rememberStrongEtag } from '../io/remoteSourceIdentity';
import type { ReplaceOutcome, ReplaceRequest } from './discardGuard';
import { clearedLasso, clearedShape } from './layerLeaves';
import { RETIRED_SCAN_OWNER, pickedScanIsOpen } from './measurementOwnership';
import { describeLoadError, graphicsReady, LoadError } from '../io/loadErrors';
import { activeEptBinaryDispatch } from '../io/ept/eptBinaryDispatch';
import { increment as recordUsage } from '../diagnostics/usageCounters';
import { remoteCopcName, remoteEptName } from './remoteSourceNaming';
import { whileSceneWhole } from './sceneWhole';
import { catalogueItemFor } from './pcCatalogueCrs';
import { bindRemoteSource } from '../io/catalog/curatedLocations';

import type { RangeSource } from '../io/range/RangeSource';
import { sanitizeUrlForDisplay } from '../io/range/RangeSource';
import { readAtMostBounded } from '../io/range/boundedRead';
import type { StreamingQuality } from '../render/streaming/streamingBudget';
import type { StreamingBenchmark } from '../render/streaming/streamingBenchmark';
import type { CopcWorkerClient } from '../io/copc/worker/copcWorkerClient';
import type { EptLaszipWorkerClient } from '../io/ept/worker/eptLaszipWorkerClient';
import type { CrsInfo } from '../io/crs';
import type { UnreadRecord } from '../io/sourceSpectral';
import type { AnalysisRow } from '../analysis/ModuleApi';
import type { Viewer } from '../render/Viewer';
import type { Inspector } from '../ui/Inspector';
import type { ExportPanel } from '../ui/ExportPanel';
import type { Stage } from '../ui/Stage';
import type { DropZone } from '../ui/DropZone';
import type { StreamingPanel } from '../ui/StreamingPanel';
import type { ClassLegendPanel } from '../ui/ClassLegendPanel';
import type { InspectorCardRefreshers } from './inspectorCardRefreshers';
import type { CrsCoordinator } from './crsCoordinator';
import type { ViewBookmarksService } from './viewBookmarks';
import type { StreamingSourceKind } from '../render/streaming/StreamingSource';
import type { DracoPositionStep, SourceFloat32Step } from '../model/PointCloud';
import type {
  loadStreamingPointCloud,
  loadCopcWorkerClient,
  loadStreamingColors,
  loadEptLaszipWorkerClient,
  loadEpt,
} from '../lazyChunks';

// ─────────────────────────────────────────────────────────────────────────────
// Pure decisions the extraction exposes — decidable without a Viewer, the
// network or the DOM, so `tests/openStreaming.test.ts` pins each one directly.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Ceiling for the EPT manifest body (`ept.json`). The manifest is a small JSON
 * document — schema, bounds, SRS, hierarchy type — while the hierarchy and tiles
 * are separate files, so even a continent-scale dataset's ept.json is kilobytes.
 * 8 MiB is ~1000× any realistic manifest yet far below a memory hazard, so it
 * refuses a hostile or misconfigured oversized body without ever rejecting a
 * legitimate one. Enforced while streaming (not via Content-Length alone).
 */
export const MAX_EPT_MANIFEST_BYTES = 8 * 1024 * 1024;

/**
 * True when `url` is an EPT entry point (an `ept.json`), so the shell's URL
 * router hands it to {@link handleRemoteEpt} instead of the COPC path. The check
 * is URL-pattern only — fast, no network, no schema fetch — mirroring
 * `detectEptUrl` in `eptDetect.ts` so the routing decision is synchronous and
 * does not depend on the EPT lazy chunk loading. A malformed URL that `new URL`
 * cannot parse still gets a raw-string test, so it routes deterministically
 * rather than throwing.
 */
export function isEptUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /(?:^|\/)ept\.json$/i.test(u.pathname);
  } catch {
    return /(?:^|\/)ept\.json(?:\?|#|$)/i.test(url);
  }
}

/**
 * True when `url` names a 3D Tiles entry point (a `tileset.json`), so the
 * shell's URL router hands it to the tileset open instead of the COPC path.
 *
 * Here rather than imported from `tilesetUrl.ts` for the reason {@link isEptUrl}
 * is here rather than imported from `eptDetect.ts`: routing runs in the eager
 * shell, and reaching into the format's own module for one predicate would pull
 * that module's graph into the startup bundle to answer a question about a
 * string. The rule is the one `is3dTilesName` states — the last path segment,
 * query and fragment ignored — and the tileset open re-validates the URL
 * properly before it fetches anything, so this deciding wrongly costs a clear
 * refusal rather than a bad fetch.
 */
export function isTilesetEntryUrl(url: string): boolean {
  try {
    return /(?:^|\/)tileset\.json$/i.test(new URL(url).pathname);
  } catch {
    return /(?:^|\/)tileset\.json(?:\?|#|$)/i.test(url);
  }
}

/**
 * True when `err` is a user-initiated abort, in any of the shapes a cancel can
 * surface as on the remote-open path:
 *
 *  - the platform's DOMException named `AbortError` (a fetch aborted directly by
 *    the linked signal), or
 *  - `RangeReadError` with code `'aborted'` — `HttpRangeSource` wraps the
 *    platform abort in its typed error before it reaches us.
 *
 * The Stage URL-field Cancel aborts the linked signal while a fetch or range
 * probe is in flight; neither rejection is our `LoadCancelledError`, so cancel
 * handling must recognise all three shapes.
 *
 * An internal request timeout is NOT one of them: the COPC transport surfaces it
 * as `RangeReadError` code `'timeout'` and the EPT transport as `EptTimeoutError`
 * (`code: 'timeout'`), and both stay VISIBLE failures rather than silent
 * cancellations. The explicit `'timeout'` guard below keeps that true even if a
 * timeout ever reached here carrying an abort-ish name.
 */
export function isAbortError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { name?: unknown; code?: unknown };
  if (e.code === 'timeout') return false;
  if (e.name === 'AbortError') return true;
  return e.name === 'RangeReadError' && e.code === 'aborted';
}

/**
 * Whether a FAILED streaming open should tidy up (call `closeStreaming`).
 *
 * The current valid scene must survive any failed replacement (release blocker
 * #4A). Close ONLY when the attempt left nothing valid behind:
 *  - `committed` true  → the candidate is now the sole valid scene; keep it.
 *  - `hadStreamingScene` true → a prior streaming scene is still intact, because
 *    `attachStreamingCloud` is transactional (it disposes the old session only
 *    after building the new one, and its pre-commit gate aborts before that); a
 *    candidate that failed before commit never touched it.
 * So the only case that tidies up is a first-open (or a static-replacing open)
 * that never committed — where a half-built candidate is the only streaming
 * residue and no prior streaming scene exists to protect.
 */
export function shouldTidyFailedStreamingOpen(
  committed: boolean,
  hadStreamingScene: boolean,
): boolean {
  return !committed && !hadStreamingScene;
}

/**
 * Whether a cancel observed in the tiny window AFTER the streaming commit should
 * drop the freshly-attached candidate.
 *
 * Drop it ONLY when static layers are still present to fall back to
 * (`replacingStatic`) — the static-layer clear has not run yet, so closing the
 * new stream returns the user to the scene they had. A streaming→streaming
 * replace has already disposed the old scene inside `attachStreamingCloud`, so
 * the committed candidate is now the only valid scene; dropping it would blank
 * the viewer, so a post-commit cancel keeps it (blocker #4).
 */
export function shouldDropCandidateOnPostCommitCancel(
  replacingStatic: boolean,
  aborted: boolean,
): boolean {
  return replacingStatic && aborted;
}

/**
 * The answer to the replace question, and the work it covered. `seen` lists
 * the measurement and annotation ids and the saved views present when the
 * question was asked, with the number of the note card that then held unsaved
 * text. It is null when the viewer could not be read (every item then counts
 * as seen).
 */
export interface ReplaceDecision {
  readonly outcome: ReplaceOutcome;
  readonly name: string;
  readonly seen: { readonly measurements: ReadonlySet<string>; readonly annotations: ReadonlySet<string>; readonly views?: ReadonlySet<unknown>; readonly card?: number | null } | null;
  /** A scan was open when the question was asked, so the commit replaces it. */
  readonly replacesScene?: boolean;
  /** Stable ids of the static layers open beside the stream when the question was asked. Absent when the stream was the whole scene. */
  readonly beside?: readonly string[];
}

type WorkStores = {
  measure: { getMeasurements?(): readonly { id: string }[]; removeMeasurement?(id: string): unknown; forgetShapes?(gone: () => boolean): boolean };
  annotate: { getAnnotations?(): readonly { id: string }[]; remove?(id: string): void; readonly unsavedCard?: number | null };
  clouds?(): readonly string[];
  readonly hasStreamingCloud?: boolean;
};

type ListedViews = Partial<Pick<ViewBookmarksService, 'count' | 'get'>> | undefined;

/** The saved views in the list. A rename changes a view in place, so the view itself is its key. */
function listedViews(b: ListedViews): Set<unknown> {
  return new Set(Array.from({ length: b?.count?.() ?? 0 }, (_, i) => b?.get?.(i)));
}

type Card = Pick<WorkStores['annotate'], 'unsavedCard'>;

/** The number of the note card that was filled in since a replace question, or null. */
export function cardSince(annotate: Card, seen: ReplaceDecision['seen']): number | null {
  const card = annotate.unsavedCard ?? null;
  return seen !== null && card !== seen.card ? card : null;
}

/** The sentence for the card `since` ({@link cardSince}) when it closed with its annotation, which the question named. */
export function clearedCard(annotate: Card, since: number | null): string[] {
  return since !== null && annotate.unsavedCard !== since ? ['The open annotation card was on the replaced scan, so it was not saved. Pin the note again.'] : [];
}

/** Whether the scene has a note placed since a replace question, or a note card filled in since. */
export function noteSince(annotate: WorkStores['annotate'], seen: ReplaceDecision['seen']): boolean {
  return seen !== null && ((annotate.getAnnotations?.() ?? []).some((a) => !seen.annotations.has(a.id)) || cardSince(annotate, seen) !== null);
}

/** The work in the scene as a replace question is asked: what its answer covers. */
export function workInScene(viewer: unknown, bookmarks: ListedViews): ReplaceDecision['seen'] {
  const v = viewer as WorkStores | undefined;
  const ms = v?.measure.getMeasurements?.();
  const as = v?.annotate.getAnnotations?.();
  return ms && as ? { measurements: new Set(ms.map((m) => m.id)), annotations: new Set(as.map((a) => a.id)), views: listedViews(bookmarks), card: v?.annotate.unsavedCard ?? null } : null;
}

/**
 * Before a streamed scan replaces the open scene: ask whether the work on it
 * may go. Cancel throws {@link LoadCancelledError} with nothing changed.
 */
export async function guardReplacedWork(
  deps: Pick<OpenStreamingDeps, 'replaceGuard'> & Partial<Pick<OpenStreamingDeps, 'getViewer' | 'bookmarks'>>,
  name: string,
  /** The content fingerprint of the scan that opens, when it is known by then. */
  fingerprint?: string | null,
): Promise<ReplaceDecision> {
  const v = deps.getViewer?.() as WorkStores | undefined;
  const seen = workInScene(v, deps.bookmarks);
  const replacesScene = (v?.clouds?.().length ?? 0) > 0 || v?.hasStreamingCloud === true;
  // The work of a session that waits for a copy of this scan is kept as its file has it, so only other work and edits are lost.
  const kept = pendingCopyOf(name, fingerprint) !== null;
  const cover = coverSessionEdits();
  const outcome = (await deps.replaceGuard?.({ kind: 'scan', name, ...(kept ? { scope: (w) => ({ ...w, ...pendingSessionEdits() }), editsOnly: true } : {}), ...(pendingSessionWaits() ? { noSave: true } : {}) })) ?? 'none';
  if (outcome === 'cancel') throw new LoadCancelledError();
  cover();
  return { outcome, name, seen, replacesScene };
}

/**
 * After the replacement committed.
 *
 * Work the question covered: a confirmed Replace clears it; otherwise (nothing
 * was asked) it is marked as belonging to the retired scan, so a saved session
 * never writes it under the new scan.
 *
 * Work placed while the new scan was preparing was never in the question, so
 * the answer does not discard it. It was placed on the scene being replaced, so
 * it is not given to the new scan either: it is kept, marked as taken on the
 * replaced scan (sessions and exports of the new scan leave it out and say
 * so), and the user is told how many items that is. The card of a new note
 * filled in since then stays open, and its Save says why the note is not saved.
 * The card of an annotation that the question named closes with it, and the same
 * notice says so when it was filled in since. A view saved on the replaced scan
 * cannot be used on the new one: it is removed, asked about or not, and that
 * notice counts the ones saved since the question.
 *
 * A shape being drawn and a lasso result that waits for Save have their points
 * on the replaced scene: they are cleared, and the same notice says so.
 *
 * A scan that replaced an open one also retires that scene's clip box and
 * point filters, so the new scan never draws through the old box.
 *
 * Returns whether a note placed since the question, or a note card filled in
 * since, stays.
 */
export function settleReplacedWork(
  deps: Pick<OpenStreamingDeps, 'getViewer' | 'bookmarks' | 'refreshViewsUI'> & Partial<Pick<OpenStreamingDeps, 'showToast' | 'retireSceneState' | 'dropLasso'>>,
  decision: ReplaceDecision,
): boolean {
  noteUncoveredSessionEdits();
  const lasso = decision.replacesScene === true && deps.dropLasso?.(true) === true;
  if (decision.replacesScene) deps.retireSceneState?.();
  const v = deps.getViewer();
  const stores = v as unknown as WorkStores;
  const seen = decision.seen;
  const laterM = seen ? (stores.measure.getMeasurements?.() ?? []).filter((m) => !seen.measurements.has(m.id)).length : 0;
  const laterA = seen ? (stores.annotate.getAnnotations?.() ?? []).filter((a) => !seen.annotations.has(a.id)).length : 0;
  const laterV = decision.replacesScene ? [...listedViews(deps.bookmarks)].filter((b) => seen?.views?.has(b) === false).length : 0;
  const noteStays = noteSince(stores.annotate, seen), card = cardSince(stores.annotate, seen);
  const later = laterM > 0 || noteStays;
  const shape = stores.measure.forgetShapes?.(() => true) === true;
  if (decision.outcome === 'replace' || laterV > 0) { deps.bookmarks.clear(); deps.refreshViewsUI(); }
  if (decision.outcome === 'replace') {
    if (!later) {
      v.measure.reset(); v.annotate.reset();
    } else {
      for (const id of seen!.measurements) stores.measure.removeMeasurement?.(id);
      for (const id of seen!.annotations) stores.annotate.remove?.(id);
      // The removed annotations belonged to the replaced scan: no undo brings them back.
      v.annotate.resetHistory();
    }
  }
  v.measure.claimUnowned(RETIRED_SCAN_OWNER);
  v.annotate.claimUnowned(RETIRED_SCAN_OWNER);
  const said = [...(laterM + laterA + laterV > 0 ? [preparedWorkMessage(laterM, laterA, decision.name, laterV)] : []), ...(shape ? [clearedShape()] : []), ...(lasso ? [clearedLasso()] : []), ...clearedCard(stores.annotate, card)];
  if (said.length > 0) deps.showToast?.(said.join(' '));
  return noteStays;
}

/** The notice for work placed on the replaced scene while the new scan was preparing, and for the views saved there. */
export function preparedWorkMessage(measurements: number, annotations: number, name: string, views = 0): string {
  const parts: string[] = [];
  if (measurements) parts.push(`${measurements} measurement${measurements === 1 ? '' : 's'}`);
  if (annotations) parts.push(`${annotations} annotation${annotations === 1 ? '' : 's'}`);
  const n = measurements + annotations;
  const kept = `${parts.join(' and ')} placed while ${name} was opening ${n === 1 ? 'was' : 'were'} taken on the replaced scan. ${n === 1 ? 'It is' : 'They are'} kept, but left out of sessions and exports of ${name}. Delete ${n === 1 ? 'it' : 'them'} if not needed.`;
  const gone = `${views} view${views === 1 ? '' : 's'} saved ${n > 0 ? 'in that time' : `while ${name} was opening`} ${views === 1 ? 'belongs' : 'belong'} to the replaced scan and ${views === 1 ? 'is' : 'are'} removed.`;
  return [...(n > 0 ? [kept] : []), ...(views > 0 ? [gone] : [])].join(' ');
}

/** Publish a stream's CRS to the app. The preview of a large LAS or LAZ calls it before its index is built. */
export function publishStreamingCrs(
  cloud: { readonly name: string; readonly kind: StreamingSourceKind; crs(): CrsInfo | null | undefined },
  deps: Pick<OpenStreamingDeps, 'crsCoordinator' | 'debug'>,
): void {
  // CRS for streaming clouds, by the same merge rule as the static path. The
  // coordinator types crs() as `CrsInfo | undefined`; the streaming sources
  // return `CrsInfo | null`, so the cast bridges that one nullish difference.
  try {
    deps.crsCoordinator.refreshCrsForStreamingCloud(cloud as unknown as {
      readonly name: string;
      readonly kind: StreamingSourceKind;
      crs(): CrsInfo | undefined;
      // Named here so the cast shows, at the call site, the identity fields the
      // resolver reads.
      readonly sourcePointCount?: number | null;
      dataBounds?(): readonly number[] | null | undefined;
      localBounds?(): readonly number[] | null | undefined;
      readonly sourceDigest?: string | null;
      readonly catalogItem?: { readonly id: string; readonly bbox: readonly [number, number, number, number] } | null;
      readonly recordsNotRead?: readonly UnreadRecord[];
    });
  } catch (err) {
    if (deps.debug) console.warn('[crs] refreshCrsForStreamingCloud threw', err);
  }
}

/**
 * Publish a COMMITTED streaming cloud to global application state.
 *
 * Runs ONLY after `attachStreamingCloud` has committed the new scene, so a
 * failed or cancelled candidate never makes its CRS, provenance, usage counter
 * or empty-state authoritative over the scene the user still has (blocker #3:
 * before this, COPC refreshed CrsService and the Inspector provenance BEFORE the
 * attach, so a build failure left visible-scene-A beside resolved-CRS-B). COPC
 * and EPT share this one seam so their post-commit behaviour cannot drift — and
 * it is how an EPT cloud reaches CrsService at all (blocker #2: the EPT path
 * previously never published its CRS, leaving the authority null or on the prior
 * dataset). It publishes only; scene construction stays in the attach path.
 */
export function activateCommittedStreamingCloud(
  cloud: {
    readonly kind: StreamingSourceKind;
    readonly name: string;
    // `null` where the format states no total. A tileset does not declare one,
    // and its per-node numbers are decode-admission estimates rather than
    // counts, so it reports null instead of a sum that would read as measured.
    readonly sourcePointCount?: number | null;
    crs(): CrsInfo | null | undefined;
  },
  deps: OpenStreamingDeps,
): void {
  deps.stage.hideEmptyState();
  // The camera and the clip box set from here on are on this scan.
  deps.followScene?.();
  // A note picked on the scan this one replaced is not saved on it.
  const viewer = deps.getViewer();
  viewer.annotate?.setLayerPresence?.((scan) => pickedScanIsOpen(viewer, scan));
  // A stream that replaced a stream never passed through the panel's hide(),
  // so the old scan's details, pause state and full-cloud grade would stand on
  // the new one. The open sets its own credit and summary after this.
  deps.resetStreamingUiForScan?.();
  // A project imported before this scan opened may hold its credit.
  applyImportedCredits([cloud as { readonly name: string; readonly sourceDigest?: string | null }]);
  dropPendingSessionForStream(deps.showToast, () => {
    const v = deps.getViewer();
    v.measure.reset(); v.annotate.reset(); deps.bookmarks.clear(); deps.refreshViewsUI();
    // A clip box, filter or drawing set on the empty scene goes with that work. A clip box set on this scan stays.
    const putClipBack = deps.keepClip?.();
    deps.retireSceneState?.();
    putClipBack?.();
  }, cloud.name, (cloud as { readonly sourceDigest?: string | null }).sourceDigest);
  // A session refused on another scan is offered to this one through the same
  // match a session dropped on a stream meets, and applies only if this is its
  // scan. The import yields before it reads the scene, so the rest of this
  // open (framing, the saved-views reset) runs first.
  const offered = offerSessionAwaitingScan();
  // Work an earlier import held because its scan was not open is checked
  // against this stream too. A waiting session is offered first, and the held
  // work only when that session did not apply.
  if (sessionWorkWaits()) {
    if (offered) void offered.then((applied) => { if (!applied && sessionWorkWaits()) void deps.restoreHeldWork?.(); });
    else void deps.restoreHeldWork?.();
  }
  // Local-first counter — the categorical source kind, never the URL. Only a
  // COMMITTED open is counted now, not an attempt that failed to build.
  recordUsage('scan-open', cloud.kind);
  // Provenance fingerprint. Wrapped: a malformed cloud shape must not break the
  // rest of the activation (CRS, panels).
  try {
    deps.inspectorCards.refreshProvenanceFromStreaming(cloud);
  } catch (err) {
    if (deps.debug) console.warn('[provenance] refreshProvenanceFromStreaming threw', err);
  }
  publishStreamingCrs(cloud, deps);
}

/**
 * Publish the Inspector's Detail readout for a streaming source.
 *
 * Every streaming open used to write this row itself as
 * `setDetail(sourcePointCount, sourcePointCount)` — the SOURCE total in both
 * the "shown" and the "total" position of a seam whose meaning is "part of a
 * cloud the viewer holds". An 89.6 M point COPC therefore read
 * "89.6M / 89.6M points" at 100 % from the first frame, over a scene holding a
 * few million points, and the 3D Tiles open had no honest way to fill it at all
 * so it wrote nothing and left the previous scan's figure standing.
 *
 * One helper, taking the counts the SOURCE states about itself, so the four
 * opens and the status tick cannot drift into four different readings. The
 * declaration flag is derived here, in the one place that knows the contract:
 * `StreamingSource.sourcePointCount` is `null` exactly when the source cannot
 * state a total, and null is never coerced to zero.
 *
 * Wrapped in try/catch like the other Inspector publishes on these paths: the
 * readout is one row, and a throw in it must not cost the scan report, the
 * Analyse rail or the status poll that follow.
 */
export function publishStreamingDetail(
  inspector: Pick<Inspector, 'setStreamingDetail'>,
  counts: { readonly residentPointCount: number; readonly sourcePointCount: number | null },
  debug = false,
): void {
  try {
    inspector.setStreamingDetail({
      residentPointCount: counts.residentPointCount,
      sourcePointCount: counts.sourcePointCount,
      sourcePointCountKnown: counts.sourcePointCount !== null,
    });
  } catch (err) {
    if (debug) console.warn('[inspector] setStreamingDetail threw', err);
  }
}

/**
 * Switch the Inspector and the Export panel into STREAMING layout and open the
 * image-export gate for the freshly attached cloud.
 *
 * The same four calls, in the same order, ran written out in the COPC path and
 * again in the EPT one, and were then not written at all in the tileset one —
 * which is the failure `streamingScanReveal.ts` already exists to stop, one
 * surface over. A streaming cloud never goes through `inspector.addCloud`, so
 * nothing else flips the image-export gate; without these calls the Inspector
 * keeps its static-cloud layout (Layers, Color by) over a scan that has no
 * resident layer to drive them, the Export panel keeps offering the file
 * formats a streaming cloud cannot write, and image export stays dark.
 *
 * `imageExportModes` is the map the caller reads off the LIVE viewer
 * (`availableImageExportModes()`), not a constant: it is what disables the
 * per-mode buttons a given scene cannot fill. A tileset carries no intensity or
 * classification, so those modes stay dark; it carries normals only when its
 * tiles state them, and the same live map reflects that per layer. Passing the
 * live map is what keeps a mode dark rather than offering an export that would
 * render nothing.
 */
export function enterStreamingInspectorMode(
  deps: Pick<OpenStreamingDeps, 'inspector' | 'exportPanel'>,
  imageExportModes: Parameters<OpenStreamingDeps['exportPanel']['setImageExportAvailability']>[0],
): void {
  deps.exportPanel.setImageExportEnabled(true);
  deps.exportPanel.setImageExportAvailability(imageExportModes);
  deps.inspector.setStreamingMode(true);
  deps.exportPanel.setStreamingMode(true);
}

/**
 * Return the classification surfaces to their fresh-scan state for a streaming
 * open: an empty legend, hidden, no reclassify panel, and no class-scope stamp.
 *
 * The reset matters for two different reasons depending on the format. A COPC
 * stream refills the legend lazily as nodes carrying classification become
 * resident, so this is the empty starting point that refinement builds on. A
 * 3D Tiles stream never refills it — a point tile carries no LAS
 * classification — so for a tileset this is not an empty legend waiting to
 * fill but a control the format cannot support, hidden rather than offered.
 *
 * Either way it must run BEFORE the Scan Report is built: the report is scoped
 * with `classLegendPanel.getVisibility().isFiltered()`, so a previously
 * filtered scan would otherwise stamp the new one as class-scoped.
 */
export function resetClassificationUi(
  deps: Pick<
    OpenStreamingDeps,
    'classLegendPanel' | 'hideReclassifyUi' | 'syncInspectClassScope'
  >,
): void {
  deps.classLegendPanel.setClasses(new Map());
  deps.classLegendPanel.hide();
  deps.hideReclassifyUi();
  deps.syncInspectClassScope();
}

/**
 * Wire an optional outer abort signal (the Stage URL field's Cancel button) into
 * a load's own AbortController (the progress toast's Cancel) so EITHER cancel
 * aborts the in-flight fetches. Returns a cleanup that detaches the listener —
 * call it on every exit path so a long-lived outer signal can't accumulate
 * listeners across loads. (Mirrors the private `composeSignals` discipline
 * inside `HttpRangeSource`.)
 */
export function linkAbortSignals(
  outer: AbortSignal | undefined,
  controller: AbortController,
): () => void {
  if (!outer) return () => {};
  if (outer.aborted) {
    controller.abort();
    return () => {};
  }
  const onAbort = (): void => controller.abort();
  outer.addEventListener('abort', onAbort, { once: true });
  return () => outer.removeEventListener('abort', onAbort);
}

/**
 * Run one step of an open whose cloud is not on screen yet. When the step
 * throws, the cloud is closed, unless `closedAlready` says the step did it.
 */
async function closingOnFailure<T>(
  cloud: { close?(): Promise<void> },
  step: () => Promise<T>,
  closedAlready: (err: unknown) => boolean = () => false,
): Promise<T> {
  try {
    return await step();
  } catch (err) {
    if (!closedAlready(err)) await cloud.close?.().catch(() => {});
    throw err;
  }
}

/**
 * The streaming Scan Report's input — the structural cloud shape
 * `runStreamingModules` reads. Kept identical to the shell's own parameter type
 * so the COPC source (a `StreamingPointCloud`) and the EPT path's hand-built
 * report cloud both satisfy it, and `lastStreamingReportCloud` round-trips.
 */
export type StreamingReportInput = {
  readonly kind: StreamingSourceKind;
  readonly name: string;
  /** The total the source states, or null where the format states none: COPC and
   *  EPT both declare one, a 3D Tiles tileset declares none. The report renders
   *  the absence as an absence rather than as a figure. */
  readonly sourcePointCount: number | null;
  readonly localBounds?: () => readonly [number, number, number, number, number, number];
  readonly metadata?: {
    readonly header?: {
      min: readonly [number, number, number];
      max: readonly [number, number, number];
      pointDataRecordFormat?: number;
    };
    readonly info?: { spacing?: number };
    readonly captureSensor?: string;
    readonly sourceSoftware?: string;
  };
  readonly crs?: () => CrsInfo | null;
  readonly maxDepth?: () => number;
  readonly octree?: { nodes: () => readonly unknown[] };
  /** The largest Draco position step of the tiles decoded so far, on a Draco tileset. */
  readonly dracoPositionStep?: () => DracoPositionStep | undefined;
  /** The step of the source's own 32-bit float coordinates, when it stores them so. */
  readonly sourceFloat32?: SourceFloat32Step;
  readonly loadWarnings?: readonly string[];
};

/**
 * The running-app seam the streaming opens write through. Accessors are
 * functions, not snapshots, so the lazily-bound Viewer, the mutable load flag
 * and the streaming-session state (`streamingBenchmark`, the decode workers, the
 * quality preset) are read at call time — exactly as the inline versions read
 * the shell's module-level `let`s. That session state is shared with code that
 * stays in the shell (`closeStreaming`, the status poll, the render-loop
 * sample), so it moves behind get/set accessors rather than into this module.
 * The heavy runtime actions (the lazy COPC / EPT / diagnostics chunks) are
 * passed in so this module stays free of the loader / boot graph.
 */
export interface OpenStreamingDeps {
  /**
   * Check session work an earlier import held for a scan that was not open
   * against the stream that has just opened (`heldWorkRestore.ts`).
   */
  restoreHeldWork?: () => Promise<unknown>;
  // ── Lazy runtime chunks (each an `import()` split point in lazyChunks.ts) ──
  loadStreamingPointCloud: typeof loadStreamingPointCloud;
  loadCopcWorkerClient: typeof loadCopcWorkerClient;
  loadStreamingColors: typeof loadStreamingColors;
  loadEptLaszipWorkerClient: typeof loadEptLaszipWorkerClient;
  loadEpt: typeof loadEpt;
  /** The `?benchmark=1` / `?debug=1` diagnostics runtime — only the two members these opens construct. */
  loadDiagnostics: () => Promise<{
    StreamingBenchmark: new () => StreamingBenchmark;
    InstrumentedRangeSource: new (inner: RangeSource, onBytes: (bytes: number) => void) => RangeSource;
  }>;

  /** Resolves once the lazily-loaded Viewer chunk is in place — awaited before any `getViewer()`. */
  readonly viewerReady: Promise<unknown>;
  /** The live Viewer (a late-bound `let` in the shell). */
  getViewer: () => Viewer;

  // ── One-load-at-a-time guard (the shell's `loading` flag) ──
  isLoading: () => boolean;
  setLoading: (loading: boolean) => void;

  // ── Streaming-session state shared with the shell — read/written at call
  //    time through accessors so both sides see one value ──
  getStreamingBenchmark: () => StreamingBenchmark | null;
  setStreamingBenchmark: (benchmark: StreamingBenchmark | null) => void;
  setCoarseStableFired: (fired: boolean) => void;
  getCopcDecoder: () => CopcWorkerClient | null;
  setCopcDecoder: (decoder: CopcWorkerClient) => void;
  getEptLaszipDecoder: () => EptLaszipWorkerClient | null;
  setEptLaszipDecoder: (decoder: EptLaszipWorkerClient) => void;
  /** Close a page-session resource with the page. */
  ownForPage?: (label: string, dispose: () => void) => void;
  getStreamingQuality: () => StreamingQuality;
  setLastStreamingReportCloud: (cloud: StreamingReportInput) => void;

  // ── URL flags ──
  readonly debug: boolean;
  readonly benchmark: boolean;

  // ── Toast + drop-zone status surface ──
  showToast: (message: string) => void;
  dropZone: Pick<DropZone, 'setError' | 'setOpening' | 'setCancelHandler' | 'setProgress'>;

  // ── View collaborators ──
  stage: Pick<Stage, 'hideEmptyState'>;
  inspector: Inspector;
  exportPanel: Pick<ExportPanel, 'setImageExportEnabled' | 'setImageExportAvailability' | 'setStreamingMode'>;
  streamingPanel: Pick<
    StreamingPanel,
    'setPhase' | 'show' | 'setColorModes' | 'setQuality' | 'setSummary' | 'setSourceUrl'
  >;
  classLegendPanel: Pick<ClassLegendPanel, 'setClasses' | 'hide' | 'getVisibility' | 'applyFilter'>;
  inspectorCards: Pick<
    InspectorCardRefreshers,
    'refreshProvenanceFromStreaming' | 'refreshDatasetIntelligenceFromStreamingCloud'
  >;
  crsCoordinator: Pick<CrsCoordinator, 'refreshCrsForStreamingCloud'>;
  bookmarks: Pick<ViewBookmarksService, 'clear'> & Partial<Pick<ViewBookmarksService, 'count' | 'get' | 'remove'>>;

  /** Phone-class device — tighter streaming budget + touch hints. */
  isPhone: () => boolean;

  // ── Session lifecycle helpers that stay in the shell ──
  /** Tear down any open streaming scan (a failed open tidies up; a replacement supersedes). */
  closeStreaming: () => void;
  /** A streaming open ended before anything attached: hide and reset its panel, leaving the open scene's cards alone. */
  abandonStreamingOpen?: () => void;
  /** Free the open static layers — a streaming scan is exclusive. */
  clearOpenStaticLayers: () => void;
  /** Drop the replaced scene's clip box and point filters. */
  retireSceneState?: () => void;
  /** Drop the lasso result that waits for Save when streamed points went into it, or with `any` whatever is in it. True when one was dropped. */
  dropLasso?: (any?: boolean) => boolean;
  /** Hold a clip box whose scans have all left the scene (`LayerService.releaseClip`). */
  releaseClip?: () => string | null;
  /** Read the clip box before the work of a waiting session is cleared (`LayerService.keepClip`). */
  keepClip?: () => (() => void) | null;
  /** Ask before work that the replacement would discard is lost. */
  replaceGuard?: (req: ReplaceRequest) => Promise<ReplaceOutcome>;
  /** Take the open scan as the one the camera and the clip box are set on next (`LayerService.followScene`). */
  followScene?: () => void;
  /** Drop the previous stream's class tally, report cloud and confidence. */
  resetStreamState: () => void;
  /** A stream committed over another: abort the old grade and reset the panel's pause and grade controls. */
  resetStreamingUiForScan?: () => void;
  /** Start the ~4 Hz streaming-status poll that drives the panel. */
  startStreamingStatusPolling: () => void;
  /** Reveal the scan-dependent chrome (dock, inspector, nav bar, `olv-has-scan`) for a streaming cloud. */
  revealStreamingChrome: () => void;
  /** Reveal the Analyse panel for the streaming scan. */
  revealAnalysePanel: (name: string, settled?: boolean) => void;
  /** Pre-warm the lazy Visual Export Studio chunk. */
  prewarmExportStudio: () => void;
  /** Fire the streaming + format chunk pre-warm for a URL open. */
  prewarmForUrl: (url: string) => void;
  /** Repopulate the saved-views list after a fresh streaming open. */
  refreshViewsUI: () => void;
  /** Hide the reclassify UI for the new streaming scan. */
  hideReclassifyUi: () => void;
  /** Clear any prior scan's inspector copy/JSON class-scope stamp. */
  syncInspectClassScope: () => void;
  /** Run the streaming analysis modules for the Scan Report. */
  /** Rows synchronously once the report chunk has loaded, else a Promise of them (`setReport` takes either). */
  runStreamingModules: (cloud: StreamingReportInput, classFilterActive?: boolean) => AnalysisRow[] | Promise<AnalysisRow[]>;
}

/**
 * Open a COPC scan from any range-readable source — a local file or a remote
 * HTTP URL — through the streaming pipeline: read the metadata and hierarchy,
 * attach the streaming cloud to the viewer, and show the streaming panel.
 * Point data then streams in progressively, driven by the camera.
 */
export async function openStreamingCopc(
  range: RangeSource,
  displayName: string,
  signal: AbortSignal,
  deps: OpenStreamingDeps,
): Promise<void> {
  // Race the lazy COPC + streaming chunks against `viewer.ready` so a
  // user who opens a scan during the first ~half-second of page load
  // (a common demo path) doesn't see chunk-fetch and GPU init run
  // serially. By the time `viewer.ready` resolves the chunks are
  // usually cached too — `await chunksPromise` below typically
  // resolves immediately. On a cold start, the parallelism saves
  // roughly the smaller of the two latencies (often 100-300 ms).
  const chunksPromise = Promise.all([
    deps.loadStreamingPointCloud(),
    deps.loadCopcWorkerClient(),
    deps.loadStreamingColors(),
  ]);

  // Show the streaming panel as soon as we know we're on the COPC branch —
  // before `await viewer.ready`, which on cold WebGPU runners can sit for
  // 10–18 s compiling shaders. The panel reads "Loading metadata…" while
  // the viewer warms up, so the user gets immediate confirmation that the
  // file was recognised as COPC, not a bare empty state. Over an
  // open stream the panel is that scan's, and stays so until this one commits;
  // the drop zone carries the progress.
  const viewer = deps.getViewer();
  if (!viewer.hasStreamingCloud) {
    deps.streamingPanel.setPhase('Loading metadata…');
    deps.streamingPanel.show();
  }
  await graphicsReady(viewer.ready);
  // Inspector stays visible during streaming — it carries the sections
  // that work uniformly against either source type (Scan report,
  // Provenance, Coordinate system, Image export, Report PDF). The
  // static-only sections are hidden via `setStreamingMode(true)` when
  // the streaming cloud finishes attaching; until then the Inspector
  // shows its empty placeholders, which is fine.
  deps.inspector.element.classList.remove('olv-hidden');
  deps.dropZone.setProgress('Reading COPC hierarchy…');

  // The streaming benchmark collector is created when either `?benchmark=1`
  // (which adds a session report on close) or `?debug=1` (which surfaces the
  // live thrash / scheduler-histogram readout in the overlay) is set. Off by
  // default — no overhead in normal sessions. The diagnostics chunk loads
  // lazily on first need; cached afterwards. It belongs to this candidate until
  // the attach commits, so a refused file leaves an open stream's own in place.
  let benchmark: StreamingBenchmark | null = null;
  // Read before the wrapper below, which does not carry the file.
  const localFile = (range as { readonly file?: File }).file;
  if (deps.benchmark || deps.debug) {
    const d = await deps.loadDiagnostics();
    const collector = (benchmark = new d.StreamingBenchmark());
    range = new d.InstrumentedRangeSource(range, (n) => collector.recordNetworkBytes(n));
  }

  // Await the hoisted chunk fetches; if `viewer.ready` was the slow
  // path (cold WebGPU init) this is a no-op.
  const [{ StreamingPointCloud }, { CopcWorkerClient }, streamingColors] =
    await chunksPromise;

  // Refuses a file with no readable point data, before anything open is touched.
  const cloud = await whileSceneWhole(() => StreamingPointCloud.open(range, displayName, signal, deps.isPhone())).catch((err: unknown) => {
    // Only a user cancel aborts this signal, whatever shape the read threw.
    throw signal.aborted ? new LoadCancelledError() : err;
  });
  await closingOnFailure(cloud, async () => { if (signal.aborted) throw new LoadCancelledError(); });
  // A stream opened from a catalogue pick carries the item, so the pick's
  // catalogue EPSG applies to this stream and no other (app/pcCatalogueCrs.ts).
  if (range.kind() === 'http-range') {
    cloud.catalogItem = catalogueItemFor(range.id()) ?? null;
    bindRemoteSource(cloud, range.id());
    rememberStrongEtag(cloud, (range as { strongEtag?(): string | null }).strongEtag?.() ?? null);
  }
  // A local file (never a remote URL) gets its whole-file SHA-256, so a CRS
  // correction saved for it is stored under, and restored from, those bytes.
  if (localFile) { rememberCloudFile(cloud, localFile); prefetchDigestWhenIdle(cloud); }
  if (cloud.octree.capNotice) deps.showToast(cloud.octree.capNotice);

  let copcDecoder = deps.getCopcDecoder();
  if (!copcDecoder) {
    copcDecoder = new CopcWorkerClient();
    deps.setCopcDecoder(copcDecoder);
  }
  // A streaming scan is exclusive, but the replacement must be TRANSACTIONAL:
  // attach the new cloud FIRST (attachStreamingCloud disposes any prior
  // streaming session only after it has built the new one), and only then clear
  // the open static layers. Clearing before the attach meant a throw from
  // attachStreamingCloud left the valid static scene already destroyed with no
  // replacement — a blank viewer (pass-7 A).
  // Whether this replaces STATIC layers — captured before the attach commits so
  // the post-attach cancel handling below knows which scene the user still has.
  const replacingStatic = viewer.clouds().length > 0;
  const replaced = await closingOnFailure(cloud, () => guardReplacedWork(deps, displayName, cloud.sourceDigest));
  // attachStreamingCloud observes `signal` and aborts BEFORE its internal commit,
  // so a cancel during the build keeps the previous scene (blocker #4). Passing it
  // makes a streaming→streaming replace transactional. That abort closes the
  // candidate itself; any other failure leaves it to be closed here.
  const decoder = copcDecoder;
  await closingOnFailure(cloud, () => viewer.attachStreamingCloud(
    cloud,
    decoder,
    deps.getStreamingQuality(),
    deps.isPhone(),
    benchmark,
    signal,
  ), isAbortError);
  const collector = benchmark;
  if (collector) {
    deps.setStreamingBenchmark(collector);
    deps.setCoarseStableFired(false);
  }
  // Wire the per-chunk decode timing hook only when a benchmark is collecting;
  // clearing it on close keeps a non-benchmark session free of any callback.
  decoder.onDecodeMs = collector ? (ms) => collector.recordDecodeMs(ms) : undefined;
  // A cancel that lands in the tiny window AFTER the commit: if this replaced
  // STATIC layers they are still present (the clear below has not run), so drop
  // the fresh stream and keep them. A streaming→streaming replace has already
  // disposed the old scene inside attach, so the freshly committed one is now the
  // valid scene — keep it rather than blanking the viewer.
  if (shouldDropCandidateOnPostCommitCancel(replacingStatic, signal.aborted)) {
    deps.closeStreaming();
    throw new LoadCancelledError();
  }
  // The attach succeeded — now it is safe to retire the static layers.
  deps.clearOpenStaticLayers();
  settleReplacedWork(deps, replaced);
  // COMMIT APPLICATION METADATA: the scene is now the sole valid one, so publish
  // its CRS / provenance / usage to global state (blocker #3 — never before the
  // commit). Shared with the EPT path.
  activateCommittedStreamingCloud(cloud, deps);
  // A remote source identifies itself by URL, which is what the credit
  // lookup keys on. A local file has no publisher to credit.
  if (range.kind() === 'http-range') deps.streamingPanel.setSourceUrl(range.id());
  viewer.setMode('orbit');
  viewer.frameAll();

  deps.streamingPanel.setColorModes(
    streamingColors.availableStreamingModes(cloud.metadata),
    streamingColors.defaultStreamingMode(cloud.metadata),
  );
  deps.streamingPanel.setQuality(deps.getStreamingQuality());
  deps.streamingPanel.setPhase('Streaming coarse geometry…');
  deps.streamingPanel.show();
  // Classification legend (v0.4.1) — reset to empty for the new streaming scan.
  // The legend is seeded + revealed lazily by `viewer.onStreamingNodeClasses`
  // as nodes carrying classification become resident, and refines as deeper
  // nodes stream in. A streaming source without a classification channel simply
  // never seeds the legend, so it stays hidden. Shared with the tileset open,
  // where the same reset means the opposite thing (see the helper).
  resetClassificationUi(deps);
  // Streaming layout for the Inspector and the Export panel, plus the
  // image-export gate: a streaming cloud never goes through
  // `inspector.addCloud`, so nothing else flips it. Per-mode gating comes off
  // the live viewer — streaming COPC / EPT rarely carry normals or
  // classification, so those buttons stay dark at the source. Shared with the
  // EPT and tileset opens.
  enterStreamingInspectorMode(deps, viewer.availableImageExportModes());
  publishStreamingDetail(deps.inspector, cloud, deps.debug);
  deps.setLastStreamingReportCloud(cloud);
  try { deps.inspector.setReport(deps.runStreamingModules(cloud, deps.classLegendPanel.getVisibility().isFiltered())); }
  catch (err) { if (deps.debug) console.warn('[inspector] setReport (streaming) threw', err); }
  try {
    deps.inspectorCards.refreshDatasetIntelligenceFromStreamingCloud(cloud);
  } catch (err) {
    if (deps.debug) console.warn('[inspector] dataset intel (streaming) threw', err);
  }
  deps.prewarmExportStudio();

  // The metadata-driven scan summary, and a fresh saved-views list.
  const header = cloud.metadata.header;
  deps.revealAnalysePanel(cloud.name, false); // streaming COPC also gets the terrain tools
  deps.streamingPanel.setSummary({
    fileName: cloud.name,
    pointFormat: header.pointDataRecordFormat,
    sourcePoints: cloud.sourcePointCount,
    width: header.max[0] - header.min[0],
    depth: header.max[1] - header.min[1],
    height: header.max[2] - header.min[2],
    spacing: cloud.metadata.info.spacing,
    octreeDepth: cloud.maxDepth(),
    nodeCount: cloud.octree.nodes().length,
    // explicit format tag so the Scan Intelligence panel renders
    // "COPC LAZ · PDRF N" for COPC and "EPT · binary · N attrs" for EPT.
    format: 'copc',
    // Carry the CRS so the spacing row states its unit honestly (metre / foot→m
    // / source units / geographic) instead of unconditionally labelling "m".
    crs: cloud.crs(),
  });
  deps.bookmarks.clear();
  deps.refreshViewsUI();

  deps.revealStreamingChrome();

  deps.startStreamingStatusPolling();
  deps.dropZone.setProgress(null);
}

/**
 * open a remote EPT dataset by its `ept.json` URL. Mirrors the
 * `handleRemoteCopc` flow:
 *   1. Validate the URL.
 *   2. Fetch + parse + validate `ept.json` (typed failure paths surface
 *      as user-readable error messages, same as COPC's malformed-file
 *      path).
 *   3. Open an `EptStreamingPointCloud` against an HTTP-backed transport.
 *   4. Hand it to the same `viewer.attachStreamingCloud` the COPC flow
 *      uses — the scheduler / renderer / picking path don't see the
 *      format difference.
 */
export async function handleRemoteEpt(
  url: string,
  signal: AbortSignal | undefined,
  deps: OpenStreamingDeps,
): Promise<void> {
  if (deps.isLoading()) {
    deps.showToast('Already loading: cancel the current load first.');
    return;
  }
  // Claim the flag SYNCHRONOUSLY. Every await below yields to the event
  // loop, and a second open started in that window used to pass the
  // `loading` guard too (TOCTOU). The `finally` below is the only reset.
  deps.setLoading(true);
  const controller = new AbortController();
  // Compose the Stage URL-field Cancel (outer signal) with the progress
  // toast's Cancel (this controller): either abort cancels the load.
  const unlinkAbort = linkAbortSignals(signal, controller);
  // Fire the streaming + EPT chunk pre-warm immediately. Each dynamic
  // import is one HTTP fetch + parse; running them in parallel with
  // the manifest GET below cuts cold-start by 200–700 ms.
  deps.prewarmForUrl(url);
  // Declared outside the try so the catch can use the module's error
  // classifier when the module loaded, and a plain classifier when the
  // chunk fetch itself was the failure.
  let eptUrlMod: Awaited<ReturnType<OpenStreamingDeps['loadEpt']>> | null = null;
  // Ownership tracking for a transactional replacement (blocker #4A). `committed`
  // turns true once the candidate B is the sole valid scene; `hadStreamingScene`
  // records whether a valid streaming A existed before this attempt. The catch
  // then closes streaming ONLY when this failed open left nothing valid behind —
  // never tearing down a still-intact previous scene or a just-committed new one.
  let committed = false;
  let hadStreamingScene = false;
  try {
    // URL validation is pure — run it before awaiting the lazy Viewer so a
    // malformed URL always surfaces an error toast, even if the Viewer chunk
    // hasn't loaded yet or the GPU backend can't initialise.
    eptUrlMod = await deps.loadEpt();
    // A Cancel can land during any await here, the chunk import included. The
    // open reads the signal after each one, so a cancelled open stops at the
    // next step and sends no manifest request.
    controller.signal.throwIfAborted();
    const check = eptUrlMod.validateRemoteEptUrl(url);
    // Written for the user; the catch below shows it as it is and rethrows it.
    if (!check.ok) throw new LoadError('unsupported-format', `${check.reason} Enter the full https://…/ept.json URL.`, undefined, { userFacing: true });
    // Every remote request below uses the validator's RETURNED url, not the raw
    // input. `validateRemoteEptUrl` -> `validateRemoteCopcUrl` runs the shared
    // host-safety gate (`isBlockedHost` rejects loopback, private, link-local and
    // metadata hosts), so the fetched url is the one that passed the SSRF barrier
    // rather than an unchecked user string.
    const safeUrl = check.url;
    // The actual streaming open touches viewer state — defer until the lazy
    // Viewer chunk is up.
    await deps.viewerReady;
    controller.signal.throwIfAborted();
    const viewer = deps.getViewer();
    // The prior scene state, read before any teardown: if a valid streaming A is
    // on screen, a failed candidate B must leave it intact (blocker #4A).
    hadStreamingScene = viewer.hasStreamingCloud;
    // Blue blinking "Opening …" first, consistent with the COPC + device paths;
    // the manifest read + node streaming supersede it with staged progress.
    deps.dropZone.setOpening(`Opening ${remoteCopcName(url)}…`);
    deps.dropZone.setCancelHandler(() => controller.abort());
    const { parseEptMetadata, EptStreamingPointCloud, EptChunkDecoder, EptTimeoutError } = eptUrlMod;

    // Fetch the manifest. We use plain `fetch` rather than the HttpRangeSource:
    // ept.json is a small JSON document, not a range-served binary. It gets the
    // same per-request TIMEOUT as the hardened hierarchy/tile transport (20 s),
    // so a stalled manifest aborts instead of hanging until the user cancels;
    // the timeout is composed with the outer load-cancel signal. Single attempt
    // (no retry) — a failed manifest surfaces an error and the user re-opens.
    const MANIFEST_TIMEOUT_MS = 20_000;
    const manifestTimeout = new AbortController();
    const manifestTimer = setTimeout(() => manifestTimeout.abort(), MANIFEST_TIMEOUT_MS);
    // An 'abort' listener added to a signal that has aborted never runs.
    // linkAbortSignals carries an earlier load-cancel across to the request.
    const unlinkManifest = linkAbortSignals(controller.signal, manifestTimeout);
    let manifestResponse: Response;
    try {
      // `redirect: 'error'`: the host was validated against the SSRF block-list,
      // but a 3xx could send the fetch to a private address the validator never
      // saw (it does not resolve DNS or follow hops). Refuse redirects so a
      // validated public URL cannot be bounced somewhere internal.
      manifestResponse = await whileSceneWhole(() => fetch(safeUrl, { signal: manifestTimeout.signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' }));
    } catch (err) {
      // manifestTimeout is aborted by the 20 s timer OR, composed, by the outer
      // load-cancel. Only the timer firing with no user cancel is a timeout:
      // surface it as the typed EptTimeoutError (code 'timeout') so isAbortError
      // does not read it as a cancel and describeRemoteEptError renders it as a
      // timeout rather than a silent stop. A real user cancel rethrows unchanged.
      if (isAbortError(err) && !controller.signal.aborted) {
        // Sanitize the URL for the message: a signed EPT URL (?sig=…, SAS token)
        // must not reach err.message, which the debug path logs to console.error.
        // The hierarchy/tile/retry transport paths already do this; the manifest
        // timeout was the one seam that still used the raw URL.
        throw new EptTimeoutError(
          `EPT manifest request timed out after ${MANIFEST_TIMEOUT_MS} ms for ${sanitizeUrlForDisplay(url)}`,
        );
      }
      throw err;
    } finally {
      clearTimeout(manifestTimer);
      unlinkManifest();
    }
    if (!manifestResponse.ok) {
      throw new Error(
        `EPT manifest fetch failed (${manifestResponse.status} ${manifestResponse.statusText}).`,
      );
    }
    // Bound + cancel the manifest body. The header fetch above is timed and
    // abortable, but the body read was an unbounded `response.text()`: a hostile
    // or misconfigured host could stream an oversized ept.json, stall mid-body,
    // or keep sending after the user cancelled, over-allocating on the main
    // thread. Reuse the hardened bounded reader the hierarchy/tile transport
    // uses — it refuses a declared oversize before the first byte, stops on the
    // chunk that crosses MAX_EPT_MANIFEST_BYTES, honours an idle silence budget,
    // and is wired to the outer load-cancel so an abort after headers stops
    // promptly. BoundedReadError carries only the label 'EPT manifest', never
    // the signed URL, so a ?sig=… token cannot leak through its message.
    const manifestBytes = await whileSceneWhole(() => readAtMostBounded(
      manifestResponse,
      MAX_EPT_MANIFEST_BYTES,
      'EPT manifest',
      { signal: controller.signal, idleTimeoutMs: MANIFEST_TIMEOUT_MS },
    ));
    const manifestText = new TextDecoder().decode(manifestBytes);
    const detection = parseEptMetadata(manifestText);
    if (!detection.isEpt) {
      throw new Error(`Not a valid EPT manifest: ${detection.reason}`);
    }

    await graphicsReady(viewer.ready);
    controller.signal.throwIfAborted();
    // Over an open stream the panel is that scan's until this one commits.
    if (!hadStreamingScene) {
      deps.streamingPanel.setPhase('Building hierarchy…');
      deps.streamingPanel.show();
    }
    // Inspector stays visible during streaming — same rationale as the
    // COPC path. Streaming-only sections drop out via setStreamingMode
    // once the cloud finishes attaching.
    deps.inspector.element.classList.remove('olv-hidden');

    // Compute the dataset base URL by stripping the ept.json filename;
    // the source uses it to build hierarchy + tile URLs.
    const baseUrl = safeUrl.replace(/ept\.json(?:\?.*)?(?:#.*)?$/i, '');
    // The base URL drops the manifest's query, so re-attach the auth query
    // (e.g. an Azure SAS / CDN `?token=…`) to every derived hierarchy + tile
    // request — otherwise a signed dataset validates, loads ept.json, then
    // 401/403s on the first hierarchy fetch. (A per-object presigned signature
    // bound to ept.json alone still can't authorise the hierarchy — that stays
    // an honest hierarchy-fetch error.)
    const eptSearch = eptUrlMod.eptUrlSearch(safeUrl);

    // hardened EPT transport: retry-with-backoff (3 retries),
    // per-attempt timeout (20 s), abort discipline composed with the outer
    // load-cancel signal. Mirrors the discipline `HttpRangeSource` brings
    // to the COPC path. Typed error messages flow through to
    // `describeRemoteEptError` for the user-facing classifier.
    const transport = eptUrlMod.createEptTransport();

    const cloud = await whileSceneWhole(() => EptStreamingPointCloud.open(
      detection.metadata,
      baseUrl,
      remoteEptName(url),
      transport,
      controller.signal,
      eptSearch,
      (message: string) => deps.showToast(message),
    ));
    bindRemoteSource(cloud, url);
    const { loadEptBinaryRoute } = eptUrlMod;
    const { decoder, replacingStatic, replaced } = await closingOnFailure(cloud, async () => {
      if (controller.signal.aborted) throw new LoadCancelledError();

      // Laszip tiles are CPU-heavy (laz-perf decompress + coordinate transform);
      // decode them off the main thread in a dedicated worker, created lazily and
      // reused for the session like the COPC decode worker. Binary tiles decode on
      // the page unless the dispatch policy opens a route to their own worker.
      if (cloud.dataType === 'laszip' && !deps.getEptLaszipDecoder()) {
        const { EptLaszipWorkerClient } = await deps.loadEptLaszipWorkerClient();
        deps.setEptLaszipDecoder(new EptLaszipWorkerClient());
      }
      // The route's code is requested only where the policy uses it.
      const binaryRoute = cloud.dataType === 'binary' && activeEptBinaryDispatch().worker
        ? (await loadEptBinaryRoute()).openEptBinaryRoute(cloud, deps.ownForPage ?? (() => {}))
        : null;
      const decoder = new EptChunkDecoder(
        cloud,
        cloud.dataType === 'laszip' ? deps.getEptLaszipDecoder() : null,
        binaryRoute,
      );
      // A streaming scan is exclusive, but the replacement is TRANSACTIONAL.
      // attachStreamingCloud disposes any prior STREAMING session only after it
      // has built the new one, so there is no closeStreaming() here: it would
      // leave a blank viewer when the new cloud cannot be attached. Static layers are
      // cleared only after the attach succeeds (pass-7 A).
      if (controller.signal.aborted) throw new LoadCancelledError();
      // Whether this replaces STATIC layers, captured before the commit so the
      // post-attach cancel handling knows which scene the user still has.
      const replacingStatic = viewer.clouds().length > 0;
      return { decoder, replacingStatic, replaced: await guardReplacedWork(deps, remoteEptName(url)) };
    });
    // attachStreamingCloud observes the load-cancel signal and aborts BEFORE its
    // internal commit, so a cancel during the build keeps the previous scene and a
    // failed candidate B never disposes a valid streaming A (blocker #4).
    await closingOnFailure(cloud, () => viewer.attachStreamingCloud(
      cloud,
      decoder,
      deps.getStreamingQuality(),
      deps.isPhone(),
      null,
      controller.signal,
    ), isAbortError);
    // A cancel in the tiny window AFTER the commit: if this replaced STATIC layers
    // they are still present (the clear below has not run), so drop the fresh
    // stream and keep them. A streaming→streaming replace already disposed the old
    // scene inside attach, so the committed one is now the valid scene — keep it.
    if (shouldDropCandidateOnPostCommitCancel(replacingStatic, controller.signal.aborted)) {
      deps.closeStreaming();
      throw new LoadCancelledError();
    }
    deps.clearOpenStaticLayers();
    settleReplacedWork(deps, replaced);
    // The candidate is now the sole committed scene — a later-step throw must not
    // tear it down in the catch (blocker #4A).
    committed = true;
    // COMMIT APPLICATION METADATA through the shared seam: the EPT path did not
    // publish its CRS or provenance to global state at all before this, leaving
    // the authority null or on the prior dataset (blocker #2). Now both paths
    // publish here, only after the commit.
    activateCommittedStreamingCloud(cloud, deps);
    deps.streamingPanel.setSourceUrl(url);
    viewer.setMode('orbit');
    viewer.frameAll();

    deps.streamingPanel.setColorModes(
      // The interface returns a readonly array; the panel accepts a mutable
      // ColorMode[], so we materialise a copy.
      [...cloud.availableColorModes()],
      cloud.defaultColorMode(),
    );
    deps.streamingPanel.setQuality(deps.getStreamingQuality());
    deps.streamingPanel.setPhase('Streaming coarse geometry…');
    deps.streamingPanel.show();
    // The same fresh-scan legend and reclassify state the COPC path sets, before
    // the Scan Report reads the legend's filter.
    resetClassificationUi(deps);
    // Same streaming-mode layout and image-export gate the COPC path uses.
    // Per-mode gating comes off the live viewer — EPT streams almost never
    // carry normals.
    enterStreamingInspectorMode(deps, viewer.availableImageExportModes());
    publishStreamingDetail(deps.inspector, cloud, deps.debug);
    try {
      // Shape-adapt the EPT cloud's metadata for the streaming-report
      // synthesizer. EPT's bounds live on `detection.metadata.bounds`;
      // EPT has no first-class spacing/maxDepth fields (the writer's
      // `span` is the points-per-tile analogue), so those rows are
      // omitted on EPT streams.
      const b = detection.metadata.bounds.conforming;
      const eptReportCloud = {
        kind: 'ept' as const,
        name: cloud.name,
        sourcePointCount: cloud.sourcePointCount,
        metadata: {
          header: { min: [b[0], b[1], b[2]] as [number, number, number], max: [b[3], b[4], b[5]] as [number, number, number] },
        },
        sourceFloat32: cloud.sourceFloat32,
      };
      deps.setLastStreamingReportCloud(eptReportCloud);
      deps.inspector.setReport(
        deps.runStreamingModules(eptReportCloud, deps.classLegendPanel.getVisibility().isFiltered()),
      );
    } catch (err) { if (deps.debug) console.warn('[inspector] setReport (streaming) threw', err); }
    deps.prewarmExportStudio();

    // The metadata-driven scan summary — same shape the COPC path fills,
    // adapted for EPT's metadata layout.
    const b = detection.metadata.bounds.conforming;
    const schemaSummary = `${detection.metadata.dataType} · ${detection.metadata.schema.length} attrs`;
    deps.revealAnalysePanel(cloud.name, false); // streaming EPT also gets the terrain tools
    deps.streamingPanel.setSummary({
      fileName: cloud.name,
      pointFormat: -1,                 // EPT has no LAS PDRF; sentinel
      sourcePoints: cloud.sourcePointCount,
      width: b[3] - b[0],
      depth: b[4] - b[1],
      height: b[5] - b[2],
      spacing: detection.metadata.span,
      octreeDepth: cloud.maxDepth(),
      nodeCount: cloud.octree.nodes().length,
      format: 'ept',
      schemaSummary,
      // EPT's resolution row is a node budget (crs-independent), but carry the
      // CRS anyway for shape parity with the COPC path.
      crs: cloud.crs(),
    });

    // Was: body class + navBar only, which left the dock hidden — so an EPT
    // scan loaded with no measure, inspect, probe, annotate or close.
    deps.revealStreamingChrome();
    deps.startStreamingStatusPolling();
    deps.dropZone.setCancelHandler(null);
    deps.dropZone.setProgress(null);
  } catch (err) {
    deps.dropZone.setCancelHandler(null);
    // A user-initiated cancel surfaces two ways: our own LoadCancelledError,
    // or a DOMException named `AbortError` when the Stage URL-field Cancel
    // aborts the linked signal mid-fetch. Both mean "the user changed their
    // mind" — neither is an error to report or count.
    // Only tidy up when this open left NOTHING valid behind (blocker #4A): a
    // committed candidate is the current valid scene, and a prior streaming A
    // survives a candidate that failed before commit (attach is transactional),
    // so closing in either case would blank a scene the user still has. What
    // an uncommitted open leaves is its panel, so that is what comes down; the
    // full close would also clear the cards of a static scan that stays open.
    if (shouldTidyFailedStreamingOpen(committed, hadStreamingScene)) deps.abandonStreamingOpen?.();
    if (err instanceof LoadCancelledError || isAbortError(err)) {
      deps.dropZone.setProgress(null);
    } else {
      if (deps.debug) console.error('OpenLiDARViewer — remote EPT error', err);
      recordUsage('error', 'load');
      // classified error messages, matching the COPC
      // remote-UX polish. `describeRemoteEptError` distinguishes CORS,
      // 404, 5xx, hierarchy vs. tile fetch, and transport failures.
      // Fall back to the generic classifier when the EPT chunk itself
      // failed to load (so `eptUrlMod` never arrived).
      // A refusal written for the user (the URL gate, a graphics backend that
      // cannot start) is shown as it is and began no streaming work to tidy;
      // anything else is classified.
      const refused = err instanceof LoadError && err.userFacing;
      let message: string;
      if (refused) message = err.message;
      else if (eptUrlMod) message = eptUrlMod.describeRemoteEptError(err, url);
      else message = describeLoadError(err);
      deps.dropZone.setError(message);
      // Rethrown so the Stage's URL field shows the message inline with Retry.
      throw new UrlFieldMessage(message, { cause: err });
    }
  } finally {
    unlinkAbort();
    deps.setLoading(false);
  }
}
