/**
 * StreamingPanel.ts
 *
 * The user-facing panel for a streaming COPC scan: a metadata scan summary,
 * the live load phase and status (nodes, points, cache), and the streaming
 * controls (colour, quality, pause/resume, clear cache, full-cloud grade).
 *
 * Saved camera views are NOT here. No panel renders them: they are reached
 * through the command palette, whose actions in `src/app/actionDefinitions.ts`
 * are the only surface the bookmark store has.
 *
 * It is calm by design — a few clear sections, no technical noise. The deep
 * counters belong to the `?debug=1` overlay, not here.
 */

import { clamp01 } from '../numeric';
import { el, formatCount } from './dom';
import { createBusyScanController, type BusyScanController } from './busyScan';
import { missingPartsLine, NO_PAGE_GAPS, streamingViewStatus, type StreamingViewStatus } from './streamingViewStatus';
import { stageTrack, type StageTrack } from './litDataParts';
import type { TrackStepState } from './litTrack';
import { CURATED_LICENSE_LABELS, curatedCreditFor, curatedCreditText } from '../io/catalog/curatedLocations';
import { formatByteSize as formatBytes } from '../io/formatByteSize';
import type { ColorMode } from '../render/colorModes';
import { SUN_STREAMING_REASON } from '../render/sunShading/streamingReason';
import type { StreamingQuality } from '../render/streaming/streamingBudget';
import type { CrsInfo, CrsLinearUnit } from '../io/crs';
import { HEIGHT_UNIT_GAP_SUFFIX } from '../geo/height';
import { groundMetresPermitted, heightScale, heightUnitsPermitted, horizontalGroundRefusal, spatialContextFrom } from '../geo/SpatialContext';
import type { StreamingDiagnostics } from '../render/streaming/streamingDiagnostics';
import type { HierarchyPageGaps } from '../render/streaming/StreamingSource';

/**
 * The CRS facts the spacing row needs to state its unit honestly — a structural
 * subset of `CrsInfo`, so `cloud.crs()` (which returns a full `CrsInfo`) is
 * assignable without coupling the panel to the loader's shape.
 */
export interface SpacingCrs {
  /** Horizontal linear unit. `'unknown'` / absent ⇒ spacing shown in source units. */
  readonly linearUnit?: CrsLinearUnit;
  /** Linear unit → metres factor (1 metre, ~0.3048 foot). Used to convert feet to m. */
  readonly linearUnitToMetres?: number;
  /** A valid unit the token cannot name (centimetres, a yard): converted by its factor. */
  readonly linearUnitByFactor?: boolean;
  /** Geographic (degrees) CRS — a linear spacing is undefined. */
  readonly isGeographic?: boolean;
  /**
   * The frame names a linear unit but its X/Y are not ground metres (Web
   * Mercator grid, geocentric): spacing stays in source units.
   */
  readonly horizontalMetricRefused?: boolean;
}

/** Live status numbers for the panel. */
export interface StreamingStatus {
  loadedNodes: number;
  knownNodes: number;
  displayedPoints: number;
  /** Total in the source, or null when the source cannot state one. */
  sourcePoints: number | null;
  cacheBytes: number;
}

/** The streaming formats the panel labels a scan with. */
export type StreamingSummaryFormat = 'copc' | 'ept' | '3dtiles';

/**
 * The card title, per format. It is rebuilt on every `setSummary`, so a scan
 * opened over another one cannot keep the previous format's name, and
 * {@link DEFAULT_TITLE} is what `hide()` returns it to when no scan is
 * streaming. A format missing from this table falls back to the neutral title
 * rather than to whichever entry happened to be the else-branch.
 */
const DEFAULT_TITLE = 'Streaming scan';
const FORMAT_TITLE: Record<StreamingSummaryFormat, string> = {
  copc: 'Streaming COPC',
  ept: 'Streaming EPT',
  '3dtiles': 'Streaming 3D Tiles',
};

/**
 * The one-time scan summary, derived from the source's metadata.
 *
 * added `format` ('copc' | 'ept') so the panel renders the right
 * format label. COPC fills the existing `pointFormat` (LAS PDRF 6/7/8);
 * EPT passes a sentinel `pointFormat: -1` and an optional `schemaSummary`
 * describing the EPT schema (e.g. "binary · 5 attrs"). The panel formats
 * either case correctly.
 */
export interface StreamingScanSummary {
  fileName: string;
  pointFormat: number;
  /** Total in the source, or null when the source cannot state one. */
  sourcePoints: number | null;
  width: number;
  depth: number;
  height: number;
  /**
   * The source's own resolution figure: COPC's root-node spacing, EPT's node
   * budget. Absent where the format states neither — a 3D Tiles tileset
   * declares no point spacing, and the resolution row is omitted rather than
   * shown as a dash a future number could appear in.
   */
  spacing?: number;
  octreeDepth: number;
  nodeCount: number;
  /** which streaming format the source is. */
  format?: StreamingSummaryFormat;
  /** EPT-only: schema summary string for the Format row. */
  schemaSummary?: string;
  /**
   * Source CRS, when known — carried so the COPC `spacing` row can state its
   * unit honestly (metre / foot→m / source units / geographic) instead of
   * unconditionally labelling the CRS-unit distance "m". Absent ⇒ the unit is
   * unconfirmed and the spacing is shown in source units.
   */
  crs?: SpacingCrs | null;
}

/** Callbacks the panel raises. */
export interface StreamingPanelCallbacks {
  onColorMode(mode: ColorMode): void;
  onQuality(quality: StreamingQuality): void;
  onPauseToggle(paused: boolean): void;
  onClearCache(): void;
  /** Request the tiles and index pages that used up their tries again. */
  onRetryMissing(): void;
  /** Run the full-cloud grade (decode a representative octree sample + grade it). */
  onGradeFullCloud(): void;
  /** Cancel a full-cloud grade that is currently running. */
  onCancelGrade(): void;
}

