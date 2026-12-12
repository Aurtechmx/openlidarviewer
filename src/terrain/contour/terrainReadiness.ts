/**
 * terrainReadiness.ts
 *
 * Pure-data leaf — turns a full `analyseContours` result into three
 * plain-language readiness indicators that a non-specialist can read at a
 * glance BEFORE committing to contour generation:
 *
 *   - Ground Confidence — how trustworthy the bare-earth surface is,
 *     read from the (calibrated) mean confidence and how much of it was
 *     actually measured vs interpolated.
 *   - DTM Quality — how much of the surface is real measurement, how big
 *     the validated vertical error is, and whether confidence is
 *     calibrated.
 *   - Contour Readiness — whether a reliable contour interval exists for
 *     this scan at all, and at what spacing.
 *
 * The point (per the product direction): never present raw contours as if
 * they were trustworthy before the confidence and DTM layers underneath
 * them are. These indicators surface that judgement honestly. Every
 * number here is already measured/validated upstream; this module only
 * classifies and phrases it.
 *
 * No DOM, no three.js, no I/O. Deterministic.
 */

import type { AnalyseContoursResult } from './analyseContours';
import { verticalUnitSuffix } from '../../units/units';

/** Ordered ratings, best → worst. `unavailable` = could not assess. */
export type ReadinessRating =
  | 'excellent'
  | 'strong'
  | 'good'
  | 'moderate'
  | 'weak'
  | 'unavailable';

/** One readiness indicator. */
export interface ReadinessIndicator {
  /** Short label, e.g. "Ground confidence". */
  readonly label: string;
  /** Classification of the headline value. */
  readonly rating: ReadinessRating;
  /** Headline value, already formatted, e.g. "92%" or "0.5 m". */
  readonly value: string;
  /** One plain-language supporting line. */
  readonly detail: string;
}

/** The three-indicator readiness summary. */
export interface TerrainReadiness {
  readonly groundConfidence: ReadinessIndicator;
  readonly dtmQuality: ReadinessIndicator;
  readonly contourReadiness: ReadinessIndicator;
  /** True when a reliable contour interval exists for this scan. */
  readonly contoursRecommended: boolean;
}

/** Per-coverage cell tallies over the DTM grid. */
interface CoverageTally {
  measured: number;
  interpolated: number;
  gap: number;
  covered: number; // measured + interpolated
  total: number;
}

function tallyCoverage({ coverage, selection }: { readonly coverage: Uint8Array; readonly selection?: Uint8Array }): CoverageTally {
  let measured = 0;
  let interpolated = 0;
  let gap = 0;
  let total = 0;
  for (let i = 0; i < coverage.length; i++) {
    if (selection && selection[i] !== 1) continue;
    total++;
    const cell = coverage[i];
    if (cell === 2) measured++;
    else if (cell === 1) interpolated++;
    else gap++;
  }
  return {
    measured,
    interpolated,
    gap,
    covered: measured + interpolated,
    total,
  };
}

/**
 * Mean cell confidence over measured cells (coverage 2) and interpolated cells
 * (coverage 1), kept apart: one is a measured-cell reliability, the other an
 * interpolation support score, and a pooled mean moves with the mix. NaN for
 * a half with no finite cells.
 */
export function splitCellConfidence(
  coverage: ArrayLike<number>,
  confidence: ArrayLike<number>,
): { measured: number; interpolated: number } {
  let ms = 0, mn = 0, is = 0, inn = 0;
  for (let i = 0; i < coverage.length; i++) {
    const c = confidence[i];
    if (!Number.isFinite(c)) continue;
    if (coverage[i] === 2) { ms += c; mn++; } else if (coverage[i] === 1) { is += c; inn++; }
  }
  return { measured: mn > 0 ? ms / mn : Number.NaN, interpolated: inn > 0 ? is / inn : Number.NaN };
}

/** Map a 0..100 score to a rating with documented thresholds. */
function rate(score: number): ReadinessRating {
  if (!Number.isFinite(score)) return 'unavailable';
  if (score >= 85) return 'excellent';
  if (score >= 70) return 'strong';
  if (score >= 55) return 'good';
  if (score >= 40) return 'moderate';
  return 'weak';
}

