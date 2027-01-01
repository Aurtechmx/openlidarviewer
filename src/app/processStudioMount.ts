/**
 * processStudioMount.ts — wire the Process Studio panel to live scan state.
 *
 * Keeps two concerns out of the composition root:
 *   1. turning the loose live-scan signals the shell already tracks (kind, point
 *      count, resolved CRS, classification presence, attribute flags) into the
 *      panel's {@link ScanFacts} through the one fail-closed constructor,
 *      {@link deriveScanFacts} — so an unknown signal makes the panel MORE
 *      conservative, never falsely capable; and
 *   2. creating and mounting the panel and handing back one `refresh()` the
 *      caller invokes on any scan change.
 *
 * The composition root hands in the live objects it holds (`viewer`, the scan
 * service, `crsService`, the class legend) through {@link ProcessStudioShell};
 * every read off them, and the fail-closed default behind it, is written here.
 * Structural types keep this module free of three.js and the GPU, so it stays
 * Node-testable: a `null` signal set is the no-scan empty state, and a throwing
 * signal read is caught and treated as no-scan rather than propagating into a
 * scan-change handler.
 *
 * The same refresh also carries the TOOL PREFLIGHT — what limits each tool and
 * what would lift it — and routes the remediation a user picks to a real app
 * action. The model, its input builder and its action bindings ride ONE lazy
 * chunk (`toolPreflightRuntime`), pulled on the first refresh with a scan to
 * reason about; until it lands the panel simply offers nothing. The verdicts
 * stay the model's: nothing here decides.
 */

import { meshUpOf, type MeshUpSource } from '../model/meshUp';
import { classifyLoadError, reportChunkFailure } from './staleChunkReload';
import { ProcessStudioPanel, type ProcessStudioPanelOptions } from '../ui/ProcessStudioPanel';
import { deriveScanFacts } from '../process/scanFacts';
import type { RawScanSignals } from '../process/scanFacts';
import type { ScanFacts, ProductId, ClassActionGates, SpacingWithheld } from '../process/ProcessPlan';
import type { CrsInfo } from '../io/crs';
import { datasetIdentity, type DatasetIdentity } from '../geo/CrsService';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import type { MeasurementKind } from '../render/measure/types';
import type { PreflightActionId, PreflightInput, ToolId } from '../process/toolPreflight';
// TYPE-ONLY, all three: the preflight model, its live-input builder and its
// action bindings ride one lazy chunk, reached through `loadToolPreflight()`.
// A value import here would put the whole model back in the startup shell.
import type { PreflightLiveReads } from './toolPreflightInput';
import type { PreflightActionHost } from './preflightActions';
import type { PreflightActionRunner, PreflightView } from './toolPreflightRuntime';
import { loadToolPreflight } from '../lazyChunks';
import { isLinearUnitKnown } from '../geo/CoordinateTypes';
import { mercatorGridOfCrs } from '../geo/CrsValidation';
import { medianNeighbourSpacing } from '../terrain/objectMetrics';
import { isWithheld, withheldCount } from '../science/withheldPolicy';
import { spacingInHorizontalUnits } from '../units/units';
import { resolveLayerUpFrame, spatialUpAxisOf } from '../geo/frame/layerUpFrame';
import type { SourceFormat } from '../io/sniffFormat';
import { truncationOf } from '../io/truncation';
import { classCodesAutoTrustGround } from '../terrain/ground/groundTrust';
import { producerClassesEditedInViewer } from '../export/fullResClassGuard';
import { autoClassifyRefusal, fillUnclassifiedRefusal } from '../render/class/classifyOffer';
import { classCountsOf, legendProvenance } from './classLegendRefresh';

/** LAS standard classification code the panel keys building on. */
const CLASS_BUILDING = 6;

/**
 * Granular reads of the live shell the composition root already holds. Each is
 * a plain getter so this stays Node-testable with fakes and never touches the
 * viewer or GPU directly.
 */
