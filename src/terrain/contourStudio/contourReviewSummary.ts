/**
 * contourReviewSummary.ts
 *
 * The review-bar model (v0.5.9 spec §7.1) — the recommendations the pipeline
 * already produced, surfaced with their rationale so nothing is a black box
 * (§22.5). Pure: it reads an `AnalyseContoursResult` + the current studio state
 * + the launch/frame facts and returns structured rows. No recommendation is
 * minted here; each value comes from the analysis (grid, interval gate, cell
 * tally, validation) and each carries the reason the engine gave.
 *
 * Reuses the PR3 unit-safe interval so the interval row can never present a
 * source-unit number as metres.
 */

import type { AnalyseContoursResult } from '../contour/analyseContours';
import type { ContourStudioState } from './contourStudioState';
import type { ContourStudioLaunchState } from './contourStudioLaunchState';
import { groundSourceOf } from './contourStudioLaunchStateFromResult';
import {
  buildContourLevelDefinition,
  formatContourInterval,
  contourUnitClaim,
} from './contourLevelDefinition';
import { blockedCiClause } from '../validate/holdoutCiText';
import { verticalUnitLabel, type LinearUnitScale } from '../../units/units';

export interface ReviewRow {
  readonly key: 'source' | 'grid' | 'interval' | 'support' | 'validation' | 'output' | 'evidence';
  readonly label: string;
  readonly value: string;
  readonly rationale: readonly string[];
  readonly confidence: 'high' | 'medium' | 'low';
}

export interface ContourReviewSummary {
  readonly rows: readonly ReviewRow[];
}

export interface ContourReviewInput {
  readonly launch: ContourStudioLaunchState;
  readonly state: ContourStudioState;
  readonly verticalUnit: LinearUnitScale;
  readonly sourceUnitLabel: string;
  readonly crsProjected: boolean;
  /**
   * Whether the ground classification was DERIVED by the viewer's heuristic
   * classifier rather than read from the source file. Absent is treated as
   * derived: the Source row must not upgrade unknown provenance into a
   * producer's survey classification.
   */
  readonly groundIsDerived?: boolean;
  /**
   * The claim the export permit resolved for this frame. When present the
   * Evidence row renders it verbatim; a caller without a permit falls back to
   * the launch status, which cannot see the registry or the capability model.
   */
  readonly claim?: { readonly label: string; readonly rationale: readonly string[]; readonly supported: boolean };
}

const pct = (frac: number): string => `${Math.round(frac * 100)}%`;

/**
 * Render parts as whole percentages that sum to exactly 100 (largest
 * remainder). Independent rounding lets a row read 33/33/33 or 34/33/34, and
 * a support row whose own numbers do not add up invites the reader to
 * distrust every other number on the panel.
 */
function wholePercents(parts: readonly number[], total: number): number[] {
  if (total <= 0) return parts.map(() => 0);
  const exact = parts.map((p) => (p / total) * 100);
  const floors = exact.map(Math.floor);
  let remainder = 100 - floors.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  const out = [...floors];
  for (let k = 0; k < order.length && remainder > 0; k++, remainder--) out[order[k].i]++;
  return out;
}

function num(n: number): string {
  return Number.parseFloat(n.toFixed(3)).toString();
}

/**
 * Unit for a hold-out residual. `holdoutRmse` scales residuals by
 * verticalUnitToMetres and falls back to an inert 1, so a frame that resolved no
 * vertical scale leaves them in the source Z unit. The review bar captioned them
 * "m" either way.
 *
 * BOTH frames have to state a vertical scale: the one the surface was fitted
 * under and the one the Studio is looking at now. They are the same frame for a
 * single scan, and when they are not — the analysis kept while the active scan
 * changed — the number on the bar belongs to neither. A sheet exported from the
 * same state already withholds its metre accuracy on the live frame, so reading
 * only the result's put the bar and the sheet in disagreement.
 */
function zUnit(result: AnalyseContoursResult, input: ContourReviewInput): string {
  return result.verticalScaleResolved && input.verticalUnit.known ? 'm' : 'source Z units';
}

/**
 * The DTM cell the deliverable is built on, in its horizontal unit: "1.56 m",
 * "18.16 ft (5.54 m)", "0.00001° (about 0.78 × 1.11 m)" on a geographic grid
 * whose ground size is known, or the bare value marked unverified when no
 * linear scale resolved. An older cached core states no scale and reads as
 * metres, as the grid rule does.
 */
