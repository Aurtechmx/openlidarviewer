/**
 * classifyActions.ts
 *
 * The derive actions behind the Classes panel: Auto-classify scan and Fill
 * unclassified. Clear and Restore live in `render/class/classLayer.ts`.
 * Lazy-loaded on first use, so the classifier client and its option
 * builders never enter the startup shell. The host hands in a small deps
 * object; nothing here reaches into module state of the composition root.
 *
 * Every action that replaces the codes goes through the Viewer's recorded edit
 * (`editClassification` / `applyDerivedClassification`), so one Undo brings
 * back exactly the codes held before it.
 */

import { deriveClassificationAsync, isAbortError } from '../render/class/deriveClassificationAsync';
import { classifierOptions } from '../render/class/classifierCues';
import { layerUpFrameFromContext, upVectorOf } from '../geo/frame/layerUpFrame';
import { meshUpOf } from '../model/meshUp';
import { classificationCoverage } from '../render/class/classificationCoverage';
import { autoClassifyRefusal, fillUnclassifiedRefusal, type ClassActionRefusal } from '../render/class/classifyOffer';
import type { DeriveClassificationOptions } from '../render/class/deriveClassification';
import { classificationLabel } from '../render/pointInfo';
import { classCountSampleOf, classDigest } from './classLegendRefresh';
import { classesHandEditedInSession } from '../export/fullResClassGuard';
import { SyncFallbackRefusedError } from '../workers/syncFallbackRefusedError';
import { noteEdit } from '../ui/undoRouter';
import type { Viewer } from '../render/Viewer';
import type { ClassCountSample } from '../ui/ClassLegendPanel';
import type { ClassVisibility } from '../render/class/classVisibility';
import type { CrsService } from '../geo/CrsService';
import { pointCountText } from '../render/class/classifyCopy';

type ViewerCloud = NonNullable<ReturnType<Viewer['getCloud']>>;

/** The Classes-panel surface a failed run writes to. */
export interface ClassifyNoticeSurface {
  setUnavailableNotice(message: string | null): void;
  show(): void;
}

export interface ClassifyActionsDeps {
  readonly viewer: Pick<Viewer, 'getCloud' | 'applyDerivedClassification' | 'classificationEpoch' | 'applyClassVisibility'> & Partial<Pick<Viewer, 'hasStreamingCloud'>>;
  activeId(): string | null;
  readonly crsService: Pick<CrsService, 'crsRevision' | 'context'>;
  toast(message: string): void;
  readonly legend: ClassifyNoticeSurface & {
    setClasses(counts: Map<number, number>, sample?: ClassCountSample, pointFormat?: number): void;
    getVisibility(): ClassVisibility;
    setDerivedProvenance(on: boolean, info?: { confidencePct?: number | null; warnings?: readonly string[]; filled?: boolean }): void;
  };
  /** Re-evaluate what is producible and show the class-edit panel. */
  afterDerive(): void;
}

/**
 * What one applied run came to, for the Classes panel's result card. The
 * counts are of the points the run classified: the whole scan for
 * Auto-classify, only the former class 0 and 1 points for Fill unclassified.
 */
export interface ClassifyResultSummary {
  readonly label: string;
  readonly scanId: string;
  /** The scan's classification epoch right after the codes landed; any later edit moves it. */
  readonly epoch: number;
  /** Fill unclassified: the file's own classes were kept. */
  readonly filled: boolean;
  /** A fill whose kept classes hold hand edits made in the viewer. */
  readonly edited?: boolean;
  /** Points per derived code, most first. */
  readonly counts: ReadonlyArray<{ readonly code: number; readonly count: number }>;
  readonly total: number;
  /** The run's 0..1 ground support, or null when it has none. */
  readonly support: number | null;
  readonly warnings: readonly string[];
  /** The cues that shaped the run, in plain words. */
  readonly notes: readonly string[];
  readonly pointFormat?: number;
}

/** Whether a run is going, and which action on which scan. */
export interface ClassifyStatus {
  readonly running: boolean;
  readonly label?: string;
  readonly scanId?: string;
  /** The classifier phase in progress, and how far through it (0..1) when known. */
  readonly phase?: string;
  readonly fraction?: number;
  /** On the status that ends a run: what it applied. */
  readonly result?: ClassifyResultSummary;
  /** On the status that ends a run: why nothing was applied. */
  readonly note?: string;
}