/** Demote a rating by one step (used when calibration is uncertain). */
function demote(r: ReadinessRating): ReadinessRating {
  const order: ReadinessRating[] = ['excellent', 'strong', 'good', 'moderate', 'weak'];
  const i = order.indexOf(r);
  if (i < 0) return r;
  return order[Math.min(order.length - 1, i + 1)];
}

const pct = (frac: number): string => `${Math.round(frac * 100)}%`;

/**
 * Compute the readiness indicators from an analysis result. `opts.verticalUnitToMetres`
 * is metres per source VERTICAL (Z) unit — the recommended contour interval and
 * relief are carried in that unit, so a foot / geographic frame is labelled 'ft'
 * / 'units' and an unresolved vertical shows an honest "unverified" suffix rather
 * than a false 'm'. Omitted ⇒ the vertical unit is treated as unknown.
 */
export function computeTerrainReadiness(
  result: AnalyseContoursResult,
  opts?: { readonly verticalUnitToMetres?: number | null },
): TerrainReadiness {
  const vSuffix = verticalUnitSuffix(opts?.verticalUnitToMetres);
  // Unit-only suffix for the readiness card: the "(vertical unit unverified)"
  // caveat is carried once on the recommended-interval line, so the card shows
  // the unit when known and nothing when not, rather than repeating the caveat.
  const vm = opts?.verticalUnitToMetres;
  const unitKnown = vm != null && Number.isFinite(vm) && vm > 0;
  const reliefSuffix = unitKnown ? vSuffix : '';
  const cov = tallyCoverage(result.dtm);
  const meanConf = result.dtm.meanConfidence;
  const measuredFrac = cov.covered > 0 ? cov.measured / cov.covered : 0;
  const coverageFrac = cov.total > 0 ? cov.covered / cov.total : 0;
  const calibrated = result.confidenceCalibrationApplied;
  const tol = result.confidenceToleranceM;

  // ── Ground confidence ────────────────────────────────────────────────
  // Shown as two mean scores, measured and interpolated cells, never one
  // pooled mean. Scores are written x/100, not %, so they cannot be read as
  // shares of the surface (the Measured coverage card carries the share).
  const split = splitCellConfidence(result.dtm.coverage, result.dtm.confidence);
  const score = (v: number): string => (Number.isFinite(v) ? `${Math.round(v)}/100` : 'none');
  const splitValue = score(Number.isFinite(split.measured) ? split.measured : meanConf);
  const splitDetail = `Cell confidence mean score: measured cells ${score(split.measured)} · interpolated cells ${score(split.interpolated)}`;
  let groundRating = rate(meanConf);
  // A confident-looking surface that is mostly interpolated should not
  // read "excellent" — temper by how much was actually measured.
  if (groundRating !== 'unavailable' && measuredFrac < 0.5) {
    groundRating = demote(groundRating);
  }
  let confidenceDetail: string;
  if (!Number.isFinite(meanConf)) {
    confidenceDetail = 'No ground surface could be built for this scan.';
  } else if (calibrated && tol != null) {
    // The tolerance IS the hold-out RMSE, so it is in whatever unit the
    // residuals are in; this card stamped it "m" after every other renderer
    // of the same residual had been gated.
    const unit = result.verticalScaleResolved === false ? 'source Z units' : 'm';
    confidenceDetail = `Measured-cell tolerance = hold-out RMSEz ±${tol.toFixed(2)} ${unit}`;
  } else {
    confidenceDetail = 'Heuristic estimate: not enough held-out points to calibrate.';
  }
  const groundConfidence: ReadinessIndicator = {
    label: 'Ground confidence',
    rating: groundRating,
    value: Number.isFinite(meanConf) ? splitValue : '—',
    detail: Number.isFinite(meanConf) ? `${splitDetail} · ${confidenceDetail}` : confidenceDetail,
  };

  // ── DTM quality ──────────────────────────────────────────────────────
  // Driven by how much of the surface is real measurement; tempered by
  // whether the confidence is calibrated.
  let dtmRating = rate(measuredFrac * 100);
  if (dtmRating !== 'unavailable' && !calibrated) dtmRating = demote(dtmRating);
  const dtmQuality: ReadinessIndicator = {
    // "Measured coverage" — not "DTM quality" — so this card (a % of the
    // surface that is real measurement vs interpolated) can't be mistaken for
    // the composite "DTM quality NN/100" score chip shown in the verdict
    // metrics. They are different axes; sharing the name read as a contradiction
    // (e.g. "DTM quality 54/100" beside "DTM quality 35% measured").
    label: 'Measured coverage',
    rating: cov.covered === 0 ? 'unavailable' : dtmRating,
    value: cov.covered === 0 ? '—' : `${pct(measuredFrac)} measured`,
    // RMSE lives on the Ground-confidence card (± tolerance) and in Validation
    // detail; this card is about coverage, so it does not restate it.
    detail:
      cov.covered === 0
        ? 'No covered cells: nothing to model.'
        : `${pct(1 - measuredFrac)} interpolated`,
  };

  // ── Contour readiness ────────────────────────────────────────────────
  const recommended = result.gate.recommendedM;
  const contoursRecommended = recommended != null;
  let contourRating: ReadinessRating;
  if (!contoursRecommended) {
    contourRating = 'unavailable';
  } else {
    // Readiness is no better than the weaker of the two layers beneath it.
    const groundScore = Number.isFinite(meanConf) ? meanConf : 0;
    const combined = Math.min(groundScore, measuredFrac * 100, coverageFrac * 100 + 20);
    contourRating = rate(combined);
  }
  const contourReadiness: ReadinessIndicator = {
    label: 'Contour readiness',
    rating: contourRating,
    value: contoursRecommended ? `${recommended}${reliefSuffix}` : 'Not ready',
    detail: contoursRecommended
      ? `Coverage ${pct(coverageFrac)} ${result.dtm.selection ? 'of the selected area' : 'of grid'} · relief ${result.elevationRangeM.toFixed(1)}${reliefSuffix}`
      : (result.gate.reliefTooSmall
        ?? 'No reliable contour interval: the scan is too sparse or the vertical error is too high for reliable contours.'),
  };

  return { groundConfidence, dtmQuality, contourReadiness, contoursRecommended };
}