function gridCellInUse(
  dtm: {
    readonly cellSizeM: number;
    readonly cellUnitToMetres?: number | null;
    readonly cellMetresXY?: { readonly x: number; readonly y: number } | null;
  },
  horizontalScaleResolved: boolean | undefined,
): {
  readonly text: string;
  readonly unitKnown: boolean;
} {
  const c = dtm.cellSizeM;
  const f = dtm.cellUnitToMetres === undefined ? 1 : dtm.cellUnitToMetres;
  if (f == null || !Number.isFinite(f) || f <= 0) {
    // A geographic grid has no single metre factor: its cell is in degrees and
    // the core states the ground size per axis.
    const xy = dtm.cellMetresXY;
    if (horizontalScaleResolved === true && xy && Number.isFinite(xy.x) && Number.isFinite(xy.y)) {
      return { text: `${degrees(c)}° (about ${num(xy.x)} × ${num(xy.y)} m)`, unitKnown: true };
    }
    return { text: `${num(c)} (units unverified)`, unitKnown: false };
  }
  const label = verticalUnitLabel(f);
  if (label === 'm') return { text: `${num(c)} m`, unitKnown: true };
  return { text: `${num(c)} ${label} (${num(c * f)} m)`, unitKnown: true };
}

/** A degree value with three significant digits, written out in full. */
function degrees(v: number): string {
  if (!(v > 0) || !Number.isFinite(v)) return String(v);
  const decimals = Math.min(15, Math.max(0, 2 - Math.floor(Math.log10(v))));
  const text = v.toFixed(decimals);
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
}

