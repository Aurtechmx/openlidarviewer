/**
 * MeasurePanel.ts
 *
 * The Measurements panel — a compact list of every placed measurement plus a
 * footer to export / import a measurement session (measurements and saved
 * camera views together, as one JSON file). A dumb view: the controller
 * computes the summaries; the panel renders them and reports intents back.
 */

import { fileReadNote } from '../science/profileFileRead';
import type { ProfileExportContext } from './profilePdfInput';
import { sourceRecordText } from '../model/sourceRecord';
import { classifyLoadError, reportChunkFailure } from '../app/staleChunkReload';
import { el, focusIfLost } from './dom';
import { redrawKeepingFocus } from './redrawKeepingFocus';
import { readingValue, savedDot } from './measureRowParts';
import { openResultFocus } from './ResultFocus';
import { spreadsheetCsvBlob, triggerDownload } from '../io/download';
// Guarded localStorage access — bare getItem/setItem throws in sandboxed
// iframes (the embed path) and some privacy modes; see safeStorage.ts.
import { storageGet, storageSet } from './safeStorage';
import { PROFILE_CHART_ASSUMED_BOX, profileVexChipLabel, readProfileVex, PROFILE_VEX_KEY, PROFILE_VEX_OPTIONS, type ProfileVex } from './profileChartStretch';
// Static import of the loader thunk — the dynamic import() itself lives in
// lazyChunks.ts (excluded from the live source-transform) so its literal is
// never scrambled. Importing the thunk pulls nothing heavy into the shell.
import { loadProfileExport } from '../lazyChunks';
import { exportRefusalNote, exportRefusalText, setExportRefusalNote } from './exportRefusalNote';
import type { ProfileSheetExtras } from '../render/measure/profileSheetStyled';
import type { GroundComparison } from '../render/measure/groundComparisonDisplay';
import type { ProfileSheetFields } from '../model/deliverableFields';
import type { MeasurementSummary, ProfileResampleParams } from '../render/measure/MeasureController';
import {
  DIMENSION_LABEL,
  OPERATION_LABEL,
  formatChainResult,
  type ChainDimension,
  type ChainOperation,
  type ChainResult,
} from '../render/measure/measurementChains';
// Profile Intelligence (v0.4.5) — pure summary + CSV builder shared with the
// PDF so panel, sheet and data export can never disagree on a number. Light
// (no pdf-lib), so a static import keeps the panel a leaf module.
import {
  buildProfileCsv,
  profileCsvRefusal,
  computeProfileSummary,
  profileExportFileName,
  profileStationRows,
  profileSummaryRows,
  type ProfileStationRow,
  type ProfileSummaryRow,
} from '../render/measure/profileSummary';
// What surface a profile's heights are measured from. `profileDatumKnown`
// answers a different question — whether the loaded clouds share a render
// origin — so every heading resolves through here instead, and takes its word
// from `heightLabel`, where only an orthometric reference reads "Elevation".
import { resolveProfileVerticalReference } from '../render/measure/profileVerticalReference';
import { heightLabel } from '../geo/height';
import type { VerticalReference } from '../geo/height';
// Straight-polyline path builder shared with the profile PDF so the chart and
// the sheet draw the same geometry. Pure string assembly, no dependencies.
import { fitAxisLabels } from '../render/measure/profileAxes';
import { profilePolylinePath } from '../render/measure/profilePath';
import { profileSampleCovered } from '../render/measure/civilProfileStats';
// Δh in the chart tooltip goes through the shared formatter so it carries
// its unit in BOTH systems (B9 — it used to print a hardcoded "m" even in
// imperial mode).
import {
  formatAngle,
  formatArea,
  formatGrade,
  formatLength,
  formatLengthInBandOf,
  formatUnitUnverified,
  feetPerMetre,
  localHeightsNotice,
  SCAN_NOT_OPEN_SAMPLER_NOTE,
  unitLabel as unitLabelOf,
  type DisplayUnits,
  type FootKind,
  GEOGRAPHIC_CRS_MEASURE_NOTICE,
  VOLUME_ESTIMATE_NOTICE,
} from '../render/measure/format';
import { PROFILE_BASIS_NOTE, SLANT_NOTE, breakdownParts } from './measureBreakdownRow';
// Measurement context state — every displayed value states what kind of
// number it is (viewer measurement with a resolved datum / approximate
// scene-local figure / no shared basis), so a screenshot of the panel can
// never imply a certified survey figure. Pure policy module; the panel is
// the dumb view that renders the state it derives.
import {
  confidenceForKind,
  confidenceText,
  sceneFactsFor,
  summaryUsesHeight,
  UNRESOLVED_SCENE_CONTEXT,
  VERTICAL_UNIT_BORROWED_NOTE,
  type MeasureSceneContext,
} from '../render/measure/measureConfidence';
import { SAVE_SESSION_HINT, actionTitle } from './actionDescriptors';
import { createPressGuard, type PressGuard } from './pressGuard';
// B7/B8 (v0.4.5) — sampler-control defaults + bounds, read from the sampler
// module so the inputs, the controller clamp and the tests share one rule.
import {
  DEFAULT_GROUND_PERCENTILE,
  MAX_CORRIDOR_HALF_WIDTH_M,
  MIN_CORRIDOR_HALF_WIDTH_M,
  PROFILE_SAMPLE_COUNT_OPTIONS,
} from '../render/measure/profileSampler';


/**
 * The profile chart used to be 36 px tall,
 * which was too small to read slope, pick out features, or treat as a
 * deliverable. The CSS now defaults to 280 px and lets the user drag
 * the south-east handle (CSS `resize: vertical`). We persist the
 * chosen height under this key so the panel doesn't snap back on every
 * re-render. One key shared across all profile rows — users want
 * consistent reading height, not per-profile memory.
 */
const PROFILE_CHART_HEIGHT_KEY = 'olv:measure:profile:chartHeightPx:v1';

/**
 * Lower bound on the user-resizable profile chart height, in CSS
 * pixels. Exported so the matching unit test (and any future code
 * path that needs to clamp a stored height) can read from the same
 * source of truth as the JS clamp below. Mirrored in `style.css`
 * (`.olv-mp-chart { min-height: 160px; }`); the
 * `profileChartHeightBounds.test.ts` spec pins the two against drift.
 */
/** Left-rail width resize bounds. The Measurements panel fills the rail rather
 *  than carrying its own width, so dragging its SE grip widens the whole rail
 *  (`--olv-rail-width`): the workspace tabs and every left card widen together
 *  and stay flush. The floor matches the CSS clamp floor (285px) so the rail is
 *  never narrower than the widest panel was built for; the ceiling keeps the
 *  viewport dominant at laptop widths. */
export const RAIL_MIN_WIDTH_PX = 285;
export const RAIL_MAX_WIDTH_PX = 480;
const RAIL_WIDTH_KEY = 'olv:rail:widthPx:v1';
const RAIL_WIDTH_VAR = '--olv-rail-width';

export const PROFILE_CHART_MIN_HEIGHT_PX = 160;
/** Upper bound on the resizable profile chart height. See
 * `PROFILE_CHART_MIN_HEIGHT_PX` for the source-of-truth rationale. */
export const PROFILE_CHART_MAX_HEIGHT_PX = 640;

/**
 * v0.3.10 Profile-as-Deliverable — the profile chart exposes a vertical
 * stretch picker so an analyst can read slope discontinuities the fitted
 * chart would hide. Four canonical multipliers: Fit (1), 2×, 5×, 10×.
 * v0.4.5 honesty (B3): these are multiples of the FITTED elevation scale,
 * not "N:1" paper ratios — the resizable chart stretches X and Y
 * independently, so a true ratio is impossible to promise here (the PDF
 * export states real 1:N scales). Persisted globally across all profile
 * rows under the same key so the panel doesn't snap back between renders.
 * One key, all profiles — civil/survey users want consistent reading
 * scale, not per-profile memory.
 */
export { PROFILE_VEX_OPTIONS, type ProfileVex } from './profileChartStretch';

/**
 * Disclosure state for the two collapsible profile sections, remembered so the
 * panel doesn't reset a reader's chosen layout on every re-render. One key each,
 * panel-wide (the same "consistent reading state, not per-profile memory" rule
 * the chart-height and VEX keys follow). The Summary defaults OPEN — it is the
 * glanceable headline — and the station table defaults CLOSED so a 64-row table
 * never dominates the dock until asked for.
 */
const PROFILE_SUMMARY_OPEN_KEY = 'olv:measure:profile:summaryOpen:v1';
/** Station rows shown in the panel before the `Show all N` disclosure. */
export const STATION_ROW_CAP = 10;
const PROFILE_STATIONS_OPEN_KEY = 'olv:measure:profile:stationsOpen:v1';

/**
 * Trailing-edge debounce for the sampler controls (B7/B8). Long enough to
 * coalesce a held number-spinner burst into one resample, short enough that
 * a single deliberate change still feels immediate.
 */
const SAMPLER_DEBOUNCE_MS = 250;

/**
 * Pick the largest "nice" station interval that produces no more
 * than ~10 stations across the given chainage. Civil convention
 * prefers multiples of 1/2/5/10/20/25/50/100/200/500 metres.
 * v0.3.10 Profile-as-Deliverable stream — used by the chart renderer
 * to draw station tick marks at a survey-shaped spacing instead of
 * picking arbitrary 8/10 divisions of the X axis.
 */
export function autoStationInterval(totalChainageM: number): number {
  if (!Number.isFinite(totalChainageM) || totalChainageM <= 0) return 1;
  const ladder = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000, 2000, 5000];
  for (const v of ladder) {
    if (totalChainageM / v <= 10) return v;
  }
  // Very long sections — keep scaling decade by decade.
  let v = 10_000;
  while (totalChainageM / v > 10) v *= 2;
  return v;
}

/**
 * "Nice" axis tick values inside [min, max] for the elevation (Y) axis.
 * Returns rounded values at a 1/2/5×10ⁿ step — the survey/engineering
 * convention — so the elevation axis reads as e.g. 120 · 125 · 130 rather
 * than the raw, ragged data min/max. At most `target` ticks (default 4);
 * always returns the two bounds when the band is degenerate so the axis is
 * never blank. Pure, deterministic — exported for testing.
 */
export function niceElevationTicks(min: number, max: number, target = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    return Number.isFinite(min) ? [min] : [];
  }
  const span = max - min;
  const rawStep = span / Math.max(1, target);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let niceUnit: number;
  if (norm <= 1) {
    niceUnit = 1;
  } else if (norm <= 2) {
    niceUnit = 2;
  } else if (norm <= 5) {
    niceUnit = 5;
  } else {
    niceUnit = 10;
  }
  const step = niceUnit * mag;
  // Crash guard (v0.4.5): a denormal-tiny span underflows `mag` to 0, which
  // makes `step` 0 — and a `v += 0` loop pushes ticks forever until the tab
  // dies of OOM. An infinite `step` (span near Number.MAX_VALUE) is the same
  // class. Fall back to the two bounds: a degenerate axis, never a hang.
  if (!Number.isFinite(step) || step <= 0) return [min, max];
  const first = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  // Belt-and-braces iteration cap — `target` is ~4, so 64 is far beyond any
  // legitimate tick count and bounds the loop even on adversarial floats.
  for (let v = first; v <= max + step * 1e-6 && ticks.length < 64; v += step) {
    // Snap to the step grid AND trim binary-float dust (e.g. 3 × 0.1 =
    // 0.30000000000000004) so labels read as clean 0.3 / 110 / 1200.
    const snapped = Math.round(v / step) * step;
    ticks.push(Number(snapped.toFixed(10)));
  }
  return ticks;
}

/** Sanitise a measurement name into a safe download file stem. */
function safeFileName(name: string): string {
  return name.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'measurement';
}

/** A profile summary value, with the row's reason under it when it has one. */
function summaryValue(className: string, row: ProfileSummaryRow): HTMLElement {
  return el('dd', { className, text: row.value }, row.note ? [el('div', { className: 'olv-mp-summary-note', text: row.note })] : []);
}

/** Hooks the panel calls back into. */
export interface MeasurePanelCallbacks {
  /** Delete the measurement with this id. */
  onDelete: (id: string) => void;
  /** Copy the row's result, with its caveat, as the result card's Copy does; absent hides the action. */
  onCopy?: (id: string) => void;
  /** Rename the measurement with this id. */
  onRename: (id: string, name: string) => void;
  /** Export the current session to a JSON file. */
  onExport: () => void;
  /** Import a session from a picked JSON file. */
  onImport: (file: File) => void;
  /**
   * Aggregate the given measurement ids by dimension + operation. The
   * controller owns the measurement data and the unit system; the
   * panel is the dumb view that asks for the result.
   *
   * Returns `null` when no scan / measurements are loaded.
   */
  onChainAggregate?: (
    ids: ReadonlyArray<string>,
    dimension: ChainDimension,
    operation: ChainOperation,
  ) => ChainResult | null;
  /**
   * Current unit system — the panel needs it for the profile chart's
   * axis labels (metric → m / km, imperial → ft / mi). Returns
   * `'metric'` when no controller is wired (defensive default).
   * v0.3.10 Profile-as-Deliverable stream.
   */
  getUnitSystem?: () => 'metric' | 'imperial';
  /** The profile's measurement, which keeps the user's own words for its sheets. */
  getProfileOwner?: (id: string) => { sheet?: ProfileSheetFields } | undefined;
  onProfileSheet?: (id: string, fields: ProfileSheetFields) => void;
  /** What a Light or Dark profile sheet draws beyond the ground line; null when nothing more can be drawn. */
  getProfileSheetExtras?: (id: string, s: MeasurementSummary) => Promise<ProfileSheetExtras | null>;
  /**
   * CRS provenance for the profile PDF header (v0.4.5, B4) — resolved by the
   * host from the CRS service AT EXPORT TIME, so a late CRS confirmation or
   * user override is reflected on the sheet. Optional; when absent (or when
   * the scan is local/unknown) the PDF keeps its honest
   * "not georeferenced" fallback.
   */
  getProfileExportContext?: (id: string) => ProfileExportContext;
  /** Ground and elevation permissions from the profile's own measurement frame. */
  getProfileExportFrame?: (id: string) => { readonly geographic: boolean; readonly verticalRefused: boolean } | null;
  /**
   * Re-sample one profile with user-set sampler parameters (B7/B8, v0.4.5):
   * corridor half-width in METRES, elevation percentile, sample count. Null
   * fields reset that parameter to its default (auto corridor / p25 / 64).
   * The controller re-samples and emits a change; the panel re-renders with
   * the values that actually shaped the new chart. Optional — without it the
   * sampler controls are simply not rendered.
   */
  onProfileResample?: (id: string, params: ProfileResampleParams) => void;
  /**
   * Highlight (or clear) one scene profile-station dot as the reader hovers a
   * profile-chart tick or station-table row. `stationIndex` indexes the dots of
   * measurement `id` in `MeasurementSummary.profileStationChainages` order;
   * `null` (with either argument) clears the highlight. Purely a display
   * coupling — the host forwards it to the controller and requests a frame.
   * Optional: without it the profile panel renders exactly as before, inert.
   */
  onStationHover?: (id: string | null, stationIndex: number | null) => void;
  /**
   * Open the docked Profile Workbench for one measurement, resolving true when
   * a dock was mounted and false when it was not.
   *
   * The panel treats false as "use the surface you already have": `ResultFocus`
   * opens instead, so Expand works whether or not the workbench chunk arrives,
   * whether or not this viewport carries a dock, and whether or not the host
   * wired the callback at all. The panel decides nothing about which
   * measurements qualify — the host owns that rule — and never learns what a
   * dock, a stage or a Viewer is.
   */
  openProfileWorkbench?: (summary: MeasurementSummary) => Promise<boolean>;
  /** Box rows only: copy this box into the Clip tool. Area rows only: analyse the area from the source. */
  onUseAsClip?: (id: string) => void; readonly onAnalyseArea?: (id: string) => void; readonly analyseAreaOff?: string; readonly onCheckAreaReceipt?: () => void;
  /** The profile's ground comparison the workbench still holds, for the sheet. */
  readonly getProfileGroundComparison?: (id: string) => GroundComparison | null;
}

