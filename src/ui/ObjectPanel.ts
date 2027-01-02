/**
 * ObjectPanel.ts
 *
 * The unified non-terrain panel, shown instead of the terrain Analyse panel
 * when a scan reads as a compact 3-D OBJECT or an INTERIOR space (a phone /
 * 360 / phone-LiDAR room) rather than a ground height field.
 *
 *   - interior → a room report: dimensions, floor area, ceiling height,
 *     enclosed volume, floor/wall/ceiling planes, storeys, capture quality;
 *   - object   → the object measurements (oriented box, envelope volume, scan
 *     resolution, angular coverage) plus capture quality.
 *
 * Both surface honest caveats and an escape hatch to run the terrain pipeline
 * anyway if the auto-detector got it wrong.
 */

import type { LevelChoice } from '../app/levelClip';
import {
  type ObjectMetrics,
  ANGULAR_COVERAGE_LABEL,
  ANGULAR_COVERAGE_HINT,
  OBJECT_ENVELOPE_VOLUME_HINT,
  OBJECT_SURFACE_AREA_HINT,
  OBJECT_ORIENTED_UNVALIDATED_HINT,
} from '../terrain/objectMetrics';
import type { SpaceMetrics } from '../terrain/spaceMetrics';
import {
  type FootUnit,
  INTERNATIONAL_FOOT,
  footForScale,
  magnitudeFixed,
} from '../terrain/spaceMetrics';
import type { ScanShape, SpaceKind } from '../terrain/scanShape';
import type { ScanTypeOverride } from '../terrain/scanRoute';
import type { SnapMode } from '../terrain/space/floorplan/vectorize';
// Type-only — the runtime helper (and the heavy extractor it reads) stay in the
// lazy floor-plan chunk; the panel only renders a struct the host computes there.
import type { FloorPlanConfidence } from '../terrain/space/floorplan/floorPlanConfidence';
import {
  createScanTypeControl,
  type ScanTypeControl,
  type ScanTypeDisabledReasons,
} from './scanTypeControl';
import { el } from './dom';
import { sheetStyleControl } from './sheetStyleControl';
import { exportLanguageControl } from './exportLanguageControl';

/**
 * The note under a space or object report. The classifier's reason is given
 * only when its verdict is the kind the report is shown as. A clip re-measure
 * or a "Treat scan as" pick can show a report whose current sample reads as
 * another kind, and that sample's reason would then contradict the title.
 */
export function reportKindCaption(kind: 'interior' | 'object', shape: ScanShape | null): string {
  const reason = shape?.nonTerrain && shape.spaceKind === kind && shape.reasons.length
    ? shape.reasons[0].replace(/\.$/, '')
    : null;
  if (reason == null) {
    return `This scan is measured as ${kind === 'interior' ? 'an interior space' : 'an object'}. Terrain analysis (contours, slope, DTM) is for ground scans.`;
  }
  const looks = kind === 'interior' ? `This looks like a ${reason}.` : `This looks like an object (${reason}).`;
  return `${looks} Terrain analysis (contours, slope, DTM) is for ground scans and would be misleading here.`;
}

/**
 * The user-tunable subset of the floor-plan extraction settings, surfaced as a
 * compact control under the "Floor plan preview" button. The host reads this
 * back via {@link ObjectPanel.floorPlanOptions} and spreads it into BOTH the
 * standalone-SVG and embedded-PDF extract calls, so the two artifacts can never
 * disagree on the policy the user chose.
 *
 *   - `snapMode` — wall axis-snapping: 'auto' (snap only when the scan is
 *     genuinely rectilinear), 'strong' ("Square" — force the dominant axis
 *     pair), 'off' ("As-is" — leave directions exactly as traced);
 *   - `adaptiveBand` — let the wall-slice band widen/retry when the fixed band
 *     is too sparse, vs. pinning the fixed band.
 *
 * The defaults mirror main.ts FLOORPLAN_OPTIONS (the headless defaults this
 * control was plumbed against): snap 'auto', adaptive band on.
 */
export interface FloorPlanExportOptions {
  readonly snapMode: SnapMode;
  readonly adaptiveBand: boolean;
}

/** The control's default selections — must mirror main.ts FLOORPLAN_OPTIONS. */
export const FLOOR_PLAN_EXPORT_DEFAULTS: FloorPlanExportOptions = {
  snapMode: 'auto',
  adaptiveBand: true,
};

/** The three "Walls" segments, in display order, mapped to their snap modes. */
const WALL_SEGMENTS: ReadonlyArray<{
  readonly mode: SnapMode;
  readonly label: string;
  readonly title: string;
}> = [
  { mode: 'auto', label: 'Auto', title: 'Snap walls to right angles only when the scan is rectilinear (recommended).' },
  { mode: 'strong', label: 'Square', title: 'Force walls onto the dominant perpendicular axis pair: right angles may be assumed where the scan shows none.' },
  { mode: 'off', label: 'As-is', title: 'Leave wall directions exactly as traced: no axis snapping.' },
];

/** The panel's two downloads: the report PDF and the interior floor-plan preview. */
type ExportAction = 'report' | 'plan';