/** Build the review-bar rows from a completed analysis result. Pure. */
export function buildContourReviewSummary(
  result: AnalyseContoursResult,
  input: ContourReviewInput,
): ContourReviewSummary {
  const tally = result.cellStatusTally;
  // Shares are of the surveyed area: no-data outside the survey (the rest of a
  // strip's bounding grid) is neither support nor a void in the surface.
  const outside = tally.outsideCoverage ?? 0;
  const total = tally.total - outside > 0 ? tally.total - outside : 1;
  const voidCells = Math.max(0, tally.empty - outside);
  const measuredFrac = tally.measured / total;
  // "Covered" means every cell that carries a value, matching
  // `terrainAssessment` and the Analyse panel. This counted only
  // measured + interpolated, so the same grid was reported as two different
  // coverages depending on which panel the reader was looking at.
  const covered = tally.measured + tally.interpolated + tally.lowConfidence + tally.edgeRisk;

  const rows: ReviewRow[] = [];

  // ── Source ──────────────────────────────────────────────────────────────
  // Provenance, not just presence. This row said "Classified ground" whenever
  // a measured cell existed, so a scan with 0% classification coverage — whose
  // ground came from the viewer's geometric filter — presented a derived
  // estimate as a producer's survey classification. Unknown counts as derived:
  // silence must not be upgraded into a claim. `groundIsDerived` means "not
  // confirmed as the producer's class 2 as delivered": it also holds for class 2
  // streamed, read for a drawn area, or edited by hand, where no classifier
  // ran. So the wording claims only the lack of confirmation.
  const groundDerived = input.groundIsDerived !== false;
  // An SMRF run names the filter, as the Terrain page and the files do.
  const smrf = groundDerived && groundSourceOf(result) === 'smrf';
  let sourceValue: string;
  if (tally.measured === 0) sourceValue = 'No ground source';
  else if (smrf) sourceValue = 'Ground from the SMRF filter';
  else if (groundDerived) sourceValue = 'Ground not confirmed as the producer’s';
  else sourceValue = 'Classified ground';
  let sourceConfidence: ReviewRow['confidence'];
  if (tally.measured === 0) sourceConfidence = 'low';
  else if (groundDerived) sourceConfidence = 'medium';
  else if (measuredFrac >= 0.5) sourceConfidence = 'high';
  else sourceConfidence = 'medium';
  rows.push({
    key: 'source',
    label: 'Source',
    value: sourceValue,
    rationale: [
      `${tally.measured.toLocaleString('en-US')} measured ground cells`,
      `${pct(covered / total)} of the ${tally.domain === 'selection' ? 'selected' : 'surveyed'} area is covered`,
      ...(tally.measured > 0 && groundDerived
        ? [smrf
          ? 'Ground for this run came from the SMRF filter, not the producer’s class 2. Validate before using it as survey ground.'
          : 'Ground is not confirmed as the producer’s class 2 as delivered. Validate before using it as survey ground.']
        : []),
    ],
    // Derived ground caps at medium however dense it is: density is not
    // provenance, and a confident-looking wrong surface is the failure mode.
    confidence: sourceConfidence,
  });

  // ── Grid ────────────────────────────────────────────────────────────────
  // The grid the deliverable is built on: the DTM's own cell. The Studio has
  // no grid control, so the recommendation is advice only, and the row used
  // to show it as if the files used it. It stays in the rationale.
  // The recommendation is null when no linear unit resolved: the recommender
  // picks from metre ladders, so it is withheld rather than run on unconverted
  // source coordinates.
  const grid = result.gridRecommendation;
  const used = gridCellInUse(result.dtm, result.horizontalScaleResolved);
  const recommendationNotes = grid === null
    ? [
      'No grid recommendation: the grid and interval ladders are in metres, and this scan '
      + 'has no resolved linear unit. Confirm the source CRS to get one.',
    ]
    : [
      'The recommendation is advice. Contour Studio does not change the grid.',
      ...(grid.reasons.length > 0 ? grid.reasons : ['Recommended from ground spacing and memory budget.']),
    ];
  rows.push({
    key: 'grid',
    label: 'Grid',
    value: `${used.text} · in use`,
    rationale: [
      `The deliverable is built on ${result.dtm.cols.toLocaleString('en-US')} × ${result.dtm.rows.toLocaleString('en-US')} cells of ${used.text}.`,
      ...recommendationNotes,
    ],
    confidence: used.unitKnown ? 'high' : 'low',
  });

  // ── Interval (unit-safe, PR3) ─────────────────────────────────────────────
  // Review the interval that SHIPS, not the one the gate would have picked.
  // `result.intervalM` is `explicit ?? gate.recommendedM` (analyseContours), and
  // it is what contourDeliverableBuild writes into the DXF, the GeoJSON and
  // ContourStudio.json. This row used to read `gate.recommendedM` alone, which
  // analyseContours documents as "a function of cell size, relief and the
  // measured RMSE only — NOT of the chosen interval". So whenever a user set
  // their own interval, the review evaluated one number while the deliverable
  // carried another, and the verdict beside it described an interval that was
  // not in the file.
  // The grid recommendation's interval is not a fallback: it is advice from a
  // metre ladder that no gate scored, and when the gate offers nothing no line
  // was drawn at it either.
  const shippedIntervalSource = result.intervalM ?? result.gate.recommendedM ?? null;
  if (shippedIntervalSource != null && Number.isFinite(shippedIntervalSource) && shippedIntervalSource > 0) {
    const def = buildContourLevelDefinition({
      intervalSource: shippedIntervalSource,
      baseSource: 0,
      verticalUnit: input.verticalUnit,
      sourceUnitLabel: input.sourceUnitLabel,
    });
    const claim = contourUnitClaim(def, { crsProjected: input.crsProjected });
    // Support is the GATE's verdict on the interval that ships, not on the one
    // it recommended. The gate scores each candidate in `options`, so the
    // shipped value is looked up there and carries that option's own verdict
    // and reason. A value the gate never scored (a free-typed interval) was not
    // evaluated at all, so it cannot claim support — it reads cartographic-only
    // and says why, rather than inheriting the recommendation's verdict.
    const gateRecommended = result.gate.recommendedM;
    // `gateIntervals` picks `recommendedM` out of the SUPPORTED candidates, so
    // the recommendation is approved by construction and needs no lookup.
    const isGateRecommendation =
      gateRecommended != null &&
      Number.isFinite(gateRecommended) &&
      Math.abs(gateRecommended - shippedIntervalSource) < 1e-9;
    const gateOption = result.gate.options.find(
      (o) => Number.isFinite(o.intervalM) && Math.abs(o.intervalM - shippedIntervalSource) < 1e-9,
    );
    const gateApprovedInterval = isGateRecommendation || gateOption?.supported === true;
    const supported = claim === 'metric-supported' && gateApprovedInterval;
    const rmse = result.validation.rmse;
    const rationale: string[] = [];
    if (Number.isFinite(rmse)) {
      rationale.push(`Internal vertical RMSE ${num(rmse)} ${zUnit(result, input)}.`);
    }
    rationale.push(
      supported
        ? 'Supported for the current scale and internal terrain evidence.'
        : 'Cartographic only (no metric support claimed).',
    );
    // Name the specific refusal when the gate scored this interval and declined
    // it, and say so plainly when the gate never scored it.
    if (!gateApprovedInterval) {
      rationale.push(
        gateOption != null && gateOption.reason !== ''
          ? gateOption.reason
          : 'This interval was not among the gate-evaluated options, so no internal support is claimed for it.',
      );
    }
    if (gateRecommended != null && !isGateRecommendation) {
      rationale.push(`Gate recommendation for this surface: ${num(gateRecommended)}.`);
    }
    for (const w of result.gate.warnings) rationale.push(w);
    rows.push({
      key: 'interval',
      label: 'Interval',
      value: `${formatContourInterval(def)} · ${supported ? 'supported (internal)' : 'cartographic-only'}`,
      rationale,
      confidence: supported ? 'high' : 'medium',
    });
  } else {
    rows.push({
      key: 'interval',
      label: 'Interval',
      value: 'none supportable',
      rationale: result.gate.reliefTooSmall
        ? [result.gate.reliefTooSmall, ...result.gate.warnings]
        : result.gate.warnings.length > 0 ? result.gate.warnings : ['No interval is supportable for this surface.'],
      confidence: 'low',
    });
  }

  // ── Support ───────────────────────────────────────────────────────────────
  // Every bucket, always, summing to 100. This row used to print only
  // measured / interpolated / empty out of a five-bucket tally, so a surface
  // that was 64% low-confidence read "0% unsupported" — the reader saw no
  // weakness at all where two thirds of it was weak. Weak cells are the ones
  // a reviewer most needs to see, so they are named rather than folded away.
  const [pMeasured, pInterp, pLow, pEdge, pVoid] = wholePercents(
    [tally.measured, tally.interpolated, tally.lowConfidence, tally.edgeRisk, voidCells],
    total,
  );
  const weakFrac = (tally.lowConfidence + tally.edgeRisk + voidCells) / total;
  let supportConfidence: ReviewRow['confidence'];
  if (weakFrac < 0.1) supportConfidence = 'high';
  else if (weakFrac < 0.3) supportConfidence = 'medium';
  else supportConfidence = 'low';
  rows.push({
    key: 'support',
    label: 'Support',
    value:
      `${pMeasured}% measured · ${pInterp}% interpolated · ${pLow}% low confidence · ` +
      `${pEdge}% edge risk · ${pVoid}% void`,
    rationale: [
      'Measured cells are surveyed ground; interpolated cells are modelled from nearby ground.',
      'Low-confidence and edge-risk cells are covered but weakly supported; void cells have no data at all.',
    ],
    // Keyed off everything that is not strong. Keying it off `empty` alone
    // rated a mostly-low-confidence surface 'high' simply because no cell was
    // strictly void.
    confidence: supportConfidence,
  });

  // ── Validation ────────────────────────────────────────────────────────────
  // Two different tests, labelled as the terrain report labels them: the
  // random hold-out scores scattered points between ground neighbours; only
  // the blocked pass withholds whole areas, so only it is a spatial figure.
  const rmse = result.validation.rmse;
  const zu = zUnit(result, input);
  // Two decimals and the unit on each figure, as the terrain report prints them.
  const fmtZ = (x: number): string => `${x.toFixed(2)} ${zu}`;
  const randomPart = Number.isFinite(rmse)
    ? `Random hold-out RMSEz ${fmtZ(rmse)}`
    : 'Random hold-out RMSEz not available';
  const blk = result.blockedAccuracy;
  const blockedPart = blk != null && blk.n > 0 && Number.isFinite(blk.rmse)
    ? `Blocked RMSE (spatial CV) ${fmtZ(blk.rmse)} (${blockedCiClause(blk, fmtZ)})`
    : null;
  rows.push({
    key: 'validation',
    label: 'Validation',
    value: blockedPart ? `${blockedPart} · ${randomPart}` : `${randomPart} · Blocked spatial CV not run`,
    rationale: ['Internal hold-out validation only: no independent checkpoints were provided.'],
    confidence: 'medium',
  });

  // ── Output ────────────────────────────────────────────────────────────────
  const geom = [input.state.contour.analytical ? 'analytical' : null, input.state.contour.cartographic ? 'cartographic' : null]
    .filter(Boolean)
    .join(' + ') || 'none';
  rows.push({
    key: 'output',
    label: 'Output',
    value: geom,
    rationale: ['Analytical geometry is exact (GIS); cartographic geometry is generalized (PDF).'],
    confidence: 'high',
  });

  // ── Evidence: the permit's claim when the frame minted one ───────────────
  if (input.claim) {
    rows.push({
      key: 'evidence',
      label: 'Evidence',
      value: input.claim.label,
      rationale: [...input.claim.rationale],
      confidence: input.claim.supported ? 'high' : 'low',
    });
    return { rows };
  }
  let evidenceValue: string;
  if (input.launch.status === 'available') evidenceValue = 'Supported (internal validation only)';
  else if (input.launch.status === 'exploratory') evidenceValue = 'Exploratory';
  else evidenceValue = 'Blocked';
  rows.push({
    key: 'evidence',
    label: 'Evidence',
    value: evidenceValue,
    rationale:
      input.launch.status === 'unavailable' || input.launch.status === 'exploratory'
        ? [...input.launch.reasons]
        : ['Internal spatial validation; not survey-grade.'],
    confidence: input.launch.status === 'available' ? 'high' : 'low',
  });

  return { rows };
}
