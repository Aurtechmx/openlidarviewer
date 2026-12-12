/**
 * DatasetIntelligenceCard.ts
 *
 * Compact Inspector card that surfaces the Terrain Foundation's
 * summarised view of a loaded dataset:
 *
 *   - All-point density        (Sparse / Moderate / Dense / Very Dense)
 *   - Terrain complexity       (Low / Moderate / High / Very High)
 *   - Ground visibility        (Poor / Fair / Good / Excellent)
 *   - Coverage                 (Full dataset / Resident nodes / Sampled / Display sample)
 *   - Metric stability         (0–100 with green/yellow/red band)
 *
 * Plus an expandable Details panel for coverage mode, source point
 * count, analyzed point count, metric version, and engine status.
 *
 * The card NEVER claims to perform terrain classification. The brief
 * is explicit about this: ground extraction, DTM/DSM, contours, and
 * vegetation / building detection stay hidden until a future release.
 *
 * Pure presentation — every numeric decision lives in
 * `src/terrain/datasetIntelligence.ts`. The card just renders.
 */

import { el, formatCount } from './dom';
import {
  summariseDataset,
  signalTier,
  type DatasetIntelligence,
  type DatasetIntelligenceInput,
  type DensityBasis,
} from '../terrain/datasetIntelligence';

const EMPTY_TEXT = 'Terrain Intelligence unavailable for this dataset.';

/** Unique `aria-describedby` targets across every card instance on a page. */
let tooltipSeq = 0;

/**
 * Wire a term (`<dt>`) so its explanation is reachable by keyboard and by
 * screen reader, not only by mouse hover: the term becomes a Tab stop and
 * `aria-describedby` points at a real (visually hidden, but always in the
 * accessibility tree) element carrying the tooltip text, instead of the
 * `title`-only hover lookup this card used to rely on alone.
 *
 * Returns the description node — the caller mounts it as a sibling of `dt`.
 */
function attachTooltip(dt: HTMLElement, tooltip: string): HTMLElement {
  dt.title = tooltip;
  dt.style.cursor = 'help';
  dt.setAttribute('tabindex', '0');
  const desc = el('span', { className: 'olv-visually-hidden', text: tooltip });
  desc.id = `olv-di-desc-${++tooltipSeq}`;
  dt.setAttribute('aria-describedby', desc.id);
  return desc;
}

/**
 * The density row's term + tooltip, one per measure the tier can come from.
 *
 * A wide, thin airborne tile has most of its bounding box filled with empty
 * air, so its points-per-m³ reads far below what the scan actually delivers on
 * the ground; that reading is tiered on points per footprint m² instead. The
 * row is named after whichever measure was used, because a pts/m² number under
 * a "volumetric" heading states the wrong unit. `'none'` (no reading at all)
 * keeps the volumetric wording, matching the "—" the value shows.
 */
/** Why the density row has no reading. */
export const DENSITY_UNKNOWN_REASON =
  'Not computed: the extent has no known units, usually because the file records no ' +
  'coordinate system. With a CRS the row shows points per cubic metre.';

export const DENSITY_ROW = {
  volumetric: {
    label: 'All-point density (per m³)',
    tooltip:
      'Points per cubic metre (pts/m³), derived from the loader-declared point ' +
      'count and the bounding-box volume: not areal pts/m². Bucket label: ' +
      'sparse / moderate / dense / very dense.',
  },
  areal: {
    label: 'All-point density (per m²)',
    tooltip:
      'Points per square metre (pts/m²) of bounding-box footprint, derived from ' +
      'the loader-declared point count. Shown for a flat scan, where a ' +
      'per-volume figure would understate the density. Bands follow the USGS 3DEP density floors ' +
      '(QL2 2 pts/m², QL1 8 pts/m²); the bucket is a density word, not a ' +
      'quality level.',
  },
} as const;

/**
 * "Terrain Confidence" can be misread as
 * ground-classification accuracy by an analyst skimming the panel.
 * Renamed to "Metric Stability" so the row reads as what it actually
 * measures: how stable the underlying terrain signals are given the
 * coverage + sample-count budget. The tooltip below makes the
 * disclaimer explicit so a screen reader / hover lookup carries the
 * same disambiguation a label-only redesign would have lost.
 */