// ── Card layout ─────────────────────────────────────────────────────────────────────────────────

/**
 * Split a formatted readiness value into a leading figure and a unit so the
 * UI can set the number large and the unit as a small subscript. Examples:
 *   "68%"          → { num: "68", unit: "%" }
 *   "31% measured" → { num: "31", unit: "% measured" }
 *   "1 m"          → { num: "1",  unit: "m" }
 *   "Not ready"    → { num: "Not ready", unit: "" }  (no leading digit)
 */
export function splitReadinessValue(value: string): { num: string; unit: string } {
  const m = /^(\d+(?:\.\d+)?)\s*(.*)$/.exec(value);
  if (!m) return { num: value, unit: '' };
  return { num: m[1], unit: m[2].trim() };
}

/**
 * Decide how a readiness value + detail render across the card's two text slots.
 * The subscript slot beside the big figure is narrow, so only a short, real unit
 * ("m", "%", "ft", "% meas.") is allowed to sit there. A long, word-y annotation
 * such as "(vertical unit unverified)" would collapse that slot into a
 * one-char-per-line column, so it is kept out of the subscript and folded onto
 * the normally-wrapping detail line instead (unless the detail already carries
 * the same caveat, to avoid stating it twice).
 */
export function readinessCardParts(
  value: string,
  detail: string,
): { num: string; unitText: string; detailText: string } {
  const { num, unit } = splitReadinessValue(value);
  const compactUnit = unit.replace(/\bmeasured\b/, 'meas.');
  const unitIsCompact = compactUnit.length <= 8 && !compactUnit.includes('(');
  const caveat = unitIsCompact ? '' : unit;
  return {
    num,
    unitText: unitIsCompact ? compactUnit : '',
    detailText: caveat && !detail.includes(caveat) ? `${detail} · ${caveat}` : detail,
  };
}
