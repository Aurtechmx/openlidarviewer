/**
 * scanRouteCoordinator.ts
 *
 * The scan-type route: what a freshly opened or still-streaming scan is read
 * as (terrain, an interior, a compact object), which panels that shows, and
 * the bookkeeping that keeps a streaming re-evaluation from thrashing or from
 * overturning a deliberate user choice. The decision mathematics stay in the
 * science modules (`classifyScanShape`, `planScanRoute`, `settleOneShotSpent`,
 * `spaceMetrics`, `objectMetrics`); this module orchestrates them over narrow
 * ports and owns the state the orchestration needs: the growth gate for
 * streaming re-routes, the settled one-shot and its retry counters, the
 * soft-commit flag of the "Treat as" control, and the export context behind
 * the on-screen space or object report.
 *
 * Ports describe capabilities. Geometry answers what is resident; the frame
 * answers units and identity; the verdict store keeps the composed capture
 * verdict; the view projects the route into panels it may or may not have
 * mounted yet; the analysis port starts a terrain run. None of them exposes a
 * Viewer, a panel or a service wholesale, so the whole route runs in Node
 * against fakes.
 */
import { truncationOf, truncationText, type Truncation } from '../io/truncation';
import type { NamedTruncation } from '../terrain/space/scanBasis';
import type { AnalysedClip } from '../terrain/export/analysedBasis';
import { mercatorGridOfContext, verticalMetresPerUnit, type SpatialContext } from '../geo/SpatialContext';
import { knownUnit } from '../units/units';
import { classifyScanShape, type ScanShape, type SpaceKind } from '../terrain/scanShape';
import {
  planScanRoute,
  settleOneShotSpent,
  settleTargetDepth,
  type ScanTypeOverride,
} from '../terrain/scanRoute';
import { objectMetrics, type ObjectMetrics } from '../terrain/objectMetrics';
import {
  spaceMetrics,
  resolveLinearUnitScale,
  positionsInMetres,
  type SpaceMetrics,
} from '../terrain/spaceMetrics';
import type { ScanRouteService } from './ScanRouteService';
import { hasHorizontalCrs, type LayerCrs } from '../geo/frame/layerUpFrame';
import { gatherDeclineCause, gatherReportSourceCount } from '../terrain/gatherUpAxis';
import { clipDeclineLeftLayersOut } from '../render/terrainStreamSample';
import type { ScanTypeDisabledReasons } from '../ui/scanTypeControl';

/** What {@link reportScanLeftOut} reads from the viewer. */
export interface ReportScanLayers {
  /** The static layer `id`, or undefined for a stream or an unknown id. */
  getCloud(id: string): unknown;
  isCloudVisible(id: string): boolean;
  isCloudLocked(id: string): boolean;
  /**
   * Whether the terrain and routing gather reads layer `id` (true for an id it
   * does not hold). With `shown`, whether it would read static layer `id` once
   * it is shown and unlocked and each other layer is drawn as `shown` says.
   */
  gatherReads(id: string, shown?: (layerId: string) => boolean): boolean;
}

/**
 * The two inputs a layer's drawn visibility is resolved from (`resolveVisibility`):
 * the layer's own Show checkbox and the isolated layer. The app's
 * `LayerViewState` carries both.
 */
export interface ReportScanVisibility {
  /** Each layer's own Show checkbox; a missing id reads as shown. */
  readonly visible: ReadonlyMap<string, boolean>;
  /** The isolated layer id, or null. */
  readonly solo: string | null;
}

// Each reason names the causes it found and the step that removes them. It
// does not say the step measures the scan: the gather can still decline after
// it for a cause it does not check here, such as a clip box that keeps none
// of the points it reads or keeps only Withheld ones, or a frame it cannot
// settle. The report then gives that reason.
export const REPORT_SCAN_HIDDEN = 'The scan is hidden. Show it.';
export const REPORT_SCAN_LOCKED = 'The scan is locked. Unlock it.';
export const REPORT_SCAN_HIDDEN_LOCKED = 'The scan is hidden and locked. Show and unlock it.';
/** The clip box keeps none of the report scan's own points, whatever it keeps of other layers. */
export const REPORT_SCAN_CLIP_EMPTY =
  "The clip box keeps none of this scan's loaded points. Move or resize the box, change which side it keeps, or turn the clip off.";
/**
 * Why a report kept from another scan is not measured for the active scan:
 * on Auto, the active scan reads as another kind (`detected`) than the report.
 */
export function reportKindMismatch(spaceKind: 'interior' | 'object', detected: SpaceKind): string {
  const reads = { terrain: 'terrain', interior: 'an interior', object: 'a compact object' }[detected];
  const as = spaceKind === 'interior' ? 'Interior' : 'Object';
  return `The active scan reads as ${reads}, so it is not measured as ${spaceKind === 'interior' ? 'an interior' : 'an object'}. Choose ${as} under "Treat scan as" to measure it.`;
}
export const REPORT_SCAN_NOT_COMBINED =
  'The scan is not measured together with the other visible layers. Hide or lock them.';
export const REPORT_SCAN_ISOLATED =
  'Another layer is isolated. Press Isolate on that layer again.';
export const REPORT_SCAN_ISOLATED_HIDDEN =
  'Another layer is isolated and the scan is hidden. Press Isolate on that layer again and show the scan.';
export const REPORT_SCAN_ISOLATED_LOCKED =
  'Another layer is isolated and the scan is locked. Press Isolate on that layer again and unlock the scan.';
export const REPORT_SCAN_ISOLATED_HIDDEN_LOCKED =
  'Another layer is isolated and the scan is hidden and locked. Press Isolate on that layer again, then show and unlock the scan.';
// The same causes when the other layers left shown by the fix still cannot be
// measured together with the scan, so the reason names that too.
export const REPORT_SCAN_HIDDEN_APART =
  'The scan is hidden, and it is not measured together with the other visible layers. Show it and hide or lock them.';
export const REPORT_SCAN_LOCKED_APART =
  'The scan is locked, and it is not measured together with the other visible layers. Unlock it and hide or lock them.';