/**
 * Coupling passed into the profile builders so a hovered chart tick / table
 * row can brighten the matching scene dot. `stationChainages` are the scene
 * dots' chainages (metres, dot order); `notify(i)` reports the resolved dot
 * index (or null on leave) up to the panel's `onStationHover`.
 */
interface StationHoverCoupling {
  readonly stationChainages: readonly number[];
  readonly notify: (stationIndex: number | null) => void;
}

/** The scene dot whose chainage is nearest `target` (metres). Callers guard emptiness. */
function nearestStationIndex(stationChainages: readonly number[], target: number): number {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < stationChainages.length; i++) {
    const d = Math.abs(stationChainages[i] - target);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

/**
 * Attach a symmetric hover coupling to one element: pointer-enter reports
 * `stationIndex`, pointer-leave clears it. `mouseenter`/`mouseleave` don't
 * bubble, so a leave always pairs with its own enter and the highlight can't
 * get stuck when the pointer crosses between adjacent targets. The nodes are
 * discarded whole on the next `_renderList`, taking these listeners with them.
 */
function bindStationHover(
  node: EventTarget,
  stationIndex: number,
  coupling: StationHoverCoupling,
): void {
  node.addEventListener('mouseenter', () => coupling.notify(stationIndex));
  node.addEventListener('mouseleave', () => coupling.notify(null));
}

export class MeasurePanel {
  /** The panel element — append to the stage overlay. */
  readonly element: HTMLElement;
  private readonly _cb: MeasurePanelCallbacks;
  private readonly _list: HTMLElement;
  private readonly _listPress: PressGuard;
  /** Chain mode state — owned by the panel. */
  private _chainOn = false;
  /** Set of measurement ids checked in chain mode. */
  private readonly _chainSelection = new Set<string>();
  /** Active chain operation. Defaults to 'sum'. */
  private _chainOp: ChainOperation = 'sum';
  /** Active chain dimension. Defaults to 'length'. */
  private _chainDim: ChainDimension = 'length';
  /** Chain UI surfaces, populated in the constructor. */
  private readonly _chainBar: HTMLElement;
  private readonly _chainResult: HTMLElement;
  /** Most recently rendered summaries — used by the chain redraw path. */
  private _summaries: MeasurementSummary[] = [];
  /** Rows whose trust reasons are open; a row rebuild keeps them open. */
  private readonly _trustOpen = new Set<string>();
  /** Persistent geographic-CRS caveat, toggled via {@link setGeographicNotice}. */
  private readonly _geoNotice: HTMLElement;
  /** Whether the active CRS is geographic, as last set by {@link setGeographicNotice}. */
  private _geographicCrs = false;
  /** Whether the active frame has no valid local vertical, as last set by {@link setGeographicNotice}. */
  private _verticalRefused = false;
  /**
   * Active `ResizeObserver` instances created for the profile-chart
   * persistence path. Each `_renderList()` call detaches and replaces
   * the existing chart DOM nodes; without an explicit teardown, the
   * observers they were attached to would leak (they still hold a
   * closure over the now-detached chart and over the localStorage
   * write callback). Tracking them here lets the next render
   * `disconnect()` every one before rebuilding the list.
   */
  private _chartObservers: ResizeObserver[] = [];
  /**
   * Sampler edits not applied yet, by measurement ID, and the one timer that
   * applies them (B7/B8). They hold values and no input, so a redraw keeps them.
   */
  private readonly _samplerEdits = new Map<string, ProfileResampleParams>();
  private _samplerTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Scene-level measurement-context facts, fed by the host via
   * {@link setConfidenceContext}. Null until the host speaks; the panel then
   * renders the FAIL-CLOSED default (approximate — shared datum unresolved),
   * so a value can never read as more than the scene has proven.
   */
  private _confidenceScene: MeasureSceneContext | null = null;

  constructor(callbacks: MeasurePanelCallbacks) {
    this._cb = callbacks;
    this._list = el('div', { className: 'olv-mp-list' });
    this._listPress = createPressGuard(this._list);
    this._chainBar = this._buildChainBar();
    this._chainResult = this._chainBar.querySelector('.olv-mp-chain-result') as HTMLElement;

    // Export / import a measurement session.
    const fileInput = el('input', { className: 'olv-file-input', type: 'file' });
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) this._cb.onImport(file);
      fileInput.value = ''; // let the same file be re-picked
    });
    const exportBtn = el('button', {
      className: 'olv-mp-action olv-lt-quiet',
      text: actionTitle('session.export'),
      // The .olvsession file is useful standalone: plain JSON with measurement
      // coordinates, annotation text and named views, kept on the device. The
      // class changes of a loaded scan go in it when they fit.
      title: SAVE_SESSION_HINT,
    });
    exportBtn.addEventListener('click', () => {
      exportBtn.blur();
      this._cb.onExport();
    });
    const importBtn = el('button', {
      className: 'olv-mp-action olv-lt-quiet',
      text: actionTitle('session.open'),
      title:
        'Open a saved .olvsession to restore measurements, annotations, views, ' +
        'camera and render settings. You can also drag the ' +
        '.olvsession onto the viewer.',
    });
    importBtn.addEventListener('click', () => {
      importBtn.blur();
      fileInput.click();
    });

    // v0.3.9 — Chain toggle. Surfaces a per-row checkbox + a header bar
    // with operation/dimension chip rails and a live aggregate result.
    const chainBtn = el('button', {
      className: 'olv-mp-action olv-lt-quiet',
      text: 'Chain',
      title:
        'Aggregate selected measurements: sum / average / min / max across length, area, volume, height, grade, or angle.',
    });
    chainBtn.setAttribute('aria-pressed', 'false');
    chainBtn.addEventListener('click', () => {
      chainBtn.blur();
      this._chainOn = !this._chainOn;
      chainBtn.classList.toggle('olv-mp-action-active', this._chainOn);
      chainBtn.setAttribute('aria-pressed', String(this._chainOn));
      this._chainBar.classList.toggle('olv-hidden', !this._chainOn);
      this._renderList();
      this._recomputeChain();
    });

    // v0.3.6 mobile collapse — chevron toggle in the head row, hidden
    // on desktop, lets thumb users reclaim canvas with one tap.
    const collapseBtn = el('button', {
      className: 'olv-collapse-toggle',
      type: 'button',
      ariaLabel: 'Collapse panel',
      title: 'Collapse this panel',
    });
    collapseBtn.append(el('span', { className: 'olv-chevron', text: '▾' }));
    const title = el('div', { className: 'olv-mp-title', text: 'Measurements' });
    const head = el('div', { className: 'olv-panel-head' }, [title, collapseBtn]);
    const toggleCollapsed = () => {
      this.element.classList.toggle('olv-collapsed');
    };
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleCollapsed();
    });
    head.addEventListener('click', (e) => {
      if (e.target === head || e.target === title) toggleCollapsed();
    });
    // Honest-units notice for geographic (degree) CRSs — hidden by default,
    // toggled by the host from the same CrsService subscription that feeds
    // the controller's unit factor. Persistent (not per-row): the limitation
    // is a property of the scan's frame, not of any single measurement, and
    // it must stay visible while any measurement is read. Same copy as the
    // hint bar and the per-measurement trust reason, so the wording cannot
    // fork. Reuses the project-wide `.olv-caveat` honesty primitive.
    this._geoNotice = el('div', {
      className: 'olv-caveat olv-mp-geo-notice olv-hidden',
      text: GEOGRAPHIC_CRS_MEASURE_NOTICE,
    });
    this.element = el('aside', { className: 'olv-measure-panel olv-hidden' }, [
      head,
      this._geoNotice,
      this._chainBar,
      this._list,
      el('div', { className: 'olv-mp-footer' }, [
        chainBtn,
        exportBtn,
        importBtn,
        fileInput,
      ]),
    ]);
    // Explicit SE resize grip. The native `resize: horizontal` corner sits under
    // the rail's collapse tab (a z-index:20 handle pinned flush to the shared
    // right edge), which swallows the pointer-down before the drag can engage —
    // so the panel looked resizable but wasn't. This grip rides ABOVE the tab
    // and drives the same width the ResizeObserver already persists.
    this.element.append(this._buildResizeHandle());
    this._restoreRailWidth();
  }

  /** Current left-rail width in CSS pixels: the measured column width, which
   *  reflects the clamp default or any persisted override. */
  private _railWidthPx(): number {
    const rail = this.element.closest('.olv-left-panels') as HTMLElement | null;
    return rail?.offsetWidth ?? this.element.offsetWidth;
  }

  /** Write and persist the left-rail width, clamped to the rail bounds. The var
   *  drives the column width AND the grabber-tab offset, so the tabs and every
   *  left card widen together and the stack stays flush. */
  private _setRailWidth(w: number): void {
    const clamped = Math.min(RAIL_MAX_WIDTH_PX, Math.max(RAIL_MIN_WIDTH_PX, Math.round(w)));
    document.documentElement.style.setProperty(RAIL_WIDTH_VAR, `${clamped}px`);
    storageSet(RAIL_WIDTH_KEY, String(clamped));
    this.element.querySelector('.olv-mp-resize')?.setAttribute('aria-valuenow', String(clamped));
  }

  /**
   * The panel's south-east resize grip, raised above the rail collapse tab that
   * covers the native handle. A pointer drag (or arrow keys) rewrites the RAIL
   * width, not this panel alone: the panel fills the rail, so widening the rail
   * widens the tabs, the Clip box card and this panel together and keeps their
   * shared right edge aligned.
   */
  private _buildResizeHandle(): HTMLElement {
    const handle = el('div', {
      className: 'olv-mp-resize',
      title: 'Drag to resize the panel (← / → to nudge)',
      ariaLabel: 'Resize measurements panel',
    });
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    // A focusable separator states its range and value, like a slider for the rail width.
    const now = parseInt(globalThis.getComputedStyle?.(document.documentElement).getPropertyValue(RAIL_WIDTH_VAR) ?? '', 10) || RAIL_MIN_WIDTH_PX;
    for (const [k, v] of [['aria-valuemin', RAIL_MIN_WIDTH_PX], ['aria-valuemax', RAIL_MAX_WIDTH_PX], ['aria-valuenow', now]] as const) handle.setAttribute(k, String(v));
    handle.tabIndex = 0;

    let startX = 0;
    let startW = 0;
    const onMove = (e: PointerEvent): void => {
      this._setRailWidth(startW + (e.clientX - startX));
    };
    const onUp = (e: PointerEvent): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        handle.releasePointerCapture(e.pointerId);
      } catch {
        /* pointer was never captured (older engines) — nothing to release. */
      }
      handle.classList.remove('olv-mp-resize-active');
    };
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return; // primary button / pen / touch only
      startX = e.clientX;
      startW = this._railWidthPx();
      handle.classList.add('olv-mp-resize-active');
      try {
        handle.setPointerCapture(e.pointerId);
      } catch {
        /* setPointerCapture unavailable — window listeners still track the drag. */
      }
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      e.preventDefault();
    });
    // Keyboard parity — the native grip offers none, and a survey tool should be
    // driveable without a mouse. Shift takes a coarser step.
    handle.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 32 : 8;
      if (e.key === 'ArrowLeft') {
        this._setRailWidth(this._railWidthPx() - step);
        e.preventDefault();
        // The grip consumed this key. Without stopping it, the event still
        // reached NavController's window listener, whose focus guard tests
        // INPUT/TEXTAREA/SELECT by tag name and so does not recognise a
        // focused separator: the rail resized and the camera orbited at once.
        e.stopPropagation();
      } else if (e.key === 'ArrowRight') {
        this._setRailWidth(this._railWidthPx() + step);
        e.preventDefault();
        e.stopPropagation();
      }
    });
    return handle;
  }

  /**
   * Show/hide the persistent geographic-CRS measurement caveat. Driven by
   * the host from the CrsService subscription (the same seam that feeds the
   * controller's `setGeographicCrs`), so the panel and the hint bar can
   * never disagree about the active frame.
   */
  setGeographicNotice(show: boolean, verticalRefused = false): void {
    this._geographicCrs = show;
    this._verticalRefused = verticalRefused;
    this._geoNotice.classList.toggle('olv-hidden', !show);
  }

  /**
   * Restore the user's last dragged rail width. The panel fills the rail, so a
   * stored width is applied to `--olv-rail-width` for the whole column; the grip
   * writes new values as they are dragged, so no width observer is needed.
   * One key, rail-wide; clamped to the rail bounds.
   */
  private _restoreRailWidth(): void {
    const stored = Number(storageGet(RAIL_WIDTH_KEY));
    if (
      Number.isFinite(stored) &&
      stored >= RAIL_MIN_WIDTH_PX &&
      stored <= RAIL_MAX_WIDTH_PX
    ) {
      document.documentElement.style.setProperty(RAIL_WIDTH_VAR, `${stored}px`);
    }
  }

  /** Build the chain bar that sits above the list when chain mode is on. */
  private _buildChainBar(): HTMLElement {
    const ops: ChainOperation[] = ['sum', 'mean', 'min', 'max', 'count'];
    const dims: ChainDimension[] = [
      'length',
      'area',
      'volume-fill',
      'volume-cut',
      'volume-net',
      'height',
      'angle',
      'grade',
    ];

    const opRow = el('div', { className: 'olv-mp-chain-chips' });
    for (const op of ops) {
      const chip = el('button', {
        className: 'olv-mp-chain-chip',
        text: OPERATION_LABEL[op],
        title: `Aggregate by ${OPERATION_LABEL[op].toLowerCase()}.`,
      });
      chip.dataset.op = op;
      chip.addEventListener('click', () => {
        chip.blur();
        this._chainOp = op;
        this._paintChipActive(opRow, 'op', op);
        this._recomputeChain();
      });
      opRow.append(chip);
    }
    this._paintChipActive(opRow, 'op', this._chainOp);

    const dimRow = el('div', { className: 'olv-mp-chain-chips' });
    for (const dim of dims) {
      const chip = el('button', {
        className: 'olv-mp-chain-chip',
        text: DIMENSION_LABEL[dim],
        title: `Aggregate over ${DIMENSION_LABEL[dim].toLowerCase()}.`,
      });
      chip.dataset.dim = dim;
      chip.addEventListener('click', () => {
        chip.blur();
        this._chainDim = dim;
        this._paintChipActive(dimRow, 'dim', dim);
        this._recomputeChain();
      });
      dimRow.append(chip);
    }
    this._paintChipActive(dimRow, 'dim', this._chainDim);

    const result = el('div', {
      className: 'olv-mp-chain-result',
      text: '— · select rows below',
    });

    return el('div', { className: 'olv-mp-chain-bar olv-hidden' }, [
      el('div', { className: 'olv-mp-chain-label', text: 'Chain' }),
      opRow,
      dimRow,
      result,
    ]);
  }

  /** Paint the active chip in a row by data attribute. */
  private _paintChipActive(
    row: HTMLElement,
    attr: 'op' | 'dim',
    value: string,
  ): void {
    const chips = row.querySelectorAll<HTMLElement>('.olv-mp-chain-chip');
    chips.forEach((c) => {
      c.classList.toggle(
        'olv-mp-chain-chip-active',
        c.dataset[attr] === value,
      );
    });
  }

  /**
   * Recompute the chain aggregate against the current selection and
   * paint the result chip. No-op when chain mode is off or no
   * `onChainAggregate` callback is wired.
   */
  private _recomputeChain(): void {
    if (!this._chainOn) return;
    if (this._chainSelection.size === 0) {
      this._chainResult.textContent = '— · select rows below';
      return;
    }
    if (!this._cb.onChainAggregate) {
      this._chainResult.textContent = '—';
      return;
    }
    const result = this._cb.onChainAggregate(
      [...this._chainSelection],
      this._chainDim,
      this._chainOp,
    );
    if (!result) {
      this._chainResult.textContent = '—';
      return;
    }
    const opLabel = OPERATION_LABEL[result.operation];
    const dimLabel = DIMENSION_LABEL[result.dimension];
    // US survey feet only when every selected measurement reads in them.
    const picked = this._summaries.filter((s) => this._chainSelection.has(s.id));
    const foot = picked.length > 0 && picked.every((s) => s.lengthFoot === 'us') ? 'us' : 'intl';
    const formatted = formatChainResult(result, this._cb.getUnitSystem ? this._cb.getUnitSystem() : 'metric', foot);
    // Caveat: when the operation skipped some rows because they don't
    // contribute to the chosen dimension, surface the gap.
    const coverage =
      result.contributingCount < result.totalCount
        ? ` · ${result.contributingCount}/${result.totalCount} rows`
        : '';
    this._chainResult.textContent = `${opLabel} ${dimLabel}: ${formatted}${coverage}`;
  }

  /** Show or hide the panel. */
  setVisible(visible: boolean): void {
    // Hiding the panel can strand a station hover (no `mouseleave` fires on a
    // now-hidden row), which would leave a scene dot lit; clear it on the way
    // out. The host no-ops when nothing was highlighted.
    if (!visible) this._cb.onStationHover?.(null, null);
    this.element.classList.toggle('olv-hidden', !visible);
  }

  /**
   * Build and download a full-page PDF profile sheet for one profile
   * measurement. pdf-lib is dynamic-imported so it stays out of the
   * initial bundle; the button shows progress and a failure state rather
   * than failing silently.
   */
  /**
   * Export one profile by id, for a surface that has no summary in hand.
   *
   * The docked workbench's own Export PDF control comes through here rather
   * than assembling the builder's inputs a second time. A sheet states its
   * read scope and the classification basis of the heights on it, and those
   * are exactly the parameters a second call site drops; there is one
   * assembly, and both controls run it.
   *
   * Rejects when the id names nothing this panel is showing, so the control
   * that called it can report a failure instead of appearing to succeed.
   */
  async exportProfilePdf(id: string): Promise<void> {
    const s = this._summaries.find((x) => x.id === id);
    if (!s) throw new Error(`No measurement ${id} to export.`);
    await this._buildProfileSheet(s);
  }

  private async _exportProfilePdf(
    s: MeasurementSummary,
    btn: HTMLButtonElement,
    note?: HTMLElement,
  ): Promise<void> {
    if (!s.profileChart || s.profileChart.length < 2) return;
    const label = btn.textContent ?? 'Export PDF';
    btn.disabled = true;
    btn.textContent = 'Exporting…';
    setExportRefusalNote(note, null);
    try {
      await this._buildProfileSheet(s, btn);
    } catch (err) {
      // A refusal is a sentence to act on: it goes on the line under the button.
      const refused = exportRefusalText(err);
      if (refused && note) setExportRefusalNote(note, refused);
      else {
        console.error('OpenLiDARViewer: profile PDF export failed.', err);
        if (classifyLoadError(err) === 'stale-chunk') reportChunkFailure('PDF export');
        btn.textContent = 'Export failed';
        setTimeout(() => {
          btn.textContent = label;
          btn.disabled = false;
        }, 1800);
        return;
      }
    }
    btn.textContent = label;
    btn.disabled = false;
    focusIfLost(btn);
  }

  /**
   * Assemble the sheet's inputs and download it. THE one assembly.
   *
   * Throws on failure rather than reporting it, so each control that calls it
   * shows the failure in its own vocabulary.
   */
  private async _buildProfileSheet(s: MeasurementSummary, from: HTMLElement | null = null): Promise<void> {
    const { exportProfileSheet, ProfileExportRefusal } = await loadProfileExport(), owner = this._cb.getProfileOwner?.(s.id);
    const refuse = (why: string): never => { throw new ProfileExportRefusal(why); };
    // Read together, before anything is awaited, each time the flow asks: a scan
    // swap in between would label this profile with the next scan's frame.
    const capture = () => {
      const now = this._summaries.find((x) => x.id === s.id);
      if (!now?.profileChart || now.profileChart.length < 2) return refuse('This profile is no longer open.');
      // A geographic frame refuses the sheet's grades and chainages, as it refuses the CSV.
      const refusal = this._profileFrameRefusal(now);
      const context = this._cb.getProfileExportContext ? this._cb.getProfileExportContext(now.id) : null;
      const why = refusal ?? context?.refused;
      return why ? refuse(why) : { summary: now, context, unitSystem: this._displayUnits(now) };
    };
    await exportProfileSheet({
      capture, fields: owner?.sheet, draftOwner: owner, saveFields: (f) => this._cb.onProfileSheet?.(s.id, f),
      extras: (now) => this._cb.getProfileSheetExtras?.(now.id, now) ?? Promise.resolve(null), download: triggerDownload, returnFocusTo: from,
      groundComparison: (now) => this._cb.getProfileGroundComparison?.(now.id) ?? null,
    });
  }

  /**
   * The surface this profile's heights are measured from.
   *
   * Resolved rather than assumed. The summary carries `profileDatumKnown`,
   * which reports that the loaded clouds agree on a render origin — the fact
   * that makes a stored local height restorable, not a declared datum. Reading
   * it as a datum is what printed "Elevation" over heights no source ever tied
   * to a sea-level surface. The measurement's provenance record answers when
   * it has an answer; otherwise the datum the CRS service resolved is
   * classified, and an unrecognised one stays `unknown`.
   *
   * The CRS is read at RENDER time, like the PDF header, so a late CRS
   * confirmation or a user override reaches the headings on the next update.
   */
  private _verticalReference(s: MeasurementSummary): VerticalReference {
    const ctx = this._cb.getProfileExportContext ? this._cb.getProfileExportContext(s.id) : null;
    return resolveProfileVerticalReference({
      datumKnown: s.profileDatumKnown,
      provenance: s.profileProvenance,
      verticalDatum: ctx?.verticalDatum ?? null,
    });
  }

  /** The panel's unit system, or `unverified` when the scan's horizontal unit is unknown. */
  private _displayUnits(s: MeasurementSummary): DisplayUnits {
    if (s.unitUnverified) return 'unverified';
    return this._cb.getUnitSystem ? this._cb.getUnitSystem() : 'metric';
  }

  private _profileFrameRefusal(s: MeasurementSummary): string | null {
    const frame = this._cb.getProfileExportFrame?.(s.id);
    return profileCsvRefusal(s, frame?.geographic ?? this._geographicCrs, frame?.verticalRefused ?? this._verticalRefused);
  }


  private _profileScaleKnown(s: MeasurementSummary): boolean {
    const frame = this._cb.getProfileExportFrame?.(s.id);
    const geographic = frame?.geographic ?? this._geographicCrs;
    const verticalRefused = frame?.verticalRefused ?? this._verticalRefused;
    return this._displayUnits(s) !== 'unverified' && !geographic && !verticalRefused;
  }

  /** A profile's Export PDF button and the line under it that says a refusal, wired to export the sheet. */
  private _profilePdfButton(s: MeasurementSummary): { readonly button: HTMLButtonElement; readonly note: HTMLElement } {
    const button = el('button', {
      className: 'olv-mp-profile-pdf',
      text: 'Export PDF',
      title: `Export ${s.name} as a scaled profile sheet (PDF)`,
      ariaLabel: `Export profile ${s.name} as PDF`,
    });
    const note = exportRefusalNote();
    button.addEventListener('click', () => {
      button.blur();
      void this._exportProfilePdf(s, button, note);
    });
    return { button, note };
  }

  /** Disable a profile CSV button, with the reason as its tooltip, when the export is refused. */
  private _applyCsvRefusal(button: HTMLButtonElement, s: MeasurementSummary): void {
    const refusal = this._profileFrameRefusal(s) ?? this._cb.getProfileExportContext?.(s.id).refused;
    if (!refusal) return;
    button.disabled = true;
    button.title = refusal;
  }

  /**
   * Download the profile's station data as a CSV (station, chainage, ground
   * height, corridor point count, grade-to-next), in the active unit
   * system. Synchronous: the builder is pure string assembly, so unlike the
   * PDF there is no chunk to load and no busy state to manage.
   */
  private _exportProfileCsv(s: MeasurementSummary): void {
    if (!s.profileChart || s.profileChart.length < 2) return;
    if (this._profileFrameRefusal(s)) return;
    const source = this._cb.getProfileExportContext?.(s.id);
    if (source?.refused) return;
    const system = this._displayUnits(s);
    const csv = buildProfileCsv(
      s.profileChart,
      system,
      this._verticalReference(s),
      s.profileCoverageNote,
      s.profileWithheld?.reduction ?? s.profileProvenance?.reduction,
      s.profileFoot,
      s.profileProvenance?.fileRead,
      s.profileChartResidentOnly,
    );
    const scanName = source?.scanName;
    triggerDownload(
      spreadsheetCsvBlob(csv),
      profileExportFileName(scanName, s.name, 'csv') ?? `${safeFileName(s.name)}-profile.csv`,
    );
  }

  /**
   * Expand, for a profile row.
   *
   * The docked workbench is the surface when the host offers one and it opens;
   * `ResultFocus` is the surface otherwise. The choice is made per press rather
   * than once at construction, because a viewport can narrow and a chunk can
   * fail between one Expand and the next.
   */
  private _openProfileFocus(s: MeasurementSummary, trigger: HTMLElement): void {
    if (!s.profileChart || s.profileChart.length < 2) return;
    const dock = this._cb.openProfileWorkbench;
    if (!dock) {
      this._openResultFocus(s, trigger);
      return;
    }
    // A refusal, a failed chunk load and a host that threw on the way to the
    // plot are the same event here: all three leave Expand with the focus view
    // it has always had. The rejection arm is not decoration — the host runs
    // the whole extraction and render pass behind this promise.
    void dock(s).then(
      (opened) => {
        if (!opened) this._openResultFocus(s, trigger);
      },
      () => this._openResultFocus(s, trigger),
    );
  }

  /**
   * Escalate a profile result into the shared focus surface — the same chart,
   * stats and full station table the dock renders, given room to read. Pure
   * presentation: every node comes from the existing renderers/builders
   * (`renderProfileChart`, `profileSummaryRows`, `buildStationTable`) and the
   * export buttons reuse the panel's own CSV / PDF paths, so nothing here can
   * disagree with the in-dock numbers. `ResultFocus` owns the chrome + a11y.
   *
   * Also the fallback for every case the workbench declines.
   */
  private _openResultFocus(s: MeasurementSummary, trigger: HTMLElement): void {
    if (!s.profileChart || s.profileChart.length < 2) return;
    const samples = s.profileChart;
    const system = this._displayUnits(s);
    const reference = this._verticalReference(s);
    const scaleKnown = this._profileScaleKnown(s);
    const vex = scaleKnown ? readProfileVex() : 0;

    openResultFocus({
      title: s.name,
      triggerEl: trigger,
      render: (container) => {
        // Chart — the SAME renderer, given the surface's larger reading height.
        const chart = renderProfileChart(samples, vex, system, undefined, scaleKnown, s.profileFoot);
        chart.classList.add('olv-rf-chart');
        // The focus chart is modal-wide: draw it again at its real box so the
        // stated stretch holds here too.
        // The observer lives as long as the chart it watches; the dialog drops both.
        try {
          const ro = new ResizeObserver(() => {
            (chart as ProfileChartEl)._olvRelayout?.();
            (chart as ProfileChartEl)._olvRefitXLabels?.();
          });
          ro.observe(chart);
        } catch {
          // No observer: the first draw's assumed box stands.
        }

        // Stats — the same summary rows, as a clean multi-column grid.
        const stats = el('dl', {
          className: 'olv-rf-stats',
          ariaLabel: `Profile summary for ${s.name}`,
        });
        for (const row of profileSummaryRows(computeProfileSummary(samples), system, reference, s.profileFoot, s.profilePickedRiseM)) {
          stats.append(
            el('div', { className: 'olv-rf-stat' }, [
              el('dt', { className: 'olv-rf-stat-label', text: row.label }),
              summaryValue('olv-rf-stat-value', row),
            ]),
          );
        }

        // Station table — the same builder, materialised eagerly (the reader
        // opened the focus view precisely to read the whole table).
        const unitLabel = unitLabelOf(system, s.profileFoot);
        const stationRows = profileStationRows(samples, system, s.profileFoot);
        const { table, build } = buildStationTable(
          stationRows,
          unitLabel,
          s.name,
          heightLabel(reference),
        );
        build();
        const stations = el('div', { className: 'olv-rf-stations' }, [
          el('div', {
            className: 'olv-rf-section-label',
            text: `Station table (${stationRows.length})`,
          }),
          el('div', { className: 'olv-mp-stations-wrap olv-rf-stations-wrap' }, [table]),
        ]);

        container.append(chart, stats, stations);

        // Streaming-resident caveat — the same honest coverage line as the dock.
      if (s.profileChartResidentOnly) {
          container.append(
            el('div', {
              className: 'olv-mp-chart-caveat',
              text: 'Resident-node analysis only: profile may refine as streaming loads.',
            }),
          );
        }
        const read = fileReadNote(s);
        if (read) container.append(el('div', { className: 'olv-mp-chart-caveat', text: read }));
        const local = localHeightsNotice(s);
        if (local) container.append(el('div', { className: 'olv-mp-chart-caveat', text: local }));

        // Export actions reuse the panel's own builders (CSV → buildProfileCsv,
        // PDF → the scaled sheet), so the focus view is a place to work.
        const csvBtn = el('button', {
          className: 'olv-mp-profile-pdf',
          text: 'CSV',
          title: `Export ${s.name} station data as CSV`,
          ariaLabel: `Export profile ${s.name} station data as CSV`,
        });
        this._applyCsvRefusal(csvBtn, s);
        csvBtn.addEventListener('click', () => {
          csvBtn.blur();
          this._exportProfileCsv(s);
        });
        const { button: pdfBtn, note: pdfNote } = this._profilePdfButton(s);
        this._applyCsvRefusal(pdfBtn, s);
        container.append(el('div', { className: 'olv-rf-actions' }, [csvBtn, pdfBtn]), pdfNote);
      },
    });
  }

  /**
   * The profile sampler controls (B7/B8, v0.4.5): a `<details>` whose summary
   * is the live caption — "Corridor ±… · p… of corridor · N samples" — and
   * whose body holds the corridor / percentile / sample-count inputs plus a
   * Reset.
   * Corridor is entered in the display unit (m or ft) and converted to metres
   * before it reaches the controller, which clamps to the shared bounds.
   * Returns null when the host wired no resample callback or the row carries
   * no chart (pre-chart session imports).
   */
  private _buildSamplerControls(
    s: MeasurementSummary,
    system: DisplayUnits,
  ): HTMLElement | null {
    const resample = this._cb.onProfileResample;
    if (!resample || !s.profileChart || s.profileChart.length < 2) return null;
    const imperial = system === 'imperial';
    const corrM = s.profileCorridorWidthM;
    const pct = s.profileGroundPercentile ?? DEFAULT_GROUND_PERCENTILE;
    const nSamples = s.profileChart.length;

    // Caption — the chart's provenance line. "auto" only appears for
    // pre-v0.4.5 measurements whose record never stored the corridor.
    const caption =
      `Corridor ±${corrM != null ? formatLength(corrM, system, s.profileFoot) : 'auto'} · ` +
      `p${pct} of corridor · ${nSamples} samples`;
    if (s.scanNotOpen) return el('div', { className: 'olv-mp-breakdown olv-mp-sampler-caption', text: caption, title: SCAN_NOT_OPEN_SAMPLER_NOTE });

    const unitLabel = system === 'unverified' ? 'units' : unitLabelOf(system, s.profileFoot);
    const ftPerM = feetPerMetre(s.profileFoot);
    const toDisplay = (m: number): number => (imperial ? m * ftPerM : m);
    const corrInput = el('input', {
      className: 'olv-mp-sampler-input',
      title:
        'Corridor half-width on each side of the line: points beyond it are ' +
        'ignored. Wider smooths; narrower follows micro-relief.',
      ariaLabel: `Corridor half-width (${unitLabel})`,
    }) as HTMLInputElement;
    corrInput.type = 'number';
    corrInput.min = String(toDisplay(MIN_CORRIDOR_HALF_WIDTH_M));
    corrInput.max = String(Math.round(toDisplay(MAX_CORRIDOR_HALF_WIDTH_M)));
    corrInput.step = 'any';
    // The inputs show an edit that is still waiting; the caption, the chart's own settings.
    const waiting = this._samplerEdits.get(s.id);
    const shownCorrM = waiting ? waiting.corridorWidthM : corrM;
    const shownSamples = waiting?.sampleCount ?? nSamples;
    if (shownCorrM != null) corrInput.value = String(Number(toDisplay(shownCorrM).toFixed(2)));
    else corrInput.placeholder = 'auto';

    const pctInput = el('input', {
      className: 'olv-mp-sampler-input',
      title:
        'Per-bin elevation percentile over the corridor returns: 25 is a ' +
        'lower-percentile surface, 50 the median, 100 the highest return. ' +
        'Known non-ground classes (vegetation, building, noise) are excluded ' +
        'only where a source supplies a classification; unclassified returns ' +
        'still count towards the percentile.',
      ariaLabel: 'Elevation percentile (0–100)',
    }) as HTMLInputElement;
    pctInput.type = 'number';
    pctInput.min = '0';
    pctInput.max = '100';
    pctInput.step = '5';
    pctInput.value = String(waiting?.groundPercentile ?? pct);

    const cntSelect = el('select', {
      className: 'olv-mp-sampler-input',
      title: 'Bins along the line: more bins resolve shorter features.',
      ariaLabel: 'Sample count',
    }) as HTMLSelectElement;
    for (const n of PROFILE_SAMPLE_COUNT_OPTIONS) {
      const opt = el('option', { text: String(n) }) as HTMLOptionElement;
      opt.value = String(n);
      cntSelect.append(opt);
    }
    // Pre-select the chart's actual bin count when it is one of the choices;
    // otherwise fall back to the default so the select never lies silently
    // (the caption above always states the true count).
    cntSelect.value = (PROFILE_SAMPLE_COUNT_OPTIONS as readonly number[]).includes(shownSamples)
      ? String(shownSamples)
      : '64';

    const edited = (): ProfileResampleParams => {
      const rawCorr = corrInput.value.trim();
      const corrVal = rawCorr === '' ? Number.NaN : Number(rawCorr);
      const cnt = Number(cntSelect.value);
      const pctVal = Number(pctInput.value);
      // Empty input = keep auto; the controller clamps out-of-range values.
      let corridorWidthM: number | null;
      if (Number.isFinite(corrVal)) {
        corridorWidthM = imperial ? corrVal / ftPerM : corrVal;
      } else {
        corridorWidthM = null;
      }
      return {
        corridorWidthM,
        groundPercentile: Number.isFinite(pctVal) ? pctVal : null,
        sampleCount: Number.isFinite(cnt) ? cnt : null,
      };
    };
    // Every successful resample redraws the whole list and replaces these
    // inputs, so a held number spinner is applied once, after it settles.
    const applyDebounced = (): void => {
      this._samplerEdits.set(s.id, edited());
      this._armSamplerTimer();
    };
    corrInput.addEventListener('change', applyDebounced);
    pctInput.addEventListener('change', applyDebounced);
    cntSelect.addEventListener('change', applyDebounced);

    const resetBtn = el('button', {
      className: 'olv-mp-sampler-reset',
      text: 'Reset',
      title: 'Back to the defaults: auto corridor (5% of length, at most 5 m on a scan with a metre scale), 25th elevation percentile, 64 samples',
      ariaLabel: `Reset sampling parameters for ${s.name}`,
    });
    resetBtn.addEventListener('click', () => {
      resetBtn.blur();
      // Reset is immediate and discards an edit of this profile still waiting.
      this._samplerEdits.delete(s.id);
      resample(s.id, { corridorWidthM: null, groundPercentile: null, sampleCount: null });
    });

    const field = (labelText: string, input: HTMLElement): HTMLElement =>
      el('label', { className: 'olv-mp-sampler-field' }, [
        el('span', { className: 'olv-mp-sampler-label', text: labelText }),
        input,
      ]);

    const body = el('div', { className: 'olv-mp-sampler-body' }, [
      field(`Corridor ± (${unitLabel})`, corrInput),
      field('Elevation percentile', pctInput),
      field('Samples', cntSelect),
      resetBtn,
    ]);
    return el('details', { className: 'olv-mp-sampler' }, [
      el('summary', {
        className: 'olv-mp-sampler-summary',
        text: caption,
        title: 'Sampling settings used for this chart. Open to adjust them.',
      }),
      body,
    ]);
  }

  /** Apply the waiting sampler edits after {@link SAMPLER_DEBOUNCE_MS}, counted from the last call. */
  private _armSamplerTimer(): void {
    if (this._samplerTimer !== null) clearTimeout(this._samplerTimer);
    this._samplerTimer = setTimeout(() => {
      this._samplerTimer = null;
      const listed = new Set(this._summaries.map((s) => s.id));
      const due = [...this._samplerEdits].filter(([id]) => listed.has(id));
      this._dropLostSamplerEdits();
      for (const [id] of due) this._samplerEdits.delete(id);
      for (const [id, params] of due) this._cb.onProfileResample?.(id, params);
    }, SAMPLER_DEBOUNCE_MS);
  }

  /** Drop the waiting edits of measurements that are gone, unless an Undo can still bring them back. */
  private _dropLostSamplerEdits(): void {
    if (this._undoOff) return;
    for (const id of this._samplerEdits.keys()) if (!this._summaries.some((s) => s.id === id)) this._samplerEdits.delete(id);
  }

  /**
   * Feed the scene-level measurement-context facts (datum resolved? layer set
   * proven? vertical reference known?). Until this is called the panel stays
   * on the fail-closed default — approximate, shared datum unresolved — so
   * silence can never look like verification. No-op on identical facts so the
   * host may call it on every refresh without churning the list DOM.
   */
  setConfidenceContext(scene: MeasureSceneContext): void {
    const prev = this._confidenceScene;
    if (
      prev &&
      prev.datumResolved === scene.datumResolved &&
      prev.layers === scene.layers &&
      prev.verticalReferenceKnown === scene.verticalReferenceKnown &&
      prev.unitVerified === scene.unitVerified &&
      prev.verticalUnitBorrowed === scene.verticalUnitBorrowed
    ) {
      return;
    }
    this._confidenceScene = scene;
    this._renderList();
  }

  /** Rebuild the measurement list from the controller's summaries. */
  update(summaries: MeasurementSummary[]): void {
    this._summaries = summaries;
    // Prune chain selection of any ids that no longer exist (a row
    // that the user deleted, or a session load that swapped the set).
    const valid = new Set(summaries.map((s) => s.id));
    for (const id of this._chainSelection) {
      if (!valid.has(id)) this._chainSelection.delete(id);
    }
    // While the timer runs, a deletion may still get its Undo offer.
    if (this._samplerTimer === null && this._samplerEdits.size > 0) {
      this._dropLostSamplerEdits();
      // What waits here was deleted. Only the Undo brings its edit back, not a session that holds the same ID.
      if (!this._undoing) for (const s of summaries) this._samplerEdits.delete(s.id);
      if (summaries.some((s) => this._samplerEdits.has(s.id))) this._armSamplerTimer();
    }
    this._renderList();
    if (this._chainOn) this._recomputeChain();
  }

  /**
   * Open one profile in the Profile Workbench, the way its own button does.
   * False when `id` is not a plotted profile in this panel.
   */
  openInWorkbench(id: string): boolean {
    const s = this._summaries.find((x) => x.id === id);
    if (!s || s.kind !== 'profile' || !s.profileChart || s.profileChart.length < 2) return false;
    const trigger =
      Array.from(this._list.querySelectorAll<HTMLElement>('.olv-mp-open-workbench')).find((b) => b.dataset.measurementId === id) ??
      this.element;
    this._openProfileFocus(s, trigger);
    return true;
  }

  /**
   * Bring one measurement's row into view and focus the row itself, so the
   * result card's "Open details" lands on the row it is about without opening
   * its name for editing or focusing a field a collapsed sheet hides. False
   * when the panel has no such row (it was deleted, or the list has not rendered).
   */
  focusRow(id: string): boolean {
    const row = Array.from(this._list.querySelectorAll<HTMLElement>('.olv-mp-row')).find(
      (r) => r.getAttribute('data-measurement-id') === id,
    );
    if (!row) return false;
    row.scrollIntoView?.({ block: 'nearest' });
    row.tabIndex = -1;
    row.focus();
    return true;
  }

  /**
   * Delete one measurement the way its row's × does, for the result card's
   * Delete. False when the panel lists no such row.
   */
  deleteRow(id: string): boolean {
    if (!this._summaries.some((s) => s.id === id)) return false;
    this._cb.onDelete(id);
    return true;
  }

  /** The newest plotted profile, whose Workbench button is the primary action. */
  private _newestProfileId(): string | null {
    for (let i = this._summaries.length - 1; i >= 0; i--) {
      const s = this._summaries[i];
      if (s && s.kind === 'profile' && s.profileChart && s.profileChart.length >= 2) return s.id;
    }
    return null;
  }

  private _workbenchButton(s: MeasurementSummary): HTMLButtonElement {
    const primary = s.id === this._newestProfileId();
    const b = el('button', {
      className: `olv-mp-open-workbench${primary ? ' olv-primary-action' : ''}`,
      type: 'button',
      text: 'Open in Profile Workbench',
      ariaLabel: `Open in Profile Workbench: ${s.name}`,
    }) as HTMLButtonElement;
    b.dataset.measurementId = s.id;
    b.addEventListener('click', () => this._openProfileFocus(s, b));
    return b;
  }

  private _undoOff: (() => void) | null = null;
  /** True while an Undo puts its measurements back. */
  private _undoing = false;

  /**
   * Offer Undo for a delete: a toast action, and Ctrl+Z / Cmd+Z while the
   * toast shows (8 s, the toast's time with an action). A newer delete
   * replaces the offer. Once a new measurement is being drafted the offer
   * ends, so Ctrl+Z goes back to removing the last draft point.
   */
  offerUndo(
    message: string,
    undo: () => void,
    toast?: (m: string, a: { label: string; onClick: () => void }) => void,
    isDrafting?: () => boolean,
  ): void {
    this._undoOff?.();
    const run = (): void => {
      this._undoOff?.();
      this._undoing = true;
      try { undo(); } finally { this._undoing = false; }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() !== 'z' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      if (isDrafting?.()) {
        this._undoOff?.();
        return;
      }
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      run();
    };
    const timer = setTimeout(() => this._undoOff?.(), 8000);
    window.addEventListener('keydown', onKey, true);
    this._undoOff = () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKey, true);
      this._undoOff = null;
    };
    toast?.(message, { label: 'Undo', onClick: run });
  }

  /** Internal — rebuild the list DOM from `_summaries`. */
  private _renderList(): void { this._listPress.run(() => this._drawList()); }
  private _drawList(): void {
    // Drop any live station-hover highlight BEFORE the old chart/table nodes are
    // replaced: their `mouseleave` will never fire once detached, so without
    // this an in-flight hover would leave a scene dot lit indefinitely. The
    // host no-ops (and skips the frame) when nothing was highlighted.
    this._cb.onStationHover?.(null, null);
    // The old charts' ResizeObservers go before their nodes; see `_chartObservers`.
    for (const ro of this._chartObservers) ro.disconnect();
    this._chartObservers = [];
    if (this._summaries.length === 0) {
      this._list.replaceChildren(
        el('div', { className: 'olv-mp-empty', text: 'No measurements yet. Place a distance, area or profile to list it here.' }),
      );
      return;
    }
    redrawKeepingFocus(this._list, () => this._list.replaceChildren(...this._summaries.map((s) => this._row(s))));
  }

  private _row(s: MeasurementSummary): HTMLElement {
    const dot = savedDot(s.kind);

    const name = el('input', {
      className: 'olv-mp-name',
      title: 'Type to rename this measurement',
      ariaLabel: 'Measurement name',
    });
    name.value = s.name;
    name.defaultValue = name.value; // the saved name as the field shows it, for a redraw to tell typed text by
    name.dataset.focusKey = `name:${s.id}`; // text being typed is kept over a redraw
    let committed = s.name; // a rename does not rebuild the row; it writes s.name for the next redraw

    // Each figure with its unit is one unbroken part, so a narrow panel wraps
    // the value between figures and never inside one.
    const value = readingValue(s.value);
    if (s.lineMetrics) value.title = SLANT_NOTE;
    // An area headline is the ring's plane area; the breakdown and the scene label also give the map area.
    const valueKind = s.kind === 'area' && s.areaMetrics ? el('span', { className: 'olv-mp-value-kind', text: 'plane' }) : null;

    const del = el('button', {
      className: 'olv-mp-del',
      text: '×',
      title: `Delete ${s.name}`,
      ariaLabel: `Delete ${s.name}`,
    });
    del.addEventListener('click', () => this._cb.onDelete(s.id));
    const named: [HTMLElement, string][] = [[del, 'Delete']]; // buttons whose label carries the name
    name.addEventListener('change', () => { const next = name.value.trim(); name.value = next || committed; if (!next) return; committed = name.defaultValue = s.name = next; for (const [b, verb] of named) b.setAttribute('aria-label', `${verb} ${next}`); del.title = `Delete ${next}`; this._cb.onRename(s.id, next); });

    // Chain mode adds a leading checkbox so the user can mark which
    // measurements feed the aggregate. Owned by the panel — the
    // controller is informed only at aggregate time.
    const children: HTMLElement[] = [dot, name, value, ...(valueKind ? [valueKind] : []), del];
    const onCopy = this._cb.onCopy;
    if (onCopy) {
      const copy = el('button', { className: 'olv-mp-profile-pdf olv-mp-copy olv-lt-quiet', text: 'Copy', title: 'Copy this result, with its caveat, to the clipboard', ariaLabel: `Copy ${s.name}` });
      copy.addEventListener('click', () => onCopy(s.id)); named.push([copy, 'Copy']);
      children.splice(children.indexOf(del), 0, copy);
    }
    // A plotted profile opens in the Profile Workbench from its row, not only from the button under its chart.
    if (this._cb.openProfileWorkbench && s.kind === 'profile' && s.profileChart !== undefined && s.profileChart.length >= 2) {
      const wb = el('button', { className: 'olv-mp-profile-pdf olv-mp-row-workbench olv-lt-quiet', text: 'Workbench', title: 'Open this profile in the Profile Workbench', ariaLabel: `Workbench: ${s.name}` });
      wb.addEventListener('click', () => this._openProfileFocus(s, wb)); named.push([wb, 'Workbench:']);
      children.splice(children.indexOf(del), 0, wb);
    }
    // An area's own actions sit on a line under the headline: beside the name,
    // value and Copy they pushed the row past the panel edge, out of reach.
    const areaActions: HTMLElement[] = [];
    const box = s.kind === 'box'; const act = box ? this._cb.onUseAsClip : s.kind === 'area' ? this._cb.onAnalyseArea : undefined;
    if (act) {
      const clip = el('button', { className: `olv-mp-profile-pdf olv-lt-quiet ${box ? 'olv-mp-use-clip' : 'olv-mp-analyse-area'}`, text: box ? 'Clip' : 'Analyse this area', title: box ? 'Use as clipping region' : this._cb.analyseAreaOff ?? 'Read every point inside this polygon from the COPC file and analyse it', ariaLabel: box ? `Use ${s.name} as clipping region` : `Analyse the area of ${s.name}` });
      if (!box && this._cb.analyseAreaOff) clip.setAttribute('aria-disabled', 'true'); // still clickable: it says why
      clip.addEventListener('click', () => act(s.id));
      if (box) children.splice(children.indexOf(del), 0, clip); else areaActions.push(clip);
    }
    const receipt = s.kind === 'area' ? this._cb.onCheckAreaReceipt : undefined;
    if (receipt) {
      const b = el('button', { className: 'olv-mp-profile-pdf olv-mp-check-receipt olv-lt-quiet', text: 'Check a receipt', title: 'Open an area receipt and repeat it on the open COPC scan', ariaLabel: 'Check an area receipt against the open scan' });
      b.addEventListener('click', () => receipt());
      areaActions.push(b);
    }
    if (this._chainOn) {
      const check = el('input', {
        className: 'olv-mp-chain-check',
        ariaLabel: `Include ${s.name} in chain`,
      }) as HTMLInputElement;
      check.type = 'checkbox';
      check.checked = this._chainSelection.has(s.id);
      check.addEventListener('change', () => {
        if (check.checked) this._chainSelection.add(s.id);
        else this._chainSelection.delete(s.id);
        this._recomputeChain();
      });
      children.unshift(check);
    }
    // Per-measurement honesty badge (#2): a red/yellow/green trust dot. It is a
    // button that opens the "show me why" in a line under the row (the caption
    // plus every reason that shaped the grade), since a tooltip never shows on
    // touch. A non-presentable (void-endpoint) measurement also de-emphasises
    // its number so the figure is never presented as an authoritative survey
    // value the data can't support.
    let trustWhy: HTMLElement | null = null;
    let trustDot: HTMLElement | null = null;
    if (s.trust) {
      const t = s.trust;
      let colour: string;
      if (t.grade === 'green') {
        colour = '#38b058';
      } else if (t.grade === 'yellow') {
        colour = '#e8c440';
      } else {
        colour = '#d64c40';
      }
      const badge = el('button', {
        className: `olv-mp-trust olv-mp-trust-${t.grade}`,
        type: 'button',
        text: '●',
        title: [t.caption, ...t.reasons.map((r) => `• ${r}`)].join('\n'),
        ariaLabel: `Trust ${t.grade}: ${t.caption}. Show why`,
      });
      badge.style.color = colour;
      const why = el('div', { className: 'olv-mp-trust-why', text: [t.caption, ...t.reasons].join(' · ') });
      const setOpen = (open: boolean): void => {
        why.hidden = !open;
        badge.setAttribute('aria-expanded', String(open));
        if (open) this._trustOpen.add(s.id); else this._trustOpen.delete(s.id);
      };
      setOpen(this._trustOpen.has(s.id));
      badge.addEventListener('click', () => setOpen(!this._trustOpen.has(s.id)));
      trustWhy = why;
      trustDot = badge;
      if (!t.presentable) {
        value.style.opacity = '0.55';
        value.style.textDecoration = 'underline dotted';
        value.title = value.title ? `${value.title}\n${t.caption}` : t.caption;
      }
      // Insert just after the value so the dot reads as the number's verdict.
      children.splice(children.indexOf(valueKind ?? value) + 1, 0, badge);
    }

    // A profile row with a chart is removed by its labelled "Clear profile" button.
    const charted = s.kind === 'profile' && s.profileChart !== undefined && s.profileChart.length >= 2;
    if (s.sourceRecord) {
      const text = sourceRecordText(s.sourceRecord);
      children.splice(children.indexOf(name) + 1, 0, el('span', { className: 'olv-ap-link', text: s.sourceRecord.basis === 'differs' ? 'Other revision' : 'Source not confirmed', title: text, ariaLabel: text }));
    }
    // The value, its "plane" chip and its trust dot are one item of the row:
    // they stay together when the row wraps in a narrow panel.
    const reading = el('span', { className: 'olv-mp-reading' }, [value, ...(valueKind ? [valueKind] : []), ...(trustDot ? [trustDot] : [])]);
    const laid = children.filter((c) => c !== valueKind && c !== trustDot && !(charted && c === del)).map((c) => (c === value ? reading : c));
    const headRow = el('div', { className: 'olv-mp-row' }, laid);
    headRow.setAttribute('data-measurement-id', s.id);
    const head: HTMLElement[] = trustWhy ? [headRow, trustWhy] : [headRow];
    // A profile headline is read between the picked points; the line says so and gives the horizontal length.
    if (s.profileNote) head.push(el('div', { className: 'olv-mp-breakdown', text: s.profileNote, title: PROFILE_BASIS_NOTE }));
    if (areaActions.length > 0) head.push(el('div', { className: 'olv-mp-row-action olv-mp-area-actions' }, areaActions));

    // Measurement-context line: what kind of number the value above it is.
    // Complements the per-endpoint trust dot (which grades the DATA under the
    // endpoints) with the SCENE's frame facts — datum resolved, layer set
    // proven, vertical reference known — derived by the pure policy module.
    // The label is always visible; the reason rides on the tooltip.
    const scene = sceneFactsFor(s, this._confidenceScene ?? UNRESOLVED_SCENE_CONTEXT);
    const conf = confidenceForKind(s.kind, scene);
    const confLine = el('div', {
      className: `olv-mp-confidence olv-mp-confidence-${conf.level}`,
      text: conf.label,
      title: confidenceText(conf),
    });

    // Distance / Area: the values the same picks already fixed. Reading a run,
    // a rise or a grade used to mean placing a second measurement of another
    // kind over the same points. The parts are composed by a pure helper so the
    // panel decides layout, not arithmetic or wording.
    const breakdown = breakdownParts(
      s,
      this._cb.getUnitSystem ? this._cb.getUnitSystem() : 'metric',
      // An unknown horizontal unit prints the source number marked unverified.
      s.unitUnverified
        ? { formatLength: formatUnitUnverified, formatArea: formatUnitUnverified, formatGrade, formatAngle }
        : { formatLength, formatLengthInBandOf, formatArea, formatGrade, formatAngle },
    );
    const breakdownLine = breakdown
      ? el('div', {
          className: 'olv-mp-breakdown',
          text: breakdown.text,
          title: breakdown.title,
        })
      : null;
    // A rise, slant, grade, height or volume on a file with no vertical unit
    // borrows the horizontal one; say so beside the figures, as the reference
    // plane does.
    const vunitNote = scene.verticalUnitBorrowed && summaryUsesHeight(s)
      ? el('div', { className: 'olv-mp-chart-caveat olv-mp-vunit-note', text: VERTICAL_UNIT_BORROWED_NOTE })
      : null;
    const breakdownEls = [breakdownLine, vunitNote].filter((e): e is HTMLDivElement => e !== null);
    // Volume: the base level cut and fill are measured against, under the headline.
    if (s.volumeBaseLevel) {
      breakdownEls.push(el('div', {
        className: 'olv-mp-breakdown olv-mp-base-level',
        text: s.volumeBaseLevel,
        title: 'The horizontal plane cut and fill are measured against, as an elevation when the scan has a datum. The brackets name how it was chosen.',
      }));
    }
    if (s.volumeEqualAreaBase) {
      breakdownEls.push(el('div', {
        className: 'olv-mp-breakdown olv-mp-base-level',
        text: s.volumeEqualAreaBase,
        title: 'The same low percentile of the heights with the footprint counted by area rather than by point. The volume uses the base level above.',
      }));
    }

    if (s.profileChartWithheld) breakdownEls.push(el('div', { className: 'olv-mp-chart-caveat', text: s.profileChartWithheld }));
    else if (s.unread) breakdownEls.push(el('div', { className: 'olv-mp-chart-caveat', text: s.unread }));
    // Profile-only: render a compact height-vs-distance chart strip
    // beneath the headline row. The chart is a single inline SVG, no
    // external libraries — keeps the Measurements panel a leaf module.
    if (s.kind === 'profile' && s.profileChart && s.profileChart.length >= 2) {
      // The stretch is one setting for every profile row; a stored value
      // outside the option set falls back to true scale.
      const scaleKnown = this._profileScaleKnown(s);
      const vex = scaleKnown ? readProfileVex() : 0;
      const system = this._displayUnits(s);
      // Hover coupling: a chart tick or table row highlights the scene dot at
      // the nearest chainage. Built once and shared by the chart and the table
      // so both speak the same dot index. Absent (inert) when the host wired no
      // `onStationHover`, or the profile has no intermediate station dots.
      const onStationHover = this._cb.onStationHover;
      const stationChainages = s.profileStationChainages ?? [];
      const stationCoupling: StationHoverCoupling | undefined =
        onStationHover && stationChainages.length > 0
          ? { stationChainages, notify: (i) => onStationHover(s.id, i) }
          : undefined;
      const chart = renderProfileChart(s.profileChart, vex, system, stationCoupling, scaleKnown, s.profileFoot);
      // The chart is where the eye lands, so it carries the primary "expand"
      // affordance: click (or Enter / Space) anywhere on it to open the whole
      // result. The labelled workbench button below opens the same surface.
      // What Expand opens is not one surface any more, so the promise it makes
      // is not one sentence any more. A wide viewport with a stage gets the
      // docked section workbench, which carries neither the station table nor
      // the export buttons; everything else keeps the focus view, which does.
      // A host that wired no workbench at all can still promise only the one.
      const expandName = this._cb.openProfileWorkbench
        ? `Expand profile ${s.name}: a docked section workbench on a wide viewport, a focus view otherwise`
        : `Expand profile ${s.name} to a focus view`;
      const expandTitle = this._cb.openProfileWorkbench
        ? `Expand ${s.name}: a docked section workbench on a wide viewport, otherwise a focus view with the station table and export`
        : `Expand ${s.name} full size, with the station table and export`;
      const chartWrap = el(
        'div',
        {
          className: 'olv-mp-chart-wrap',
          title: expandTitle,
          ariaLabel: expandName,
        },
        [chart],
      );
      chartWrap.setAttribute('role', 'button');
      chartWrap.tabIndex = 0;
      // A panel opened from here gives focus back to this row's chart, even after a re-render.
      chartWrap.dataset.focusKey = `profile-chart:${s.id}`;
      const openProfileFocus = (): void => this._openProfileFocus(s, chartWrap);
      // Browsers send a click after a drag of the resize corner. A press that changed the height opens nothing.
      let pressedHeight = 0;
      chartWrap.addEventListener('pointerdown', () => { pressedHeight = chart.offsetHeight; });
      chartWrap.addEventListener('click', (e) => {
        if (e.detail > 0 && pressedHeight > 0 && Math.abs(chart.offsetHeight - pressedHeight) > 1) return;
        openProfileFocus();
      });
      chartWrap.addEventListener('keydown', (e) => {
        // Only when the wrapper itself has focus, so a key pressed on a control
        // inside the chart stays with that control.
        if (e.target !== chartWrap) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openProfileFocus();
        }
      });
      // VEX chip strip — sits beneath the chart wrapper. Clicking a
      // chip writes the new VEX to localStorage and triggers a
      // re-render of the whole measurements list, so every profile
      // row picks up the new scale consistently.
      // A stated stretch is true: the chart is drawn again at its real pixel
      // box on mount and on every resize, so 1:1 and N× hold whatever the
      // panel's size. Fit fills the height with the relief and states what
      // that amounts to. The PDF computes its own paper ratios.
      const vexStrip = el('div', {
        className: 'olv-mp-vex-strip',
        ariaLabel: 'Vertical stretch',
      });
      vexStrip.setAttribute('role', 'radiogroup');
      for (const v of PROFILE_VEX_OPTIONS) {
        const chip = el('button', {
          className: 'olv-mp-vex-chip' + (v === vex ? ' olv-mp-vex-chip-active' : ''),
          text: profileVexChipLabel(v),
          title:
            v === 0
              ? 'Fit: the relief fills the chart height'
              : v === 1
                ? '1:1: heights at the same scale as distances; a steeper line is drawn at the stretch that fits it'
                : `${v}× vertical exaggeration (relief outside the band is clipped)`,
          ariaLabel:
            v === 0
              ? 'Fit the relief to the chart height'
              : v === 1
                ? 'Draw heights at the same scale as distances'
                : `Exaggerate heights ${v} times`,
        });
        chip.setAttribute('role', 'radio');
        chip.setAttribute('aria-checked', v === vex ? 'true' : 'false');
        if (v !== 0 && !scaleKnown) {
          chip.disabled = true;
          chip.title = 'A stated ratio needs distance and height in one known unit. This chart fits the relief.';
        }
        chip.addEventListener('click', () => {
          chip.blur();
          if (v === vex) return;
          storageSet(PROFILE_VEX_KEY, String(v));
          this._renderList();
        });
        vexStrip.append(chip);
      }

      // A named control for the focus view, sitting where the eye already is.
      //
      // The profile chart is resizable
      // (CSS `resize` on `.olv-mp-chart`). Restore the
      // user's last chosen height from localStorage and persist any
      // resize so the panel doesn't snap back to 140 px on every
      // re-render. One key shared across all profiles — users want
      // consistent reading height, not per-profile memory.
      if (chart.classList.contains('olv-mp-chart')) {
        const stored = Number(storageGet(PROFILE_CHART_HEIGHT_KEY));
        if (
          Number.isFinite(stored) &&
          stored >= PROFILE_CHART_MIN_HEIGHT_PX &&
          stored <= PROFILE_CHART_MAX_HEIGHT_PX
        ) {
          chart.style.height = `${stored}px`;
        }
        // ResizeObserver fires whenever the user drags the south-east
        // handle. Save the clamped height back to localStorage so the
        // next render starts at that size.
        //
        // `primed` skips the first callback, which fires synchronously
        // on `observe()` with the initial box size — without it, every
        // panel re-render would write the default 140 to localStorage
        // even when the user never touched the handle.
        //
        // The observer is pushed onto `_chartObservers` so the next
        // `_renderList()` can `disconnect()` it before replacing the
        // chart DOM nodes.
        try {
          let primed = false;
          const ro = new ResizeObserver(() => {
            // Re-fit the x labels against the chart's real width. This runs on
            // the first (synchronous, mount-time) callback too, which is where
            // the actual width first becomes readable, and again on every
            // resize. The height-persist path below stays behind `primed` so a
            // re-render never writes the default height back to storage.
            (chart as ProfileChartEl)._olvRelayout?.();
            (chart as ProfileChartEl)._olvRefitXLabels?.();
            if (!primed) {
              primed = true;
              return;
            }
            const h = chart.clientHeight;
            if (
              h >= PROFILE_CHART_MIN_HEIGHT_PX &&
              h <= PROFILE_CHART_MAX_HEIGHT_PX
            ) {
              storageSet(PROFILE_CHART_HEIGHT_KEY, String(Math.round(h)));
            }
          });
          ro.observe(chart);
          this._chartObservers.push(ro);
        } catch (err) {
          // ResizeObserver is unsupported (jsdom, very old browsers).
          // The chart still renders and resizes via CSS; only the
          // persistence path drops out — surface the diagnostic
          // instead of a silent swallow.
          console.warn(
            'OpenLiDARViewer: ResizeObserver unavailable; profile chart height will not persist across renders.',
            err,
          );
        }
      }
      // Sampler controls + caption (v0.4.5, B7/B8). The caption — the values
      // that ACTUALLY shaped the chart (corridor half-width, ground
      // percentile, sample count) — doubles as the disclosure summary so it
      // is always visible under the chart; opening it exposes the inputs.
      // Same provenance values the PDF header prints, so screen and sheet
      // can never disagree.
      const samplerBlock = this._buildSamplerControls(s, system);
      // Profile Intelligence summary (v0.4.5) — the civil headline numbers
      // beneath the chart, so length / gain / steepest section are readable
      // without exporting a PDF. Pure module computes; the panel only renders.
      // Description-list semantics so a screen reader pairs each label with
      // its value (the chart itself stays decorative/aria-hidden).
      const summary = computeProfileSummary(s.profileChart);
      const reference = this._verticalReference(s);
      const summaryList = el('dl', {
        className: 'olv-mp-profile-summary',
        ariaLabel: `Profile summary for ${s.name}`,
      });
      for (const row of profileSummaryRows(summary, system, reference, s.profileFoot, s.profilePickedRiseM)) {
        summaryList.append(
          el('div', { className: 'olv-mp-summary-row' }, [
            el('dt', { className: 'olv-mp-summary-label', text: row.label }),
            summaryValue('olv-mp-summary-value', row),
          ]),
        );
      }
      // In-panel station table (v0.4.5, B5) — collapsed by default so the
      // row stays compact, but the exact station/chainage/elevation values
      // are finally readable (and screen-reader reachable) WITHOUT exporting
      // a PDF. Built from `profileStationRows`, the same row model the CSV
      // writes, so the on-screen numbers and the export can never disagree.
      // This is also what makes the chart's aria-hidden honest: there is now
      // a real table in the DOM acting as the accessible source of truth.
      const stationRows = profileStationRows(s.profileChart, system, s.profileFoot);
      const unitLabel = unitLabelOf(system, s.profileFoot);
      const heightHeader = heightLabel(reference);
      // Lazy <tbody> (v0.6 perf): the station table is collapsed by default and
      // most measurements are never expanded, yet a dense profile carries one
      // row per sample — building every <tr>/<td> up front spends DOM work on a
      // table the user usually never opens. The shared builder defers the row
      // build until the disclosure is first opened, then caches it (build
      // exactly once). The row MODEL (`stationRows`) is still computed eagerly
      // above so the summary count, the CSV and the PDF stay in lockstep.
      const {
        table: stationTable,
        build: buildStationRows,
        showAll: stationShowAll,
      } = buildStationTable(
        stationRows,
        unitLabel,
        s.name,
        heightHeader,
        stationCoupling,
        s.profileChart.map((sample) => sample.distance),
        STATION_ROW_CAP,
      );
      const stationDetails = el('details', { className: 'olv-mp-stations' }, [
        el('summary', {
          className: 'olv-mp-stations-summary',
          text: `Station table (${stationRows.length})`,
          title: 'Exact station / chainage / elevation / grade values: the same rows the CSV exports.',
        }),
        el('div', { className: 'olv-mp-stations-wrap' }, [stationTable]),
        stationShowAll,
      ]);
      // Restore the reader's last disclosure state (default CLOSED). Setting
      // `.open` directly does not always dispatch `toggle` synchronously, so the
      // rows are built here rather than waited for.
      if (storageGet(PROFILE_STATIONS_OPEN_KEY) === '1') {
        stationDetails.open = true;
        buildStationRows();
      }
      // `toggle` fires on both open and close; build on open (self-guarded so the
      // body is materialised exactly once), and remember the state so a re-render
      // doesn't reset the reader's chosen layout. A collapsed <details> hides its
      // contents from the accessibility tree anyway, so deferring the rows costs
      // no screen-reader access — they exist by the time the table is read.
      stationDetails.addEventListener('toggle', () => {
        if (stationDetails.open) buildStationRows();
        storageSet(PROFILE_STATIONS_OPEN_KEY, stationDetails.open ? '1' : '0');
      });

      // Progressive disclosure: the Summary is the glanceable headline (open by
      // default), the station table the on-demand detail (closed). Both remember
      // their state per session so the panel reopens the way it was left.
      const summaryDetails = el('details', { className: 'olv-mp-summary-sec' }, [
        el('summary', {
          className: 'olv-mp-summary-sec-toggle',
          text: 'Summary',
          title: 'Length, gain and steepest section of the profile.',
        }),
        summaryList,
      ]);
      summaryDetails.open = storageGet(PROFILE_SUMMARY_OPEN_KEY) !== '0';
      summaryDetails.addEventListener('toggle', () => {
        storageSet(PROFILE_SUMMARY_OPEN_KEY, summaryDetails.open ? '1' : '0');
      });

      // The finished profile's next step, named and in plain sight: the chart's
      // own Expand is easy to miss. The newest profile's button is the one
      // primary action; older profiles keep the same control, quieter.
      const workbenchCta = this._cb.openProfileWorkbench ? this._workbenchButton(s) : null;
      const children: HTMLElement[] = [
        ...head,
        confLine,
        chartWrap,
        vexStrip,
        ...(workbenchCta ? [workbenchCta] : []),
        ...(samplerBlock ? [samplerBlock] : []),
        summaryDetails,
        stationDetails,
      ];
      // Streaming-resident caveat: surface a coverage caption beneath the
      // chart so the analyst understands the profile only reflects the
      // points currently resident in memory, and may refine as more
      // nodes stream in.
      if (s.profileChartResidentOnly) {
        children.push(
          el('div', {
            className: 'olv-mp-chart-caveat',
            text: 'Resident-node analysis only: profile may refine as streaming loads.',
          }),
        );
      }
      const read = fileReadNote(s);
      if (read) children.push(el('div', { className: 'olv-mp-chart-caveat', text: read }));
      // A chart of local heights looks exactly like a chart of elevations, so
      // the only thing standing between the reader and a wrong number is this
      // line. Same slot and voice as the resident-node caveat above.
      const local = localHeightsNotice(s);
      if (local) children.push(el('div', { className: 'olv-mp-chart-caveat', text: local }));
      // "Clear profile" under the chart is the row's one way to remove it: a
      // labelled button in the destructive rose vocabulary, in place of the
      // small `×` the other rows carry. Same controller delete callback.
      // A full-page PDF (scaled chart +
      // station/elevation/grade table + civil summary) an engineer can
      // print and measure off. pdf-lib is dynamic-imported on click so it
      // stays out of the initial bundle.
      const { button: pdfBtn, note: pdfNote } = this._profilePdfButton(s);
      // Station-data CSV next to the PDF. Pure builder, synchronous, no
      // lazy chunk needed.
      const csvBtn = el('button', {
        className: 'olv-mp-profile-pdf',
        text: 'CSV',
        title:
          `Export ${s.name} station data as CSV: ` +
          'station, chainage, ground height, corridor point count, grade.',
        ariaLabel: `Export profile ${s.name} station data as CSV`,
      });
      this._applyCsvRefusal(csvBtn, s);
      this._applyCsvRefusal(pdfBtn, s);
      csvBtn.addEventListener('click', () => {
        csvBtn.blur();
        this._exportProfileCsv(s);
      });
      const clearAction = el('div', { className: 'olv-mp-row-action' }, [
        csvBtn,
        pdfBtn,
        el('button', {
          className: 'olv-mp-profile-clear',
          text: 'Clear profile',
          title: 'Remove this profile',
          ariaLabel: `Clear profile ${s.name}`,
        }),
      ]);
      const clearBtn = clearAction.lastElementChild as HTMLButtonElement;
      named.push([clearBtn, 'Clear profile']);
      clearBtn.addEventListener('click', () => {
        clearBtn.blur();
        this._cb.onDelete(s.id);
      });
      children.push(clearAction, pdfNote);
      return el('div', { className: 'olv-mp-row-stack' }, children);
    }

    // Volume-only: surface the streaming-resident caveat beneath the
    // headline row when the cut/fill record was sampled against
    // resident nodes only. Same caption style as the profile branch so
    // the analyst's eye reads them as the same "may refine" signal.
    // Every volume result, lasso or polygon, carries the estimate caveat so a
    // screenshot of the row never reads as a certified quantity.
    if (s.kind === 'volume') {
      const notes: HTMLElement[] = [];
      if (s.volumeResidentOnly) {
        notes.push(el('div', {
          className: 'olv-mp-chart-caveat',
          text: 'Resident-node analysis only: cut / fill may refine as streaming loads.',
        }));
      }
      notes.push(el('div', {
        className: 'olv-mp-chart-caveat olv-mp-volume-estimate',
        text: VOLUME_ESTIMATE_NOTICE,
      }));
      return el('div', { className: 'olv-mp-row-stack' }, [
        ...head,
        confLine,
        ...breakdownEls,
        ...notes,
      ]);
    }

    return el('div', { className: 'olv-mp-row-stack' }, [
      ...head,
      confLine,
      ...breakdownEls,
    ]);
  }
}

