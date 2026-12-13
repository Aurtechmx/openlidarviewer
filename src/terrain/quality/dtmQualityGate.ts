/**
 * dtmQualityGate.ts
 *
 * Pure-data leaf — the gate that decides, BEFORE contour generation and
 * export, whether a DTM is good enough to (a) draw at all, (b) preview
 * for exploration, or (c) is ready for terrain-product generation under
 * the current quality gate.
 *
 * It exists so the UI never offers a survey-looking export over a surface
 * that is mostly guessed, ungeoreferenced, or unvalidated. Every
 * `blocked` or `previewOnly` verdict carries human-readable reasons.
 *
 * TWO INDEPENDENT AXES (deliberately NOT conflated):
 *
 *   1. SURFACE QUALITY (`readiness`) — is the terrain surface internally
 *      valid? Computed PURELY from surface metrics (measured/interpolated/
 *      empty/edge-risk ratios, hold-out RMSE, mean confidence, interval
 *      availability). It is INDEPENDENT of CRS / vertical datum: a dense,
 *      clean, well-covered scan with an UNKNOWN datum still has GOOD surface
 *      quality.
 *
 *   2. EXPORT READINESS (`exportReadiness`) — is it georeferenced enough to
 *      hand off? = surface quality, FURTHER gated by georeferencing (known
 *      CRS + known vertical datum). Unknown CRS or datum CAPS export to
 *      preview (with an explicit reason in `exportReasons`), even when the
 *      surface itself is good. A blocked surface blocks export.
 *
 * Surface verdicts (`readiness`):
 *   blocked     — too little measured ground, or no reliable interval:
 *                 contour generation/export should be disabled.
 *   previewOnly — suitable for visual inspection and exploratory analysis only
 *                 (high interpolation, unvalidated RMSE, low confidence).
 *   ready       — enough measured cells, acceptable validated error, low
 *                 interpolation. (CRS / datum do NOT enter this axis.)
 *
 * Export verdicts (`exportReadiness`):
 *   blocked     — the surface is blocked.
 *   previewOnly — the surface is preview-only, OR the surface is ready but
 *                 the CRS / vertical datum is unknown (see `exportReasons`).
 *   available   — the surface is ready AND the CRS + vertical datum are known.
 *
 * Pure data: no DOM, no three.js, no I/O. Deterministic. Thresholds are
 * named constants here so they can be argued with, not hidden.
 */

import type { TerrainCoverageMode } from '../TerrainContracts';
import type { CellStatusTally } from './dtmCellStatus';

/** Surface-quality verdict — internal validity of the surface (no CRS/datum). */
export type DtmReadiness = 'ready' | 'previewOnly' | 'blocked';
/** Export-specific verdict (export is stricter — needs CRS + datum). */
export type ExportReadiness = 'available' | 'previewOnly' | 'blocked';

/** Tunable thresholds (documented; deterministic). */
export const DTM_QUALITY_THRESHOLDS = {
  /** Below this measured-of-covered fraction → blocked (mostly guessed). */
  blockMeasuredOfCovered: 0.15,
  /** At/above this measured-of-covered fraction → eligible for ready. */
  readyMeasuredOfCovered: 0.6,
  /** Above this empty fraction → not ready. */
  readyMaxEmptyRatio: 0.4,
  /** Above this edge-risk fraction → not ready. */
  readyMaxEdgeRiskRatio: 0.15,
  /** Below this mean confidence (0..100) → not ready. */
  readyMinMeanConfidence: 55,
} as const;

/** Inputs to {@link evaluateDtmQuality}. */
export interface DtmQualityInput {
  readonly tally: CellStatusTally;
  /** Mean confidence over covered cells, 0..100. */
  readonly meanCellConfidence: number;
  /** Hold-out RMSE in source linear units; NaN when not measurable. */
  readonly holdoutRmseM: number;
  /**
   * Whether a hold-out validation produced a figure at all, in WHATEVER unit.
   * The readiness criterion asks only that; it compares nothing to a metre
   * floor. `holdoutRmseM` above is the metre value and is NaN when the vertical
   * scale did not resolve, so that no source-unit number travels under an M
   * name — but withholding it here demoted every unreferenced scan to preview
   * for an accuracy that HAD been validated. Defaults to the finiteness of
   * `holdoutRmseM` for callers that pass no separate fact.
   */
  readonly holdoutValidated?: boolean;
  /** Ground returns / total returns from the classifier, 0..1. NaN if unknown. */
  readonly groundPointRatio: number;
  /** Coverage mode of the underlying analysis. */
  readonly coverageMode: TerrainCoverageMode;
  /** Horizontal CRS string, or null when unknown. */
  readonly crs: string | null;
  /** Name of the local frame the scan declares when `crs` is null. */
  readonly localFrameName?: string | null;
  /** Vertical datum string, or null when unknown. */
  readonly verticalDatum: string | null;
  /** Recommended contour interval (m), or null when none is reliable. */
  readonly recommendedIntervalM: number | null;
  /**
   * Why there is no interval when the only cause is relief too small for the
   * finest interval offered (the gate's `reliefTooSmall`). Such a surface is
   * not blocked: its DTM and DEM keep the verdict they earn, and this sentence
   * joins the reasons.
   */
  readonly noIntervalReason?: string | null;
}