export interface LiveScanAccessors {
  /**
   * True when a streaming source is MOUNTED, whatever it can say about its size.
   * This, not a point total, is what makes the active scan a streaming one: a
   * 3D Tiles tileset states no total (its per-tile figures are decode-admission
   * estimates, so summing them would report a measurement that does not exist),
   * and reading that absence as "no scan" hid a scan that is drawn, pickable
   * and measurable from the capability model. False while a loaded scan is
   * active beside the stream: that scan is the one described.
   */
  hasStreamingSource(): boolean;
  /**
   * The streaming source's SOURCE point total, or null/undefined when the
   * format states none. Never consulted to decide whether a scan is present.
   */
  getStreamingPointCount(): number | null | undefined;
  /** Point count of the active static cloud; null/undefined when none is loaded. */
  getActivePointCount(): number | null | undefined;
  /**
   * The stride the loader applied to the active static cloud, or null.
   *
   * A large file is loaded as a display SAMPLE (`chooseLoadMode` -> 'stride'),
   * and every fact derived from the resident points then describes that sample,
   * not the file. Without this the panel reported a strided scan as full
   * coverage and, if the sample happened to carry no class 0/1, a full
   * classification too — a readiness verdict reached from a fraction of the
   * data.
   */
  getActiveLoadStride?(): number | null;
  /** The resolved CRS (override applied), or null when unknown — never assumed. */
  getResolvedCrs(): CrsInfo | ResolvedCrs | null | undefined;
  /** Classification codes currently present on the active scan (empty when none). */
  getPresentClassCodes(): readonly number[];
  /**
   * Streaming only: whether the source declares a classification channel.
   * Omitted when not known; the checks then wait for class codes.
   */
  getStreamingHasClassChannel?(): boolean | undefined;
  /** True when the present classification was DERIVED by OLV (heuristic), not
   *  carried by the producer. Distinguishes trusted vs derived ground/buildings. */
  getClassificationDerived(): boolean;
  /** True when the source classes were cleared in the viewer. */
  getClassificationCleared?(): boolean;
  /** Source codes of unknown origin: an earlier build changed them, not known how. Never read as producer classes. */
  getClassificationOriginUnknown?(): boolean;
  /** The producer's classes, edited by hand in the viewer (this session or an earlier one). Never trusted as producer classes. */
  getClassificationHandEdited?(): boolean;
  /** With derived classes: Fill unclassified made them and kept the file's other classes (`filledEdited` when those hold hand edits). */
  getClassificationFilled?(): 'filled' | 'filledEdited' | null;
  /**
   * What Fill unclassified and Auto-classify answer for the active scan, from
   * their own gates on the live cloud. Omitted: the capability model falls
   * back to what the provenance alone settles.
   */
  getClassActions?(): ClassActionGates | null | undefined;
  /**
   * The active STATIC cloud's raw positions (local, source units) and the point
   * total its header declared, for the one cheap probe this module runs: median
   * nearest-neighbour spacing. Optional, and null when no static cloud is
   * loaded; either absence simply leaves `medianSpacing` unstated, which the QA
   * cloud-quality check reads as review ("not measured yet"), never a figure.
   * `upAxis` is the layer's resolved up axis: heights in another unit than the
   * grid are rescaled only along a resolved Z. `classificationFlags` lets the
   * probe leave Withheld points out, as the analysis tools do.
   */
  getActiveCloudData?():
    | { readonly positions: Float32Array; readonly declaredPointCount?: number | null; readonly truncated?: boolean; readonly readPointCount?: number; readonly upAxis?: ReturnType<typeof spatialUpAxisOf>; readonly classificationFlags?: Uint8Array }
    | null
    | undefined;
}

/**
 * Per-buffer memo of the spacing probe, in SOURCE units. A cloud's positions
 * buffer is immutable once loaded, so one probe per buffer is exact for its
 * life; the metre conversion stays OUTSIDE the memo so a later CRS override
 * re-scales the same measurement instead of re-probing (or worse, keeping the
 * old unit). WeakMap, so a closed scan's entry goes with its buffer.
 */
const spacingProbeCache = new WeakMap<Float32Array, number>();

/** Withheld count per flags channel. A cloud's flags are never written after decode. */
const withheldCountCache = new WeakMap<Uint8Array, number>();

/**
 * Memo of the probe over the points that are not Withheld, keyed on the
 * positions buffer and checked against the flags channel, total and height
 * scale it was taken with, so a different flags channel on the same buffer
 * probes again.
 */
const keptSpacingCache = new WeakMap<Float32Array, { flags: Uint8Array; total: number; zScale: number; value: number }>();

/**
 * The probe over the points that are not Withheld. The √(P/N) correction needs
 * the kept count of the whole file, N_kept. With every record loaded that is
 * the kept count held. When the loaded points are a sample of a larger file
 * (or a truncated file's records read) only the sample's flags are known, so
 * N_kept is estimated as the file's count × the share of loaded points kept.
 */
function keptSpacingSourceUnits(
  xyz: Float32Array, flags: Uint8Array, excluded: number, total: number | null | undefined, zScale: number,
): { value: number; withheld: SpacingWithheld } {
  const n = Math.floor(xyz.length / 3);
  const kept = n - excluded;
  const fileTotal = total != null && Number.isFinite(total) && total > n ? Math.floor(total) : n;
  const keptTotal = fileTotal > n ? Math.round((fileTotal * kept) / n) : kept;
  const withheld = { excluded, loaded: n, scaled: fileTotal > n };
  const hit = keptSpacingCache.get(xyz);
  if (hit && hit.flags === flags && hit.total === keptTotal && hit.zScale === zScale) return { value: hit.value, withheld };
  // The same strided probe as `medianNeighbourSpacing`, taken over the kept points.
  const stride = Math.max(1, Math.floor(kept / Math.max(1, Math.min(kept, 2000))));
  const probe: number[] = [];
  for (let i = 0, k = 0; kept >= 4 && i < n; i++) {
    if (isWithheld(flags[i])) continue;
    if (k++ % stride === 0) probe.push(xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2] * zScale);
  }
  const value = probe.length > 0 && Number.isFinite(zScale) && zScale > 0
    ? medianNeighbourSpacing(probe, { probeSamples: probe.length / 3, sourcePointCount: keptTotal })
    : 0;
  keptSpacingCache.set(xyz, { flags, total: keptTotal, zScale, value });
  return { value, withheld };
}