/**
 * The one run in flight. Auto-classify and Fill unclassified share it: the
 * worker takes one job at a time, and a second derive on the same codes would
 * race the first. The controller's signal reaches the worker, so a run that
 * is stopped also stops computing.
 */
let current: { label: string; scanId: string; abort: AbortController; cancelled: boolean; phase?: string; fraction?: number } | null = null;
const statusListeners = new Set<(status: ClassifyStatus) => void>();

/** The run in flight, if any. */
export function classifyStatus(): ClassifyStatus {
  if (!current) return { running: false };
  const { label, scanId, phase, fraction } = current;
  return { running: true, label, scanId, ...(phase ? { phase } : {}), ...(fraction !== undefined ? { fraction } : {}) };
}

/** Follow run status; returns the unsubscribe. */
export function onClassifyStatus(fn: (status: ClassifyStatus) => void): () => void {
  statusListeners.add(fn);
  return () => { statusListeners.delete(fn); };
}

function setCurrent(next: typeof current, end?: { result?: ClassifyResultSummary; note?: string }): void {
  current = next;
  emitStatus(end);
}

function emitStatus(end?: { result?: ClassifyResultSummary; note?: string }): void {
  const status = classifyStatus();
  const out: ClassifyStatus = !status.running && end
    ? { ...status, ...(end.result ? { result: end.result } : {}), ...(end.note ? { note: end.note } : {}) }
    : status;
  for (const fn of statusListeners) fn(out);
}

/** Record progress on the run in flight; true when it starts a new phase. */
function noteProgress(phase: string, fraction: number | undefined): boolean {
  if (!current) return false;
  const fresh = current.phase !== phase;
  current.phase = phase;
  current.fraction = fraction;
  emitStatus();
  return fresh;
}

/** Stop the run in flight. Nothing is applied. Returns false when none runs. */
export function cancelClassify(): boolean {
  if (!current) return false;
  current.cancelled = true;
  current.abort.abort();
  return true;
}

/** What one derive came to: a result applied, or the note saying why not. */
type DeriveOutcome =
  | { readonly result: Awaited<ReturnType<typeof deriveClassificationAsync>>; readonly summary: ClassifyResultSummary }
  | { readonly note: string };

/**
 * The result card's class counts. For a fill, only the points that were class
 * 0 or 1 before the run are counted, so the card never presents the file's own
 * classes as derived. `kept` must be read before the codes are applied: the
 * Viewer writes them into that same buffer.
 */
function tallyResult(result: Awaited<ReturnType<typeof deriveClassificationAsync>>, kept: ArrayLike<number> | undefined): Map<number, number> {
  const tally = new Map<number, number>();
  if (kept) {
    for (let i = 0; i < result.codes.length; i++) {
      if (kept[i] !== 0 && kept[i] !== 1) continue;
      const c = result.codes[i];
      tally.set(c, (tally.get(c) ?? 0) + 1);
    }
  } else {
    for (const [code, n] of Object.entries(result.counts)) if (n > 0) tally.set(Number(code), n);
  }
  return tally;
}

/** The result card's figures, from the counts {@link tallyResult} took. */
function summarise(
  label: string, scanId: string, epoch: number, result: Awaited<ReturnType<typeof deriveClassificationAsync>>,
  tally: Map<number, number>, filled: boolean, edited: boolean, pointFormat: number | undefined,
): ClassifyResultSummary {
  const counts = [...tally].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count || a.code - b.code);
  return {
    label, scanId, epoch, filled, counts,
    ...(filled && edited ? { edited: true } : {}),
    total: counts.reduce((sum, c) => sum + c.count, 0),
    support: Number.isFinite(result.confidence) ? result.confidence : null,
    warnings: [...result.warnings],
    notes: [...(result.notes ?? [])],
    ...(pointFormat !== undefined ? { pointFormat } : {}),
  };
}

/** The classifier's options for a scan: its CRS, and the up axis the scan is drawn and measured along. */
function optionsFor(d: ClassifyActionsDeps, cloud: ViewerCloud): DeriveClassificationOptions {
  const ctx = d.crsService.context();
  const up = upVectorOf(layerUpFrameFromContext(cloud.sourceFormat, ctx, meshUpOf(cloud)));
  return classifierOptions(cloud, { ...ctx, upAxis: up[2] === 1 ? 'z' : 'y' });
}