/** Friendly labels for each colour mode. */
const MODE_LABEL: Record<ColorMode, string> = {
  rgb: 'Colour',
  intensity: 'Intensity',
  elevation: 'Height',
  classification: 'Class',
  normal: 'Normal',
  density: 'Density',
  gpsTime: 'GPS time',
  returnNumber: 'Return',
  // Streaming clouds don't expose the Coverage / Confidence modes (they're
  // static-terrain products); the labels are here only to satisfy the
  // exhaustive ColorMode map.
  coverage: 'Coverage',
  confidence: 'Confidence',
};

const MODE_TIP: Record<ColorMode, string> = {
  rgb: 'Colour points using their captured RGB values.',
  intensity: 'Colour points by the strength of the returned laser pulse.',
  elevation: 'Colour points by height, low to high.',
  classification: 'Colour points by their assigned class (ground, vegetation, building, …).',
  normal: 'Colour points by surface-normal direction.',
  density: 'Colour points by local point density.',
  gpsTime: 'Colour points by the GPS timestamp of capture.',
  returnNumber: 'Colour points by which laser return (1st, 2nd, …) they are.',
  coverage: 'Colour cells by whether the scan reached them at all.',
  confidence: 'Colour cells by how confident the derived value at that cell is.',
};

const QUALITIES: StreamingQuality[] = ['low', 'balanced', 'high'];

/** Grade button labels — it toggles between starting and cancelling a run. */
const GRADE_LABEL = 'Check full cloud';
const GRADE_CANCEL_LABEL = 'Cancel check';

/** The scan summary's octree row. */
const octreeText = (depth: number, nodeCount: number): string => `depth ${depth} · ${nodeCount} nodes`;

/** Render a world dimension — coarse for large extents, finer for small ones. */
function formatDim(n: number): string {
  const v = Math.abs(n);
  return v >= 100 ? v.toFixed(0) : v.toFixed(1);
}

/** A full `CrsInfo` (what `cloud.crs()` returns), not just the spacing subset. */
function isCrsInfo(crs: SpacingCrs | null | undefined): crs is SpacingCrs & CrsInfo {
  return crs != null && typeof (crs as CrsInfo).name === 'string' && typeof (crs as CrsInfo).source === 'string';
}

/**
 * Value + tooltip for the Extent row of the scan summary: width × depth ×
 * height with its unit.
 *
 * The row printed the dataset spans bare, so a foot COPC read "3426 × 4656 ×
 * 209" directly above a spacing row converted to metres. It now applies the
 * gates the streaming scan report applies (`streamingExtentRows`): the
 * footprint converts to metres only on a ground plane with a known linear
 * unit, and the height only with a declared vertical unit. Otherwise the span
 * stays in source units and the row says so. The tooltip gives the footprint
 * and the height each their own reason, since a Web Mercator scan converts
 * its height but not its grid spans. Pure + DOM-free.
 */
export function extentRowFor(
  width: number,
  depth: number,
  height: number,
  crs?: SpacingCrs | null,
): { readonly value: string; readonly title: string } {
  const ctx = spatialContextFrom(isCrsInfo(crs) ? crs : null);
  const horizontal = groundMetresPermitted(ctx);
  const mpu = horizontal ? ctx.linearUnitToMetres : 1;
  const heightPermitted = heightUnitsPermitted(ctx);
  const { factor: vmpu, suffix: heightUnit } = heightScale(ctx, heightPermitted);
  const w = formatDim(width * mpu);
  const d = formatDim(depth * mpu);
  const h = formatDim(height * vmpu);
  const lenUnit = horizontal ? ' m' : ' (source units)';
  const value = lenUnit === heightUnit
    ? `${w} × ${d} × ${h}${lenUnit}`
    : `${w}${lenUnit} × ${d}${lenUnit} × ${h}${heightUnit}`;
  const noUnit = 'the frame states no unit that converts to metres.';
  if (horizontal && heightUnit === ' m') {
    return { value, title: 'Width × depth × height of the scan, in metres.' };
  }
  const refusal = horizontalGroundRefusal(ctx);
  if (!horizontal && refusal === null && !heightPermitted && !ctx.verticalMetricRefused) {
    return { value, title: `Width × depth × height of the scan, in the source units: ${noUnit}` };
  }
  const footprint = horizontal
    ? 'Width and depth are in metres.'
    : `Width and depth stay in source units: ${refusal ?? noUnit}`;
  let heightWhy: string;
  if (heightUnit === ' m') heightWhy = 'Height is in metres.';
  else if (ctx.kind === 'geocentric') heightWhy = 'Height stays in source units: Z in a geocentric frame is not a height.';
  else if (ctx.verticalMetricRefused) heightWhy = 'Height stays in source units: the vertical axis is a depth, not a height.';
  else if (!heightPermitted) heightWhy = `Height stays in source units: ${noUnit}`;
  else if (heightUnit === HEIGHT_UNIT_GAP_SUFFIX['vertical-unit-invalid']) heightWhy = 'Height stays in source units: the declared vertical unit is invalid.';
  else heightWhy = 'Height stays in source units: no vertical unit is declared.';
  return { value, title: `Width × depth × height of the scan. ${footprint} ${heightWhy}` };
}

/** A COPC resolution row: the info VLR's root-node spacing, not the point spacing. */
const copcRow = (value: string, title: string) =>
  ({ label: 'Root node spacing (COPC)', value, title });