export const REPORT_SCAN_HIDDEN_LOCKED_APART =
  'The scan is hidden and locked, and it is not measured together with the other visible layers. Show and unlock it, then hide or lock them.';
export const REPORT_SCAN_ISOLATED_APART =
  'Another layer is isolated, and the scan is not measured together with the other ticked layers. Press Isolate on this scan.';
export const REPORT_SCAN_ISOLATED_HIDDEN_APART =
  'Another layer is isolated, the scan is hidden, and it is not measured together with the other ticked layers. Press Isolate on this scan.';
export const REPORT_SCAN_ISOLATED_LOCKED_APART =
  'Another layer is isolated, the scan is locked, and it is not measured together with the other ticked layers. Press Isolate on this scan and unlock it.';
export const REPORT_SCAN_ISOLATED_HIDDEN_LOCKED_APART =
  'Another layer is isolated, the scan is hidden and locked, and it is not measured together with the other ticked layers. Press Isolate on this scan and unlock it.';

/**
 * Why the routing gather would leave the scan `id` out, or null when it reads
 * it or there is no scan. The gather reads only shown, unlocked layers, and of
 * several only those it may combine, so a report measured while its scan is
 * hidden or locked would carry another layer's points under its name. The
 * shell wires this as {@link ScanRouteGeometryPort.leftOut}.
 *
 * A scan is drawn hidden either by its own Show checkbox or because another
 * layer is isolated, which hides every other layer whatever its checkbox says.
 * With `view` given, the reason names each cause that applies. Without it, a
 * hidden scan reads as hidden.
 *
 * Each reason is checked against which layers the gather would read once it
 * is followed: the scan shown and unlocked, and, for an isolate, every other
 * layer drawn as its own checkbox says. When the other layers then shown still
 * cannot be measured together with the scan, the reason says so and names the
 * step that removes that cause too: hide or lock them, or press Isolate on
 * this scan. A reason names causes and steps only. Whether the gather then
 * keeps points (the clip box) or settles a frame is not checked here, so no
 * reason says that its step measures the scan; the report gives the next
 * reason when one remains.
 */
export function reportScanLeftOut(
  layers: ReportScanLayers,
  id: string | null,
  view?: ReportScanVisibility,
): string | null {
  if (!id || layers.gatherReads(id)) return null;
  const known = layers.getCloud(id) !== undefined;
  const hidden = known && !layers.isCloudVisible(id);
  const locked = known && layers.isCloudLocked(id);
  if (hidden && view && view.solo !== null && view.solo !== id) {
    const ownHidden = view.visible.get(id) === false;
    const apart = !layers.gatherReads(id, (k) => view.visible.get(k) !== false);
    if (ownHidden && locked) return apart ? REPORT_SCAN_ISOLATED_HIDDEN_LOCKED_APART : REPORT_SCAN_ISOLATED_HIDDEN_LOCKED;
    if (ownHidden) return apart ? REPORT_SCAN_ISOLATED_HIDDEN_APART : REPORT_SCAN_ISOLATED_HIDDEN;
    if (locked) return apart ? REPORT_SCAN_ISOLATED_LOCKED_APART : REPORT_SCAN_ISOLATED_LOCKED;
    return apart ? REPORT_SCAN_ISOLATED_APART : REPORT_SCAN_ISOLATED;
  }
  if (!hidden && !locked) return REPORT_SCAN_NOT_COMBINED;
  const apart = !layers.gatherReads(id, (k) => layers.isCloudVisible(k));
  if (hidden && locked) return apart ? REPORT_SCAN_HIDDEN_LOCKED_APART : REPORT_SCAN_HIDDEN_LOCKED;
  if (hidden) return apart ? REPORT_SCAN_HIDDEN_APART : REPORT_SCAN_HIDDEN;
  return apart ? REPORT_SCAN_LOCKED_APART : REPORT_SCAN_LOCKED;
}

/** Re-route only after the resident cloud grows by this factor (cheap gate). */
export const SCAN_REROUTE_GROWTH = 1.4;
/** Points the routing gather is capped at: enough to classify and measure. */
export const ROUTE_GATHER_POINTS = 60_000;
/** Debounce for a burst of node-ready events before a streaming re-route. */
export const REROUTE_DEBOUNCE_MS = 500;
/** Debounce for a burst of clip edits (a held arrow key, a handle drag) before the report is measured again. */
export const CLIP_REMEASURE_DEBOUNCE_MS = 200;

/** The resident geometry a route reads. */
export interface RouteGeometry {
  readonly positions: Float32Array;
  readonly classification?: Uint8Array;
  readonly verticalAxisHint?: 'z';
  /** The axis the scan stores as up. The gathered points are Z-up either way. */
  readonly sourceUpAxis?: 'z' | 'y';
  readonly residentOnly: boolean;
  readonly totalPoints: number;
  /**
   * Present when a clip box was on: the gather holds only points it keeps.
   * `keptSources` lists the layers (by source object) it keeps any point of.
   */
  readonly clip?: { readonly kept: number; readonly mode: AnalysedClip['mode']; readonly keptSources?: readonly object[] };
  /** Gathered points left out as Withheld; they count as read. */
  readonly withheldExcludedCount?: number;
  /** The layers the gather read, keyed by cloud id. */
  readonly sourceEpochs?: Readonly<Record<string, number>>;
}