/** The memoised probe. Loaded positions can be a uniform display sample of the
 *  file, so the header's declared total feeds the estimator's √(P/N) density
 *  correction and the figure describes the SCAN, not the sample. A truncated
 *  file's records read replace that total: the rest were never in the file. `zScale`
 *  puts heights held in another unit into the horizontal unit first. */
function probedSpacingSourceUnits(data: {
  readonly positions: Float32Array;
  readonly declaredPointCount?: number | null;
  readonly readPointCount?: number;
  readonly classificationFlags?: Uint8Array;
}, zScale = 1): { value: number; withheld?: SpacingWithheld } {
  const xyz = data.positions;
  const total = data.readPointCount ?? data.declaredPointCount;
  // Withheld points are left out (withheldPolicy.ts). A flags channel that does
  // not line up with the points describes other points and is not read.
  const flags = data.classificationFlags?.length === Math.floor(xyz.length / 3) ? data.classificationFlags : undefined;
  let excluded = 0;
  if (flags) {
    const known = withheldCountCache.get(flags);
    excluded = known ?? withheldCount(flags);
    if (known === undefined) withheldCountCache.set(flags, excluded);
  }
  if (flags && excluded > 0) return keptSpacingSourceUnits(xyz, flags, excluded, total, zScale);
  if (zScale !== 1) return { value: spacingInHorizontalUnits(xyz, total, zScale, medianNeighbourSpacing) };
  const hit = spacingProbeCache.get(xyz);
  if (hit !== undefined) return { value: hit };
  const value = medianNeighbourSpacing(xyz, {
    sourcePointCount: total ?? undefined,
  });
  spacingProbeCache.set(xyz, value);
  return { value };
}

/**
 * Build the loose signal set from live accessors, fail-closed. A streaming
 * source wins over a static cloud (it is the active scan when mounted). Returns
 * null when nothing is loaded. Classification presence starts at the `partial`
 * floor whenever any class code is present, rises to `full` only when a STATIC
 * cloud's producer classification leaves no point in class 0 (never classified)
 * or class 1 (unclassified), so every point carries a real class, and ground
 * / building trust follows only from the actual class-2 / class-6 codes. A
 * streaming legend tallies decoded nodes only, and a derived classification is
 * a heuristic, so neither can prove fullness; both stay at `partial`.
 *
 * PRESENCE AND SIZE ARE SEPARATE. Whether a scan is loaded comes from the
 * mounted source; how many points it has comes from the format. A format that
 * states no total contributes no `pointCount`, and the signal set carries that
 * absence rather than a stand-in figure.
 */
