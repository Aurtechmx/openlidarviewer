/**
 * LayerService.ts — layer view management.
 *
 * Owns the layer-list view logic that used to live as free functions in main.ts:
 * snapshotting each loaded cloud for the pure layer model, resolving effective
 * visibility (explicit intent + solo isolation) onto the viewer, and surfacing
 * cross-layer CRS mismatches. State lives on {@link AppContext} (`layers`); the
 * viewer and Inspector are read through getters because both are bound after this
 * service is constructed. The two-epoch comparison stays in main.ts for now — it
 * belongs with the comparison workflow, not layer management.
 */

import type { Viewer } from '../render/Viewer';
import type { Inspector } from '../ui/Inspector';
import {
  resolveVisibility,
  nextSolo,
  detectCrsMismatch,
  horizontalKey,
  type LayerInfo,
} from '../model/layerModel';
import {
  classifyLayerCompatibility,
  alignsHorizontally,
  alignsVertically,
  horizontalKey as compatibilityKey,
  compareHorizontalKeys,
  verticalReferenceKey,
  type CompatibilityInput,
  type LayerCompatibility,
} from '../model/layerCompatibility';
import { compareCodeUnits } from '../canonicalHash';
import { knownSourceSha256, onSourceDigestSettled } from '../io/sourceFiles';
import { loadLayerHealth } from '../lazyChunks';
import { isLinearUnitKnown } from '../geo/CoordinateTypes';
import { describeLayerUpFrame, resolveLayerUpFrame, type LayerUpFrame } from '../geo/frame/layerUpFrame';
import type { SourceFormat } from '../io/sniffFormat';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { compatibilityFrameOf } from '../model/compatibilityFrame';
import type { CrsInfo } from '../io/crs';
import { datasetIdentity, type DatasetIdentity } from '../geo/CrsService';
import type { AppContext } from './appContext';
import { createDrawnLayers, type DrawnLayer, type DrawnLayers, type MovedLayer } from './drawnLayers';
import { createSceneFollow, type SceneFollowDeps, type SceneScans } from './sceneFollow';
import { openLayerRecord, openStreamScan } from './sessionViewFrame';
import { ownerIdsOf } from './measurementOwnership';
import { streamRecordOf } from '../io/previewRecord';
export { handOverLayer, moveLayerWork } from './layerWorkMove';
export { clearedLasso, layerLeaves } from './layerLeaves';
export { lassoFrame, lassoSaveTarget, type LassoScans, type LassoSource } from './lassoVolumeScan';
import { sceneOriginFor, type ProjectFrameService, type ProjectFrameLayer } from './projectFrame';
import { truncationNote } from '../io/truncation';

export interface LayerServiceDeps {
  /** The lazily-assigned viewer — read through a getter, never captured. */
  getViewer: () => Viewer;
  /** The Inspector the service pushes layer state into (bound after this). */
  getInspector: () => Inspector;
  /** Shared app state; the service owns the `layers` cluster. */
  context: AppContext;
  /** Refresh the compass overlay after a layer-set change. */
  refreshCompass: () => void;
  /** The project's shared spatial frame, reseeded on every layer-set change. */
  projectFrame: ProjectFrameService;
  /**
   * Resolve a layer's authoritative CRS — the loader's detected CRS combined
   * with any user override — so multi-layer compatibility / mount / project-frame
   * decisions run on the SAME CRS the Inspector shows, not raw file metadata
   * (C8). Wired to `crsService.resolveFor`; per-cloud and non-mutating, so every
   * layer resolves independently regardless of which scan is active.
   */
  resolveCrs: (name: string, detected: CrsInfo | null | undefined, identity?: DatasetIdentity) => ResolvedCrs;
  /**
   * Whether a layer's file could not be identified while a stored correction
   * could apply to it (`crsService.correctionUnverified`). Layer Health shows
   * it as unverified instead of approving it.
   */
  identityUnverified?: (cloud: object) => boolean;
  /**
   * Override {@link MULTI_LAYER_MOUNT_ENABLED}. Exists so both states stay
   * under test: the mount is disabled by default in v0.6.0, and its behaviour
   * still has to be pinned rather than left to rot behind a false constant.
   */
  multiLayerMount?: boolean;
  /** The stable identity of each layer, so work left by a closed layer is found when its file opens again. */
  identity?: Parameters<typeof openLayerRecord>[1];
  /** Told when open layers are drawn from another scene origin than before, so the work on them can follow (`layerWorkMove.ts`). `say` shows a message with the others of the same pass. */
  onLayersMoved?: (moved: readonly MovedLayer[], say: (message: string) => void) => void;
  /** The active scan, so the camera and the clip box stay on the scan they were set on (`sceneFollow.ts`). */
  scans?: { readonly activeId: string | null; onActiveChange(fn: () => void): unknown };
  /** The clip box as its panel holds it. */
  clipPanel?: SceneFollowDeps['clipPanel'];
  /**
   * Whether a scan is opening, or a session imported with no scan open waits for
   * one. With no scan open meanwhile, what was on a scan is kept for the next.
   */
  isOpening?: () => boolean;
  /** Says what did not move with a scan. */
  showToast?: (message: string) => void;
  /** Told after visibility is applied, so a report measured from a layer can follow it being shown or hidden. */
  onVisibilityApplied?: () => void;
}