/** Hover on the 0 to 100 figure itself: what it scores. */
const METRIC_STABILITY_VALUE_TIP = 'Metric stability (0 to 100): how stable the terrain metrics are across the measured cells.';

const TOOLTIP_METRIC_STABILITY =
  'How stable the dataset-level terrain signals ' +
  'are given coverage and analysed point count. This is NOT ground-' +
  'classification accuracy. Shows "—" until a terrain run has produced ' +
  'its mean cell confidence.';

/**
 * Five-row card with a Details disclosure. Construct once at Inspector
 * build time; call `update(input)` whenever the orchestrator has new
 * data; call `clear()` to drop the dataset back to the empty state.
 */
export class DatasetIntelligenceCard {
  /** Root element — mount inside the Inspector. */
  readonly element: HTMLElement;

  private readonly _body: HTMLElement;
  private readonly _empty: HTMLElement;
  private readonly _rows: HTMLElement;
  private readonly _details: HTMLDetailsElement;
  private readonly _detailsBody: HTMLElement;
  private readonly _complexityRow: HTMLElement;
  private readonly _groundRow: HTMLElement;
  private readonly _stabilityRow: HTMLElement;
  private readonly _pending: HTMLElement;

  private readonly _densityValue: HTMLElement;
  private readonly _densityName: HTMLElement;
  /** Hidden description `aria-describedby` points at; kept updated alongside
   *  `_densityName.title` when the density basis flips volumetric/areal. */
  private readonly _densityDesc: HTMLElement;
  /**
   * The rows' hidden descriptions. A `<dl>` group may hold only `<dt>` and
   * `<dd>`, so they live after the list; `aria-describedby` finds them there.
   */
  private readonly _descs: HTMLElement[] = [];
  private readonly _complexityValue: HTMLElement;
  private readonly _groundValue: HTMLElement;
  private readonly _groundDetail: HTMLElement;
  private readonly _coverageValue: HTMLElement;
  private readonly _coverageWarning: HTMLElement;
  private readonly _confidenceValue: HTMLElement;
  private readonly _confidenceChip: HTMLElement;

  /** The summary currently on display — see the `current` getter. */
  private _current: DatasetIntelligence | null = null;