export function signalsFromLive(a: LiveScanAccessors): RawScanSignals | null {
  const isStreaming = a.hasStreamingSource();
  const streamPts = isStreaming ? a.getStreamingPointCount() : null;
  const staticPts = a.getActivePointCount();
  if (!isStreaming && staticPts == null) return null;
  const codes = a.getPresentClassCodes();
  const hasClasses = codes.length > 0;
  // Provenance: a classification OLV derived is `derived` (heuristic); one the
  // producer carried is `producer` (trusted), and `manual` once it was edited
  // by hand in the viewer. This keeps OLV-derived or hand-set class-2 from
  // reading as surveyed ground in the capability model.
  const classificationProvenance = !hasClasses
    ? 'none'
    : a.getClassificationCleared?.() ? 'cleared' : a.getClassificationDerived() ? 'derived' : a.getClassificationOriginUnknown?.() ? 'unknown' : a.getClassificationHandEdited?.() ? 'manual' : 'producer';
  // Presence: `full` needs a static cloud, a producer classification and no
  // class 0 / class 1 in the legend, i.e. every loaded point carries a real
  // class. Anything weaker stays at the `partial` floor as before.
  // A strided load, or a resident count below the file's declared total, means
  // every fact below describes a display SAMPLE. `Coverage` already carries
  // 'sampled' and the QA + capability layers already act on it; only this
  // producer was missing, so a sampled scan arrived as the 'full' default.
  // Guarded: the data read is allowed to throw (a buffer released mid-refresh),
  // and an unstated total must degrade to "cannot tell", never lose the scan.
  let declaredTotal: number | null = null;
  let truncated = false;
  try {
    const data = a.getActiveCloudData?.();
    declaredTotal = data?.declaredPointCount ?? null;
    truncated = data?.truncated === true;
  } catch {
    declaredTotal = null;
  }
  const stride = a.getActiveLoadStride?.() ?? null;
  const sampled = !isStreaming
    && ((stride != null && stride > 1)
      || (declaredTotal != null && staticPts != null && declaredTotal > staticPts));
  const classification = !hasClasses
    ? 'none'
    : classificationProvenance === 'producer' &&
        !isStreaming &&
        // A sample that happens to contain no class 0/1 says nothing about the
        // points it skipped, so it cannot establish a full classification.
        !sampled &&
        !codes.includes(0) &&
        !codes.includes(1)
      ? 'full'
      : 'partial';
  const crs = a.getResolvedCrs() ?? null;
  let classActions: ClassActionGates | null | undefined;
  try {
    classActions = a.getClassActions?.();
  } catch {
    classActions = undefined;
  }
  // Median spacing, in METRES: the memoised probe over the static cloud's
  // positions, scaled by the resolved unit. Withheld (leaving the QA check at
  // its honest "not measured" review) for a streaming scan, an absent data
  // read, an unknown linear unit, a Mercator grid, or a probe that measured nothing. A throwing
  // read also withholds it rather than costing the whole signal set.
  let medianSpacing: number | undefined;
  let spacingPointsRead: number | undefined;
  let spacingWithheld: SpacingWithheld | undefined;
  if (!isStreaming && crs != null && isLinearUnitKnown(crs) && mercatorGridOfCrs(crs) === null) {
    try {
      const data = a.getActiveCloudData?.();
      const u2m = crs.linearUnitToMetres;
      if (data != null && Number.isFinite(u2m) && u2m > 0) {
        // Heights in another unit than the grid are put in the grid's unit first,
        // along Z only: with no resolved Z up the third axis may not be height.
        const vu = crs.verticalUnitToMetres;
        const zScale = data.upAxis === 'z' && vu != null && Number.isFinite(vu) && vu > 0 ? vu / u2m : 1;
        const probed = probedSpacingSourceUnits(data, Math.abs(zScale - 1) < 1e-12 ? 1 : zScale);
        const spacing = probed.value * u2m;
        if (Number.isFinite(spacing) && spacing > 0) {
          medianSpacing = spacing;
          spacingWithheld = probed.withheld;
          if (data.truncated === true && data.readPointCount != null) spacingPointsRead = data.readPointCount;
        }
      }
    } catch {
      medianSpacing = undefined;
    }
  }
  const pointCount = isStreaming ? streamPts : staticPts;
  const classesFilled = a.getClassificationFilled?.() ?? null;
  // A stream whose source has no classification channel never sends class codes.
  const classChannel = isStreaming ? a.getStreamingHasClassChannel?.() : undefined;
  return {
    kind: isStreaming ? 'streaming' : 'static',
    // Streaming keeps its own default ('resident-only'); a static sample is
    // named here rather than falling through to 'full'.
    // A truncated file is partial: the records past the cut were never read.
    ...(!isStreaming && truncated ? { coverage: 'partial' as const } : sampled ? { coverage: 'sampled' as const } : {}),
    // Omitted, not zeroed, when the source states no total: `RawScanSignals`
    // leaves `pointCount` optional precisely so an unstated size stays unstated.
    ...(pointCount == null ? {} : { pointCount }),
    crs,
    classification,
    classificationProvenance,
    ...(classificationProvenance === 'derived' && classesFilled ? { classesFilled } : {}),
    ...(medianSpacing === undefined ? {} : { medianSpacing }),
    ...(spacingPointsRead === undefined ? {} : { spacingPointsRead }),
    ...(spacingWithheld === undefined ? {} : { spacingWithheld }),
    ...(classActions ? { classActions } : {}),
    // The run's own AUTO trust rule: every ground candidate is class 2.
    groundClassified: classCodesAutoTrustGround(codes),
    hasBuildingClass: codes.includes(CLASS_BUILDING),
    ...(classChannel === undefined ? {} : { streamHasClassChannel: classChannel }),
  };
}