export interface ObjectPanelCallbacks {
  /** Reveal + run the terrain pipeline despite the non-terrain verdict. */
  onRunTerrainAnyway?: () => void;
  /** The user forced a scan type via the "Treat as" override. */
  onScanTypeChange?: (override: ScanTypeOverride) => void;
  /**
   * Build + download the Space / Object Report PDF for the current scan. Awaited
   * so the button can show a busy state; rejects/throws are surfaced as the
   * button's error state. Present for both interior and object scans.
   */
  onExportReport?: () => Promise<void>;
  /**
   * Build + download the interior FLOOR-PLAN sketch (SVG). Wired only for
   * interior scans (the button is rendered interior-only).
   */
  onExportFloorPlan?: () => Promise<void>;
  /** The levels to offer beside a space report, and the one on screen. */
  levels?: (space: SpaceMetrics) => LevelChoice | null;
  /** The user picked a level, or the whole interior with null. */
  onPickLevel?: (index: number | null) => void;
}

const m1 = (v: number): string => (Number.isFinite(v) ? v.toFixed(2) : '—');
const i0 = (v: number): string => (Number.isFinite(v) ? Math.round(v).toLocaleString('en-US') : '—');
const cm = (v: number): string => (Number.isFinite(v) ? `${(v * 100).toFixed(1)} cm` : '—');
/**
 * The unit-dependent value formatters for the OBJECT report, chosen once from
 * the scale the metrics were computed under.
 *
 * The panel used to stamp " m", " ft" and " cm" on every figure regardless of
 * the source frame. Two defects rode on that: a foot CRS was measured in feet
 * and labelled metres, and a scan whose linear unit never resolved was labelled
 * metres on nothing at all. The host now normalises KNOWN units to metres
 * before measuring; an UNKNOWN unit stays in the file's own units, and this
 * record drops the metric suffixes and the foot conversion for it. Same
 * approach as the report layout's UnitFormat (spaceReportLayout.ts).
 */
interface ObjectUnitFormat {
  /** L x W x H, the row value. */
  readonly triple: (l: number, w: number, h: number) => string;
  /** The row hint's leading conversion, empty when there is none. */
  readonly tripleHint: (l: number, w: number, h: number) => string;
  /** A single length. */
  readonly len: (v: number) => string;
  /** A fine area. */
  readonly areaFine: (v: number) => string;
  /** A fine volume. */
  readonly volFine: (v: number) => string;
  /** A coarse (interior-scale) area — rooms are whole square units. */
  readonly area: (v: number) => string;
  /** A coarse (interior-scale) volume. */
  readonly vol: (v: number) => string;
  /** Mean / median point spacing. */
  readonly spacing: (v: number) => string;
  /** Areal point density. */
  readonly density: (v: number) => string;
}

/** Source-unit qualifiers: dimensionality without a metre claim. */
const SU = '(source units)';
const SU_SQ = '(square source units)';
const SU_CU = '(cubic source units)';

/**
 * Metres with feet in parentheses, "12.3 m (40.4 ft)". Coarse areas and volumes
 * are whole units; fine ones follow the magnitude (magnitudeFixed), so a
 * sub-cubic-metre object stays readable and a very large envelope does not
 * claim centimetre resolution. The foot is the US survey foot on a scan in US
 * survey feet.
 */
function metricFormat(ft: FootUnit): ObjectUnitFormat {
  const k = ft.perMetre, u = ft.label;
  const whole = (v: number): string => Math.round(v).toLocaleString('en-US');
  return {
    triple: (l, w, h) => `${m1(l)} × ${m1(w)} × ${m1(h)} m`,
    tripleHint: (l, w, h) => `${(l * k).toFixed(1)} × ${(w * k).toFixed(1)} × ${(h * k).toFixed(1)} ${u}: `,
    len: (v) => (Number.isFinite(v) ? `${v.toFixed(1)} m (${(v * k).toFixed(1)} ${u})` : '—'),
    areaFine: (v) => (Number.isFinite(v) ? `${magnitudeFixed(v, 2)} m² (${magnitudeFixed(v * k * k, 1)} ${u}²)` : '—'),
    volFine: (v) => (Number.isFinite(v) ? `${magnitudeFixed(v, 2)} m³ (${magnitudeFixed(v * k * k * k, 1)} ${u}³)` : '—'),
    area: (v) => (Number.isFinite(v) ? `${whole(v)} m² (${whole(v * k * k)} ${u}²)` : '—'),
    vol: (v) => (Number.isFinite(v) ? `${whole(v)} m³ (${whole(v * k * k * k)} ${u}³)` : '—'),
    spacing: cm,
    density: (v) => (Number.isFinite(v) ? `${v.toFixed(1)} pts/m²` : '—'),
  };
}
const METRIC_FORMAT = metricFormat(INTERNATIONAL_FOOT);

