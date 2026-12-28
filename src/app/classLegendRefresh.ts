/**
 * classLegendRefresh.ts
 *
 * Keeping the Classes legend true to the buffer it describes.
 *
 * Two callers, one rule. A freshly opened scan counts its classification once
 * ({@link classCountsOf}); an IN-PLACE class edit (the lasso reclassify, the
 * polygon reclassify, a class swap, and their undo/redo) has to recount,
 * because the numbers on the panel now describe a classification that no
 * longer exists.
 *
 * The edit path fans out to three surfaces, all invalidated together: the
 * cached terrain core (bare earth is picked from the classes), the rendered
 * Analyse result on screen, and the legend counts. The first two were already
 * settled; the counts were not. On a barely-classified airborne tile, which
 * OLV opens coloured by HEIGHT, because too few points carry a producer class
 * for the class ramp to read, the legend is the ONLY place an edit shows, so a
 * successful edit moved nothing the user could see and read as a refusal.
 *
 * The recount is a REPLACE that keeps the panel's visibility state. The fresh-
 * scan reset (`setClasses`) hands back an all-visible filter, which would
 * un-hide classes the user hid before they started editing.
 *
 * Structural dependencies, no DOM and no three.js, so the contract is
 * unit-testable without a Viewer or a panel.
 */

// The way to edit the classes of a streamed scan, wired with the legend.
export { editableCopyHost, openUnsavedCopy, unsavedCopySaveNote, watchEditableCopy } from './editableCopyHost';
export { attachedFileCount, attachedFilesSaveNote } from './attachedFiles';
import { classesHandEdited, classificationDiffersFromSource, type ClassOriginFacts } from '../export/fullResClassGuard';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { sameResolvedCrs } from '../geo/CrsService';
import { countClasses } from '../render/class/classHistogram';
import { toClassBuffer } from '../render/class/classBuffer';
import { classDigest, type ClassSample } from '../model/classShareBasis';
import { truncationOf, type Truncation } from '../io/truncation';
import { AUTO_CLASSIFY_NAME, FILL_UNCLASSIFIED_NAME } from '../render/class/classifyCopy';
import { classRunsFrameStop, type ClassifierFrame } from '../render/class/classifyOffer';
import type { ClassCountSample } from '../ui/ClassLegendPanel';
import { FRESHNESS_STANDING } from '../science/analysisFreshness';
export { classificationDiffersFromSource };
export { editedStaticLayerNames, layerRemovalClassEditsLine, staticClassEditWork } from './classEditLayers';

/**
 * Whether the active static scan's classes differ from its file. One reading
 * for Export and Save session. A streaming scan (no active id) reads false.
 */
export function activeScanHasClassEdits(
  activeId: string | null,
  viewer: { getCloud(id: string): { classificationProvenance?: string } | undefined | null; classificationEpoch(id: string): number } | null | undefined,
): boolean {
  if (activeId == null || !viewer) return false;
  return classificationDiffersFromSource(viewer.getCloud(activeId)?.classificationProvenance ?? 'none', viewer.classificationEpoch(activeId));
}

export { classDigest };

/**
 * Whether the active static scan's classes hold hand edits made in the app,
 * read the way every export reads them. A streaming scan (no active id) reads
 * false. The Data home states it beside the class count.
 */
export function activeClassesHandEdited(
  activeId: string | null,
  viewer: { getCloud(id: string): ClassOriginFacts | undefined | null } | null | undefined,
): boolean {
  if (activeId == null || !viewer) return false;
  return classesHandEdited(viewer.getCloud(activeId));
}

/** Per-class point counts for any classification source, narrowed to bytes. */
export function classCountsOf(classification: ArrayLike<number>): Map<number, number> {
  return countClasses(toClassBuffer(classification));
}

/**
 * The provenance the legend states for a cloud: its own, except `filled` for
 * derived codes that Fill unclassified made, which kept the file's classes,
 * `filledEdited` when they hold hand edits (kept by the fill or made after
 * it, read as every export reads them), and `unknown` for source codes of
 * unknown origin.
 */