export interface ScanRouteGeometryPort {
  /** Up to `maxPoints` resident points, or null when nothing can be gathered. */
  gatherForRouting(maxPoints: number): RouteGeometry | null;
  residentPointTotal(): number;
  /** Whether the scan carries RGB, asked of the streaming cloud first. */
  hasRgb(): boolean;
  /**
   * Why the last gather declined the scan's frame (the Viewer's
   * `terrainGatherDecline`), or null. Absent reads as no reason.
   */
  declineReason?(): string | null;
  /**
   * Why the gather would leave the active scan's own points out (it is hidden
   * or locked, or not combined with the other shown layers), or null when it
   * reads them. While there is a reason the report is not measured, so it does
   * not show other layers' points alone under this scan's name. Absent reads as null.
   */
  leftOut?(): string | null;
  /**
   * The active scan's source object, as the gather's `clip.keptSources` holds
   * it, or null when unknown. A clip that keeps none of it leaves the report
   * unmeasured rather than measured from other layers. Absent skips the check.
   */
  ownSource?(): object | null | undefined;
  /**
   * A layer's source object by cloud id, as `clip.keptSources` holds it. Under a
   * clip, a layer whose source the clip keeps no point of is not named in the
   * report. Absent, or null for an id, keeps the layer named.
   */
  sourceOf?(id: string): object | null | undefined;
  /**
   * A key for the set of layers the gather reads (shown, unlocked, combined).
   * Hiding, locking or showing any layer that changes it measures the report
   * again, so neither the panel nor the PDF keeps figures from another set.
   * Absent reads as one unchanging set.
   */
  gatherKey?(): string;
}

/**
 * The unit facts routing reads from the resolved frame.
 *
 * Space and object metrics scale the vertical axis by the vertical unit, which a
 * compound CRS states separately, and fall back to the horizontal factor when
 * none is declared. A vertical unit that IS declared but cannot be read is a
 * different case: the horizontal factor is not evidence about Z. The metrics
 * then run as for an unconfirmed unit, in source units and labelled so, rather
 * than printing metres that nothing established.
 */
export function routeUnitFrame(
  context: () => SpatialContext,
  /**
   * The active scan's resolved CRS, the record the routing gather settles its
   * up axis from. Read whole: the spatial context does not carry the WKT, and a
   * CRS whose horizontal part did not resolve still counts as a horizontal
   * reference there by its WKT. Omitted, no `horizontalCrs` is offered.
   */
  resolved?: () => LayerCrs | null | undefined,
): Pick<ScanRouteFramePort, 'linearUnitToMetres' | 'verticalUnitToMetres' | 'linearUnitKnown' | 'groundGrid' | 'heightUnitAssumed' | 'horizontalCrs'> {
  return {
    linearUnitToMetres: () => context().linearUnitToMetres,
    verticalUnitToMetres: () => {
      const c = context();
      return verticalMetresPerUnit(c, 'horizontal') ?? c.linearUnitToMetres;
    },
    linearUnitKnown: () => {
      const c = context();
      return c.linearUnitKnown && c.verticalScaleState !== 'invalid';
    },
    groundGrid: () => {
      const c = context();
      return c.verticalScaleState === 'invalid' ? null : mercatorGridOfContext(c);
    },
    heightUnitAssumed: () => context().verticalScaleState === 'absent',
    ...(resolved ? { horizontalCrs: () => hasHorizontalCrs(resolved()) } : {}),
  };
}

export interface ScanRouteFramePort {
  linearUnitToMetres(): number;
  /**
   * Metres per source unit on the VERTICAL axis, which a compound CRS states
   * separately (a metre grid over US-survey-foot heights). Space and object
   * metrics scaled every axis by the horizontal factor, so a 3.00 m ceiling
   * stored as 9.843 ft was reported as 9.84 m and a 50 m² room as 492 m³.
   * Equal to `linearUnitToMetres` on a single-unit CRS, which is every
   * ordinary scan, so those figures are unchanged.
   */
  verticalUnitToMetres(): number;
  linearUnitKnown(): boolean;
  /** The Mercator grid the scan is on, when its units are not ground metres; absent or null otherwise. */
  groundGrid?(): string | null;
  /** Whether no height unit is declared, so heights on a {@link groundGrid} use the grid's; absent reads as declared. */
  heightUnitAssumed?(): boolean;
  /**
   * Whether the resolved CRS fixes a horizontal reference. The routing gather
   * settles its up axis by the same rule (`gatherUpAxis.ts`): under one, a glTF
   * is declined and a local PLY or OBJ is read as stored instead of rotated, so
   * the routed points can change while the unit factors do not. Absent reads as
   * no horizontal reference.
   */
  horizontalCrs?(): boolean;
  exportTargetId(): string | null;
  crsRevision(): number;
  /**
   * The clip box in force as a key: empty with no clip, and different after the
   * clip is turned on or off, moved, resized or switched to the other side. The
   * routing gather reads the same clip. Absent reads as no clip.
   */
  clipKey?(): string;
  /** The export basename for the current scan. */
  basename(): string;
  /** The display name of an open layer, by cloud id; null when it is not open. */
  layerName?(id: string): string | null;
  /** The truncation record of an open scan, loaded or streamed, by its id; null for a complete read. */
  truncation?(id: string): Truncation | null | undefined;
}

/** The composed capture verdict the Inspector, report and exports state. */
export interface ScanRouteVerdictPort {
  get(): SpaceKind | null;
  set(verdict: SpaceKind | null): void;
}

export type ScanTypeArgs = readonly [ScanTypeOverride, SpaceKind | null, ScanTypeDisabledReasons | undefined, boolean];

/**
 * Where the route lands. A panel may not be mounted yet; the view records the
 * intent and replays it when the panel arrives, which is its concern, not the
 * route's.
 */
export interface ScanRouteViewPort {
  setObjectScanType(args: ScanTypeArgs): void;
  setAnalyseScanType(args: ScanTypeArgs): void;
  /** `unmeasured` is why an empty report has no figures, when the gather said why. */
  /** `combinedScans` is how many shown scans the figures combine, when more than one. */
  showSpace(space: SpaceMetrics | null, shape: ScanShape | null, unmeasured?: string, combinedScans?: number): void;
  showObject(object: ObjectMetrics | null, space: SpaceMetrics | null, shape: ScanShape | null, unmeasured?: string, combinedScans?: number): void;
  setObjectVisible(visible: boolean): void;
  /** Also drops any pending panel-visibility restore: the route owns panel state. */
  setAnalyseVisible(visible: boolean): void;
  setDockAnalyse(enabled: boolean, active: boolean): void;
  /** The explicit "run terrain anyway" hatch: mount, expand, then run. */
  expandAnalyseAndRunTerrain(): void;
}