const SOURCE_FORMAT: ObjectUnitFormat = {
  triple: (l, w, h) => `${m1(l)} × ${m1(w)} × ${m1(h)}  ${SU}`,
  tripleHint: () => '',
  len: (v) => (Number.isFinite(v) ? `${v.toFixed(1)} ${SU}` : '—'),
  areaFine: (v) => (Number.isFinite(v) ? `${magnitudeFixed(v, 2)} ${SU_SQ}` : '—'),
  volFine: (v) => (Number.isFinite(v) ? `${magnitudeFixed(v, 2)} ${SU_CU}` : '—'),
  area: (v) => (Number.isFinite(v) ? `${Math.round(v).toLocaleString('en-US')} ${SU_SQ}` : '—'),
  vol: (v) => (Number.isFinite(v) ? `${Math.round(v).toLocaleString('en-US')} ${SU_CU}` : '—'),
  spacing: (v) => (Number.isFinite(v) ? `${v.toFixed(3)} ${SU}` : '—'),
  density: (v) => (Number.isFinite(v) ? `${v.toFixed(1)} pts per square source unit` : '—'),
};

export class ObjectPanel {
  readonly element: HTMLElement;
  private readonly _cb: ObjectPanelCallbacks;
  private readonly _title: HTMLElement;
  private readonly _body: HTMLElement;
  private readonly _scanTypeControl: ScanTypeControl;
  private readonly _runAnyway: HTMLButtonElement;
  // Current override + effective route + disabled-with-reason map, re-applied
  // on every render (the body is rebuilt each showSpace/showObject) so the
  // control never loses its state.
  private _scanTypeOverride: ScanTypeOverride = 'auto';
  private _scanTypeEffective: SpaceKind | null = null;
  private _scanTypeDisabled: ScanTypeDisabledReasons | undefined;
  private _scanTypeCommitted = false;
  // The floor-plan export options the user picked, held across body rebuilds
  // (showSpace re-renders the body each call). Seeded with the headless
  // defaults so an export before any interaction matches FLOORPLAN_OPTIONS.
  private _floorPlan: FloorPlanExportOptions = { ...FLOOR_PLAN_EXPORT_DEFAULTS };
  /**
   * The floor-plan confidence summary slot — empty until the host runs a
   * "Floor plan preview" export and feeds back the computed figures. Recreated
   * on each body rebuild, so a re-render clears a stale summary.
   */
  private _floorPlanSummaryEl: HTMLElement | null = null;
  /** A plan is cut at one height, so a scan of several levels needs one chosen first. */
  private _planHint: string | null = null;

  floorPlanNeedsLevel(): boolean {
    return this._planHint !== null;
  }

  private _clearPlanConfidence(): void {
    this._floorPlanSummaryEl?.replaceChildren();
    this._floorPlanSummaryEl?.classList.toggle('olv-hidden', true);
  }
  /** Exports still running, and the export buttons the body shows now. */
  private readonly _exportBusy = new Set<ExportAction>();
  private _exportBtns: Partial<Record<ExportAction, HTMLButtonElement>> = {};

  constructor(cb: ObjectPanelCallbacks = {}) {
    this._cb = cb;
    this._title = el('div', { className: 'olv-mp-title', text: 'Object scan' });
    const head = el('div', { className: 'olv-panel-head' }, [this._title]);
    this._body = el('div', { className: 'olv-object-body' });
    this._scanTypeControl = createScanTypeControl({
      onChange: (o) => this._cb.onScanTypeChange?.(o),
    });
    // Built here because it is drawn first: the escape hatch leads the panel,
    // above the scan title, between it and the Analyse panel's Terrain
    // Products, so a misrouted ground scan is one visible click from the
    // terrain pipeline. Built once; the body below is rebuilt on every render
    // and never touches it.
    this._runAnyway = el('button', {
      className: 'olv-object-run-anyway',
      text: 'Run terrain contours anyway',
      title: 'Treat this as a ground scan and run the DTM / contour pipeline.',
    }) as HTMLButtonElement;
    this._runAnyway.type = 'button';
    this._runAnyway.addEventListener('click', () => this._cb.onRunTerrainAnyway?.());
    this.element = el('aside', { className: 'olv-object-panel olv-hidden' }, [this._runAnyway, head, this._body]);
  }

  /**
   * Reflect the host's override + the effective route in the "Treat as"
   * control. `disabled` greys out segments the detection has ruled out (e.g.
   * Terrain on an interior/object scan) with their visible reasons — the
   * "Run terrain contours anyway" button at the top of the panel stays
   * functional.
   */
  setScanType(
    override: ScanTypeOverride,
    effective: SpaceKind | null,
    disabled?: ScanTypeDisabledReasons,
    detectionCommitted?: boolean,
  ): void {
    this._scanTypeOverride = override;
    this._scanTypeEffective = effective;
    this._scanTypeDisabled = disabled;
    this._scanTypeCommitted = detectionCommitted === true;
    this._scanTypeControl.set(override, effective, disabled, detectionCommitted);
  }

  setVisible(visible: boolean): void {
    this.element.classList.toggle('olv-hidden', !visible);
  }

  /**
   * The floor-plan export options the user currently has selected. The host
   * spreads this into the extractFloorPlan() call for BOTH the standalone SVG
   * and the report-embedded plan, so a single source of truth drives both
   * artifacts. Returns a copy so callers can't mutate internal state.
   */
  floorPlanOptions(): FloorPlanExportOptions {
    return { ...this._floorPlan };
  }

  /** Says the figures combine several shown scans, when they do. */
  private _combinedNote(combinedScans?: number): void {
    if (combinedScans && combinedScans > 1) {
      this._body.append(el('div', { className: 'olv-object-note', text: `These figures combine ${combinedScans} shown scans.` }));
    }
  }