export function legendProvenance(
  cloud: (ClassOriginFacts & { readonly classMark?: { readonly filled?: boolean; readonly edited?: boolean; readonly originUnknown?: boolean } }) | null | undefined,
): string | undefined {
  const p = cloud?.classificationProvenance;
  if (p === 'source' && cloud?.classMark?.originUnknown) return 'unknown';
  if (p === 'derived' && cloud?.classMark?.filled) return classesHandEdited(cloud) ? 'filledEdited' : 'filled';
  return p;
}

/**
 * The basis of a cloud's class counts, as the legend takes it on open, on
 * becoming the active scan and after a classify run. Counts come from the
 * points actually loaded, so it carries the loaded-versus-declared basis, and
 * the points read of a truncated file: holding all of them is no sample.
 */
export function classCountSampleOf(cloud: {
  readonly pointCount: number;
  readonly declaredPointCount?: number;
  readonly classSample?: ClassSample;
  readonly metadata?: { readonly truncation?: Truncation; readonly pointFormat?: number } | null;
}): Omit<ClassCountSample, 'heldDigest' | 'scan'> {
  return {
    loaded: cloud.pointCount,
    declared: cloud.declaredPointCount,
    read: truncationOf(cloud)?.read,
    // Shares are stated from the decoded records' classes, not the voxel centroids.
    shares: cloud.classSample,
    // The format the file declares names its class codes exactly.
    pointFormat: cloud.metadata?.pointFormat,
  };
}

/** The legend calls a layer's classes take on open and on becoming the active scan. */
export interface ClassLegendSeed {
  setClasses(counts: Map<number, number>, sample?: ClassCountSample): void;
  syncProvenance(state: string): void;
}

/**
 * Seed the legend with a layer's classes, then restore the layer's own
 * classification state. `setClasses` resets the legend to the source's, so a
 * scan with derived or cleared classes would otherwise lose its caption and
 * take its shares from the load sample when it becomes active again.
 */
export function seedClassLegend(
  legend: ClassLegendSeed,
  classification: ArrayLike<number> | undefined,
  sample: Omit<ClassCountSample, 'heldDigest'> | undefined,
  provenance?: string,
): void {
  if (!classification || classification.length === 0) {
    legend.setClasses(new Map(), sample);
    return;
  }
  legend.setClasses(classCountsOf(classification), sample && { ...sample, heldDigest: classDigest(classification) });
  if (provenance && provenance !== 'none') legend.syncProvenance(provenance);
}

/** The Classes panel surface this needs: replace counts, keep the filter. */
export interface ClassCountSink {
  replaceCounts(counts: Map<number, number>, heldDigest?: number, scan?: string): void;
  /** Re-state where the codes came from (source / cleared / derived). */
  syncProvenance?(state: string, mark?: { readonly support?: number; readonly restored?: boolean }): void;
}

/** The live reads and effects one class edit fans out to. */
export interface ClassEditNotifyDeps {
  /** The edited cloud's classification buffer, or null when it has none. */
  readonly classification: ArrayLike<number> | null | undefined;
  /** The edited cloud's classification provenance, when known. */
  readonly provenance?: string;
  /** The edited cloud's class mark, for derived codes a session put back. */
  readonly mark?: { readonly support?: number; readonly restored?: boolean };
  /** Whether the edited cloud is the active scan, the one the legend describes. */
  readonly active: boolean;
  /** The edited scan's id, which keys the caption its derive run wrote. */
  readonly scan?: string;
  readonly legend: ClassCountSink;
  /** Drop the cached terrain core and abort any in-flight compute. */
  readonly clearTerrainCache: () => void;
  /** Stamp the Analyse panel's stale caveat. No-op when nothing is on screen. */
  readonly noteStale: (message: string) => void;
}