/**
 * Label + value for the resolution row of the scan summary.
 *
 * COPC's metadata `spacing` is a METRIC root-node point spacing in the dataset's
 * CRS units. EPT's `span` is a DIMENSIONLESS points-per-tile budget (the octree
 * resolution analogue), NOT a distance — feeding it into the same bare "Spacing"
 * row read as "128 m" of spacing, a label-vs-value drift. EPT therefore gets its
 * own "Node budget" label and a "pts/node" value so the number is never mistaken
 * for a distance.
 *
 * The COPC spacing FAILS CLOSED on its unit, the same gate the rest of the
 * platform applies: it is only labelled "m" when the CRS declares a metre unit;
 * a foot CRS is converted to metres, a geographic CRS has no linear spacing at
 * all, and an unknown / absent unit is shown in raw source units rather than
 * stamped "m". Previously the value was unconditionally suffixed " m", so a
 * state-plane-FEET COPC read ~3.28× too large mislabelled as metres.
 *
 * Pure + DOM-free so the decision is unit-tested without standing up the panel.
 */
export function spacingRowFor(
  format: StreamingSummaryFormat | undefined,
  spacing: number,
  crs?: SpacingCrs | null,
): { readonly label: string; readonly value: string; readonly title: string } {
  if (format === 'ept') {
    return {
      label: 'Node budget',
      value: `~${Math.round(spacing).toLocaleString('en-US')} pts/node`,
      title: 'EPT octree resolution: target points per node, not a metric spacing.',
    };
  }
  // COPC: spacing is a root-node point spacing in the dataset's CRS units.
  if (crs?.isGeographic) {
    // Degrees of longitude are not a linear distance; a "spacing in metres"
    // would be latitude-dependent and is not defined here.
    return copcRow('— (geographic CRS)', 'Spacing is not a linear distance for a geographic (degrees) CRS.');
  }
  // A file's own CRS record carries no verdict, so its context is asked.
  if (isCrsInfo(crs) ? spatialContextFrom(crs).horizontalMetricRefused : crs?.horizontalMetricRefused) {
    return copcRow(`${spacing.toFixed(2)} (source units)`, 'This frame\'s grid units are not ground metres. Spacing is in source units.');
  }
  if (crs?.linearUnit === 'metre') {
    return copcRow(`${spacing.toFixed(2)} m`, 'Root-node point spacing in metres.');
  }
  let title = 'Linear unit unconfirmed: spacing shown in the source CRS units, not metres.';
  if (crs?.linearUnit === 'unknown' && crs.linearUnitByFactor === true) {
    const f = crs.linearUnitToMetres;
    if (f !== undefined && Number.isFinite(f) && f > 0) {
      return copcRow(`${(spacing * f).toFixed(2)} m`, `Root-node point spacing, converted from the source unit (${f} m) to metres.`);
    }
  }
  if (crs?.linearUnit === 'foot' || crs?.linearUnit === 'us-survey-foot') {
    // Spacing is in feet; convert to metres so the number is comparable.
    const factor = crs.linearUnitToMetres;
    // A foot CRS that carries no usable metre factor cannot be converted, and
    // the unconverted figure is feet. Returning it under " m" was the same
    // ~3.28x overstatement this function exists to stop, arrived at from the
    // other side, so the missing factor fails closed to source units instead.
    if (factor !== undefined && Number.isFinite(factor) && factor > 0) {
      return copcRow(
        `${(spacing * factor).toFixed(2)} m`,
        'Root-node point spacing, converted from the source foot unit to metres.',
      );
    }
    title = 'Foot CRS declares no usable metre factor: spacing shown in the source units, not metres.';
  }
  // Unknown / absent linear unit (or an unconvertible foot unit) — fail
  // closed: show the raw source figure and do NOT claim metres.
  return copcRow(`${spacing.toFixed(2)} (source units)`, title);
}

/**
 * The determinate-progress readout for the streaming loader, derived purely
 * from the live status counters (no DOM) so the fraction/label logic is
 * unit-tested directly.
 *
 * HONESTY: `fraction` is RESIDENT nodes ÷ KNOWN nodes — the share of the
 * octree that is currently LOADED into the scene, NOT a download percentage
 * (a streaming source has no fixed "total bytes" to download against). The
 * label says "resident" for exactly this reason. When the total node count is
 * not yet known (knownNodes ≤ 0, the brief window before the root's hierarchy
 * is read), the fraction is `null` and the caller shows the indeterminate
 * shimmer instead of a misleading 0%/100% bar.
 */
export interface StreamingProgress {
  /** resident/known node fraction in [0,1], or null when total is unknown. */
  readonly fraction: number | null;
  /** Whether the fraction is known (drives determinate vs. shimmer). */
  readonly determinate: boolean;
  /** Compact "X / Y nodes resident" line. */
  readonly nodesLabel: string;
  /** Tabular "4.1K / 4.2M pts" line, in the same format as the Points row. */
  readonly pointsLabel: string;
}

/**
 * Derive the streaming progress readout from the live counters. Pure; see
 * {@link StreamingProgress} for the honesty contract on the fraction.
 */
export function streamingProgress(status: StreamingStatus): StreamingProgress {
  const known = status.knownNodes;
  const determinate = known > 0;
  // Clamp to [0,1]: resident can momentarily exceed a stale known count
  // between hierarchy refreshes, and we never want a >100% bar.
  const fraction = determinate
    ? clamp01(status.loadedNodes / known)
    : null;
  return {
    fraction,
    determinate,
    nodesLabel: `${status.loadedNodes} / ${determinate ? known : '?'} nodes resident`,
    pointsLabel: `${formatCount(Math.max(0, status.displayedPoints))} / ${
      status.sourcePoints === null ? '?' : formatCount(status.sourcePoints)
    } pts`,
  };
}

/**
 * The stages of the panel's step track: the opening phases, loading the
 * current view, refining it. They follow the phase line and add no verdict of
 * their own.
 */
const STAGES: readonly string[] = ['Open', 'Load', 'Refine'];