  private _row(label: string, value: string, hint?: string): HTMLElement {
    return el('div', { className: 'olv-object-row' }, [
      el('span', { className: 'olv-object-label', text: label }),
      el('span', { className: 'olv-object-value', text: value, title: hint }),
    ]);
  }

  private _quality(q: SpaceMetrics['quality'], f: ObjectUnitFormat = METRIC_FORMAT, notes?: SpaceMetrics['notes']): void {
    this._body.append(
      el('div', { className: 'olv-object-subhead', text: 'Capture quality' }),
      // Named exactly as the report names them (spaceReportLayout
      // captureSection). The second number is the LOADED / resident population,
      // not the file's declared total, so neither surface calls it "source".
      this._row('Points (measured / loaded)', `${i0(q.sampledPointCount)} · ${i0(q.sourcePointCount)}`,
        measuredPointsHint(q, notes)),
      // The spacing is sqrt(1 / density), not a nearest-neighbour distance;
      // the value says so, so it is not read against the Quality checks'
      // sampled nearest-neighbour estimate, which is shorter on the same scan.
      this._row('Density · spacing', `${f.density(q.densityPerM2)} · ~${f.spacing(q.meanSpacingM)} from density`,
        'Areal density, and the spacing it implies: the square root of 1 / density. This is not the point spacing estimate in Quality checks.'),
      // HONESTY: coveragePct is occupied-cells / (cols*rows) over the scan's
      // axis-aligned BOUNDING-BOX grid (spaceMetrics.ts) — a fill ratio of the
      // extent, not of a traced footprint outline. Label + hint say exactly
      // that so the words match the computation (label==value).
      this._row('Bounding area filled', `${Math.round(q.coveragePct)}%`,
        'Share of the scan’s bounding-box footprint grid whose cells contain returns: a fill ratio of the extent, not of a measured room outline.'),
      this._row('Colour (RGB)', q.hasRgb ? 'Yes' : 'No'),
    );
  }

  /**
   * Render the honest caveats WITHOUT the orange wall-of-notes. WHY: every
   * `reasons` entry used to stack as its own `.olv-object-note`, so a normal
   * interior scan showed ~5 stacked notes ("Based on points currently
   * loaded…", "N stray returns excluded…", "Density scaled…", "Ceilings
   * sparsely captured…", "Wall and plane figures are pragmatic estimates…")
   * that ate the panel. The single most decision-critical line — the
   * "pragmatic estimates, not a certified survey" honesty statement — stays
   * visible; the remaining secondary caveats fold into ONE collapsed
   * <details> disclosure ("About these figures"). Nothing is removed: the
   * collapsed content is still in the DOM (selectors/e2e that assert a caveat
   * string is present keep passing), just tucked behind a real
   * <details>/<summary> (native a11y, keyboard, animates cleanly).
   */
  private _caveats(reasons: ReadonlyArray<string>): void {
    if (reasons.length === 0) return;
    // Pick the decision-critical headline. A genuine partial-stream "Preliminary
    // —" caveat wins outright (the figures are provisional on a partial load);
    // else the certified-survey honesty line (present for interiors); else the
    // first reason as a fallback.
    const partialIdx = reasons.findIndex((r) => r.startsWith('Preliminary:'));
    // An unverified-unit caveat is a whole-basis honesty flag (every metre figure
    // is an assumption), so it must be VISIBLE, not folded into the disclosure.
    // It outranks the standing "not a certified survey" line but yields to a
    // genuine partial-stream lead (provisional data trumps unit provenance).
    // So must the line that says a Mercator grid's figures are in source units.
    const unitIdx = reasons.findIndex((r) => r.startsWith('Coordinate units are unverified') || r.includes('grid units are not ground metres'));
    const certIdx = reasons.findIndex((r) => /not a certified survey/i.test(r));
    let leadIdx: number;
    if (partialIdx >= 0) {
      leadIdx = partialIdx;
    } else if (unitIdx >= 0) {
      leadIdx = unitIdx;
    } else if (certIdx >= 0) {
      leadIdx = certIdx;
    } else {
      leadIdx = 0;
    }
    const lead = reasons[leadIdx];
    // Where the lowest level starts changes how its figures read, so this line shows beside any lead.
    const closeIdx = reasons.findIndex((r) => r.startsWith('Another broad surface lies'));
    const rest = reasons.filter((_, i) => i !== leadIdx && i !== closeIdx);
    const isPreliminary = leadIdx === partialIdx && partialIdx >= 0;

    this._body.append(
      el('div', {
        className: `olv-object-note is-lead${isPreliminary ? ' is-preliminary' : ''}`,
        text: lead,
      }),
    );
    if (closeIdx >= 0 && closeIdx !== leadIdx) this._body.append(el('div', { className: 'olv-object-note is-lead', text: reasons[closeIdx] }));

    if (rest.length === 0) return;
    // ONE collapsed disclosure for the secondary caveats. Native
    // <details>/<summary> gives real keyboard + aria-expanded semantics for
    // free; the CSS animates the open/close. All `rest` strings live in the
    // DOM even while collapsed, so nothing is hidden from tests or AT users.
    const details = el('details', { className: 'olv-object-caveats' });
    details.append(
      el('summary', {
        className: 'olv-object-caveats-summary',
        text: `About these figures (${rest.length})`,
      }),
      ...rest.map((r) => el('div', { className: 'olv-object-note', text: r })),
    );
    this._body.append(details);
  }