/**
 * Render a profile chart as an inline SVG, deliverable-grade.
 *
 * v0.3.10 Profile-as-Deliverable stream — the prior renderer drew a
 * single line at 36 px tall with no grid, no axis labels, and no
 * station markers. That was fine for "confirm the profile exists" but
 * useless for "read the slope of segment 3." This version adds:
 *
 *   - Background grid (major + minor) keyed to a nice station
 *     interval (1 / 2 / 5 / 10 / 20 / 25 / 50 / 100 / … metres).
 *   - X-axis chainage labels at every major gridline.
 *   - Y-axis elevation labels at the top and bottom of the band.
 *   - Station tick marks above the X axis at every major chainage.
 *   - Vertical stretch applied to the Y mapping. v0.4.5 honesty (B3):
 *     this is a multiple of the FITTED scale, not a true paper ratio —
 *     `preserveAspectRatio="none"` stretches X and Y independently with
 *     the dragged panel size, so a stated "1:1" was never true. The
 *     control/badge now say "Fit / N× fit", relief leaving the band is
 *     clipped (SVG clip-path), and true 1:N scales live on the PDF.
 *   - The "what stretch is this" badge burned into the corner so a
 *     screenshot is unambiguous.
 *
 * NaN samples still split the line — a gap reads as a discontinuity,
 * not a phantom interpolation. The "no coverage" empty state is
 * preserved verbatim.
 *
 * Width is the panel's available column; vertical height comes from
 * the resizable wrapper (`.olv-mp-chart`). `preserveAspectRatio="none"`
 * stretches the viewBox to fill the box.
 */