export interface ProcessStudioDeps {
  /** Live signals for the active scan, or null when none is loaded. */
  getSignals(): RawScanSignals | null | undefined;
  /**
   * Live reads for the tool preflight. Omitted ⇒ the panel renders no preflight
   * and offers no remediation, which is "nothing to say", never "all ready".
   */
  preflight?: PreflightLiveReads;
  /** What the app can do about a remediation. Omitted ⇒ every action is guidance. */
  actions?: PreflightActionHost;
  /**
   * True while the last terrain run was made on a scan other than the active
   * one. Its products then read as not made, and read as made again once
   * that scan is active. Omitted ⇒ never.
   */
  runIsForOtherScan?(): boolean;
  /**
   * True while the last terrain run is out of date: another scan is active, or
   * its classes, coordinate system or clip box changed. Its exports wait for a
   * new run, so the panel's rows read its products as not made until it is
   * current again. The state keeps them (see {@link ProcessStudioState.produced}).
   * Omitted ⇒ never.
   */
  runIsStale?(): boolean;
  /**
   * Why the last terrain run on this scan drew no contour lines, or null when
   * it drew some or none is held. The Contours row shows it after such a run.
   */
  runNoContourReason?(): string | null;
  /** Opens Repeat analysis, and why it cannot be opened. Absent: the panel does not list it. */
  repeat?: ProcessStudioPanelOptions['repeat'];
}

/**
 * Resolve the active scan's facts from the live signals. Returns null when no
 * scan is loaded or the signal read throws — the panel renders its empty state.
 */
export function resolveActiveScanFacts(deps: ProcessStudioDeps): ScanFacts | null {
  let raw: RawScanSignals | null | undefined;
  try {
    raw = deps.getSignals();
  } catch {
    return null;
  }
  return raw ? deriveScanFacts(raw) : null;
}

/**
 * The products a terrain run made: the DTM, and the contours only when lines
 * were drawn. A run whose interval crosses no level made no contours, and the
 * Products list must not say it did.
 */
export function productsMadeByRun(result: { readonly model: { readonly features: { readonly length: number } } }): ProductId[] {
  return result.model.features.length > 0 ? ['dtm', 'contours'] : ['dtm'];
}

export interface MountedProcessStudio {
  readonly panel: ProcessStudioPanel;
  /** Re-read live signals and repaint. Safe to call on every scan change. */
  refresh(): void;
  /**
   * Repaint when the streamed class codes differ from the ones seen at the
   * last call, so the checks follow classes that stream in after the scan
   * opened. A repeat of the same codes costs one sort and no repaint.
   */
  refreshOnClassCodes(codes: readonly number[]): void;
  /** Mark products as generated (e.g. DTM + contours after an analysis run). */
  markProduced(ids: readonly ProductId[]): void;
  /** Clear the produced set (e.g. on scan change) so a new scan starts un-produced. */
  clearProduced(): void;
  /**
   * The active scan's facts as this studio evaluates them, or null when no
   * signal is available. The contour export permit reads its capability
   * verdicts from these same facts, so the panel and the file agree.
   */
  facts(): ScanFacts | null;
  /** What the panel last rendered, for views that read the same verdicts. */
  state(): ProcessStudioState;
  /** Called after every repaint; returns the unsubscribe. */
  subscribe(fn: () => void): () => void;
  /** True when the app can carry out this remediation. */
  canRemediate(action: PreflightActionId, tool: ToolId): boolean;
  /** Carry out a remediation the user chose. */
  remediate(action: PreflightActionId, tool: ToolId): void;
}

/** The inputs of the last render: facts, preflight and the produced set. */
export interface ProcessStudioState {
  readonly facts: ScanFacts | null;
  readonly view: PreflightView | undefined;
  /**
   * What the last run made, empty while it belongs to another scan. Unlike the
   * panel's own rows, a stale run on this scan keeps its products here.
   */
  readonly produced: ReadonlySet<ProductId>;
}

const sameIds = (a: ReadonlySet<ProductId>, b: ReadonlySet<ProductId>): boolean => a.size === b.size && [...a].every((id) => b.has(id));

/**
 * Create the panel and return it plus a `refresh()` bound to `deps`.
 *
 * The preflight model arrives asynchronously (its chunk is pulled on the first
 * refresh that has live reads to give it) and the panel repaints when it lands.
 * Until then the panel renders the products from the single-scan service alone,
 * with no remediation offered — never a more permissive verdict.
 */