export interface LayerService {
  /** Snapshot every loaded layer as a plain record for the pure layer model. */
  buildLayerInfos(): LayerInfo[];
  /**
   * Push the model's effective visibility (intent + solo) to viewer + Inspector,
   * grade the work of the scans it shows, then re-seed the intensity filter from
   * the shown scans.
   */
  applyVisibility(): void;
  /**
   * A scan was shown: grade the measurements that have no grade, such as one
   * graded while its scan was hidden, once their scans are all shown and
   * unlocked. A grade that is there stays, also while its scan is hidden.
   */
  gradeShown(): void;
  /**
   * Re-seed the Inspector's intensity filter from the visible static layers.
   * The filter is one window over every layer, so its extent follows the set
   * of shown layers. A stream-only scene is left to its own one-time seed.
   */
  refreshIntensityExtent(): void;
  /**
   * Recompute cross-layer CRS mismatches, compare availability, and the compass.
   * `note` is shown in one message with the notices of the frame pass.
   */
  refreshCrsFlags(note?: string | null): void;
  /** Record a layer's explicit show/hide intent, then re-apply visibility. */
  setVisible(id: string, visible: boolean): void;
  /** Toggle solo isolation for a layer, then re-apply visibility. */
  toggleSolo(id: string): void;
  /**
   * Isolate a layer — idempotent, unlike {@link toggleSolo}. The preflight's
   * `solo-active-layer` remediation means "show this one on its own", so a
   * second use must not silently un-isolate the layer it just isolated.
   */
  soloOnly(id: string): void;
  /**
   * How the last frame sync placed a layer: null when it is not mounted in the
   * project frame, else whether its Z shares the project's vertical origin.
   */
  placementOf(id: string): { readonly vertical: boolean } | null;
  /**
   * A stream was closed, or a saved view or a session is about to set the camera
   * and the clip box; with `on`, it has set those `on` names, on those scans.
   */
  followScene(on?: SceneScans): void;
  /** Run `set`, which sets the clip box on the scans `layerIds` name, or with none frames the camera on the clip box. */
  placeScene(set: () => void, layerIds?: readonly string[]): void;
  /** Run `set`, which moves the camera to an item on the scans `ids` name. */
  placeCamera(set: () => void, ids: readonly string[]): void;
  /** Move the camera to an annotation, on the scan the annotation is on. */
  jumpToNote(id: string): void;
  /** Run `set`, which focuses a picked point, on the static or streamed scan the point is on. */
  focusPick(scan: unknown, set: () => void): void;
  /** The scans the camera and the clip box are on. */
  sceneScans(): SceneScans;
  /** Take out a clip box whose scans have all left the scene, and hold it for its file. Returns what to tell the user, or null. */
  releaseClip(): string | null;
  /** Called before the work of a waiting session is cleared from the scene. Returns what puts the clip box back, or null when there is none or it goes with that work. */
  keepClip(): (() => void) | null;
  /** The record of a layer that was open, by its id, and the origin it was last drawn from. */
  lastDrawn: DrawnLayers['at'];
}

/**
 * Largest Float32 step a mount may land the geometry on, IN METRES.
 *
 * 1 mm is the resolution survey LiDAR is specified at, so a mount that cannot
 * hold a millimetre is not preserving the measurement. The source quantum is
 * converted through the CRS's linear unit before it is compared here — the
 * two were once compared directly, which made a gate named for a millimetre
 * accept 9.5e-7 degrees, about 10.6 cm.
 */
export const REBASE_QUANTUM_BUDGET_M = 0.001;

/**
 * Whether layers are physically rebased onto a shared project origin.
 *
 * ENABLED in v0.6.5. The mount mechanism is a Float64 placement transform
 * (`Viewer.setLayerPlacement`), not a rewrite of the position array: the source
 * vertices never move (`tests/sourceGeometryImmutable.test.ts`), rendering
 * places the mesh by its transform, each layer's CPU work reads its own
 * source-local frame (per-cloud origin), and combined estimators run only across
 * `verified` layers. The per-layer-frame fixes that previously blocked the flag
 * have landed: the world coordinate is recovered per boundary in the frame each
 * one names — picking/inspection through `cloud.worldXYZ(index)` (not the placed
 * point), reclassify and the project-frame estimators through the
 * `layerPlacement` fold, and the exporters through each cloud's own
 * `sourceOrigin` (`exportGeoContext`). The invariant that a mount never moves the
 * world coordinate a boundary computes is pinned under a non-identity placement
 * by `tests/frameWorldCoords.test.ts`, and the browser mount is exercised by
 * `tests/e2e/twoScanMount.spec.ts` (real separation, source untouched,
 * add/remove no-move).
 *
 * The display does not spend precision on a mount: the renderer forms each
 * mesh's model-view matrix on the CPU in float64 (`viewerRenderBootstrap.ts`),
 * so a far layer is drawn within micrometres of where it is at any offset. The
 * `mountPrecision` gate below (`PointCloud.rebaseQuantum`; geographic frames
 * refused outright) still refuses a placement past 1 mm, because the analysis
 * paths that fold a placement into a Float32 buffer do spend it.
 *
 * An unaligned or foreign-CRS layer carries no placement and stays in its own
 * frame, so `mounted: false` still makes the combined estimators refuse rather
 * than average unlike frames. Single-layer work is unaffected: a lone layer's
 * placement is the identity.
 */