  /**
   * The analysis-export row. A primary "Report PDF" button is ALWAYS offered;
   * "Floor plan preview" is offered ONLY for interior scans (`withFloorPlan`),
   * with the standing experimental note underneath. Mirrors
   * the AnalysePanel DEM/map buttons — the shared button styles, a lazy-loaded
   * builder behind a busy state, and a graceful error state on failure. The
   * point-cloud format converter is unaffected (it lives in the Export panel).
   */
  /** One button per level. Picking one clips to it, and the report is measured again. */
  private _levelRow(choice: LevelChoice, h: ObjectUnitFormat): void {
    const row = el('div', { className: 'olv-object-levels' });
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Level shown');
    const add = (label: string, index: number | null, title: string): void => {
      const on = choice.active === index;
      const btn = el('button', { className: `olv-object-dl${on ? ' is-primary' : ''}`, text: label, title }) as HTMLButtonElement;
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(on));
      btn.addEventListener('click', () => { if (!on) this._cb.onPickLevel?.(index); });
      row.append(btn);
    };
    add('All levels', null, 'Show and measure the whole interior.');
    const base = choice.levels[0]?.floorM ?? 0;
    choice.levels.forEach((level, i) => {
      add(`Level ${i + 1}`, i, i === 0
        ? 'Clip to this level and measure it on its own.'
        : `Clip to this level and measure it on its own. Its floor is about ${h.len(level.floorM - base)} above the lowest surface.`);
    });
    this._body.append(row);
  }

  private _exportRow(withFloorPlan: boolean): void {
    const row = el('div', { className: 'olv-object-export' });
    // Rebuilt with the body on every render; the busy state is the panel's, so
    // a button drawn while its export runs is drawn busy.
    this._exportBtns = {};
    const button = (key: ExportAction, label: string, className: string, title: string): HTMLButtonElement => {
      const busy = this._exportBusy.has(key);
      const btn = el('button', { className, text: busy ? '…' : label, title }) as HTMLButtonElement;
      btn.type = 'button';
      btn.disabled = busy || (key === 'plan' && this._planHint !== null);
      btn.addEventListener('click', () => this._runExport(key, label));
      this._exportBtns[key] = btn;
      return btn;
    };

    row.append(button('report', withFloorPlan ? 'Space report (PDF)' : 'Object report (PDF)', 'olv-object-dl is-primary',
      'Download this scan’s measurements as a one-page report (PDF).'));

    if (withFloorPlan) {
      row.append(button('plan', 'Floor plan preview', 'olv-object-dl',
        this._planHint ?? 'Download an approximate top-down wall-trace sketch (SVG): not a measured floor plan.'));
    }

    // The choices come before the buttons that use them. The report and the
    // floor plan follow this style; it is the same one the map sheet dialog
    // and the Export tab show.
    this._body.append(sheetStyleControl());
    // The report's language and number style, chosen apart from the app's.
    this._body.append(exportLanguageControl(
      withFloorPlan
        ? 'The report and the floor plan are written in this language.'
        : 'The report is written in this language.',
    ));
    this._body.append(row);
    if (withFloorPlan && this._planHint) {
      this._floorPlanSummaryEl = null;
      this._body.append(el('div', { className: 'olv-object-note', text: this._planHint }));
    } else if (withFloorPlan) {
      // The compact options control for the preview export — wall snapping +
      // adaptive band — sits directly under the button it tunes.
      this._body.append(this._floorPlanOptionsRow());
      // The standing experimental hint for the preview export, in the panel's
      // note style (same vocabulary as the sheet and report carry).
      this._body.append(el('div', {
        className: 'olv-object-note',
        text: 'Floor plan preview is experimental: requires visual validation.',
      }));
      // Empty confidence slot — filled by showFloorPlanSummary() after the host
      // builds the preview, so the user gets a one-glance trust read.
      this._floorPlanSummaryEl = el('div', { className: 'olv-floorplan-confidence olv-hidden' });
      this._body.append(this._floorPlanSummaryEl);
    } else {
      this._floorPlanSummaryEl = null;
    }
  }

  /**
   * Run one export with a busy state, and show its outcome on the button the
   * panel shows WHEN it settles. The body is rebuilt on every render (a CRS
   * change re-measures the report mid-export), so the button that was clicked
   * may be gone by then; a failure painted on it would never be seen. A second
   * press while the export runs starts nothing.
   */
  private _runExport(key: ExportAction, label: string): void {
    const action = key === 'report' ? this._cb.onExportReport : this._cb.onExportFloorPlan;
    if (!action || this._exportBusy.has(key) || (key === 'plan' && this._planHint !== null)) return;
    this._exportBusy.add(key);
    const busy = this._exportBtns[key];
    if (busy) {
      busy.disabled = true;
      busy.textContent = '…';
    }
    const settle = (failed: boolean): void => {
      this._exportBusy.delete(key);
      const btn = this._exportBtns[key];
      if (!btn) return;
      btn.disabled = key === 'plan' && this._planHint !== null;
      btn.textContent = failed ? 'Failed' : label;
      if (failed) setTimeout(() => { if (btn.textContent === 'Failed') btn.textContent = label; }, 2000);
    };
    // Started now, as before, but a throw before the action returns a promise
    // becomes a rejection, so the export always settles and the button is not
    // left busy.
    void new Promise<void>((resolve) => resolve(action())).then(
      () => settle(false),
      (err) => {
        // eslint-disable-next-line no-console
        console.error('OpenLiDARViewer: space/object export failed.', err);
        settle(true);
      },
    );
  }

  /**
   * Render the floor-plan confidence summary after a "Floor plan preview" run.
   * The host computes {@link FloorPlanConfidence} inside the lazy floor-plan
   * chunk (where the extractor already lives) and hands the plain struct here,
   * so the panel never pulls the heavy floor-plan code into its own bundle.
   * Claim-accurate: rooms only when segmented, openings are classified doorways,
   * "weak wall evidence" is a boundary-sample statistic — never survey-grade.
   */
  showFloorPlanSummary(c: FloorPlanConfidence): void {
    const slot = this._floorPlanSummaryEl;
    if (!slot) return;
    const head = el('div', { className: 'olv-floorplan-confidence-head' }, [
      el('span', { className: 'olv-floorplan-confidence-label', text: 'Floor plan confidence' }),
      el('span', {
        className: `olv-floorplan-confidence-band is-${c.band}`,
        text: c.bandLabel,
      }),
    ]);
    const stats = el('div', { className: 'olv-floorplan-confidence-stats' }, [
      el('span', { text: `Rooms: ${c.roomsLabel}` }),
      el('span', { text: `Walls: ${c.walls}` }),
      el('span', { text: `Openings: ${c.openings}` }),
    ]);
    const weak = el('div', {
      className: 'olv-floorplan-confidence-weak',
      text: c.weakWallPct === null
        ? 'The wall evidence of a plan drawn from fitted walls is not rated.'
        : `Weak wall evidence: ${c.weakWallPct}%`,
    });
    slot.replaceChildren(head, stats, weak);
    slot.classList.remove('olv-hidden');
  }

  /**
   * The compact floor-plan EXPORT OPTIONS control: a 3-segment "Walls" picker
   * (Auto / Square / As-is → snap auto / strong / off) and an "Adaptive height"
   * toggle. Selections write straight into `_floorPlan`, which the host reads
   * via {@link floorPlanOptions} at export time — so both the SVG and the
   * report-embedded plan honour the same choice.
   *
   * a11y: the segments are real <input type="radio"> in a named group inside a
   * <fieldset>/<legend>, so the group is announced and arrow-key navigable; the
   * toggle is a real labelled <input type="checkbox">. The visible chips are the
   * <label>s — clicking text or chip both flip the underlying control.
   */
  private _floorPlanOptionsRow(): HTMLElement {
    const fieldset = document.createElement('fieldset');
    fieldset.className = 'olv-fp-options';

    const legend = document.createElement('legend');
    legend.className = 'olv-fp-options-legend';
    legend.textContent = 'Floor plan options';
    fieldset.append(legend);

    // ── Walls segmented control (radio group) ──
    const wallsRow = el('div', { className: 'olv-fp-opt-row' });
    wallsRow.append(el('span', { className: 'olv-fp-opt-label', text: 'Walls' }));
    const seg = document.createElement('div');
    seg.className = 'olv-fp-seg';
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-label', 'Wall axis snapping');
    // Unique group name so multiple panel instances don't share radio state.
    const nonce = new Uint32Array(1);
    globalThis.crypto.getRandomValues(nonce);
    const groupName = `olv-fp-walls-${nonce[0].toString(36).padStart(7, '0')}`;
    for (const segDef of WALL_SEGMENTS) {
      const id = `${groupName}-${segDef.mode}`;
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = groupName;
      input.id = id;
      input.className = 'olv-fp-seg-input';
      input.value = segDef.mode;
      input.checked = this._floorPlan.snapMode === segDef.mode;
      input.addEventListener('change', () => {
        if (input.checked && this._floorPlan.snapMode !== segDef.mode) {
          this._floorPlan = { ...this._floorPlan, snapMode: segDef.mode };
          this._clearPlanConfidence();
        }
      });
      const label = document.createElement('label');
      label.className = 'olv-fp-seg-label';
      label.htmlFor = id;
      label.title = segDef.title;
      label.textContent = segDef.label;
      seg.append(input, label);
    }
    wallsRow.append(seg);
    fieldset.append(wallsRow);

    // ── Adaptive height toggle (checkbox) ──
    const toggle = document.createElement('label');
    toggle.className = 'olv-fp-toggle';
    toggle.title =
      'Let the wall-height slice widen and retry when the fixed band is too sparse, instead of pinning the fixed band.';
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'olv-fp-toggle-input';
    check.checked = this._floorPlan.adaptiveBand;
    check.addEventListener('change', () => {
      this._floorPlan = { ...this._floorPlan, adaptiveBand: check.checked };
      this._clearPlanConfidence();
    });
    const toggleText = document.createElement('span');
    toggleText.className = 'olv-fp-toggle-text';
    toggleText.textContent = 'Adaptive height';
    toggle.append(check, toggleText);
    fieldset.append(toggle);

    return fieldset;
  }

  /** The "Treat as" override row, the full four-way sibling of the run-anyway
   *  button at the top of the panel. Re-applies the current state because the
   *  body is rebuilt on every render. */
  private _scanTypeRow(): void {
    this._scanTypeControl.set(
      this._scanTypeOverride,
      this._scanTypeEffective,
      this._scanTypeDisabled,
      this._scanTypeCommitted,
    );
    this._body.append(this._scanTypeControl.element);
  }

  /**
   * Render the INTERIOR (room) report. With no figures, `unmeasured` is why
   * the points could not be measured (the gather declined their frame); without
   * one the points are still arriving.
   */
  showSpace(space: SpaceMetrics | null, shape: ScanShape | null, unmeasured?: string, combinedScans?: number): void {
    this._title.textContent = 'Space scan';
    this._planHint = null;
    this._floorPlanSummaryEl = null;
    this._body.replaceChildren();
    if (!space) {
      this._body.append(el('div', {
        className: 'olv-object-note',
        text: unmeasured
          ? `This space was not measured. ${unmeasured}`
          : 'No space measurements yet. They appear once the scan points are loaded.',
      }));
      this._scanTypeRow();
      return;
    }
    this._combinedNote(combinedScans);
    const d = space.dims;
    // The scale the figures were COMPUTED under — the same choice the object
    // path makes. An interior scan whose linear unit never resolved is measured
    // on the file's own coordinates, and this row used to print those numbers as
    // metres and convert them to feet, under a caveat that said the units were
    // unverified. The caveat and the figures contradicted each other; the
    // figures won, because a reader takes a number over a note.
    const f = space.linearUnit.known ? metricFormat(footForScale(space.linearUnit)) : SOURCE_FORMAT;
    // On a Mercator grid the plan is in source units and the heights are in metres.
    const onGrid = space.groundGrid !== undefined;
    const h = onGrid ? metricFormat(footForScale(space.heightUnit)) : f;
    const fit = space.indoorPlanePair;
    const choice = this._cb.levels?.(space);
    const several = choice?.active == null && (space.storyCount > 1 || (space.levels?.length ?? 0) > 1 || (choice?.levels.length ?? 0) > 1);
    this._planHint = several
      ? `A floor plan shows one level. ${choice ? 'Choose a level above, or clip' : 'Clip'} the scan to one storey. The report of all levels has no plan.`
      : null;
    const measured = (metres: number): string => {
      const ft = footForScale(space.heightUnit ?? space.linearUnit);
      return `${m1(metres)} m (${m1(metres * ft.perMetre)} ${ft.label})`;
    };
    const dimsHint = f.tripleHint(d.lengthM, d.widthM, d.heightM).replace(/:\s+$/, '');
    this._body.append(
      this._row('Dimensions (L×W×H)',
        onGrid ? `${m1(d.lengthM)} × ${m1(d.widthM)} ${SU} × ${m1(d.heightM)} m` : f.triple(d.lengthM, d.widthM, d.heightM),
        dimsHint === '' ? undefined : dimsHint),
      this._row('Footprint area', f.area(space.floorAreaM2),
        'Plan area the scanned points cover, walls and furniture included. The floor plane below is the floor alone.'),
      this._row('Ceiling height', fit ? measured(fit.upAxisHeightM) : space.ceilingHeightM != null ? h.len(space.ceilingHeightM) : '—',
        fit ? 'Along the scan up axis, between fitted floor and ceiling planes.' : 'Floor→ceiling gap from the height histogram peaks.'),
      this._row('Enclosed volume', space.enclosedVolumeM3 != null ? f.vol(space.enclosedVolumeM3) : '—',
        'Footprint area × ceiling height: an envelope, not a watertight solid volume.'),
      this._row('Storeys / levels', choice?.active != null ? `Level ${choice.active + 1} of ${choice.levels.length}`
        : space.surfaceAboveM !== undefined ? `Not determined: a second floor-like surface lies about ${h.len(space.surfaceAboveM)} above the lowest one` : i0(space.storyCount)),
    );
    if (choice) this._levelRow(choice, h);
    if (fit) this._body.append(
      this._row('Perpendicular spacing', measured(fit.separationM),
        'Shortest distance between the fitted floor and ceiling planes.'),
      this._row('Tilt from scan up', `${fit.tiltDeg.toFixed(1)}°`,
        'Angle between the fitted planes and the scan up axis. It can come from a sloping room or a tilted scan.'),
      this._row('Plane support', `${Math.round(fit.supportFraction * 100)}% · ${(fit.residualRmsM * 1000).toFixed(1)} mm RMS`,
        'Share of the plan with floor and ceiling returns on both planes, and the spread of those returns about them. This is not survey accuracy.'),
    );
    this._body.append(el('div', { className: 'olv-object-subhead', text: 'Planes' }));
    const p = space.planes;
    this._body.append(
      this._row('Floor', p.floorPresent ? `Yes · ${f.area(p.floorAreaM2 ?? Number.NaN)}` : 'Not detected'),
      this._row('Ceiling', p.ceilingPresent ? `Yes · ${f.area(p.ceilingAreaM2 ?? Number.NaN)}` : 'Not detected'),
      this._row('Walls', `${Math.round(p.wallCoveragePct)}% coverage · ~${p.dominantWallDirections} direction(s)`,
        'Share of perimeter spanning most of the height; approximate dominant-wall count.'),
    );
    this._quality(space.quality, f, space.notes);
    this._caveats(space.reasons);
    // Interior export row: Report PDF + the interior-only Floor plan preview.
    this._exportRow(true);
    this._body.append(el('div', { className: 'olv-object-note', text: reportKindCaption('interior', shape) }));
    this._scanTypeRow();
  }

  /** Render the OBJECT measurements (with optional capture quality). `unmeasured` as for {@link showSpace}. */
  showObject(metrics: ObjectMetrics | null, space: SpaceMetrics | null, shape: ScanShape | null, unmeasured?: string, combinedScans?: number): void {
    this._title.textContent = 'Object scan';
    this._planHint = null;
    this._floorPlanSummaryEl = null;
    this._body.replaceChildren();
    if (!metrics) {
      this._body.append(el('div', {
        className: 'olv-object-note',
        text: unmeasured
          ? `This object was not measured. ${unmeasured}`
          : 'No object measurements yet. They appear once the scan points are loaded.',
      }));
      this._scanTypeRow();
      return;
    }
    this._combinedNote(combinedScans);
    const o = metrics.obb;
    const a = metrics.aabb;
    // The scale the figures were COMPUTED under, straight off the metrics the
    // CRS authority produced. A known unit was normalised to metres before
    // measuring; an unknown one was left in source units and is labelled so.
    // No space metrics (the back-compat shim) keeps the legacy metric render.
    const f = !space ? METRIC_FORMAT : space.linearUnit.known ? metricFormat(footForScale(space.linearUnit)) : SOURCE_FORMAT;
    this._body.append(
      this._row('Dimensions (oriented)', f.triple(o.lengthM, o.widthM, o.heightM),
        `${f.tripleHint(o.lengthM, o.widthM, o.heightM)}tight box from the object’s own principal axes.`),
      this._row('Largest dimension (unvalidated)', f.len(metrics.longestDimensionM),
        OBJECT_ORIENTED_UNVALIDATED_HINT),
      this._row('Axis-aligned', f.triple(a.lengthM, a.widthM, a.heightM),
        `${f.tripleHint(a.lengthM, a.widthM, a.heightM)}box aligned to the scan axes.`),
      this._row('Envelope volume', f.volFine(metrics.envelopeVolumeM3),
        OBJECT_ENVELOPE_VOLUME_HINT),
      this._row('Bounding surface area', f.areaFine(metrics.surfaceAreaM2),
        OBJECT_SURFACE_AREA_HINT),
      // One spacing figure, the one the Object report PDF prints: the areal
      // spacing under Capture quality. The probe's nearest-neighbour estimate
      // read about 40 % below the cloud's median nearest-neighbour distance on
      // a layered airborne scan, so it is not shown. Without capture quality
      // the row gives the point count only.
      ...(space ? [] : [this._row('Points', metrics.pointCount.toLocaleString('en-US'))]),
      // Was "Scan completeness", which read as capture completeness. The ratio
      // bins directions about the centroid, so its ceiling is the shape of the
      // point set, not how much of the object was scanned.
      this._row(ANGULAR_COVERAGE_LABEL, `${Math.round(metrics.completenessPct)}% of directions`,
        ANGULAR_COVERAGE_HINT),
    );
    if (space) {
      this._quality(space.quality, f, space.notes);
      this._caveats(space.reasons);
    }
    // Object export row: Report PDF only (no floor plan for objects).
    this._exportRow(false);
    this._body.append(el('div', { className: 'olv-object-note', text: reportKindCaption('object', shape) }));
    this._scanTypeRow();
  }

  /** Back-compat shim — render object metrics only. */
  update(metrics: ObjectMetrics | null, shape: ScanShape | null): void {
    this.showObject(metrics, null, shape);
  }
}

/**
 * Hint for "Points (measured / loaded)". The measured points are drawn from
 * the loaded ones, or under a clip box from the ones it keeps, so the
 * subset is counted against that population.
 */
function measuredPointsHint(q: SpaceMetrics['quality'], notes?: SpaceMetrics['notes']): string {
  const base = 'Points measured for this analysis and the loaded population they were sampled from.';
  const scaled = notes?.find((n) => n.code === 'density-scaled');
  const from = scaled?.code === 'density-scaled' && scaled.scaled != null ? scaled.scaled : q.sourcePointCount;
  if (q.sampledPointCount >= from) return base;
  const pop = scaled?.code === 'density-scaled' && scaled.scaled != null
    ? (scaled.clipped ? `the ${i0(from)} loaded points inside the clip box` : `the ${i0(from)} loaded points not marked Withheld`)
    : `${i0(from)} loaded points`;
  const angular = notes?.some((n) => n.code === 'angular-subset')
    ? ' Angular coverage is counted on the same subset and can read much lower.' : '';
  return `${base} Dimensions, areas and volumes are measured on ${i0(q.sampledPointCount)} of ${pop}, so extents can read slightly short.${angular}`;
}