/**
 * Monotonic counter for per-chart SVG clip-path ids. Clip-path ids are
 * document-global, and several profile rows can be in the DOM at once —
 * a fixed id would make every chart clip against whichever <defs> the
 * browser resolves first.
 */
let chartClipSeq = 0;

/**
 * Build the station table — a `<thead>` plus a lazily-populated `<tbody>` —
 * shared by the in-panel disclosure and the focus surface so both render the
 * identical rows from `profileStationRows` (the same model the CSV writes).
 * `build()` fills the body exactly once: the in-panel path defers it to the
 * first open (dense profiles carry one row per sample), the focus surface — a
 * deliberate "read the whole table" gesture — calls it eagerly.
 */
function buildStationTable(
  stationRows: readonly ProfileStationRow[],
  unitLabel: string,
  name: string,
  heightHeader: string,
  coupling?: StationHoverCoupling,
  rowChainages?: readonly number[],
  rowCap?: number,
): { table: HTMLElement; build: () => void; showAll: HTMLButtonElement } {
  const headerCells = [
    'Station',
    `Chainage (${unitLabel})`,
    `${heightHeader} (${unitLabel})`,
    'Points',
    'Grade (%)',
  ].map((h) => {
    const th = el('th', { className: 'olv-mp-stations-th', text: h });
    th.setAttribute('scope', 'col');
    return th;
  });
  const tbody = el('tbody');
  // Past `rowCap` rows the extra rows stay hidden behind one disclosure button.
  // The rail has a single scroller, so a long table flows in it rather than
  // scrolling inside a bounded box of its own.
  const capped = rowCap !== undefined && stationRows.length > rowCap;
  const showAll = el('button', {
    className: 'olv-mp-stations-more',
    text: `Show all ${stationRows.length}`,
    title: 'List every station row; the table shows the first few until asked.',
  }) as HTMLButtonElement;
  showAll.type = 'button';
  showAll.hidden = true;
  showAll.addEventListener('click', () => {
    for (const tr of Array.from(tbody.children) as HTMLElement[]) tr.hidden = false;
    showAll.hidden = true;
  });
  let built = false;
  // Couple rows to scene dots only when the host wired the hover callback AND
  // the per-row chainages are available to resolve each row to its nearest dot.
  const couple = coupling && coupling.stationChainages.length > 0 ? coupling : undefined;
  const build = (): void => {
    if (built) return;
    built = true;
    stationRows.forEach((r, i) => {
      // '' is an honest gap (blank in the CSV); the table shows an em dash so a
      // gap reads as "no data", not an empty cell.
      const dash = (v: string): string => (v === '' ? '—' : v);
      const tr = el('tr', {}, [
        el('td', { className: 'olv-mp-stations-td', text: r.station }),
        el('td', { className: 'olv-mp-stations-td', text: dash(r.chainage) }),
        el('td', { className: 'olv-mp-stations-td', text: dash(r.elevation) }),
        el('td', { className: 'olv-mp-stations-td', text: dash(r.points) }),
        el('td', { className: 'olv-mp-stations-td', text: dash(r.grade) }),
      ]);
      const chainage = rowChainages?.[i];
      if (couple && chainage !== undefined && Number.isFinite(chainage)) {
        const si = nearestStationIndex(couple.stationChainages, chainage);
        tr.dataset.si = String(si);
        bindStationHover(tr, si, couple);
      }
      if (capped && rowCap !== undefined && i >= rowCap) tr.hidden = true;
      tbody.append(tr);
    });
    showAll.hidden = !capped;
  };
  const table = el(
    'table',
    { className: 'olv-mp-stations-table', ariaLabel: `Station table for ${name}` },
    [el('thead', {}, [el('tr', {}, headerCells)]), tbody],
  );
  return { table, build, showAll };
}