export const MULTI_LAYER_MOUNT_ENABLED = true;

/**
 * Everything a layer's classification depends on from the layer itself. When
 * it changes, the layer's earlier verdict no longer describes it.
 */
function compatibilitySignature(l: CompatibilityInput): string {
  return `${compatibilityKey(l) ?? ''}|${verticalReferenceKey(l) ?? ''}`;
}

/** A verdict reached against siblings, with the facts it was drawn from. */
interface PriorCompatibility {
  readonly state: LayerCompatibility;
  readonly signature: string;
}

/**
 * Classify a layer set in which some layers were already judged.
 *
 * A layer whose verdict was reached against siblings, and whose own CRS facts
 * have not changed since, keeps that verdict: its placement follows from it,
 * and work drawn on it is stored where it was then placed. Re-judging the whole
 * group on every change let an unrelated newcomer — one without a vertical
 * datum, or a tie of layers in another CRS — demote layers that were already
 * placed and move them off their own measurements.
 *
 * Every other layer is judged against the frame those established layers
 * define: their horizontal CRS, and their shared vertical reference when they
 * are verified. A newcomer that does not match is the one held out. With no
 * established layer, or none established in a shared frame, the set is
 * classified afresh.
 */
function classifyKeepingPrior(
  layers: readonly CompatibilityInput[],
  prior: ReadonlyMap<string, PriorCompatibility>,
): Map<string, LayerCompatibility> {
  const fresh = classifyLayerCompatibility(layers);
  const established = layers.filter(
    (l) => prior.get(l.id)?.signature === compatibilitySignature(l),
  );
  if (established.length === 0) return fresh;

  const out = new Map<string, LayerCompatibility>();
  for (const l of established) out.set(l.id, prior.get(l.id)!.state);

  const inFrame = established.filter((l) => alignsHorizontally(prior.get(l.id)!.state));
  const counts = new Map<string, number>();
  for (const l of inFrame) {
    const key = compatibilityKey(l);
    if (key !== null) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let referenceKey: string | null = null;
  let best = -1;
  for (const key of [...counts.keys()].sort(compareCodeUnits)) {
    const n = counts.get(key) ?? 0;
    if (n > best) {
      best = n;
      referenceKey = key;
    }
  }
  const verifiedVerticals = inFrame
    .filter((l) => prior.get(l.id)!.state === 'verified' && compatibilityKey(l) === referenceKey)
    .map((l) => verticalReferenceKey(l));
  const referenceVertical =
    verifiedVerticals.length > 0
    && verifiedVerticals.every((v) => v !== null && v === verifiedVerticals[0])
      ? verifiedVerticals[0]
      : null;

  for (const l of layers) {
    if (out.has(l.id)) continue;
    if (referenceKey === null) {
      out.set(l.id, fresh.get(l.id) ?? 'unknown');
      continue;
    }
    const key = compatibilityKey(l);
    const comparison = key === null ? 'unproven' : compareHorizontalKeys(key, referenceKey);
    if (comparison !== 'same') out.set(l.id, comparison === 'different' ? 'incompatible' : 'unknown');
    else {
      const vertical = verticalReferenceKey(l);
      out.set(
        l.id,
        referenceVertical !== null && vertical === referenceVertical ? 'verified' : 'horizontal-only',
      );
    }
  }
  return out;
}

/**
 * What a mount would cost this layer, expressed in metres — or null when that
 * question has no linear answer.
 *
 * The quantum comes back in the source's own units, split into horizontal and
 * vertical. A projected frame converts each through ITS OWN unit — a compound
 * CRS can be feet across and metres up, and putting the Z step through the
 * horizontal factor understated a 1.95 mm height error as 0.6 mm, admitting a
 * mount the millimetre budget exists to refuse. The reported error is the worse
 * of the two once both are in metres, so either axis alone can refuse.
 *
 * A GEOGRAPHIC frame does not convert at all, because a degree is not a length
 * and the metres it stands for depend on latitude and axis. Rather than
 * approximate, geographic sources are reported as having no safe linear budget,
 * which refuses the destructive mount. An undeclared unit is the same answer:
 * unknown, refuse — and specifically the vertical unit does NOT borrow the
 * horizontal one, which would be the same error in a quieter form.
 */
function mountPrecision(
  info: LayerInfo,
  cloud: {
    rebaseQuantum(t: readonly [number, number, number]): {
      horizontal: number;
      vertical: number;
    };
  } | null | undefined,
  frame: { projectOrigin: readonly [number, number, number] } | null,
  verticalMount: boolean,
): { errorMetres: number | null; basis: 'projected-linear-unit' | 'geographic' | 'unknown' } {
  if (!cloud || !frame) return { errorMetres: 0, basis: 'projected-linear-unit' };
  if (info.isGeographic) return { errorMetres: null, basis: 'geographic' };
  const usable = (s: number | undefined): s is number =>
    s !== undefined && Number.isFinite(s) && s > 0;
  const horizontalScale = info.linearUnitToMetres;
  if (!usable(horizontalScale)) return { errorMetres: null, basis: 'unknown' };
  const q = cloud.rebaseQuantum(frame.projectOrigin);
  const horizontalError = q.horizontal * horizontalScale;
  // A horizontal-only mount applies its offset in X/Y only and leaves Z on the
  // source origin (`dz = 0` below), so the vertical unit never scales a Z
  // offset and must not gate the placement. Requiring it refused the common
  // real case — a projected scan with a horizontal CRS but no declared vertical
  // unit — from ever sharing a frame. Only a vertical mount reads the Z budget.
  if (!verticalMount) {
    return { errorMetres: horizontalError, basis: 'projected-linear-unit' };
  }
  const verticalScale = info.verticalUnitToMetres;
  if (!usable(verticalScale)) return { errorMetres: null, basis: 'unknown' };
  return {
    errorMetres: Math.max(horizontalError, q.vertical * verticalScale),
    basis: 'projected-linear-unit',
  };
}

export function createLayerService(deps: LayerServiceDeps): LayerService {
  const { getViewer, getInspector, context, refreshCompass } = deps;
  const layers = context.layers;
  // Same-named scans are told apart in the Compare pickers by their whole-file
  // SHA-256; a digest that settles later relabels them.
  const publishCompareChoices = (): void => {
    const v = getViewer();
    getInspector().setCompareChoices(v.clouds().map((id) => { const c = v.getCloud(id); return { id, name: c?.name ?? id, sha256: knownSourceSha256(c) }; }));
  };
  // A digest can settle before the viewer exists (a review package checks the recipient's copy on the start screen).
  onSourceDigestSettled(() => { if (((getViewer() as Viewer | null)?.clouds().length ?? 0) >= 2) publishCompareChoices(); });

  function buildLayerInfos(): LayerInfo[] {
    const viewer = getViewer();
    return viewer.clouds().map((id) => {
      const c = viewer.getCloud(id);
      // Resolve through the service (detected + override), not raw metadata, so
      // a CRS the user corrected in the Inspector drives layer compatibility /
      // mount / project-frame decisions too (C8).
      const crs = deps.resolveCrs(c?.name ?? id, c?.metadata?.crs, datasetIdentity(c));
      // A genuinely-unknown resolved CRS (no detection, no override) must carry
      // the same "nothing declared" shape a raw null used to — undefined name /
      // unit / geographic — so the compatibility classifier still reads it as
      // `unknown` and not a declared-but-incompatible frame. A real override
      // lands as projected/geographic/local, so overrides still flow through.
      const known = crs.kind !== 'unknown';
      return {
        id,
        name: c?.name ?? id,
        pointCount: c?.pointCount ?? 0,
        visible: layers.visible.get(id) ?? true,
        locked: viewer.isCloudLocked(id),
        // The classifier facts come from the adapter the streaming path uses too.
        ...compatibilityFrameOf(crs),
        // ResolvedCrs carries `kind`, not the CrsInfo `isGeographic` flag.
        isGeographic: known ? crs.kind === 'geographic' : undefined,
        linearUnitToMetres: known ? crs.linearUnitToMetres : undefined,
        verticalUnitToMetres: crs.verticalUnitToMetres,
      };
    });
  }

  function applyVisibility(): void {
    const viewer = getViewer();
    const eff = resolveVisibility(buildLayerInfos(), layers.solo);
    const shows = !!viewer.measure && [...eff].some(([id, on]) => on && !viewer.isCloudVisible(id));
    for (const [id, on] of eff) viewer.setCloudVisible(id, on);
    if (shows) gradeShown();
    getInspector().setLayerSolo(layers.solo);
    refreshIntensityExtent();
    deps.onVisibilityApplied?.();
  }

  function gradeShown(): void {
    const viewer = getViewer(), measure = viewer.measure;
    const read = viewer.clouds().filter((id) => viewer.isCloudVisible(id) && !viewer.isCloudLocked(id)).map((id) => viewer.getCloud(id));
    const ids = new Set(read.map((cloud) => viewer.layerSourceId?.(cloud) ?? cloud?.name));
    // What an Undo puts back is graded too. A shape still being drawn has no `trust` field.
    const work = [...measure.getMeasurements(), ...measure.heldWork().filter((m) => 'trust' in m)];
    const kept = work.filter((m) => m.trust || !ownerIdsOf(m).every((id) => ids.has(id))).map((m) => [m, m.trust] as const);
    // Beside a streamed scan no measurement has a grade.
    if (kept.length === work.length || viewer.streamingCloud) return;
    const { scanUnplaced } = measure;
    measure.holdChange(() => {
      // The refresh grades all work, so what is kept is put back before it is told.
      // It works out no withheld chart or volume while a scan is not in its place.
      measure.scanUnplaced = () => true;
      try { measure.refreshUnitFrames(false); } finally { measure.scanUnplaced = scanUnplaced; }
      for (const [m, trust] of kept) m.trust = trust;
    });
  }

  function refreshIntensityExtent(): void {
    const viewer = getViewer();
    if (viewer.clouds().length === 0) return;
    getInspector().setIntensityExtent(viewer.intensityExtent());
  }

  /**
   * Rebuild the shared project frame from the layers currently loaded.
   *
   * Driven from `refreshCrsFlags` because that is the one place the app already
   * reconciles the whole layer set on every change — seeding the frame from
   * scattered add/remove call sites would eventually miss one, and a frame
   * holding a departed layer's origin is worse than no frame.
   *
   * A cloud with no declared origin is skipped rather than treated as origin
   * zero: mixing an unreferenced mesh into the anchor would drag it to zero and
   * push a georeferenced scan hundreds of kilometres out. Such a layer is not in
   * a shared spatial frame at all, which is exactly what "skip" says.
   */
  let lastCompatibility = new Map<string, LayerCompatibility>();
  /** Verdicts reached against siblings, kept while each layer's own CRS facts hold. */
  let priorJudgement = new Map<string, PriorCompatibility>();
  let lastUnmounted: string[] = [];
  /** Per-layer placement from the last frame pass: null when unmounted, else whether Z is shared. */
  let lastPlacement = new Map<string, { readonly vertical: boolean }>();
  /** The scene origin each layer was last drawn from, open or closed. */
  const drawnLayers = createDrawnLayers();
  /** Per-layer mount-precision result from the last frame pass — health card input. */
  let lastPrecision = new Map<string, { errorMetres: number | null; basis: string }>();
  /** Lazy health builders (lazyChunks.loadLayerHealth) — wording stays out of the shell. */
  let healthMod: typeof import('./layerHealth') | null = null;
  let healthLoading = false;

  /** Place `infos` in the project frame. True when one of them is new or its verdict differs from the last pass. */
  function syncProjectFrame(infos: readonly LayerInfo[], note?: string | null): boolean {
    const viewer = getViewer();
    // Compatibility is an explicit four-state fact per layer, not the absence
    // of a detected mismatch. That inversion is the point: the previous rule
    // mounted anything nothing had contradicted, so an undeclared CRS counted
    // as agreement. `detectCrsMismatch` still drives the panel's wording;
    // this drives what is allowed to happen to the geometry.
    //
    // A vertically-unconfirmed pair is no longer folded in wholesale. It
    // aligns in X/Y, where the agreement is real, and keeps its own Z — the
    // doubt now gates the product instead of only annotating it.
    const inputs = infos.map((i) => ({
      id: i.id, epsg: i.epsg, crsName: i.crsName, localFrameName: i.localFrameName, crsDefinition: i.crsDefinition,
      verticalDatum: i.verticalDatum, verticalEpsg: i.verticalEpsg,
    }));
    // A placement is sticky while its layer stays open. A layer judged against
    // siblings keeps that verdict — and so its placement — through any later
    // add or close, until its OWN CRS facts change. Only the newcomers are
    // judged, against the frame the established layers define, so a layer with
    // no vertical datum or a tie of layers in another CRS is held out itself
    // instead of re-placing layers whose work is already drawn where they sit.
    // A sole layer's `verified` is a convention, not a judgement, so it is not
    // remembered: the first sibling to arrive judges the pair afresh.
    const compat = classifyKeepingPrior(inputs, priorJudgement);
    const nextPrior = new Map<string, PriorCompatibility>();
    for (const input of inputs) {
      const signature = compatibilitySignature(input);
      const kept = priorJudgement.get(input.id)?.signature === signature;
      if (kept || inputs.length > 1) {
        nextPrior.set(input.id, { state: compat.get(input.id) ?? 'unknown', signature });
      }
    }
    priorJudgement = nextPrior;
    const placed = inputs.some(({ id }) => lastCompatibility.get(id) !== compat.get(id));
    lastCompatibility = compat;
    const stateOf = (id: string): LayerCompatibility => compat.get(id) ?? 'unknown';
    const layers: ProjectFrameLayer[] = [];
    for (const info of infos) {
      // The FILE's origin, never the live one. Reading `origin` here meant that
      // one reconcile after a rebase the frame was re-seeded from the origin it
      // had itself just written — so the anchor drifted onto its own output and
      // the true source frame was gone.
      const origin = viewer.getCloud(info.id)?.sourceOrigin;
      if (!origin) continue;
      layers.push({
        id: info.id,
        sourceOrigin: [origin[0], origin[1], origin[2]],
        crsKey: horizontalKey(info),
        // Only a layer that has PROVEN a shared horizontal frame anchors the
        // project origin. An undeclared CRS used to qualify simply because
        // nothing contradicted it, which let an unreferenced mesh drag the
        // anchor and mount beside a georeferenced scan.
        alignedToProject: alignsHorizontally(stateOf(info.id)),
        // Only a vertically-verified layer may choose the project's Z origin.
        // A horizontal-only layer is one we have said we cannot trust in
        // height; letting it set the datum the verified layers are rebased
        // onto would invert the distinction entirely.
        alignsVertically: alignsVertically(stateOf(info.id)),
      });
    }
    deps.projectFrame.reconcile(layers);
    // Steps 2 + 4 of the wiring plan, as ONE mechanism — now non-destructive
    // (float64-transform.md): every aligned layer gets a Float64 PLACEMENT
    // into the project frame (`setLayerPlacement`), which mounts it. The data
    // never moves; rendering places the mesh, and bounds/picking fold the
    // transform at their boundaries. A layer outside the frame (no declared
    // origin, or a foreign CRS) carries no placement: it stays where it was,
    // and its presence makes datum unanimity refuse honestly, as before.
    const frame = deps.projectFrame.frame;
    // Layers held out of combined results because nothing is MOUNTED, as
    // distinct from those held out for incompatibility. Two perfectly
    // compatible layers are both `verified` and both excluded while mounting
    // is off, so a panel that explains only compatibility shows nothing wrong
    // while nothing works — the same silent exclusion the compatibility note
    // exists to prevent, arriving through the other half of the rule.
    const unmounted: string[] = [];
    lastPlacement = new Map();
    for (const info of infos) {
      const state = stateOf(info.id);
      const cloud = viewer.getCloud(info.id);
      const aligned =
        frame != null
        && alignsHorizontally(state)
        && !deps.projectFrame.unaligned.includes(info.id);

      // A mount is only worth making if it survives Float32. The offset is
      // written into the position array, so a distant layer spends the
      // mantissa its residual was using — at 100 km apart a millimetre is
      // simply gone.
      //
      // `rebaseQuantum` reports that step in the SOURCE's own units, so it has
      // to be converted before it can be judged against a budget in metres.
      // Comparing it raw meant a gate named for a millimetre accepted 9.5e-7
      // DEGREES — about 10.6 cm — and was three times too lenient on foot
      // data. Degrees are not a linear metre frame at all, so a destructive
      // mount on geographic coordinates is refused outright rather than
      // converted through a latitude-dependent approximation.
      const precision = mountPrecision(info, cloud, aligned ? frame : null, alignsVertically(state));
      lastPrecision.set(info.id, precision);
      const precisionSafe = precision.errorMetres !== null
        && precision.errorMetres <= REBASE_QUANTUM_BUDGET_M;

      const mountable = aligned && precisionSafe && deps.projectFrame.transformFor(info.id) != null;
      const willMount = mountable && (deps.multiLayerMount ?? MULTI_LAYER_MOUNT_ENABLED);
      // Combined estimators need to know whether this layer is genuinely IN
      // the frame, not merely eligible for it.
      const mounted = willMount || infos.length <= 1;
      viewer.setCloudMounted(info.id, mounted);
      if (!mounted) unmounted.push(info.id);

      if (willMount && cloud) {
        // A horizontal-only layer is placed in X/Y and keeps its OWN vertical
        // origin: a Z offset would assert a shared vertical datum nobody
        // established — heights would line up on screen and mean nothing.
        // The offset derives from the FILE's origin (sourceOrigin), which a
        // placement cannot move, so demotion can never pin a layer to a datum
        // its panel disclaims — the trap the old in-place rebase had.
        const so = cloud.sourceOrigin;
        const dz = alignsVertically(state) ? so[2] - frame!.projectOrigin[2] : 0;
        lastPlacement.set(info.id, { vertical: alignsVertically(state) });
        const dx = so[0] - frame!.projectOrigin[0];
        const dy = so[1] - frame!.projectOrigin[1];
        viewer.setLayerPlacement(info.id, {
          sourceOrigin: [so[0], so[1], so[2]],
          sourceToProject: [dx, dy, dz],
          projectToSource: [-dx, -dy, -dz],
        });
      } else {
        // Membership is reversible: clearing the placement IS returning to
        // the frame the file declared — exactly, because nothing was ever
        // re-quantised. No-op for a layer that never carried one.
        viewer.setLayerPlacement(info.id, null);
      }
      // Combined estimators read this and refuse anything unproven. A layer
      // rejected on precision is reported as incompatible rather than
      // verified: it is genuinely not in the project frame.
      viewer.setCloudCompatibility(
        info.id,
        aligned && !precisionSafe ? 'incompatible' : state,
      );
    }
    lastUnmounted = unmounted;
    const drawn: DrawnLayer[] = [];
    for (const { id } of infos) {
      const so = viewer.getCloud(id)?.sourceOrigin;
      if (!so) continue;
      const origin = sceneOriginFor(frame?.projectOrigin, so, lastPlacement.get(id) ?? null);
      drawn.push({ id, origin, record: deps.identity ? openLayerRecord(viewer, deps.identity, id) : null });
    }
    const empty = infos.length === 0 && !viewer.hasStreamingCloud && !deps.isOpening?.();
    // One message at a time is on screen, so the notices of a pass are one.
    notices = note ? [note] : [];
    const moved = drawnLayers.follow(drawn, streamRecordOf(viewer.streamingCloud), empty);
    if (moved.length > 0) deps.onLayersMoved?.(moved, say);
    if (empty) sceneFollow?.forget();
    else followScene();
    // With no loaded layer left beside a stream, the clip box on the last one leaves as its other work does.
    const kept = infos.length === 0 && viewer.hasStreamingCloud ? releaseClip() : null;
    if (kept) notices.push(kept);
    const text = notices.join(' ');
    notices = null;
    if (text) deps.showToast?.(text);
    return placed;
  }

  /** The messages of the frame pass that is running. */
  let notices: string[] | null = null;
  const say = (message: string): void => { if (notices) notices.push(message); else deps.showToast?.(message); };
  const { scans, identity } = deps;
  const sceneFollow = scans && identity ? createSceneFollow({ identity, activeId: () => scans.activeId, clipPanel: deps.clipPanel, showToast: say }) : null;
  /** The viewer is a null cast until its chunk has loaded. */
  function followScene(on?: SceneScans): void {
    const viewer = getViewer() as Viewer | null;
    if (viewer) sceneFollow?.follow(viewer, on);
  }
  function placeScene(set: () => void, layerIds?: readonly string[]): void {
    const viewer = getViewer() as Viewer | null;
    if (viewer && sceneFollow) sceneFollow.place(viewer, set, layerIds);
    else set();
  }
  function placeCamera(set: () => void, ids: readonly string[]): void {
    const viewer = getViewer() as Viewer | null;
    if (viewer && sceneFollow) sceneFollow.aim(viewer, set, ids);
    else set();
  }
  function jumpToNote(id: string): void {
    const viewer = getViewer();
    const note = viewer.annotate.get(id);
    placeCamera(() => viewer.jumpToAnnotation(id), note ? ownerIdsOf(note) : []);
  }
  function focusPick(scan: unknown, set: () => void): void {
    const viewer = getViewer();
    const stream = viewer.streamingCloud;
    const id = stream && scan === stream ? openStreamScan(stream)?.layerId ?? stream.id : viewer.clouds().find((v) => viewer.getCloud(v) === scan);
    placeCamera(set, id === undefined ? [] : [id]);
  }
  function sceneScans(): SceneScans {
    const viewer = getViewer() as Viewer | null;
    return viewer ? sceneFollow?.scans(viewer) ?? {} : {};
  }
  function releaseClip(): string | null {
    const viewer = getViewer() as Viewer | null;
    return viewer ? sceneFollow?.release(viewer) ?? null : null;
  }
  function keepClip(): (() => void) | null {
    const viewer = getViewer() as Viewer | null;
    return viewer ? sceneFollow?.keep(viewer) ?? null : null;
  }
  scans?.onActiveChange(() => followScene());

  function refreshCrsFlags(note?: string | null): void {
    const infos = buildLayerInfos();
    const m = detectCrsMismatch(infos);
    // A grade and a figure read the points of the scans in one frame where they
    // are drawn, so the work is gone over again once a scan has got its place.
    // The line in the measure bar stays.
    if (syncProjectFrame(infos, note)) getViewer().measure?.refreshUnitFrames?.(false);
    const inspector = getInspector();
    // The compatibility map rides along so the panel can say WHY a layer is
    // out of the combined results, instead of it just quietly not being there.
    inspector.setLayerCrsFlags(
      new Set(m.mismatched.map((x) => x.id)),
      m.summary,
      lastCompatibility,
      new Set(lastUnmounted),
    );
    // The health card reads the same pass: one assembly, so the card and the
    // estimators can never disagree about a layer's state. Fields fail closed
    // (null) wherever the fact is not established — see app/layerHealth.ts.
    if (!healthMod) {
      if (!healthLoading) {
        healthLoading = true;
        // Re-push through the same refresh once the wording arrives.
        void loadLayerHealth().then((m) => { healthMod = m; refreshCrsFlags(); });
      }
    } else {
      const { buildLayerHealth, buildCompatibilityReport } = healthMod;
      const viewer2 = getViewer();
      const frame2 = deps.projectFrame.frame;
      const healthLayers = infos.map((info) => {
        const c = viewer2.getCloud(info.id);
        // Same resolved CRS the compatibility flags above used (C8) — the health
        // card must not report the raw file CRS the user already overrode.
        const crs = deps.resolveCrs(c?.name ?? info.id, c?.metadata?.crs, datasetIdentity(c));
        const inFrame =
          frame2 != null && !lastUnmounted.includes(info.id) &&
          !deps.projectFrame.unaligned.includes(info.id);
        const tf = inFrame ? deps.projectFrame.transformFor(info.id) : null;
        const p = lastPrecision.get(info.id) ?? null;
        return {
          rows: buildLayerHealth({
            name: info.name,
            crsName: info.crsName ?? null,
            crsSource: (crs as { source?: string } | null)?.source ?? null,
            horizontalUnit:
              crs && isLinearUnitKnown(crs) ? (crs.linearUnit === 'unknown' ? `units of ${crs.linearUnitToMetres} m` : crs.linearUnit) : null,
            // The parsed vertical unit NAME (WKT VERT_CS UNIT / GeoTIFF key)
            // from the CrsInfo the file declared; never reverse-mapped from
            // the numeric factor. Null only when the CRS declares none.
            verticalUnit: verticalUnitName(c?.metadata?.crs),
            verticalDatum: info.verticalDatum ?? null,
            // The layer's resolved up axis and what settled it, by the rule
            // measurement, terrain, conversion and navigation share.
            upAxis: c?.sourceFormat ? upAxisFactsOf(resolveLayerUpFrame({ format: c.sourceFormat, crs }), c.sourceFormat) : null,
            compatibility: lastCompatibility.get(info.id) ?? null,
            mounted: !lastUnmounted.includes(info.id),
            sourceOrigin: c?.sourceOrigin ? [c.sourceOrigin[0], c.sourceOrigin[1], c.sourceOrigin[2]] : null,
            frameOffset: tf ? [tf.sourceToProject[0], tf.sourceToProject[1], tf.sourceToProject[2]] : null,
            precisionMm: p && p.errorMetres !== null ? p.errorMetres * 1000 : null,
            precisionBasis: (p?.basis as 'projected-linear-unit' | 'geographic' | 'unknown' | undefined) ?? null,
            streaming: false,
            // Resident vs header-declared counts, so a display sample is not
            // reported as fully loaded.
            residency: residencyOf(c),
            soleLayer: infos.length <= 1,
            identityUnverified: !!c && deps.identityUnverified?.(c) === true,
          }),
          name: info.name,
          id: info.id,
        };
      });
      const report = buildCompatibilityReport(
        infos.map((info) => ({
          name: info.name,
          compatibility: lastCompatibility.get(info.id) ?? null,
          verticalDatumKnown: (info.verticalDatum ?? null) !== null,
          identityUnverified: ((c) => !!c && deps.identityUnverified?.(c) === true)(getViewer().getCloud(info.id)),
        })),
      );
      // One layer has nothing to compare against, so the cross-layer report
      // would only say so. The card drops the block entirely instead.
      inspector.setLayerHealth(healthLayers, infos.length <= 1 ? null : report);
    }
    // The two-epoch compare runs on a chosen Before/After pair of the loaded layers.
    const compareIds = getViewer().clouds();
    publishCompareChoices();
    inspector.setLayerCompareAvailable(compareIds.length >= 2);
    // Mount changes move which layers share the project frame — re-run the
    // shared elevation recolor and re-gate the Inspector toggle.
    const v = getViewer();
    v.refreshProjectSharedElevation();
    inspector.setProjectSharedElevationAvailable(
      v.projectSharedElevationRange() != null,
      v.projectSharedElevation,
    );
    // Show the compass once a scan is open; hide it again when the last layer goes.
    refreshCompass();
  }

  function setVisible(id: string, visible: boolean): void {
    layers.visible.set(id, visible);
    applyVisibility();
  }

  function toggleSolo(id: string): void {
    layers.solo = nextSolo(layers.solo, id);
    applyVisibility();
  }

  function soloOnly(id: string): void {
    if (layers.solo === id) return; // already isolated — a toggle here would undo it
    layers.solo = id;
    applyVisibility();
  }

  const placementOf = (id: string) => lastPlacement.get(id) ?? null;
  return { buildLayerInfos, applyVisibility, gradeShown, refreshIntensityExtent, refreshCrsFlags, setVisible, toggleSolo, soloOnly, placementOf, followScene, placeScene, placeCamera, jumpToNote, focusPick, sceneScans, releaseClip, keepClip, lastDrawn: drawnLayers.at };
}

/** The declared vertical linear-unit name, or null when the CRS carries none. */
function verticalUnitName(crs: CrsInfo | null | undefined): string | null {
  const u = crs?.verticalLinearUnit;
  return u !== undefined && u !== 'unknown' ? u : null;
}

/** Resident-vs-source counts for the Layer Health Loading row (null = no declared total). */
function residencyOf(
  c: { pointCount: number; declaredPointCount?: number; sourceDeclaredPointCount?: number } & Parameters<typeof truncationNote>[0] | undefined,
): { resident: number; source: number; truncated?: string } | null {
  if (!c) return null;
  const source = c.sourceDeclaredPointCount ?? c.declaredPointCount;
  return source === undefined ? null : { resident: c.pointCount, source, truncated: truncationNote(c) };
}

/** The layer-details facts of a resolved up frame. */
function upAxisFactsOf(frame: LayerUpFrame, format: SourceFormat): { readonly basis: LayerUpFrame['basis']; readonly text: string } {
  return { basis: frame.basis, text: describeLayerUpFrame(frame, format) };
}