  constructor(onOpenStory?: () => void) {
    // v0.3.10 a11y patch #375 — the five card rows and the Details
    // disclosure are semantic term/definition pairs ("Volumetric point
    // density" → "Dense", "Terrain Complexity" → "Moderate", etc.). Marking
    // them up with `<dl>/<dt>/<dd>` lets screen readers announce them
    // as definition lists instead of unstructured spans of text.
    // The `<div class="olv-di-row">` wrapper between `<dl>` and the
    // `<dt>/<dd>` pair is explicitly allowed by HTML 5.2 for
    // grouping, and preserves the existing flex-row CSS layout.
    this._densityValue = el('dd', { className: 'olv-di-row-value' });
    // The density row's TERM is written by `_applyDensityBasis` on every
    // render, since the row is named after the measure behind the tier.
    this._densityName = el('dt', {
      className: 'olv-di-row-name',
      text: DENSITY_ROW.volumetric.label,
    });
    this._densityDesc = attachTooltip(this._densityName, DENSITY_ROW.volumetric.tooltip);
    this._complexityValue = el('dd', { className: 'olv-di-row-value' });
    this._groundValue = el('dd', { className: 'olv-di-row-value' });
    this._coverageValue = el('dd', { className: 'olv-di-row-value' });
    // The Terrain Confidence row wraps the chip + numeric value in a
    // single `<dd>`, so its value span is plain inline content rather
    // than its own `<dd>`. No className — the parent `<dd>` carries
    // `.olv-di-row-value` (color + font-weight + tabular-nums), and the
    // child `<span>` inherits all three. v0.3.10 phantom-class sweep
    // caught a stray `.olv-di-confidence-value` here that had no
    // matching CSS rule.
    // The figure's own hover says what the 0 to 100 scores.
    this._confidenceValue = el('span', { title: METRIC_STABILITY_VALUE_TIP });
    this._confidenceChip = el('span', {
      className: 'olv-di-confidence-chip',
      title: TOOLTIP_METRIC_STABILITY,
    });

    // Streaming coverage warning — initially hidden, populated by
    // `update()` when coverage is partial. v0.3.10 a11y #375: pulled
    // OUT of the `<dl>` (it isn't a dt/dd pair) and given
    // `role="note"` so screen readers announce it as a sidebar note
    // rather than reading it as a definition.
    this._coverageWarning = el('div', { className: 'olv-di-warning olv-hidden' });
    this._coverageWarning.setAttribute('role', 'note');

    // Every row gets a "what this means" tooltip
    // attached to the term (<dt>) so a hover lookup explains the
    // bucket vocabulary. The five rows describe technical signals
    // that are obvious to a survey/civil analyst but read as jargon
    // to a first-time user; the tooltips disambiguate without adding
    // visible clutter to the panel.
    this._complexityRow = this._row(
      'Terrain complexity',
      this._complexityValue,
      'How varied the underlying surface is. After a terrain run this is ' +
        'the vector ruggedness measure (VRM, slope-independent) banded ' +
        'over its median: hover the value for the numbers, window and ' +
        'units. Shows "—" until a measurement is available.',
    );
    this._groundRow = this._row(
      'Ground visibility',
      this._groundValue,
      'How much ground a terrain run measured: the lower of the class 2 ' +
        'share of all returns and the share of occupied grid cells that ' +
        'hold a ground return. Shows "—" until a run has measured it. ' +
        'This is NOT ground-classification accuracy.',
    );
    this._stabilityRow = this._row(
      'Metric stability',
      el('dd', { className: 'olv-di-row-value olv-di-confidence-cell' }, [
        this._confidenceChip,
        this._confidenceValue,
      ]),
      TOOLTIP_METRIC_STABILITY,
    );
    // Three rows with no reading before a terrain run are noise; one line
    // saying what produces them is the same information, said once.
    this._pending = el('div', {
      className: 'olv-di-pending olv-hidden',
      text: 'Terrain signals appear after a terrain analysis run.',
    });
    this._groundDetail = el('div', { className: 'olv-di-pending olv-hidden' });
    this._groundDetail.setAttribute('role', 'note');
    this._rows = el('dl', { className: 'olv-di-rows' }, [
      el('div', { className: 'olv-di-row' }, [this._densityName, this._densityValue]),
      this._complexityRow,
      this._groundRow,
      this._row(
        'Coverage',
        this._coverageValue,
        'Whether every source point is in memory (static load), a strided ' +
          'display sample of the file (large static loads), only the nodes ' +
          'resident in memory (streaming clouds mid-load), or a sampled ' +
          'subset.',
      ),
      this._stabilityRow,
    ]);

    this._detailsBody = el('dl', { className: 'olv-di-details-body' });
    this._details = el('details', { className: 'olv-di-details' }) as HTMLDetailsElement;
    this._details.append(
      el('summary', { className: 'olv-di-details-summary', text: 'Point counts and engine' }),
      this._detailsBody,
    );

    // Kept in the DOM tree for ARIA assistive callers but never
    // rendered as a visible block — the card collapses to zero
    // height when no terrain summary is available so it doesn't
    // displace controls below it in the Inspector.
    this._empty = el('div', { className: 'olv-di-empty olv-hidden', text: EMPTY_TEXT });

    // Body now holds three siblings: the dl of rows, the (initially
    // hidden) coverage warning, and the Details disclosure. The
    // warning sits between the rows and the Details so a screen
    // reader announces it inline with the rest of the card
    // summary, not buried in the disclosure.
    this._body = el('div', { className: 'olv-di-body' }, [
      this._rows,
      this._pending,
      this._groundDetail,
      this._densityDesc,
      ...this._descs,
      this._coverageWarning,
      this._details,
    ]);

    const title = el('div', { className: 'olv-panel-title olv-di-title', text: 'Dataset Intelligence' });
    // A visible route to the Dataset Story (otherwise only in the ⌘K palette /
    // shortcut sheet). Reuses the existing modal via the injected opener — no
    // second inference path. The visible text is the accessible name; the tip
    // describes where it goes.
    if (onOpenStory) {
      const storyBtn = el('button', {
        className: 'olv-di-story-link',
        text: 'Dataset overview',
        tip: 'Open the full Dataset Story report for this scan.',
      }) as HTMLButtonElement;
      storyBtn.type = 'button';
      storyBtn.addEventListener('click', () => onOpenStory());
      title.append(storyBtn);
    }
    this.element = el('section', {
      className: 'olv-section olv-di-card olv-hidden',
      ariaLabel: 'Dataset Intelligence',
    }, [
      title,
      this._body,
      this._empty,
    ]);
  }