/**
 * The chart's narrowest CSS width, the safe floor the x-label fit reasons
 * against before the overlay is in a document. The panel content box runs
 * 218-760px and the chart's own CSS floor is 180px, so a first paint that has
 * no real width to read (SSR, jsdom, the frame before mount) fits against this
 * and never overprints. After mount the fit is recomputed against the real
 * width. Coupled to `.olv-mp-chart` min-width and guarded by
 * `tests/profileAxisLabelBounds.test.ts`.
 */
const MIN_CHART_PX = 180;
/** Font size the axis labels are drawn at; matches `--text-xs`. */
const AXIS_FONT_PX = 11;

/** One x-axis label candidate, resolved to the overlay's box-fraction space. */
export interface ProfileXLabelCandidate {
  /** Position along the chart, a box-fraction percentage in [0, 100]. */
  readonly pct: number;
  /** Formatted chainage text. */
  readonly text: string;
  /** `translateX` anchor: first flush-left `0`, last flush-right `-100%`, else `-50%`. */
  readonly anchor: string;
}

/**
 * The x-axis label span markup that fits a chart `containerPx` wide.
 *
 * The label POSITIONS are box-fraction percentages, so they are width-correct
 * at any chart size; only the fit DECISION — how many of the candidates the
 * strip has room for — depends on the pixel width. The pixels handed to
 * `fitAxisLabels` are scaled to the SAME `containerPx`, so the fit reasons in
 * real pixels. Pure and DOM-free: it runs once at build time against the CSS
 * floor and again after mount against the chart's actual content width.
 */