/**
 * The exact inputs behind the on-screen space or object report, so the panel's
 * export buttons build from the same positions, metrics and unit factor.
 */
/** The component index each detected up-axis name refers to. */
const UP_AXIS_INDEX: Readonly<Record<'x' | 'y' | 'z', 0 | 1 | 2>> = { x: 0, y: 1, z: 2 };

export interface SpaceExportContext {
  readonly positions: Float32Array;
  readonly space: SpaceMetrics;
  readonly object: ObjectMetrics | null;
  readonly spaceKind: 'interior' | 'object';
  readonly unitToMetres: number;
  /** Metres per source unit on the VERTICAL axis; see {@link ScanRouteFramePort}. */
  readonly verticalUnitToMetres: number;
  readonly unitKnown: boolean;
  /** The Mercator grid the scan is on, when its units are not ground metres. */
  readonly groundGrid?: string;
  readonly targetId: string | null;
  readonly crsRevision: number;
  /** The clip box the figures were measured under; see {@link ScanRouteFramePort.clipKey}. */
  readonly clipKey: string;
  readonly upAxis: SpaceMetrics['up'];
  /** The axis the scan stores as up; `positions` are Z-up. */
  readonly storedUpAxis?: 'z' | 'y';
  readonly basename: string;
  /** The other layers the gather read, by name, captured at the gather; absent for one layer. */
  readonly combinedWith?: readonly string[];
  /** Truncation note for the routed scan; absent for a complete read and for several scans. */
  readonly coverageNote?: string;
  /** The routed scan's points read and declared; absent for a complete read and for several scans. */
  readonly truncation?: Truncation;
  /** The same of each truncated scan when the gather read several, by name; absent when all were read whole. */
  readonly truncations?: readonly NamedTruncation[];
  /** The clip box the points were read under; absent with no clip. */
  readonly clip?: AnalysedClip;
}

/** What a settled streaming poll can tell the route about the resident cloud. */
export interface SettledStreamingFacts {
  readonly hierarchyDepth: number;
  readonly residentPointCount: number;
  residentAtDepth(depth: number): boolean;
}

/** What a space or object report is measured from. */
interface ReportInputs {
  /** The coordinator's own copy of the routed points, in the scan's source units. */
  readonly points: Float32Array;
  readonly shape: ScanShape;
  readonly storedUpAxis?: 'z' | 'y';
  readonly spaceKind: 'interior' | 'object';
  readonly hasRgb: boolean;
  /** Every loaded point, the count the report shows as loaded. */
  readonly totalPoints: number;
  /**
   * The loaded points the measured ones stand for, by the gather's one scale
   * rule: under a clip box the ones it kept, less the Withheld share the gather
   * read and left out. Scales density and spacing only.
   */
  readonly densitySourceCount: number;
  /** The clip box that limited `densitySourceCount`; absent with no clip. */
  readonly clip?: AnalysedClip;
  readonly residentOnly: boolean;
  /** The layers the gather read, keyed by cloud id. */
  readonly sourceEpochs?: Readonly<Record<string, number>>;
  /** The ids of the layers that gave points to the measured set. */
  readonly contributors?: readonly string[];
}

/** The frame facts a report's figures depend on. */
interface ReportFrame {
  readonly unitToMetres: number;
  readonly verticalUnitToMetres: number;
  readonly unitKnown: boolean;
  readonly groundGrid: string | null;
  /** True only on a {@link groundGrid}, whose report states it. */
  readonly heightUnitAssumed: boolean;
  readonly horizontal: boolean;
}

/** The report the Object panel shows: its kind, its scan, the CRS revision, clip box and frame it was measured under. */
interface ShownReport {
  readonly spaceKind: 'interior' | 'object';
  readonly targetId: string | null;
  readonly crsRevision: number;
  readonly clipKey: string;
  /** Null for the empty state: nothing was measured. */
  readonly measured: ReportFrame | null;
  /** Why the gather left the scan out when this report was shown, or null. */
  readonly leftOut: string | null;
  /** Which layers the gather read when this report was shown (`gatherKey`). */
  readonly readKey: string;
}

/** The routing sample: the gather, its points and the shape read from them. */
interface RouteSample {
  readonly gathered: RouteGeometry | null;
  readonly points: Float32Array | null;
  readonly shape: ScanShape | null;
  /** Why the gather would leave the scan out, in which case nothing was gathered. */
  readonly leftOut: string | null;
  /** The clip box keeps other layers' points but none of the scan's own. */
  readonly clipDropsOwn?: boolean;
}

export interface ScanRouteCoordinatorDeps {
  readonly routing: ScanRouteService;
  readonly geometry: ScanRouteGeometryPort;
  readonly frame: ScanRouteFramePort;
  readonly verdict: ScanRouteVerdictPort;
  readonly view: ScanRouteViewPort;
  /** Diagnostic sink for the `?debug` verdict line; absent means silent. */
  readonly log?: (line: string) => void;
  /** The shape classifier; defaults to the real one, injectable for tests. */
  readonly classify?: typeof classifyScanShape;
}