/**
 * Shared inner loop for {@link runDeriveClassification} and
 * {@link runFillUnclassified}: run the (possibly off-thread) derive, stop if
 * the active scan, its frame or its classes changed underneath it, then apply
 * the result and refresh the classes legend. Callers stay responsible for their
 * own before/after toast copy and post-apply refreshes, since those differ.
 */
async function performClassificationDerive(
  d: ClassifyActionsDeps,
  cloud: ViewerCloud,
  activeId: string,
  deriveOptions: DeriveClassificationOptions,
  label: string,
  signal: AbortSignal,
  stop: () => void,
): Promise<DeriveOutcome> {
  const deriveCrsRevision = d.crsService.crsRevision();
  const stillCurrent = (): boolean =>
    activeId === d.activeId() && d.viewer.getCloud(activeId) === cloud && d.crsService.crsRevision() === deriveCrsRevision;
  const changed = `${label} · the scan, its coordinate system or its up axis changed while it ran, so nothing was applied. Run it again.`;
  // An Undo, Clear, Restore or lasso while the derive runs moves the epoch; the
  // result would then overwrite classes it never saw.
  const epoch = d.viewer.classificationEpoch(activeId);
  let result: Awaited<ReturnType<typeof deriveClassificationAsync>>;
  try {
    result = await deriveClassificationAsync(
      cloud.positions,
      cloud.pointCount,
      deriveOptions,
      signal,
      undefined,
      // The phase and fraction ride on the run status, which the Classes
      // panel shows under the button and announces once per phase. A run for
      // a scan no longer shown stops instead.
      (phase, fraction) => {
        if (!stillCurrent()) { stop(); return; }
        noteProgress(phase, fraction);
      },
    );
  } catch (err) {
    if (isAbortError(err) && !stillCurrent()) { d.toast(changed); return { note: changed }; }
    throw err;
  }
  if (!stillCurrent()) { d.toast(changed); return { note: changed }; }
  if (d.viewer.classificationEpoch(activeId) !== epoch) {
    const note = `${label} · the classes changed while it ran, so it left them as they are. Run it again.`;
    d.toast(note);
    return { note };
  }
  // A cloud with no usable extent comes back all class 1 and not computed.
  // Applying that would mark the scan derived with nothing derived, and on a
  // Fill it would overwrite the producer classes.
  if (result.gridWidth === 0) {
    const note = `${label} · not run: ${result.warnings[0] ?? 'the classifier could not compute classes for this scan.'}`;
    d.toast(note);
    return { note };
  }
  // The registry id@version rides on the codes; the LAS, XYZ and ASC
  // provenance and the PDF report name it, so the file says it is derived.
  // The support figure rides on the scan's class mark, so the Dataset Story
  // reads the active scan's own figure and Undo takes it back with the codes.
  const support = Number.isFinite(result.confidence) ? result.confidence : undefined;
  const filled = !!deriveOptions.existingClassification;
  const tally = tallyResult(result, deriveOptions.existingClassification);
  // A fill keeps the codes it found. Hand edits still in them (from the class
  // edit history) stay marked as edited, so no export reads them as the
  // producer's classes.
  const keptEdited = filled && cloud.classificationProvenance === 'source' && classesHandEditedInSession(cloud);
  d.viewer.applyDerivedClassification(activeId, result.codes, result.classifier.method, { filled, support, ...(keptEdited ? { edited: true } : {}) });
  noteEdit('classification', activeId);
  // The pre-reduction class counts stay with the legend: they do not describe
  // derived codes, but Restore brings the source codes back and with them that basis.
  // The classifier already counted its final codes; no second pass here.
  const counts = new Map(Object.entries(result.counts).map(([code, n]) => [Number(code), n]));
  d.legend.setClasses(counts, { ...classCountSampleOf(cloud), heldDigest: classDigest(result.codes), scan: activeId }, cloud.metadata?.pointFormat);
  // setClasses hands back an all-visible filter without emitting a change, so
  // the GPU mask is set here, or classes hidden before the run stay hidden.
  d.viewer.applyClassVisibility(d.legend.getVisibility());
  // Surface the run's support figure and caveats in the legend caption, not
  // just a flat "derived" tag, so the user sees WHEN to trust it.
  const confPct = Number.isFinite(result.confidence) ? Math.round(result.confidence * 100) : null;
  // The fill's kept codes held hand edits (this session's, or a file's record of earlier ones).
  const filledEdited = filled && cloud.classMark.edited === true;
  d.legend.setDerivedProvenance(true, { confidencePct: confPct, warnings: result.warnings, filled, ...(filledEdited ? { edited: true } : {}) });
  d.legend.show();
  return { result, summary: summarise(label, activeId, d.viewer.classificationEpoch(activeId), result, tally, filled, filledEdited, cloud.metadata?.pointFormat) };
}