/**
 * The caveat carried when the FRAME changed under a derived classification.
 *
 * Distinct from the edit notice because the classes were not edited: their
 * basis was. `classifierOptions` restates physical metre thresholds in source
 * units, so a derived classification only means what it says in the frame it
 * was derived under. The in-flight race is already refused; this is the
 * completed one — classes derived under revision 10 stayed attached, and a
 * later analysis consumed them as current after the operator corrected the
 * frame.
 *
 * `Viewer.invalidateDerivedClassificationsForFrame` bumps the classification
 * epoch rather than deleting anything: the bytes are the user's work and a
 * derive costs seconds, while the epoch is what every downstream freshness gate
 * already reads, so results built on them go stale and exports refuse. The
 * points stay on screen until Classify is re-run. Producer classifications
 * carry no frame-dependent thresholds and are left alone.
 */
const FRAME_STALE_DERIVED_FACT =
  'Coordinate system changed. The derived classification was computed with '
  + 'thresholds converted under the previous frame, so anything built on it is '
  + 'no longer current';
export const CLASS_FRAME_STALE_NOTICE = `${FRAME_STALE_DERIVED_FACT}; re-run Classify, then Analyse.`;

/**
 * The frame-change notice when every scan that went stale holds filled classes.
 * A filled scan's codes are one derived array, so analysis withholds all of
 * them, the producer codes the fill kept included. Fill unclassified refuses a
 * filled scan until Restore earlier classes (or Undo) brings the file's codes
 * back, and a scan reopened from an exported file has nothing to restore, so
 * the notice names Restore only where the Classes page offers it.
 */
const FRAME_STALE_FILLED_FACT =
  'Coordinate system changed. The filled classes were computed with '
  + 'thresholds converted under the previous frame, so results built on them are '
  + 'no longer current and Analyse now leaves out every class on a filled scan, '
  + "the file's own included.";
export const CLASS_FRAME_STALE_FILLED_NOTICE =
  `${FRAME_STALE_FILLED_FACT} Where the Classes page offers Restore earlier classes, press it, then Fill unclassified points.`;

/** The frame-change notice when filled scans and whole-scan derived ones went stale together. */
const FRAME_STALE_MIXED_FACT =
  'Coordinate system changed. The derived and filled classes were computed with '
  + 'thresholds converted under the previous frame, so results built on them are '
  + 'no longer current and Analyse now leaves them out, with every class on a '
  + "filled scan, the file's own included.";
export const CLASS_FRAME_STALE_MIXED_NOTICE =
  `${FRAME_STALE_MIXED_FACT} Re-run Classify where the Classes page offers it. `
  + 'On a filled scan, press Restore earlier classes where offered, then Fill unclassified points.';

/** The caveat an on-screen Analyse result carries once the classes move under it. */
export const CLASS_EDIT_STALE_NOTICE =
  'Classification edited. Results reflect the previous classification; re-run Analyse to refresh.';

/**
 * Settle every surface a class edit invalidated. Always drops the terrain cache
 * and stamps the stale caveat; recounts the legend when the edited cloud is the
 * active scan and still carries a classification buffer (an unknown id, another
 * scan or a class-less cloud leaves the panel alone rather than blanking it).
 */
export function noteClassificationEdited(deps: ClassEditNotifyDeps): void {
  deps.clearTerrainCache();
  deps.noteStale(CLASS_EDIT_STALE_NOTICE);
  if (!deps.active) return; // the legend describes the active scan, not the edited one
  const cls = deps.classification;
  if (cls && cls.length > 0) deps.legend.replaceCounts(classCountsOf(cls), classDigest(cls), deps.scan);
  if (deps.provenance) deps.legend.syncProvenance?.(deps.provenance, deps.mark);
}