/** What the track shows for one view state, and the stage whose line moves. */
const STAGE_VIEW: Readonly<Record<StreamingViewStatus['state'], { states: readonly TrackStepState[]; running?: number }>> = {
  unknown: { states: ['done', 'next', 'later'] },
  loading: { states: ['done', 'next', 'later'], running: 1 },
  settling: { states: ['done', 'done', 'next'], running: 2 },
  settled: { states: ['done', 'done', 'done'] },
  // A view that could not load is a notice, never a finished stage.
  incomplete: { states: ['done', 'note', 'later'] },
  // A stopped load shows no stage as under way.
  paused: { states: ['done', 'later', 'later'] },
};

/** The streaming-scan panel. */
export class StreamingPanel {
  readonly element: HTMLElement;
  private readonly _callbacks: StreamingPanelCallbacks;
  private readonly _title: HTMLElement;
  private readonly _phase: HTMLElement;
  /** The step track above the phase line. */
  private readonly _stages: StageTrack = stageTrack(STAGES, 'Streaming');
  /** The busy scan in the phase line while a scan opens; null once its first view is ready. */
  private _openScan: BusyScanController | null = null;
  private _firstViewReady = false;
  /** The scan and text node the phase line holds while it shows the scan. */
  private _lineScan: SVGElement | null = null;
  private _phaseText: HTMLElement | null = null;
  private readonly _credit: HTMLElement;
  // Determinate load-progress treatment under the phase line: a thin
  // brand-gradient bar (resident/known node fraction) + a tabular pts readout.
  private readonly _progress: HTMLElement;
  private readonly _progressTrack: HTMLElement;
  private readonly _progressFill: HTMLElement;
  private readonly _progressNodes: HTMLElement;
  /** Nodes in view that a ready view leaves out. Not a live region: the figure follows the camera. */
  private readonly _deferred: HTMLElement;
  private _quality: StreamingQuality | null = null;
  private readonly _progressPoints: HTMLElement;
  /** Says what did not load. Always in the page, so a screen reader hears it change. */
  private readonly _missing: HTMLElement;
  private readonly _retry: HTMLButtonElement;
  private readonly _retryRow: HTMLElement;
  private _pageGaps: HierarchyPageGaps = NO_PAGE_GAPS;
  private _undrawn = 0;
  /** Shown only while the Scan section has rows. */
  private readonly _scanLabel = el('div', { className: 'olv-streaming-label olv-hidden', text: 'Scan' });
  private readonly _summary: HTMLElement;
  private _octree: HTMLElement | null = null;
  private readonly _nodes: HTMLElement;
  private readonly _points: HTMLElement;
  private readonly _cache: HTMLElement;
  /**
   * The Nodes, Points and Cache rows. Closed when the view is ready: the
   * headline and the counts beside the bar stay. Open again when the view is
   * incomplete. Once the user has opened or closed it, it is left alone.
   */
  private readonly _stats: HTMLDetailsElement;
  private _statsTouched = false;
  private readonly _modeRow: HTMLElement;
  /** Shown with Height: why sun shading is not offered here. */
  private readonly _sunNote: HTMLElement;
  private readonly _qualityRow: HTMLElement;
  private readonly _pause: HTMLButtonElement;
  // Full-cloud check: a button that decodes a representative octree
  // sample across the whole cloud and grades it, plus a result/status area.
  private readonly _gradeBtn: HTMLButtonElement;
  private readonly _gradeResult: HTMLElement;
  /** True while a grade is running — flips the grade button into a Cancel control. */
  private _gradeRunning = false;
  private _modeButtons = new Map<ColorMode, HTMLButtonElement>();
  /** The mode whose chip carries `olv-chip-active`, or null when none does. */
  private _activeMode: ColorMode | null = null;
  private _paused = false;