  /** Replace the card's contents with a fresh summary, or empty state. */
  update(input: DatasetIntelligenceInput): void {
    const intel = summariseDataset(input);
    if (!intel) {
      this.clear();
      return;
    }
    this._current = intel;
    this._render(intel);
  }

  /**
   * The summary currently on display, or null after `clear()`. Exposed so the
   * Terrain Intelligence Report can stamp the SAME bucket labels the card
   * shows (v0.4.5) — re-running `summariseDataset` at export time could drift
   * if the orchestrator pushed fresher inputs between paint and export.
   */
  get current(): DatasetIntelligence | null {
    return this._current;
  }

  /**
   * Drop the card. We hide the whole card root instead of showing
   * an "unavailable" placeholder, because a placeholder card pushes
   * the Visuals Studio rail and other Inspector content down for no
   * informational gain.
   */
  clear(): void {
    this._current = null;
    this.element.classList.add('olv-hidden');
  }

  // ── private ──────────────────────────────────────────────────────

  /**
   * Name the density row after the measure the tier actually came from. A flat
   * airborne tile is tiered on points per m², and calling that reading
   * "volumetric" would misreport the unit the number is in.
   */
  private _applyDensityBasis(basis: DensityBasis): void {
    const copy = basis === 'areal' ? DENSITY_ROW.areal : DENSITY_ROW.volumetric;
    this._densityName.textContent = copy.label;
    this._densityName.title = copy.tooltip;
    this._densityDesc.textContent = copy.tooltip;
    this._densityName.dataset.basis = basis;
  }

  /**
   * Build one term / definition row. The `<div class="olv-di-row">`
   * wrapper between `<dl>` and the `<dt>/<dd>` pair is allowed per
   * HTML 5.2 for grouping; it lets the existing flex layout keep
   * working unchanged while still surfacing the semantic
   * relationship to assistive tech.
   *
   * Accepts an optional `tooltip` that becomes
   * the `title` attribute on the `<dt>` (the term, not the value)
   * so a hover lookup explains what the bucket label actually means.
   * The cursor on `<dt>` becomes `help` when a tooltip is present
   * so users see a hint that more info is one hover away.
   */
  private _row(
    label: string,
    value: HTMLElement,
    tooltip?: string,
  ): HTMLElement {
    const dt = el('dt', { className: 'olv-di-row-name', text: label });
    if (!tooltip) return el('div', { className: 'olv-di-row' }, [dt, value]);
    this._descs.push(attachTooltip(dt, tooltip));
    return el('div', { className: 'olv-di-row' }, [dt, value]);
  }