/** What a frame change owes a derived classification. See the notice above. */
export interface FrameChangeInvalidateDeps {
  readonly invalidate: () => readonly string[];
  readonly clearTerrainCache: () => void;
  /** `ids` are the scans whose derived classes went stale, so the caller can tell which result they touch. */
  readonly noteStale: (message: string, ids: readonly string[]) => void;
  /** Whether a scan's derived classes came from Fill unclassified points. */
  readonly filled?: (id: string) => boolean;
  /** The frame now in force, read after the change. */
  readonly frame?: () => ClassifierFrame | null;
  /** Say the notice where it is seen whatever page is open (the app toast). */
  readonly announce?: (message: string) => void;
  /** Repaint the class captions, so the legend says its derived classes are out of date. */
  readonly refreshClasses?: () => void;
}

/**
 * The notice for the scans a frame change left stale: filled ones are sent to
 * Restore, then Fill. Where the frame now in force stops the runs, the notice
 * gives the frame's fix instead, because Restore would replace the fill and the
 * run would then refuse. The next frame change says the rest.
 */
export function frameStaleNotice(ids: readonly string[], filled: ((id: string) => boolean) | undefined, frame?: ClassifierFrame | null): string {
  const n = filled ? ids.filter(filled).length : 0;
  if (n === 0) {
    const stop = classRunsFrameStop([AUTO_CLASSIFY_NAME], frame);
    return stop ? `${FRAME_STALE_DERIVED_FACT}. ${stop}` : CLASS_FRAME_STALE_NOTICE;
  }
  const all = n === ids.length;
  const stop = classRunsFrameStop(all ? [FILL_UNCLASSIFIED_NAME] : [AUTO_CLASSIFY_NAME, FILL_UNCLASSIFIED_NAME], frame);
  if (stop) return `${all ? FRAME_STALE_FILLED_FACT : FRAME_STALE_MIXED_FACT} ${stop}`;
  return all ? CLASS_FRAME_STALE_FILLED_NOTICE : CLASS_FRAME_STALE_MIXED_NOTICE;
}

/**
 * Mark derived classifications stale after a frame change, and tell the user.
 * A no-op when nothing was derived, so a CRS change on a producer-classified
 * scan costs nothing and says nothing.
 */
export function noteDerivedClassesFrameChanged(deps: FrameChangeInvalidateDeps): void {
  const ids = deps.invalidate();
  if (ids.length === 0) return;
  deps.clearTerrainCache();
  const message = frameStaleNotice(ids, deps.filled, deps.frame?.());
  deps.noteStale(message, ids);
  // The Analyse caveat shows only over a held result; the toast and the legend
  // say it with or without one.
  deps.announce?.(message);
  deps.refreshClasses?.();
}

// ── Frame-change wiring ──────────────────────────────────────────────────────
// `CrsService` broadcasts on every resolution; the frame changes only when its
// revision does. The cascade below is destructive (it cancels the full-cloud
// grade, marks every derived classification frame-invalid and drops the
// terrain cache), and it used to be the subscriber body, so opening a second
// tile of one survey did all of that to the first tile for a frame that had not
// moved. Lives here because it exists to call noteDerivedClassesFrameChanged.

export interface FrameChangeDeps {
  readonly crsService: {
    subscribe(fn: (resolved: ResolvedCrs | null) => void): void;
    crsRevision(): number;
  };
  /** Runs on EVERY broadcast, before the revision check. */
  readonly onResolved: (resolved: ResolvedCrs | null) => void;
  /** The full-cloud grade froze unit factors from the old frame. */
  readonly cancelFullCloudGrade: () => void;
  /**
   * The CRS the full-cloud grade reads: the open stream's own, which beside a
   * loaded scan is not the current one. Omitted: the revision decides.
   */
  readonly gradedCrs?: () => ResolvedCrs | null;
  readonly invalidate: () => ReadonlyArray<string>;
  readonly clearTerrainCache: () => void;
  readonly noteStale: (message: string, ids: readonly string[]) => void;
  /** Whether a scan's derived classes came from Fill unclassified points. */
  readonly filled?: (id: string) => boolean;
  /** The frame now in force, so the notice names no run that would refuse in it. */
  readonly frame?: () => ClassifierFrame | null;
  /** Bring the held result's stale caveat in line with the frame change. */
  readonly restate?: () => void;
  /** See {@link FrameChangeInvalidateDeps.announce}. */
  readonly announce?: (message: string) => void;
  /** See {@link FrameChangeInvalidateDeps.refreshClasses}. */
  readonly refreshClasses?: () => void;
  /** End the Flow Pulse run, Terrain Access route and contour layers built on the held terrain result. */
  readonly endLabRuns?: () => void;
}