export interface ScanRouteCoordinator {
  /**
   * Route the current geometry. `initial` bypasses the verdict-change and
   * pinned no-op guards (open, manual override); `settled` marks THE settled
   * verdict of a streaming scan. Returns whether the settled one-shot is spent.
   */
  applyRoute(initial: boolean, settled?: boolean): boolean;
  /** A manual "Treat as" choice: pins the route and re-applies at once. */
  setTypeOverride(override: ScanTypeOverride): void;
  /** A scan opened: clear per-scan state and route its open-time geometry. */
  beginScan(settled: boolean): void;
  /** A streaming node landed: growth-gated, debounced re-route. */
  onStreamingNodeReady(): void;
  /** The streaming scheduler reports a settled view: the one-shot re-evaluation. */
  onStreamingSettled(facts: SettledStreamingFacts): void;
  /** The scan closed: cancel and forget everything per-scan. */
  reset(): void;
  /**
   * The active scan's CRS changed. When the unit factors, the unit-known flag
   * or the horizontal reference moved, gather and measure the on-screen space
   * or object report again as a reopen would, keeping the route's kind; a
   * gather the new frame declines shows the empty report and drops the export
   * context. The same happens when the clip box in force is not the one the
   * report was measured under. Otherwise the figures stand and only the export
   * stamp moves. A report already stamped with this revision is left alone; a
   * report measured for another scan is measured again for the active one.
   */
  remeasureForFrame(): void;
  /**
   * The clip box changed. After a short debounce, gather and measure the
   * on-screen space or object report again under the clip now in force, keeping
   * the route's kind, so its figures, its density note and the floor plan an
   * export traces all read the clip now in force. A report already measured
   * under this clip is left alone. The shell also calls this when the active
   * scan changes: a report measured for another scan is then measured again
   * for the active one.
   */
  remeasureForClip(): void;
  /**
   * A layer was shown, hidden, locked or unlocked. When that changes the set of
   * layers the gather reads, or whether it reads the report's own scan, measure
   * the report again at once: the empty report says why while the scan is left
   * out, and the figures come back when it is read again. A report measured
   * for another scan than the active one is measured again for the active scan.
   */
  remeasureForLayers(): void;
  /**
   * The export context of the report on screen. A report measured under another
   * clip box than the one in force, before its scan was hidden, locked, shown
   * or unlocked, or for another scan than the active one, is measured again first.
   */
  spaceExport(): SpaceExportContext | null;
  /** True once a settled auto-mode verdict soft-committed the control. */
  detectionCommitted(): boolean;
}

/**
 * The "Treat as" segments disabled for a detected verdict, with the reason:
 * running contours on a room or an object is misleading, and the explicit
 * "Run terrain contours anyway" hatch remains the way past it.
 */
export function treatAsDisabledFor(detected: SpaceKind | null): ScanTypeDisabledReasons | undefined {
  return detected === 'interior' || detected === 'object'
    ? {
        terrain:
          (detected === 'interior'
            ? 'This scan reads as an interior'
            : 'This scan reads as a compact object') +
          ': terrain analysis would be misleading. ' +
          "Use 'Run terrain contours anyway' to override.",
      }
    : undefined;
}