export function createProcessStudio(deps: ProcessStudioDeps): MountedProcessStudio {
  /** The lazy module, once it has landed. */
  let runtime: Awaited<ReturnType<typeof loadToolPreflight>> | null = null;
  let runner: PreflightActionRunner | null = null;
  let loading: Promise<void> | null = null;
  const canRemediate = (action: PreflightActionId, tool: ToolId): boolean => runner?.canRun(action, tool) === true;
  const remediate = (action: PreflightActionId, tool: ToolId): void => { runner?.run(action, tool); };
  const panel = new ProcessStudioPanel({ canRemediate, onRemediate: remediate, ...(deps.repeat ? { repeat: deps.repeat } : {}) });
  let last: ProcessStudioState = { facts: null, view: undefined, produced: new Set() };
  const listeners = new Set<() => void>();
  const notify = (): void => { for (const fn of listeners) fn(); };

  /**
   * Single-flight load of the preflight chunk, repainting once it is in. A
   * failed load (a stale chunk after a redeploy is the known case) leaves the
   * panel exactly as it is — no verdict, no remediation — and lets a later
   * refresh try again, rather than rejecting into an unhandled promise.
   */
  let preflightFailureSaid = false;
  function ensureRuntime(): void {
    if (runtime || loading || !deps.preflight) return;
    loading = loadToolPreflight()
      .then((module) => {
        runtime = module;
        runner = module.createPreflightActionRunner(deps.actions ?? {});
        loading = null;
        repaint();
      })
      .catch((err: unknown) => {
        loading = null;
        // Every repaint tries again, and one failure is said once.
        if (!preflightFailureSaid && classifyLoadError(err) === 'stale-chunk') {
          preflightFailureSaid = true;
          reportChunkFailure('The Process Studio fix-it actions');
        }
      });
  }

  const preflight = (): PreflightView | undefined => {
    ensureRuntime();
    return runtime && deps.preflight ? runtime.preflightView(deps.preflight) : undefined;
  };
  /** What the last run made. Kept across a switch to another scan, dropped on close. */
  let made: ReadonlySet<ProductId> = new Set();
  /** Whether the last run is held but not current: it belongs to another scan, or its exports wait for a new run. */
  const runAside = (): boolean => deps.runIsForOtherScan?.() === true || deps.runIsStale?.() === true;
  /** The products this panel shows: none while the last run belongs to another scan or is out of date. */
  const shown = (): ReadonlySet<ProductId> => (runAside() ? new Set() : made);
  /**
   * The products {@link MountedProcessStudio.state} reports: none only while the
   * run belongs to another scan. A stale run on this scan keeps them, so the
   * Analyse home can still cap its rows by that run's verdict.
   */
  const held = (): ReadonlySet<ProductId> => (deps.runIsForOtherScan?.() === true ? new Set() : made);
  /** The run's no-lines reason, read where the Analyse home reads it. */
  const noLines = (): string | null => (runAside() ? null : deps.runNoContourReason?.() ?? null);
  let lastShown: ReadonlySet<ProductId> = new Set();
  let lastNoLines: string | null = null;
  /** The class codes the last {@link MountedProcessStudio.refreshOnClassCodes} repainted for; any other repaint clears it. */
  let classKey: string | null = null;
  function repaint(): void {
    classKey = null;
    const facts = resolveActiveScanFacts(deps);
    const view = preflight();
    if (!facts) made = new Set();
    const produced = shown();
    const reason = noLines();
    if (!sameIds(produced, lastShown) || reason !== lastNoLines) panel.setProduced(produced, reason);
    lastShown = produced;
    lastNoLines = reason;
    panel.update(facts, view);
    last = { facts, view, produced: held() };
    notify();
  }
  function setProduced(ids: readonly ProductId[]): void {
    made = new Set(ids);
    lastShown = shown();
    lastNoLines = noLines();
    panel.setProduced(lastShown, lastNoLines);
    // Facts read again, so checks shown beside the run's result describe the
    // scan as it is now: a streamed scan's class codes arrive after it opens.
    const facts = resolveActiveScanFacts(deps);
    if (facts) {
      const view = preflight();
      panel.update(facts, view);
      last = { facts, view, produced: held() };
    } else last = { ...last, produced: held() };
    notify();
  }
  panel.update(null);
  // Start hidden: the shell reveals it on scan load (like the class legend) and
  // hides it on scan close, so the boot shell never shows an empty studio.
  panel.hide();
  return {
    panel,
    refresh() {
      repaint();
    },
    refreshOnClassCodes(codes) {
      const key = [...codes].sort((a, b) => a - b).join(',');
      if (key === classKey) return;
      repaint();
      classKey = key;
    },
    markProduced: setProduced,
    clearProduced: () => setProduced([]),
    facts: () => resolveActiveScanFacts(deps),
    state: () => last,
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    canRemediate,
    remediate,
  };
}

/**
 * The live viewer reads the studio and the preflight need, typed structurally so
 * this module never imports the Viewer (and stays Node-testable with a fake).
 */
export interface StudioViewer {
  /**
   * The mounted streaming source, or null for a static / empty scene. Its
   * PRESENCE is what says a streaming scan is loaded; `sourcePointCount` is
   * null for a format that states no total and is never read as an answer to
   * that question.
   */
  readonly streamingCloud: { readonly sourcePointCount: number | null; readonly kind?: string; availableColorModes?(): readonly string[] } | null;
  /** Every loaded static layer's id. */
  clouds(): readonly string[];
  getCloud(id: string):
    | {
        readonly name: string;
        readonly pointCount: number;
        readonly metadata?: { readonly crs?: CrsInfo | null };
      }
    | undefined;
  /** The measure controller — the scene's shared-datum authority. */
  readonly measure: { readonly datumResolved: boolean; setKind(kind: MeasurementKind): void };
  setMeasureMode(on: boolean): void;
}