/** The legend surface {@link afterClassEdit} drives. */
export interface ClassLegendSurface {
  revealClass(code: number): boolean;
}

/**
 * Show the class a lasso reclassify wrote into, and report whether it had been
 * hidden.
 *
 * The edit only touches points the user can currently see, which is what stops
 * a lasso rewriting points behind a filter. Reclassifying INTO a filtered-out
 * class therefore landed the edit and hid its own result in the same frame: the
 * tool looked inert while it was working.
 *
 * This does NOT recount. `Viewer.reclassifyLasso` fires `onClassificationEdited`
 * before it returns, and {@link noteClassificationEdited} already recounts
 * through `replaceCounts`, which keeps the user's filter and the derived /
 * streaming / sampled captions. Recounting again here through `setClasses`
 * would reset all of them — and silently, because `setClasses` emits no change
 * event, so the legend would say a class is visible while the GPU mask still
 * hid it.
 */
export function afterClassEdit(legend: ClassLegendSurface, targetClass: number): boolean {
  return legend.revealClass(targetClass);
}

/** Tells whether what the full-cloud grade reads its units from changed since the last call. */
function gradeWatch({ crsService, gradedCrs }: FrameChangeDeps): () => boolean {
  const read = (): ResolvedCrs | number | null => (gradedCrs ? gradedCrs() : crsService.crsRevision());
  let last = read();
  return () => {
    const was = last;
    last = read();
    return was !== last && !(was && last && typeof was === 'object' && typeof last === 'object' && sameResolvedCrs(was, last));
  };
}

/** Subscribe the frame-change cascade; returns nothing, the service holds it. */
export function wireFrameChange(deps: FrameChangeDeps): void {
  let seen = deps.crsService.crsRevision();
  const gradeMoved = gradeWatch(deps);
  deps.crsService.subscribe((resolved) => {
    deps.onResolved(resolved);
    if (gradeMoved()) deps.cancelFullCloudGrade();
    const rev = deps.crsService.crsRevision();
    if (rev === seen) return;
    seen = rev;
    // The space context is NOT nulled here: its crsRevision stamp refuses a
    // stale export and says why. Without one, Report PDF and Floor plan do nothing.
    deps.endLabRuns?.(); // the revision only grows: the held result cannot be current again
    noteDerivedClassesFrameChanged({
      invalidate: deps.invalidate,
      clearTerrainCache: deps.clearTerrainCache,
      noteStale: deps.noteStale,
      ...(deps.filled ? { filled: deps.filled } : {}),
      ...(deps.frame ? { frame: deps.frame } : {}),
      ...(deps.announce ? { announce: deps.announce } : {}),
      ...(deps.refreshClasses ? { refreshClasses: deps.refreshClasses } : {}),
    });
    // With no derived classes in play nothing above caveats the held result, yet the frame moved under it.
    deps.restate?.();
  });
}

// ── Which held terrain result a notice speaks to ─────────────────────────────
// The Analyse panel keeps a result when another scan becomes active, and a
// whole-scan run reads every visible scan that may be combined, not only the
// active one. A notice about edited or derived classes is true of the held run
// only when the run read the scan those classes belong to. On a run that read
// other scans it would name a cause the run never had, and its advice (re-run
// Classify, Restore then Fill) would act on the wrong scan.

/** What the held result records about the scans it read. */
export interface HeldRunSources {
  /** The scan the result was stamped with, or null when unknown. */
  readonly scanId: string | null;
  /** The loaded scans the run read, or null when the run did not record them. */
  readonly sources: readonly string[] | null;
}