export function createScanRouteCoordinator(deps: ScanRouteCoordinatorDeps): ScanRouteCoordinator {
  const { routing, geometry, frame, verdict, view } = deps;
  const classify = deps.classify ?? classifyScanShape;
  let lastRouteResident = 0;
  let streamingSettledRouted = false;
  let settleAttempts = 0;
  let lastSettleResident = -1;
  let lastSettleUndecided = false;
  let scanDetectionCommitted = false;
  let lastSpaceExport: SpaceExportContext | null = null;
  // The report on screen, so a CRS change can tell whether it must be gathered
  // and measured again (see `remeasureForFrame`).
  let shownReport: ShownReport | null = null;
  // The scan the route chose the report's kind for, so another scan made
  // active is classified before it is measured as that kind.
  let routedTarget: string | null = null;
  // On Auto, the route was moved because another scan was made active, so the
  // route follows the active scan from then on (see `measureForActiveScan`).
  let followActive = false;
  // The kind of the empty report a terrain route left in the hidden Object
  // panel, which the Objects & Space card still opens; it is measured again
  // when a layer change lets the gather read another scan made active.
  let leftEmptyKind: 'interior' | 'object' | null = null;
  // The last route applied hid the Object panel (a terrain route), so its
  // scan has no space or object report of its own.
  let terrainRouted = false;
  // A clip re-measure waiting out its debounce.
  let clipTimer: ReturnType<typeof setTimeout> | null = null;
  const clipNow = (): string => frame.clipKey?.() ?? '';
  const leftOutNow = (): string | null => geometry.leftOut?.() ?? null;
  const readNow = (): string => geometry.gatherKey?.() ?? '';
  const cancelClipRemeasure = (): void => {
    if (clipTimer !== null) clearTimeout(clipTimer);
    clipTimer = null;
  };

  const currentFrame = (): ReportFrame => {
    const groundGrid = frame.groundGrid?.() ?? null;
    return {
      unitToMetres: frame.linearUnitToMetres(),
      verticalUnitToMetres: frame.verticalUnitToMetres(),
      unitKnown: frame.linearUnitKnown(),
      groundGrid,
      heightUnitAssumed: groundGrid !== null && (frame.heightUnitAssumed?.() ?? false),
      horizontal: frame.horizontalCrs?.() ?? false,
    };
  };
  const sameFrame = (a: ReportFrame, b: ReportFrame): boolean =>
    a.unitToMetres === b.unitToMetres && a.verticalUnitToMetres === b.verticalUnitToMetres
    && a.unitKnown === b.unitKnown && a.groundGrid === b.groundGrid && a.heightUnitAssumed === b.heightUnitAssumed && a.horizontal === b.horizontal;

  const clearPerScan = (): void => {
    streamingSettledRouted = false;
    settleAttempts = 0;
    lastSettleResident = -1;
    lastSettleUndecided = false;
    scanDetectionCommitted = false;
  };

  /** What the report says of the files that were not read whole: one scan as it is, several by name. */
  function truncationFields(scans: readonly { readonly id: string | null; readonly name: string }[]): Pick<SpaceExportContext, 'coverageNote' | 'truncation' | 'truncations'> {
    const cuts = scans.flatMap(({ id, name }): NamedTruncation[] => {
      const truncation = id === null ? null : truncationOf({ metadata: { truncation: frame.truncation?.(id) ?? undefined } });
      return truncation ? [{ name, truncation }] : [];
    });
    if (cuts.length === 0) return {};
    return scans.length > 1 ? { truncations: cuts } : { coverageNote: truncationText(cuts[0].truncation), truncation: cuts[0].truncation };
  }

  /**
   * Measure the routed points under the CURRENT unit frame, show the space or
   * object report and record its export context. A route and a CRS change on
   * the routed scan both come through here, so they cannot measure differently.
   */
  function measureReport(inputs: ReportInputs): void {
    const { points, shape, spaceKind } = inputs;
    const measured = currentFrame();
    const { unitToMetres, verticalUnitToMetres, groundGrid: grid, heightUnitAssumed } = measured;
    const unitKnown = frame.linearUnitKnown();
    const space = spaceMetrics(points, {
      upAxis: shape.up,
      spaceKind,
      unitToMetres,
      verticalUnitToMetres,
      unitKnown,
      ...(grid !== null ? { groundGrid: grid, heightUnitAssumed } : {}),
      hasRgb: inputs.hasRgb,
      sourcePointCount: inputs.totalPoints,
      densitySourceCount: inputs.densitySourceCount,
      densitySourceClipped: inputs.clip !== undefined,
      residentOnly: inputs.residentOnly,
    });
    const object =
      spaceKind === 'object'
        ? objectMetrics(
            // On a Mercator grid the box is measured in the grid's unit on all three axes.
            positionsInMetres(points, grid !== null ? knownUnit(1) : resolveLinearUnitScale(unitToMetres, unitKnown), {
              metresPerUnit: grid !== null ? verticalUnitToMetres / unitToMetres : verticalUnitToMetres,
              axis: UP_AXIS_INDEX[shape.up],
            }),
            { sourcePointCount: inputs.densitySourceCount },
          )
        : null;
    // Other shown layers the gather read, named now so a later close does not change the report.
    const own = frame.exportTargetId();
    const others = (inputs.contributors ?? Object.keys(inputs.sourceEpochs ?? {})).filter((id) => id !== own);
    const combinedWith = others.map((id) => frame.layerName?.(id) || id);
    const combined = combinedWith.length > 0 ? combinedWith.length + 1 : 0;
    if (spaceKind === 'interior') {
      if (combined) view.showSpace(space, shape, undefined, combined);
      else view.showSpace(space, shape);
    } else if (combined) view.showObject(object, space, shape, undefined, combined);
    else view.showObject(object, space, shape);
    const clipKey = clipNow();
    shownReport = { spaceKind, targetId: frame.exportTargetId(), crsRevision: frame.crsRevision(), clipKey, measured, leftOut: null, readKey: readNow() };
    lastSpaceExport = {
      positions: points,
      space,
      object,
      spaceKind,
      targetId: frame.exportTargetId(),
      crsRevision: frame.crsRevision(),
      clipKey,
      unitToMetres,
      verticalUnitToMetres,
      unitKnown,
      ...(grid !== null ? { groundGrid: grid } : {}),
      upAxis: shape.up,
      ...(inputs.storedUpAxis ? { storedUpAxis: inputs.storedUpAxis } : {}),
      basename: frame.basename() || 'scan',
      ...(combinedWith.length > 0 ? { combinedWith } : {}),
      ...(inputs.clip ? { clip: inputs.clip } : {}),
      ...truncationFields([{ id: own, name: frame.basename() || 'scan' }, ...others.map((id, i) => ({ id, name: combinedWith[i]! }))]),
    };
  }

  /** Gather the routing sample and read its shape. Both are best effort. */
  function routeSample(): RouteSample {
    // The scan's own points are not in the gather: read nothing rather than another layer's.
    const leftOut = leftOutNow();
    if (leftOut !== null) return { gathered: null, points: null, shape: null, leftOut };
    let clipDropsOwn = false;
    let shape: ScanShape | null = null;
    let gathered: RouteGeometry | null = null;
    // One transport read of the gathered array serves the whole route.
    let points: Float32Array | null = null;
    try {
      gathered = geometry.gatherForRouting(ROUTE_GATHER_POINTS);
      const kept = gathered?.clip?.keptSources;
      const own = kept ? geometry.ownSource?.() : null;
      // The box keeps only other layers' points: measure nothing under this scan's name.
      clipDropsOwn = !!kept && own != null && !kept.includes(own);
      if (gathered && !clipDropsOwn) {
        const { positions } = gathered;
        points = positions;
        shape = classify(positions, {
          classification: gathered.classification,
          verticalAxis: gathered.verticalAxisHint,
        });
      }
    } catch {
      shape = null; // classification is best effort; terrain analysis is the fallback
    }
    return { gathered, points, shape, leftOut: null, clipDropsOwn };
  }

  /**
   * Show the `spaceKind` report from a routing sample: measured when the sample
   * has points and a shape, else the empty state, which still carries the
   * "Treat as" control and the run-anyway hatch, with no export context.
   */
  /** The layers the gather read that gave points to it: under a clip, only those it kept points of. */
  function contributorsOf(gathered: RouteGeometry): string[] {
    const ids = Object.keys(gathered.sourceEpochs ?? {});
    const kept = gathered.clip?.keptSources;
    if (!kept || !geometry.sourceOf) return ids;
    return ids.filter((id) => {
      const source = geometry.sourceOf!(id);
      return source == null || kept.includes(source);
    });
  }

  function showReport(spaceKind: 'interior' | 'object', sample: RouteSample): void {
    const { gathered, points, shape } = sample;
    if (gathered && points && shape && !sample.clipDropsOwn) {
      measureReport({
        // Copied, so a later streaming buffer reuse cannot corrupt the report's inputs.
        points: Float32Array.from(points),
        shape,
        ...(gathered.sourceUpAxis ? { storedUpAxis: gathered.sourceUpAxis } : {}),
        spaceKind,
        hasRgb: geometry.hasRgb(),
        totalPoints: gathered.totalPoints,
        // Under a clip the points kept, less the share left out as Withheld,
        // which the gather read: the same rule as the terrain density scale.
        densitySourceCount: gatherReportSourceCount(points.length / 3, gathered),
        ...(gathered.clip ? { clip: { kept: gathered.clip.kept, total: gathered.totalPoints, mode: gathered.clip.mode } } : {}),
        residentOnly: gathered.residentOnly,
        ...(gathered.sourceEpochs ? { sourceEpochs: gathered.sourceEpochs, contributors: contributorsOf(gathered) } : {}),
      });
      return;
    }
    showEmpty(spaceKind, gathered, sample.leftOut, sample.clipDropsOwn);
  }

  /** The empty `spaceKind` report, with why the scan was left out or the gather declined. */
  function showEmpty(spaceKind: 'interior' | 'object', gathered: RouteGeometry | null, leftOut: string | null = null, clipDropsOwn = false, mismatch: string | null = null): void {
    lastSpaceExport = null;
    shownReport = { spaceKind, targetId: frame.exportTargetId(), crsRevision: frame.crsRevision(), clipKey: clipNow(), measured: null, leftOut, readKey: readNow() };
    // A gather that declined the frame says why. The reason is worded for
    // terrain analysis, so the report states only its cause.
    const declined = gathered || leftOut ? null : geometry.declineReason?.();
    // With layers left out (hidden, locked or not combined), a box that keeps
    // none of the points read may still keep theirs, so the report names its own scan.
    const clipEmpty = clipDropsOwn || clipDeclineLeftLayersOut(declined);
    const why: [] | [string] = leftOut ? [leftOut] : mismatch ? [mismatch] : clipEmpty ? [REPORT_SCAN_CLIP_EMPTY] : declined ? [gatherDeclineCause(declined)] : [];
    if (spaceKind === 'interior') view.showSpace(null, null, ...why);
    else view.showObject(null, null, null, ...why);
  }

  /**
   * Measure the shown report again when the clip in force is not the one it was
   * measured under, when the gather now reads the scan it left out (or the
   * other way round), or when any layer was shown, hidden, locked or unlocked
   * since, which can change the set of layers the gather reads. A report
   * measured for another scan than the active one is measured again for the
   * active scan (see `measureForActiveScan`), so the page and its export never
   * show or refuse figures stamped for a scan that is no longer active.
   */
  function remeasureClipNow(): void {
    cancelClipRemeasure();
    const shown = shownReport;
    if (!shown) return remeasureLeftEmpty();
    const sameScan = shown.targetId === frame.exportTargetId();
    if (sameScan && shown.clipKey === clipNow() && shown.leftOut === leftOutNow() && shown.readKey === readNow()) return;
    if (!sameScan || frame.exportTargetId() !== routedTarget) return measureForActiveScan(shown.spaceKind);
    showReport(shown.spaceKind, routeSample()); // the routing gather reads the clip now in force
  }

  /**
   * The empty report a terrain route left behind on Auto is measured for the
   * active scan once the gather reads it (another layer was locked, hidden or
   * removed), so the card no longer gives a step that is already done. A
   * manual Terrain pick or a pinned route keeps its page: the report is not
   * measured as another kind than the user chose.
   */
  function remeasureLeftEmpty(): void {
    const kind = leftEmptyKind;
    if (!kind || routing.typeOverride !== 'auto' || routing.pinned) return;
    if (frame.exportTargetId() === routedTarget || leftOutNow() !== null) return;
    leftEmptyKind = null;
    measureForActiveScan(kind);
  }

  /**
   * Measure the report for the active scan after the active scan changed. The
   * report's kind came from the routed scan, so on Auto another scan is
   * classified first: one that reads as another kind is routed as it reads
   * (a terrain scan gets the terrain Analyse page), so the "Treat scan as"
   * control and the page shown agree. A pinned route keeps its page and shows
   * the empty report with the reason. The control follows the active scan.
   */
  function measureForActiveScan(spaceKind: 'interior' | 'object'): void {
    const sample = routeSample();
    const detected: SpaceKind | null = sample.shape ? (sample.shape.nonTerrain ? sample.shape.spaceKind : 'terrain') : null;
    const auto = routing.typeOverride === 'auto';
    const routed = frame.exportTargetId() === routedTarget;
    if (!routed && auto && !routing.pinned && detected !== null && detected !== spaceKind) {
      followActive = true;
      applyRoute(true);
      return;
    }
    const args: ScanTypeArgs = routed
      ? [routing.typeOverride, verdict.get(), treatAsDisabledFor(detected), auto && scanDetectionCommitted]
      : [routing.typeOverride, auto ? detected : spaceKind, treatAsDisabledFor(detected), false];
    view.setObjectScanType(args);
    view.setAnalyseScanType(args);
    if (routed && terrainRouted) {
      // Back on the terrain-routed scan: it has no space or object report, so
      // the state its route left is restored, as `applyRoute` leaves it.
      showEmpty(spaceKind, sample.gathered, sample.leftOut);
      leftEmptyKind = spaceKind;
      lastSpaceExport = null;
      shownReport = null;
      return;
    }
    if (!routed && auto && detected !== null && detected !== spaceKind) {
      showEmpty(spaceKind, sample.gathered, null, false, reportKindMismatch(spaceKind, detected));
    } else showReport(spaceKind, sample);
  }

  function applyRoute(initial: boolean, settled = false): boolean {
    // A pinned route (manual override or "run anyway") never moves for a
    // streaming re-evaluation; the one-shot is spent.
    if (!initial && routing.pinned) return true;
    const sample = routeSample();
    const { shape } = sample;
    const routePositions = sample.points;
    if (deps.log && shape) {
      deps.log(
        `[scan-type] ${initial ? 'open' : 're-route'} verdict=${shape.nonTerrain ? shape.spaceKind : 'terrain'} ` +
          `up=${shape.up} aspect=${shape.aspect.toFixed(2)} overhang=${Math.round(shape.overhangFraction * 100)}% ` +
          `wall=${Math.round(shape.wallCoverage * 100)}% floor=${Math.round(shape.floorCoverage * 100)}% ` +
          `ceil=${Math.round(shape.ceilingCoverage * 100)}% topVeg=${Math.round(shape.topVegFraction * 100)}% ` +
          `sampled=${routePositions ? routePositions.length / 3 : 0} resident=${geometry.residentPointTotal()}`,
      );
    }
    const detected: SpaceKind | null = shape ? (shape.nonTerrain ? shape.spaceKind : 'terrain') : null;
    const plan = planScanRoute({
      detected,
      override: routing.typeOverride,
      initial,
      lastVerdict: verdict.get(),
      pinned: routing.overridden,
      settled,
    });
    if (plan.commitDetected !== null) scanDetectionCommitted = true;
    if (settled) lastSettleUndecided = detected === null;
    const oneShotSpent = settleOneShotSpent({
      detected,
      override: routing.typeOverride,
      pinned: routing.overridden,
      applied: plan.apply,
      committed: plan.commitDetected !== null,
      attempts: settleAttempts,
    });
    if (!plan.apply) {
      if (plan.commitDetected !== null) {
        const args: ScanTypeArgs = [routing.typeOverride, plan.commitDetected, treatAsDisabledFor(detected), true];
        view.setObjectScanType(args);
        view.setAnalyseScanType(args);
      }
      return oneShotSpent;
    }
    const effective = plan.effective;
    verdict.set(effective);
    routedTarget = frame.exportTargetId();
    terrainRouted = !plan.showObjectPanel;

    if (plan.showObjectPanel) {
      leftEmptyKind = null;
      // A forced non-terrain route with no usable geometry right now shows the
      // empty state (see `showReport`).
      showReport(effective === 'interior' ? 'interior' : 'object', sample);
    } else {
      // A report from an earlier route must not stay behind in the hidden
      // panel, where reopening it would show figures for another scan.
      if (shownReport) showEmpty(shownReport.spaceKind, sample.gathered, sample.leftOut);
      leftEmptyKind = shownReport?.spaceKind ?? leftEmptyKind;
      lastSpaceExport = null;
      shownReport = null;
    }
    view.setObjectVisible(plan.showObjectPanel);
    view.setAnalyseVisible(plan.showAnalysePanel);
    view.setDockAnalyse(true, plan.showAnalysePanel);
    const committed = routing.typeOverride === 'auto' && scanDetectionCommitted;
    const args: ScanTypeArgs = [routing.typeOverride, effective, treatAsDisabledFor(detected), committed];
    view.setObjectScanType(args);
    view.setAnalyseScanType(args);
    if (plan.runTerrain) view.expandAnalyseAndRunTerrain();
    return oneShotSpent;
  }

  return {
    applyRoute,
    setTypeOverride(override) {
      routing.setTypeOverride(override);
      // Any click clears the soft-commit: a pick shows that pick, Auto re-detects.
      scanDetectionCommitted = false;
      applyRoute(true);
    },
    beginScan(settled) {
      cancelClipRemeasure();
      followActive = false;
      routing.reset();
      clearPerScan();
      verdict.set(null);
      lastRouteResident = geometry.residentPointTotal();
      applyRoute(true, settled);
    },
    onStreamingNodeReady() {
      if (routing.pinned) return;
      const resident = geometry.residentPointTotal();
      if (resident < lastRouteResident * SCAN_REROUTE_GROWTH) return;
      lastRouteResident = resident;
      routing.schedule(() => applyRoute(false), REROUTE_DEBOUNCE_MS);
    },
    onStreamingSettled(facts) {
      // Depth gate: the scheduler reads settled at the root long before the
      // cloud fills in, so the evaluation waits for the hierarchy's own depth.
      // Spend on a landed verdict only: a refused or undecidable frame keeps
      // the one-shot armed for a later poll, gated on the resident set
      // changing and bounded by the retry cap inside the spend rule.
      if (streamingSettledRouted) return;
      if (!facts.residentAtDepth(settleTargetDepth(facts.hierarchyDepth))) return;
      const resident = facts.residentPointCount;
      if (settleAttempts === 0 || resident !== lastSettleResident || lastSettleUndecided) {
        settleAttempts++;
        lastSettleResident = resident;
        streamingSettledRouted = applyRoute(false, true);
      }
    },
    reset() {
      cancelClipRemeasure();
      followActive = false;
      leftEmptyKind = null;
      terrainRouted = false;
      routing.cancelScheduled();
      routing.reset();
      clearPerScan();
      lastRouteResident = 0;
      lastSpaceExport = null;
      shownReport = null;
      routedTarget = null;
      verdict.set(null);
    },
    remeasureForFrame() {
      const shown = shownReport;
      if (!shown) return;
      // A report for another scan is measured again for the active one.
      if (shown.targetId !== frame.exportTargetId()) return remeasureClipNow();
      const revision = frame.crsRevision();
      if (shown.crsRevision === revision) return;
      const last = lastSpaceExport;
      // A clip change missed while another scan was active is measured here too.
      if (last && shown.measured && shown.readKey === readNow() && sameFrame(shown.measured, currentFrame()) && shown.clipKey === clipNow() && leftOutNow() === null) {
        // The same units and horizontal reference (a layer round trip, or a
        // pick with the same factors): the figures stand, so the panel is not
        // rebuilt and only the stamp moves.
        shownReport = { ...shown, crsRevision: revision };
        lastSpaceExport = { ...last, crsRevision: revision };
        return;
      }
      // The frame decides the gather as well as the units, so gather again as
      // a reopen would. The route itself does not move.
      if (frame.exportTargetId() !== routedTarget) return measureForActiveScan(shown.spaceKind);
      showReport(shown.spaceKind, routeSample());
    },
    remeasureForClip() {
      if (!shownReport) {
        // A terrain route taken on Auto because its scan was made active routes
        // again, by detection, when another scan is made active.
        if (followActive && !routing.pinned && frame.exportTargetId() !== routedTarget) applyRoute(true);
        else remeasureLeftEmpty();
        return;
      }
      cancelClipRemeasure();
      clipTimer = setTimeout(remeasureClipNow, CLIP_REMEASURE_DEBOUNCE_MS);
    },
    remeasureForLayers: remeasureClipNow,
    spaceExport() {
      // Also catches a clip change made while another scan was active, whose
      // timer found another target and ended; an unchanged clip costs nothing.
      remeasureClipNow();
      return lastSpaceExport;
    },
    detectionCommitted: () => scanDetectionCommitted,
  };
}