/** The full quality report. */
export interface DtmQualityReport {
  /** SURFACE QUALITY — internal validity of the surface (CRS/datum-independent). */
  readonly readiness: DtmReadiness;
  /** EXPORT READINESS — surface quality further gated by known CRS + datum. */
  readonly exportReadiness: ExportReadiness;
  // ── metrics ──────────────────────────────────────────────────────────
  readonly measuredCellRatio: number;
  /** Interpolated cells as a fraction of the WHOLE grid (sums with measured + empty). */
  readonly interpolatedCellRatio: number;
  /**
   * Interpolated cells as a fraction of the COVERED surface (excludes empty
   * cells). This is the meaningful "how much of the terrain surface is guessed
   * rather than measured" figure, and the single source of truth wherever a
   * reason or metric is phrased as "% of the surface is interpolated". Equals
   * `1 - measuredOfCovered`. Differs from `interpolatedCellRatio` whenever the
   * grid has empty cells; the two must not be used interchangeably.
   */
  readonly interpolatedOfSurfaceRatio: number;
  readonly emptyCellRatio: number;
  /**
   * No-data gaps inside the surveyed area, as a fraction of it: the grid less
   * the no-data cells outside the survey (`CellStatusTally.outsideCoverage`).
   * The readiness check reads this, so a strip survey in a square grid is not
   * judged by the empty corners of its grid. Equals `emptyCellRatio` when
   * nothing lies outside. On a drawn area the readiness check reads
   * {@link emptySelectionRatio} instead, and this stays the inferred-survey figure.
   */
  readonly emptySurveyRatio: number;
  /** Drawn area only: missing cells as a fraction of the cells its polygon reaches. */
  readonly emptySelectionRatio?: number;
  readonly edgeRiskRatio: number;
  readonly meanCellConfidence: number;
  readonly holdoutRmseM: number;
  readonly groundPointRatio: number;
  readonly coverageMode: TerrainCoverageMode;
  readonly crsKnown: boolean;
  readonly datumKnown: boolean;
  /**
   * Human-readable reasons for the SURFACE verdict (populated for non-ready).
   * A ready surface can carry one: why no contour interval is offered.
   */
  readonly reasons: string[];
  /**
   * Human-readable reasons the EXPORT verdict is capped below the surface
   * verdict — i.e. the georeferencing gaps (unknown CRS / vertical datum).
   * Empty when export readiness simply tracks the surface verdict.
   */
  readonly exportReasons: string[];
  /**
   * Why no contour lines are drawn when the relief is too small for the
   * finest interval offered. Absent otherwise. The surface keeps its verdict;
   * only the contour-based products read this.
   */
  readonly noContourReason?: string;
}

const pct = (frac: number): string => `${Math.round(frac * 100)}%`;

/**
 * The export-readiness gap for a missing CRS. A declared local frame has a
 * coordinate system with no tie to the Earth, so it is named, not unknown.
 */
export function crsGap(localFrameName?: string | null): string {
  return localFrameName ? `not georeferenced (local frame ${localFrameName})` : 'CRS unknown';
}