export function profileXLabelSpansHtml(
  candidates: readonly ProfileXLabelCandidate[],
  containerPx: number,
  topPct: string,
  fontPx: number,
): string {
  const keep = fitAxisLabels({
    labels: candidates.map((c) => c.text),
    pixels: candidates.map((c) => (c.pct / 100) * containerPx),
    containerPx,
    fontPx,
    // The overlay anchors its end labels inside the plot, so the fit has to
    // judge them the same way or it drops the label carrying the extent.
    ends: 'pulled-in',
  });
  return candidates
    .map((cand, k) =>
      keep[k]
        ? `<span class="olv-mp-axis olv-mp-axis-x" data-pos="left:${cand.pct.toFixed(2)}%;top:${topPct}%;transform:translateX(${cand.anchor})">${cand.text}</span>`
        : '',
    )
    .join('');
}

/**
 * The width the x-label fit reasons against, given the overlay's measured
 * `clientWidth`. Floored at `MIN_CHART_PX` so the fit never reasons against
 * LESS than the box-fraction position math already assumes, and so a width
 * that reads as zero (never mounted, display:none, a browser that reports no
 * box) falls back to the same safe floor the first paint used.
 */
export function profileXLabelFitWidth(overlayClientWidth: number): number {
  return Math.max(
    MIN_CHART_PX,
    Number.isFinite(overlayClientWidth) && overlayClientWidth > 0
      ? overlayClientWidth
      : MIN_CHART_PX,
  );
}