/**
 * Run one derive under the shared controller: refuse while another runs, hand
 * its signal to the worker, and report a failure the same way for both
 * actions. Returns the outcome, or the note for the button.
 */
async function runUnderController(
  d: ClassifyActionsDeps,
  label: string,
  scanId: string,
  derive: (signal: AbortSignal, stop: () => void) => Promise<DeriveOutcome>,
): Promise<DeriveOutcome> {
  const run = { label, scanId, abort: new AbortController(), cancelled: false };
  setCurrent(run);
  let outcome: DeriveOutcome = { note: '' };
  try {
    outcome = await derive(run.abort.signal, () => run.abort.abort());
  } catch (err) {
    if (isAbortError(err) && run.cancelled) {
      const note = `${label} · stopped. Nothing was changed.`;
      d.toast(note);
      outcome = { note };
    } else outcome = { note: reportClassifyFailure(err, d.toast, d.legend, label) ?? '' };
  } finally {
    // The status that ends the run carries what it came to, so the panel
    // shows the result or the reason whichever control started it.
    if (current === run) setCurrent(null, 'note' in outcome ? { note: outcome.note } : { result: outcome.summary });
  }
  return outcome;
}

/** Toast and return why a run cannot start because another is going, or null. */
function busyNote(d: ClassifyActionsDeps, label: string): string | null {
  if (!current) return null;
  const note = current.label === label
    ? `${label} is already running. Wait for it to finish.`
    : `${label} · ${current.label} is already running. Wait for it to finish.`;
  d.toast(note);
  return note;
}

/** The active, fully loaded cloud, or the scan's state for the gates when there is none. */
function activeCloud(d: ClassifyActionsDeps): { id: string | null; cloud: ViewerCloud | null; streaming: boolean } {
  const id = d.activeId();
  const cloud = id ? d.viewer.getCloud(id) ?? null : null;
  // A streaming scan has no active static id, but a scan is plainly open.
  return { id, cloud, streaming: !!id || !!d.viewer.hasStreamingCloud };
}

/** Toast and return a gate's refusal note. */
function refused(d: ClassifyActionsDeps, r: ClassActionRefusal): string {
  d.toast(r.message);
  return r.message;
}

/**
 * Report a rejected Classify or Fill run. Most failures are transient and a
 * toast is the right weight. A {@link SyncFallbackRefusedError} is not: the
 * classifier worker is gone, the cloud is too large to classify safely on the
 * main thread, and nothing was changed. That standing condition also goes to
 * the Classes panel caption, which outlives the toast. An abort is silent: the
 * run was stopped on purpose. Returns the message shown, or null.
 */
export function reportClassifyFailure(
  err: unknown,
  toast: (message: string) => void,
  legend?: ClassifyNoticeSurface,
  label = 'Auto-classify',
): string | null {
  if (err instanceof SyncFallbackRefusedError) {
    toast(`${label} · ${err.userMessage}`);
    legend?.setUnavailableNotice(err.userMessage);
    legend?.show();
    return err.userMessage;
  }
  if (isAbortError(err)) return null;
  const msg = err instanceof Error ? err.message : String(err);
  toast(`${label} · failed: ${msg}`);
  return `${label} · failed: ${msg}`;
}

/** "Ground 54% · Low Vegetation 30% · Building 10%": the result's top three classes. */
function topClasses(summary: ClassifyResultSummary): string {
  const total = summary.total || 1;
  return summary.counts.slice(0, 3)
    .map((c) => `${classificationLabel(c.code, summary.pointFormat)} ${Math.round((c.count / total) * 100)}%`)
    .join(' · ');
}

/**
 * Derive a heuristic classification for the active cloud when it has no
 * producer classes live. Runs the unsupervised classifier OFF the main thread
 * (with a safe fallback), applies the codes, rebuilds the legend, and reports
 * the result with the honest "derived, not survey-grade" caveat. The colour
 * mode stays as the user set it; the Class chip offers the derived classes.
 * Returns the note for the button that ran it when nothing was applied.
 */