/** The panel surface the notices drive. */
export interface StaleNoticePanel {
  resultRef(): HeldRunSources | null;
  /** `about`: the fact the caveat speaks to, for one set while another scan is active. */
  setStaleNotice(text: string | null, about?: 'classification' | 'frame'): void;
  refreshFeatures(): void;
}

/**
 * Whether the held run read any of `ids`: its own scan, a loaded scan it
 * gathered, or any scan at all when it did not record what it read.
 */
export function heldRunRead(run: HeldRunSources, ids: readonly string[]): boolean {
  if (run.scanId == null || run.sources == null) return true;
  const sources = run.sources;
  return ids.some((id) => id === run.scanId || sources.includes(id));
}

/**
 * After a class edit on scan `id`: caveat the held result when its run read
 * that scan. The Feature candidates follow the active scan's classes whatever
 * the held result is, so they are re-keyed either way.
 */
export function noteClassEditOnPanel(panel: StaleNoticePanel | null | undefined, id: string, message: string): void {
  if (!panel) return;
  const run = panel.resultRef();
  // setStaleNotice re-keys the Feature candidates itself.
  if (!run || heldRunRead(run, [id])) panel.setStaleNotice(message, 'classification');
  else panel.refreshFeatures();
}

/**
 * Whether a class edit on scan `id` ends the Flow Pulse run and Terrain Access
 * route. They live while the terrain result they were built on can be current
 * again, so an edit on a scan that result read ends them, and an edit on a scan
 * it did not read leaves them as they are. A run that did not record what it
 * read is judged as its freshness stamp judges it, by its own scan. With no
 * result held, nothing is kept.
 */
export function classEditEndsLabRuns(panel: Pick<StaleNoticePanel, 'resultRef'> | null | undefined, id: string): boolean {
  const run = panel?.resultRef() ?? null;
  if (!run || run.scanId == null) return true;
  return run.sources == null ? run.scanId === id : heldRunRead(run, [id]);
}

/**
 * After a frame change left the derived classes of `ids` stale: the held
 * result carries the derived-class notice when its run read one of them, and
 * otherwise the plain frame notice, since the frame moved under it all the same.
 */
export function noteFrameChangeOnPanel(panel: StaleNoticePanel | null | undefined, ids: readonly string[], message: string): void {
  if (!panel) return;
  const run = panel.resultRef();
  panel.setStaleNotice(!run || heldRunRead(run, ids) ? message : FRESHNESS_STANDING.frame, 'frame');
}

/**
 * Whether the legend, and the Scan report its filter scopes, are the open
 * stream's. Beside loaded scans both describe the one whose row was pressed or
 * whose classes were computed since the stream opened.
 */
export function legendOnStream(legend: { layerShown(): string | undefined }, streaming: boolean): boolean {
  return streaming && legend.layerShown() === undefined;
}

/** The legend {@link seedStreamLegend} fills. */
export interface StreamLegend {
  getVisibility(): { hiddenCodes(): number[] };
  setClasses(counts: Map<number, number>, sample?: ClassCountSample, pointFormat?: number): void;
  setStreamingMode(on: boolean): void;
  hasClasses(): boolean;
  show(): void;
  applyFilter(hidden: readonly number[]): void;
}

/**
 * Fill the legend from the first node of a stream that reports classes. The
 * classes hidden before it, by a restored view, stay hidden. A COPC declares
 * its point format.
 */
export function seedStreamLegend(legend: StreamLegend, counts: Map<number, number>, pointFormat: number | undefined): void {
  const hidden = legend.getVisibility().hiddenCodes();
  legend.setClasses(counts, undefined, pointFormat);
  legend.setStreamingMode(true); // `setClasses` turns it off
  if (legend.hasClasses()) legend.show();
  if (hidden.length > 0) legend.applyFilter(hidden);
}