/**
 * Position the axis labels from their `data-pos` through the CSSOM. The page
 * CSP refuses inline style attributes, so the markup carries none.
 */
function applyAxisPositions(root: Element): void {
  for (const n of Array.from(root.querySelectorAll<HTMLElement>('[data-pos]'))) {
    n.style.cssText = n.dataset.pos ?? '';
  }
}

/** A profile chart element carrying its post-mount x-label re-fit. */
interface ProfileChartEl extends HTMLElement {
  _olvRefitXLabels?: () => void;
  /** Redraw at the chart's real pixel box, so a stated vertical stretch is true. */
  _olvRelayout?: () => void;
}

function renderProfileChart(
  samples: readonly { distance: number; height: number }[],
  vex: ProfileVex,
  system: DisplayUnits,
  coupling?: StationHoverCoupling,
  scaleKnown = true,
  foot: FootKind = 'intl',
): HTMLElement {
  const ftPerM = feetPerMetre(foot);
  const ftLabel = unitLabelOf('imperial', foot);
  // viewBox proportioned to the (taller-than-wide) chart box so that
  // `preserveAspectRatio="none"` barely distorts the text — the prior
  // 220×60 box stretched ~3.5× horizontally and the labels were
  // unreadable. A near-square unit keeps fonts legible at the doubled
  // panel height. v0.4.0.
  const W = 200;
  const H = 300;
  const PAD_X = 30; // Room for Y-axis (elevation) labels on the left.
  const PAD_TOP = 16;
  const PAD_BOTTOM = 26; // Room for X-axis (chainage) labels below.

  // Find data bounds across hit samples only.
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const s of samples) {
    // A non-finite DISTANCE is excluded too (v0.4.5 crash guard): an
    // Infinity chainage would make `xSpan` infinite, and the station /
    // minor-grid walks below would then push gridlines forever — a frozen
    // tab, not a chart. Such a sample is corrupt; treat it as a gap.
    if (!profileSampleCovered(s) || !Number.isFinite(s.distance)) continue;
    if (s.distance < xMin) xMin = s.distance;
    if (s.distance > xMax) xMax = s.distance;
    if (s.height < yMin) yMin = s.height;
    if (s.height > yMax) yMax = s.height;
  }

  // If no hits at all, render a "no coverage" hint instead of a chart.
  if (!Number.isFinite(xMin)) {
    return el('div', {
      className: 'olv-mp-chart-empty',
      text: 'No points near the profile line: try a denser scan area.',
    });
  }

  const xSpan = Math.max(xMax - xMin, 1e-9);
  const dataSpan = Math.max(yMax - yMin, 1e-9);

  // Drawable plot area.
  const plotLeft = PAD_X;
  const plotRight = W - 2;
  const plotTop = PAD_TOP;
  const plotBottom = H - PAD_BOTTOM;
  const plotW = plotRight - plotLeft;
  const plotH = plotBottom - plotTop;

  const formatChainage = (m: number): string => {
    if (system === 'imperial') {
      const ft = m * ftPerM;
      return ft >= 5280 ? `${(ft / 5280).toFixed(1)} mi` : `${Math.round(ft)} ${ftLabel}`;
    }
    if (system === 'unverified') return `${Math.round(m)}`;
    return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`;
  };

  /**
   * Everything the pixel box decides. The SVG stretches to the box on each
   * axis separately, so the plot's pixel aspect is the box's aspect scaled by
   * the viewBox plot fractions. At a stated stretch the visible band is the
   * chart's own height in distance units over the stretch; Fit shows the
   * relief alone and reports the stretch that amounts to.
   */
  const layout = (px: { readonly width: number; readonly height: number }, measured: boolean) => {
  const plotAspect = ((px.height * plotH) / H) / ((px.width * plotW) / W);
  // At 1:1 the whole relief stays on the chart: a line steeper than the plot's
  // own aspect is drawn at the stretch that fits it, and the badge says so.
  // A stated exaggeration keeps its ratio and crops what leaves the band.
  const statedSpan = vex > 0 ? Math.max((xSpan * plotAspect) / vex, 1e-9) : dataSpan;
  const ySpan = vex === 1 ? Math.max(statedSpan, dataSpan * 1.05) : statedSpan;
  const effectiveVex = (xSpan * plotAspect) / ySpan;

  // Walk samples and collect one point-run per contiguous hit run; a
  // NaN (no-coverage) bin breaks the run so a gap stays a discontinuity.
  const midY = (yMin + yMax) * 0.5;
  const runs: Array<Array<{ x: number; y: number }>> = [];
  let run: Array<{ x: number; y: number }> = [];
  for (const s of samples) {
    // Same rule as the bounds scan above: a non-finite distance, or a sample
    // `profileSampleCovered` rejects (no finite height, or a corridor count
    // of 0), is a gap, never a plotted point.
    if (!profileSampleCovered(s) || !Number.isFinite(s.distance)) {
      if (run.length) {
        runs.push(run);
        run = [];
      }
      continue;
    }
    const x = plotLeft + ((s.distance - xMin) / xSpan) * plotW;
    // Centre the (yMax+yMin)/2 line vertically when VEX > 1 so the
    // exaggeration grows around the midline rather than collapsing
    // to the top or bottom of the band.
    const dyVisual = (s.height - midY) / ySpan; // dimensionless
    // Invert: SVG y grows downward, but elevation grows upward.
    const y = plotTop + plotH * 0.5 - dyVisual * plotH;
    run.push({ x, y });
  }
  if (run.length) runs.push(run);

  // Render each run as a straight polyline between adjacent samples. Every
  // point on a segment lies between that segment's two endpoints, so the
  // chart cannot draw an elevation the corridor never reported. Gaps are
  // never bridged: a non-finite sample already ended the run above.
  const paths = runs.map((pts) => profilePolylinePath(pts));

  // Station spacing — civil convention. The walks are iteration-capped
  // (v0.4.5 crash guard): `xSpan` is finite by the bounds scan above, but a
  // float-accumulator loop inside a render path must be bounded by
  // construction — an unbounded push here is a frozen tab.
  const stationInterval = autoStationInterval(xSpan);
  const stations: number[] = [];
  for (let c = 0; c <= xSpan + 1e-9 && stations.length < 256; c += stationInterval) {
    stations.push(c);
  }
  // Minor grid: 5 divisions per major.
  const minorInterval = stationInterval / 5;
  const minorTicks: number[] = [];
  for (let c = 0; c <= xSpan + 1e-9 && minorTicks.length < 1280; c += minorInterval) {
    minorTicks.push(c);
  }

  // Visible (VEX-scaled) elevation band — the labels must report the band
  // actually drawn, not the data extremes, or the numbers wouldn't match the
  // line. v0.4.0.
  const visTop = midY + 0.5 * ySpan;
  const visBot = midY - 0.5 * ySpan;
  // Nice-number elevation ticks within the visible band (survey convention),
  // replacing the old ragged min/max-only pair. visualization-expert: a
  // readable axis is rounded, not raw.
  const yTicks = niceElevationTicks(visBot, visTop, 4);
  const elevDecimals = (() => {
    if (yTicks.length >= 2) {
      const st = Math.abs(yTicks[1] - yTicks[0]);
      if (st >= 1) return 0;
      if (st >= 0.1) return 1;
      return 2;
    }
    return 1;
  })();

  // Imperial tick decimals (B9): rounding to whole feet collapsed adjacent
  // labels on sub-metre relief (a 0.2 m step is 0.66 ft — every tick read
  // the same number). Derive the decimal count from the tick STEP in feet,
  // same rule the metric branch applies to metres.
  const elevDecimalsFt = (() => {
    if (yTicks.length >= 2) {
      const stepFt = Math.abs(yTicks[1] - yTicks[0]) * ftPerM;
      if (stepFt >= 1) return 0;
      if (stepFt >= 0.1) return 1;
      return 2;
    }
    return 1;
  })();
  // Named for its job, not its shape: this is the CHART TICK label, which
  // picks its decimals from the axis step. It is deliberately not the shared
  // `formatElevation` — a name it once shadowed by coincidence.
  const elevTickLabel = (m: number): string => {
    if (system === 'imperial') return `${(m * ftPerM).toFixed(elevDecimalsFt)} ${ftLabel}`;
    return system === 'unverified' ? m.toFixed(elevDecimals) : `${m.toFixed(elevDecimals)} m`;
  };

  // viewBox → box-fraction helpers (preserveAspectRatio="none" stretches the
  // viewBox to fill the box, so a viewBox fraction equals a box fraction —
  // which lets the HTML label overlay sit exactly on the SVG geometry without
  // sharing the SVG's text distortion).
  const xPct = (c: number): number => ((plotLeft + (c / xSpan) * plotW) / W) * 100;
  const yPct = (v: number): number =>
    ((plotTop + plotH * 0.5 - ((v - midY) / ySpan) * plotH) / H) * 100;

  // ── SVG layer: grid + ticks + path only (no text — text lives in the
  //    non-distorting HTML overlay below). z-order: minor → major → y-grid →
  //    frame rules → station caps → profile path.
  const minorGridParts = minorTicks
    .map((c) => {
      const x = plotLeft + (c / xSpan) * plotW;
      return `<line x1="${x.toFixed(2)}" y1="${plotTop}" x2="${x.toFixed(2)}" y2="${plotBottom}" stroke="currentColor" stroke-opacity="0.04" stroke-width="0.5" vector-effect="non-scaling-stroke"/>`;
    })
    .join('');
  const majorGridParts = stations
    .map((c) => {
      const x = plotLeft + (c / xSpan) * plotW;
      return `<line x1="${x.toFixed(2)}" y1="${plotTop}" x2="${x.toFixed(2)}" y2="${plotBottom}" stroke="currentColor" stroke-opacity="0.10" stroke-width="0.5" vector-effect="non-scaling-stroke"/>`;
    })
    .join('');
  // Horizontal gridlines at the nice elevation ticks.
  const yGridParts = yTicks
    .map((v) => {
      const y = plotTop + plotH * 0.5 - ((v - midY) / ySpan) * plotH;
      return `<line x1="${plotLeft}" y1="${y.toFixed(2)}" x2="${plotRight}" y2="${y.toFixed(2)}" stroke="currentColor" stroke-opacity="0.07" stroke-width="0.5" vector-effect="non-scaling-stroke"/>`;
    })
    .join('');
  const yAxisRules =
    `<line x1="${plotLeft}" y1="${plotTop}" x2="${plotRight}" y2="${plotTop}" stroke="currentColor" stroke-opacity="0.10" stroke-width="0.5" vector-effect="non-scaling-stroke"/>` +
    `<line x1="${plotLeft}" y1="${plotBottom}" x2="${plotRight}" y2="${plotBottom}" stroke="currentColor" stroke-opacity="0.18" stroke-width="0.5" vector-effect="non-scaling-stroke"/>`;
  const stationCaps = stations
    .map((c) => {
      const x = plotLeft + (c / xSpan) * plotW;
      return `<line x1="${x.toFixed(2)}" y1="${plotBottom - 2}" x2="${x.toFixed(2)}" y2="${plotBottom + 1}" stroke="currentColor" stroke-opacity="0.4" stroke-width="0.7" vector-effect="non-scaling-stroke"/>`;
    })
    .join('');
  const pathParts = paths
    .map(
      (d) =>
        `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.75" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
    .join('');

  // Clip the curve to the plot box (B3). At >1× vertical stretch the mapped
  // Y runs outside the visible band by construction; without a clip-path the
  // curve silently overdrew the axis labels and chart frame, which made the
  // stretch look like a rendering bug rather than a deliberate crop. The id
  // is per-chart (module counter) — multiple profile rows share one DOM and
  // SVG clip-path ids are document-global.
  const clipId = `olv-mp-clip-${chartClipSeq++}`;
  const clipDef =
    `<defs><clipPath id="${clipId}">` +
    `<rect x="${plotLeft}" y="${plotTop}" width="${plotW}" height="${plotH}"/>` +
    `</clipPath></defs>`;

  // Station hover coupling (optional): one transparent hit-zone per visible
  // station tick, tiled to the midpoints of its neighbours so every x in the
  // plot maps to exactly one tick. Each zone's `data-si` is the SCENE dot
  // nearest that tick's chainage, so hovering the chart brightens the matching
  // 3D marker. Zones stop at `plotBottom`, clear of the X labels and the native
  // resize grip below. Rendered last so they sit above the grid/path for
  // pointer-events; visually invisible (transparent fill).
  let hitParts = '';
  if (coupling && coupling.stationChainages.length > 0 && stations.length > 0) {
    const tickX = stations.map((c) => plotLeft + (c / xSpan) * plotW);
    hitParts = stations
      .map((c, i) => {
        const cx = tickX[i];
        const left = i === 0 ? plotLeft : (tickX[i - 1] + cx) / 2;
        const right = i === stations.length - 1 ? plotRight : (cx + tickX[i + 1]) / 2;
        const si = nearestStationIndex(coupling.stationChainages, c);
        return `<rect class="olv-mp-chart-hit" data-si="${si}" x="${left.toFixed(2)}" y="${plotTop}" width="${Math.max(0, right - left).toFixed(2)}" height="${plotH}" fill="transparent" pointer-events="all"/>`;
      })
      .join('');
  }

  const svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    ${clipDef}${minorGridParts}${majorGridParts}${yGridParts}${yAxisRules}${stationCaps}<g clip-path="url(#${clipId})">${pathParts}</g>${hitParts}
  </svg>`;

  // ── HTML overlay: every numeral, in the brand mono with tabular figures,
  //    positioned by box-fraction so it never inherits the SVG's horizontal
  //    stretch. Decorative (aria-hidden) — the collapsible station TABLE the
  //    panel renders beneath the summary (v0.4.5, B5) is the screen-reader
  //    source of truth for exact station/elevation values.
  const MAX_X_LABELS = 6;
  const lastIdx = stations.length - 1;
  const labelStride = Math.max(1, Math.ceil(stations.length / MAX_X_LABELS));
  // X labels sit just below the plot floor; expressed as a box-fraction so the
  // gap tracks the axis at any chart height.
  const xLabelTop = (((plotBottom + 6) / H) * 100).toFixed(2);
  // Stride first as a density cap, then fit, because the two answer different
  // questions: the stride is how many labels an axis should carry, and the fit
  // is which of those the axis has room for.
  //
  // The candidates are resolved to box-fraction positions once; the fit
  // DECISION is left to `profileXLabelSpansHtml`, which is called twice. The
  // first call fits against `MIN_CHART_PX`: this markup is built before the
  // overlay is in a document, so the chart's real width cannot be read here,
  // and the two errors are not symmetric — believing the chart WIDER than it is
  // keeps a pair that then overprints, while believing it narrower only costs a
  // tick mark the station table underneath still carries. After mount the
  // observer below re-fits against the chart's actual width, so a wide chart
  // recovers the labels the floor dropped. `axisLabelWidth` errs wide for the
  // same never-overprint reason.
  const xCandidates: ProfileXLabelCandidate[] = stations
    .map((c, i) => ({ c, i }))
    .filter(({ i }) => i === lastIdx || i % labelStride === 0)
    .map(({ c, i }) => ({
      pct: xPct(c),
      text: formatChainage(c),
      // The end labels are pulled inside the plot so neither overhangs it.
      anchor: i === 0 ? '0' : i === lastIdx ? '-100%' : '-50%',
    }));
  const xLabelHtml = profileXLabelSpansHtml(xCandidates, MIN_CHART_PX, xLabelTop, AXIS_FONT_PX);
  const yLabelHtml = yTicks
    .map(
      (v) =>
        `<span class="olv-mp-axis olv-mp-axis-y" data-pos="top:${yPct(v).toFixed(2)}%">${elevTickLabel(v)}</span>`,
    )
    .join('');
  // The badge states the stretch drawn: a ratio at a stated stretch, and at
  // Fit the exaggeration the relief took to fill the height.
  const stretch = `≈${effectiveVex >= 10 ? Math.round(effectiveVex) : Number(effectiveVex.toFixed(2))}× vertical`;
  // A line with no relief to speak of has no stretch to state.
  const flat = yMax - yMin < 1e-3;
  // Until the real box is measured the ratio is drawn for the assumed one, and the badge says so.
  const ratio = vex === 1 ? (ySpan > statedSpan ? stretch : '1:1') : `${vex}× vertical`;
  const vexLabel = vex === 0 ? (scaleKnown && !flat ? `Fit · ${stretch}` : 'Fit') : measured ? ratio : `≈${ratio.replace(/^≈/, '')}`;
  const vexBadge = `<span class="olv-mp-axis olv-mp-vex-badge">${vexLabel}</span>`;
  const overlay = `<div class="olv-mp-chart-labels" aria-hidden="true">${yLabelHtml}${xLabelHtml}${vexBadge}</div>`;
  return { svg, overlay, xCandidates, xLabelTop, hasHits: hitParts !== '', stationInterval, vexLabel };
  };

  let drawn = layout(PROFILE_CHART_ASSUMED_BOX, false);
  const trueSpan = yMax - yMin;
  // Δh through the shared formatter so it carries its unit in both unit
  // systems (B9 — this tooltip used to hardcode "m" in imperial mode).
  const titleOf = (d: typeof drawn): string =>
    `${samples.length} samples · Δh ${formatLength(trueSpan, system, foot)} · ` +
    `station interval ${formatChainage(d.stationInterval)} · vertical ${d.vexLabel} · ` +
    `drag bottom-right to resize`;
  const chartEl = el('div', { className: 'olv-mp-chart', unsafeHtml: drawn.svg + drawn.overlay, title: titleOf(drawn) });
  const bindHits = (): void => {
    if (!drawn.hasHits) return;
    // The zones live in the just-assigned markup; bind each to its `data-si`.
    for (const hit of Array.from(chartEl.querySelectorAll('.olv-mp-chart-hit'))) {
      const si = Number(hit.getAttribute('data-si'));
      if (Number.isInteger(si) && si >= 0) bindStationHover(hit, si, coupling!);
    }
  };
  applyAxisPositions(chartEl);
  bindHits();
  // The first render assumed a box. Once the chart has a real one, and on
  // every resize, the band is drawn again so the stated stretch holds.
  let drawnBox: { width: number; height: number } | null = null;
  let queued = false;
  const redraw = (): void => {
    queued = false;
    // The svg's own box, not the chart's: the chart carries padding the plot does not fill.
    const rect = chartEl.querySelector('svg')?.getBoundingClientRect?.();
    const width = rect?.width ?? 0;
    const height = rect?.height ?? 0;
    if (!(width > 0 && height > 0) || (drawnBox && drawnBox.width === width && drawnBox.height === height)) return;
    drawnBox = { width, height };
    const redrawn = layout({ width, height }, true);
    drawn = redrawn;
    const fresh = el('div', { unsafeHtml: redrawn.svg + redrawn.overlay });
    chartEl.replaceChildren(...Array.from(fresh.childNodes));
    chartEl.title = titleOf(drawn);
    applyAxisPositions(chartEl);
    bindHits();
    // The fresh overlay's x labels are fitted to the floor width; fit them to this box.
    (chartEl as ProfileChartEl)._olvRefitXLabels?.();
  };
  // A click on the drawing is lost when the drawing is replaced before the
  // release. The resize grip belongs to the chart box, so its drag redraws live.
  const press = createPressGuard(chartEl, (e) => e.target !== chartEl);
  // One redraw per frame while the grip is dragged.
  (chartEl as ProfileChartEl)._olvRelayout = (): void => {
    if (queued) return;
    if (typeof requestAnimationFrame !== 'function') { press.run(redraw); return; }
    queued = true;
    requestAnimationFrame(() => press.run(redraw));
  };
  // Re-fit the x labels once the chart has a real width, and again on every
  // resize. The overlay `.olv-mp-chart-labels` is the label coordinate box, so
  // its `clientWidth` is the width the box-fraction positions map onto. Floor
  // at MIN_CHART_PX so the fit never reasons against LESS than the position
  // math already assumed. Only the `.olv-mp-axis-x` spans are swapped; the y
  // labels and the vex badge in the same overlay are left untouched. The
  // caller's ResizeObserver drives this (see `_chartObservers`); with no
  // observer the build-time overlay stands as the fallback.
  (chartEl as ProfileChartEl)._olvRefitXLabels = (): void => {
    const overlayEl = chartEl.querySelector('.olv-mp-chart-labels');
    if (!(overlayEl instanceof HTMLElement)) return;
    const containerPx = profileXLabelFitWidth(overlayEl.clientWidth);
    const html = profileXLabelSpansHtml(drawn.xCandidates, containerPx, drawn.xLabelTop, AXIS_FONT_PX);
    for (const old of Array.from(overlayEl.querySelectorAll('.olv-mp-axis-x'))) old.remove();
    overlayEl.insertAdjacentHTML('beforeend', html);
    applyAxisPositions(overlayEl);
  };
  return chartEl;
}