export async function runDeriveClassification(d: ClassifyActionsDeps): Promise<string | void> {
  const label = 'Auto-classify';
  const busy = busyNote(d, label);
  if (busy) return busy;
  const target = activeCloud(d);
  // Only derive when there is no producer classification to disturb. A scan that
  // is entirely Created(0)/Unclassified(1) — or carries no classification at all
  // — is fully derivable (this is the v0.4.8 unblock: an all-class-0 file, like a
  // raw photogrammetry export, is functionally unclassified and should classify).
  // A previous whole-scan DERIVE is re-derivable (its heuristic codes aren't
  // producer truth), and so is a scan whose producer classes the user CLEARED:
  // the originals are kept aside and Undo / Restore bring them back. A live
  // producer classification (any ASPRS code ≥ 2) is otherwise left intact,
  // and so is one Fill unclassified kept: those codes are still the producer's.
  // The frame must carry the metre thresholds. The same gate the Process
  // Studio reads (classifyOffer.ts); the refusal is also shown beside the
  // button that ran it.
  const gate = autoClassifyRefusal(target.cloud, { streaming: target.streaming, frame: d.crsService.context() });
  if (gate) return refused(d, gate);
  const { id, cloud } = target;
  if (!id || !cloud) return; // the gate refuses a scan with no resident cloud
  // RGB (when present) sharpens vegetation on photogrammetry, where geometry
  // alone is noisy — a green, locally-smooth canopy isn't mistaken for a roof.
  // The flags keep Withheld points out of the ground surface.
  const deriveOptions: DeriveClassificationOptions = {
    ...(cloud.classificationFlags ? { classificationFlags: cloud.classificationFlags } : {}),
    ...optionsFor(d, cloud),
  };

  d.toast('Auto-classify · deriving ground, vegetation and buildings…');
  const outcome = await runUnderController(d, label, id, (signal, stop) => performClassificationDerive(d, cloud, id, deriveOptions, label, signal, stop));
  if ('note' in outcome) return outcome.note || undefined;
  d.afterDerive();
  // Short, and still labelled derived: the figures, the caveats and the next
  // steps stay on the Classes page, which outlives the toast.
  d.toast(`Auto-classify done (derived, heuristic): ${topClasses(outcome.summary)}. Details are on the Classes page.`);
}

/**
 * Fill ONLY the unclassified points of a partially-classified cloud, preserving
 * every producer class. Where {@link runDeriveClassification} declines a scan
 * that already carries producer classes (≥ 2), this is the deliberate surface
 * for them: it passes the existing classification to the deriver, which derives
 * the class-0/1 gaps and leaves the surveyor's classes untouched. The result is
 * tagged derived (heuristic) overall, because the filled points are guesses.
 */
export async function runFillUnclassified(d: ClassifyActionsDeps): Promise<string | void> {
  const label = 'Fill unclassified';
  const busy = busyNote(d, label);
  if (busy) return busy;
  const target = activeCloud(d);
  // The same gate the Process Studio reads (classifyOffer.ts): file classes of
  // known origin, some points still unclassified, and a frame the metre
  // thresholds hold in.
  const gate = fillUnclassifiedRefusal(target.cloud, { streaming: target.streaming, frame: d.crsService.context() });
  if (gate) return refused(d, gate);
  const { id, cloud } = target;
  if (!id || !cloud) return; // the gate refuses a scan with no resident cloud
  const cov = classificationCoverage(cloud.classification, cloud.pointCount);
  // Preserve the producer classes; RGB (when present) sharpens the filled gaps.
  // The flags keep Withheld points out of the ground surface the gaps rest on.
  const deriveOptions: DeriveClassificationOptions = {
    existingClassification: cloud.classification,
    ...(cloud.classificationFlags ? { classificationFlags: cloud.classificationFlags } : {}),
    ...optionsFor(d, cloud),
  };
  d.toast(`Fill unclassified · deriving ${pointCountText(cov.unclassified)} (producer classes kept)…`);
  const outcome = await runUnderController(d, label, id, (signal, stop) => performClassificationDerive(d, cloud, id, deriveOptions, label, signal, stop));
  if ('note' in outcome) return outcome.note || undefined;
  d.afterDerive();
  const kept = cloud.classMark.edited === true ? "the file's classes kept, with the hand edits made in the viewer" : "the file's own classes kept";
  d.toast(`Fill unclassified done (derived, heuristic): ${pointCountText(outcome.summary.total)} classified, ${kept}. Details are on the Classes page.`);
}