/** Evaluate the DTM quality gate. Deterministic. */
export function evaluateDtmQuality(input: DtmQualityInput): DtmQualityReport {
  const t = input.tally;
  const total = t.total > 0 ? t.total : 1;
  const interpolatedLike = t.interpolated + t.lowConfidence + t.edgeRisk;
  const covered = t.measured + interpolatedLike;

  const measuredCellRatio = t.measured / total;
  const interpolatedCellRatio = interpolatedLike / total;
  const emptyCellRatio = t.empty / total;
  const selected = t.domain === 'selection';
  const outside = (selected ? t.missingOutsideSurvey : t.outsideCoverage) ?? 0;
  const surveyCells = t.total - outside;
  const emptySurveyRatio = surveyCells > 0 ? Math.max(0, t.empty - outside) / surveyCells : emptyCellRatio;
  const emptyJudged = selected ? emptyCellRatio : emptySurveyRatio;
  const edgeRiskRatio = t.edgeRisk / total;
  const measuredOfCovered = covered > 0 ? t.measured / covered : 0;
  const interpolatedOfSurfaceRatio = covered > 0 ? interpolatedLike / covered : 0;

  const crsKnown = input.crs != null;
  const datumKnown = input.verticalDatum != null;
  const hasInterval = input.recommendedIntervalM != null;
  const reliefNote = !hasInterval && input.noIntervalReason ? input.noIntervalReason : null;
  const rmseOk = input.holdoutValidated ?? Number.isFinite(input.holdoutRmseM);

  const T = DTM_QUALITY_THRESHOLDS;
  const reasons: string[] = [];

  // ── blocked checks (hard stops) ──────────────────────────────────────
  let readiness: DtmReadiness;
  if (covered === 0) {
    reasons.push('No measured or interpolated ground cells: no surface to contour.');
    readiness = 'blocked';
  } else if (measuredOfCovered < T.blockMeasuredOfCovered) {
    reasons.push(
      `Only ${pct(measuredOfCovered)} of the surface is measured ground: too little for reliable contours.`,
    );
    readiness = 'blocked';
  } else if (!hasInterval && !reliefNote) {
    reasons.push('No contour interval is reliable for this scan (too sparse or vertical error too high).');
    readiness = 'blocked';
  } else {
    // ── ready vs previewOnly (SURFACE metrics ONLY — no CRS/datum) ──────
    // CRS / vertical datum are deliberately NOT in this list: they belong to
    // export readiness, not surface quality. A dense, clean, well-covered
    // surface with an unknown datum is still a GOOD surface.
    const readyChecks: Array<[boolean, string]> = [
      [measuredOfCovered >= T.readyMeasuredOfCovered, `${pct(interpolatedOfSurfaceRatio)} of the surface is interpolated`],
      [emptyJudged <= T.readyMaxEmptyRatio, selected ? `${pct(emptyJudged)} of the selected area has no data` : `${pct(emptyJudged)} of the surveyed area has no data`],
      [edgeRiskRatio <= T.readyMaxEdgeRiskRatio, `${pct(edgeRiskRatio)} of cells are a long interpolation from real returns`],
      [rmseOk, 'vertical accuracy could not be validated'],
      [input.meanCellConfidence >= T.readyMinMeanConfidence, 'mean confidence is low'],
    ];
    const failed = readyChecks.filter(([ok]) => !ok).map(([, why]) => why);
    if (failed.length === 0) {
      readiness = 'ready';
    } else {
      readiness = 'previewOnly';
      reasons.push(`Preview only: ${joinReasons(failed)}.`);
    }
    if (reliefNote) reasons.push(reliefNote);
  }

  // ── EXPORT READINESS = surface verdict, gated by georeferencing ───────
  // A blocked surface blocks export. Otherwise export tracks the surface
  // verdict, but an unknown CRS or vertical datum CAPS it to preview-only — a
  // good surface can be inspected/measured, but the georeferenced hand-off
  // requires a known frame + datum.
  //
  // `exportReasons` is the list of georef gaps that cap export *below* the
  // surface verdict. That demotion can ONLY happen when the surface is `ready`
  // (so export would otherwise be `available`) and a gap drops it to
  // previewOnly. When the surface is itself previewOnly or blocked, export
  // already tracks the surface and is not capped further by a georef gap, so
  // the list stays empty (the gap is not the reason export sits where it does).
  // `crsKnown` / `datumKnown` remain reported for callers in both cases.
  const exportReasons: string[] = [];
  let exportReadiness: ExportReadiness;
  if (readiness === 'blocked') {
    exportReadiness = 'blocked';
  } else if (readiness === 'ready') {
    const georefGaps: string[] = [];
    if (!crsKnown) georefGaps.push(crsGap(input.localFrameName));
    if (!datumKnown) georefGaps.push('vertical datum unknown');
    if (georefGaps.length > 0) {
      // The gap genuinely demotes export from available → previewOnly: record it.
      exportReadiness = 'previewOnly';
      exportReasons.push(...georefGaps);
    } else {
      exportReadiness = 'available';
    }
  } else {
    // Surface is previewOnly: export tracks it. A georef gap cannot drop it any
    // further, so it is not capping export below the surface — leave reasons empty.
    exportReadiness = 'previewOnly';
  }

  return {
    readiness,
    exportReadiness,
    measuredCellRatio,
    interpolatedCellRatio,
    interpolatedOfSurfaceRatio,
    emptyCellRatio,
    emptySurveyRatio,
    ...(selected ? { emptySelectionRatio: emptyCellRatio } : {}),
    edgeRiskRatio,
    meanCellConfidence: input.meanCellConfidence,
    holdoutRmseM: input.holdoutRmseM,
    groundPointRatio: input.groundPointRatio,
    coverageMode: input.coverageMode,
    crsKnown,
    datumKnown,
    reasons,
    exportReasons,
    ...(reliefNote ? { noContourReason: reliefNote } : {}),
  };
}

/** Join reason fragments into one sentence: "a, b and c". */
function joinReasons(parts: string[]): string {
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}`;
}