/**
 * The shell objects the studio and the tool preflight read. Assembling them here
 * rather than in the composition root keeps every live read — and the fail-closed
 * choice behind it — next to the model it feeds.
 */
export interface ProcessStudioShell {
  getViewer(): StudioViewer;
  /**
   * The active STATIC cloud, or null when none is loaded. `positions` and
   * `declaredPointCount` are structurally optional (a fake without them reads
   * as "no data", so spacing stays unstated); the live cloud carries both.
   */
  getActiveCloud():
    | {
        readonly pointCount: number;
        readonly positions?: Float32Array;
        readonly declaredPointCount?: number;
        readonly sourceFormat?: SourceFormat;
        readonly classificationProvenance?: string;
        readonly classification?: ArrayLike<number> | null;
        readonly classificationFlags?: Uint8Array;
        readonly classMark?: { readonly originUnknown?: boolean; readonly edited?: boolean; readonly filled?: boolean };
        readonly metadata?: { readonly truncation?: { readonly read: number; readonly declared: number } };
  /** Loader stride; > 1 means the resident points are a display sample. */
  readonly loadStride?: number;
      }
    | null
    | undefined;
  /** The active scan's id (streaming-aware), so companion layers exclude it. */
  getActiveLayerId(): string | null;
  /** The CRS service: the active scan's resolved CRS and its spatial context. */
  crsService: {
    current(): CrsInfo | ResolvedCrs | null;
    context(): PreflightInput['spatial'];
  };
  /** The classification legend — which class codes are present, and their origin. */
  classLegend: {
    presentCodes(): readonly number[];
    classificationIsDerived(): boolean;
    /** The legend's provenance word: `filled` and `filledEdited` mark Fill unclassified. */
    classesProvenance?(): string;
  };
  /** Resolve a NON-active layer's CRS the way the Inspector shows it (override applied). */
  resolveLayerCrs(name: string, detected: CrsInfo | null | undefined, identity?: DatasetIdentity): CrsInfo | ResolvedCrs | null;
  /** Isolate one layer (the `solo-active-layer` remediation). */
  soloLayer(id: string): void;
  soloAvailable?(): boolean;
  /** Derive classes for the active scan (the `classify-scan` remediation). */
  classifyScan(): void;
  /** Reveal the coordinate-system control (the `set-coordinate-system` remediation). */
  focusCrs(): void;
  /** Reveal the layer list (the `inspect-layer-crs` remediation). */
  focusLayers(): void;
  /** Open the add-a-dataset file picker (the `load-second-scan` remediation). */
  addDataset(): void;
  /** True while the last terrain run was made on a scan other than the active one. */
  runIsForOtherScan?(): boolean;
  /** True while the last terrain run is out of date (see {@link ProcessStudioDeps.runIsStale}). */
  runIsStale?(): boolean;
  /** Why the last terrain run on this scan drew no contour lines, or null. */
  runNoContourReason?(): string | null;
  /** Open Repeat analysis. Absent: the studio does not list it. */
  repeatAnalysis?(): void;
}

/** Why Repeat analysis cannot start on what is open, or null. */
export function repeatAnalysisRefusal(viewer: { readonly streamingCloud: { readonly kind?: string } | null; clouds(): readonly string[] }): string | null {
  if (viewer.streamingCloud?.kind !== 'copc') return 'Repeat analysis reads a COPC scan. Open the COPC file the area receipt was made from.';
  return viewer.clouds().length > 0 ? 'Another scan is open beside the COPC scan. Close it, then repeat the analysis.' : null;
}

/**
 * Every loaded layer except the active one, as loose signals. Each carries only
 * what a cheap read establishes — its kind, its point count and its resolved
 * CRS. Classification is deliberately NOT walked (a full per-point scan per
 * layer, per refresh), so a companion reads as unclassified: the capability
 * model's two-scan products do not consult it, and every other product reads
 * `scans[0]`, the active scan, whose facts are complete.
 */
function companionSignals(shell: ProcessStudioShell): readonly RawScanSignals[] {
  const viewer = shell.getViewer();
  const activeId = shell.getActiveLayerId();
  const out: RawScanSignals[] = [];
  for (const id of viewer.clouds()) {
    if (id === activeId) continue;
    const cloud = viewer.getCloud(id);
    if (!cloud) continue;
    out.push({
      kind: 'static',
      pointCount: cloud.pointCount,
      crs: shell.resolveLayerCrs(cloud.name, cloud.metadata?.crs, datasetIdentity(cloud)),
    });
  }
  return out;
}

/**
 * Create the Process Studio and its tool preflight from the live shell — the
 * one call the composition root makes. It describes the scan of the CRS
 * service, which terrain runs and class actions read too: the active loaded
 * scan while one is open, else the stream.
 */