  constructor(callbacks: StreamingPanelCallbacks) {
    this._callbacks = callbacks;

    this._phase = el('div', { className: 'olv-streaming-phase', text: 'Detecting COPC…' });
    // Several curated sources make crediting the publisher a condition of
    // use, so the credit belongs on screen while their data is, not only
    // on the credits page. Hidden until a source that needs one loads.
    this._credit = el('div', { className: 'olv-streaming-credit olv-hidden' });

    // ── Determinate progress treatment ──
    // The bar fill is a real ARIA progressbar; its value/text track the
    // resident-node fraction. When the total is unknown the track carries the
    // indeterminate-shimmer class instead (the fill is hidden), so the user
    // still sees motion without a fabricated percentage.
    this._progressFill = el('div', { className: 'olv-stream-prog-fill' });
    this._progressTrack = el('div', { className: 'olv-stream-prog-track' }, [this._progressFill]);
    this._progressTrack.setAttribute('role', 'progressbar');
    this._progressTrack.setAttribute('aria-label', 'Current view detail resident');
    this._progressTrack.setAttribute('aria-valuemin', '0');
    this._progressTrack.setAttribute('aria-valuemax', '100');
    this._progressNodes = el('span', { className: 'olv-stream-prog-nodes olv-lt-fact', text: '—' });
    this._progressPoints = el('span', { className: 'olv-stream-prog-points olv-lt-fact', text: '—' });
    this._deferred = el('div', { className: 'olv-chips-note olv-stream-deferred' });
    this._progress = el('div', { className: 'olv-stream-prog olv-lt-well olv-hidden' }, [
      this._progressTrack,
      el('div', { className: 'olv-stream-prog-readout' }, [
        this._progressNodes,
        this._progressPoints,
      ]),
    ]);
    // Focus lands on the phase line when the retry button goes away under it.
    this._phase.tabIndex = -1;
    this._missing = el('div', { className: 'olv-chips-note' });
    this._missing.setAttribute('role', 'status');
    this._retry = el('button', {
      className: 'olv-streaming-btn olv-lt-quiet', text: 'Retry missing tiles',
      title: 'Request again the parts of the scan that could not load.',
    });
    this._retry.addEventListener('click', () => this._callbacks.onRetryMissing());
    this._retryRow = el('div', { className: 'olv-streaming-actions olv-hidden' }, [this._retry]);
    this._summary = el('div', { className: 'olv-streaming-rows' });
    this._nodes = el('span', { className: 'olv-streaming-stat', text: '—' });
    this._points = el('span', { className: 'olv-streaming-stat', text: '—' });
    this._cache = el('span', { className: 'olv-streaming-stat', text: '—' });
    const statsHead = el('summary', { className: 'olv-streaming-label olv-section-summary', text: 'Streaming' });
    statsHead.addEventListener('click', () => { this._statsTouched = true; });
    this._stats = el('details', { className: 'olv-section-collapsible' }, [
      statsHead,
      el('div', { className: 'olv-streaming-rows' }, [
        this._statRow('Nodes', this._nodes),
        this._statRow('Points', this._points),
        this._statRow('Cache', this._cache),
      ]),
    ]);
    this._stats.open = true;
    this._modeRow = el('div', { className: 'olv-streaming-chips' });
    this._sunNote = el('p', { className: 'olv-chips-note olv-hidden', text: SUN_STREAMING_REASON });
    this._qualityRow = el('div', { className: 'olv-streaming-chips' });
    for (const quality of QUALITIES) {
      const chip = el('button', {
        className: 'olv-chip',
        text: quality[0].toUpperCase() + quality.slice(1),
        title: 'How many points to keep on screen while you move. Higher looks better and loads more.',
      });
      chip.setAttribute('aria-pressed', 'false');
      chip.addEventListener('click', () => {
        this._selectQuality(quality);
        this._callbacks.onQuality(quality);
      });
      this._qualityRow.append(chip);
    }

    this._pause = el('button', {
      className: 'olv-streaming-btn olv-lt-quiet', text: 'Pause',
      title: 'Stop fetching new parts of the scan. Parts already on screen stay.',
    });
    this._pause.addEventListener('click', () => {
      this._paused = !this._paused;
      this._pause.textContent = this._paused ? 'Resume' : 'Pause';
      this._callbacks.onPauseToggle(this._paused);
    });
    // Clear cache throws data away: amber quiet text, as every risky choice is.
    const clearCache = el('button', {
      className: 'olv-streaming-btn olv-streaming-btn-danger olv-lt-quiet is-risk',
      text: 'Clear cache',
      title: 'Delete the copies kept on this device. The scan reloads from its source next time.',
    });
    clearCache.addEventListener('click', () => this._callbacks.onClearCache());

    // ── Full-cloud check ──
    // The resident view only shows the nodes the camera pulled in; this button
    // decodes a representative breadth-first sample across the WHOLE octree and
    // grades its density, vertical extent, and footprint coverage — with an
    // honest "exact vs sampled at N%" label so the figure never implies a
    // completeness it doesn't have.
    this._gradeBtn = el('button', {
      className: 'olv-streaming-btn olv-lt-quiet', text: GRADE_LABEL,
      title: 'Sample the whole scan, including parts off screen, and report its density and extent.',
    });
    // One button, two roles: it starts the grade, and while a grade runs it
    // becomes a Cancel control. Branch on the running flag so a single click
    // handler serves both without a second button.
    this._gradeBtn.addEventListener('click', () => {
      if (this._gradeRunning) this._callbacks.onCancelGrade();
      else this._callbacks.onGradeFullCloud();
    });
    this._gradeResult = el('div', { className: 'olv-streaming-grade-result' });
    this._gradeResult.style.display = 'none';
    // The grade result/error replaces its content asynchronously, often after
    // the user has looked away (StreamingPanel.spec's "grade full cloud" flow
    // can run for seconds) — a live region is the only way that outcome
    // reaches a screen-reader user who isn't focused on this node.
    this._gradeResult.setAttribute('role', 'status');
    this._gradeResult.setAttribute('aria-live', 'polite');

    // The title's text is rebuilt from setSummary's `format` field so it
    // tracks the actual streaming source rather than the initial hardcoded
    // label, and `hide()` puts it back so a closed scan's format does not name
    // the next one.
    this._title = el('div', { className: 'olv-streaming-title', text: DEFAULT_TITLE });
    // v0.3.6 mobile collapse — chevron toggle in the head row. Hidden on
    // desktop (CSS handles the gate); on mobile, tapping it collapses the
    // panel body so the user can reclaim canvas with one tap. Tapping
    // the head row anywhere outside the chevron also toggles, so the
    // affordance is forgiving to thumb taps.
    const collapseBtn = el('button', {
      className: 'olv-collapse-toggle',
      type: 'button',
      ariaLabel: 'Collapse panel',
      title: 'Collapse this panel',
    });
    collapseBtn.setAttribute('aria-expanded', 'true');
    collapseBtn.append(el('span', { className: 'olv-chevron', text: '▾' }));
    const head = el('div', { className: 'olv-panel-head' }, [
      this._title,
      collapseBtn,
    ]);
    const toggleCollapsed = () => {
      const collapsed = this.element.classList.toggle('olv-collapsed');
      collapseBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      collapseBtn.setAttribute('aria-label', collapsed ? 'Expand panel' : 'Collapse panel');
    };
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleCollapsed();
    });
    head.addEventListener('click', (e) => {
      // Forgive thumb taps anywhere on the head row.
      if (e.target === head || e.target === this._title) toggleCollapsed();
    });
    this.element = el('div', { className: 'olv-streaming-panel olv-hidden' }, [
      head,
      this._stages.element,
      this._phase,
      this._progress,
      this._deferred,
      this._missing,
      this._retryRow,
      this._scanLabel,
      this._summary,
      this._stats,
      el('div', { className: 'olv-streaming-label', text: 'Colour' }),
      this._modeRow,
      this._sunNote,
      el('div', { className: 'olv-streaming-label', text: 'Quality' }),
      this._qualityRow,
      el('div', { className: 'olv-streaming-label', text: 'Full-cloud check' }),
      el('div', { className: 'olv-streaming-actions' }, [this._gradeBtn]),
      this._gradeResult,
      // Pause and Clear cache share one row of quiet actions, the risky one at the far end.
      el('div', { className: 'olv-streaming-actions olv-streaming-actions-row' }, [this._pause, clearCache]),
      this._credit,
    ]);
  }

  /** Show the panel. */
  show(): void {
    this.element.classList.remove('olv-hidden');
    // Stamp a one-way marker that the panel was opened at least once.
    // Tests use this to detect that openStreamingCopc reached the show()
    // call even if a fast-following error caused hide() to fire before
    // the next poll. It's never cleared — the panel can re-show with
    // the marker present without any side-effect.
    this.element.dataset.opened = '1';
  }

  /** Hide and reset the panel. */
  hide(): void {
    this.element.classList.add('olv-hidden');
    // Reset the progress treatment for the next scan.
    // Drops the busy scan too; the next open starts its own.
    this._setPlainLine('');
    this._stages.set(['later', 'later', 'later']);
    delete this._phase.dataset.tone;
    this._openScan = null;
    this._firstViewReady = false;
    this._progress.classList.add('olv-hidden');
    this._progressTrack.classList.remove('olv-stream-prog-shimmer');
    this._progressFill.style.width = '0%';
    this.resetForScan();
  }

  /**
   * A new scan committed while the panel stayed up (a stream replacing a
   * stream never passes through `hide()`): the title, the scan summary, the
   * credit line, the pause control and the full-cloud grade describe the scan
   * that is gone, so they return to their starting state. The renderer's new
   * scheduler starts unpaused, so the pause flag follows it without reporting a
   * toggle. An open sets its own credit and summary after this call; a large
   * local LAS states neither. The phase line is left to the open.
   */
  resetForScan(): void {
    this.setMissing(0, NO_PAGE_GAPS);
    this._title.textContent = DEFAULT_TITLE;
    this._summary.replaceChildren();
    this._scanLabel.classList.add('olv-hidden');
    this._octree = null;
    this._credit.replaceChildren();
    this._credit.classList.add('olv-hidden');
    this._stats.open = true;
    this._statsTouched = false;
    this._deferred.textContent = '';
    this._paused = false;
    this._pause.textContent = 'Pause';
    this._gradeRunning = false;
    this._gradeBtn.disabled = false;
    this._gradeBtn.textContent = GRADE_LABEL;
    this._gradeResult.style.display = 'none';
    this._gradeResult.replaceChildren();
    this._gradeResult.classList.remove('olv-streaming-grade-error');
  }

  /**
   * Show the credit a curated source requires, for the URL being streamed.
   *
   * A URL this catalog does not know carries no credit obligation here, so
   * the line hides rather than inventing one.
   */
  setSourceUrl(url: string): void {
    const credit = curatedCreditFor(url);
    this._credit.replaceChildren();
    if (!credit) {
      this._credit.classList.add('olv-hidden');
      return;
    }
    this._credit.classList.remove('olv-hidden');
    this._credit.append(curatedCreditText(url) ?? credit.attribution);
    if (credit.licenseUrl !== 'unknown') {
      const a = el('a', { text: CURATED_LICENSE_LABELS[credit.licenseId], href: credit.licenseUrl });
      a.target = '_blank';
      a.rel = 'noreferrer';
      this._credit.append(' · ', a);
    }
  }

  /**
   * Set the high-level load phase line for the OPENING stages — reading
   * metadata, building the hierarchy — where no wanted set exists yet and the
   * scheduler has no verdict to give. Once diagnostics exist,
   * {@link setViewStatus} owns this line and nothing latches: readiness is a
   * property of the current view and is revoked when that view changes.
   */
  setPhase(phase: string): void {
    // Opening stages: the busy scan stands in front of the phase text until the
    // first view is ready.
    if (!this._openScan && !this._firstViewReady) this._openScan = createBusyScanController();
    if (this._openScan) this._setOpeningLine(this._openScan.element, phase);
    else this._setPlainLine(phase);
    this._stages.set(['next', 'later', 'later']);
    delete this._phase.dataset.tone;
  }

  /**
   * Show the busy scan before `text`. A scan already in the line stays put and
   * only the text changes: re-inserting it on every status poll would restart
   * its animation each time.
   */
  private _setOpeningLine(scan: SVGElement, text: string): void {
    if (!this._phaseText || this._lineScan !== scan) {
      this._phaseText = el('span');
      this._phase.replaceChildren(scan, this._phaseText);
      this._lineScan = scan;
    }
    if (this._phaseText.textContent !== text) this._phaseText.textContent = text;
  }

  /** Set the phase line to plain text, dropping any busy scan. */
  private _setPlainLine(text: string): void {
    this._lineScan = null;
    this._phaseText = null;
    this._phase.textContent = text;
  }

  /** Whether the user has paused streaming. */
  get paused(): boolean {
    return this._paused;
  }

  /**
   * Render the current-view line from ONE scheduler diagnostics snapshot. The
   * panel holds the pause flag, so the caller passes only the snapshot and both
   * halves of the model come from the same instant.
   */
  setViewDiagnostics(diagnostics: StreamingDiagnostics): void {
    this.setViewStatus(streamingViewStatus(diagnostics, this._paused, this._pageGaps, this._undrawn, this._quality !== null && this._quality !== 'high'));
  }

  /**
   * Say what did not load, and offer the retry only while something has used
   * up its tries and another read of it can succeed. Set before {@link setViewDiagnostics}, whose line reads the
   * same page counts. `undrawn` of the `tiles` loaded and could not be drawn.
   */
  setMissing(tiles: number, pages: HierarchyPageGaps, undrawn = 0): void {
    this._pageGaps = pages;
    this._undrawn = undrawn;
    const line = missingPartsLine(tiles, pages, undrawn);
    if (this._missing.textContent !== line) this._missing.textContent = line;
    const offer = !pages.changed && (tiles > 0 || pages.missing > (pages.final ?? 0));
    if (!offer && document.activeElement === this._retry) this._phase.focus();
    this._retryRow.classList.toggle('olv-hidden', !offer);
  }

  /** Restate the summary's octree row after the hierarchy grew. */
  setOctree(depth: number, nodeCount: number): void {
    if (this._octree) this._octree.textContent = octreeText(depth, nodeCount);
  }

  /**
   * Render one current-view readiness model: the headline, the resident share
   * of the WANTED set, and the compact counts. The whole line comes from a
   * single snapshot, so the words and the bar always describe the same instant,
   * and a later snapshot can move the bar back down.
   */
  setViewStatus(view: StreamingViewStatus): void {
    // Until the first view is ready, the busy scan stays and its trail carries
    // the resident share of the requested nodes. Settled, incomplete or paused
    // ends the opening, and the scan goes.
    const opening = view.state === 'loading' || view.state === 'settling' || view.state === 'unknown';
    if (this._openScan && opening) {
      if (view.determinate && view.fraction != null) this._openScan.setProgress(view.fraction);
      this._setOpeningLine(this._openScan.element, view.headline);
    } else {
      if (view.state === 'settled') this._firstViewReady = true;
      this._openScan = null;
      this._setPlainLine(view.headline);
    }
    const stage = STAGE_VIEW[view.state];
    this._stages.set(stage.states, stage.running);
    // The tone reaches the stylesheet; the words already say it.
    this._phase.dataset.tone = view.tone;
    if (!this._statsTouched) {
      if (view.state === 'settled') this._stats.open = false;
      else if (view.state === 'incomplete') this._stats.open = true;
    }
    this._progress.classList.remove('olv-hidden');
    this._progressNodes.textContent = view.detail;
    const note = view.note ?? '';
    if (this._deferred.textContent !== note) this._deferred.textContent = note;
    if (view.determinate && view.fraction != null) {
      this._progressTrack.classList.remove('olv-stream-prog-shimmer');
      const pct = Math.round(view.fraction * 100);
      this._progressFill.style.width = `${pct}%`;
      this._progressTrack.setAttribute('aria-valuenow', String(pct));
    } else {
      // No wanted set — indeterminate shimmer, no fabricated percentage.
      this._progressTrack.classList.add('olv-stream-prog-shimmer');
      this._progressFill.style.width = '0%';
      this._progressTrack.removeAttribute('aria-valuenow');
    }
  }

  /** Populate the one-time scan summary from the streaming source's metadata. */
  setSummary(summary: StreamingScanSummary): void {
    // Title tracks the actual streaming source. Was hardcoded "Streaming
    // COPC", then a two-way EPT-or-COPC branch, which named a third format's
    // scan "Streaming COPC" for the same reason the hardcode did.
    this._title.textContent =
      summary.format === undefined ? DEFAULT_TITLE : FORMAT_TITLE[summary.format];
    const file = this._statRow('File', this._value(summary.fileName, summary.fileName));
    // format-aware Format row. COPC shows the LAS PDRF; EPT shows the schema
    // summary (when supplied) or just "EPT"; 3D Tiles carries no LAS header, so
    // it states the format and the tile type it serves and no record format.
    let formatText: string;
    if (summary.format === 'ept') {
      formatText = summary.schemaSummary ? `EPT · ${summary.schemaSummary}` : 'EPT';
    } else if (summary.format === '3dtiles') {
      formatText = '3D Tiles · pnts';
    } else {
      formatText = `COPC LAZ · PDRF ${summary.pointFormat}`;
    }
    // The extent carries its unit, as the spacing row below it does.
    const extent = extentRowFor(summary.width, summary.depth, summary.height, summary.crs);
    const rows = [
      file,
      this._statRow('Format', this._value(formatText)),
      this._statRow('Source', this._value(
        summary.sourcePoints === null
          ? 'Unknown from source metadata'
          : `${formatCount(summary.sourcePoints)} points`,
      )),
      this._statRow('Extent', this._value(extent.value, extent.title)),
    ];
    // COPC `spacing` is a metric distance; EPT `span` is a points-per-tile
    // budget. `spacingRowFor` labels + units each correctly so neither is
    // misread (see its doc-comment for the label-vs-value drift it fixes). A
    // format that states neither gets no row at all — a dash here would be a
    // slot a number could later appear in without a source having stated one.
    if (summary.spacing !== undefined) {
      const r = spacingRowFor(summary.format, summary.spacing, summary.crs);
      rows.push(this._statRow(r.label, this._value(r.value, r.title)));
    }
    this._octree = this._value(octreeText(summary.octreeDepth, summary.nodeCount));
    rows.push(this._statRow('Octree', this._octree));
    this._summary.replaceChildren(...rows);
    this._scanLabel.classList.toggle('olv-hidden', rows.length === 0);
  }

  /**
   * Populate the colour-mode chips and select one.
   *
   * `keepActive` is for a REPUBLISH of the SAME scan's row. A 3D Tiles layer
   * states its channels per tile, so its offer is the empty one at open and
   * grows once a tile has been read; republishing it with the layer's default
   * would throw away whatever the user had selected in between. With the flag
   * set, a selection that is still offered is kept and `active` is only the
   * fallback. It defaults to false so a FRESH scan's row still opens on that
   * scan's own default rather than inheriting the previous scan's mode — the
   * panel is never hidden on a streaming-to-streaming swap, so the previous
   * selection is still here to inherit.
   */
  setColorModes(modes: ColorMode[], active: ColorMode, keepActive = false): void {
    const previous = this._activeMode;
    this._modeRow.replaceChildren();
    this._modeButtons = new Map();
    for (const mode of modes) {
      const chip = el('button', { className: 'olv-chip', text: MODE_LABEL[mode], tip: MODE_TIP[mode] });
      chip.setAttribute('aria-pressed', 'false');
      chip.addEventListener('click', () => {
        this._selectMode(mode);
        this._callbacks.onColorMode(mode);
      });
      this._modeButtons.set(mode, chip);
      this._modeRow.append(chip);
    }
    const kept = keepActive && previous !== null && this._modeButtons.has(previous);
    this._selectMode(kept ? previous : active);
    // The user's mode is no longer on offer, so the row now says something the
    // renderer is not doing. Moving the renderer to the mode the row does offer
    // is the only resolution that leaves one meaning on screen: leaving it
    // painting under a chip that no longer exists is the silent mismatch this
    // surface exists to prevent, and nothing here may invent the channel back.
    if (keepActive && !kept && previous !== null && this._activeMode !== null) {
      this._callbacks.onColorMode(this._activeMode);
    }
  }

  /**
   * The colour mode the chip row currently shows as active, or null when no
   * offered chip is selected.
   *
   * Null rather than a guess: a row asked to select a mode it does not offer
   * highlights nothing, and reporting the unoffered mode as active would be the
   * panel claiming a chip a user cannot see.
   */
  activeColorMode(): ColorMode | null {
    return this._activeMode;
  }

  /** Reflect the active quality preset. */
  setQuality(quality: StreamingQuality): void {
    this._selectQuality(quality);
  }

  /**
   * Mark the grade busy with a progress line. The button stays ENABLED and
   * becomes a Cancel control (re-entry is guarded by the caller's running flag,
   * so the button's job while busy is to let the user cancel a slow decode).
   */
  setGradeBusy(text: string): void {
    this._gradeBtn.textContent = GRADE_CANCEL_LABEL;
    this._gradeRunning = true;
    this._showGrade(false, this._gradeLine(text));
  }

  /**
   * Render the finished full-cloud grade: the honest coverage scope label
   * (exact vs sampled at N%), the summary lines, and an optional honesty note.
   * Resets the button to "Grade" so it can be re-run after the view changes.
   */
  setGradeResult(coverageLabel: string, lines: readonly string[], note: string): void {
    const kids: HTMLElement[] = [
      el('div', { className: 'olv-streaming-grade-scope', text: coverageLabel }),
    ];
    for (const l of lines) kids.push(this._gradeLine(l));
    if (note) kids.push(el('div', { className: 'olv-streaming-grade-note olv-lt-note', text: note }));
    this._endGradeRun();
    this._showGrade(false, ...kids);
  }

  /** Show an error against the grade action and reset the button to "Grade". */
  setGradeError(text: string): void {
    this._endGradeRun();
    this._showGrade(true, this._gradeLine(text));
  }

  /** Neutral end state for a user-cancelled grade (not an error). */
  setGradeCancelled(): void {
    this._endGradeRun();
    this._showGrade(false, this._gradeLine('Check cancelled.'));
  }

  /** One grade-result line. */
  private _gradeLine(text: string): HTMLElement {
    return el('div', { className: 'olv-streaming-grade-line', text });
  }

  /** Reveal the result box with `kids`, toggling the error styling. */
  private _showGrade(isError: boolean, ...kids: HTMLElement[]): void {
    this._gradeResult.style.display = '';
    this._gradeResult.classList.toggle('olv-streaming-grade-error', isError);
    this._gradeResult.replaceChildren(...kids);
  }

  /** Shared reset: clear the running flag and restore the "Grade" label. */
  private _endGradeRun(): void {
    this._gradeRunning = false;
    this._gradeBtn.disabled = false;
    this._gradeBtn.textContent = GRADE_LABEL;
  }

  /** Update the live status numbers + the determinate progress treatment. */
  setStatus(status: StreamingStatus): void {
    this._nodes.textContent = `${status.loadedNodes} / ${status.knownNodes}`;
    this._points.textContent = `${formatCount(Math.max(0, status.displayedPoints))} / ${
      status.sourcePoints === null ? 'Unknown' : formatCount(status.sourcePoints)
    }`;
    this._cache.textContent = formatBytes(status.cacheBytes);
    // Source/cache context only. The progress bar belongs to the current view
    // (`setViewStatus`): resident-over-known is the share of the HIERARCHY held
    // in memory, never a download-completion percentage for a source the
    // scheduler only ever fetches a view's worth of.
    this._progressPoints.textContent = streamingProgress(status).pointsLabel;
  }

  private _statRow(label: string, value: HTMLElement): HTMLElement {
    return el('div', { className: 'olv-streaming-row' }, [
      el('span', { className: 'olv-streaming-key', text: label }),
      value,
    ]);
  }

  private _value(text: string, title?: string): HTMLElement {
    return el('span', { className: 'olv-streaming-stat', text, title });
  }

  /** Mark the chip of the mode the scan is drawn in, after something other than a chip set it. */
  showColorMode(mode: ColorMode): void {
    this._selectMode(mode);
  }

  private _selectMode(mode: ColorMode): void {
    // Recorded from what the row can actually show, not from what was asked
    // for, so `activeColorMode()` and the highlighted chip cannot disagree.
    this._activeMode = this._modeButtons.has(mode) ? mode : null;
    this._sunNote.classList.toggle('olv-hidden', this._activeMode !== 'elevation');
    for (const [m, chip] of this._modeButtons) {
      const active = m === mode;
      chip.classList.toggle('olv-chip-active', active);
      chip.setAttribute('aria-pressed', String(active));
    }
  }

  private _selectQuality(quality: StreamingQuality): void {
    this._quality = quality;
    const chips = [...this._qualityRow.children] as HTMLButtonElement[];
    chips.forEach((chip, i) => {
      const active = QUALITIES[i] === quality;
      chip.classList.toggle('olv-chip-active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
  }
}