  /** Apply a fresh summary to the DOM. */
  private _render(intel: DatasetIntelligence): void {
    // Reveal the card now that we have something useful to show.
    this.element.classList.remove('olv-hidden');
    this._empty.classList.add('olv-hidden');

    // `data-bucket` keeps the exact bucket (semantics / tests); `data-tier`
    // drives the quiet colour accent through the honest signal-tier mapping so
    // a descriptive axis (complexity) is never coloured as good/bad.
    this._applyDensityBasis(intel.density.basis);
    // No reading means the extent or its units are unknown: say that, with the
    // reason on hover, instead of a bare dash.
    const noDensity = intel.density.bucket === 'unknown';
    this._densityValue.textContent = noDensity ? 'Needs units' : intel.density.label;
    if (noDensity) this._densityValue.title = DENSITY_UNKNOWN_REASON;
    else this._densityValue.removeAttribute('title');
    this._densityValue.dataset.bucket = intel.density.bucket;
    this._densityValue.dataset.tier = signalTier('density', intel.density.bucket);

    this._complexityValue.textContent = intel.complexity.label;
    this._complexityValue.dataset.bucket = intel.complexity.bucket;
    this._complexityValue.dataset.tier = signalTier('complexity', intel.complexity.bucket);
    // Engine-derived (VRM/TPI) reading: the numeric median + IQR with window
    // and units backs the band label as a hover tooltip — pre-formatted by
    // the analysis chunk, so this stays a passthrough. Cleared when the
    // summary reverts to the heuristic (no stale numbers on a new scan).
    if (intel.complexity.detail) this._complexityValue.title = intel.complexity.detail;
    else this._complexityValue.removeAttribute('title');

    this._groundValue.textContent = intel.groundVisibility.label;
    this._groundDetail.textContent = intel.groundVisibility.detail ?? '';
    this._groundDetail.classList.toggle('olv-hidden', !intel.groundVisibility.detail);
    this._groundValue.dataset.bucket = intel.groundVisibility.bucket;
    this._groundValue.dataset.tier = signalTier('groundVisibility', intel.groundVisibility.bucket);

    this._coverageValue.textContent = intel.coverage.label;
    this._coverageValue.dataset.bucket = intel.coverage.bucket;
    this._coverageValue.dataset.tier = signalTier('coverage', intel.coverage.bucket);

    if (intel.coverage.streamingWarning) {
      // The sample's actions sit in the status bar and Layer Health; repeating them here put a third copy in view.
      this._coverageWarning.textContent = intel.coverage.streamingWarning;
      this._coverageWarning.classList.remove('olv-hidden');
    } else {
      this._coverageWarning.textContent = '';
      this._coverageWarning.classList.add('olv-hidden');
    }

    this._confidenceValue.textContent = intel.confidence.label;
    this._confidenceChip.dataset.band = intel.confidence.band;

    // Hide the three terrain-derived rows while none of them has a signal.
    const noTerrainSignal =
      intel.complexity.bucket === 'unknown' &&
      intel.groundVisibility.bucket === 'unknown' &&
      !Number.isFinite(intel.confidence.value);
    for (const row of [this._complexityRow, this._groundRow, this._stabilityRow]) {
      row.classList.toggle('olv-hidden', noTerrainSignal);
    }
    this._pending.classList.toggle('olv-hidden', !noTerrainSignal);

    this._renderDetails(intel);
  }

  /** Re-render the Details disclosure block. */
  private _renderDetails(intel: DatasetIntelligence): void {
    const formatPoints = (n: number | null): string =>
      n === null || !Number.isFinite(n) ? '—' : formatCount(n);
    const rows = [
      this._detailRow('Coverage', intel.details.coverageMode),
      this._detailRow('Source points', formatPoints(intel.details.sourcePointCount)),
      this._detailRow('Analysed points', formatPoints(intel.details.analyzedPointCount)),
      this._detailRow(
        'Terrain engine',
        intel.details.engineStatus === 'active' ? 'Active' : 'Idle',
      ),
      this._detailRow('Metric version', intel.details.metricVersion),
    ];
    // Engine-derived complexity numbers (VRM median [IQR] + window, TPI
    // dominant class + radius, units) — only when a run measured them.
    if (intel.complexity.detail) {
      rows.splice(4, 0, this._detailRow('Complexity metrics', intel.complexity.detail));
    }
    this._detailsBody.replaceChildren(...rows);
  }

  /**
   * One key / value pair inside the Details panel — same dt/dd
   * pattern as the main rows. v0.3.10 a11y patch #375.
   */
  private _detailRow(name: string, value: string): HTMLElement {
    return el('div', { className: 'olv-di-detail' }, [
      el('dt', { className: 'olv-di-detail-name', text: name }),
      el('dd', { className: 'olv-di-detail-value', text: value }),
    ]);
  }
}