export function createProcessStudioFromShell(shell: ProcessStudioShell): MountedProcessStudio {
  // A stream open beside the scan has the class legend, so the scan's classes
  // are read from the scan itself.
  const legend = (): ProcessStudioShell['classLegend'] => {
    const cloud = shell.getViewer().streamingCloud ? shell.getActiveCloud() : null;
    return cloud ? {
      presentCodes: () => [...classCountsOf(cloud.classification ?? []).keys()].sort((a, b) => a - b),
      classificationIsDerived: () => cloud.classificationProvenance === 'derived',
      classesProvenance: () => legendProvenance(cloud) ?? 'source',
    } : shell.classLegend;
  };
  const accessors: LiveScanAccessors = {
    hasStreamingSource: () => !shell.getActiveCloud() && shell.getViewer().streamingCloud != null,
    getStreamingPointCount: () => shell.getViewer().streamingCloud?.sourcePointCount ?? null,
    getActivePointCount: () => shell.getActiveCloud()?.pointCount ?? null,
    getActiveLoadStride: () => shell.getActiveCloud()?.loadStride ?? null,
    // Resolved CRS (override applied), not raw metadata — Studio agrees with the Inspector (C7).
    getResolvedCrs: () => shell.crsService.current(),
    getPresentClassCodes: () => legend().presentCodes(),
    getStreamingHasClassChannel: () => shell.getViewer().streamingCloud?.availableColorModes?.().includes('classification'),
    getClassificationDerived: () => legend().classificationIsDerived(),
    getClassificationCleared: () => shell.getActiveCloud()?.classificationProvenance === 'cleared',
    getClassificationOriginUnknown: () => shell.getActiveCloud()?.classificationProvenance === 'source' && shell.getActiveCloud()?.classMark?.originUnknown === true,
    getClassificationHandEdited: () => producerClassesEditedInViewer(shell.getActiveCloud()),
    getClassificationFilled: () => {
      const p = legend().classesProvenance?.();
      return p === 'filled' || p === 'filledEdited' ? p : null;
    },
    // The class actions' own gates on the cloud they would run on, so a step
    // never reads ready where its action refuses.
    getClassActions: () => {
      const cloud = shell.getActiveCloud() ?? null;
      const ctx = { streaming: shell.getActiveLayerId() != null || shell.getViewer().streamingCloud != null, frame: shell.crsService.context() };
      return { fill: fillUnclassifiedRefusal(cloud, ctx), auto: autoClassifyRefusal(cloud, ctx) };
    },
    // The spacing probe's input: the active static cloud's own buffer and its
    // header-declared total. A cloud without positions (or no cloud) is "no
    // data", and the spacing signal stays unstated.
    getActiveCloudData: () => {
      const cloud = shell.getActiveCloud();
      if (!cloud?.positions) return null;
      const upAxis = cloud.sourceFormat ? spatialUpAxisOf(resolveLayerUpFrame({ format: cloud.sourceFormat, crs: shell.crsService.current(), ...meshUpOf(cloud as MeshUpSource) })) : 'unknown';
      const cut = truncationOf(cloud);
      return { positions: cloud.positions, declaredPointCount: cloud.declaredPointCount ?? null, truncated: cut !== null, ...(cut ? { readPointCount: cut.read } : {}), upAxis, ...(cloud.classificationFlags ? { classificationFlags: cloud.classificationFlags } : {}) };
    },
  };
  return createProcessStudio({
    getSignals: () => signalsFromLive(accessors),
    runIsForOtherScan: () => shell.runIsForOtherScan?.() === true,
    runIsStale: () => shell.runIsStale?.() === true,
    runNoContourReason: () => shell.runNoContourReason?.() ?? null,
    ...(shell.repeatAnalysis ? { repeat: { run: () => shell.repeatAnalysis!(), unavailable: () => repeatAnalysisRefusal(shell.getViewer()) } } : {}),
    preflight: {
      getActiveSignals: () => signalsFromLive(accessors),
      getSpatialContext: () => shell.crsService.context(),
      getCompanionSignals: () => companionSignals(shell),
      getDatumResolved: () => shell.getViewer().measure.datumResolved,
    },
    actions: {
      openCoordinateSystem: () => shell.focusCrs(),
      inspectLayerCrs: () => shell.focusLayers(),
      soloAvailable: () => shell.soloAvailable?.() ?? true,
      soloActiveLayer: () => {
        const id = shell.getActiveLayerId();
        if (id !== null) shell.soloLayer(id);
      },
      classifyScan: () => shell.classifyScan(),
      addDataset: () => shell.addDataset(),
      // Proceeding arms the tool; the figure keeps the exploratory label the
      // measure surfaces already give it, so nothing here re-states the caveat.
      armMeasurement: (kind) => {
        const viewer = shell.getViewer();
        viewer.setMeasureMode(true);
        viewer.measure.setKind(kind);
      },
    },
  });
}
